"use server";

import * as z from "zod";
import { revalidatePath } from "next/cache";
import { prisma } from "@/lib/prisma";
import { requireRole } from "@/lib/dal";
import { hashPassword, generateTempPassword } from "@/lib/password";
import { sendEmail, isEmailConfigured } from "@/lib/notifications/email";
import { sendWhatsApp } from "@/lib/notifications/sms";
import { sendTestVoiceCall } from "@/lib/notifications/voice-nudge";
import { isPushConfigured, sendPushToUser } from "@/lib/notifications/push";
import { logNotification } from "@/lib/notifications/log";
import { logAudit } from "@/lib/audit";
import { repairStaleBlockedSlots } from "@/lib/blocked-slots";
import { createDailyRoomForBooking, isDailyConfigured } from "@/lib/daily";
import { sitePath, SITE_CONFIG, DEFAULT_SITE } from "@/lib/site";
import { getAppUrl } from "@/lib/url";
import { createPasswordSetupLink } from "@/lib/tokens";
import { OptionalPhoneSchema } from "@/lib/phone";
import { nextUserCode } from "@/lib/user-code";
import type { SimpleFormState } from "@/actions/auth";
import type { Role, Site } from "@prisma/client";

// A plain ADMIN may manage students/professors, but only a SUPERADMIN may
// touch another ADMIN (or SUPERADMIN) account — promote to admin, disable,
// reset password, or edit their profile. This is the "superadmin controls
// admin logins" boundary.
const ELEVATED_ROLES: Role[] = ["ADMIN", "SUPERADMIN"];

export async function setUserRole(userId: string, role: Role) {
  const session = await requireRole("ADMIN", "SUPERADMIN");
  if (role === "SUPERADMIN") return; // superadmin accounts are never created via this dropdown

  const target = await prisma.user.findUnique({ where: { id: userId } });
  if (!target || target.site !== session.site) return;
  const touchesElevatedAccount = ELEVATED_ROLES.includes(target.role) || role === "ADMIN";
  if (touchesElevatedAccount && session.role !== "SUPERADMIN") return;

  await prisma.user.update({ where: { id: userId }, data: { role } });
  await logAudit({
    site: session.site,
    action: "USER_ROLE_CHANGED",
    actorId: session.userId,
    targetType: "User",
    targetId: userId,
    detail: `${target.role} → ${role}`,
  });
  revalidatePath(sitePath(session.site, "/admin/users"));
}

export async function setUserActive(userId: string, isActive: boolean) {
  const session = await requireRole("ADMIN", "SUPERADMIN");
  if (session.userId === userId) return;

  const target = await prisma.user.findUnique({ where: { id: userId } });
  if (!target) return;
  // A superadmin oversees both sites; a plain admin is confined to their own.
  if (session.role !== "SUPERADMIN" && target.site !== session.site) return;
  if (ELEVATED_ROLES.includes(target.role) && session.role !== "SUPERADMIN") return;

  await prisma.user.update({ where: { id: userId }, data: { isActive } });
  await logAudit({
    site: target.site,
    action: isActive ? "USER_ACTIVATED" : "USER_DEACTIVATED",
    actorId: session.userId,
    targetType: "User",
    targetId: userId,
    detail: `${target.name} (${target.email})`,
  });
  revalidatePath(sitePath(target.site, "/admin/users"));
  revalidatePath("/superadmin/admins");
}

export type DeleteUserState = { message?: string; success?: true } | undefined;

/**
 * Permanently deletes a STUDENT, PROFESSOR, or ADMIN account. Superadmin-only
 * and deliberately narrower than setUserActive (which an ADMIN can also use
 * for students/professors) — this is irreversible and, per the schema's
 * cascade rules, also deletes every booking, message, review, and
 * subscription the account is party to (including the other side of any
 * conversation/review with someone else). A superadmin can never delete
 * another superadmin account this way, or their own. Deactivating an account
 * is almost always the better first move; this is for when the data
 * genuinely needs to be gone (e.g. a fraudulent signup, or a deletion
 * request).
 */
