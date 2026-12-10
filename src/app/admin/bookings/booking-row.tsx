"use client";

import { useState, useTransition } from "react";
import type { Attachment, Booking, CallAttendanceEvent, NotificationLog, Role, User } from "@prisma/client";
import { extendBooking, deleteBooking, markBookingCompleted, adminCancelBooking } from "@/actions/bookings";
import { sendManualReminder } from "@/actions/reminders";
import { isPastDate } from "@/lib/time";
import { getLiveCallStatus } from "@/lib/bookings";
import { Badge, Button } from "@/components/ui";
import { AttachmentPanel } from "@/components/attachment-panel";
import { NotificationAddresses, DeliveryStatusBadge } from "@/components/notification-addresses";
import { CancelBookingControl } from "@/components/cancel-booking-control";
import { AdminRescheduleControl } from "@/components/admin-reschedule-control";

const KIND_LABEL: Record<string, string> = {
  "12h": "12h reminder",
  "1h": "1h reminder",
  "5m": "5m reminder",
  manual: "Manual reminder",
  instant: "Instant call",
  test: "Test",
  join_nudge: "Join nudge (voice)",
};

const RESCHEDULE_ROLE_LABEL: Record<string, string> = {
  STUDENT: "student",
  PROFESSOR: "professor",
  ADMIN: "admin",
  SUPERADMIN: "admin",
};

/**
 * The bare "Reschedule pending" badge next to Status doesn't say what's
 * actually being proposed — this fills in the detail the Reschedules tab
 * (and anyone scanning any other tab) needs: what time is on the table, who
 * asked, why, or — once resolved — when it last actually moved and by whom.
 * rescheduledAt only ever tracks the *most recent* move (see schema), so
 * there's no history of every past reschedule, just the latest one.
 */
function RescheduleInfo({
  booking,
  viewerTimezone,
}: {
  booking: {
    rescheduleProposedStartAt: Date | null;
    rescheduleProposedBy: Role | null;
    rescheduleProposedReason: string | null;
    rescheduledAt: Date | null;
    rescheduledByRole: Role | null;
  };
  viewerTimezone: string;
}) {
  const dateTimeFormat = new Intl.DateTimeFormat("en-US", { dateStyle: "medium", timeStyle: "short", timeZone: viewerTimezone });
  if (booking.rescheduleProposedStartAt) {
    const proposerLabel = booking.rescheduleProposedBy ? RESCHEDULE_ROLE_LABEL[booking.rescheduleProposedBy] : "someone";
    return (
      <div className="mt-1 text-xs text-black/50 dark:text-white/50">
        Proposed by {proposerLabel} → {dateTimeFormat.format(booking.rescheduleProposedStartAt)}
        {booking.rescheduleProposedReason ? ` — "${booking.rescheduleProposedReason}"` : ""}
      </div>
    );
  }
  if (booking.rescheduledAt) {
    const moverLabel = booking.rescheduledByRole ? RESCHEDULE_ROLE_LABEL[booking.rescheduledByRole] : "someone";
    return (
      <div className="mt-1 text-xs text-black/50 dark:text-white/50">
        Last rescheduled {dateTimeFormat.format(booking.rescheduledAt)} by {moverLabel}
      </div>
    );
  }
  return null;
}

function LiveStatusBadge({
  booking,
  events,
}: {
  booking: { studentId: string; professorId: string; startAt: Date; endAt: Date; status: string };
  events: CallAttendanceEvent[];
}) {
  const status = getLiveCallStatus(booking, events);
  if (!status) return null;

  if (status.kind === "live_both") return <Badge tone="success">Live — both joined</Badge>;
  if (status.kind === "live_waiting") {
    return <Badge tone="warning">Live — waiting on {status.missing === "STUDENT" ? "student" : "professor"}</Badge>;
  }
  return (
    <Badge tone="danger">
      Nobody joined yet ({status.minutesSinceStart}m)
    </Badge>
  );
}

