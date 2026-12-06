import { prisma } from "@/lib/prisma";
import { requireRole, getCurrentUser } from "@/lib/dal";
import { sitePath } from "@/lib/site";
import { Card } from "@/components/ui";
import { CheckboxMultiSelect } from "@/components/checkbox-multi-select";
import { paramList } from "@/lib/search-params";
import { ClassLogRow } from "./class-log-row";
import { GeneratePeriodSummaryForm } from "./generate-period-summary-form";
import { GenerateForPairButton } from "./generate-for-pair-button";

export default async function ClassLogsPage(props: PageProps<"/arts/admin/class-logs">) {
  const session = await requireRole("ADMIN");
  const viewer = await getCurrentUser();
  const viewerTimezone = viewer?.timezone ?? "UTC";
  const searchParams = await props.searchParams;
  const tab = searchParams.tab === "summaries" ? "summaries" : "sessions";
  const studentIds = paramList(searchParams.student);
  const subjectFilters = paramList(searchParams.subject);

  const [bookings, monthlySummaries, students, subjectRows] = await Promise.all([
    tab === "sessions"
      ? prisma.booking.findMany({
          where: { status: "COMPLETED", professor: { site: session.site } },
          orderBy: { startAt: "desc" },
          take: 200,
          include: {
            student: true,
            professor: true,
            callAttendanceEvents: { include: { user: true }, orderBy: { occurredAt: "asc" } },
          },
        })
      : Promise.resolve([]),
    prisma.monthlySummary.findMany({
      where: {
        professor: { site: session.site },
        ...(studentIds.length > 0 ? { studentId: { in: studentIds } } : {}),
        ...(subjectFilters.length > 0 ? { subject: { in: subjectFilters, mode: "insensitive" } } : {}),
      },
      orderBy: { periodStart: "desc" },
      take: 50,
      include: { student: true, professor: true },
    }),
    prisma.user.findMany({
      where: { role: "STUDENT", site: session.site, isActive: true },
      select: { id: true, name: true },
      orderBy: { name: "asc" },
    }),
    prisma.professorProfile.findMany({
      where: { user: { site: session.site }, subject: { not: "" } },
      select: { subject: true },
      distinct: ["subject"],
      orderBy: { subject: "asc" },
    }),
  ]);

  const subjects = subjectRows.map((r) => r.subject);
  // The generate-for-pair action only makes sense for one student/subject at
  // a time, so it stays hidden unless the filters narrow to exactly one of
  // each — picking several still narrows the list below, just without this.
  const selectedStudent = studentIds.length === 1 ? students.find((s) => s.id === studentIds[0]) : undefined;
  const selectedSubject = subjectFilters.length === 1 ? subjectFilters[0] : undefined;
  const hasFilters = Boolean(studentIds.length > 0 || subjectFilters.length > 0);

  const tabHref = (nextTab: "sessions" | "summaries") =>
    nextTab === "sessions"
      ? sitePath(session.site, "/admin/class-logs")
      : `${sitePath(session.site, "/admin/class-logs")}?tab=summaries`;

  return (
    <div>
      <h1 className="text-2xl font-semibold">Class logs</h1>
      <p className="mt-1 text-sm text-black/60 dark:text-white/60">
        Every completed session&apos;s transcript and AI summary, plus progress recaps per student.
      </p>

      <div className="mt-4 flex gap-1 border-b border-black/10 dark:border-white/10">
        {(["sessions", "summaries"] as const).map((t) => (
          <a
            key={t}
            href={tabHref(t)}
            className={`-mb-px border-b-2 px-4 py-2 text-sm font-medium capitalize ${
              tab === t
                ? "border-brand-700 text-brand-700 dark:border-brand-400 dark:text-brand-400"
                : "border-transparent text-black/50 hover:text-black/80 dark:text-white/50 dark:hover:text-white/80"
            }`}
          >
            {t === "sessions" ? "Individual sessions" : "Summaries"}
          </a>
        ))}
      </div>

      {tab === "summaries" ? (
        <Card className="mt-4">
          <h2 className="font-semibold">Summaries</h2>
          <p className="mt-1 text-sm text-black/50 dark:text-white/50">
            Generates one recap per student/professor pair from that period&apos;s completed session summaries. Pick a
            student and subject below to find one directly, or generate a fresh recap covering every session to date.
          </p>
          <div className="mt-4">
            <GeneratePeriodSummaryForm viewerTimezone={viewerTimezone} />
          </div>

          <form method="get" className="mt-4 flex flex-wrap items-end gap-3 border-t border-black/10 pt-4 dark:border-white/10">
            <input type="hidden" name="tab" value="summaries" />
            <div className="w-56">
              <label htmlFor="student" className="mb-1 block text-xs font-medium text-black/60 dark:text-white/60">
                Student
              </label>
              <CheckboxMultiSelect
                name="student"
                options={students.map((s) => ({ value: s.id, label: s.name }))}
                defaultSelected={studentIds}
                placeholder="All students"
              />
            </div>
            <div className="w-56">
              <label htmlFor="subject" className="mb-1 block text-xs font-medium text-black/60 dark:text-white/60">
                Subject
              </label>
              <CheckboxMultiSelect
                name="subject"
                options={subjects.map((s) => ({ value: s, label: s }))}
                defaultSelected={subjectFilters}
                placeholder="All subjects"
              />
            </div>
            <button type="submit" className="rounded-lg bg-brand-700 px-4 py-2 text-sm font-medium text-white hover:bg-brand-600">
              Filter
            </button>
            {hasFilters && (
              <a
                href={tabHref("summaries")}
                className="text-sm font-medium text-black/50 hover:underline dark:text-white/50"
              >
                Clear filters
              </a>
            )}
          </form>

          {selectedStudent && selectedSubject && (
            <div className="mt-4 border-t border-black/10 pt-4 dark:border-white/10">
              <GenerateForPairButton studentId={selectedStudent.id} subject={selectedSubject} />
            </div>
          )}

          {monthlySummaries.length > 0 ? (
            <div className="mt-6 space-y-4 border-t border-black/10 pt-4 dark:border-white/10">
              {monthlySummaries.map((m) => (
                <div key={m.id} className="rounded-lg bg-black/5 p-4 text-sm dark:bg-white/5">
                  <div className="font-medium">
                    {m.student.name} &amp; {m.professor.name} — {m.subject}
                  </div>
                  <div className="text-black/50 dark:text-white/50">
                    {new Intl.DateTimeFormat("en-US", { dateStyle: "medium" }).format(m.periodStart)} –{" "}
                    {new Intl.DateTimeFormat("en-US", { dateStyle: "medium" }).format(m.periodEnd)} &middot;{" "}
                    {m.sessionCount} session{m.sessionCount === 1 ? "" : "s"}
                  </div>
                  <pre className="mt-2 whitespace-pre-wrap font-sans text-black/80 dark:text-white/80">
                    {m.summary}
                  </pre>
                </div>
              ))}
            </div>
          ) : (
            hasFilters && (
              <p className="mt-4 border-t border-black/10 pt-4 text-sm text-black/50 dark:border-white/10 dark:text-white/50">
                No summary found for this filter yet{selectedStudent && selectedSubject ? " — generate one above." : "."}
              </p>
            )
          )}
        </Card>
      ) : (
        <Card className="mt-4 p-0">
          <div className="p-4">
            <h2 className="font-semibold">Individual class logs</h2>
          </div>
          <div className="divide-y divide-black/5 px-4 dark:divide-white/5">
            {bookings.map((b) => (
              <ClassLogRow key={b.id} booking={b} viewerTimezone={viewerTimezone} />
            ))}
            {bookings.length === 0 && (
              <p className="pb-4 text-sm text-black/50 dark:text-white/50">No completed sessions yet.</p>
            )}
          </div>
        </Card>
      )}
    </div>
  );
}
