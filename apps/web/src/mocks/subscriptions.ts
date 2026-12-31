import {
  BILLING_ONLY_PAUSES,
  accountUsage,
  billedTier as billedTierOf,
  downgradeProblem,
  isTierUpgrade,
  keptPrice,
  monthlyFeeOn,
  nextBoundary,
  settleStep,
  unpaidFrom,
  subscriptionDueOn,
  subscriptionMonthLine,
  subscriptionStatus,
  extendedTrialEnd,
  TRIAL_NEVER_STARTED,
  TRIAL_NOT_STARTED,
  trialEndsOn,
  trialQuote,
  trialSignInEndsOn,
  upfrontLines,
  vatPart,
  type RecordUpfrontPaymentInput,
  type Signup,
  type Subscription,
  type SubscriptionPayment,
  type SubscriptionView,
  rolesCan,
  type Role,
  type Tier,
} from "@pedia/shared";
import { today } from "./clock";
import { accountById, persist, platform } from "./db";
import { paymentQrView, receiptsOfClinic } from "./receipts";
import { nextInvoiceNo, topUpsOf } from "./text-topups";

/**
 * Billing #25–#30: one subscription per clinic, in `Platform.subscriptions`. Everything here reads the platform, never
 * the per-request tenant binding or a session (mocks/operator.test.ts guards this file).
 */
export const subscriptionOf = (clinicId: string): Subscription | undefined => platform.subscriptions.find((s) => s.clinicId === clinicId);


/** B12 decision 11: a month is billed at the price list in force when it began (`priceOn`). */
const monthlyFee = (tier: Tier, periodStart: string) => monthlyFeeOn(platform.priceChanges, platform.prices, tier, periodStart);
const billedTier = (sub: Subscription, periodStart?: string) => billedTierOf(sub, accountById(sub.clinicId)!.tier, periodStart);

/** Months that began before `until` and aren't paid yet keep `tier`'s price (billing #27: no repricing a running month). */
function keepPriceFor(sub: Subscription, tier: Tier, until: string) {
  const kept = keptPrice(sub, tier, until);
  if (kept) sub.priceTier = kept;
}

/**
 * Free trial (decisions 19, 20), as the API's trialQuoteNow: today's list, setup FREE while the trial holds a founding
 * slot or one is left for it to take when it pays.
 */
const trialQuoteOf = (trial: NonNullable<Subscription["trial"]>, tier: Tier) =>
  trialQuote(platform.prices, tier, trial.slot || platform.foundingSlotsLeft > 0);

/** A real timestamp on the mock's day, so dates shown from it follow the demo clock (S1). */
const stampToday = () => `${today()}T${new Date().toISOString().slice(11)}`;

/**
 * S2: runs at the top of the access gate on every request. Applies a downgrade whose date has come (billing #27), and
 * pauses a clinic whose grace has run out (#28) or whose cancelled month has ended (#30), with the existing pause
 * (`status: "suspended"`: staff out, parents read-only; platform #26, #41, #44). Only an active clinic is paused here,
 * and only then is the cause recorded (S3), so a pause the operator made by hand is never taken for this one.
 * NestJS: a daily job, plus the same check at sign-in.
 */
export function settleSubscriptions(day = today()): void {
  let changed = false;
  for (const sub of platform.subscriptions) {
    const account = accountById(sub.clinicId);
    if (!account) continue;
    // The shared rule (B12 E5): the API applies the same patch in its nightly job and at sign-in.
    const { tier, status, pause, downgrade, priceTier, returnSlot } = settleStep(sub, account, day);
    if (tier) account.tier = tier;
    if (status) account.status = status;
    if (pause === null) delete sub.pause;
    else if (pause) sub.pause = pause;
    if (downgrade === null) delete sub.downgrade;
    if (priceTier === null) delete sub.priceTier;
    else if (priceTier) sub.priceTier = priceTier;
    if (returnSlot && sub.trial) {
      // Free trial, decision 7: as returnFoundingSlot in mocks/signups.ts, never above the total.
      sub.trial.slot = false;
      platform.foundingSlotsLeft = Math.min(platform.foundingSlotsLeft + 1, platform.foundingSlotsTotal);
    }
    changed ||= [tier, status, pause, downgrade, priceTier, returnSlot].some((v) => v !== undefined);
  }
  if (changed) persist();
}

/**
 * Billing #24, #26, S12, S13: a new clinic's subscription, anchored today, with its upfront payment as its first
 * invoice (setup fee, first month, design add-on). Called by `createClinic`; its callers have checked the payment.
 */
export function startSubscription(signup: Signup, clinicId: string): void {
  const anchor = today();
  const { quote, payment } = signup;
  if (!payment) {
    // Free trial (decisions 7, 14), as the API's startTrial: nothing paid, no invoice, waiting for its Owner. Only a console trial gets here:
    // approving a sign-up still requires its payment.
    platform.subscriptions.push({ clinicId, anchor, paidMonths: 0, trial: { endsOn: trialSignInEndsOn(anchor), slot: !!quote.foundingPromo, waiting: true }, payments: [] });
    return;
  }
  const lines = upfrontLines(quote); // decision 8: the same lines as the API's SubscriptionRecordsService.start
  const first: SubscriptionPayment[] = [
    { ...payment, id: `subpay_${crypto.randomUUID()}`, invoiceNo: nextInvoiceNo(), tier: signup.account.tier, periodStart: anchor, periodEnd: subscriptionDueOn(anchor, 1), lines },
  ];
  platform.subscriptions.push({ clinicId, anchor, paidMonths: 1, payments: first });
}

