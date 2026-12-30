import { http, HttpResponse, delay } from "msw";
import {
  AddChairInput,
  AddStaffInput,
  BranchInput,
  SavePrivacyNoticeInput,
  TIER_LIMITS,
  UpdateBrandingInput,
  UpdateClinicProfileInput,
  accountUsage,
  archiveProblem,
  brandColorProblem,
  canAddUnder,
  isStaffRole,
  limitMessage,
  LOGO_RULES,
  manilaMonth,
  limitTier,
  RECEIPT_RULES,
  ReceiptUploadInput,
  logoProblem,
  rolesCan,
  type AddStaffResult,
  type Appointment,
  type Branch,
  type ClinicAccount,
  type ClinicContext,
  type ClinicUsage,
  type StaffMember,
  clinicSupportView,
  TextTopUpInput,
  LETTERHEAD_IMAGE_RULES,
  STANDARD_LETTERHEAD,
  UpdateLetterheadInput,
  featureMessage,
  imageProblem,
  letterheadProblem,
  type LetterheadSettings,
  DUPLICATE_EMAIL_MESSAGE,
  duplicateNameMessage,
  sameClinicName,
  branchNameProblem,
  STAFF_PASSWORD_RESETS_PER_HOUR,
  STAFF_RESET_LIMIT_MESSAGE,
  passwordResetRecord,
  type ResetStaffPasswordResult,
  RenameChairInput,
  UpdateProcedureFeeInput,
  branchArchivedMessage,
  chairAddedRecord,
  chairArchiveProblem,
  chairArchivedMessage,
  chairArchivedRecord,
  chairNameProblem,
  chairRenamedRecord,
  feeChangedRecord,
  type Chair,
} from "@pedia/shared";
import { env } from "@/lib/env";
import { branchOf, recordAudit, sessionOf, usableBranchesOf } from "@/mocks/access";
import { deleteBlob, getBlob, putBlob } from "@/mocks/blob-store";
import { credentialOf, currentAccount, currentClinicId, db, persist, platform } from "@/mocks/db";
import { DEMO_PASSWORD, emailTaken, newPin, staffEmail, temporaryPassword } from "@/mocks/demo-accounts";
import { currentNotice, noticeView } from "@/mocks/privacy";
import { forgetStored, recordStored, storageRefused, textsOn, usageOf } from "@/mocks/allowances";
import { addClinicReceipt, addTopUpReceipt, findReceipt, imageResponse, readImageForm, textTopUpsView } from "@/mocks/receipts";
import { subscriptionOf, subscriptionView } from "@/mocks/subscriptions";
import { today } from "@/mocks/clock";

const url = (p: string) => `${env.apiUrl}${p}`;
const refuse = (status: 400 | 403 | 404 | 409 | 413 | 429, message: string) => new HttpResponse(message, { status });

/**
 * Decision 9 (staff password reset): resets per Owner login in the last hour, the API's RATE_LIMITS.staffReset. Every
 * attempt counts, refused ones too, as the API's rolling counter does. In memory: a reload forgets it (as signupHits).
 */
const resetHits = new Map<string, number[]>();
function resetAllowed(key: string, now = Date.now()): boolean {
  const hits = [...(resetHits.get(key) ?? []).filter((t) => t > now - 3_600_000), now];
  resetHits.set(key, hits);
  return hits.length <= STAFF_PASSWORD_RESETS_PER_HOUR;
}

/** Seeded logos are static files under public/demo; uploaded ones live in the blob store and are served below. */
const DEMO_LOGO = /^demo\//;
/** Where the app loads the logo from. `?v=` is the blob key, so each upload is a new URL and caches never go stale. */
const logoUrlOf = ({ logoRef }: ClinicAccount): string | null =>
  !logoRef ? null : DEMO_LOGO.test(logoRef) ? `/${logoRef}` : url(`/clinic/logo?v=${encodeURIComponent(logoRef)}`);

