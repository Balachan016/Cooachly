import "server-only";
import type { Booking, User } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { sendEmail, isEmailConfigured } from "./email";
import { sendWhatsAppCancelReschedule } from "./sms";
import { logNotification } from "./log";
import { getAdminCcEmails } from "./admin-recipients";
import { formatWhenFor } from "./format";
import { SITE_CONFIG, sitePath } from "@/lib/site";
import { getAppUrl } from "@/lib/url";
import { resolveJoinLink } from "@/lib/daily";
import { buildIcsCalendar, googleCalendarLink, icsBookingUid } from "@/lib/ics";
import { STUDENT_CHANGE_CUTOFF_HOURS, LATE_CHANGE_ALLOWANCE_PER_MONTH } from "@/lib/booking-rules";

type BookingWithParties = Booking & { student: User; professor: User };

/**
 * Fans the WhatsApp cancel/reschedule notice out to the student, the
 * professor, and every active admin on the site — additive on top of the
 * emails below, not a replacement, since those already go out regardless.
 * Anyone without a phone number on file is just skipped (they already got
 * the email); sendWhatsAppCancelReschedule itself skips (and logs as
 * skipped) if the template isn't configured yet.
 */
async function sendCancelRescheduleWhatsApp(booking: BookingWithParties, kind: "cancelled" | "rescheduled") {
  const admins = await prisma.user.findMany({
    where: { role: "ADMIN", isActive: true, site: booking.professor.site },
  });
  const pairName = `${booking.student.name} & ${booking.professor.name}`;
  const appUrl = await getAppUrl();

  const recipients: { user: User; peerLabel: string; link: string }[] = [
    { user: booking.student, peerLabel: booking.professor.name, link: `${appUrl}${sitePath(booking.student.site, "/student/bookings")}` },
    { user: booking.professor, peerLabel: booking.student.name, link: `${appUrl}${sitePath(booking.professor.site, "/professor/bookings")}` },
    ...admins.map((admin) => ({ user: admin, peerLabel: pairName, link: `${appUrl}${sitePath(admin.site, "/admin/bookings")}` })),
  ].filter((r) => r.user.isActive && r.user.phone);

  await Promise.all(
    recipients.map(async (r) => {
      const result = await sendWhatsAppCancelReschedule({
        to: r.user.phone!,
        variables: { recipientName: r.user.name, peerLabel: r.peerLabel, link: r.link },
      });
      await logNotification({
        bookingId: booking.id,
        userId: r.user.id,
        channel: "WHATSAPP",
        kind: kind === "cancelled" ? "booking_cancelled" : "booking_rescheduled",
        result,
      });
    })
  );
}

function eventSummary(booking: BookingWithParties) {
  return `${booking.student.name} & ${booking.professor.name} — ${SITE_CONFIG[booking.student.site].brandName}`;
}

/** One resolveJoinLink lookup per booking, shared by sessionListHtml and icsAttachment below instead of each resolving it separately. */
async function resolveJoinLinks(bookings: BookingWithParties[]): Promise<Map<string, string | null>> {
  const entries = await Promise.all(bookings.map(async (b) => [b.id, await resolveJoinLink(b)] as const));
  return new Map(entries);
}

/** Single-booking shorthand for the functions below that only ever handle one booking at a time. */
async function resolveJoinLinkMap(booking: BookingWithParties): Promise<Map<string, string | null>> {
  return new Map([[booking.id, await resolveJoinLink(booking)]]);
}

function sessionListHtml(bookings: BookingWithParties[], timezone: string, joinLinks: Map<string, string | null>) {
  return `<ul>${bookings
    .map((b) => {
      const joinLink = joinLinks.get(b.id) ?? null;
      const calendarLink = googleCalendarLink({
        start: b.startAt,
        end: b.endAt,
        summary: eventSummary(b),
        description: joinLink ? `Join: ${joinLink}` : undefined,
        location: joinLink ?? undefined,
      });
      return `<li>${formatWhenFor(b.startAt, timezone)}${joinLink ? ` — <a href="${joinLink}">Join the session</a>` : ""} — <a href="${calendarLink}">Add to Google Calendar</a></li>`;
    })
    .join("")}</ul>`;
}