/**
 * Billing #29, S5: one month, at the fee for the plan it is billed at. The schedule moves by `paidMonths`, never by the
 * date paid, so a late payment keeps the original due dates. It lifts a pause this subscription caused, at once, once
 * the clinic is back within grace; a pause made by hand stays (S3). Returns why it can't, or undefined.
 */
export function recordSubscriptionPayment(clinicId: string, input: RecordUpfrontPaymentInput): string | undefined {
  const sub = subscriptionOf(clinicId)!;
  const account = accountById(clinicId)!;
  if (sub.cancelledAt) return "This subscription is cancelled, so Primolar records no more payments for it.";
  if (sub.trial) {
    // Free trial (decisions 6, 9, 14, 19, 20), as the API's convertTrial: the first paid month from today, the upfront
    // lines at today's list; a held slot is used, else one is taken if any are left.
    const anchor = today();
    const freeSetup = sub.trial.slot || platform.foundingSlotsLeft > 0;
    if (!sub.trial.slot && freeSetup) platform.foundingSlotsLeft -= 1;
    const quote = trialQuote(platform.prices, account.tier, freeSetup);
    sub.payments.push({
      ...input, id: `subpay_${crypto.randomUUID()}`, invoiceNo: nextInvoiceNo(), tier: account.tier, periodStart: anchor,
      periodEnd: subscriptionDueOn(anchor, 1), lines: upfrontLines(quote), amount: quote.total, recordedAt: new Date().toISOString(),
    });
    Object.assign(sub, { anchor, paidMonths: 1 });
    delete sub.trial;
    if (sub.pause === "trial") {
      // a pause made by hand stays (#27)
      account.status = "active";
      delete sub.pause;
    }
    persist();
    return undefined;
  }
  const periodStart = unpaidFrom(sub);
  const tier = billedTier(sub, periodStart);
  const amount = monthlyFee(tier, periodStart);
  sub.payments.push({
    ...input,
    id: `subpay_${crypto.randomUUID()}`,
    invoiceNo: nextInvoiceNo(),
    tier,
    periodStart,
    periodEnd: subscriptionDueOn(sub.anchor, sub.paidMonths + 1),
    lines: [{ label: subscriptionMonthLine(tier, periodStart), amount }],
    amount,
    recordedAt: new Date().toISOString(),
  });
  sub.paidMonths += 1;
  if (sub.pause === "overdue" && subscriptionStatus(sub, today()).state !== "lapsed") {
    account.status = "active";
    delete sub.pause;
  }
  persist();
  return undefined;
}

/**
 * Billing #27, S6: an upgrade now; a downgrade on the next due date; the current plan drops a waiting downgrade. A
 * month already running (an overdue one) keeps the price it began with. Returns why it can't, or undefined.
 */
export function changePlan(clinicId: string, tier: Tier): string | undefined {
  const sub = subscriptionOf(clinicId)!;
  const account = accountById(clinicId)!;
  if (sub.cancelledAt) return "This subscription is cancelled, so its plan no longer changes.";
  const boundary = nextBoundary(sub, today());
  // B12 decision 12: never down to a plan the clinic is already over (accountUsage: open branches, active logins).
  const over = !isTierUpgrade(account.tier, tier) && tier !== account.tier && downgradeProblem(tier, accountUsage(platform.tenants[clinicId]!));
  if (over) return over;
  if (sub.trial) {
    // Free trial (decision 4), as the API: at once, up or down; the amount owed follows the plan.
    account.tier = tier;
    persist();
    return undefined;
  }
  if (isTierUpgrade(account.tier, tier)) {
    keepPriceFor(sub, account.tier, boundary);
    account.tier = tier;
    delete sub.downgrade;
  } else if (tier === account.tier) delete sub.downgrade;
  else sub.downgrade = { tier, on: boundary };
  persist();
  return undefined;
}

/** Billing #30, S7: the clinic pauses when the paid month ends; nothing is deleted. Returns why it can't, or undefined. */
export function cancelSubscription(clinicId: string): string | undefined {
  const sub = subscriptionOf(clinicId)!;
  if (sub.cancelledAt) return "This subscription is already cancelled.";
  if (sub.trial) return "This clinic is on a free trial, so there is nothing to cancel. Use End trial now instead.";
  sub.cancelledAt = stampToday();
  delete sub.downgrade;
  persist();
  settleSubscriptions(); // a month that has already ended pauses now, not on the next request
  return undefined;
}

/** The 3 days, today the first. */
const startToday = (sub: Subscription) => Object.assign(sub, { anchor: today(), trial: { endsOn: trialEndsOn(today()), slot: sub.trial!.slot } });

