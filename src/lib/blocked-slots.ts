import "server-only";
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