function icsAttachment(
  bookings: BookingWithParties[],
  joinLinks: Map<string, string | null>,
  opts: { method?: "PUBLISH" | "CANCEL"; sequence?: number } = {}
) {
  const ics = buildIcsCalendar(
    bookings.map((b) => {
      const joinLink = joinLinks.get(b.id) ?? null;
      return {
        uid: icsBookingUid(b.id),
        start: b.startAt,
        end: b.endAt,
        summary: eventSummary(b),
        description: joinLink ? `Join: ${joinLink}` : undefined,
        location: joinLink ?? undefined,
        status: opts.method === "CANCEL" ? ("CANCELLED" as const) : ("CONFIRMED" as const),
        sequence: opts.sequence,
      };
    }),
    opts
  );
  return [{ filename: "session.ics", content: Buffer.from(ics).toString("base64"), contentType: "text/calendar" }];
}

/**
 * Sent once one or more bookings for the same student/professor pair are
 * actually confirmed (immediately for free/subscription/no-Stripe bookings,
 * or from the Stripe webhook once payment clears). Both the student and
 * professor get one email covering every session confirmed in that pass.
 * Admins are CC'd on the student's copy only (not the professor's too) —
 * one admin copy per event, covering both names, instead of two duplicates.
 */
export async function sendBookingConfirmation(bookings: BookingWithParties[]) {
  if (!isEmailConfigured || bookings.length === 0) return;

  const sorted = [...bookings].sort((a, b) => a.startAt.getTime() - b.startAt.getTime());
  const [first] = sorted;
  const brandName = SITE_CONFIG[first.student.site].brandName;
  const countWord = sorted.length === 1 ? "session" : `${sorted.length} sessions`;
  const verb = sorted.length === 1 ? "is" : "are";

  const adminEmails = getAdminCcEmails();
  const joinLinks = await resolveJoinLinks(sorted);

  // Disabled accounts get no booking-lifecycle emails — only send to each
  // side if their account is currently active.
  if (first.student.isActive) {
    const studentResult = await sendEmail({
      to: first.student.email,
      cc: adminEmails,
      site: first.student.site,
      subject: `Your ${countWord} with ${first.professor.name} ${verb} confirmed`,
      html: `
        <p>Hi ${first.student.name},</p>
        <p>Your ${countWord} with <strong>${first.professor.name}</strong> ${verb} confirmed:</p>
        ${sessionListHtml(sorted, first.student.timezone, joinLinks)}
        <p>A calendar file is attached — open it to block the time, or use the "Add to Google Calendar" link above.</p>
        <p>— ${brandName}</p>
      `,
      attachments: icsAttachment(sorted, joinLinks),
    });
    for (const booking of sorted) {
      await logNotification({
        bookingId: booking.id,
        userId: booking.student.id,
        channel: "EMAIL",
        kind: "booking_confirmation",
        result: studentResult,
      });
    }
  }

  if (first.professor.isActive) {
    const professorResult = await sendEmail({
      to: first.professor.email,
      site: first.professor.site,
      subject: `${countWord === "session" ? "New session" : `${sorted.length} new sessions`} booked with ${first.student.name}`,
      html: `
        <p>Hi ${first.professor.name},</p>
        <p>Your ${countWord} with <strong>${first.student.name}</strong> ${verb} confirmed:</p>
        ${sessionListHtml(sorted, first.professor.timezone, joinLinks)}
        <p>A calendar file is attached — open it to block the time, or use the "Add to Google Calendar" link above.</p>
        <p>— ${brandName}</p>
      `,
      attachments: icsAttachment(sorted, joinLinks),
    });
    for (const booking of sorted) {
      await logNotification({
        bookingId: booking.id,
        userId: booking.professor.id,
        channel: "EMAIL",
        kind: "booking_confirmation",
        result: professorResult,
      });
    }
  }
}

/**
 * Sent when a student or professor reschedules a booking to a new time. Both
 * the student and professor get an email showing who requested it, the old
 * and new time, and their stated reason (if any). Admins are CC'd on the
 * student's copy only, same as sendBookingConfirmation — one admin copy per
 * event instead of two duplicates.
 */
