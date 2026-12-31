"use server";

import crypto from "crypto";
import * as z from "zod";
import { Prisma } from "@prisma/client";
import { revalidatePath } from "next/cache";
import { prisma } from "@/lib/prisma";
import { requireRole } from "@/lib/dal";
import { logAudit } from "@/lib/audit";
import { sitePath } from "@/lib/site";

export type PaymentsActionState = { message?: string; success?: true } | undefined;

const RecordPaymentSchema = z.object({
  studentIds: z.array(z.string().min(1)).min(1, "Please select at least one student."),
  professorIds: z.array(z.string().min(1)).min(1, "Please select at least one professor."),
  paymentType: z.enum(["monthly", "yearly"]).default("monthly"),
  forMonth: z.coerce.number().int().min(1).max(12),
  forYear: z.coerce.number().int().min(2020).max(2100),
  amountCents: z.coerce.number().int().positive("Amount must be greater than zero."),
  currency: z.string().trim().min(1).default("inr"),
  paidAt: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Please pick a payment date."),
  monthlyClassQuota: z.coerce.number().int().min(1).max(60).optional(),
  notes: z.string().trim().optional(),
});

const MONTH_NAMES = [
  "January", "February", "March", "April", "May", "June",
  "July", "August", "September", "October", "November", "December",
];

/** The 12 consecutive {year, month} periods starting at (forYear, forMonth), wrapping across a year boundary as needed. */
function yearOfPeriods(forYear: number, forMonth: number): { year: number; month: number }[] {
  return Array.from({ length: 12 }, (_, i) => {
    const absoluteMonth = forMonth - 1 + i;
    return { year: forYear + Math.floor(absoluteMonth / 12), month: (absoluteMonth % 12) + 1 };
  });
}

/**
 * Admin/superadmin, Cooachly only: records a package payment across every
 * selected student/professor pairing, covering either the one chosen month
 * or, for a yearly package, the 12 consecutive months starting at the chosen
 * month — each (student, professor, period) combo gets its own
 * MonthlyPayment row, so the existing month-by-month slot-access check,
 * quota tracking, and cash-basis P&L (which all key off MonthlyPayment) need
 * no special case for "yearly" at all: the whole year's revenue is still
 * recognized in the month the money actually came in, since every row shares
 * the same `paidAt`.
 *
 * The one entered `amount` is a single combined payment, split evenly
 * (cents-accurate — any leftover cent goes to the first cell) across every
 * (professor × period) cell — covers one student paying one lump sum across
 * several professors/classes (e.g. Math + Science) as well as a yearly
 * package across months, compounded if both apply. That same split is
 * applied independently to *each* selected student (every student is
 * assumed to have paid this same total, not a share of one shared pool) —
 * for bulk-logging several students who all paid the same combined amount
 * across the same set of professors. The split is still real (each
 * professor's own row has to carry their actual share, or P&L revenue would
 * be double-counted) — but every professor's row for the same (student,
 * period) shares a `batchId`, so the payments history can show this
 * submission as one merged entry instead of several same-looking smaller
 * ones.
 *
 * Upserts a StudentEnrollment row per (student, professor) pair first
 * (creating it with the given quota, or updating the quota if one was
 * provided) so a payment always has an enrollment to sit under; recording
 * the same month twice just corrects the earlier entry instead of creating
 * a duplicate.
 */
