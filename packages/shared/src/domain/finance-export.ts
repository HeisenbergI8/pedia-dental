import { addMonths, format, parseISO, subDays } from "date-fns";
import type { Payment } from "../schemas/billing";
import type { Branch } from "../schemas/tenancy";
import { ExportMonth, type FinanceExport, type FinanceExportRow, type FinanceSummary, type PaymentKind } from "../schemas/finance";
import { ALL_BRANCHES } from "./tenancy";

/** Finance export (decisions 2026-12-04). The mock and the API both build the answer from these. */

/** The earliest month a report reaches back to: the same floor as the dashboard's `dayRefusal` (2000-01-01). */
export const EXPORT_FIRST_MONTH = "2000-01";

/** In place of a child's name after an approved erasure: the money row stays (append-only), the name doesn't. */
export const RESTRICTED_NAME = "Name withheld (privacy request)";

/** 400's words, or undefined: the shape, then 2000-01 to the clinic's current month (no future months). */
export function exportMonthRefusal(month: string, today: string): string | undefined {
  if (!ExportMonth.safeParse(month).success) return "month must be YYYY-MM";
  const last = today.slice(0, 7);
  return month < EXPORT_FIRST_MONTH || month > last ? `month must be from ${EXPORT_FIRST_MONTH} to ${last}` : undefined;
}

const ymd = (d: Date) => format(d, "yyyy-MM-dd");

/**
 * The month's first day, the first day of the next (the payments' window is [first, next) in Manila), and `through`:
 * the day the summary is computed for. The running month reads to today; a past month to its last day.
 */
export function exportPeriod(month: string, today: string): { first: string; next: string; through: string } {
  const first = `${month}-01`;
  const next = ymd(addMonths(parseISO(first), 1));
  const end = ymd(subDays(parseISO(next), 1));
  return { first, next, through: end < today ? end : today };
}

/** "December 2026". */
export const exportMonthLabel = (month: string) => format(parseISO(`${month}-01`), "MMMM yyyy");

/** The audit entry's record (action `export`): "Money report, December 2026 (All branches)". Mock and API. */
export const financeExportRecord = (month: string, branchLabel: string) => `Money report, ${exportMonthLabel(month)} (${branchLabel})`;

/** "All branches" for ?branch=all, else the one branch reportBranches resolved (the device's when none was asked). */
export const reportBranchLabel = (asked: string | null | undefined, branchIds: readonly string[], branches: Pick<Branch, "id" | "name">[]) =>
  asked === ALL_BRANCHES ? "All branches" : (branches.find((b) => b.id === branchIds[0])?.name ?? String(branchIds[0]));

/** A payment row's type. account_credit rows are deposit moves: on the bill side (invoiceId) or the deposit side. */
export function paymentKind(p: Pick<Payment, "method" | "invoiceId" | "amount">): PaymentKind {
  if (p.method === "account_credit") return p.invoiceId ? "credit_on_bill" : "credit_off_deposit";
  if (p.invoiceId) return p.amount < 0 ? "refund" : "payment";
  return p.amount < 0 ? "deposit_refund" : "deposit";
}

/** The Type column's words. */
export const PAYMENT_KIND_LABEL: Record<PaymentKind, string> = {
  payment: "Payment",
  refund: "Refund",
  deposit: "Deposit",
  deposit_refund: "Deposit refund",
  credit_on_bill: "Deposit used on bill",
  credit_off_deposit: "Deposit used (taken from deposit)",
};

/** One Payments-tab row. `reason` only where it is a refund's reason (a note on other rows is not exported). */
export function financeExportRow(p: Payment, patientName: string, branchName: string): FinanceExportRow {
  const kind = paymentKind(p);
  const refund = kind === "refund" || kind === "deposit_refund";
  return {
    receivedAt: p.receivedAt, receiptNo: p.receiptNo, patientName, kind, method: p.method, amount: p.amount, branchName,
    ...(p.referenceNo && { referenceNo: p.referenceNo }),
    ...(refund && p.note && { reason: p.note }),
  };
}

/** The month's figures from the dashboard's summary for `through`, with procedure names (the code when none). */
export function financeExportSummary(s: FinanceSummary, procedures: { code: string; name: string }[]): FinanceExport["summary"] {
  return {
    collected: s.collected.month,
    byMethod: s.byMethod,
    revenueByProcedure: s.revenueByProcedure.map((r) => ({ ...r, name: procedures.find((p) => p.code === r.procedureCode)?.name ?? r.procedureCode })),
    discounts: s.discounts,
    outstandingTotal: s.outstandingTotal,
    owingPatients: s.outstanding.length,
    depositsHeld: s.depositsHeld,
  };
}
