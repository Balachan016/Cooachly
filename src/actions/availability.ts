"use server";

import * as z from "zod";
import { addDays, addMinutes, isBefore, startOfDay } from "date-fns";
import { fromZonedTime } from "date-fns-tz";
import { revalidatePath } from "next/cache";
import { prisma } from "@/lib/prisma";
import { requireRole } from "@/lib/dal";
import { sitePath } from "@/lib/site";
import { resolveAvailabilityPeriod, isAvailabilityPeriodAllowed, type AvailabilityPeriod } from "@/lib/availability-period";
import { getSlotsWithStatus } from "@/lib/scheduling";
import { unblockSlots } from "@/lib/blocked-slots";

const AvailabilitySchema = z
  .object({
    mode: z.enum(["recurring", "oneTime"]).default("recurring"),
    periodKey: z.enum(["current", "next"]).default("current"),
    dayOfWeeks: z.array(z.coerce.number().int().min(0).max(6)).default([]),
    date: z
      .string()
      .regex(/^\d{4}-\d{2}-\d{2}$/)
      .optional(),
    startTime: z.string().regex(/^\d{2}:\d{2}$/),
    endTime: z.string().regex(/^\d{2}:\d{2}$/),
    timezone: z.string().min(1),
    sessionLengthMinutes: z.coerce.number().int().refine((v) => [30, 45, 60, 75, 90].includes(v), {
      message: "Session length must be 30, 45, 60, 75, or 90 minutes.",
    }),
  })
  .refine((data) => (data.mode === "recurring" ? data.dayOfWeeks.length > 0 : Boolean(data.date)), {
    message: "Pick at least one day of week (weekly) or a date (one-time).",
  });

// Cooachly Arts classes are fixed at 30 minutes — enforced here (not just in
// the Arts availability form) so a crafted request can't set another length.
const ARTS_SESSION_LENGTH_MINUTES = 30;

function periodFromDateString(date: string): AvailabilityPeriod {
  const [year, month] = date.split("-").map(Number);
  return { year, month };
}

// How far ahead a newly (re)added window's slots are searched for a stale
// BlockedSlot to clear — matches scheduling.ts's own look-ahead, since a
// slot further out than that wouldn't be shown (or bookable) anyway.
const UNBLOCK_LOOKAHEAD_DAYS = 70;