/** Trial at first sign-in, as the API's beginTrial: true when this sign-in started the clinic's 3 days. */
export function beginTrial(clinicId: string): boolean {
  const sub = subscriptionOf(clinicId);
  if (!sub?.trial?.waiting || accountById(clinicId)!.status !== "active" || sub.trial.endsOn <= today()) return false;
  startToday(sub);
  persist();
  return true;
}

/**
 * Decision 10, as the API's extendTrial: 3 more days from the later of the trial's end and today; a locked trial reopens.
 * One that ended before its Owner signed in starts its 3 days today; one still waiting has no days to add to.
 */
export function extendTrial(clinicId: string): string | undefined {
  const sub = subscriptionOf(clinicId)!;
  if (!sub.trial) return "This clinic isn't on a free trial.";
  if (sub.trial.waiting && sub.trial.endsOn > today()) return TRIAL_NOT_STARTED;
  if (sub.trial.waiting) startToday(sub);
  else sub.trial.endsOn = extendedTrialEnd(sub.trial.endsOn, today());
  persist();
  settleSubscriptions(); // lifts a `trial` pause now, not on the next request
  return undefined;
}

/** Decision 10, as the API's endTrial: locks at once and gives a held slot back. */
export function endTrial(clinicId: string): string | undefined {
  const sub = subscriptionOf(clinicId)!;
  if (!sub.trial) return "This clinic isn't on a free trial.";
  if (sub.trial.endsOn > today()) sub.trial.endsOn = today();
  persist();
  settleSubscriptions();
  return undefined;
}

/** S3: why the operator's Reactivate can't work now (the next request would pause it again), or undefined. */
export function reactivateRefusal(clinicId: string): string | undefined {
  const sub = subscriptionOf(clinicId);
  const state = sub && subscriptionStatus(sub, today()).state;
  if (state === "lapsed") return "This clinic's Primolar payment is past its grace period. Record the payment to reactivate it.";
  if (state === "ended") return "This clinic's subscription is cancelled and its paid month has ended.";
  if (state === "trial_ended" && sub?.trial?.waiting) return TRIAL_NEVER_STARTED;
  if (state === "trial_ended") return "This clinic's free trial has ended. Record the payment, or add 3 more days, to reopen it.";
  return undefined;
}

/** A manual reactivation, once reactivateRefusal allows it, also clears a subscription pause (and only it, `manual`). */
export function forgetPause(clinicId: string): void {
  const sub = subscriptionOf(clinicId);
  if (sub) delete sub.pause;
}

/** #18: a payment by hand with the same reference on the same paid date as one already recorded for this clinic. */
export const paymentAlreadyRecorded = (clinicId: string, input: RecordUpfrontPaymentInput): boolean =>
  !!input.reference && !!subscriptionOf(clinicId)?.payments.some((p) => p.reference === input.reference && p.paidOn === input.paidOn);

/**
 * #27: the operator's Suspend records the pause as theirs, over any the subscription made, so neither a payment nor
 * the settle reactivates the clinic, and its Owner gets no billing-only session.
 */
export function pauseByHand(clinicId: string): void {
  const sub = subscriptionOf(clinicId);
  if (sub) sub.pause = "manual";
}

/** S14: what the Owner and the console both see. Newest payment first. */
export function subscriptionView(clinicId: string): SubscriptionView {
  const sub = subscriptionOf(clinicId)!;
  const account = accountById(clinicId)!;
  const { state, nextDue, payBy, daysUntilDue } = subscriptionStatus(sub, today());
  const nextTier = billedTier(sub);
  const quote = sub.trial ? trialQuoteOf(sub.trial, account.tier) : undefined; // as the API's view
  const nextAmount = quote ? quote.total : monthlyFee(nextTier, nextDue);
  return {
    clinicId,
    billedTo: { name: account.name, tin: account.tin, contactEmail: account.contactEmail },
    tier: account.tier,
    nextTier,
    downgrade: sub.downgrade ?? null,
    state,
    nextDue,
    payBy,
    daysUntilDue,
    nextAmount,
    nextVat: quote ? quote.vat : vatPart(nextAmount),
    cancelledAt: sub.cancelledAt ?? null,
    pausedFor: sub.pause ?? null,
    payments: [...sub.payments].reverse(),
    topUps: topUpsOf(clinicId),
    receipts: receiptsOfClinic(clinicId),
    paymentQr: paymentQrView(),
    today: today(),
    trial: sub.trial && quote ? { startedOn: sub.anchor, endsOn: sub.trial.endsOn, ...(sub.trial.waiting && { waiting: true as const }), quote } : null,
  };
}

/**
 * B12 decision 25, free trial decision 9: may this login use a billing-only session? The Owner (clinic.manage) of a
 * clinic paused by its own unpaid subscription or trial. A pause made by hand, or a cancelled subscription, keeps
 * everyone but parents out.
 */
export function billingOnlyFor(account: { roles: readonly Role[] }, clinicId: string): boolean {
  const pause = subscriptionOf(clinicId)?.pause;
  return accountById(clinicId)?.status === "suspended" && !!pause && BILLING_ONLY_PAUSES.includes(pause) && rolesCan(account.roles, "clinic.manage");
}
