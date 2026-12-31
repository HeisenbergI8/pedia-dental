import { http, HttpResponse } from "msw";
import {
  manilaMonth,
  paidOnProblem,
  ChangeTierInput,
  CreateAccountInput,
  OWNER_RESET_GAP_SECONDS,
  OperatorLoginInput,
  PRIMOLAR_ACTOR,
  RecordUpfrontPaymentInput,
  ResetOwnerPasswordInput,
  STAFF_RESET_LIMIT_MESSAGE,
  SetBrandingInput,
  SupportContactInput,
  TransferOwnershipInput,
  accountUsage,
  brandColorProblem,
  isActiveStaff,
  ownerResetProblem,
  ownerResetRecord,
  phonesOnFile,
  rolesOf,
  termsOutdated,
  transferProblem,
  trialDaysLeft,
  canOwn,
  type AccountOverview,
  type AccountStatus,
  type CreateAccountResult,
  type OperatorSession,
  type OwnerCandidate,
  type OwnerResetView,
  type ResetOwnerPasswordResult,
} from "@pedia/shared";
import { env } from "@/lib/env";
import { operatorOf } from "@/mocks/access";
import { accountById, credentialOf, persist, platform } from "@/mocks/db";
import { DEMO_PASSWORD, resetAllowed, staffEmail, temporaryPassword } from "@/mocks/demo-accounts";
import { forgetStored, recordStored, storageRefused, usageOf } from "@/mocks/allowances";
import { today } from "@/mocks/clock";
import { OPERATORS, operatorPasswordOpens, operatorToken } from "@/mocks/operator";
import { agreementView, latestAgreement } from "@/mocks/privacy";
import { onFileAgreement } from "@pedia/seed";
import { addSignup, brandingRefusal, createClinic, duplicateOf, readSignupForm, replaceFile, signupOfClinic } from "@/mocks/signups";
import {
  cancelSubscription, changePlan, endTrial, extendTrial, forgetPause, pauseByHand, paymentAlreadyRecorded, reactivateRefusal, recordSubscriptionPayment,
  subscriptionOf, subscriptionView,
} from "@/mocks/subscriptions";
import { idempotencyKey, once } from "@/mocks/idempotency";

const url = (p: string) => `${env.apiUrl}${p}`;
const refuse = (status: 400 | 401 | 403 | 404 | 409 | 429, message: string) => new HttpResponse(message, { status });

/**
 * One account's row for the console: counts only, never a record (decision #25). Reads the tenant straight from
 * `platform`. This file never touches the per-request tenant binding or the clinic session: the operator is in no
 * tenant, and mocks/operator.test.ts fails if that changes.
 */
export function overviewOf(clinicId: string): AccountOverview {
  const account = accountById(clinicId)!;
  const { id, name, contactEmail, tier, status } = account;
  const design = signupOfClinic(clinicId)?.design?.status;
  const tenant = platform.tenants[clinicId]!;
  const owner = tenant.staff.find((s) => s.isOwner);
  const { branches, staffLogins } = accountUsage(tenant);
  const { storage, texts, textTopUp } = usageOf(tenant, account, manilaMonth(today())); // B12 decision 17
  const agreement = latestAgreement(clinicId);
  const trial = subscriptionOf(clinicId)?.trial; // free trial, decision 11
  return {
    account: { id, name, contactEmail, tier, status },
    owner: owner ? { staffId: owner.id, name: owner.fullName, email: staffEmail(owner) } : null,
    usage: { branches, staffLogins, patients: tenant.patients.length, storage, texts, textTopUp },
    design: design ?? null,
    look: design ? { brandColor: account.brandColor, headingFont: account.headingFont ?? null, hasLogo: !!account.logoRef } : null,
    // Privacy #10: the agreement in force and a count of patients without consent. Never a name (#25).
    privacy: {
      agreement: agreement ? agreementView(agreement) : null,
      current: !termsOutdated(agreement),
      patientsWithoutConsent: tenant.patients.filter((p) => !p.privacyConsent).length,
    },
    trial: trial ? { endsOn: trial.endsOn, daysLeft: trialDaysLeft(trial.endsOn, today()), ...(trial.waiting && { waiting: true as const }) } : null,
  };
}