export function AdminBookingRow({
  booking,
  viewerRole,
  viewerTimezone,
}: {
  booking: Booking & {
    student: User;
    professor: User;
    attachments: Attachment[];
    notificationLogs: NotificationLog[];
    callAttendanceEvents: CallAttendanceEvent[];
  };
  viewerRole: Role;
  viewerTimezone: string;
}) {
  const [isPending, startTransition] = useTransition();
  const [showDetails, setShowDetails] = useState(false);
  const isPast = isPastDate(booking.endAt);
  const canExtend = booking.status !== "CANCELLED" && booking.status !== "COMPLETED";
  // Separate from canExtend: a cancelled booking can still be marked complete
  // (e.g. undoing an accidental cancellation after the call actually
  // happened), even though extending/reminding a cancelled session doesn't
  // make sense.
  const canMarkComplete = booking.status !== "COMPLETED";
  const canRemind = booking.status !== "CANCELLED";
  const canDelete = viewerRole === "SUPERADMIN" && booking.status === "CONFIRMED";
  const canAdminCancel = booking.status !== "CANCELLED";
  const canAdminReschedule = booking.status === "PENDING" || booking.status === "CONFIRMED";

  const failedCount = booking.notificationLogs.filter((l) => l.status === "FAILED").length;

  function handleDelete() {
    const confirmed = window.confirm(
      `Permanently delete this confirmed session (${booking.student.name} with ${booking.professor.name})? This also deletes its attachments, reviews, and reminder logs, and emails both of them (CC'd to admins) that it was removed. This cannot be undone.`
    );
    if (!confirmed) return;
    startTransition(() => {
      void deleteBooking(booking.id);
    });
  }

  return (
    <>
      <tr className="border-b border-black/5 last:border-0 dark:border-white/5">
        <td className="whitespace-nowrap px-4 py-1.5">
          {new Intl.DateTimeFormat("en-US", { dateStyle: "medium", timeStyle: "short", timeZone: viewerTimezone }).format(booking.startAt)}
        </td>
        <td className="px-4 py-1.5">{booking.student.name}</td>
        <td className="px-4 py-1.5">{booking.professor.name}</td>
        <td className="px-4 py-1.5">
          <div className="flex flex-wrap items-center gap-1">
            <Badge tone={booking.status === "CANCELLED" ? "danger" : booking.status === "COMPLETED" ? "success" : "default"}>
              {booking.status}
            </Badge>
            <Badge tone={booking.paymentStatus === "UNPAID" ? "warning" : "success"}>{booking.paymentStatus}</Badge>
            {booking.isDemo && <Badge tone="default">Free demo</Badge>}
            {booking.rescheduleProposedStartAt && <Badge tone="warning">Reschedule pending</Badge>}
            <LiveStatusBadge booking={booking} events={booking.callAttendanceEvents} />
          </div>
          <RescheduleInfo booking={booking} viewerTimezone={viewerTimezone} />
        </td>
        <td className="whitespace-nowrap px-4 py-1.5 text-right font-medium">${(booking.priceCents / 100).toFixed(2)}</td>
        <td className="px-4 py-1.5">
          <div className="flex flex-wrap items-center gap-3">
            <button
              type="button"
              onClick={() => setShowDetails((v) => !v)}
              className="whitespace-nowrap text-sm font-medium text-brand-700 hover:underline dark:text-brand-400"
            >
              {showDetails ? "Hide details" : "Details"}
              {failedCount > 0 && (
                <span className="ml-1.5 inline-block rounded-full bg-red-100 px-1.5 py-0.5 text-xs font-semibold text-red-700 dark:bg-red-900/40 dark:text-red-300">
                  {failedCount} failed
                </span>
              )}
            </button>
            {canAdminCancel && (
              <CancelBookingControl bookingId={booking.id} action={adminCancelBooking} label="Cancel" />
            )}
            {canAdminReschedule && (
              <AdminRescheduleControl bookingId={booking.id} defaultTimezone={booking.student.timezone} />
            )}
            {canDelete && (
              <Button variant="danger" disabled={isPending} onClick={handleDelete}>
                Delete
              </Button>
            )}
          </div>
        </td>
      </tr>
      {showDetails && (
        <tr className="border-b border-black/5 bg-black/[0.02] last:border-0 dark:border-white/5 dark:bg-white/[0.03]">
          <td colSpan={6} className="px-4 py-4">
            <div className="grid gap-6 sm:grid-cols-2 lg:grid-cols-5">
              <div>
                <div className="text-xs font-semibold uppercase text-black/40 dark:text-white/40">Video call</div>
                {booking.meetingLink && booking.status !== "CANCELLED" && !isPast ? (
                  <a
                    href={`/api/daily/join/${booking.id}`}
                    className="mt-1 inline-block text-sm font-medium text-brand-700 hover:underline dark:text-brand-400"
                  >
                    Join call →
                  </a>
                ) : (
                  <p className="mt-1 text-sm text-black/40 dark:text-white/40">—</p>
                )}
              </div>

              <div>
                <div className="text-xs font-semibold uppercase text-black/40 dark:text-white/40">Extend session</div>
                {canExtend ? (
                  <div className="mt-1 flex gap-2">
                    <Button
                      variant="secondary"
                      disabled={isPending}
                      onClick={() => startTransition(() => extendBooking(booking.id, 15))}
                    >
                      +15 min
                    </Button>
                    <Button
                      variant="secondary"
                      disabled={isPending}
                      onClick={() => startTransition(() => extendBooking(booking.id, 30))}
                    >
                      +30 min
                    </Button>
                  </div>
                ) : (
                  <p className="mt-1 text-sm text-black/40 dark:text-white/40">—</p>
                )}
              </div>

              <div>
                <div className="text-xs font-semibold uppercase text-black/40 dark:text-white/40">Reminder</div>
                {canRemind ? (
                  <Button
                    variant="secondary"
                    className="mt-1"
                    disabled={isPending}
                    onClick={() => startTransition(() => sendManualReminder(booking.id))}
                  >
                    Send reminder now
                  </Button>
                ) : (
                  <p className="mt-1 text-sm text-black/40 dark:text-white/40">—</p>
                )}
              </div>

              <div>
                <div className="text-xs font-semibold uppercase text-black/40 dark:text-white/40">Files</div>
                <div className="mt-1">
                  <AttachmentPanel
                    bookingId={booking.id}
                    attachments={booking.attachments}
                    canUploadTest={booking.status !== "CANCELLED"}
                    canUploadAnswer={false}
                    canDelete
                  />
                </div>
              </div>

              <div>
                <div className="text-xs font-semibold uppercase text-black/40 dark:text-white/40">Completion</div>
                {canMarkComplete ? (
                  <Button
                    variant="secondary"
                    className="mt-1"
                    disabled={isPending}
                    onClick={() => startTransition(() => markBookingCompleted(booking.id))}
                  >
                    {booking.status === "CANCELLED" ? "Mark complete (undo cancel)" : "Mark complete"}
                  </Button>
                ) : (
                  <p className="mt-1 text-sm text-black/40 dark:text-white/40">—</p>
                )}
              </div>
            </div>

            <div className="mt-4 border-t border-black/10 pt-3 dark:border-white/10">
              <div className="text-xs font-semibold uppercase text-black/40 dark:text-white/40">Record</div>
              <p className="mt-1 text-sm text-black/60 dark:text-white/60">
                Created{" "}
                {new Intl.DateTimeFormat("en-US", { dateStyle: "medium", timeStyle: "short", timeZone: viewerTimezone }).format(
                  booking.createdAt
                )}
                {booking.notes ? ` — ${booking.notes}` : ""}
              </p>
            </div>

            <div className="mt-4 border-t border-black/10 pt-3 dark:border-white/10">
              <div className="text-xs font-semibold uppercase text-black/40 dark:text-white/40">Reminder log</div>
              {booking.notificationLogs.length === 0 ? (
                <p className="mt-1 text-sm text-black/40 dark:text-white/40">No reminders sent yet.</p>
              ) : (
                <div className="mt-2 space-y-1.5">
                  {booking.notificationLogs.map((log) => (
                    <div key={log.id} className="flex flex-wrap items-center gap-2 text-xs">
                      <Badge tone={log.status === "SENT" ? "success" : log.status === "FAILED" ? "danger" : "default"}>
                        {log.status}
                      </Badge>
                      <span className="font-medium">{KIND_LABEL[log.kind] ?? log.kind}</span>
                      <span className="text-black/50 dark:text-white/50">{log.channel}</span>
                      <NotificationAddresses log={log} />
                      <DeliveryStatusBadge log={log} />
                      <span className="text-black/40 dark:text-white/40">
                        {new Intl.DateTimeFormat("en-US", { dateStyle: "medium", timeStyle: "short", timeZone: viewerTimezone }).format(
                          log.createdAt
                        )}
                      </span>
                      {log.error && <span className="text-red-600 dark:text-red-400">— {log.error}</span>}
                    </div>
                  ))}
                </div>
              )}
            </div>
          </td>
        </tr>
      )}
    </>
  );
}
