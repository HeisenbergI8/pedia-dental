import { http, HttpResponse } from "msw";
import {
  ACCOUNT_TEXT_LIMITS, DemoTexts, FORGOT_PASSWORD_PATH, PORTAL_LINK_LIFETIME_MS, PasswordLinkInput, PasswordResetInput, PortalInviteInput, RESET_CODE, RESET_CODE_LIMIT, RESET_CODE_TRIES_PER_HOUR,
  RESET_CODE_WRONG, RESET_TEXTS_PER_HOUR, ResetCodeInput, SetPasswordInput,
  FAILURE, RESET_LIMIT_MESSAGE, TEXTS_OFF_INVITE, TRIAL_INVITE_NO_TEXT, accountText, inviteLimitMessage, inviteLimitReached, inviteTextsUsedUpMessage, isAccountText, linkPath, maskedNumber, numberChangedText, resetHeld, resetNeedsActive, rolesCan, smsNumber,
  smsSegments, textAllowance, uncountedKinds,
  type Guardian, type PortalAccess, type PortalAccount, type PortalLinkRecord, type Session,
} from "@pedia/shared";
import { DEMO_CLINIC_ID, IPIN_ID, NGITI_ID } from "@pedia/seed";
import { env } from "@/lib/env";
import { userOf } from "@/features/auth/mocks";
import { recordAudit, sessionOf } from "@/mocks/access";
import { currentAccount, currentClinicId, db, persist, platform, selectTenant } from "@/mocks/db";
import { accountsByLogin, allAccounts, emailTaken, portalAccountOf, tokenFor } from "@/mocks/demo-accounts";
import { manilaMonthOf, onTrial, textPartsUsed, textsOn } from "@/mocks/allowances";
import { topUpPartsIn } from "@/mocks/text-topups";

const url = (p: string) => `${env.apiUrl}${p}`;
/** Audit #23: the seeded demo clinics, the only ones whose texted links are listed. */
const DEMO_CLINIC_IDS: readonly string[] = [DEMO_CLINIC_ID, NGITI_ID, IPIN_ID];
const stamp = () => new Date().toISOString();

