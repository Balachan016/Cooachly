"use client";

import { useState } from "react";
import type { Prisma } from "@prisma/client";
import { PaymentRow } from "./payment-row";

const MONTHS = [
  "January", "February", "March", "April", "May", "June",
  "July", "August", "September", "October", "November", "December",
];

type PaymentWithParties = Prisma.MonthlyPaymentGetPayload<{
  include: { student: true; professor: { include: { professorProfile: true } } };
}>;

/**
 * A "record payment" submission covering more than one professor creates one
 * MonthlyPayment row per professor (each needs their own correct share, or
 * P&L revenue would be double-counted) — this merges those same-batch rows
 * back into a single summary row for display, since from the admin's point
 * of view it was one combined payment. "Show split" reveals the individual
 * rows underneath, still editable/deletable one at a time.
 */
export function PaymentGroupRow({ rows, canEdit }: { rows: PaymentWithParties[]; canEdit: boolean }) {
  const [expanded, setExpanded] = useState(false);

  if (rows.length === 1) return <PaymentRow payment={rows[0]} canEdit={canEdit} />;

  const first = rows[0];
  const totalCents = rows.reduce((sum, r) => sum + r.amountCents, 0);
  const professorLabel = rows.map((r) => `${r.professor.name} · ${r.professor.professorProfile?.subject || "Coaching"}`).join(", ");

  return (
    <>
      <tr className="border-b border-black/5 last:border-0 dark:border-white/5">
        <td className="py-2 pr-3 font-medium">{first.student.name}</td>
        <td className="py-2 pr-3">
          {professorLabel}
          <button
            type="button"
            onClick={() => setExpanded((v) => !v)}
            className="ml-2 text-xs font-medium text-brand-700 hover:underline dark:text-brand-400"
          >
            {expanded ? "Hide split" : "Show split"}
          </button>
        </td>
        <td className="py-2 pr-3">
          {MONTHS[first.periodMonth - 1]} {first.periodYear}
        </td>
        <td className="py-2 pr-3 text-right">
          {first.currency === "inr" ? "₹" : `${first.currency.toUpperCase()} `}
          {(totalCents / 100).toLocaleString("en-IN")}
        </td>
        <td className="py-2 pr-3">{new Intl.DateTimeFormat("en-US", { dateStyle: "medium" }).format(first.paidAt)}</td>
        <td className="py-2 max-w-[16rem] text-xs text-black/60 dark:text-white/60">{first.notes || "—"}</td>
        {canEdit && <td className="py-2 pl-3" />}
      </tr>
      {expanded && rows.map((r) => <PaymentRow key={r.id} payment={r} canEdit={canEdit} />)}
    </>
  );
}
