import { getCurrentUser } from "@/lib/dal";
import { prisma } from "@/lib/prisma";
import { isPastDate, isWithinJoinWindow } from "@/lib/time";
import { bookingStatusFilter } from "@/lib/bookings";
import { getCancellationsRemaining } from "@/actions/bookings";
import { Card } from "@/components/ui";
import { ProfessorBookingRow } from "./booking-row";

export default async function ProfessorBookingsPage(props: PageProps<"/arts/professor/bookings">) {
  const user = await getCurrentUser();
  if (!user) return null;

  const searchParams = await props.searchParams;
  const view =
    searchParams.view === "completed" ? "completed" : searchParams.view === "cancelled" ? "cancelled" : "upcoming";

  const [bookings, cancellationsRemaining] = await Promise.all([
    prisma.booking.findMany({
      where: { professorId: user.id, ...bookingStatusFilter(view) },
      orderBy: { startAt: view === "upcoming" ? "asc" : "desc" },
      include: { student: { include: { studentProfile: true } }, attachments: true, reviews: true },
    }),
    getCancellationsRemaining(user.id),
  ]);

  return (
    <div>
      <h1 className="text-2xl font-semibold">Bookings</h1>
      <p className="mt-1 text-sm text-black/60 dark:text-white/60">
        Add a video call link for each session and mark sessions complete once they&apos;re done.
      </p>

      <div className="mt-4 flex gap-1 border-b border-black/10 dark:border-white/10">
        {(["upcoming", "completed", "cancelled"] as const).map((tabView) => (
          <a
            key={tabView}
            href={tabView === "upcoming" ? "?" : `?view=${tabView}`}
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

      <Card className="mt-4 p-0">
        <div className="divide-y divide-black/5 dark:divide-white/5">
          {bookings.map((b) => (
            <ProfessorBookingRow
              key={b.id}
              booking={b}
              isPast={isPastDate(b.endAt)}
              canJoin={isWithinJoinWindow(b.startAt, b.endAt)}
              canCancel={cancellationsRemaining > 0}
              viewerTimezone={user.timezone}
            />
          ))}
          {bookings.length === 0 && (
            <p className="p-6 text-sm text-black/50 dark:text-white/50">
              {view === "completed" ? "No completed sessions yet." : view === "cancelled" ? "No cancelled sessions." : "No upcoming bookings."}
            </p>
          )}
        </div>
      </Card>
    </div>
  );
}
