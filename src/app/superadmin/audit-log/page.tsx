import { prisma } from "@/lib/prisma";
import { getCurrentUser } from "@/lib/dal";
import { formatWhenFor } from "@/lib/notifications/format";
import { Badge, Card } from "@/components/ui";
import { CheckboxMultiSelect } from "@/components/checkbox-multi-select";
import { paramList } from "@/lib/search-params";
import type { AuditAction, Role, Site } from "@prisma/client";

const ACTOR_ROLES: Role[] = ["STUDENT", "PROFESSOR", "ADMIN", "SUPERADMIN"];
const SITES: Site[] = ["COOACHLY", "ARTS"];

const ACTION_LABEL: Record<string, string> = {
  LOGIN: "Login",
  LOGOUT: "Logout",
  BOOKING_CANCELLED: "Booking cancelled",
  BOOKING_RESCHEDULED: "Booking rescheduled",
  BOOKING_DELETED: "Booking deleted",
  COACH_APPLICATION_STATUS_CHANGED: "Coach application updated",
  USER_ROLE_CHANGED: "Role changed",
  USER_ACTIVATED: "User activated",
  USER_DEACTIVATED: "User deactivated",
  USER_DELETED: "User deleted",
  USER_PROFILE_UPDATED: "Profile updated",
  PASSWORD_RESET_BY_ADMIN: "Password reset by admin",
  ACCOUNT_INVITE_SENT: "Invite sent",
  ACCOUNT_INVITE_REDEEMED: "Invite redeemed",
  DEMO_REQUEST_SCHEDULED: "Demo call scheduled",
  DEMO_REQUEST_STATUS_CHANGED: "Demo request status changed",
  ADMIN_ACCOUNT_CREATED: "Admin account created",
  SCHEDULE_IMPORTED: "Schedule imported",
  ADMIN_VIEWED_USER: "Admin viewed user (read-only)",
  ADMIN_SWITCHED_TO_USER: "Admin switched into user account",
  ADMIN_RETURNED_TO_OWN_ACCOUNT: "Admin returned from switched-in account",
  TEST_ASSIGNED_BY_ADMIN: "Test assigned by admin on professor's behalf",
  BOOKING_RESCHEDULE_PROPOSED: "Reschedule proposed",
  BOOKING_RESCHEDULE_DECLINED: "Reschedule declined",
};

export default async function SuperadminAuditLogPage(props: PageProps<"/superadmin/audit-log">) {
  const viewer = await getCurrentUser();
  const viewerTimezone = viewer?.timezone ?? "UTC";
  const searchParams = await props.searchParams;
  const sites = paramList(searchParams.site).filter((s): s is Site => SITES.includes(s as Site));
  const actions = paramList(searchParams.action).filter((a): a is AuditAction => a in ACTION_LABEL);
  const roles = paramList(searchParams.role).filter((r): r is Role => (ACTOR_ROLES as string[]).includes(r));

  // No dedup/grouping on purpose — every login and logout is its own row, so
  // a student or professor who signs in and out several times in one day
  // shows every one of those events, not just the latest.
  const logs = await prisma.auditLog.findMany({
    where: {
      ...(sites.length > 0 ? { site: { in: sites } } : {}),
      ...(actions.length > 0 ? { action: { in: actions } } : {}),
      ...(roles.length > 0 ? { actor: { role: { in: roles } } } : {}),
    },
    orderBy: { createdAt: "desc" },
    take: 300,
    include: { actor: { select: { name: true, email: true, role: true } } },
  });

  return (
    <div>
      <h1 className="text-2xl font-semibold">Audit log</h1>
      <p className="mt-1 text-sm text-black/60 dark:text-white/60">
        Logins/logouts, admin approvals, booking cancellations, and account management events
        across both sites. Most recent 300 shown, times in your own timezone ({viewerTimezone}).
      </p>

      <form method="get" className="mt-4 flex flex-wrap items-end gap-3">
        <div className="w-48">
          <label className="mb-1 block text-xs font-medium text-black/60 dark:text-white/60">Site</label>
          <CheckboxMultiSelect
            name="site"
            options={[
              { value: "COOACHLY", label: "Cooachly" },
              { value: "ARTS", label: "Arts" },
            ]}
            defaultSelected={sites}
            placeholder="All sites"
          />
        </div>
        <div className="w-64">
          <label className="mb-1 block text-xs font-medium text-black/60 dark:text-white/60">Action</label>
          <CheckboxMultiSelect
            name="action"
            options={Object.entries(ACTION_LABEL).map(([value, label]) => ({ value, label }))}
            defaultSelected={actions}
            placeholder="All actions"
          />
        </div>
        <div className="w-48">
          <label className="mb-1 block text-xs font-medium text-black/60 dark:text-white/60">Role</label>
          <CheckboxMultiSelect
            name="role"
            options={[
              { value: "STUDENT", label: "Student" },
              { value: "PROFESSOR", label: "Professor" },
              { value: "ADMIN", label: "Admin" },
              { value: "SUPERADMIN", label: "Superadmin" },
            ]}
            defaultSelected={roles}
            placeholder="All roles"
          />
        </div>
        <button
          type="submit"
          className="rounded-lg bg-brand-700 px-4 py-2 text-sm font-medium text-white hover:bg-brand-600"
        >
          Filter
        </button>
        {(sites.length > 0 || actions.length > 0 || roles.length > 0) && (
          <a href="/superadmin/audit-log" className="text-sm font-medium text-black/50 hover:underline dark:text-white/50">
            Clear filters
          </a>
        )}
      </form>

      <Card className="mt-6 p-0">
        <div className="divide-y divide-black/5 dark:divide-white/5">
          {logs.map((log) => (
            <div key={log.id} className="flex flex-wrap items-center gap-2 px-4 py-3 text-sm">
              <Badge>{log.site}</Badge>
              <span className="font-medium">{ACTION_LABEL[log.action] ?? log.action}</span>
              <span className="text-black/60 dark:text-white/60">
                {log.actor ? `${log.actor.name} (${log.actor.email}, ${log.actor.role.toLowerCase()})` : "system"}
              </span>
              {log.targetType && (
                <span className="text-black/40 dark:text-white/40">
                  → {log.targetType}
                  {log.targetId ? `:${log.targetId.slice(0, 8)}` : ""}
                </span>
              )}
              {log.detail && <span className="text-black/50 dark:text-white/50">— {log.detail}</span>}
              <span className="ml-auto whitespace-nowrap text-xs text-black/40 dark:text-white/40">
                {formatWhenFor(log.createdAt, viewerTimezone)}
              </span>
            </div>
          ))}
          {logs.length === 0 && (
            <p className="p-4 text-sm text-black/50 dark:text-white/50">No matching activity.</p>
          )}
        </div>
      </Card>
    </div>
  );
}