export async function deleteUserAccount(userId: string): Promise<DeleteUserState> {
  const session = await requireRole("SUPERADMIN");
  if (session.userId === userId) return { message: "You can't delete your own account." };

  // A superadmin oversees both sites, so this isn't confined to session.site.
  const target = await prisma.user.findUnique({ where: { id: userId } });
  if (!target) return { message: "User not found." };
  if (target.role === "SUPERADMIN") {
    return { message: "Superadmin accounts can't be deleted this way." };
  }

  await prisma.user.delete({ where: { id: userId } });

  await logAudit({
    site: target.site,
    action: "USER_DELETED",
    actorId: session.userId,
    targetType: "User",
    targetId: userId,
    detail: `${target.role} ${target.name} (${target.email})`,
  });

  revalidatePath(sitePath(target.site, "/admin/users"));
  revalidatePath("/superadmin/admins");
  return { message: "Account deleted.", success: true };
}

const UserDetailsSchema = z.object({
  name: z.string().trim().min(2, "Name must be at least 2 characters."),
  email: z.string().trim().email("Please enter a valid email."),
  phone: OptionalPhoneSchema,
  parentName: z.string().trim().optional(),
  parentPhone: OptionalPhoneSchema,
  timezone: z.string().min(1),
  headline: z.string().trim().max(120).optional(),
  bio: z.string().trim().max(2000).optional(),
  subject: z.string().trim().max(120).optional(),
  hourlyRateCents: z.union([z.coerce.number().int().min(0).max(100000000), z.nan()]).optional(),
  monthlyPriceCents: z.union([z.coerce.number().int().min(0).max(100000000), z.nan()]).optional(),
});

export async function updateUserDetailsAsAdmin(userId: string, _state: unknown, formData: FormData) {
  const session = await requireRole("ADMIN", "SUPERADMIN");

  const parsed = UserDetailsSchema.safeParse({
    name: formData.get("name"),
    email: formData.get("email"),
    phone: formData.get("phone") || undefined,
    parentName: formData.get("parentName") || undefined,
    parentPhone: formData.get("parentPhone") || undefined,
    timezone: formData.get("timezone"),
    headline: formData.get("headline") || undefined,
    bio: formData.get("bio") || undefined,
    subject: formData.get("subject") || undefined,
    hourlyRateCents: formData.get("hourlyRateCents") || NaN,
    monthlyPriceCents: formData.get("monthlyPriceCents") || NaN,
  });

  if (!parsed.success) {
    return { message: "Please check the form fields and try again." };
  }

  const data = parsed.data;

  const existing = await prisma.user.findUnique({ where: { id: userId }, include: { professorProfile: true } });
  if (!existing || existing.site !== session.site) return { message: "User not found." };
  if (ELEVATED_ROLES.includes(existing.role) && session.role !== "SUPERADMIN") {
    return { message: "Only a superadmin can edit an admin account." };
  }

  const emailTaken = await prisma.user.findFirst({
    where: { site: existing.site, email: data.email, NOT: { id: userId } },
  });
  if (emailTaken) return { message: "Another account already uses that email." };

  await prisma.user.update({
    where: { id: userId },
    data: {
      name: data.name,
      email: data.email,
      phone: data.phone || null,
      parentName: data.parentName || null,
      parentPhone: data.parentPhone || null,
      timezone: data.timezone,
    },
  });

  if (existing.role === "PROFESSOR") {
    await prisma.professorProfile.upsert({
      where: { userId },
      create: {
        userId,
        headline: data.headline || "",
        bio: data.bio || "",
        subject: data.subject || "",
        hourlyRateCents: Number.isNaN(data.hourlyRateCents) ? 5000 : (data.hourlyRateCents ?? 5000),
        monthlyPriceCents: Number.isNaN(data.monthlyPriceCents) ? null : data.monthlyPriceCents,
      },
      update: {
        headline: data.headline || "",
        bio: data.bio || "",
        subject: data.subject || "",
        hourlyRateCents: Number.isNaN(data.hourlyRateCents) ? 5000 : (data.hourlyRateCents ?? 5000),
        monthlyPriceCents: Number.isNaN(data.monthlyPriceCents) ? null : data.monthlyPriceCents,
      },
    });
  }

  await logAudit({
    site: session.site,
    action: "USER_PROFILE_UPDATED",
    actorId: session.userId,
    targetType: "User",
    targetId: userId,
    detail: `${data.name} (${data.email})`,
  });

  revalidatePath(sitePath(session.site, "/admin/users"));
  revalidatePath(sitePath(session.site, `/admin/users/${userId}`));
  return { message: "Saved.", success: true as const };
}