export async function sendBookingRescheduledEmail(
  booking: BookingWithParties,
  previousStartAt: Date,
  opts: {
    requestedBy: "STUDENT" | "PROFESSOR" | "ADMIN";
    requestedByName?: string;
    reason?: string;
    lateChange?: boolean;
  } = {
    requestedBy: "STUDENT",
  }
) {
  await sendCancelRescheduleWhatsApp(booking, "rescheduled");

  if (!isEmailConfigured) return;

  const brandName = SITE_CONFIG[booking.student.site].brandName;
  const joinLinks = await resolveJoinLinkMap(booking);
  const joinLink = joinLinks.get(booking.id) ?? null;
  const joinLine = joinLink ? `<p><a href="${joinLink}">Join the session</a></p>` : "";
  const calendarLink = googleCalendarLink({
    start: booking.startAt,
    end: booking.endAt,
    summary: eventSummary(booking),
    description: joinLink ? `Join: ${joinLink}` : undefined,
    location: joinLink ?? undefined,
  });
  const calendarLine = `<p>Calendar updated — a new .ics is attached, or <a href="${calendarLink}">add the new time to Google Calendar</a>.</p>`;
  const adminEmails = getAdminCcEmails();
  const requestedByName =
    opts.requestedByName ?? (opts.requestedBy === "STUDENT" ? booking.student.name : booking.professor.name);
  const reasonLine = opts.reason
    ? `<p><strong>Reason given:</strong> ${opts.reason}</p>`
    : "";
  const lateChangeLine = opts.lateChange
    ? `<p><strong>Note:</strong> this was a late reschedule — proposed within ${STUDENT_CHANGE_CUTOFF_HOURS} hours of the session, using one of the student's ${LATE_CHANGE_ALLOWANCE_PER_MONTH} monthly exceptions to the usual notice period.</p>`
    : "";

  if (booking.student.isActive) {
    const studentResult = await sendEmail({
      to: booking.student.email,
      cc: adminEmails,
      site: booking.student.site,
      subject: `Your session with ${booking.professor.name} was rescheduled`,
      html: `
        <p>Hi ${booking.student.name},</p>
        <p>Your session with <strong>${booking.professor.name}</strong> was moved from
        <strong>${formatWhenFor(previousStartAt, booking.student.timezone)}</strong> to
        <strong>${formatWhenFor(booking.startAt, booking.student.timezone)}</strong>, requested by ${requestedByName}.</p>
        ${reasonLine}
        ${lateChangeLine}
        ${joinLine}
        ${calendarLine}
        <p>— ${brandName}</p>
      `,
      attachments: icsAttachment([booking], joinLinks, { sequence: 1 }),
    });
    await logNotification({
      bookingId: booking.id,
      userId: booking.student.id,
      channel: "EMAIL",
      kind: "booking_rescheduled",
      result: studentResult,
    });
  }

  if (booking.professor.isActive) {
    const professorResult = await sendEmail({
      to: booking.professor.email,
      site: booking.professor.site,
      subject: `Session with ${booking.student.name} was rescheduled`,
      html: `
        <p>Hi ${booking.professor.name},</p>
        <p>Your session with <strong>${booking.student.name}</strong> was moved from
        <strong>${formatWhenFor(previousStartAt, booking.professor.timezone)}</strong> to
        <strong>${formatWhenFor(booking.startAt, booking.professor.timezone)}</strong>, requested by ${requestedByName}.</p>
        ${reasonLine}
        ${lateChangeLine}
        ${joinLine}
        ${calendarLine}
        <p>— ${brandName}</p>
      `,
      attachments: icsAttachment([booking], joinLinks, { sequence: 1 }),
    });
    await logNotification({
      bookingId: booking.id,
      userId: booking.professor.id,
      channel: "EMAIL",
      kind: "booking_rescheduled",
      result: professorResult,
    });
  }
}

/**
 * Sent to the OTHER party when a student or professor proposes moving a
 * booking to a new time — the session stays at its current time until they
 * accept. CC'd via getAdminCcEmails(), same as every other booking
 * lifecycle notification.
 */
