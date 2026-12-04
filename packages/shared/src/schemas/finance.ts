import { z } from "zod";
import { PaymentMethod } from "./billing";
import { Centavos, Id, IsoDate, IsoDateTime } from "./common";

const Bucket = z.object({ start: IsoDate, amount: Centavos }); // net collections from `start` to the next bucket

/** The admin dashboard (feature 8). Every number is computed from invoices, payments and appointments by financeSummary. */
export const FinanceSummary = z.object({
  today: IsoDate,
  collected: z.object({ today: Centavos, week: Centavos, month: Centavos }), // net of refunds; weeks start Monday
  byDay: z.array(Bucket), // the last 14 days, oldest first
  byWeek: z.array(Bucket), // the last 8 weeks
  byMonth: z.array(Bucket), // the last 6 months
  byMethod: z.array(z.object({ method: PaymentMethod, amount: Centavos })), // this month, every method
  revenueByProcedure: z.array(z.object({ procedureCode: z.string(), amount: Centavos, count: z.number().int() })), // invoiced this month, largest first, before discounts
  discounts: Centavos, // given on invoices issued this month
  outstanding: z.array(z.object({ patientId: Id, balance: Centavos })), // largest first
  outstandingTotal: Centavos,
  depositsHeld: Centavos, // unapplied deposits across patients, shown apart from outstanding
  unpaidAppointments: z.array(
    z.object({ appointmentId: Id, patientId: Id, startsAt: IsoDateTime, reason: z.string(), invoiceId: Id.optional(), balance: Centavos.optional() }),
  ), // done in the last 30 days and not billed (no invoiceId) or not fully paid; newest first
});
export type FinanceSummary = z.infer<typeof FinanceSummary>;

/** A calendar month, "2026-12": the money report's period (finance export, decision 6). */
export const ExportMonth = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, "month must be YYYY-MM");
export type ExportMonth = z.infer<typeof ExportMonth>;

/**
 * What a payment row is, from its method, bill and sign (paymentKind). `credit_*` rows move a deposit onto a bill (or
 * back): money already counted when the deposit came in, so they are listed but not in Collected.
 */
export const PaymentKind = z.enum(["payment", "refund", "deposit", "deposit_refund", "credit_on_bill", "credit_off_deposit"]);
export type PaymentKind = z.infer<typeof PaymentKind>;

/** One Payments-tab row: a payment row received in the month, with its patient's and branch's names. */
export const FinanceExportRow = z.object({
  receivedAt: IsoDateTime,
  receiptNo: z.string(),
  /** The child's name, or RESTRICTED_NAME after an approved erasure (B13c2b E6). */
  patientName: z.string(),
  kind: PaymentKind,
  method: PaymentMethod,
  amount: Centavos, // signed: refunds and moves off a deposit are negative
  branchName: z.string(),
  referenceNo: z.string().optional(),
  /** The refund's reason; only on refunds and deposit refunds. */
  reason: z.string().optional(),
});
export type FinanceExportRow = z.infer<typeof FinanceExportRow>;

/**
 * POST /reports/finance/exports (Pro): the money report for one month and the dashboard's branch choice. The browser
 * turns it into the .xlsx (features/dashboard/finance-workbook.ts); the server has checked the plan and audited it.
 */
export const FinanceExport = z.object({
  month: ExportMonth,
  /** The last day the figures read: the month's end, or today in the running month. */
  through: IsoDate,
  generatedAt: IsoDateTime,
  clinicName: z.string(),
  /** "All branches" or the branch's name. */
  branchLabel: z.string(),
  requestedBy: z.string(),
  summary: z.object({
    collected: Centavos, // net of refunds, deposits included, account_credit excluded
    byMethod: FinanceSummary.shape.byMethod,
    revenueByProcedure: z.array(z.object({ procedureCode: z.string(), name: z.string(), amount: Centavos, count: z.number().int() })),
    discounts: Centavos,
    outstandingTotal: Centavos, // now, not at the month's end
    owingPatients: z.number().int(),
    depositsHeld: Centavos, // now
  }),
  payments: z.array(FinanceExportRow),
});
export type FinanceExport = z.infer<typeof FinanceExport>;
