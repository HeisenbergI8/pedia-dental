import { addDays, addMonths, differenceInCalendarDays, format, parseISO } from "date-fns";
import type { PriceChange, PriceList } from "../schemas/signup";
import type { Subscription, SubscriptionPause, SubscriptionState } from "../schemas/subscription";
import { Tier, type AccountStatus } from "../schemas/tenancy";
import { formatPeso } from "./money";
import { TIER_LABEL, TIER_LIMITS } from "./tenancy";

/** Billing #28: days after the due date before the clinic is paused. */
export const GRACE_DAYS = 7;
/** Billing #32: "due in 3 days" starts this many days before the due date (S4). */
export const DUE_REMINDER_DAYS = 3;

const isoDay = (d: Date) => format(d, "yyyy-MM-dd");

/** "30 September 2026": how billing dates read on screens and invoices. */
export const formatBillingDate = (iso: string) => format(parseISO(iso), "d MMMM yyyy");

/**
 * Billing #26: the due date `months` months after the anchor. Counted from the anchor every time, never from the last
 * due date, so an approval on the 31st is due on 30 September and then on 31 October again (date-fns clamps to the
 * month's last day).
 */
export const subscriptionDueOn = (anchor: string, months: number) => isoDay(addMonths(parseISO(anchor), months));

export type SubscriptionStanding = { state: SubscriptionState; nextDue: string; payBy: string; daysUntilDue: number };

/**
 * Free trial (decision 3): 3 full Manila days. Started 10 December → usable 10, 11, 12 → locked from 13 December.
 * `trialEndsOn` is that first locked day.
 */
export const TRIAL_DAYS = 3;
export const trialEndsOn = (from: string) => isoDay(addDays(parseISO(from), TRIAL_DAYS));
/**
 * Trial at first sign-in (decisions 2, 6): a new trial waits for its Owner. `endsOn` is then the sign-in deadline's first
 * locked day: created 1 January → they can start it up to 14 January → it lapses on the 15th.
 */
export const TRIAL_SIGN_IN_DAYS = 14;
export const trialSignInEndsOn = (from: string) => isoDay(addDays(parseISO(from), TRIAL_SIGN_IN_DAYS));
/**
 * How a trial that never started was locked: its 14 days ran out, or Primolar ended it before that (End trial now moves
 * `endsOn` to that day). `startedOn` is still the day it was created.
 */
export const trialRanOutUnstarted = (t: { startedOn: string; endsOn: string }) => t.endsOn >= trialSignInEndsOn(t.startedOn);
/** Decision 7: Add 3 more days on a trial still waiting for its Owner. */
export const TRIAL_NOT_STARTED = "This free trial hasn't started yet. Its 3 days start when the Owner signs in and chooses their password.";
/** Decision 8: Reactivate on a trial that lapsed before its Owner signed in. */
export const TRIAL_NEVER_STARTED = "This clinic's free trial ended before the Owner signed in. Record the payment, or start the 3 days now, to reopen it.";
/** Decision 10, Add 3 more days: from the later of the trial's end and today, so a locked trial gets 3 usable days too. */
export const extendedTrialEnd = (endsOn: string, today: string) => trialEndsOn(endsOn > today ? endsOn : today);
/** Usable days left, today included: 3 on the first day, 1 on the last, 0 once locked. */
export const trialDaysLeft = (endsOn: string, today: string) => Math.max(0, differenceInCalendarDays(parseISO(endsOn), parseISO(today)));
/** Decision 23: the trial's last usable day, the day before its first locked day. */
export const trialLastDay = (endsOn: string) => isoDay(addDays(parseISO(endsOn), -1));

/** Where a subscription stands on `today` (S4): the state, the next due date, the last day of grace. */
export function subscriptionStatus(sub: Pick<Subscription, "anchor" | "paidMonths" | "cancelledAt" | "trial">, today: string): SubscriptionStanding {
  if (sub.trial) {
    // Free trial: "due" is the first locked day, with no grace (decision 9).
    const daysUntilDue = differenceInCalendarDays(parseISO(sub.trial.endsOn), parseISO(today));
    return { state: daysUntilDue > 0 ? "trial" : "trial_ended", nextDue: sub.trial.endsOn, payBy: sub.trial.endsOn, daysUntilDue };
  }
  const nextDue = subscriptionDueOn(sub.anchor, sub.paidMonths);
  const payBy = isoDay(addDays(parseISO(nextDue), GRACE_DAYS));
  const daysUntilDue = differenceInCalendarDays(parseISO(nextDue), parseISO(today));
  let state: SubscriptionState;
  if (sub.cancelledAt) state = daysUntilDue > 0 ? "ending" : "ended"; // billing #30: at the paid month's end, no grace
  else if (daysUntilDue > DUE_REMINDER_DAYS) state = "paid";
  else if (daysUntilDue >= 0) state = "due_soon";
  else if (daysUntilDue >= -GRACE_DAYS) state = "overdue";
  else state = "lapsed";
  return { state, nextDue, payBy, daysUntilDue };
}