export async function recordMonthlyPayment(_state: PaymentsActionState, formData: FormData): Promise<PaymentsActionState> {
  const session = await requireRole("ADMIN", "SUPERADMIN");
  if (session.site !== "COOACHLY") return { message: "Payments aren't used on this site." };

  const parsed = RecordPaymentSchema.safeParse({
    studentIds: formData.getAll("studentId").map(String).filter(Boolean),
    professorIds: formData.getAll("professorId").map(String).filter(Boolean),
    paymentType: formData.get("paymentType") || undefined,
    forMonth: formData.get("forMonth"),
    forYear: formData.get("forYear"),
    amountCents: Math.round(Number(formData.get("amount") || 0) * 100),
    currency: formData.get("currency") || "inr",
    paidAt: formData.get("paidAt"),
    monthlyClassQuota: formData.get("monthlyClassQuota") || undefined,
    notes: formData.get("notes") || undefined,
  });
  if (!parsed.success) return { message: parsed.error.issues[0]?.message ?? "Please fill in the payment details." };

  const { studentIds, professorIds, paymentType, forMonth, forYear, amountCents, currency, paidAt, monthlyClassQuota, notes } = parsed.data;

  const [students, professors] = await Promise.all([
    prisma.user.findMany({ where: { id: { in: studentIds }, role: "STUDENT", site: session.site } }),
    prisma.user.findMany({ where: { id: { in: professorIds }, role: "PROFESSOR", site: session.site } }),
  ]);
  if (students.length !== studentIds.length) return { message: "One or more selected students weren't found." };
  if (professors.length !== professorIds.length) return { message: "One or more selected professors weren't found." };

  const periods = paymentType === "yearly" ? yearOfPeriods(forYear, forMonth) : [{ year: forYear, month: forMonth }];
  const cells = periods.flatMap((period) => professorIds.map((professorId) => ({ period, professorId })));
  // Split evenly across every (professor × period) cell, cents-accurate —
  // any leftover cent from the division goes to the first cell so nothing
  // is lost. Applied fresh for each student below, not shared across them.
  const baseShare = Math.floor(amountCents / cells.length);
  const remainder = amountCents - baseShare * cells.length;
  const paidAtDate = new Date(`${paidAt}T00:00:00.000Z`);
  const rangeLabel =
    paymentType === "yearly"
      ? `${MONTH_NAMES[periods[0].month - 1]} ${periods[0].year} – ${MONTH_NAMES[periods[11].month - 1]} ${periods[11].year}`
      : `${MONTH_NAMES[forMonth - 1]} ${forYear}`;
  const yearlyNote = paymentType === "yearly" ? `Yearly package covering ${rangeLabel}.` : null;
  const splitNote = cells.length > 1 ? `Combined payment split across ${professorIds.length} professor(s).` : null;
  const combinedNotes = [yearlyNote, splitNote, notes || null].filter(Boolean).join(" ") || null;

  const professorById = new Map(professors.map((p) => [p.id, p]));
  const studentById = new Map(students.map((s) => [s.id, s]));

  const ops: Prisma.PrismaPromise<unknown>[] = [];
  for (const studentId of studentIds) {
    for (const professorId of professorIds) {
      ops.push(
        prisma.studentEnrollment.upsert({
          where: { studentId_professorId: { studentId, professorId } },
          create: { studentId, professorId, monthlyClassQuota: monthlyClassQuota ?? 8 },
          update: monthlyClassQuota ? { monthlyClassQuota } : {},
        })
      );
    }
    // One batchId per (student, period) when more than one professor shares
    // that period's cell — ties their individually-split rows back together
    // so the payments history can display this submission as a single
    // combined entry, even though each professor still keeps their own row
    // (and their own correct share of the revenue).
    const batchIdByPeriod = new Map<string, string>();
    if (professorIds.length > 1) {
      for (const period of periods) {
        batchIdByPeriod.set(`${period.year}-${period.month}`, crypto.randomUUID());
      }
    }
    cells.forEach((cell, i) => {
      const share = baseShare + (i === 0 ? remainder : 0);
      const batchId = batchIdByPeriod.get(`${cell.period.year}-${cell.period.month}`) ?? null;
      ops.push(
        prisma.monthlyPayment.upsert({
          where: {
            studentId_professorId_periodYear_periodMonth: {
              studentId,
              professorId: cell.professorId,
              periodYear: cell.period.year,
              periodMonth: cell.period.month,
            },
          },
          create: {
            studentId,
            professorId: cell.professorId,
            periodYear: cell.period.year,
            periodMonth: cell.period.month,
            amountCents: share,
            currency: currency.toLowerCase(),
            paidAt: paidAtDate,
            notes: combinedNotes,
            recordedById: session.userId,
            batchId,
          },
          update: {
            amountCents: share,
            currency: currency.toLowerCase(),
            paidAt: paidAtDate,
            notes: combinedNotes,
            recordedById: session.userId,
            batchId,
          },
        })
      );
    });
  }

  await prisma.$transaction(ops);

  const studentNames = studentIds.map((id) => studentById.get(id)?.name).filter(Boolean).join(", ");
  const professorNames = professorIds.map((id) => professorById.get(id)?.name).filter(Boolean).join(", ");

  await logAudit({
    site: session.site,
    action: "MONTHLY_PAYMENT_RECORDED",
    actorId: session.userId,
    targetType: "User",
    targetId: studentIds[0],
    detail: `${studentNames} paid ${professorNames} for ${rangeLabel}: ${amountCents / 100} ${currency.toUpperCase()}`,
  });

  revalidatePath(sitePath(session.site, "/admin/payments"));
  return {
    message:
      studentIds.length === 1 && professorIds.length === 1
        ? `Recorded ${studentNames}'s payment to ${professorNames} for ${rangeLabel}.`
        : `Recorded ${studentIds.length} student(s) × ${professorIds.length} professor(s) for ${rangeLabel}.`,
    success: true,
  };
}