/** The clinic's letterhead without the blob key (D11): standard until the Owner customises. */
const letterheadView = (): LetterheadSettings => {
  if (!db.letterhead) return STANDARD_LETTERHEAD;
  const { imageRef: _, ...view } = db.letterhead;
  return view;
};
/**
 * Decisions #8–#10: open branches and active logins against the tier. `null` limit = unlimited. While a downgrade
 * waits, against the smaller plan (limitTier), the limit atLimit applies (bot report #19).
 */
const usage = (): ClinicUsage => {
  const u = usageOf(db, currentAccount(), manilaMonth(today()));
  const limits = TIER_LIMITS[limitTier(u.tier, subscriptionOf(currentClinicId())?.downgrade)];
  return { ...u, branches: { ...u.branches, limit: limits.branches }, staffLogins: { ...u.staffLogins, limit: limits.staffLogins } };
};

/** 409 with the limit's wording when one more would go over it. Only ever blocks the next one (decision #9). */
function atLimit(limit: "branches" | "staffLogins") {
  // B12 E13: while a downgrade waits, additions are checked against the smaller plan.
  const { tier: current } = currentAccount();
  const downgrade = subscriptionOf(currentClinicId())?.downgrade;
  const tier = limitTier(current, downgrade);
  return canAddUnder(tier, limit, accountUsage(db)[limit]) ? undefined : refuse(409, limitMessage(tier, limit, tier !== current ? downgrade?.on : undefined));
}


/** Still to happen at the branch: what archiving would strand. Today's arrived and in-chair visits count too. */
const UPCOMING: Appointment["status"][] = ["booked", "confirmed", "arrived", "in_chair"];
const upcomingAt = (branchId: string) =>
  db.appointments.filter((a) => a.branchId === branchId && UPCOMING.includes(a.status) && Date.parse(a.startsAt) >= Date.now()).length;
const upcomingInChair = (chairId: string) =>
  db.appointments.filter((a) => a.chairId === chairId && UPCOMING.includes(a.status) && Date.parse(a.startsAt) >= Date.now()).length;
/** Always with `archived`, as the API sends it; stored demo data from before the field has none. */
const chairView = (c: Chair): Chair => ({ ...c, archived: !!c.archived });

const findBranch = (id: unknown): Branch | undefined => db.branches.find((b) => b.id === id);
const findStaff = (id: unknown): StaffMember | undefined => db.staff.find((s) => s.id === id);

/**
 * API contract for the clinic account and its reference data (branches, staff, chairs, procedures), and the Owner's
 * settings: profile, branding, logo, branches and staff logins. Limits are checked here as well as in the UI.
 */
