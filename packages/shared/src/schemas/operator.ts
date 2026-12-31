import { z } from "zod";
import { Id, Role, TEXT_COLUMN_MAX, isoDate, pastIsoDate } from "./common";
import { AgreementRecord } from "./legal";
import { DesignStatus, RecordUpfrontPaymentInput, SignupInput } from "./signup";
import { Allowance, ClinicAccount, HeadingFont, HexColor, Tier } from "./tenancy";

/**
 * Primolar's own staff (decisions #3, #25). Not a clinic user: no clinicId, no role, no Permission. Its token is
 * `operator.<id>` and is refused by every clinic route; clinic tokens are refused by every /operator route.
 */
export const OperatorUser = z.object({ id: Id, name: z.string(), email: z.string() });
export type OperatorUser = z.infer<typeof OperatorUser>;

/** POST /operator/auth/login. Its own shape, so a clinic Session can never be mistaken for it (or the reverse). */
export const OperatorSession = z.object({ token: z.string().regex(/^operator\./), operator: OperatorUser });
export type OperatorSession = z.infer<typeof OperatorSession>;

export const OperatorLoginInput = z.object({
  email: z.string().trim().toLowerCase().email("Enter your email address, like name@example.com"),
  password: z.string().min(1, "Enter your password"),
  // Security review #8: the 6-digit code from the operator's authenticator app (TOTP). Empty or absent for an operator
  // who hasn't enrolled, which only demo and local deployments allow. Apps show it as "123 456", so one space is fine.
  code: z.string().trim().regex(/^(\d{3} ?\d{3})?$/, "Enter the 6-digit code from your authenticator app").optional(),
});
export type OperatorLoginInput = z.infer<typeof OperatorLoginInput>;

/**
 * GET /operator/accounts, one row per clinic account: what decision #25 lets the operator see, and nothing more.
 * Strict at every level: a stray field (a patient name, a branch address) fails the parse instead of reaching the
 * console. Counts only, never rows.
 */
export const AccountOverview = z.strictObject({
  account: z.strictObject(ClinicAccount.pick({ id: true, name: true, contactEmail: true, tier: true, status: true }).shape),
  owner: z.strictObject({ staffId: Id, name: z.string(), email: z.string() }).nullable(), // null only if data is broken
  usage: z.strictObject({
    branches: z.number().int().nonnegative(), // open branches (decision #10)
    staffLogins: z.number().int().nonnegative(), // active logins, the Owner included (#37)
    patients: z.number().int().nonnegative(), // a count: the operator never sees a patient record (#25)
    storage: Allowance, // B12 decision 17: bytes stored against the plan
    texts: Allowance, // billed parts this Manila month against the plan (plus that month's top-ups)
    textTopUp: z.number().int().nonnegative(), // feature 16 (revised): the parts bought this month, inside texts.limit
  }),
  // Billing #17: null unless the clinic chose Design it for me; then whether Primolar has delivered it yet.
  design: DesignStatus.nullable(),
  // With `design` only: the look the clinic has now, so Set branding starts from it rather than from Primolar's.
  look: z.strictObject({ brandColor: HexColor, headingFont: HeadingFont.nullable(), hasLogo: z.boolean() }).nullable(),
  // Privacy #10, P21: the agreement in force, whether it is the current version, and a count. Never a patient (#25).
  privacy: z.strictObject({
    agreement: z.strictObject(AgreementRecord.shape).nullable(),
    current: z.boolean(),
    patientsWithoutConsent: z.number().int().nonnegative(),
  }),
  // Free trial (decision 11): until paid, its first locked day and the usable days left (0 once locked). null once paid.
  // `waiting`: not started; the days left are the Owner's to sign in.
  trial: z.strictObject({ endsOn: isoDate(), daysLeft: z.number().int().nonnegative(), waiting: z.literal(true).optional() }).nullable(),
});
export type AccountOverview = z.infer<typeof AccountOverview>;