export async function setSlotViewOverride(studentId: string, professorId: string, override: boolean) {
  const session = await requireRole("ADMIN", "SUPERADMIN");
  if (session.site !== "COOACHLY") return;

  const [student, professor] = await Promise.all([
    prisma.user.findUnique({ where: { id: studentId, role: "STUDENT", site: session.site } }),
    prisma.user.findUnique({ where: { id: professorId, role: "PROFESSOR", site: session.site } }),
  ]);
  if (!student || !professor) return;

  await prisma.studentEnrollment.upsert({
    where: { studentId_professorId: { studentId, professorId } },
    create: { studentId, professorId, slotViewOverride: override },
    update: { slotViewOverride: override },
  });

  await logAudit({
    site: session.site,
    action: "SLOT_VIEW_OVERRIDE_CHANGED",
    actorId: session.userId,
    targetType: "User",
    targetId: studentId,
    detail: `${override ? "Enabled" : "Disabled"} slot-view override for ${student.name} with ${professor.name}`,
  });

  revalidatePath(sitePath(session.site, "/admin/payments"));
}

const EditPaymentSchema = z.object({
  periodYear: z.coerce.number().int().min(2020).max(2100),
  periodMonth: z.coerce.number().int().min(1).max(12),
  amountCents: z.coerce.number().int().positive("Amount must be greater than zero."),
  currency: z.string().trim().min(1).default("inr"),
  paidAt: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Please pick a payment date."),
  notes: z.string().trim().optional(),
});

/**
 * Superadmin-only: corrects an existing payment row in place (wrong
 * amount, date, or month typo'd in at recording time) rather than
 * re-recording it. Doesn't let the student/professor pairing itself
 * change — that identity is what the enrollment and quota logic key off,
 * so correcting a mis-assigned payment is a delete + a fresh record instead.
 */
export async function updateMonthlyPayment(paymentId: string, _state: PaymentsActionState, formData: FormData): Promise<PaymentsActionState> {
  const session = await requireRole("SUPERADMIN");

  const existing = await prisma.monthlyPayment.findUnique({
    where: { id: paymentId },
    include: { student: true, professor: true },
  });
  if (!existing) return { message: "Payment not found." };

  const parsed = EditPaymentSchema.safeParse({
    periodYear: formData.get("periodYear"),
    periodMonth: formData.get("periodMonth"),
    amountCents: Math.round(Number(formData.get("amount") || 0) * 100),
    currency: formData.get("currency") || "inr",
    paidAt: formData.get("paidAt"),
    notes: formData.get("notes") || undefined,
  });
  if (!parsed.success) return { message: parsed.error.issues[0]?.message ?? "Please fill in the payment details." };

  const { periodYear, periodMonth, amountCents, currency, paidAt, notes } = parsed.data;

  try {
    await prisma.monthlyPayment.update({
      where: { id: paymentId },
      data: {
        periodYear,
        periodMonth,
        amountCents,
        currency: currency.toLowerCase(),
        paidAt: new Date(`${paidAt}T00:00:00.000Z`),
        notes: notes || null,
      },
    });
  } catch (err) {
    if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002") {
      return { message: `${existing.student.name} already has a payment to ${existing.professor.name} recorded for that month.` };
    }
    throw err;
  }

  await logAudit({
    site: existing.student.site,
    action: "MONTHLY_PAYMENT_UPDATED",
    actorId: session.userId,
    targetType: "User",
    targetId: existing.studentId,
    detail: `Edited ${existing.student.name}'s payment to ${existing.professor.name} for ${periodMonth}/${periodYear}: ${amountCents / 100} ${currency.toUpperCase()}`,
  });

  revalidatePath(sitePath(existing.student.site, "/admin/payments"));
  return { message: "Payment updated.", success: true };
}