function formatDateOnly(date: Date): string {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

/**
 * Every slot instant a single newly-(re)created availability row would
 * generate over the next ~10 weeks — mirrors the same date-matching and
 * time-stepping getSlotsWithStatus uses to expand a window into slots, kept
 * as its own copy here (consistent with the existing scheduling.ts /
 * person-overview-calendar.ts / admin-overview-calendar.ts split) since this
 * one only needs the bare instants, not full AvailableSlot rows. Used right
 * after creating the row to clear any stale BlockedSlot left over from an
 * earlier "Cancel day" at the same exact time.
 */
function slotStartsForNewAvailability(row: {
  date: Date | null;
  dayOfWeek: number | null;
  periodYear: number;
  periodMonth: number;
  startTime: string;
  endTime: string;
  timezone: string;
  sessionLengthMinutes: number;
}): Date[] {
  const now = new Date();
  const windowEnd = addDays(now, UNBLOCK_LOOKAHEAD_DAYS);
  const starts: Date[] = [];

  for (let cursor = startOfDay(now); isBefore(cursor, windowEnd); cursor = addDays(cursor, 1)) {
    const dateStr = formatDateOnly(cursor);
    const matches = row.date
      ? formatDateOnly(row.date) === dateStr
      : row.dayOfWeek === cursor.getDay() && row.periodYear === cursor.getFullYear() && row.periodMonth === cursor.getMonth() + 1;
    if (!matches) continue;

    const rangeStart = fromZonedTime(`${dateStr}T${row.startTime}:00`, row.timezone);
    const rangeEnd = fromZonedTime(`${dateStr}T${row.endTime}:00`, row.timezone);
    for (
      let slotStart = rangeStart;
      isBefore(addMinutes(slotStart, row.sessionLengthMinutes), addMinutes(rangeEnd, 1));
      slotStart = addMinutes(slotStart, row.sessionLengthMinutes)
    ) {
      starts.push(slotStart);
    }
  }
  return starts;
}

export async function addAvailability(formData: FormData) {
  const session = await requireRole("PROFESSOR");

  const parsed = AvailabilitySchema.safeParse({
    mode: formData.get("mode") || undefined,
    periodKey: formData.get("periodKey") || undefined,
    dayOfWeeks: formData.getAll("dayOfWeek"),
    date: formData.get("date") || undefined,
    startTime: formData.get("startTime"),
    endTime: formData.get("endTime"),
    timezone: formData.get("timezone"),
    sessionLengthMinutes: formData.get("sessionLengthMinutes"),
  });

  if (!parsed.success) return;
  const { mode, periodKey, dayOfWeeks, date, startTime, endTime, timezone } = parsed.data;
  const sessionLengthMinutes = session.site === "ARTS" ? ARTS_SESSION_LENGTH_MINUTES : parsed.data.sessionLengthMinutes;
  if (startTime >= endTime) return;

  const user = await prisma.user.findUnique({ where: { id: session.userId }, select: { timezone: true } });
  if (!user) return;

  // A recurring window's month comes from which month tab the professor was
  // viewing (periodKey); a one-off window's month is just whatever month its
  // own date falls in. Either way it must be this month or next month — the
  // only months anyone can set availability for.
  const period = mode === "recurring" ? resolveAvailabilityPeriod(periodKey, user.timezone).period : date ? periodFromDateString(date) : null;
  if (!period || !isAvailabilityPeriodAllowed(period, user.timezone)) return;

  const days = mode === "recurring" ? dayOfWeeks : [null];
  const rows = days.map((dayOfWeek) => ({
    professorId: session.userId,
    // Stored as plain UTC-midnight calendar dates, compared as date
    // strings in getSlotsWithStatus — never treated as an instant, so this
    // isn't affected by `timezone`.
    dayOfWeek,
    date: mode === "oneTime" && date ? new Date(`${date}T00:00:00.000Z`) : null,
    startTime,
    endTime,
    timezone,
    sessionLengthMinutes,
    periodYear: period.year,
    periodMonth: period.month,
  }));
  await prisma.availability.createMany({ data: rows });

  // A professor explicitly (re)declaring a time available again overrides
  // any earlier "Cancel day" at that same exact time — otherwise a
  // previously-cancelled slot would stay hidden forever even after being
  // re-added, since BlockedSlot has no link back to the window it came from.
  await unblockSlots(session.userId, rows.flatMap(slotStartsForNewAvailability));

  revalidatePath(sitePath(session.site, "/professor/availability"));
}

export async function removeAvailability(availabilityId: string) {
  const session = await requireRole("PROFESSOR");

  await prisma.availability.deleteMany({
    where: { id: availabilityId, professorId: session.userId },
  });

  revalidatePath(sitePath(session.site, "/professor/availability"));
}

/**
 * Pulls every still-open generated slot out of availability for one calendar
 * date, without touching the recurring/one-off window(s) they came from —
 * e.g. a professor who's free every Monday 9-5 but has a one-off conflict on
 * a single Monday blocks just that day, not the whole recurring window. The
 * professor picks a date, not individual slots — a booked slot on that same
 * date is left alone (re-derived from getSlotsWithStatus, the same source
 * the dashboard calendar itself reads from), since that's the existing
 * booking-cancellation flow's job, not this one's.
 */
export async function cancelOpenSlotsForDate(dateKey: string) {
  const session = await requireRole("PROFESSOR");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dateKey)) return;

  const user = await prisma.user.findUnique({ where: { id: session.userId }, select: { timezone: true } });
  if (!user) return;

  const dateKeyFormatter = new Intl.DateTimeFormat("en-CA", { timeZone: user.timezone, year: "numeric", month: "2-digit", day: "2-digit" });
  const slots = await getSlotsWithStatus(session.userId);
  const openSlotsForDate = slots.filter((s) => !s.booked && dateKeyFormatter.format(s.startAt) === dateKey);
  if (openSlotsForDate.length === 0) return;

  await prisma.blockedSlot.createMany({
    data: openSlotsForDate.map((s) => ({ professorId: session.userId, startAt: s.startAt })),
    skipDuplicates: true,
  });

  revalidatePath(sitePath(session.site, "/professor"));
}

/**
 * Duplicates every recurring (dayOfWeek) window from the current month into
 * next month, so renewing an unchanged schedule each month doesn't mean
 * retyping it from scratch. Skips a weekday/time/length combination that's
 * already in next month (so running this twice, or after already adding a
 * few windows by hand, doesn't create duplicates). One-off (date) windows
 * are never copied — a specific day doesn't make sense to shift a month.
 */
export async function copyAvailabilityToNextMonth() {
  const session = await requireRole("PROFESSOR");

  const user = await prisma.user.findUnique({ where: { id: session.userId }, select: { timezone: true } });
  if (!user) return;

  const { period: currentPeriod } = resolveAvailabilityPeriod("current", user.timezone);
  const { period: nextPeriod } = resolveAvailabilityPeriod("next", user.timezone);

  const [currentWindows, nextWindows] = await Promise.all([
    prisma.availability.findMany({
      where: { professorId: session.userId, dayOfWeek: { not: null }, periodYear: currentPeriod.year, periodMonth: currentPeriod.month },
    }),
    prisma.availability.findMany({
      where: { professorId: session.userId, dayOfWeek: { not: null }, periodYear: nextPeriod.year, periodMonth: nextPeriod.month },
    }),
  ]);

  const nextKey = (a: { dayOfWeek: number | null; startTime: string; endTime: string; sessionLengthMinutes: number }) =>
    `${a.dayOfWeek}:${a.startTime}:${a.endTime}:${a.sessionLengthMinutes}`;
  const existing = new Set(nextWindows.map(nextKey));
  const toCopy = currentWindows.filter((a) => !existing.has(nextKey(a)));

  if (toCopy.length > 0) {
    await prisma.availability.createMany({
      data: toCopy.map((a) => ({
        professorId: session.userId,
        dayOfWeek: a.dayOfWeek,
        startTime: a.startTime,
        endTime: a.endTime,
        timezone: a.timezone,
        sessionLengthMinutes: a.sessionLengthMinutes,
        isActive: a.isActive,
        periodYear: nextPeriod.year,
        periodMonth: nextPeriod.month,
      })),
    });
  }

  revalidatePath(sitePath(session.site, "/professor/availability"));
}