const CreateAdminAccountSchema = z.object({
  name: z.string().trim().min(2, "Please enter a name."),
  email: z.string().trim().email("Please enter a valid email."),
  phone: OptionalPhoneSchema,
  site: z.enum(["COOACHLY", "ARTS"]),
});

export type CreateAdminAccountState = { message?: string; success?: true } | undefined;

export async function createAdminAccount(
  _state: CreateAdminAccountState,
  formData: FormData
): Promise<CreateAdminAccountState> {
  const session = await requireRole("SUPERADMIN");

  const parsed = CreateAdminAccountSchema.safeParse({
    name: formData.get("name"),
    email: formData.get("email"),
    phone: formData.get("phone") || undefined,
    site: formData.get("site") || DEFAULT_SITE,
  });
  if (!parsed.success) {
    return { message: parsed.error.issues[0]?.message ?? "Please check the form fields." };
  }

  const { name, email, phone, site } = parsed.data as { name: string; email: string; phone?: string; site: Site };

  const existing = await prisma.user.findUnique({ where: { site_email: { site, email } } });
  if (existing) {
    return { message: "This email already has an account on this platform." };
  }

  const tempPassword = generateTempPassword();
  const passwordHash = await hashPassword(tempPassword);

  const admin = await prisma.user.create({
    data: { site, name, email, phone: phone || null, passwordHash, role: "ADMIN", code: await nextUserCode("ADMIN"), timezone: "UTC" },
  });

  await logAudit({
    site,
    action: "ADMIN_ACCOUNT_CREATED",
    actorId: session.userId,
    targetType: "User",
    targetId: admin.id,
    detail: `${admin.name} (${admin.email})`,
  });

  const appUrl = await getAppUrl();
  const loginUrl = `${appUrl}${sitePath(site, "/login")}`;
  const settingsUrl = `${appUrl}${sitePath(site, "/settings")}`;
  const brandName = SITE_CONFIG[site].brandName;

  let emailStatus: "sent" | "skipped" | "failed" = "skipped";
  if (isEmailConfigured) {
    const result = await sendEmail({
      to: email,
      site,
      subject: `Your ${brandName} admin login`,
      html: `
        <p>Hi ${name},</p>
        <p>An admin account has been created for you on ${brandName}. Here's how to log in:</p>
        <p><a href="${loginUrl}">${loginUrl}</a></p>
        <p>Email: <strong>${email}</strong><br/>Temporary password: <strong>${tempPassword}</strong></p>
        <p>For security, please <a href="${settingsUrl}">change your password</a> after you log in.</p>
        <p>— ${brandName}</p>
      `,
    });
    emailStatus = result.skipped ? "skipped" : result.error ? "failed" : "sent";
  }

  revalidatePath("/superadmin/admins");

  if (emailStatus === "sent") {
    return { message: `Admin account created and login details emailed to ${email}.`, success: true };
  }
  return {
    message: `Admin account created. Email wasn't sent (${emailStatus === "failed" ? "delivery failed" : "email isn't configured"}) — share these directly: ${loginUrl} · ${email} / ${tempPassword}`,
    success: true,
  };
}

const AdminResetPasswordSchema = z.object({
  newPassword: z.string().min(8, "Password must be at least 8 characters."),
});

export async function adminResetPassword(
  userId: string,
  _state: SimpleFormState,
  formData: FormData
): Promise<SimpleFormState> {
  const session = await requireRole("ADMIN", "SUPERADMIN");

  const parsed = AdminResetPasswordSchema.safeParse({ newPassword: formData.get("newPassword") });
  if (!parsed.success) {
    return { message: parsed.error.issues[0]?.message ?? "Please check the form fields." };
  }

  const user = await prisma.user.findUnique({ where: { id: userId } });
  if (!user) return { message: "User not found." };
  // A superadmin oversees both sites; a plain admin is confined to their own.
  if (session.role !== "SUPERADMIN" && user.site !== session.site) return { message: "User not found." };
  if (ELEVATED_ROLES.includes(user.role) && session.role !== "SUPERADMIN") {
    return { message: "Only a superadmin can reset an admin's password." };
  }

  const passwordHash = await hashPassword(parsed.data.newPassword);
  await prisma.user.update({ where: { id: userId }, data: { passwordHash } });

  await logAudit({
    site: user.site,
    action: "PASSWORD_RESET_BY_ADMIN",
    actorId: session.userId,
    targetType: "User",
    targetId: userId,
    detail: `${user.name} (${user.email})`,
  });

  return { message: "Password reset.", success: true };
}

