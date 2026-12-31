import { z } from "zod";
import { Centavos, Id, IsoDate, IsoDateTime, YearMonth } from "./common";
import { PaymentQrView, ReceiptView } from "./payments";
import { AmountDue, TextPackPrice, UpfrontPayment } from "./signup";
import { Tier } from "./tenancy";

/** One line on a Primolar invoice (S15). Not the clinic's `InvoiceLine`, which bills a patient. */
export const SubscriptionLine = z.object({ label: z.string(), amount: Centavos.nonnegative() });
export type SubscriptionLine = z.infer<typeof SubscriptionLine>;

/**
 * One payment to Primolar and its invoice (billing #29, #33). Chunk 22's `UpfrontPayment` (method, reference, paid on,
 * amount, recorded at) plus the invoice: its number, the plan billed, the period it pays for, and its lines.
 */
export const SubscriptionPayment = UpfrontPayment.extend({
  id: Id,
  invoiceNo: z.string().regex(/^PRM-INV-\d{5}$/), // primolarInvoiceNo (domain/subscription)
  tier: Tier, // the plan this period is billed at
  periodStart: IsoDate,
  periodEnd: IsoDate, // the next due date: the period runs up to it, not including it
  lines: z.array(SubscriptionLine).min(1),
});
export type SubscriptionPayment = z.infer<typeof SubscriptionPayment>;

/**
 * Why the clinic is paused (S3): the subscription (`overdue`, `cancelled`) or the operator by hand (`manual`, #27). Only
 * the operator's Reactivate clears `manual`; a payment and the settle lift only the subscription's own pauses.
 * Absent for an active clinic (and for a pause made by hand before #27). Free trial (decision 9): `trial` = the trial
 * ended unpaid; a payment or Add 3 more days lifts it, like `overdue`.
 */
export const SubscriptionPause = z.enum(["overdue", "cancelled", "manual", "trial"]);
export type SubscriptionPause = z.infer<typeof SubscriptionPause>;

/**
 * A clinic's monthly subscription (billing #25–#30). Stored in `Platform.subscriptions`, beside the accounts and never
 * inside a tenant. The plan itself is `ClinicAccount.tier`; this holds only what billing adds.
 */
export const Subscription = z.object({
  clinicId: Id,
  anchor: IsoDate, // the approval date (billing #26, S13); every due date is counted from it
  // Months paid since the anchor; the next due date is subscriptionDueOn(anchor, paidMonths). 0 only during a free trial.
  paidMonths: z.number().int().nonnegative(),
  // A downgrade waiting for its date (billing #27, S6): `on` is the next due date when it was asked for, so paying a
  // month early never pushes it back.
  downgrade: z.object({ tier: Tier, on: IsoDate }).optional(),
  // Billing #27: each month is billed at the plan in force when it began. A plan change made while a month is already
  // running (the clinic is overdue) keeps the old plan's price for months that start before `until`.
  priceTier: z.object({ tier: Tier, until: IsoDate }).optional(),
  cancelledAt: IsoDateTime.optional(), // billing #30: pauses the clinic when the paid month ends
  pause: SubscriptionPause.optional(),
  // Free trial (decisions 3, 7, 10): `endsOn` is the first locked day (Manila); `slot` = it holds a Founding Clinic
  // Promo slot. While present, `anchor` is the trial's first day and paidMonths is 0. Removed when the trial is paid.
  // `waiting` (trial at first sign-in): its Owner hasn't signed in yet; `anchor` is the day it was created and `endsOn`
  // the first day it is too late to start it.
  trial: z.object({ endsOn: IsoDate, slot: z.boolean(), waiting: z.literal(true).optional() }).optional(),
  payments: z.array(SubscriptionPayment), // append-only, oldest first
});
export type Subscription = z.infer<typeof Subscription>;

/** S4. `lapsed`, `ended` and `trial_ended` mean the clinic is paused by the subscription. */
export const SubscriptionState = z.enum(["paid", "due_soon", "overdue", "lapsed", "ending", "ended", "trial", "trial_ended"]);
export type SubscriptionState = z.infer<typeof SubscriptionState>;

/**
 * GET /clinic/subscription (the Owner, billing #31) and GET /operator/accounts/:id/subscription (the console). One
 * shape for both (S14), strict so nothing else rides along. Every date and state is the server's: no client clock.
 */
export const SubscriptionView = z.strictObject({
  clinicId: Id,
  billedTo: z.strictObject({ name: z.string(), tin: z.string(), contactEmail: z.string() }), // the invoice's "Billed to"
  tier: Tier,
  nextTier: Tier, // the plan the next unpaid month is billed at (nextAmount's plan)
  downgrade: z.strictObject({ tier: Tier, on: IsoDate }).nullable(),
  state: SubscriptionState,
  nextDue: IsoDate,
  payBy: IsoDate, // nextDue + GRACE_DAYS
  daysUntilDue: z.number().int(), // negative once overdue
  nextAmount: Centavos.nonnegative(), // the next unpaid month at today's price for nextTier (S5)
  nextVat: Centavos.nonnegative(),
  cancelledAt: IsoDateTime.nullable(),
  pausedFor: SubscriptionPause.nullable(),
  payments: z.array(SubscriptionPayment), // newest first
  topUps: z.lazy(() => z.array(TextTopUp)), // D10: text top-ups paid, newest first
  receipts: z.array(ReceiptView), // B12: this clinic's receipts, newest first (decisions 6, 21)
  paymentQr: PaymentQrView.nullable(), // B12 decision 23: null until the operator adds one
  today: IsoDate, // the server's date, so a form's "paid on" default follows the demo clock
  // Free trial: its first day, its first locked day, and what paying costs now (setup + first month at today's list for
  // the plan it is on; trialQuote). null for a paid subscription. While set, nextAmount/nextVat are this quote's.
  // `waiting`: not started (its Owner hasn't signed in); sent only when true, so a page or an API without it still parses.
  trial: z.strictObject({ startedOn: IsoDate, endsOn: IsoDate, waiting: z.literal(true).optional(), quote: z.strictObject(AmountDue.shape) }).nullable(),
});
export type SubscriptionView = z.infer<typeof SubscriptionView>;

/**
 * Feature 16 (revised): a confirmed text top-up, parts added to one Manila month (D1: they expire with it). Append-only.
 * D10: on Primolar's books like a month, with an acknowledgment number from the same PRM-INV series.
 */
export const TextTopUp = UpfrontPayment.extend({
  id: Id,
  clinicId: Id,
  invoiceNo: z.string().regex(/^PRM-INV-\d{5}$/),
  month: YearMonth, // the Manila month it was confirmed in (D7)
  packs: z.number().int().positive(),
  parts: z.number().int().positive(),
  receiptId: Id.nullable(),
});
export type TextTopUp = z.infer<typeof TextTopUp>;

/** GET /clinic/text-topups: the pack on sale now, this month's bought parts, the QR, and the top-up receipts sent. */
export const TextTopUpsView = z.strictObject({
  pack: TextPackPrice,
  month: YearMonth,
  partsThisMonth: z.number().int().nonnegative(),
  paymentQr: PaymentQrView.nullable(),
  receipts: z.array(ReceiptView), // newest first
});
export type TextTopUpsView = z.infer<typeof TextTopUpsView>;