export async function sendRescheduleProposedEmail(
  booking: BookingWithParties,
  opts: { proposedBy: "STUDENT" | "PROFESSOR"; proposedStartAt: Date; reason: string; lateChange?: boolean }
) {
  if (!isEmailConfigured) return;

  const brandName = SITE_CONFIG[booking.student.site].brandName;
  const adminEmails = getAdminCcEmails();
  const proposerName = opts.proposedBy === "STUDENT" ? booking.student.name : booking.professor.name;
  const recipient = opts.proposedBy === "STUDENT" ? booking.professor : booking.student;
  if (!recipient.isActive) return;
  const appUrl = await getAppUrl();
  const reviewUrl = `${appUrl}${sitePath(recipient.site, recipient.id === booking.studentId ? "/student/bookings" : "/professor/bookings")}`;
  const lateChangeLine = opts.lateChange
    ? `<p><strong>Note:</strong> this was proposed within ${STUDENT_CHANGE_CUTOFF_HOURS} hours of the session, using one of the student's ${LATE_CHANGE_ALLOWANCE_PER_MONTH} monthly exceptions to the usual notice period.</p>`
    : "";

  const result = await sendEmail({
    to: recipient.email,
    cc: adminEmails,
    site: recipient.site,
    subject: `${proposerName} proposed a new time for your session`,
    html: `
      <p>Hi ${recipient.name},</p>
      <p><strong>${proposerName}</strong> proposed moving your session from
      <strong>${formatWhenFor(booking.startAt, recipient.timezone)}</strong> to
      <strong>${formatWhenFor(opts.proposedStartAt, recipient.timezone)}</strong>.</p>
      <p><strong>Reason given:</strong> ${opts.reason}</p>
      ${lateChangeLine}
      <p>The session stays at its current time until you accept or decline.</p>
      <p><a href="${reviewUrl}">Review and respond</a></p>
      <p>— ${brandName}</p>
    `,
  });
  await logNotification({ bookingId: booking.id, userId: recipient.id, channel: "EMAIL", kind: "reschedule_proposed", result });
}

/**
 * Sent to the proposer when their reschedule proposal is declined (by the
 * other party) or withdrawn (by themselves, in which case this is skipped —
 * see callers).
 */
export async function sendRescheduleDeclinedEmail(
  booking: BookingWithParties,
  opts: { proposedBy: "STUDENT" | "PROFESSOR"; proposedStartAt: Date; declinedByName: string }
) {
  if (!isEmailConfigured) return;

  const brandName = SITE_CONFIG[booking.student.site].brandName;
  const adminEmails = getAdminCcEmails();
  const proposer = opts.proposedBy === "STUDENT" ? booking.student : booking.professor;
  if (!proposer.isActive) return;

  const result = await sendEmail({
    to: proposer.email,
    cc: adminEmails,
    site: proposer.site,
    subject: `Your proposed new time was declined`,
    html: `
      <p>Hi ${proposer.name},</p>
      <p>${opts.declinedByName} declined your proposal to move the session to
      <strong>${formatWhenFor(opts.proposedStartAt, proposer.timezone)}</strong>. The session stays at its
      current time: <strong>${formatWhenFor(booking.startAt, proposer.timezone)}</strong>.</p>
      <p>— ${brandName}</p>
    `,
  });
  await logNotification({ bookingId: booking.id, userId: proposer.id, channel: "EMAIL", kind: "reschedule_declined", result });
}

/**
 * Sent when a student or professor cancels a booking, with their stated
 * reason. Both parties get an email; admins are CC'd on the student's copy
 * only, same as every other two-party booking lifecycle notification.
 */