/**
 * Sends the account owner a self-service "reset your password" email —
 * same secure link as the public "Forgot password" flow, just triggered by
 * an admin instead of the user requesting it themselves. The user sets
 * their own new password; nobody (including the admin) ever sees or needs
 * their old one.
 */
export async function sendPasswordResetEmail(userId: string): Promise<SimpleFormState> {
  const session = await requireRole("ADMIN", "SUPERADMIN");

  const user = await prisma.user.findUnique({ where: { id: userId } });
  if (!user) return { message: "User not found." };
  if (session.role !== "SUPERADMIN" && user.site !== session.site) return { message: "User not found." };
  if (ELEVATED_ROLES.includes(user.role) && session.role !== "SUPERADMIN") {
    return { message: "Only a superadmin can email an admin a password reset link." };
  }
  if (!user.isActive) return { message: "This account is disabled — enable it first to email a password reset link." };
  if (!isEmailConfigured) return { message: "Email isn't configured — use \"Reset password\" to set one directly instead." };

  const brandName = SITE_CONFIG[user.site].brandName;
  const resetUrl = await createPasswordSetupLink(user.site, user.id);

  const result = await sendEmail({
    to: user.email,
    site: user.site,
    subject: `Reset your ${brandName} password`,
    html: `
      <p>Hi ${user.name},</p>
      <p>An admin requested a password reset for your ${brandName} account. This link expires in 1 hour.</p>
      <p><a href="${resetUrl}">Reset your password</a></p>
      <p>If you weren't expecting this, you can safely ignore this email — your password won't change unless you click the link above and set a new one.</p>
    `,
  });

  await logAudit({
    site: user.site,
    action: "PASSWORD_RESET_BY_ADMIN",
    actorId: session.userId,
    targetType: "User",
    targetId: userId,
    detail: `Reset email sent to ${user.name} (${user.email})`,
  });

  if (result.error) return { message: `Couldn't send the email: ${result.error}` };
  return { message: `Password reset link emailed to ${user.email}.`, success: true };
}

const ChangeAdminEmailSchema = z.object({
  email: z.string().trim().email("Please enter a valid email."),
});

/**
 * Lets a superadmin change the login email of an admin or another
 * superadmin's account — cross-site, since the superadmin dashboard oversees
 * both. A plain admin can already change a student/professor's email via
 * updateUserDetailsAsAdmin; this covers the elevated-account case that page
 * deliberately excludes.
 */
export async function changeAdminEmail(
  userId: string,
  _state: SimpleFormState,
  formData: FormData
): Promise<SimpleFormState> {
  const session = await requireRole("SUPERADMIN");

  const parsed = ChangeAdminEmailSchema.safeParse({ email: formData.get("email") });
  if (!parsed.success) {
    return { message: parsed.error.issues[0]?.message ?? "Please enter a valid email." };
  }

  const target = await prisma.user.findUnique({ where: { id: userId } });
  if (!target) return { message: "User not found." };
  if (!ELEVATED_ROLES.includes(target.role)) {
    return { message: "This only changes an admin or superadmin's email." };
  }

  const emailTaken = await prisma.user.findFirst({
    where: { site: target.site, email: parsed.data.email, NOT: { id: userId } },
  });
  if (emailTaken) return { message: "Another account on this site already uses that email." };

  await prisma.user.update({ where: { id: userId }, data: { email: parsed.data.email } });

  await logAudit({
    site: target.site,
    action: "USER_PROFILE_UPDATED",
    actorId: session.userId,
    targetType: "User",
    targetId: userId,
    detail: `${target.email} → ${parsed.data.email}`,
  });

  revalidatePath("/superadmin/admins");
  return { message: "Email updated.", success: true };
}

