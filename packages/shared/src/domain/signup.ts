import type { AmountDue, BrandingChoice, PriceList, Signup } from "../schemas/signup";
import type { SubscriptionLine } from "../schemas/subscription";
import type { Tier } from "../schemas/tenancy";
import { cleanName } from "../schemas/common";
import { differenceInCalendarDays, parseISO } from "date-fns";
import { formatPeso } from "./money";
import { TIER_LIMITS } from "./tenancy";

/** Billing #22: every price includes 12% VAT. */
export const VAT_RATE = 0.12;

/** The VAT inside a VAT-inclusive amount, to the centavo: 12/112 of it. */
export const vatPart = (inclusive: number) => Math.round((inclusive * VAT_RATE) / (1 + VAT_RATE));

/** The promo's name, as clinics see it (decision 2: never "waived"). */
export const FOUNDING_PROMO = "Founding Clinic Promo";

/**
 * Billing #24: setup fee + first month (+ the design add-on), in one payment, quoted from today's price list (A2).
 * `foundingPromo`: this sign-up holds a free setup slot (decisions 1, 4, 5): the setup fee is 0 on every plan and the
 * plan's fee is kept as `listSetupFee`, to show crossed out. The caller decides whether a slot is held; this never reads
 * the count.
 */
export function amountDue(prices: PriceList, tier: Tier, choice: BrandingChoice, foundingPromo = false): AmountDue {
  const { setupFee: listSetupFee, monthlyFee } = prices.plans[tier];
  const setupFee = foundingPromo ? 0 : listSetupFee;
  // Feature 16 (revised): Pro includes Design it for me.
  const designAddOn = choice === "designed" && !TIER_LIMITS[tier].designIncluded ? prices.designAddOn : 0;
  const total = setupFee + monthlyFee + designAddOn;
  return { setupFee, firstMonth: monthlyFee, designAddOn, total, vat: vatPart(total), ...(foundingPromo && { foundingPromo: { listSetupFee } }) };
}

/**
 * Free trial (decisions 4, 6, 7, 8, 19, 20): what converting a trial costs now: setup (FREE while it holds a founding
 * slot, or while one is left to take when it pays) and the first month, at today's list for the plan it is on now.
 * Never a design add-on: not offered in a trial.
 */
export const trialQuote = (prices: PriceList, tier: Tier, freeSetup: boolean): AmountDue => amountDue(prices, tier, "default", freeSetup);

/** Decision 8: the setup line's words on the first invoice. */
export const setupFeeLabel = (quote: Pick<AmountDue, "foundingPromo">) => (quote.foundingPromo ? `Setup fee: FREE (${FOUNDING_PROMO})` : "Setup fee");

/** Billing #24, S12: the first invoice's lines from the upfront quote. The API's and the mock's `start` both use this. */
export const upfrontLines = (quote: AmountDue): SubscriptionLine[] => [
  { label: setupFeeLabel(quote), amount: quote.setupFee },
  { label: "First month", amount: quote.firstMonth },
  ...(quote.designAddOn ? [{ label: "Design it for me", amount: quote.designAddOn }] : []),
];

/** Shown after sending when the form showed FREE setup but the last slot went first: the server's quote is the real one. */
export const FOUNDING_PROMO_ENDED = `The ${FOUNDING_PROMO} slots ran out just before your form was sent, so the normal setup fee applies. Contact Primolar if you have questions.`;
/** Decision 8: "3 slots left" / "1 slot left". Only called while slots are left. Stated plainly, never "only". */
export const slotsLeftText = (slotsLeft: number) => `${slotsLeft} ${slotsLeft === 1 ? "slot" : "slots"} left`;
/** "3 of 10 founding slots left": the Plans page's count, with the total the operator set. */
export const slotsOfTotalText = (slotsLeft: number, slotsTotal: number) => `${slotsLeft} of ${slotsTotal} founding ${slotsTotal === 1 ? "slot" : "slots"} left`;
/** "Founding Clinic Promo: 3 slots left", the promo on one line (the PDF). */
export const foundingSlotsText = (slotsLeft: number) => `${FOUNDING_PROMO}: ${slotsLeftText(slotsLeft)}`;
/** "₱20,000": the promo speaks in whole pesos (setup fees are whole), so the hook reads at headline size. */
const wholePeso = (centavos: number) => formatPeso(centavos).replace(/\.00$/, "");
/** The promo's hook, its terms and its honest end, said once for the Plans page, its PDF and Get started. */
export const foundingPromoOffer = (topSetupFee: number) => `Free setup, worth up to ${wholePeso(topSetupFee)}`;
export const foundingPromoTerms = (lowSetupFee: number, topSetupFee: number) =>
  `For the first clinics that join Primolar, on any plan. Setup is normally ${
    lowSetupFee === topSetupFee ? wholePeso(topSetupFee) : `${wholePeso(lowSetupFee)} to ${wholePeso(topSetupFee)}`
  }. When the last slot is taken, the normal setup fee applies again.`;

/**
 * "Bulilit  Smiles " and "bulilit smiles" are one clinic: spaces collapsed, case ignored (platform #63, billing #10), and
 * invisible characters removed and lookalikes folded (cleanName, issue 26), so a hidden zero-width space is no new name. */