/** Superadmin-only: permanently removes a payment row (e.g. recorded against the wrong student/professor entirely). */
export async function deleteMonthlyPayment(paymentId: string): Promise<{ message: string }> {
  const session = await requireRole("SUPERADMIN");

  const existing = await prisma.monthlyPayment.findUnique({
    where: { id: paymentId },
    include: { student: true, professor: true },
  });
  if (!existing) return { message: "Payment not found." };

  await prisma.monthlyPayment.delete({ where: { id: paymentId } });

  await logAudit({
    site: existing.student.site,
    action: "MONTHLY_PAYMENT_DELETED",
    actorId: session.userId,
    targetType: "User",
    targetId: existing.studentId,
    detail: `Deleted ${existing.student.name}'s payment to ${existing.professor.name} for ${existing.periodMonth}/${existing.periodYear}: ${existing.amountCents / 100} ${existing.currency.toUpperCase()}`,
  });

  revalidatePath(sitePath(existing.student.site, "/admin/payments"));
  return { message: "Payment deleted." };
}

const PayoutSchema = z.object({
  professorIds: z.array(z.string().min(1)).min(1, "Please select at least one professor."),
  amountCents: z.coerce.number().int().positive("Amount must be greater than zero."),
  currency: z.string().trim().min(1).default("inr"),
  paidAt: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Please pick a payout date."),
  periodYear: z.coerce.number().int().min(2020).max(2100),
  periodMonth: z.coerce.number().int().min(1).max(12),
  notes: z.string().trim().optional(),
});

/**
 * Records the same payout amount to every selected professor for the chosen
 * month — unlike recordMonthlyPayment, there's no split across recipients:
 * each professor is paid the full entered amount (the common case being "I
 * paid these N professors ₹X each this month"), one ProfessorPayout row per
 * professor.
 */
export async function recordProfessorPayout(_state: PaymentsActionState, formData: FormData): Promise<PaymentsActionState> {
  const session = await requireRole("ADMIN", "SUPERADMIN");
  if (session.site !== "COOACHLY") return { message: "Payouts aren't used on this site." };

  const parsed = PayoutSchema.safeParse({
    professorIds: formData.getAll("professorId").map(String).filter(Boolean),
    amountCents: Math.round(Number(formData.get("amount") || 0) * 100),
    currency: formData.get("currency") || "inr",
    paidAt: formData.get("paidAt"),
    periodYear: formData.get("periodYear"),
    periodMonth: formData.get("periodMonth"),
    notes: formData.get("notes") || undefined,
  });
  if (!parsed.success) return { message: parsed.error.issues[0]?.message ?? "Please fill in the payout details." };

  const { professorIds, amountCents, currency, paidAt, periodYear, periodMonth, notes } = parsed.data;

  const professors = await prisma.user.findMany({ where: { id: { in: professorIds }, role: "PROFESSOR", site: session.site } });
  if (professors.length !== professorIds.length) return { message: "One or more selected professors weren't found." };

  const paidAtDate = new Date(`${paidAt}T00:00:00.000Z`);
  await prisma.professorPayout.createMany({
    data: professorIds.map((professorId) => ({
      professorId,
      periodYear,
      periodMonth,
      amountCents,
      currency: currency.toLowerCase(),
      paidAt: paidAtDate,
      notes: notes || null,
      recordedById: session.userId,
    })),
  });

  const professorNames = professors.map((p) => p.name).join(", ");
  await logAudit({
    site: session.site,
    action: "PROFESSOR_PAYOUT_RECORDED",
    actorId: session.userId,
    targetType: "User",
    targetId: professorIds[0],
    detail: `Paid ${professorNames} ${amountCents / 100} ${currency.toUpperCase()} each for ${periodMonth}/${periodYear}`,
  });

  revalidatePath(sitePath(session.site, "/admin/payouts"));
  return {
    message:
      professorIds.length === 1
        ? `Recorded payout to ${professorNames} for ${periodMonth}/${periodYear}.`
        : `Recorded payouts to ${professorIds.length} professors for ${periodMonth}/${periodYear}.`,
    success: true,
  };
}