export async function sendBookingCancelledEmail(
  booking: BookingWithParties,
  opts: { cancelledByName: string; reason?: string; lateChange?: boolean }
) {
  await sendCancelRescheduleWhatsApp(booking, "cancelled");

  if (!isEmailConfigured) return;

  const brandName = SITE_CONFIG[booking.student.site].brandName;
  const adminEmails = getAdminCcEmails();
  const joinLinks = await resolveJoinLinkMap(booking);
  const cancelledByName = opts.cancelledByName;
  const reasonLine = opts.reason ? `<p><strong>Reason given:</strong> ${opts.reason}</p>` : "";
  const lateChangeLine = opts.lateChange
    ? `<p><strong>Note:</strong> this was a late cancellation — within ${STUDENT_CHANGE_CUTOFF_HOURS} hours of the session, using one of the student's ${LATE_CHANGE_ALLOWANCE_PER_MONTH} monthly exceptions to the usual notice period.</p>`
    : "";

  if (booking.student.isActive) {
    const whenForStudent = formatWhenFor(booking.startAt, booking.student.timezone);
    const studentResult = await sendEmail({
      to: booking.student.email,
      cc: adminEmails,
      site: booking.student.site,
      subject: `Your session with ${booking.professor.name} on ${whenForStudent} was cancelled`,
      html: `
        <p>Hi ${booking.student.name},</p>
        <p>Your session with <strong>${booking.professor.name}</strong> on <strong>${whenForStudent}</strong>
        has been cancelled by ${cancelledByName}.</p>
        ${reasonLine}
        ${lateChangeLine}
        <p>A calendar cancellation is attached — open it to remove the session from your calendar.</p>
        <p>If you have questions about this, please get in touch with us.</p>
        <p>— ${brandName}</p>
      `,
      attachments: icsAttachment([booking], joinLinks, { method: "CANCEL" }),
    });
    await logNotification({
      bookingId: booking.id,
      userId: booking.student.id,
      channel: "EMAIL",
      kind: "booking_cancelled",
      result: studentResult,
    });
  }

  if (booking.professor.isActive) {
    const whenForProfessor = formatWhenFor(booking.startAt, booking.professor.timezone);
    const professorResult = await sendEmail({
      to: booking.professor.email,
      site: booking.professor.site,
      subject: `Session with ${booking.student.name} on ${whenForProfessor} was cancelled`,
      html: `
        <p>Hi ${booking.professor.name},</p>
        <p>The session with <strong>${booking.student.name}</strong> on <strong>${whenForProfessor}</strong>
        has been cancelled by ${cancelledByName}.</p>
        ${reasonLine}
        ${lateChangeLine}
        <p>A calendar cancellation is attached — open it to remove the session from your calendar.</p>
        <p>If you have questions about this, please get in touch with us.</p>
        <p>— ${brandName}</p>
      `,
      attachments: icsAttachment([booking], joinLinks, { method: "CANCEL" }),
    });
    await logNotification({
      bookingId: booking.id,
      userId: booking.professor.id,
      channel: "EMAIL",
      kind: "booking_cancelled",
      result: professorResult,
    });
  }
}

/**
 * Sent after a superadmin permanently deletes a confirmed booking. The
 * booking row is already gone by the time this runs, so these logs aren't
 * tied back to a bookingId (there's nothing left to cascade from).
 */
export async function sendBookingDeletedEmail(booking: BookingWithParties) {
  if (!isEmailConfigured) return;

  const brandName = SITE_CONFIG[booking.student.site].brandName;
  const adminEmails = getAdminCcEmails();
  const joinLinks = await resolveJoinLinkMap(booking);

  if (booking.student.isActive) {
    const whenForStudent = formatWhenFor(booking.startAt, booking.student.timezone);
    const studentResult = await sendEmail({
      to: booking.student.email,
      cc: adminEmails,
      site: booking.student.site,
      subject: `Your session with ${booking.professor.name} on ${whenForStudent} was removed`,
      html: `
        <p>Hi ${booking.student.name},</p>
        <p>Your session with <strong>${booking.professor.name}</strong> scheduled for <strong>${whenForStudent}</strong>
        has been removed by the ${brandName} team.</p>
        <p>A calendar cancellation is attached — open it to remove the session from your calendar.</p>
        <p>If you have questions about this, please get in touch with us.</p>
        <p>— ${brandName}</p>
      `,
      attachments: icsAttachment([booking], joinLinks, { method: "CANCEL" }),
    });
    await logNotification({
      userId: booking.student.id,
      channel: "EMAIL",
      kind: "booking_deleted",
      result: studentResult,
    });
  }

  if (booking.professor.isActive) {
    const whenForProfessor = formatWhenFor(booking.startAt, booking.professor.timezone);
    const professorResult = await sendEmail({
      to: booking.professor.email,
      site: booking.professor.site,
      subject: `Session with ${booking.student.name} on ${whenForProfessor} was removed`,
      html: `
        <p>Hi ${booking.professor.name},</p>
        <p>The session with <strong>${booking.student.name}</strong> scheduled for <strong>${whenForProfessor}</strong>
        has been removed by the ${brandName} team.</p>
        <p>A calendar cancellation is attached — open it to remove the session from your calendar.</p>
        <p>If you have questions about this, please get in touch with us.</p>
        <p>— ${brandName}</p>
      `,
      attachments: icsAttachment([booking], joinLinks, { method: "CANCEL" }),
    });
    await logNotification({
      userId: booking.professor.id,
      channel: "EMAIL",
      kind: "booking_deleted",
      result: professorResult,
    });
  }
}