/**
 * The in-app reminder (billing #32), or undefined when there is nothing to say. Owner-only wherever it shows (#31).
 * Free trial (decisions 12, 23): the days left, the last usable day and what to pay (`nextAmount`, the trial's quote);
 * "ends today" on the last day.
 */
export function subscriptionReminder(
  s: Pick<SubscriptionStanding, "state" | "nextDue" | "payBy" | "daysUntilDue"> & { nextAmount?: number },
): string | undefined {
  if (s.state === "trial") {
    const pay = `pay ${formatPeso(s.nextAmount ?? 0)}`;
    if (s.daysUntilDue <= 1) return `Free trial ends today. To keep using Primolar after today, ${pay}.`;
    return `Free trial: ${s.daysUntilDue} days left, last day is ${format(parseISO(trialLastDay(s.nextDue)), "d MMMM")}. To keep using Primolar after that, ${pay}.`;
  }
  if (s.state === "due_soon") {
    if (s.daysUntilDue === 0) return "Your Primolar payment is due today.";
    return `Your Primolar payment is due in ${s.daysUntilDue} day${s.daysUntilDue === 1 ? "" : "s"}, on ${formatBillingDate(s.nextDue)}.`;
  }
  if (s.state === "overdue") return `Your Primolar payment is overdue. Pay by ${formatBillingDate(s.payBy)} to keep your clinic running.`;
  return undefined;
}

export const SUBSCRIPTION_STATE_LABEL: Record<SubscriptionState, string> = {
  paid: "Paid up",
  due_soon: "Due soon",
  overdue: "Overdue, in grace",
  lapsed: "Paused for non-payment",
  ending: "Cancelled, ends with the paid month",
  ended: "Cancelled and paused",
  trial: "Free trial",
  trial_ended: "Free trial ended, paused until paid",
};

/** S10: one sequence across the platform. */
export const primolarInvoiceNo = (n: number) => `PRM-INV-${String(n).padStart(5, "0")}`;

/** S15: a monthly invoice's one line. */
export const subscriptionMonthLine = (tier: Tier, periodStart: string) =>
  `Primolar ${TIER_LABEL[tier]} plan, month from ${formatBillingDate(periodStart)}`;

/** Feature 16 (revised): a text top-up's line, on its acknowledgment and in the payment history. */
export const textTopUpLine = (t: { packs: number; parts: number; month: string }) =>
  `Text top-up, ${t.packs} pack${t.packs === 1 ? "" : "s"} (${t.parts.toLocaleString("en-PH")} texts) for ${format(parseISO(`${t.month}-01`), "MMMM yyyy")}`;

/** Billing #27: an upgrade applies at once, a downgrade on the next due date. Plans are ordered as `Tier` lists them. */
export const isTierUpgrade = (from: Tier, to: Tier) => Tier.options.indexOf(to) > Tier.options.indexOf(from);

type Sub = Pick<Subscription, "anchor" | "paidMonths" | "cancelledAt" | "downgrade" | "priceTier" | "pause" | "trial">;

/** The first unpaid month's start: the next due date. */
export const unpaidFrom = (sub: Pick<Subscription, "anchor" | "paidMonths">) => subscriptionDueOn(sub.anchor, sub.paidMonths);

/**
 * Billing #27, S5: the plan the month starting `periodStart` is billed at: the plan in force when it began. An old
 * plan kept for months already running (`priceTier`), else a waiting downgrade once its date has come, else the
 * account's plan today.
 */
export function billedTier(sub: Sub, accountTier: Tier, periodStart = unpaidFrom(sub)): Tier {
  if (sub.priceTier && periodStart < sub.priceTier.until) return sub.priceTier.tier;
  if (sub.downgrade && periodStart >= sub.downgrade.on) return sub.downgrade.tier;
  return accountTier;
}

/** The first due date on or after `day`: where a plan change takes effect (billing #27). */
export function nextBoundary(sub: Pick<Subscription, "anchor" | "paidMonths">, day: string): string {
  let n = sub.paidMonths;
  while (subscriptionDueOn(sub.anchor, n) < day) n += 1;
  return subscriptionDueOn(sub.anchor, n);
}

/** Months that began before `until` and aren't paid keep `tier`'s price (billing #27): what to store, or undefined. */
export const keptPrice = (sub: Sub, tier: Tier, until: string): { tier: Tier; until: string } | undefined =>
  unpaidFrom(sub) < until && !sub.priceTier ? { tier, until } : undefined;

/**
 * B12 decision 11: the price list a month starting on `day` is billed at. Each change keeps the list in force before
 * its day; the first change after `day` (in saved order) holds that list. Two changes on one day: the first one's
 * `before` wins, the list in force when the day began.
 */
export function priceOn(changes: readonly PriceChange[], current: PriceList, day: string): PriceList {
  return changes.find((c) => day < c.on)?.before ?? current;
}