/** 24 random bytes, base64url: the 32 characters PasswordLinkInput takes. */
export const newToken = () =>
  btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(24)))).replace(/\+/g, "-").replace(/\//g, "_");
/** A texted reset's 6-digit code. */
const newCode = () => String(crypto.getRandomValues(new Uint32Array(1))[0]! % 1_000_000).padStart(6, "0");

const guardianOf = (guardianId: string): Guardian | undefined => db.patients.flatMap((p) => p.guardians).find((g) => g.id === guardianId);
const liveLink = (l: PortalLinkRecord) => !l.usedAt && !l.cancelledAt && Date.parse(l.expiresAt) > Date.now();

/** Decision 14: another guardian of this account who signs in with, or was invited on, this number. */
function numberHolder(number: string, exceptGuardianId: string, states: PortalAccount["state"][] = ["active", "invited"]) {
  return db.portalAccounts
    .filter((a) => a.guardianId !== exceptGuardianId && states.includes(a.state))
    .map((a) => guardianOf(a.guardianId))
    .find((g) => g && smsNumber(g.phone) === number);
}
const clashText = (g: Pick<Guardian, "phone">, holder: Guardian) =>
  `${maskedNumber(g.phone)} is already used for the portal by ${holder.fullName}. Each parent needs their own mobile number.`;

/** Why this guardian can't be invited now (decisions 1, 14), in the words the Overview shows. */
function blockedReason(g: Guardian): string | undefined {
  const n = smsNumber(g.phone);
  if (!n) return `Add a mobile number for ${g.fullName} to invite them`;
  const holder = numberHolder(n, g.id);
  return holder && clashText(g, holder);
}

/**
 * Decision 14 on a contact edit: a guardian with portal access (invited or active) can't move to a number another
 * parent of the account signs in with. Undefined when the edit may go ahead.
 */
export function portalNumberClash(g: Pick<Guardian, "id" | "phone">): string | undefined {
  const mine = portalAccountOf(db, g.id);
  const n = smsNumber(g.phone);
  if (!n || !mine || mine.state === "off") return undefined;
  const holder = numberHolder(n, g.id);
  return holder && clashText(g, holder);
}

/**
 * Decision 15: a guardian's number changed. Links already texted to the old one stop working (B11 audit). Called before
 * the new number is written, so `g.phone` is still the old one. Audit #21: an active parent's old number is told (an
 * account text, no link), and resets wait a day.
 */
export function portalNumberMoved(guardianId: string, patientId: string): void {
  const a = portalAccountOf(db, guardianId);
  const g = guardianOf(guardianId);
  if (!a || !g) return;
  withdrawTexts(g);
  for (const l of a.links) if (liveLink(l)) l.cancelledAt = stamp();
  if (a.state !== "active") return;
  a.numberChangedAt = stamp();
  if (smsNumber(g.phone)) {
    const at = stamp();
    db.messages.push({
      id: crypto.randomUUID(), clinicId: currentClinicId(), patientId, kind: "sign_in_changed", channel: "sms", to: g.phone, recipientName: g.fullName,
      body: numberChangedText(currentAccount().name), ...(textsOn() ? { status: "queued" as const } : { status: "failed" as const, failureReason: FAILURE.textsOff }), sendAt: at, createdAt: at,
    });
  }
}

/** Audit #3, #4: this account's links of `purpose` (one guardian's, if given) made in the last day, or the last `windowMs`. */
const linksSince = (purpose: PortalLinkRecord["purpose"], guardianId?: string, windowMs: number = ACCOUNT_TEXT_LIMITS.windowMs) =>
  db.portalAccounts
    .filter((a) => !guardianId || a.guardianId === guardianId)
    .flatMap((a) => a.links)
    .filter((l) => l.purpose === purpose && Date.parse(l.createdAt) > Date.now() - windowMs).length;

function portalAccessOf(g: Guardian): PortalAccess {
  const a = portalAccountOf(db, g.id);
  const invite = a?.links.filter((l) => l.purpose === "invite" && !l.cancelledAt).at(-1);
  return {
    guardianId: g.id,
    state: a?.state ?? "not_invited",
    invitedAt: a?.invitedAt,
    inviteExpiresAt: a?.state === "invited" ? invite?.expiresAt : undefined,
    activatedAt: a?.state === "active" ? a.activatedAt : undefined,
    turnedOffAt: a?.state === "off" ? a.turnedOffAt : undefined,
    blocked: a?.state === "active" ? undefined : blockedReason(g),
  };
}

/** A new link of this purpose; the older live ones are cancelled (decision 5: a resend cancels the older link). `byCode`: a texted reset, which carries a 6-digit code. */
function newLink(a: PortalAccount, purpose: PortalLinkRecord["purpose"], byCode = false): PortalLinkRecord {
  const at = new Date();
  for (const l of a.links) if (l.purpose === purpose && liveLink(l)) l.cancelledAt = at.toISOString();
  const link: PortalLinkRecord = {
    token: newToken(), purpose, createdAt: at.toISOString(),
    expiresAt: new Date(at.getTime() + (byCode ? RESET_CODE.lifetimeMs : PORTAL_LINK_LIFETIME_MS[purpose])).toISOString(),
    ...(byCode && { code: newCode(), codeTries: 0 }),
  };
  a.links.push(link);
  return link;
}

/** Withdraws this guardian's waiting account texts (the API matches them by link; the mock never sends anyway). */
const withdrawTexts = (g: Guardian) => {
  for (const m of db.messages) if (isAccountText(m.kind) && m.to === g.phone && m.status === "queued") m.status = "cancelled";
};

/** E4: the log's row for an account text: this guardian's own number, now, whatever the consents, the link as [link], the code as [code]. */
function logAccountText(kind: "portal_invite" | "password_reset", g: Guardian, patientId: string, childName?: string) {
  const at = stamp();
  const body = accountText(kind === "portal_invite" ? "invite" : "reset", { clinicName: currentAccount().name, childName });
  db.messages.push({ id: crypto.randomUUID(), clinicId: currentClinicId(), patientId, kind, channel: "sms", to: g.phone, recipientName: g.fullName, body, status: "queued", sendAt: at, createdAt: at });
}

/** The child and the guardian a staff route names: 404s as the API words them. */
function familyOf(params: Record<string, string | readonly string[] | undefined>) {
  const patient = db.patients.find((p) => p.id === params.id);
  if (!patient) return new HttpResponse("Patient not found", { status: 404 });
  const guardian = patient.guardians.find((g) => g.id === params.guardianId);
  if (!guardian) return new HttpResponse(`This guardian isn't on ${patient.firstName}'s record`, { status: 404 });
  return { patient, guardian };
}

/** The link a token names, in whichever account holds it; points `db` at that account. */
function linkOf(token: string) {
  for (const { id } of platform.accounts) {
    for (const account of platform.tenants[id]!.portalAccounts) {
      const link = account.links.find((l) => l.token === token);
      if (link) return selectTenant(id) && { clinicId: id, account, link };
    }
  }
}
/** Usable: live, not a code still to be exchanged, and the account in the state the purpose needs (an invite: invited; a reset: active). */
function usableLink(token: string) {
  const hit = linkOf(token);
  const guardian = hit && guardianOf(hit.account.guardianId);
  const wanted = hit?.link.purpose === "invite" ? "invited" : "active";
  return hit && guardian && !hit.link.code && liveLink(hit.link) && hit.account.state === wanted ? { ...hit, guardian } : undefined;
}
const GONE = () => new HttpResponse("This link has expired or was already used.", { status: 410 });
const SAME_PASSWORD = "Choose a new password, not the one you use now";

/** Decision 19: reset texts per sign-in value in the last hour, counted whether or not an account exists. In memory. */
const resetTexts = new Map<string, number[]>();
/** Code tries in the last hour, per sign-in value and for this browser (the API's address). In memory. */
const codeTries = new Map<string, number[]>();
const ADDRESS = "address"; // no sign-in value reads so (LoginId)
/** Counts one hit on `key`; false once the last hour holds more than `limit`. */
function hit(counts: Map<string, number[]>, key: string, limit: number): boolean {
  const recent = [...(counts.get(key) ?? []).filter((t) => t > Date.now() - 3_600_000), Date.now()];
  counts.set(key, recent);
  return recent.length <= limit;
}

/** API contract for apps/api's PortalAccessController and PasswordLinksController (B11). */
export const portalHandlers = [
  // Staff with portal.manage (mocks/access.ts): each guardian's portal status, on the child's Overview (decision 17).
  http.get(url("/patients/:id/portal-access"), ({ params }) => {
    const patient = db.patients.find((p) => p.id === params.id);
    if (!patient) return new HttpResponse("Patient not found", { status: 404 });
    return HttpResponse.json(patient.guardians.map(portalAccessOf));
  }),

  // Invite or resend (decisions 1, 2, 5, 14, 20): any guardian of this child with a mobile no other parent uses.
  // `qr` (2026-12-02): no text, so the month isn't checked; the link comes back once, for staff to show.
  http.post(url("/patients/:id/guardians/:guardianId/portal-invite"), async ({ params, request }) => {
    // As the API: no body is a text; malformed JSON, `null` or an unknown delivery is a 400 that changes nothing.
    const raw = await request.text();
    let body: unknown;
    try {
      body = raw ? JSON.parse(raw) : undefined;
    } catch {
      return new HttpResponse("Invalid JSON", { status: 400 });
    }
    const input = PortalInviteInput.safeParse(body);
    if (!input.success) return HttpResponse.json(input.error.issues, { status: 400 });
    const { delivery } = input.data;
    const found = familyOf(params);
    if (found instanceof Response) return found;
    const { patient, guardian: g } = found;
    let a = portalAccountOf(db, g.id);
    if (a?.state === "active") return new HttpResponse(`${g.fullName} already uses the portal`, { status: 409 });
    const blocked = blockedReason(g);
    if (blocked) return new HttpResponse(blocked, { status: 409 });
    // Audit #4: invites per guardian and per clinic in the last day.
    const over = inviteLimitReached(linksSince("invite", g.id), linksSince("invite"));
    if (over) return new HttpResponse(inviteLimitMessage(over, g.fullName), { status: 429 });
    // Text-abuse limits: an invite counts toward the clinic's month (staff send it), as the API refuses it. The link
    // is a deployed one's length, so the parts match what the API would bill.
    // Texts off (2026-12-21), as the API: no texted invites; the QR code works.
    if (delivery === "text" && !textsOn()) return new HttpResponse(TEXTS_OFF_INVITE, { status: 409 });
    // Free trial (decision 18), as the API: no texted invites until the clinic pays; the QR code works.
    if (delivery === "text" && onTrial(currentClinicId())) return new HttpResponse(TRIAL_INVITE_NO_TEXT, { status: 409 });
    const month = manilaMonthOf(stamp());
    const parts = smsSegments(accountText("invite", { clinicName: currentAccount().name, childName: patient.firstName }, `https://app.primolar.ph${linkPath(newToken())}`));
    const counted = !uncountedKinds(month).includes("portal_invite");
    if (delivery === "text" && counted && textPartsUsed(db, month) + parts > textAllowance(currentAccount().tier, topUpPartsIn(currentClinicId(), month))) {
      return new HttpResponse(inviteTextsUsedUpMessage(month), { status: 409 });
    }
    if (!a) db.portalAccounts.push((a = { clinicId: currentClinicId(), guardianId: g.id, state: "invited", links: [] }));
    Object.assign(a, { state: "invited", invitedAt: stamp(), invitedBy: sessionOf(request)!.name, turnedOffAt: undefined });
    withdrawTexts(g);
    const link = newLink(a, "invite");
    if (delivery === "text") logAccountText("portal_invite", g, patient.id, patient.firstName);
    persist();
    return HttpResponse.json({ ...portalAccessOf(g), ...(delivery === "qr" && { link: new URL(linkPath(link.token), request.url).href }) });
  }),

  // Turn off (decision 18): no longer a login (allAccounts), links cancelled; they can be invited again.
  http.post(url("/patients/:id/guardians/:guardianId/portal-off"), ({ params }) => {
    const found = familyOf(params);
    if (found instanceof Response) return found;
    const { guardian: g } = found;
    const a = portalAccountOf(db, g.id);
    if (!a || a.state === "off") return new HttpResponse(`${g.fullName} doesn't have portal access`, { status: 409 });
    withdrawTexts(g);
    for (const l of a.links) if (liveLink(l)) l.cancelledAt = stamp();
    Object.assign(a, { state: "off", turnedOffAt: stamp(), password: undefined, email: undefined });
    persist();
    return HttpResponse.json(portalAccessOf(g));
  }),

  // Texts off (2026-12-21): a reset link for an active parent at the desk, shown once as a QR code. No text, so it works
  // whether texts are on or off. Held only by the clinic's daily reset ceiling; older live reset links stop.
  http.post(url("/patients/:id/guardians/:guardianId/portal-reset"), ({ params, request }) => {
    const found = familyOf(params);
    if (found instanceof Response) return found;
    const { guardian: g } = found;
    const a = portalAccountOf(db, g.id);
    if (a?.state !== "active") return new HttpResponse(resetNeedsActive(g.fullName), { status: 409 });
    if (linksSince("reset") >= ACCOUNT_TEXT_LIMITS.resetsPerClinic) return new HttpResponse(RESET_LIMIT_MESSAGE, { status: 429 });
    // As the API (cancelLinks with "reset"): only waiting reset texts stop; a waiting invite text is left alone.
    for (const m of db.messages) if (m.kind === "password_reset" && m.to === g.phone && m.status === "queued") m.status = "cancelled";
    const link = newLink(a, "reset");
    persist();
    return HttpResponse.json({ link: new URL(linkPath(link.token), request.url).href, expiresAt: link.expiresAt });
  }),

  // Signed out (/auth/*: outside the gate). What a link is for; one 410 for unknown, used, cancelled and expired (E1).
  http.post(url("/auth/password-link"), async ({ request }) => {
    const parsed = PasswordLinkInput.safeParse(await request.json());
    if (!parsed.success) return HttpResponse.json(parsed.error.issues, { status: 400 });
    const hit = usableLink(parsed.data.token);
    if (!hit) return GONE();
    return HttpResponse.json({ purpose: hit.link.purpose, name: hit.guardian.fullName, clinicName: currentAccount().name, login: maskedNumber(hit.guardian.phone) });
  }),

  // Sets the password and signs in (decisions 5, 6, 8, 22). Single use. A first sign-in comes back with mustAcknowledge "notice".
  http.post(url("/auth/password-link/accept"), async ({ request }) => {
    const parsed = SetPasswordInput.safeParse(await request.json());
    if (!parsed.success) return HttpResponse.json(parsed.error.issues, { status: 400 });
    const hit = usableLink(parsed.data.token);
    if (!hit) return GONE();
    const { account: a, link, guardian: g, clinicId } = hit;
    // BotF-6e: a reset asks for a new password, as ChangePasswordInput does.
    if (link.purpose === "reset" && a.password === parsed.data.password) return new HttpResponse(SAME_PASSWORD, { status: 400 });
    if (link.purpose === "invite") {
      const n = smsNumber(g.phone);
      if (!n) return new HttpResponse("Your clinic needs your mobile number first. Ask them to add it and send a new invite.", { status: 409 });
      const holder = numberHolder(n, g.id, ["active"]);
      if (holder) return new HttpResponse(clashText(g, holder), { status: 409 });
      const email = g.email?.toLowerCase();
      // Decision 14: a shared email isn't refused; this parent then signs in with their number only.
      Object.assign(a, { state: "active", activatedAt: stamp(), email: email && !emailTaken(db, email) ? email : undefined });
    }
    a.password = parsed.data.password; // as typed: the prototype's deferral (the API stores argon2id)
    link.usedAt = stamp();
    persist();
    const login = allAccounts(db).find((x) => x.guardianId === g.id)!;
    recordAudit(login, "update", link.purpose === "invite" ? "Portal access (activated)" : "Password (reset)");
    const session: Session = { token: tokenFor(clinicId, login), user: userOf(login, clinicId) };
    return HttpResponse.json(session);
  }),

  // Forgot password (decisions 6, 19): 202 {} whether or not an account exists; counted first, so 429 says nothing either.
  http.post(url("/auth/password-reset"), async ({ request }) => {
    const parsed = PasswordResetInput.safeParse(await request.json());
    if (!parsed.success) return HttpResponse.json(parsed.error.issues, { status: 400 });
    const { login } = parsed.data;
    if (!hit(resetTexts, login, RESET_TEXTS_PER_HOUR)) return new HttpResponse("Too many reset texts for this number. Try again later.", { status: 429 });
    // Texts off (2026-12-21), as the API: nothing is texted, same answer. The forgot page points to the desk's QR code.
    if (!textsOn()) return HttpResponse.json({}, { status: 202 });
    for (const m of accountsByLogin(platform, login)) {
      if (!m.account.guardianId) continue; // parents only (decision 6): staff ask their Owner
      selectTenant(m.clinicId);
      const a = portalAccountOf(db, m.account.guardianId)!;
      const g = guardianOf(a.guardianId)!;
      if (!smsNumber(g.phone)) continue;
      // Audit #3, #21: past the clinic's daily ceiling, or a day after a number change, nothing is sent (still 202).
      if (resetHeld(linksSince("reset"), a.numberChangedAt ? new Date(a.numberChangedAt) : undefined, new Date())) continue;
      // As the API: at most 3 resets an hour per parent, and asking again within a minute of a live one texts nothing.
      if (linksSince("reset", a.guardianId, 3_600_000) >= RESET_TEXTS_PER_HOUR) continue;
      if (a.links.some((l) => l.purpose === "reset" && liveLink(l) && Date.parse(l.createdAt) > Date.now() - RESET_CODE.resendMs)) continue;
      withdrawTexts(g); // only the newest reset text matters
      newLink(a, "reset", true);
      logAccountText("password_reset", g, db.patients.find((p) => p.guardians.some((x) => x.id === g.id))!.id);
      recordAudit(m.account, "create", "Password reset (requested)");
    }
    persist();
    return HttpResponse.json({}, { status: 202 });
  }),

  // A texted code for the token the set-password page takes: one answer for wrong, expired, dead and unknown. The
  // address is counted first, so a blocked one can't use up a parent's tries.
  http.post(url("/auth/password-code"), async ({ request }) => {
    const parsed = ResetCodeInput.safeParse(await request.json());
    if (!parsed.success) return HttpResponse.json(parsed.error.issues, { status: 400 });
    const { login, code } = parsed.data;
    if (!hit(codeTries, ADDRESS, RESET_CODE_TRIES_PER_HOUR.address) || !hit(codeTries, login, RESET_CODE_TRIES_PER_HOUR.login)) {
      return new HttpResponse(RESET_CODE_LIMIT, { status: 429 });
    }
    for (const m of accountsByLogin(platform, login)) {
      if (!m.account.guardianId) continue;
      selectTenant(m.clinicId);
      const link = portalAccountOf(db, m.account.guardianId)!.links.findLast((l) => l.code && liveLink(l));
      if (!link) continue;
      if (link.code === code) {
        // Now an ordinary reset link, so the code works once.
        Object.assign(link, { code: undefined, codeTries: undefined, expiresAt: new Date(Date.now() + PORTAL_LINK_LIFETIME_MS.reset).toISOString() });
        persist();
        return HttpResponse.json({ token: link.token });
      }
      link.codeTries = (link.codeTries ?? 0) + 1;
      if (link.codeTries >= RESET_CODE.tries) link.cancelledAt = stamp();
      persist();
    }
    return new HttpResponse(RESET_CODE_WRONG, { status: 400 });
  }),

  // Prototype and demo deployments only (E6): the live links and codes the demo would have texted, newest first, at most 5.
  // Audit #23: only to signed-in staff with portal.manage, and only for a seeded demo clinic (every MSW clinic is one).
  http.get(url("/auth/demo-texts"), ({ request }) => {
    const session = sessionOf(request);
    // Signed out: the demo clinic's texts (invented families), so the sign-in page's demo help works. Signed in: staff
    // with portal.manage at a seeded demo clinic only (security review #23).
    if (session && (!rolesCan(session.roles, "portal.manage") || !DEMO_CLINIC_IDS.includes(currentClinicId()))) {
      return new HttpResponse("Not found", { status: 404 });
    }
    const texts = db.portalAccounts
      .flatMap((a) => a.links.filter(liveLink).map((l) => ({ a, l })))
      .sort((x, y) => y.l.createdAt.localeCompare(x.l.createdAt))
      .slice(0, 5)
      .map(({ a, l }) => ({ name: guardianOf(a.guardianId)?.fullName ?? "A parent", purpose: l.purpose, ...(l.code ? { link: FORGOT_PASSWORD_PATH, code: l.code } : { link: linkPath(l.token) }), expiresAt: l.expiresAt }));
    return HttpResponse.json(DemoTexts.parse({ texts }));
  }),
];
