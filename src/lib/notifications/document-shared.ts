import "server-only";
import type { Booking, User } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { sendEmail } from "./email";
import { sendWhatsAppDocumentShared, isDocumentSharedWhatsAppConfigured } from "./sms";
import { logNotification } from "./log";
import { SITE_CONFIG } from "@/lib/site";

type BookingWithParties = Booking & { student: User; professor: User };

/**
 * Notifies the student, professor, and every active admin on the site that
 * a document was shared on a booking — everyone except whoever actually
 * uploaded it (they already know). WhatsApp if the recipient has a phone
 * number on file AND the "document_upload" Content Template is approved and
 * configured (TWILIO_DOCUMENT_CONTENT_SID), email otherwise — not both,
 * since the file link is the whole point either way and this is meant to
 * add one notification per person, not double up on it. Until the template
 * is approved, everyone gets email regardless of phone number.
 */
export async function sendDocumentSharedNotification(
  booking: BookingWithParties,
  opts: { fileName: string; fileUrl: string; uploadedById: string }
) {
  const admins = await prisma.user.findMany({
    where: { role: "ADMIN", isActive: true, site: booking.professor.site },
  });
  const pairName = `${booking.student.name} & ${booking.professor.name}`;

  const recipients: { user: User; peerLabel: string }[] = [
    { user: booking.student, peerLabel: booking.professor.name },
    { user: booking.professor, peerLabel: booking.student.name },
    ...admins.map((admin) => ({ user: admin, peerLabel: pairName })),
  ].filter((r) => r.user.isActive && r.user.id !== opts.uploadedById);

  await Promise.all(recipients.map((r) => notifyOne(r.user, r.peerLabel, booking, opts)));
}

async function notifyOne(
  person: User,
  peerLabel: string,
  booking: BookingWithParties,
  opts: { fileName: string; fileUrl: string }
) {
  const brandName = SITE_CONFIG[person.site].brandName;
  const body = `Hi ${person.name}, a document was shared for your ${brandName} session with ${peerLabel}: "${opts.fileName}". View it here: ${opts.fileUrl}`;

  if (person.phone && isDocumentSharedWhatsAppConfigured) {
    const result = await sendWhatsAppDocumentShared({
      to: person.phone,
      body,
      variables: { recipientName: person.name, peerName: peerLabel, fileName: opts.fileName, fileUrl: opts.fileUrl },
    });
    await logNotification({ bookingId: booking.id, userId: person.id, channel: "WHATSAPP", kind: "document_shared", result });
    return;
  }

  const result = await sendEmail({
    to: person.email,
    site: person.site,
    subject: `A document was shared for your session with ${peerLabel}`,
    html: `
      <p>Hi ${person.name},</p>
      <p>A document was shared for your session with <strong>${peerLabel}</strong>: <strong>${opts.fileName}</strong>.</p>
      <p><a href="${opts.fileUrl}">View the document</a></p>
      <p>— ${brandName}</p>
    `,
  });
  await logNotification({ bookingId: booking.id, userId: person.id, channel: "EMAIL", kind: "document_shared", result });
}