export async function sendTestNotification(): Promise<{ message: string }> {
  const session = await requireRole("ADMIN");

  const admin = await prisma.user.findUnique({ where: { id: session.userId } });
  if (!admin) return { message: "Admin account not found." };

  let joinLink: string | null = null;
  if (isDailyConfigured) {
    const startAt = new Date();
    const endAt = new Date(Date.now() + 60 * 60 * 1000);
    const room = await createDailyRoomForBooking({ bookingId: `test-${Date.now()}`, startAt, endAt });
    joinLink = room?.url ?? null;
  }

  const linkLine = joinLink ? `\n\nJoin here: ${joinLink}` : "";
  const textBody = `This is a test notification from Cooachly.${linkLine}`;
  const emailHtml = `
    <p>Hi ${admin.name},</p>
    <p>This is a test notification from Cooachly to confirm your email/WhatsApp/video setup is working.</p>
    ${joinLink ? `<p><a href="${joinLink}">Click here to join a test video call</a></p>` : "<p>(Daily.co isn't configured yet, so no video link was generated.)</p>"}
    <p>— Cooachly</p>
  `;

  const emailResult = await sendEmail({ to: admin.email, site: admin.site, subject: "Cooachly test notification", html: emailHtml });
  await logNotification({ userId: admin.id, channel: "EMAIL", kind: "test", result: emailResult });
  const emailStatus = emailResult.skipped ? "not configured" : emailResult.error ? `failed — ${emailResult.error}` : "sent";

  let textChannelStatus: string;
  if (!admin.phone) {
    textChannelStatus = "skipped — no phone number on your account (add one under Settings)";
  } else {
    const results = await sendWhatsApp({ to: admin.phone, body: textBody });
    await Promise.all(results.map((result) => logNotification({ userId: admin.id, channel: result.channel, kind: "test", result })));
    textChannelStatus = results
      .map((result) => {
        const label = result.channel === "SMS" ? "SMS" : "WhatsApp";
        const status = result.skipped ? "not configured" : result.error ? `failed — ${result.error}` : "sent";
        return `${label}: ${status}`;
      })
      .join(". ");
  }

  const pushResult = await sendPushToUser(admin.id, {
    title: "Cooachly test notification",
    body: "Push notifications are working on this device.",
    url: sitePath(admin.site, "/admin"),
  });
  if (!pushResult.skipped) {
    await logNotification({ userId: admin.id, channel: "PUSH", kind: "test", result: pushResult });
  }
  const pushStatus = !isPushConfigured
    ? "not configured"
    : pushResult.skipped
      ? "skipped — enable notifications under Settings on your phone first"
      : pushResult.error
        ? `failed — ${pushResult.error}`
        : "sent";

  const videoStatus = isDailyConfigured
    ? joinLink
      ? "video link included"
      : "video room creation failed"
    : "Daily.co not configured, no link generated";

  return { message: `Email: ${emailStatus}. ${textChannelStatus}. Push: ${pushStatus}. Video: ${videoStatus}.` };
}

/**
 * Separate from sendTestNotification above — that one sends a plain-text
 * WhatsApp message; this exercises the join-nudge's actual voice-call
 * pipeline (OpenAI TTS + Vercel Blob + Twilio Voice) end to end, so an
 * admin can confirm all three pieces work together without waiting for a
 * real session to come up short a party.
 */
export async function sendTestVoiceMessage(): Promise<{ message: string }> {
  const session = await requireRole("ADMIN", "SUPERADMIN");

  const admin = await prisma.user.findUnique({ where: { id: session.userId } });
  if (!admin) return { message: "Admin account not found." };
  if (!admin.phone) return { message: "Add a phone number under Settings first." };

  return sendTestVoiceCall({
    userId: admin.id,
    name: admin.name,
    phone: admin.phone,
    brandName: SITE_CONFIG[admin.site].brandName,
  });
}

/**
 * One-time (but safe to re-run) data repair: clears any BlockedSlot left
 * stranded from before a professor's re-added availability cleared it
 * automatically (see addAvailability) — e.g. a professor who cancelled a
 * day, then removed and re-added a window at that same date/time before this
 * repair existed would otherwise find that slot hidden forever. Covers every
 * professor across both sites in one pass; only ever deletes a block that
 * exactly matches a slot a currently-active availability window would
 * generate right now, so it can't accidentally reveal a slot that's still
 * genuinely cancelled.
 */
export async function repairStaleBlockedSlotsAction(): Promise<{ message: string }> {
  const session = await requireRole("ADMIN", "SUPERADMIN");

  const cleared = await repairStaleBlockedSlots();

  await logAudit({
    site: session.site,
    action: "STALE_BLOCKED_SLOTS_REPAIRED",
    actorId: session.userId,
    detail: `Cleared ${cleared} stale blocked slot(s).`,
  });

  revalidatePath(sitePath(session.site, "/admin/availability"));
  return {
    message: cleared === 0 ? "No stale cancellations found — nothing to fix." : `Cleared ${cleared} stale slot cancellation(s). Affected professors' calendars will show the slots again.`,
  };
}