export const clinicNameKey = (name: string) => cleanName(name).normalize("NFKC").replace(/\s+/g, " ").trim().toLowerCase();
export const sameClinicName = (a: string, b: string) => clinicNameKey(a) === clinicNameKey(b);

/** Billing #10, word for word the same in the form and the API. */
const DUPLICATE_NAME_TAIL = "is already on Primolar or waiting to join. Contact Primolar if it's yours.";
export const duplicateNameMessage = (name: string) => `A clinic called ${name.trim()} ${DUPLICATE_NAME_TAIL}`;
export const DUPLICATE_EMAIL_MESSAGE =
  "That contact email already belongs to a clinic on Primolar or one waiting to join. Contact Primolar if it's yours.";

/** The field a duplicate refusal is about, so a form can show it there; undefined for any other refusal. */
export function duplicateField(message: string): "account.name" | "account.contactEmail" | undefined {
  if (message === DUPLICATE_EMAIL_MESSAGE) return "account.contactEmail";
  if (message.startsWith("A clinic called ") && message.endsWith(DUPLICATE_NAME_TAIL)) return "account.name";
  return undefined;
}

/**
 * What the console and the client call a sign-up's state (A3, billing #14). Takes a stored `Signup` (paid = has a
 * `payment`) or the client's `SignupStatusView` (which says `paid`).
 */
export function signupStatusLabel(s: Pick<Signup, "status"> & { payment?: unknown; paid?: boolean }): string {
  const paid = s.paid ?? !!s.payment;
  if (s.status === "approved") return "Approved";
  if (s.status === "rejected") return paid ? "Rejected, refunded" : "Rejected";
  return paid ? "Paid, ready to approve" : "Waiting for payment";
}

/** A7: Design it for me takes up to three examples of looks they like. Photos, so bigger than a logo. */
export const REFERENCE_IMAGE_RULES = { max: 3, maxBytes: 5 * 1024 * 1024, types: ["image/png", "image/jpeg"] };

/** Why these files can't be the reference images, in plain words. Undefined when they can. */
export function referenceImagesProblem(files: { type: string; size: number }[]): string | undefined {
  if (files.length > REFERENCE_IMAGE_RULES.max) return `Choose up to ${REFERENCE_IMAGE_RULES.max} reference images`;
  if (files.some((f) => !REFERENCE_IMAGE_RULES.types.includes(f.type))) return "Reference images must be PNG or JPG files";
  if (files.some((f) => f.size > REFERENCE_IMAGE_RULES.maxBytes)) return "Each reference image must be 5 MB or smaller";
  return undefined;
}

/** B12 decision 14: sign-ups per hour from one connection, counted before the form is read. */
export const SIGNUPS_PER_HOUR = 5;
export const SIGNUP_LIMIT_MESSAGE = "Too many sign-ups from this connection. Try again in an hour.";

/** B12 decision 15: a rejected sign-up's files are deleted this many days after the rejection; the record stays. */
export const REJECTED_FILES_DAYS = 30;

/** A timestamp's Manila calendar day (UTC+8, no DST). */
const manilaDay = (iso: string) => new Date(Date.parse(iso) + 8 * 3_600_000).toISOString().slice(0, 10);

/** Is this sign-up's files' time up on `today` (a Manila date)? */
export function filesDueForDeletion(s: Pick<Signup, "status" | "rejection" | "filesDeletedAt">, today: string): boolean {
  if (s.status !== "rejected" || !s.rejection || s.filesDeletedAt) return false;
  return differenceInCalendarDays(parseISO(today), parseISO(manilaDay(s.rejection.at))) >= REJECTED_FILES_DAYS;
}

/**
 * #17: a waiting sign-up with no setup fee recorded is rejected this many days after it was submitted (the nightly job;
 * the mock's once-a-day run), so unpaid sign-ups don't pile up or hold names. Its files then go 30 days later, as any
 * rejected sign-up's. One waiting for the operator to check a receipt is left alone until the receipt is answered.
 */
export const UNPAID_SIGNUP_DAYS = 14;
export const UNPAID_SIGNUP_REASON = `Not paid within ${UNPAID_SIGNUP_DAYS} days`;

/** Is this sign-up unpaid past its time on `today` (a Manila date)? The caller checks for a receipt waiting. */
export function unpaidSignupExpired(s: Pick<Signup, "status" | "payment" | "submittedAt">, today: string): boolean {
  if (s.status !== "waiting" || s.payment) return false;
  return differenceInCalendarDays(parseISO(today), parseISO(manilaDay(s.submittedAt))) >= UNPAID_SIGNUP_DAYS;
}

/**
 * #29: what the public form says about any clash it can't safely name, so the form never tells a stranger which clinic
 * or email is on Primolar. The operator's console keeps the real reason (`duplicateNameMessage`, `DUPLICATE_EMAIL_MESSAGE`).
 * The email's own words stay only for a resubmission of the same waiting sign-up (its name and email both match).
 */
export const SIGNUP_REFUSED_MESSAGE = "We couldn't take this sign-up. If your clinic already uses Primolar, contact us.";

/** #29: the public form's 409 for a clash. `ownSignup`: the same name and email as a waiting sign-up (a resubmission). */
export const publicClashMessage = (ownSignup: boolean) => (ownSignup ? DUPLICATE_EMAIL_MESSAGE : SIGNUP_REFUSED_MESSAGE);