/** Superadmin-only: corrects an existing payout row in place. */
export async function updateProfessorPayout(payoutId: string, _state: PaymentsActionState, formData: FormData): Promise<PaymentsActionState> {
  const session = await requireRole("SUPERADMIN");

  const existing = await prisma.professorPayout.findUnique({ where: { id: payoutId }, include: { professor: true } });
  if (!existing) return { message: "Payout not found." };

  const parsed = PayoutSchema.omit({ professorIds: true }).safeParse({
    amountCents: Math.round(Number(formData.get("amount") || 0) * 100),
    currency: formData.get("currency") || "inr",
    paidAt: formData.get("paidAt"),
    periodYear: formData.get("periodYear"),
    periodMonth: formData.get("periodMonth"),
    notes: formData.get("notes") || undefined,
  });
  if (!parsed.success) return { message: parsed.error.issues[0]?.message ?? "Please fill in the payout details." };

  const { amountCents, currency, paidAt, periodYear, periodMonth, notes } = parsed.data;

  await prisma.professorPayout.update({
    where: { id: payoutId },
    data: {
      periodYear,
      periodMonth,
      amountCents,
      currency: currency.toLowerCase(),
      paidAt: new Date(`${paidAt}T00:00:00.000Z`),
      notes: notes || null,
    },
  });

  await logAudit({
    site: existing.professor.site,
    action: "PROFESSOR_PAYOUT_UPDATED",
    actorId: session.userId,
    targetType: "User",
    targetId: existing.professorId,
    detail: `Edited payout to ${existing.professor.name} for ${periodMonth}/${periodYear}: ${amountCents / 100} ${currency.toUpperCase()}`,
  });

  revalidatePath(sitePath(existing.professor.site, "/admin/payouts"));
  return { message: "Payout updated.", success: true };
}

/** Superadmin-only: permanently removes a payout row. */
export async function deleteProfessorPayout(payoutId: string): Promise<{ message: string }> {
  const session = await requireRole("SUPERADMIN");

  const existing = await prisma.professorPayout.findUnique({ where: { id: payoutId }, include: { professor: true } });
  if (!existing) return { message: "Payout not found." };

  await prisma.professorPayout.delete({ where: { id: payoutId } });

  await logAudit({
    site: existing.professor.site,
    action: "PROFESSOR_PAYOUT_DELETED",
    actorId: session.userId,
    targetType: "User",
    targetId: existing.professorId,
    detail: `Deleted payout to ${existing.professor.name} for ${existing.periodMonth}/${existing.periodYear}: ${existing.amountCents / 100} ${existing.currency.toUpperCase()}`,
  });

  revalidatePath(sitePath(existing.professor.site, "/admin/payouts"));
  return { message: "Payout deleted." };
}

const ExpenseSchema = z.object({
  serviceName: z.string().trim().min(1, "Please name the service."),
  amountCents: z.coerce.number().int().positive("Amount must be greater than zero."),
  currency: z.string().trim().min(1).default("usd"),
  billedAt: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Please pick a billing date."),
  notes: z.string().trim().optional(),
});

export async function logSubscriptionExpense(_state: PaymentsActionState, formData: FormData): Promise<PaymentsActionState> {
  const session = await requireRole("ADMIN", "SUPERADMIN");
  if (session.site !== "COOACHLY") return { message: "Subscription spend tracking isn't used on this site." };

  const parsed = ExpenseSchema.safeParse({
    serviceName: formData.get("serviceName"),
    amountCents: Math.round(Number(formData.get("amount") || 0) * 100),
    currency: formData.get("currency") || "usd",
    billedAt: formData.get("billedAt"),
    notes: formData.get("notes") || undefined,
  });
  if (!parsed.success) return { message: parsed.error.issues[0]?.message ?? "Please fill in the charge details." };

  const { serviceName, amountCents, currency, billedAt, notes } = parsed.data;

  await prisma.subscriptionExpense.create({
    data: {
      serviceName,
      amountCents,
      currency: currency.toLowerCase(),
      billedAt: new Date(`${billedAt}T00:00:00.000Z`),
      notes: notes || null,
      recordedById: session.userId,
    },
  });

  await logAudit({
    site: session.site,
    action: "SUBSCRIPTION_EXPENSE_LOGGED",
    actorId: session.userId,
    detail: `Logged ${serviceName}: ${amountCents / 100} ${currency.toUpperCase()}`,
  });

  revalidatePath(sitePath(session.site, "/admin/expenses"));
  return { message: `Logged ${serviceName} charge.`, success: true };
}

