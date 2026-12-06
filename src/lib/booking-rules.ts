// Shared between the (server-only) booking action and the client-side
// booking calendar, so it can't depend on "server-only" itself.
export const DEMO_SESSION_LENGTH_MINUTES = 30;

// Per calendar month, per person — applies equally to students and
// professors. An admin/superadmin acting on a booking (adminCancelBooking,
// adminRescheduleBooking, etc.) goes through entirely separate actions that
// never check these, so admin changes are never limited.
export const MAX_RESCHEDULES_PER_MONTH: number = 2;
export const MAX_CANCELLATIONS_PER_MONTH: number = 1;

// A student can't cancel or (propose a) reschedule a session once it's this
// close to starting — gives the professor a stable, final schedule for the
// next day. Professors aren't held to this: they can still cancel/reschedule
// on short notice when they need to.
export const STUDENT_CHANGE_CUTOFF_HOURS = 23;

export function isPastStudentChangeCutoff(startAt: Date, now: Date = new Date()): boolean {
  return startAt.getTime() - now.getTime() < STUDENT_CHANGE_CUTOFF_HOURS * 60 * 60 * 1000;
}

// A student who's past the cutoff above isn't locked out entirely — they can
// still cancel or propose a reschedule inside the notice window, but only up
// to this many times per calendar month, combined across both (one late
// cancellation and one late reschedule, or two of either, use up the same
// allowance). This is separate from — and on top of — the normal
// MAX_CANCELLATIONS_PER_MONTH/MAX_RESCHEDULES_PER_MONTH quotas above, which
// still cap the overall count either way. The professor and admins are
// flagged by email whenever this allowance is used, since it's an exception
// to the usual notice period.
export const LATE_CHANGE_ALLOWANCE_PER_MONTH: number = 2;