/**
 * POST /operator/accounts (billing #16): a clinic signed up by phone or in person. The same fields and branding
 * choices as the public form, plus the upfront payment marked by hand. Multipart, like POST /signups (the logo is a
 * file). Writes an approved sign-up with `source: "console"` (A5).
 */
/** Free trial (decisions 1, 2): the console's Payment choice. `paid` records the payment, as before; `trial` needs none. */
export const AccountStart = z.enum(["paid", "trial"]);
export type AccountStart = z.infer<typeof AccountStart>;
/** Decision 8: Design it for me is not offered in a trial. */
export const TRIAL_NO_DESIGN = "Design it for me isn't offered in a free trial. Choose the default look or the clinic's own logo.";

/** Privacy #8 (P5): the operator holds a signed copy and says when it was signed. */
export const CreateAccountInput = SignupInput.extend({
  start: AccountStart.default("paid"),
  payment: RecordUpfrontPaymentInput.optional(), // required for `paid` (below); ignored for `trial` (decision 2)
  signedOnFile: z.literal(true, { error: "Tick this once you hold the agreement the Owner signed" }), // decision 2: still required
  signedOn: pastIsoDate("Enter the date the agreement was signed", "The date signed can't be in the future"), // issue 13
}).superRefine((v, ctx) => {
  if (v.start === "paid" && !v.payment) ctx.addIssue({ code: "custom", path: ["payment", "paidOn"], message: "Enter the payment received, or choose Free 3-day trial" });
  if (v.start === "trial" && v.branding.choice === "designed") ctx.addIssue({ code: "custom", path: ["branding", "choice"], message: TRIAL_NO_DESIGN });
});
export type CreateAccountInput = z.infer<typeof CreateAccountInput>;

/** The new account's row, and the only time the Owner's temporary password and PIN are sent (decision #21). */
export const CreateAccountResult = z.object({
  overview: AccountOverview,
  temporaryPassword: z.string().min(8),
  pin: z.string().regex(/^\d{4}$/),
});
export type CreateAccountResult = z.infer<typeof CreateAccountResult>;

/** PUT /operator/accounts/:id/tier (decision #4: by hand, no payments). Nothing is disabled on a downgrade (#9). */
export const ChangeTierInput = z.object({ tier: Tier });
export type ChangeTierInput = z.infer<typeof ChangeTierInput>;

/** GET /operator/accounts/:id/staff: who ownership may go to. Active, non-Owner staff logins only (decision #13). */
export const OwnerCandidate = z.strictObject({ staffId: Id, name: z.string(), email: z.string(), roles: z.array(Role).min(1) });
export type OwnerCandidate = z.infer<typeof OwnerCandidate>;

/** POST /operator/accounts/:id/owner. */
export const TransferOwnershipInput = z.object({ staffId: Id });
export type TransferOwnershipInput = z.infer<typeof TransferOwnershipInput>;

/** GET /operator/accounts/:id/owner-reset: the open branches' numbers. Its own route: AccountOverview is strict. */
export const OwnerResetView = z.strictObject({ phones: z.array(z.strictObject({ branch: z.string(), phone: z.string() })) });
export type OwnerResetView = z.infer<typeof OwnerResetView>;

/** POST /operator/accounts/:id/owner-reset. The operator states the call; the API checks the number is on file now. */
export const ResetOwnerPasswordInput = z.object({
  ownerId: Id, // the Owner the operator saw: a transfer meanwhile refuses the reset
  phone: z.string().min(1).max(TEXT_COLUMN_MAX),
  spokeToOwner: z.literal(true, { error: "Call the clinic and speak to the Owner first, then tick the box" }),
});
export type ResetOwnerPasswordInput = z.infer<typeof ResetOwnerPasswordInput>;

/** The only time the new temporary password is sent. The PIN is untouched, so never sent. */
export const ResetOwnerPasswordResult = z.strictObject({
  owner: z.strictObject({ staffId: Id, name: z.string(), email: z.string() }),
  temporaryPassword: z.string().min(8),
});
export type ResetOwnerPasswordResult = z.infer<typeof ResetOwnerPasswordResult>;
