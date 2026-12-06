import { prisma } from "@/lib/prisma";
import { getCurrentUser } from "@/lib/dal";
import { formatWhenFor } from "@/lib/notifications/format";
import { NotificationAddresses, DeliveryStatusBadge } from "@/components/notification-addresses";
import { Badge, Card } from "@/components/ui";
import { CheckboxMultiSelect } from "@/components/checkbox-multi-select";
import { paramList } from "@/lib/search-params";
import {
  whatsAppConfigStatus,
  smsConfigStatus,
  isSmsConfigured,
  isSmsSendingDisabled,
  voiceCallConfigStatus,
  isVoiceCallConfigured,
} from "@/lib/notifications/sms";

function ConfigRow({ label, value }: { label: string; value: string | null }) {
  return (
    <div className="flex items-center justify-between gap-3 px-4 py-2 text-sm">
      <span className="text-black/60 dark:text-white/60">{label}</span>
      {value ? (
        <span className="font-mono text-xs text-black/80 dark:text-white/80">{value}</span>
      ) : (
        <Badge tone="danger">Not set</Badge>
      )}
    </div>
  );
}

export default async function SuperadminRemindersPage(props: PageProps<"/superadmin/reminders">) {
  const viewer = await getCurrentUser();
  const viewerTimezone = viewer?.timezone ?? "UTC";
  const searchParams = await props.searchParams;
  const statuses = paramList(searchParams.status).filter(
    (s): s is "SENT" | "FAILED" | "SKIPPED" => s === "SENT" || s === "FAILED" || s === "SKIPPED"
  );

  const logs = await prisma.notificationLog.findMany({
    where: statuses.length > 0 ? { status: { in: statuses } } : {},
    orderBy: { createdAt: "desc" },
    take: 300,
    include: { user: { select: { name: true, email: true, site: true } } },
  });

  return (
    <div>
      <h1 className="text-2xl font-semibold">Reminder &amp; notification log</h1>
      <p className="mt-1 text-sm text-black/60 dark:text-white/60">
        Every email/WhatsApp/SMS reminder, manual send, instant call, and test notification across
        both sites. Most recent 300 shown, times in your own timezone ({viewerTimezone}).
      </p>

      <Card className="mt-4 p-0">
        <h2 className="flex items-center gap-2 p-4 pb-0 font-semibold">
          WhatsApp configuration
          <Badge tone={whatsAppConfigStatus.configured ? "success" : "danger"}>
            {whatsAppConfigStatus.configured ? "Configured" : "Not configured"}
          </Badge>
        </h2>
        <p className="px-4 pt-1 text-xs text-black/50 dark:text-white/50">
          Reminders, invites, and demo confirmations each need their own approved template SID —
          without one, that message type falls back to a free-form send, which Twilio/WhatsApp
          rejects outside a 24-hour customer-initiated window (error 63016).
        </p>
        <div className="mt-2 divide-y divide-black/5 dark:divide-white/5">
          <ConfigRow label="Sender number" value={whatsAppConfigStatus.from} />
          <ConfigRow label="Reminder template SID" value={whatsAppConfigStatus.reminderTemplateSid} />
          <ConfigRow label="Invite template SID" value={whatsAppConfigStatus.inviteTemplateSid} />
          <ConfigRow label="Demo confirmation template SID" value={whatsAppConfigStatus.demoTemplateSid} />
        </div>
      </Card>

      <Card className="mt-4 p-0">
        <h2 className="flex items-center gap-2 p-4 pb-0 font-semibold">
          SMS configuration
          {isSmsSendingDisabled ? (
            <Badge tone="warning">Disabled</Badge>
          ) : (
            <Badge tone={isSmsConfigured ? "success" : "danger"}>
              {isSmsConfigured ? "Configured" : "Not configured"}
            </Badge>
          )}
        </h2>
        <p className="px-4 pt-1 text-xs text-black/50 dark:text-white/50">
          {isSmsSendingDisabled ? (
            <>
              SMS sending is turned off for now — every send was failing (Twilio geo-permissions
              not enabled for India, A2P 10DLC not yet approved for the US number), so it was
              undeliverable noise. WhatsApp is unaffected. Flip <code>SMS_SENDING_DISABLED</code>{" "}
              back to <code>false</code> in <code>src/lib/notifications/sms.ts</code> once both are
              sorted out — the sender numbers below are kept as-is for when that happens.
            </>
          ) : (
            <>
              Every message now goes out on WhatsApp <em>and</em> SMS, so a recipient who misses
              one channel still gets the other. No content template is needed for SMS, but each
              country&apos;s sender number needs its own local registration first, or sends to
              that country will fail — A2P 10DLC for US/Canada, DLT for India (see README).
            </>
          )}
        </p>
        <div className="mt-2 divide-y divide-black/5 dark:divide-white/5">
          <ConfigRow label="US/Canada sender number" value={smsConfigStatus.us.from} />
          <ConfigRow label="India sender number" value={smsConfigStatus.india.from} />
        </div>
      </Card>

      <Card className="mt-4 p-0">
        <h2 className="flex items-center gap-2 p-4 pb-0 font-semibold">
          Join-nudge voice call
          <Badge tone={isVoiceCallConfigured ? "success" : "danger"}>
            {isVoiceCallConfigured ? "Configured" : "Not configured"}
          </Badge>
        </h2>
        <p className="px-4 pt-1 text-xs text-black/50 dark:text-white/50">
          The join-nudge plays its message over an automated phone call, not a WhatsApp voice
          note — WhatsApp templates can&apos;t carry audio, so a proactive voice note outside a
          24h customer-service window always fails (Twilio error 63016). Calls aren&apos;t
          subject to that rule. The US number below is shared with SMS above (confirmed working
          for Voice too); the India number is deliberately separate from SMS&apos;s{" "}
          <code>TWILIO_SMS_FROM_INDIA</code> — that number is carrier-flagged Do-Not-Originate
          for Voice (Twilio error 21212, confirmed live), since it was provisioned for messaging,
          not genuine Voice calling, and verified Caller ID doesn&apos;t override a DNO flag. Set{" "}
          <code>TWILIO_VOICE_FROM_INDIA</code> once a real Voice-capable Indian number is set up
          (needs Twilio&apos;s India KYC/regulatory bundle) — until then, calls to Indian numbers
          are skipped rather than attempted and logged as a permanently-failing error.
        </p>
        <div className="mt-2 divide-y divide-black/5 dark:divide-white/5">
          <ConfigRow label="US/Canada calling number" value={voiceCallConfigStatus.us.from} />
          <ConfigRow label="India calling number" value={voiceCallConfigStatus.india.from} />
        </div>
      </Card>

      <form method="get" className="mt-4 flex flex-wrap items-end gap-3">
        <div className="w-48">
          <label className="mb-1 block text-xs font-medium text-black/60 dark:text-white/60">Status</label>
          <CheckboxMultiSelect
            name="status"
            options={[
              { value: "SENT", label: "Sent" },
              { value: "FAILED", label: "Failed" },
              { value: "SKIPPED", label: "Skipped" },
            ]}
            defaultSelected={statuses}
            placeholder="All statuses"
          />
        </div>
        <button
          type="submit"
          className="rounded-lg bg-brand-700 px-4 py-2 text-sm font-medium text-white hover:bg-brand-600"
        >
          Filter
        </button>
        {statuses.length > 0 && (
          <a href="/superadmin/reminders" className="text-sm font-medium text-black/50 hover:underline dark:text-white/50">
            Clear filter
          </a>
        )}
      </form>

      <Card className="mt-6 p-0">
        <div className="divide-y divide-black/5 dark:divide-white/5">
          {logs.map((log) => (
            <div key={log.id} className="flex flex-wrap items-center gap-2 px-4 py-3 text-sm">
              {log.user && <Badge>{log.user.site}</Badge>}
              <Badge tone={log.status === "SENT" ? "success" : log.status === "FAILED" ? "danger" : "default"}>
                {log.status}
              </Badge>
              <span className="font-medium">{log.kind}</span>
              <span className="text-black/50 dark:text-white/50">{log.channel}</span>
              <NotificationAddresses log={log} />
              <DeliveryStatusBadge log={log} />
              <span className="text-black/60 dark:text-white/60">
                {log.user ? `${log.user.name} (${log.user.email})` : "—"}
              </span>
              {log.error && <span className="text-red-600 dark:text-red-400">— {log.error}</span>}
              <span className="ml-auto whitespace-nowrap text-xs text-black/40 dark:text-white/40">
                {formatWhenFor(log.createdAt, viewerTimezone)}
              </span>
            </div>
          ))}
          {logs.length === 0 && (
            <p className="p-4 text-sm text-black/50 dark:text-white/50">No matching notifications.</p>
          )}
        </div>
      </Card>
    </div>
  );
}
