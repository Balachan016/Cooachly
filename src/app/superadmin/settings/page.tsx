import { prisma } from "@/lib/prisma";
import { requireRole } from "@/lib/dal";
import { Card } from "@/components/ui";
import { ExchangeRateForm } from "./exchange-rate-form";
import { ConsentTemplateForm } from "./consent-template-form";
import { RepairBlockedSlotsButton } from "./repair-blocked-slots-button";
import { getConsentTemplateSource } from "@/lib/consent";

export default async function SuperadminSettingsPage() {
  await requireRole("SUPERADMIN");

  const [usdToInr, professorConsent, studentConsent] = await Promise.all([
    prisma.exchangeRate.findUnique({ where: { fromCurrency_toCurrency: { fromCurrency: "usd", toCurrency: "inr" } } }),
    getConsentTemplateSource("PROFESSOR"),
    getConsentTemplateSource("STUDENT"),
  ]);

  return (
    <div>
      <h1 className="text-2xl font-semibold">Settings</h1>
      <p className="mt-1 text-sm text-black/60 dark:text-white/60">Platform-wide settings that apply across both sites.</p>

      <Card className="mt-6">
        <h2 className="font-semibold">Currency conversion</h2>
        <p className="mt-1 text-sm text-black/50 dark:text-white/50">
          A fixed rate you set manually — no external exchange-rate API is used. Every USD amount on the admin
          Expenses and P&amp;L pages converts to INR using whatever&apos;s set here, until you update it again.
        </p>
        <ExchangeRateForm fromCurrency="usd" toCurrency="inr" rate={usdToInr?.rate ?? null} />
        {usdToInr && (
          <p className="mt-3 text-xs text-black/40 dark:text-white/40">
            Last updated {new Intl.DateTimeFormat("en-US", { dateStyle: "medium", timeStyle: "short" }).format(usdToInr.updatedAt)}.
          </p>
        )}
      </Card>

      <Card className="mt-6">
        <h2 className="font-semibold">Consent agreements</h2>
        <p className="mt-1 text-sm text-black/50 dark:text-white/50">
          Shown to every professor/guru and student once per calendar month before they can use their dashboard —
          they must check every item before continuing. Use <code>{"{{brandName}}"}</code> and{" "}
          <code>{"{{roleLabel}}"}</code> / <code>{"{{roleLabelLower}}"}</code> so the same text works for both
          Cooachly and Arts (where professors are called &quot;Guru&quot;). Each checklist item is a line starting
          with ☐.
        </p>
        <div className="mt-4 grid gap-6 lg:grid-cols-2">
          <ConsentTemplateForm role="PROFESSOR" label="Professor / Guru" content={professorConsent} />
          <ConsentTemplateForm role="STUDENT" label="Student" content={studentConsent} />
        </div>
      </Card>

      <Card className="mt-6">
        <h2 className="font-semibold">Fix hidden availability slots</h2>
        <p className="mt-1 text-sm text-black/50 dark:text-white/50">
          One-time cleanup for a bug (already fixed going forward) where a professor who cancelled a day, then
          removed and re-added their availability for that same date/time, would find the slot still hidden — left
          over from the earlier cancellation. Safe to run anytime and as many times as you like: it only clears a
          cancellation that exactly matches a slot a professor&apos;s <em>current</em> availability would generate
          right now, and never touches a slot that&apos;s still genuinely cancelled. Covers every professor on both
          sites in one pass.
        </p>
        <div className="mt-4">
          <RepairBlockedSlotsButton />
        </div>
      </Card>
    </div>
  );
}