export const clinicHandlers = [
  // Everyone signed in, parents included (clinic.view): the name and hours every screen shows.
  http.get(url("/clinic"), async ({ request }) => {
    await delay(100);
    const session = sessionOf(request)!; // behind the access gate
    const account = currentAccount();
    const context: ClinicContext = { account, branches: usableBranchesOf(session), activeBranchId: branchOf(session).id, logoUrl: logoUrlOf(account), textsOn: textsOn() };
    return HttpResponse.json(context);
  }),

  http.get(url("/clinic/usage"), async () => {
    await delay(100);
    return HttpResponse.json(usage());
  }),

  // D12: what "Contact support" shows the Owner for this clinic's plan.
  http.get(url("/clinic/support"), async () => {
    await delay(100);
    const account = currentAccount();
    return HttpResponse.json(clinicSupportView(account.tier, platform.support, platform.supportContacts[account.id] ?? null));
  }),

  // Billing #31, S8: the Owner's own Primolar bill. Platform data, found by this account's id.
  http.get(url("/clinic/subscription"), async () => {
    await delay(100);
    return HttpResponse.json(subscriptionView(currentClinicId()));
  }),

  // B12 decisions 6, 21, 24: the Owner's receipt for the first unpaid month. One waits at a time; a rejected one can be
  // followed by a new one. Only the Owner (clinic.manage) and the operator see receipts.
  http.post(url("/clinic/subscription/receipts"), async ({ request }) => {
    const form = await readImageForm(request, ReceiptUploadInput, RECEIPT_RULES, true);
    if (form instanceof Response) return form;
    const refused = await addClinicReceipt(currentClinicId(), form.data.reference, form.file!);
    if (refused) return refuse(409, refused);
    return HttpResponse.json(subscriptionView(currentClinicId()), { status: 201 });
  }),

  // Feature 16 (revised): text top-ups, bought by QR like the month and confirmed by Primolar.
  http.get(url("/clinic/text-topups"), async () => {
    await delay(100);
    return HttpResponse.json(textTopUpsView(currentClinicId()));
  }),

  http.post(url("/clinic/text-topups/receipts"), async ({ request }) => {
    const form = await readImageForm(request, TextTopUpInput, RECEIPT_RULES, true);
    if (form instanceof Response) return form;
    const refused = await addTopUpReceipt(currentClinicId(), form.data.packs, form.data.reference, form.file!);
    if (refused) return refuse(409, refused);
    return HttpResponse.json(textTopUpsView(currentClinicId()), { status: 201 });
  }),

  http.get(url("/clinic/subscription/receipts/:id/image"), ({ params }) => {
    const receipt = findReceipt(params.id);
    // The Owner's own subscription and text top-up receipts (feature 16, revised); never a sign-up's.
    const mine = !!receipt && receipt.payer.kind !== "signup" && receipt.payer.clinicId === currentClinicId();
    return mine ? imageResponse(receipt.fileRef) : refuse(404, "Receipt not found");
  }),

  // Privacy #19, #22: the clinic's notice and privacy contact. Everyone signed in may read it; it is public anyway.
  http.get(url("/clinic/privacy-notice"), () => HttpResponse.json(noticeView(currentClinicId()))),

  // The Owner's edit makes a new version, so consents and acknowledgements stay tied to what was read (#20).
  http.put(url("/clinic/privacy-notice"), async ({ request }) => {
    const parsed = SavePrivacyNoticeInput.safeParse(await request.json());
    if (!parsed.success) return HttpResponse.json(parsed.error.issues, { status: 400 });
    const session = sessionOf(request)!;
    db.privacyNotices.push({ ...parsed.data, clinicId: currentClinicId(), version: currentNotice(db).version + 1, savedByName: session.name, at: new Date().toISOString() });
    persist();
    return HttpResponse.json(noticeView(currentClinicId()));
  }),

  http.put(url("/clinic"), async ({ request }) => {
    const parsed = UpdateClinicProfileInput.safeParse(await request.json());
    if (!parsed.success) return HttpResponse.json(parsed.error.issues, { status: 400 });
    // Audit #26, bot report #40: another clinic's name or contact email, or a waiting sign-up's, is refused in sign-up's words.
    const taken = [
      ...platform.accounts.filter((a) => a.id !== currentClinicId()),
      ...platform.signups.filter((s) => s.status === "waiting").map((s) => s.account),
    ];
    if (taken.some((a) => sameClinicName(a.name, parsed.data.name))) return refuse(409, duplicateNameMessage(parsed.data.name));
    const email = parsed.data.contactEmail.trim().toLowerCase();
    if (taken.some((a) => a.contactEmail.toLowerCase() === email)) return refuse(409, DUPLICATE_EMAIL_MESSAGE);
    const account = Object.assign(currentAccount(), parsed.data);
    persist();
    return HttpResponse.json(account);
  }),

  // Refuses only a malformed colour code: a light colour is darkened for buttons, not refused (decision #29). The font is on every plan (billing #8).
  http.put(url("/clinic/branding"), async ({ request }) => {
    const parsed = UpdateBrandingInput.safeParse(await request.json());
    if (!parsed.success) return HttpResponse.json(parsed.error.issues, { status: 400 });
    const { brandColor, headingFont } = parsed.data;
    const problem = brandColorProblem(brandColor);
    if (problem) return refuse(400, problem);
    const account = currentAccount();
    account.brandColor = brandColor;
    if (headingFont) account.headingFont = headingFont;
    else delete account.headingFont;
    persist();
    return HttpResponse.json(account);
  }),

  // The uploaded logo. Served with a CSP that runs nothing: an SVG opened on its own would otherwise run script in the
  // app's origin. The app only ever shows it through <img>, where SVG script never runs.
  http.get(url("/clinic/logo"), async () => {
    const ref = currentAccount().logoRef;
    const blob = ref && !DEMO_LOGO.test(ref) ? await getBlob(ref) : undefined;
    if (!blob) return refuse(404, "This clinic has no uploaded logo");
    return new HttpResponse(blob, {
      headers: { "Content-Type": blob.type, "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; sandbox", "X-Content-Type-Options": "nosniff" },
    });
  }),

  // multipart/form-data with `file`: PNG, JPG or SVG up to 1 MB (decision #28). Stored like clinical photos.
  http.put(url("/clinic/logo"), async ({ request }) => {
    const file = (await request.formData()).get("file");
    if (!(file instanceof Blob)) return refuse(400, "Attach the logo file");
    const problem = logoProblem(file);
    if (problem) return refuse(file.size > LOGO_RULES.maxBytes ? 413 : 400, problem);
    const account = currentAccount();
    const full = storageRefused(db, account, file.size); // B12 decision 1: refused before storing
    if (full) return refuse(409, full);
    const old = account.logoRef;
    const key = `logo_${currentClinicId()}_${crypto.randomUUID()}`;
    await putBlob(key, file);
    recordStored(db, key, "branding", file.size);
    forgetStored(db, old);
    account.logoRef = key;
    persist();
    if (old && !DEMO_LOGO.test(old)) await deleteBlob(old);
    return HttpResponse.json(account);
  }),

  // D11: a custom letterhead on Clinic and Pro. Every staff member reads it (documents); the Owner changes it.
  http.get(url("/clinic/letterhead"), () => HttpResponse.json(letterheadView())),

  http.put(url("/clinic/letterhead"), async ({ request }) => {
    const parsed = UpdateLetterheadInput.safeParse(await request.json());
    if (!parsed.success) return HttpResponse.json(parsed.error.issues, { status: 400 });
    const refused = letterheadProblem(currentAccount().tier, parsed.data);
    if (refused) return refuse(409, refused);
    const current = db.letterhead;
    if (parsed.data.mode === "image" && !current?.imageRef) return refuse(400, "Upload the letterhead image first");
    db.letterhead = { ...parsed.data, imageUpdatedAt: current?.imageUpdatedAt ?? null, imageRef: current?.imageRef };
    persist();
    return HttpResponse.json(letterheadView());
  }),

  http.get(url("/clinic/letterhead/image"), async () => {
    const ref = db.letterhead?.imageRef;
    const blob = ref ? await getBlob(ref) : undefined;
    return blob ? new HttpResponse(blob, { headers: { "Content-Type": blob.type, "X-Content-Type-Options": "nosniff" } }) : refuse(404, "This clinic has no letterhead image");
  }),

  // multipart/form-data with `file`: PNG or JPG up to 2 MB (decision 24). Counts toward storage like the logo.
  http.put(url("/clinic/letterhead/image"), async ({ request }) => {
    const account = currentAccount();
    if (!TIER_LIMITS[account.tier].customLetterhead) return refuse(409, featureMessage(account.tier, "customLetterhead"));
    const file = (await request.formData()).get("file");
    if (!(file instanceof File)) return refuse(400, "Attach the letterhead image");
    const problem = imageProblem(LETTERHEAD_IMAGE_RULES, file);
    if (problem) return refuse(file.size > LETTERHEAD_IMAGE_RULES.maxBytes && LETTERHEAD_IMAGE_RULES.types.includes(file.type) ? 413 : 400, problem);
    const full = storageRefused(db, account, file.size);
    if (full) return refuse(409, full);
    const old = db.letterhead?.imageRef;
    const key = `letterhead_${currentClinicId()}_${crypto.randomUUID()}`;
    await putBlob(key, file);
    recordStored(db, key, "branding", file.size);
    forgetStored(db, old);
    db.letterhead = { ...(db.letterhead ?? STANDARD_LETTERHEAD), mode: "image", imageRef: key, imageUpdatedAt: new Date().toISOString() };
    persist();
    if (old) await deleteBlob(old);
    return HttpResponse.json(letterheadView());
  }),

  // Allowed on any plan (decision 22): back to the standard header if the image was in use.
  http.delete(url("/clinic/letterhead/image"), async () => {
    const old = db.letterhead?.imageRef;
    if (db.letterhead) db.letterhead = { ...db.letterhead, mode: db.letterhead.mode === "image" ? "standard" : db.letterhead.mode, imageRef: undefined, imageUpdatedAt: null };
    forgetStored(db, old);
    persist();
    if (old) await deleteBlob(old);
    return HttpResponse.json(letterheadView());
  }),

  // Back to no logo: the name in the heading font (decision #31). A seeded demo logo is just unlinked.
  http.delete(url("/clinic/logo"), async () => {
    const account = currentAccount();
    const old = account.logoRef;
    delete account.logoRef;
    forgetStored(db, old);
    persist();
    if (old && !DEMO_LOGO.test(old)) await deleteBlob(old);
    return HttpResponse.json(account);
  }),

  // Every branch, archived ones too (decision #22: their history stays). /clinic lists only the usable ones.
  http.get(url("/branches"), async () => {
    await delay(100);
    return HttpResponse.json(db.branches);
  }),

  http.post(url("/branches"), async ({ request }) => {
    const full = atLimit("branches");
    if (full) return full;
    const parsed = BranchInput.safeParse(await request.json());
    if (!parsed.success) return HttpResponse.json(parsed.error.issues, { status: 400 });
    const taken = branchNameProblem(parsed.data.name, db.branches);
    if (taken) return refuse(409, taken);
    const branch: Branch = { ...parsed.data, id: `branch_${crypto.randomUUID()}`, clinicId: currentClinicId(), archived: false };
    db.branches.push(branch);
    // As a new clinic's first branch: "Chair 1", so the branch can be booked at straight away.
    db.chairs.push({ id: `chair_${crypto.randomUUID()}`, clinicId: currentClinicId(), branchId: branch.id, name: "Chair 1" });
    persist();
    return HttpResponse.json(branch, { status: 201 });
  }),

  http.put(url("/branches/:id"), async ({ params, request }) => {
    const branch = findBranch(params.id);
    if (!branch) return refuse(404, "Branch not found");
    const parsed = BranchInput.safeParse(await request.json());
    if (!parsed.success) return HttpResponse.json(parsed.error.issues, { status: 400 });
    const taken = branchNameProblem(parsed.data.name, db.branches, branch.id);
    if (taken) return refuse(409, taken);
    Object.assign(branch, parsed.data);
    persist();
    return HttpResponse.json(branch);
  }),

  // Archive, never delete (decision #22). Frees a branch slot (decision #10).
  http.post(url("/branches/:id/archive"), async ({ params }) => {
    const branch = findBranch(params.id);
    if (!branch) return refuse(404, "Branch not found");
    if (branch.archived) return HttpResponse.json(branch);
    const problem = archiveProblem(branch, { branches: db.branches, staff: db.staff, upcoming: upcomingAt(branch.id) });
    if (problem) return refuse(409, problem);
    branch.archived = true;
    persist();
    return HttpResponse.json(branch);
  }),

  http.post(url("/branches/:id/reopen"), async ({ params }) => {
    const branch = findBranch(params.id);
    if (!branch) return refuse(404, "Branch not found");
    if (!branch.archived) return HttpResponse.json(branch);
    const full = atLimit("branches");
    if (full) return full;
    const taken = branchNameProblem(branch.name, db.branches, branch.id);
    if (taken) return refuse(409, taken);
    branch.archived = false;
    persist();
    return HttpResponse.json(branch);
  }),

  // Deactivated ones too: their names stay on what they recorded (decision #23). Sign-in emails are the Owner's to see,
  // and who was deactivated is staff business: parents get names, roles and licences only.
  http.get(url("/staff"), async ({ request }) => {
    await delay(100);
    const { role, roles } = sessionOf(request)!;
    const owner = rolesCan(roles, "clinic.manage");
    const staffSide = isStaffRole(role);
    return HttpResponse.json(
      db.staff.map(({ email, deactivatedAt, ...s }) => ({ ...s, ...(owner && email ? { email } : {}), ...(staffSide && deactivatedAt ? { deactivatedAt } : {}) })),
    );
  }),

  // Decision #21: the login, with a temporary password and PIN returned this once. The limit is checked first, so a
  // full account says so whatever was typed.
  http.post(url("/staff"), async ({ request }) => {
    const full = atLimit("staffLogins");
    if (full) return full;
    const parsed = AddStaffInput.safeParse(await request.json());
    if (!parsed.success) return HttpResponse.json(parsed.error.issues, { status: 400 });
    const { email, alsoRoles, licenseNo, ...input } = parsed.data;
    if (emailTaken(db, email)) return refuse(409, `${email} already signs in to ${currentAccount().name}`);
    if (!input.branchIds.every((id) => findBranch(id) && !findBranch(id)!.archived)) return refuse(400, "Choose branches that are open");
    const second = alsoRoles?.filter((r) => r !== input.role);
    const staff: StaffMember = {
      ...input,
      id: `staff_${crypto.randomUUID()}`,
      clinicId: currentClinicId(),
      email,
      ...(second?.length ? { alsoRoles: second } : {}),
      ...(licenseNo ? { licenseNo } : {}),
    };
    const result: AddStaffResult = { staff, temporaryPassword: temporaryPassword(), pin: newPin() };
    db.staff.push(staff);
    db.staffCredentials.push({ clinicId: staff.clinicId, staffId: staff.id, password: result.temporaryPassword, mustChange: true });
    db.staffPins.push({ clinicId: staff.clinicId, staffId: staff.id, pin: result.pin, failedAt: [] });
    persist();
    return HttpResponse.json(result, { status: 201 });
  }),

  // Decision #23: no sign-in from now on (their live session ends on its next request), name kept. Never the Owner
  // (#13: only the operator transfers ownership) and never yourself.
  http.post(url("/staff/:id/deactivate"), async ({ params, request }) => {
    const staff = findStaff(params.id);
    if (!staff) return refuse(404, "Staff member not found");
    if (staff.isOwner) return refuse(400, "The Owner's login can't be deactivated. Contact Primolar to transfer ownership first.");
    if (staff.id === sessionOf(request)!.staffId) return refuse(400, "You can't deactivate your own login");
    staff.deactivatedAt ??= new Date().toISOString();
    persist();
    return HttpResponse.json(staff);
  }),

  http.post(url("/staff/:id/reactivate"), async ({ params }) => {
    const staff = findStaff(params.id);
    if (!staff) return refuse(404, "Staff member not found");
    if (!staff.deactivatedAt) return HttpResponse.json(staff);
    const email = staffEmail(staff);
    if (emailTaken(db, email, staff.id)) return refuse(409, `${email} is now another login's email. Reactivating would give two logins one email.`);
    const full = atLimit("staffLogins");
    if (full) return full;
    delete staff.deactivatedAt;
    persist();
    return HttpResponse.json(staff);
  }),

  // The Owner's reset (decisions.md: feature-staff-password-reset): a new temporary password, returned this once; the
  // login chooses its own at its next sign-in, and its PIN is untouched. The API's order of checks. The mock's tokens
  // can't be revoked, so "signed out everywhere" is the gate's "Choose your own password" on the old session's next
  // request (the API deletes its sessions too).
  http.post(url("/staff/:id/reset-password"), async ({ params, request }) => {
    const session = sessionOf(request)!;
    if (!resetAllowed(`${currentClinicId()}:${session.id}`)) return refuse(429, STAFF_RESET_LIMIT_MESSAGE);
    const staff = findStaff(params.id);
    if (!staff) return refuse(404, "Staff member not found");
    if (staff.id === session.staffId) return refuse(400, "You can't reset your own password.");
    if (staff.deactivatedAt) return refuse(409, `${staff.fullName}'s login is deactivated. Reactivate it first.`);
    // Seeded demo logins keep the password the sign-in page shows (as /auth/password); only logins the Owner added have their own.
    const own = credentialOf(db, staff.id);
    if (!own) return refuse(403, `Demo logins keep the demo password (${DEMO_PASSWORD})`);
    const result: ResetStaffPasswordResult = { staff: { ...staff, email: staffEmail(staff) }, temporaryPassword: temporaryPassword() };
    Object.assign(own, { password: result.temporaryPassword, mustChange: true });
    recordAudit(session, "update", passwordResetRecord(staff.fullName));
    persist();
    return HttpResponse.json(result);
  }),

  http.get(url("/chairs"), async () => {
    await delay(100);
    return HttpResponse.json(db.chairs.map(chairView));
  }),

  // The Owner's chairs and fees (feature-chairs-and-fees): same checks, order and words as the API's CatalogService.
  http.post(url("/chairs"), async ({ request }) => {
    const parsed = AddChairInput.safeParse(await request.json());
    if (!parsed.success) return HttpResponse.json(parsed.error.issues, { status: 400 });
    const { branchId, name } = parsed.data;
    const branch = findBranch(branchId);
    if (!branch) return refuse(404, "Branch not found");
    if (branch.archived) return refuse(409, branchArchivedMessage(branch.name));
    const taken = chairNameProblem(name, branch.name, db.chairs.filter((c) => c.branchId === branchId));
    if (taken) return refuse(409, taken);
    const chair: Chair = { id: `chair_${crypto.randomUUID()}`, clinicId: currentClinicId(), branchId, name, archived: false };
    db.chairs.push(chair);
    recordAudit(sessionOf(request)!, "create", chairAddedRecord(name, branch.name));
    persist();
    return HttpResponse.json(chair, { status: 201 });
  }),

  http.put(url("/chairs/:id"), async ({ params, request }) => {
    const chair = db.chairs.find((c) => c.id === params.id);
    if (!chair) return refuse(404, "Chair not found");
    const parsed = RenameChairInput.safeParse(await request.json());
    if (!parsed.success) return HttpResponse.json(parsed.error.issues, { status: 400 });
    const { name } = parsed.data;
    const branch = findBranch(chair.branchId)!;
    if (branch.archived) return refuse(409, branchArchivedMessage(branch.name));
    if (chair.archived) return refuse(409, chairArchivedMessage(chair.name));
    if (name === chair.name) return HttpResponse.json(chairView(chair));
    const taken = chairNameProblem(name, branch.name, db.chairs.filter((c) => c.branchId === branch.id), chair.id);
    if (taken) return refuse(409, taken);
    recordAudit(sessionOf(request)!, "update", chairRenamedRecord(chair.name, name, branch.name));
    chair.name = name;
    persist();
    return HttpResponse.json(chairView(chair));
  }),

  http.post(url("/chairs/:id/archive"), async ({ params, request }) => {
    const chair = db.chairs.find((c) => c.id === params.id);
    if (!chair) return refuse(404, "Chair not found");
    if (chair.archived) return HttpResponse.json(chair);
    const branch = findBranch(chair.branchId)!;
    if (branch.archived) return refuse(409, branchArchivedMessage(branch.name));
    const problem = chairArchiveProblem(chair, branch.name, { chairs: db.chairs.filter((c) => c.branchId === branch.id), upcoming: upcomingInChair(chair.id) });
    if (problem) return refuse(409, problem);
    chair.archived = true;
    recordAudit(sessionOf(request)!, "update", chairArchivedRecord(chair.name, branch.name));
    persist();
    return HttpResponse.json(chair);
  }),

  http.put(url("/procedures/:code/fee"), async ({ params, request }) => {
    const procedure = db.procedures.find((p) => p.code === params.code);
    if (!procedure) return refuse(404, "Procedure not found");
    const parsed = UpdateProcedureFeeInput.safeParse(await request.json());
    if (!parsed.success) return HttpResponse.json(parsed.error.issues, { status: 400 });
    const { fee } = parsed.data;
    if (fee === procedure.fee) return HttpResponse.json(procedure);
    recordAudit(sessionOf(request)!, "update", feeChangedRecord(procedure, fee));
    procedure.fee = fee;
    persist();
    return HttpResponse.json(procedure);
  }),

  http.get(url("/procedures"), async () => {
    await delay(100);
    return HttpResponse.json(db.procedures);
  }),
];