export const monthlyFeeOn = (changes: readonly PriceChange[], current: PriceList, tier: Tier, periodStart: string) =>
  priceOn(changes, current, periodStart).plans[tier].monthlyFee;

/** What one settle changes: `null` clears a field; `{}` means nothing to do (S2, B12 E5). */
export type SettlePatch = {
  tier?: Tier;
  status?: AccountStatus;
  pause?: SubscriptionPause | null;
  downgrade?: null;
  priceTier?: { tier: Tier; until: string } | null;
  /** Free trial (decision 7): the trial ended unpaid holding a founding slot; give it back (`trial.slot` → false). */
  returnSlot?: true;
};

/** The cause each of the subscription's own pausing states records (S3). */
const PAUSE_FOR = { lapsed: "overdue", ended: "cancelled", trial_ended: "trial" } as const satisfies Partial<Record<SubscriptionState, SubscriptionPause>>;

/**
 * S2: applies a downgrade whose date has come (billing #27), and pauses a clinic whose grace has run out (#28) or whose
 * cancelled month has ended (#30). Only an active clinic is paused, and only then is the cause recorded (S3), so a pause
 * made by hand is never taken for this one; its own pause that no longer applies is lifted. Pure: the mock applies it
 * per request, the API in its nightly job and at sign-in.
 */
export function settleStep(sub: Sub, account: { tier: Tier; status: AccountStatus }, day: string): SettlePatch {
  const patch: SettlePatch = {};
  let s = sub;
  if (s.downgrade && day >= s.downgrade.on) {
    const kept = keptPrice(s, account.tier, s.downgrade.on); // unpaid months from before the change keep the old price
    Object.assign(patch, { tier: s.downgrade.tier, downgrade: null }, kept ? { priceTier: kept } : {});
    s = { ...s, downgrade: undefined, priceTier: kept ?? s.priceTier };
  }
  if (s.priceTier && unpaidFrom(s) >= s.priceTier.until) patch.priceTier = null;
  const { state } = subscriptionStatus(s, day);
  const ownPause = state === "lapsed" || state === "ended" || state === "trial_ended";
  if (ownPause && account.status === "active") Object.assign(patch, { status: "suspended", pause: PAUSE_FOR[state] });
  // #27: a pause made by hand is never the subscription's to lift; only the operator's Reactivate clears it.
  else if (s.pause && s.pause !== "manual" && !ownPause && account.status === "suspended") Object.assign(patch, { status: "active", pause: null });
  // Decision 7: an unpaid trial's slot comes back once, whoever paused the clinic (a hand pause included).
  if (state === "trial_ended" && s.trial?.slot) patch.returnSlot = true;
  return patch;
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** B12 decision 12: why a downgrade can't be scheduled while the clinic has more than the smaller plan allows. */
export function downgradeProblem(to: Tier, usage: { branches: number; staffLogins: number }): string | undefined {
  const { branches, staffLogins } = TIER_LIMITS[to];
  const fits = (branches === null || usage.branches <= branches) && (staffLogins === null || usage.staffLogins <= staffLogins);
  if (fits) return undefined;
  return `This clinic has ${plural(usage.branches, "open branch", "open branches")} and ${plural(usage.staffLogins, "staff login", "staff logins")}. The ${TIER_LABEL[to]} plan includes ${plural(branches ?? 0, "branch", "branches")} and ${plural(staffLogins ?? 0, "staff login", "staff logins")}: the Owner must archive branches or deactivate logins before the plan can go down.`;
}

/** B12 E13: while a downgrade waits, additions are checked against the smaller of the two plans. */
export const limitTier = (current: Tier, downgrade?: { tier: Tier } | null): Tier =>
  downgrade && Tier.options.indexOf(downgrade.tier) < Tier.options.indexOf(current) ? downgrade.tier : current;

/**
 * B12 decision 25, free trial decision 9: the pauses whose Owner signs in to a billing-only session to pay. A hand pause
 * or a cancellation keeps everyone but parents out.
 */
export const BILLING_ONLY_PAUSES: readonly SubscriptionPause[] = ["overdue", "trial"];

/**
 * B12 decision 25: the Owner of a clinic paused for an unpaid subscription signs in to pay, and to nothing else. The
 * routes such a session may reach besides /auth/*; every other one answers BILLING_ONLY_MESSAGE.
 */
export const BILLING_ONLY_ROUTES: readonly { method: string; path: string }[] = [
  { method: "GET", path: "/clinic" },
  { method: "GET", path: "/clinic/logo" },
  { method: "GET", path: "/clinic/usage" },
  { method: "GET", path: "/clinic/subscription" },
  { method: "POST", path: "/clinic/subscription/receipts" },
  { method: "GET", path: "/clinic/subscription/receipts/:id/image" },
];
export const BILLING_ONLY_MESSAGE = "Your clinic is paused until the Primolar subscription is paid. Pay in Settings → Plan to reopen it.";
