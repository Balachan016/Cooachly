import "server-only";
import { addDays, addMinutes, isBefore, startOfDay } from "date-fns";
import { fromZonedTime } from "date-fns-tz";
import { prisma } from "@/lib/prisma";

/**
 * Slot identity for blocking purposes is just (professorId, exact UTC
 * instant) — the same pair a BlockedSlot row is keyed on. Shared by every
 * place that expands Availability into concrete slots (scheduling.ts,
 * person-overview-calendar.ts, admin-overview-calendar.ts) so a cancelled
 * slot disappears everywhere consistently, not just on the professor's own
 * calendar.
 */
function blockedKey(professorId: string, startAt: Date): string {
  return `${professorId}|${startAt.getTime()}`;
}

export async function fetchBlockedSlotKeys(professorIds: string[]): Promise<Set<string>> {
  if (professorIds.length === 0) return new Set();
  const rows = await prisma.blockedSlot.findMany({
    where: { professorId: { in: professorIds } },
    select: { professorId: true, startAt: true },
  });
  return new Set(rows.map((r) => blockedKey(r.professorId, r.startAt)));
}

export function isSlotBlocked(blocked: Set<string>, professorId: string, startAt: Date): boolean {
  return blocked.has(blockedKey(professorId, startAt));
}

/**
 * Clears any cancelled-slot record at these exact instants — called right
 * after (re)adding availability that covers them, since explicitly declaring
 * a time available again is a stronger, more recent signal than an earlier
 * "Cancel day" at that same time. Without this, re-adding a window after
 * cancelling it (or a day within it) would silently keep the slot hidden
 * forever, since BlockedSlot has no link back to the window it came from.
 */
export async function unblockSlots(professorId: string, startAts: Date[]): Promise<void> {
  if (startAts.length === 0) return;
  await prisma.blockedSlot.deleteMany({
    where: { professorId, startAt: { in: startAts } },
  });
}

// How far ahead a window's slots are searched when expanding it — matches
// scheduling.ts's own look-ahead, since a slot further out than that wouldn't
// be shown (or bookable) anyway.
const EXPANSION_LOOKAHEAD_DAYS = 70;

function formatDateOnly(date: Date): string {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

/**
 * Every slot instant a single availability row generates over the next ~10
 * weeks — mirrors the same date-matching and time-stepping getSlotsWithStatus
 * uses to expand a window into slots, kept as its own copy here (consistent
 * with the existing scheduling.ts / person-overview-calendar.ts /
 * admin-overview-calendar.ts split) since this one only needs the bare
 * instants, not full AvailableSlot rows.
 */
export function expandAvailabilityToSlotStarts(row: {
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
  const windowEnd = addDays(now, EXPANSION_LOOKAHEAD_DAYS);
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

/**
 * One-time repair for BlockedSlot rows left stranded before availability-
 * driven unblocking existed: re-applies the same "current availability wins
 * over an old Cancel day" rule to every professor's *existing* availability,
 * not just newly (re)added windows. Safe to run repeatedly — it only ever
 * deletes a BlockedSlot row that exactly matches a slot a currently-active
 * availability window would generate right now; a slot with no live window
 * behind it stays blocked.
 */
export async function repairStaleBlockedSlots(): Promise<number> {
  const rows = await prisma.availability.findMany({ where: { isActive: true } });

  const startsByProfessor = new Map<string, Date[]>();
  for (const row of rows) {
    const starts = expandAvailabilityToSlotStarts(row);
    if (starts.length === 0) continue;
    const list = startsByProfessor.get(row.professorId);
    if (list) list.push(...starts);
    else startsByProfessor.set(row.professorId, starts);
  }

  let cleared = 0;
  for (const [professorId, starts] of startsByProfessor) {
    const result = await prisma.blockedSlot.deleteMany({
      where: { professorId, startAt: { in: starts } },
    });
    cleared += result.count;
  }
  return cleared;
}
