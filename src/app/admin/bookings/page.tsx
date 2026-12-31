import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { isDailyConfigured } from "@/lib/daily";
import { requireRole, getCurrentUser } from "@/lib/dal";
import { sitePath } from "@/lib/site";
import { bookingStatusFilter, getLiveCallStatus, bothPartiesJoined } from "@/lib/bookings";
import { Badge, Card } from "@/components/ui";
import { CheckboxMultiSelect } from "@/components/checkbox-multi-select";
import { paramList, appendParamList } from "@/lib/search-params";
import { AdminBookingRow } from "./booking-row";
import { InstantCallForm } from "./instant-call-form";

export default async function AdminBookingsPage(props: PageProps<"/admin/bookings">) {
  const session = await requireRole("ADMIN", "SUPERADMIN");
  const viewer = await getCurrentUser();
  const viewerTimezone = viewer?.timezone ?? "UTC";
  const searchParams = await props.searchParams;
  const studentIds = paramList(searchParams.student);
  const professorIds = paramList(searchParams.professor);
  const date = typeof searchParams.date === "string" ? searchParams.date : "";
  const month = typeof searchParams.month === "string" && /^\d{4}-\d{2}$/.test(searchParams.month) ? searchParams.month : "";
  const view =
    searchParams.view === "completed"
      ? "completed"
      : searchParams.view === "cancelled"
        ? "cancelled"
        : searchParams.view === "reschedules"
          ? "reschedules"
          : "upcoming";

  const monthRange = (() => {
    if (!month) return null;
    const [y, m] = month.split("-").map(Number);
    return { gte: new Date(Date.UTC(y, m - 1, 1)), lt: new Date(Date.UTC(y, m, 1)) };
  })();

  const where: Prisma.BookingWhereInput = {
    professor: { site: session.site },
    ...bookingStatusFilter(view),
    ...(studentIds.length > 0 ? { studentId: { in: studentIds } } : {}),
    ...(professorIds.length > 0 ? { professorId: { in: professorIds } } : {}),
    // A specific date is more precise than a month — if both are somehow
    // set, the date wins (it's spread last, so it overwrites `startAt`).
    ...(monthRange ? { startAt: monthRange } : {}),
    ...(date ? { startAt: { gte: new Date(`${date}T00:00:00.000Z`), lt: new Date(`${date}T23:59:59.999Z`) } } : {}),
  };

  const now = new Date();
  const [bookings, liveBookings, filterStudents, filterProfessors, studentProfessorPairs, allStudents, allProfessors] = await Promise.all([
    prisma.booking.findMany({
      where,
      // "reschedules" isn't ordered by session time — it's ordered by
      // whichever reschedule activity happened most recently, so the
      // newest proposal or move always surfaces at the top regardless of
      // when the session itself is scheduled for.
      orderBy: view === "upcoming" ? { startAt: "asc" } : view === "reschedules" ? { updatedAt: "desc" } : { startAt: "desc" },
      take: 300,
      include: {
        student: true,
        professor: true,
        attachments: true,
        notificationLogs: { orderBy: { createdAt: "desc" } },
        callAttendanceEvents: true,
      },
    }),
    // Independent of the tab/filters above — an admin should see every
    // session happening right now regardless of what view they're looking at.
    prisma.booking.findMany({
      where: {
        professor: { site: session.site },
        status: { in: ["PENDING", "CONFIRMED"] },
        startAt: { lte: now },
        endAt: { gte: now },
      },
      orderBy: { startAt: "asc" },
      include: { student: true, professor: true, callAttendanceEvents: true },
    }),
    prisma.user.findMany({
      where: { role: "STUDENT", site: session.site, bookingsAsStudent: { some: {} } },
      select: { id: true, name: true },
      orderBy: { name: "asc" },
    }),
    prisma.user.findMany({
      where: { role: "PROFESSOR", site: session.site, bookingsAsProfessor: { some: {} } },
      select: { id: true, name: true },
      orderBy: { name: "asc" },
    }),
    // One row per distinct (student, professor) pairing — so the Student
    // filter can show who each student has actually had sessions with,
    // for students who share a name.
    prisma.booking.findMany({
      where: { professor: { site: session.site } },
      select: { studentId: true, professor: { select: { name: true } } },
      distinct: ["studentId", "professorId"],
    }),
    prisma.user.findMany({
      where: { role: "STUDENT", isActive: true, site: session.site },
      select: { id: true, name: true },
      orderBy: { name: "asc" },
    }),
    prisma.user.findMany({
      where: { role: "PROFESSOR", isActive: true, site: session.site },
      select: { id: true, name: true },
      orderBy: { name: "asc" },
    }),
  ]);

  // "Completed" (see bookingStatusFilter) includes any session whose
  // scheduled time has passed, whether or not anyone actually joined — so a
  // raw row count isn't "how many classes actually happened". This counts
  // against every matching row (not just the 300 the table itself shows),
  // since it's a single aggregate number, not a list to scroll through.
  const completedBothJoinedCount =
    view === "completed"
      ? (
          await prisma.booking.findMany({
            where,
            select: { studentId: true, professorId: true, callAttendanceEvents: { select: { userId: true, eventType: true, occurredAt: true } } },
          })
        ).filter((b) => bothPartiesJoined(b, b.callAttendanceEvents)).length
      : null;

  const professorNamesByStudent = new Map<string, string[]>();
  for (const pair of studentProfessorPairs) {
    const names = professorNamesByStudent.get(pair.studentId) ?? [];
    names.push(pair.professor.name);
    professorNamesByStudent.set(pair.studentId, names);
  }
  const studentOptions = filterStudents.map((s) => {
    const professorNames = professorNamesByStudent.get(s.id) ?? [];
    return { value: s.id, label: professorNames.length > 0 ? `${s.name} (${professorNames.join(", ")})` : s.name };
  });

  const hasFilters = Boolean(studentIds.length > 0 || professorIds.length > 0 || date || month);
  const tabQuery = (tabView: "upcoming" | "completed" | "cancelled" | "reschedules") => {
    const params = new URLSearchParams();
    appendParamList(params, "student", studentIds);
    appendParamList(params, "professor", professorIds);
    if (date) params.set("date", date);
    if (month) params.set("month", month);
    if (tabView !== "upcoming") params.set("view", tabView);
    const qs = params.toString();
    return qs ? `?${qs}` : "";
  };
  const exportHref = (() => {
    const params = new URLSearchParams();
    appendParamList(params, "student", studentIds);
    appendParamList(params, "professor", professorIds);
    if (date) params.set("date", date);
    if (month) params.set("month", month);
    if (view !== "upcoming") params.set("view", view);
    const qs = params.toString();
    return `/api/admin/export/bookings${qs ? `?${qs}` : ""}`;
  })();

  return (
    <div>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold">Bookings</h1>
          <p className="mt-1 text-sm text-black/60 dark:text-white/60">
            {hasFilters
              ? "Sessions matching your filters."
              : view === "completed"
                ? "Up to 300 completed sessions, most recent first."
                : view === "cancelled"
                  ? "Up to 300 cancelled sessions, most recent first."
                  : view === "reschedules"
                    ? "Every session with a pending reschedule proposal or past reschedule, most recent activity first."
                    : "Up to 300 upcoming sessions, soonest first."}
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <a
            href={exportHref}
            className="rounded-lg border border-black/15 px-4 py-2 text-sm font-medium hover:bg-black/5 dark:border-white/20 dark:hover:bg-white/10"
          >
            Export CSV
          </a>
          <a
            href={sitePath(session.site, "/admin/bookings/bulk")}
            className="rounded-lg border border-black/15 px-4 py-2 text-sm font-medium hover:bg-black/5 dark:border-white/20 dark:hover:bg-white/10"
          >
            Bulk booking
          </a>
          <a
            href={sitePath(session.site, "/admin/bookings/import")}
            className="rounded-lg border border-black/15 px-4 py-2 text-sm font-medium hover:bg-black/5 dark:border-white/20 dark:hover:bg-white/10"
          >
            Import schedule
          </a>
        </div>
      </div>

      <div className="mt-4 flex gap-1 border-b border-black/10 dark:border-white/10">
        {(["upcoming", "completed", "cancelled", "reschedules"] as const).map((tabView) => (
          <a
            key={tabView}
            href={`${sitePath(session.site, "/admin/bookings")}${tabQuery(tabView)}`}
            className={`-mb-px border-b-2 px-4 py-2 text-sm font-medium capitalize ${
              view === tabView
                ? "border-brand-700 text-brand-700 dark:border-brand-400 dark:text-brand-400"
                : "border-transparent text-black/50 hover:text-black/80 dark:text-white/50 dark:hover:text-white/80"
            }`}
          >
            {tabView}
          </a>
        ))}
      </div>

      {view === "completed" && completedBothJoinedCount !== null && (
        <Card className="mt-6">
          <div className="text-sm text-black/50 dark:text-white/50">
            Completed classes
            {month ? ` — ${new Intl.DateTimeFormat("en-US", { month: "long", year: "numeric" }).format(new Date(`${month}-01T00:00:00.000Z`))}` : ""}
          </div>
          <div className="mt-1 text-2xl font-bold">{completedBothJoinedCount}</div>
          <p className="mt-1 text-sm text-black/50 dark:text-white/50">
            Counts only sessions where both the student and the professor actually joined the call — not just every
            session whose scheduled time has passed.
          </p>
        </Card>
      )}

      <Card className="mt-6">
        <h2 className="font-semibold">Create a session</h2>
        <p className="mt-1 text-sm text-black/60 dark:text-white/60">
          Creates a confirmed session directly, with no availability check — leave the date/time blank to start a
          call right now (emails/WhatsApps the join link immediately), or pick any date, time, and timezone to book
          a session for later instead (emails the normal booking confirmation).
        </p>
        <div className="mt-4">
          <InstantCallForm
            students={allStudents}
            professors={allProfessors}
            isDailyConfigured={isDailyConfigured}
            viewerTimezone={viewerTimezone}
          />
        </div>
      </Card>

      <Card className="mt-6">
        <h2 className="font-semibold">Live now</h2>
        <p className="mt-1 text-sm text-black/60 dark:text-white/60">
          Every session whose scheduled window is open right now, and who&apos;s actually joined — derived from Daily&apos;s
          join/leave events, so refresh the page for the latest. Updates automatically if nobody&apos;s joined after a
          couple of minutes (see the reminder log on a session&apos;s Details for the voice-note nudge).
        </p>
        {liveBookings.length === 0 ? (
          <p className="mt-3 text-sm text-black/40 dark:text-white/40">No sessions in progress right now.</p>
        ) : (
          <div className="mt-3 space-y-2">
            {liveBookings.map((b) => {
              const status = getLiveCallStatus(b, b.callAttendanceEvents);
              if (!status) return null;
              return (
                <div key={b.id} className="flex flex-wrap items-center gap-2 text-sm">
                  <span className="font-medium">
                    {b.student.name} ↔ {b.professor.name}
                  </span>
                  {status.kind === "live_both" && <Badge tone="success">Live — both joined</Badge>}
                  {status.kind === "live_waiting" && (
                    <Badge tone="warning">Live — waiting on {status.missing === "STUDENT" ? "student" : "professor"}</Badge>
                  )}
                  {status.kind === "nobody_joined" && (
                    <Badge tone="danger">Nobody joined yet ({status.minutesSinceStart}m)</Badge>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </Card>

      <form method="get" className="mt-4 flex flex-wrap items-end gap-3">
        {view !== "upcoming" && <input type="hidden" name="view" value={view} />}
        <div className="w-56">
          <label htmlFor="student" className="mb-1 block text-xs font-medium text-black/60 dark:text-white/60">
            Student
          </label>
          <CheckboxMultiSelect name="student" options={studentOptions} defaultSelected={studentIds} placeholder="All students" />
        </div>
        <div className="w-56">
          <label htmlFor="professor" className="mb-1 block text-xs font-medium text-black/60 dark:text-white/60">
            Professor
          </label>
          <CheckboxMultiSelect
            name="professor"
            options={filterProfessors.map((p) => ({ value: p.id, label: p.name }))}
            defaultSelected={professorIds}
            placeholder="All professors"
          />
        </div>
        <div className="w-44">
          <label htmlFor="date" className="mb-1 block text-xs font-medium text-black/60 dark:text-white/60">
            Date
          </label>
          <input
            id="date"
            name="date"
            type="date"
            defaultValue={date}
            className="w-full rounded-lg border border-black/15 bg-white px-3 py-2 text-sm outline-none focus:border-brand-600 focus:ring-1 focus:ring-brand-600 dark:border-white/15 dark:bg-neutral-800"
          />
        </div>
        <div className="w-44">
          <label htmlFor="month" className="mb-1 block text-xs font-medium text-black/60 dark:text-white/60">
            Month
          </label>
          <input
            id="month"
            name="month"
            type="month"
            defaultValue={month}
            className="w-full rounded-lg border border-black/15 bg-white px-3 py-2 text-sm outline-none focus:border-brand-600 focus:ring-1 focus:ring-brand-600 dark:border-white/15 dark:bg-neutral-800"
          />
        </div>
        <button
          type="submit"
          className="rounded-lg bg-brand-700 px-4 py-2 text-sm font-medium text-white hover:bg-brand-600"
        >
          Filter
        </button>
        {hasFilters && (
          <a
            href={`${sitePath(session.site, "/admin/bookings")}${tabQuery(view)}`}
            className="text-sm font-medium text-black/50 hover:underline dark:text-white/50"
          >
            Clear filters
          </a>
        )}
      </form>

      <Card className="mt-6 overflow-x-auto p-0">
        <table className="w-full text-left text-sm">
          <thead className="border-b border-black/10 text-xs uppercase text-black/50 dark:border-white/10 dark:text-white/50">
            <tr>
              <th className="px-4 py-2">When</th>
              <th className="px-4 py-2">Student</th>
              <th className="px-4 py-2">Professor</th>
              <th className="px-4 py-2">Status</th>
              <th className="px-4 py-2 text-right">Price</th>
              <th className="px-4 py-2">Details</th>
            </tr>
          </thead>
          <tbody>
            {bookings.map((b) => (
              <AdminBookingRow key={b.id} booking={b} viewerRole={session.role} viewerTimezone={viewerTimezone} />
            ))}
            {bookings.length === 0 && (
              <tr>
                <td colSpan={6} className="px-4 py-8 text-center text-black/50 dark:text-white/50">
                  {hasFilters
                    ? "No sessions match your filters."
                    : view === "completed"
                      ? "No completed sessions yet."
                      : view === "cancelled"
                        ? "No cancelled sessions."
                        : view === "reschedules"
                          ? "No reschedule activity to review."
                          : "No upcoming bookings."}
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </Card>
    </div>
  );
}
