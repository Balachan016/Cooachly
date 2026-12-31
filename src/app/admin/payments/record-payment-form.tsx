"use client";

import { useActionState, useEffect, useRef, useState } from "react";
import { recordMonthlyPayment } from "@/actions/payments";
import { Button, Input, Label, Select } from "@/components/ui";
import { CheckboxMultiSelect } from "@/components/checkbox-multi-select";

const MONTHS = [
  "January", "February", "March", "April", "May", "June",
  "July", "August", "September", "October", "November", "December",
];

function todayDateString(): string {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
}

export function RecordPaymentForm({
  students,
  professors,
}: {
  students: { id: string; name: string }[];
  professors: { id: string; name: string; subject: string }[];
}) {
  const formRef = useRef<HTMLFormElement>(null);
  const [state, formAction, pending] = useActionState(recordMonthlyPayment, undefined);
  const [paymentType, setPaymentType] = useState<"monthly" | "yearly">("monthly");
  const now = new Date();

  useEffect(() => {
    if (state?.success) formRef.current?.reset();
  }, [state]);

  return (
    <form ref={formRef} action={formAction} className="mt-4 space-y-4">
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <div>
          <Label htmlFor="pay-student">Student</Label>
          <CheckboxMultiSelect
            name="studentId"
            options={students.map((s) => ({ value: s.id, label: s.name }))}
            defaultSelected={[]}
            placeholder="Select student(s)"
          />
        </div>
        <div>
          <Label htmlFor="pay-professor">Professor (subject)</Label>
          <CheckboxMultiSelect
            name="professorId"
            options={professors.map((p) => ({ value: p.id, label: `${p.name} — ${p.subject || "Coaching"}` }))}
            defaultSelected={[]}
            placeholder="Select professor(s)"
          />
        </div>
        <div>
          <Label htmlFor="pay-type">Package</Label>
          <Select
            id="pay-type"
            name="paymentType"
            value={paymentType}
            onChange={(e) => setPaymentType(e.target.value as "monthly" | "yearly")}
          >
            <option value="monthly">Monthly</option>
            <option value="yearly">Yearly (12 months)</option>
          </Select>
        </div>
        <div>
          <Label htmlFor="pay-amount">{paymentType === "yearly" ? "Total for the year (₹)" : "Amount (₹)"}</Label>
          <Input id="pay-amount" name="amount" type="number" min="1" step="1" required placeholder={paymentType === "yearly" ? "144000" : "14400"} />
        </div>
      </div>

      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <div>
          <Label htmlFor="pay-for-month">{paymentType === "yearly" ? "Starting month" : "For month"}</Label>
          <Select id="pay-for-month" name="forMonth" defaultValue={String(now.getMonth() + 1)} required>
            {MONTHS.map((m, i) => (
              <option key={m} value={i + 1}>
                {m}
              </option>
            ))}
          </Select>
        </div>
        <div>
          <Label htmlFor="pay-for-year">Year</Label>
          <Input id="pay-for-year" name="forYear" type="number" defaultValue={now.getFullYear()} required />
        </div>
        <div>
          <Label htmlFor="pay-date">Date paid</Label>
          <Input id="pay-date" name="paidAt" type="date" defaultValue={todayDateString()} required />
        </div>
        <div>
          <Label htmlFor="pay-quota">Monthly quota (optional)</Label>
          <Input id="pay-quota" name="monthlyClassQuota" type="number" min="1" max="60" placeholder="8 (default)" />
        </div>
      </div>
      {paymentType === "yearly" && (
        <p className="text-xs text-black/50 dark:text-white/50">
          Covers 12 consecutive months starting from the month above — split evenly across each month&apos;s record,
          but the student is unlocked for booking in every one of those months as they come.
        </p>
      )}
      <p className="text-xs text-black/50 dark:text-white/50">
        Selecting more than one professor splits the amount evenly between them (e.g. one student paying a single
        combined amount across two classes) — each professor still keeps their own correct share internally, but the
        history below shows it as a single combined entry (use &quot;Show split&quot; to see the breakdown).
        Selecting more than one student records this same amount — split the same way across the selected
        professor(s) — for each of them, not divided between the students.
      </p>

      <div>
        <Label htmlFor="pay-notes">Notes (optional)</Label>
        <Input id="pay-notes" name="notes" placeholder="e.g. bank transfer ref" />
      </div>

      <input type="hidden" name="currency" value="inr" />
      <Button type="submit" disabled={pending}>
        {pending ? "Recording…" : "Record payment"}
      </Button>
      {state?.message && (
        <p className={`text-sm ${state.success ? "text-brand-700 dark:text-brand-400" : "text-red-600 dark:text-red-400"}`}>{state.message}</p>
      )}
    </form>
  );
}