/**
 * The account and its data, or undefined. One lookup for every route: an id is only ever matched against the account
 * list, so a key like `__proto__` is "not found" rather than an object off the prototype chain.
 */
function findAccount(id: unknown) {
  const account = typeof id === "string" ? accountById(id) : undefined;
  return account && Object.hasOwn(platform.tenants, account.id) ? { account, tenant: platform.tenants[account.id]! } : undefined;
}
const notFound = () => refuse(404, "Clinic account not found");

/**
 * Decisions #26, #41: suspended staff are refused at sign-in and on their very next request (the clinic gate reads
 * the status on every request); parents keep read-only access (#44). Nothing is deleted, so reactivating restores it all.
 */
function setStatus(id: unknown, status: AccountStatus) {
  const found = findAccount(id);
  if (!found) return notFound();
  const { account } = found;
  if (status === "active") {
    const refused = reactivateRefusal(account.id);
    if (refused) return refuse(409, refused);
    forgetPause(account.id);
  } else {
    pauseByHand(account.id); // #27: no payment or settle lifts it; only Reactivate
  }
  account.status = status;
  persist();
  return HttpResponse.json(overviewOf(account.id));
}

/** API contract for apps/api's OperatorController: Primolar's console, outside every clinic account. */
export const operatorHandlers = [
  // One message for a wrong password and an unknown email, as the clinic sign-in. Security review #8: the demo operator
  // hasn't enrolled in two-step sign-in (as on a demo or local API), so any 6-digit code, or none, is accepted; the
  // schema still refuses a code that isn't 6 digits.
  http.post(url("/operator/auth/login"), async ({ request }) => {
    const parsed = OperatorLoginInput.safeParse(await request.json());
    if (!parsed.success) return HttpResponse.json(parsed.error.issues, { status: 400 });
    const operator = OPERATORS.find((o) => o.email === parsed.data.email);
    if (!operator || !operatorPasswordOpens(parsed.data.password)) return refuse(401, "That email and password don't match a Primolar operator");
    const session: OperatorSession = { token: operatorToken(operator), operator };
    return HttpResponse.json(session);
  }),

  http.get(url("/operator/auth/me"), ({ request }) => {
    const operator = operatorOf(request);
    return operator ? HttpResponse.json(operator) : refuse(401, "Sign in to the Primolar console to continue");
  }),

  // Nothing to revoke: the token names the operator. NestJS clears its cookie here.
  http.post(url("/operator/auth/logout"), () => HttpResponse.json({})),

  // Every clinic account, by name (decision #25).
  http.get(url("/operator/accounts"), () =>
    HttpResponse.json([...platform.accounts].sort((a, b) => a.name.localeCompare(b.name)).map((a) => overviewOf(a.id))),
  ),

  /**
   * Billing #16: a clinic signed up by phone or in person. The same checks as the public form (duplicates against
   * clinics and waiting sign-ups, the colour, the logo), then an approved sign-up with its payment (A5) and the clinic,
   * whose Owner signs in with the temporary password shown here once (decision #21).
   */
  http.post(url("/operator/accounts"), async ({ request }) => {
    const form = await readSignupForm(request, CreateAccountInput);
    if (form instanceof Response) return form;
    const { start, payment: given, signedOn, ...input } = form.data; // `signedOnFile` is already true (the schema requires it)
    const payment = start === "trial" ? undefined : given; // free trial (decisions 1, 2): nothing paid
    const late = payment && paidOnProblem(payment.paidOn, today()); // issue 13, as the API
    if (late) return refuse(400, late);
    const refused = brandingRefusal(input.branding, !!form.logo);
    if (refused) return refused;
    const clash = duplicateOf(input.account); // also stops a double-click making two copies
    if (clash) return refuse(409, clash);
    const signup = await addSignup(input, form, "console", onFileAgreement(input.owner.fullName, signedOn), start === "trial"); // privacy #8
    if (payment) signup.payment = { ...payment, amount: signup.quote.total, recordedAt: new Date().toISOString() };
    const made = await createClinic(signup);
    const result: CreateAccountResult = { overview: overviewOf(made.clinicId), temporaryPassword: made.temporaryPassword, pin: made.pin };
    return HttpResponse.json(result, { status: 201 });
  }),

  // Billing #27: an upgrade applies at once (billed at the new price from the next due date); a downgrade waits for
  // the next due date (settleSubscriptions applies it). Nothing is ever disabled (platform #9): over the limit stays
  // usable, and canAddUnder refuses only the next addition.
  http.put(url("/operator/accounts/:id/tier"), async ({ params, request }) => {
    const found = findAccount(params.id);
    if (!found) return notFound();
    const { account } = found;
    const parsed = ChangeTierInput.safeParse(await request.json());
    if (!parsed.success) return HttpResponse.json(parsed.error.issues, { status: 400 });
    const refused = changePlan(account.id, parsed.data.tier);
    return refused ? refuse(409, refused) : HttpResponse.json(overviewOf(account.id));
  }),

  // Billing #31, S14: the subscription, its state and its payments. Primolar's billing, never a patient record.
  http.get(url("/operator/accounts/:id/subscription"), ({ params }) => {
    const found = findAccount(params.id);
    return found ? HttpResponse.json(subscriptionView(found.account.id)) : notFound();
  }),

  // Billing #3, #29, S5: one month marked paid by hand, a late one included. The amount is the server's.
  // #18: money, so the Idempotency-Key comes first (400 without) and a retry replays; the same reference on the same
  // paid date is refused (409), as the API.
  http.post(url("/operator/accounts/:id/subscription/payments"), async ({ params, request }) => {
    const key = idempotencyKey(request);
    if (key instanceof Response) return key;
    const found = findAccount(params.id);
    if (!found) return notFound();
    const parsed = RecordUpfrontPaymentInput.safeParse(await request.json());
    if (!parsed.success) return HttpResponse.json(parsed.error.issues, { status: 400 });
    const late = paidOnProblem(parsed.data.paidOn, today()); // issue 13, as the API
    if (late) return refuse(400, late);
    const clinicId = found.account.id;
    return once(key, { route: "subscription payment", clinicId, body: parsed.data }, () => {
      if (paymentAlreadyRecorded(clinicId, parsed.data)) return refuse(409, "This payment is already recorded");
      const refused = recordSubscriptionPayment(clinicId, parsed.data);
      return refused ? refuse(409, refused) : HttpResponse.json(subscriptionView(clinicId), { status: 201 });
    });
  }),

  // Billing #30, S7: the Owner has no Cancel button; Primolar cancels on request. Pauses when the paid month ends.
  http.post(url("/operator/accounts/:id/subscription/cancel"), ({ params }) => {
    const found = findAccount(params.id);
    if (!found) return notFound();
    const refused = cancelSubscription(found.account.id);
    return refused ? refuse(409, refused) : HttpResponse.json(subscriptionView(found.account.id));
  }),

  // Free trial, decision 10: Add 3 more days and End trial now. Both answer the subscription, as cancel does.
  http.post(url("/operator/accounts/:id/trial/extend"), ({ params }) => {
    const found = findAccount(params.id);
    if (!found) return notFound();
    const refused = extendTrial(found.account.id);
    return refused ? refuse(409, refused) : HttpResponse.json(subscriptionView(found.account.id));
  }),
  http.post(url("/operator/accounts/:id/trial/end"), ({ params }) => {
    const found = findAccount(params.id);
    if (!found) return notFound();
    const refused = endTrial(found.account.id);
    return refused ? refuse(409, refused) : HttpResponse.json(subscriptionView(found.account.id));
  }),

  http.post(url("/operator/accounts/:id/suspend"), ({ params }) => setStatus(params.id, "suspended")),
  http.post(url("/operator/accounts/:id/reactivate"), ({ params }) => setStatus(params.id, "active")),

  // Who ownership may go to (decision #13): the account's active admin and dentist logins, the Owner left out. Names, emails and
  // roles: staff details, never patient data (#25).
  http.get(url("/operator/accounts/:id/staff"), ({ params }) => {
    const found = findAccount(params.id);
    if (!found) return notFound();
    const candidates: OwnerCandidate[] = found.tenant.staff
      .filter((s) => isActiveStaff(s) && !s.isOwner && canOwn(s))
      .map((s) => ({ staffId: s.id, name: s.fullName, email: staffEmail(s), roles: rolesOf(s) }))
      .sort((a, b) => a.name.localeCompare(b.name));
    return HttpResponse.json(candidates);
  }),

  /**
   * Decision #13: only the operator moves ownership, only to an active staff login of the same account. The old Owner
   * keeps their job role, any second role and their branches; they lose only `isOwner` (and with it branches.all and
   * clinic.manage, from ROLE_PERMISSIONS). Seats are unchanged: both were already logins (#37). Live sessions pick up
   * the new roles on their next request: the clinic gate rebuilds roles from the staff record every time.
   * One exception to keeping their branches (#62): an Owner works everywhere, so their recorded branches may all be
   * archived by now. Then they get every open branch, so they still have somewhere to work rather than no screen at all.
   */
  http.post(url("/operator/accounts/:id/owner"), async ({ params, request }) => {
    const found = findAccount(params.id);
    if (!found) return notFound();
    const { account, tenant } = found;
    const parsed = TransferOwnershipInput.safeParse(await request.json());
    if (!parsed.success) return HttpResponse.json(parsed.error.issues, { status: 400 });
    const problem = transferProblem(tenant.staff, parsed.data.staffId);
    if (problem) return refuse(400, problem);
    const from = tenant.staff.find((s) => s.isOwner);
    if (from) {
      delete from.isOwner;
      const open = tenant.branches.filter((b) => !b.archived).map((b) => b.id);
      if (!from.branchIds.some((id) => open.includes(id))) from.branchIds = open;
    }
    tenant.staff.find((s) => s.id === parsed.data.staffId)!.isOwner = true;
    persist();
    return HttpResponse.json(overviewOf(account.id));
  }),

  // The Owner's password, after calling the clinic (feature-password-pin-reset): the API's order of checks. The number on
  // file is an open branch's, never the support contact's (that person is Primolar's).
  http.get(url("/operator/accounts/:id/owner-reset"), ({ params }) => {
    const found = findAccount(params.id);
    if (!found) return notFound();
    const view: OwnerResetView = { phones: phonesOnFile(found.tenant.branches) };
    return HttpResponse.json(view);
  }),
  http.post(url("/operator/accounts/:id/owner-reset"), async ({ params, request }) => {
    const parsed = ResetOwnerPasswordInput.safeParse(await request.json());
    if (!parsed.success) return HttpResponse.json(parsed.error.issues, { status: 400 });
    const found = findAccount(params.id);
    if (!found) return notFound();
    const { account, tenant } = found;
    if (!resetAllowed(`operator:${operatorOf(request)!.id}`)) return refuse(429, STAFF_RESET_LIMIT_MESSAGE);
    const owner = tenant.staff.find((s) => s.isOwner);
    const record = owner && ownerResetRecord(owner.fullName);
    const now = new Date();
    const justReset = tenant.auditEvents.some(
      (e) => e.actorId === PRIMOLAR_ACTOR.id && e.record === record && now.getTime() - Date.parse(e.at) < OWNER_RESET_GAP_SECONDS * 1000,
    );
    const problem = ownerResetProblem(
      { owner: owner && { id: owner.id, fullName: owner.fullName, deactivated: !isActiveStaff(owner) }, phones: phonesOnFile(tenant.branches), justReset },
      parsed.data,
    );
    if (problem) return refuse(409, problem);
    // Seeded demo logins keep the password the sign-in page shows, as the Owner's own staff reset.
    const own = credentialOf(tenant, owner!.id);
    if (!own) return refuse(403, `Demo logins keep the demo password (${DEMO_PASSWORD})`);
    const result: ResetOwnerPasswordResult = { owner: { staffId: owner!.id, name: owner!.fullName, email: staffEmail(owner!) }, temporaryPassword: temporaryPassword() };
    Object.assign(own, { password: result.temporaryPassword, mustChange: true });
    // Straight into this clinic's trail: recordAudit writes to a signed-in clinic's.
    tenant.auditEvents.push({
      id: crypto.randomUUID(), clinicId: account.id, at: now.toISOString(),
      actorId: PRIMOLAR_ACTOR.id, actorName: PRIMOLAR_ACTOR.name, actorRole: PRIMOLAR_ACTOR.role, action: "update", record: record!,
    });
    persist();
    return HttpResponse.json(result);
  }),

  // D12: a clinic's named Primolar contact, shown by "Contact support" on Pro. Kept on any plan, so an upgrade has it.
  http.get(url("/operator/accounts/:id/support-contact"), ({ params }) => {
    const found = findAccount(params.id);
    if (!found) return notFound();
    return HttpResponse.json(platform.supportContacts[found.account.id] ?? null);
  }),
  http.put(url("/operator/accounts/:id/support-contact"), async ({ params, request }) => {
    const found = findAccount(params.id);
    if (!found) return notFound();
    const parsed = SupportContactInput.safeParse(await request.json()); // issue 9, as the API
    if (!parsed.success) return HttpResponse.json(parsed.error.issues, { status: 400 });
    platform.supportContacts[found.account.id] = parsed.data;
    persist();
    return HttpResponse.json(parsed.data);
  }),

  /**
   * Billing #17–#20, A9: the finished design for a Design it for me clinic, the operator's only branding power. One
   * colour that passes AA, a font from the shortlist, and the logo (needed until one has been delivered). Sending it
   * again corrects a delivery. The Owner may change any of it later in Settings, as every Owner can.
   */
  http.put(url("/operator/accounts/:id/branding"), async ({ params, request }) => {
    const found = findAccount(params.id);
    if (!found) return notFound();
    const { account } = found;
    const signup = signupOfClinic(account.id);
    if (!signup?.design) {
      return refuse(409, "Primolar sets the look only for clinics that chose Design it for me. Other clinics' Owners set theirs in Settings.");
    }
    const form = await readSignupForm(request, SetBrandingInput);
    if (form instanceof Response) return form;
    const { brandColor, headingFont } = form.data;
    const problem = brandColorProblem(brandColor);
    if (problem) return refuse(400, problem);
    const delivered = signup.design.status === "delivered" && !!account.logoRef;
    if (!form.logo && !delivered) return refuse(400, "Add the finished logo");
    if (form.logo) {
      const tenant = platform.tenants[account.id]!;
      const full = storageRefused(tenant, account, form.logo.size); // B12 decision 1: the clinic's own storage
      if (full) return refuse(409, full);
      forgetStored(tenant, account.logoRef);
      account.logoRef = await replaceFile(account.logoRef, `logo_${account.id}`, form.logo);
      recordStored(tenant, account.logoRef, "branding", form.logo.size);
    }
    account.brandColor = brandColor;
    account.headingFont = headingFont;
    signup.design = { status: "delivered", deliveredAt: new Date().toISOString() };
    persist();
    return HttpResponse.json(overviewOf(account.id));
  }),
];