/** Superadmin-only: corrects an existing logged charge in place. */
export async function updateSubscriptionExpense(expenseId: string, _state: PaymentsActionState, formData: FormData): Promise<PaymentsActionState> {
  const session = await requireRole("SUPERADMIN");

  const existing = await prisma.subscriptionExpense.findUnique({ where: { id: expenseId } });
  if (!existing) return { message: "Charge not found." };

  const parsed = ExpenseSchema.safeParse({
    serviceName: formData.get("serviceName"),
    amountCents: Math.round(Number(formData.get("amount") || 0) * 100),
    currency: formData.get("currency") || "usd",
    billedAt: formData.get("billedAt"),
    notes: formData.get("notes") || undefined,
  });
  if (!parsed.success) return { message: parsed.error.issues[0]?.message ?? "Please fill in the charge details." };

  const { serviceName, amountCents, currency, billedAt, notes } = parsed.data;

  await prisma.subscriptionExpense.update({
    where: { id: expenseId },
    data: {
      serviceName,
      amountCents,
      currency: currency.toLowerCase(),
      billedAt: new Date(`${billedAt}T00:00:00.000Z`),
      notes: notes || null,
    },
  });

  await logAudit({
    site: session.site,
    action: "SUBSCRIPTION_EXPENSE_UPDATED",
    actorId: session.userId,
    detail: `Edited ${serviceName} charge: ${amountCents / 100} ${currency.toUpperCase()}`,
  });

  revalidatePath(sitePath(session.site, "/admin/expenses"));
  return { message: "Charge updated.", success: true };
}

/** Superadmin-only: permanently removes a logged charge. */
export async function deleteSubscriptionExpense(expenseId: string): Promise<{ message: string }> {
  const session = await requireRole("SUPERADMIN");

  const existing = await prisma.subscriptionExpense.findUnique({ where: { id: expenseId } });
  if (!existing) return { message: "Charge not found." };

  await prisma.subscriptionExpense.delete({ where: { id: expenseId } });

  await logAudit({
    site: session.site,
    action: "SUBSCRIPTION_EXPENSE_DELETED",
    actorId: session.userId,
    detail: `Deleted ${existing.serviceName} charge: ${existing.amountCents / 100} ${existing.currency.toUpperCase()}`,
  });

  revalidatePath(sitePath(session.site, "/admin/expenses"));
  return { message: "Charge deleted." };
}

const ExchangeRateSchema = z.object({
  fromCurrency: z.string().trim().min(1),
  toCurrency: z.string().trim().min(1),
  rate: z.coerce.number().positive("Rate must be greater than zero."),
});

export async function updateExchangeRate(_state: PaymentsActionState, formData: FormData): Promise<PaymentsActionState> {
  const session = await requireRole("SUPERADMIN");

  const parsed = ExchangeRateSchema.safeParse({
    fromCurrency: formData.get("fromCurrency"),
    toCurrency: formData.get("toCurrency"),
    rate: formData.get("rate"),
  });
  if (!parsed.success) return { message: parsed.error.issues[0]?.message ?? "Please fill in the exchange rate." };

  const fromCurrency = parsed.data.fromCurrency.toLowerCase();
  const toCurrency = parsed.data.toCurrency.toLowerCase();

  await prisma.exchangeRate.upsert({
    where: { fromCurrency_toCurrency: { fromCurrency, toCurrency } },
    create: { fromCurrency, toCurrency, rate: parsed.data.rate, updatedById: session.userId },
    update: { rate: parsed.data.rate, updatedById: session.userId },
  });

  await logAudit({
    site: session.site,
    action: "EXCHANGE_RATE_UPDATED",
    actorId: session.userId,
    detail: `${fromCurrency.toUpperCase()} → ${toCurrency.toUpperCase()} set to ${parsed.data.rate}`,
  });

  revalidatePath("/superadmin/settings");
  revalidatePath(sitePath(session.site, "/admin/pnl"));
  revalidatePath(sitePath(session.site, "/admin/expenses"));
  return { message: `Updated ${fromCurrency.toUpperCase()} → ${toCurrency.toUpperCase()} to ${parsed.data.rate}.`, success: true };
}
