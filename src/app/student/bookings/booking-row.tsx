"use client";

import { useState } from "react";
import type { Attachment, Booking, Review, User } from "@prisma/client";
import { Badge } from "@/components/ui";
import { AttachmentPanel } from "@/components/attachment-panel";
import { ReviewForm } from "@/components/review-form";
import { RescheduleControl } from "@/components/reschedule-control";
import { CancelBookingControl } from "@/components/cancel-booking-control";
import { STUDENT_CHANGE_CUTOFF_HOURS, LATE_CHANGE_ALLOWANCE_PER_MONTH, isPastStudentChangeCutoff } from "@/lib/booking-rules";

export function StudentBookingRow({
  booking,
  isPast,
  canJoin,
  canCancel,
  lateChangesRemaining,
  viewerTimezone,
}: {
  booking: Booking & { professor: User; attachments: Attachment[]; reviews: Review[] };
  isPast: boolean;
  canJoin: boolean;
  /** False once this student has used all their cancellations for the calendar month. */
  canCancel: boolean;
  /** How many of this student's LATE_CHANGE_ALLOWANCE_PER_MONTH exceptions are left this month. */
  lateChangesRemaining: number;
  viewerTimezone: string;
}) {
  const [showDetails, setShowDetails] = useState(false);
  const myReview = booking.reviews.find((r) => r.raterId === booking.studentId);
  const pastCutoff = isPastStudentChangeCutoff(booking.startAt);
  const canUseLateException = pastCutoff && lateChangesRemaining > 0;
  const canModify =
    !isPast && (!pastCutoff || canUseLateException) && booking.status !== "CANCELLED" && booking.status !== "COMPLETED";
  const hasDetails = booking.status !== "CANCELLED" || booking.attachments.length > 0;

  return (
    <div className="px-4 py-2">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <span className="font-medium">{booking.professor.name}</span>
        <span className="text-sm text-black/50 dark:text-white/50">
          {new Intl.DateTimeFormat("en-US", { dateStyle: "medium", timeStyle: "short", timeZone: viewerTimezone }).format(booking.startAt)}
        </span>
        <Badge tone={booking.status === "CANCELLED" ? "danger" : booking.status === "COMPLETED" ? "success" : "default"}>
          {booking.status}
        </Badge>
        <Badge tone={booking.paymentStatus === "UNPAID" ? "warning" : "success"}>{booking.paymentStatus}</Badge>
        {canJoin && booking.meetingLink && (
          <a
            href={`/api/daily/join/${booking.id}`}
            className="text-sm font-medium text-brand-700 hover:underline dark:text-brand-400"
          >
            Join video call →
          </a>
        )}
        <div className="ml-auto flex flex-wrap items-center gap-2">
          {canModify && (
            <>
              {canCancel ? (
                <CancelBookingControl bookingId={booking.id} />
              ) : (
                <span className="text-xs text-black/40 dark:text-white/40">
                  No cancellations left this month
                </span>
              )}
              <RescheduleControl
                bookingId={booking.id}
                viewerRole="STUDENT"
                viewerTimezone={viewerTimezone}
                proposedStartAt={booking.rescheduleProposedStartAt}
                proposedBy={booking.rescheduleProposedBy}
                proposedReason={booking.rescheduleProposedReason}
              />
            </>
          )}
          {!isPast && pastCutoff && !canUseLateException && booking.status !== "CANCELLED" && booking.status !== "COMPLETED" && (
            <span className="text-xs text-black/40 dark:text-white/40">
              Too close to start to cancel or reschedule (under {STUDENT_CHANGE_CUTOFF_HOURS}h)
            </span>
          )}
          {canModify && canUseLateException && (
            <span className="text-xs text-amber-600 dark:text-amber-400">
              Under {STUDENT_CHANGE_CUTOFF_HOURS}h — using one of your {LATE_CHANGE_ALLOWANCE_PER_MONTH} late
              exceptions this month ({lateChangesRemaining} left)
            </span>
          )}
          {hasDetails && (
            <button
              type="button"
              onClick={() => setShowDetails((v) => !v)}
              className="text-sm font-medium text-brand-700 hover:underline dark:text-brand-400"
            >
              {showDetails ? "Hide details" : "Details"}
            </button>
          )}
        </div>
      </div>

      {showDetails && hasDetails && (
        <div className="mt-2 border-t border-black/5 pt-2 dark:border-white/5">
          {booking.meetingLink && booking.status !== "CANCELLED" && !canJoin && !isPast && (
            <p className="text-sm text-black/40 dark:text-white/40">Join link opens 5 minutes before your session.</p>
          )}
          {booking.status !== "CANCELLED" && (
            <AttachmentPanel
              bookingId={booking.id}
              attachments={booking.attachments}
              canUploadTest={false}
              canUploadAnswer={true}
            />
          )}
          {booking.status === "COMPLETED" && (
            <ReviewForm
              bookingId={booking.id}
              revieweeLabel={booking.professor.name}
              existingRating={myReview?.rating}
              existingComment={myReview?.comment}
              existingJoinedOnTime={myReview?.joinedOnTime}
              existingExplainedClearly={myReview?.explainedClearly}
              existingStayedOnTopic={myReview?.stayedOnTopic}
            />
          )}
        </div>
      )}
    </div>
  );
}
