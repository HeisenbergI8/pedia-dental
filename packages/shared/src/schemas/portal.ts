import { z } from "zod";
import { ClinicScoped, Id, IsoDateTime } from "./common";
import { LoginId, NewPassword } from "./auth";

/** No row = not_invited. `off`: staff turned it off; they can invite again (B11 decision 18). */
export const PortalState = z.enum(["not_invited", "invited", "active", "off"]);
export type PortalState = z.infer<typeof PortalState>;

/** One guardian's portal access on GET /patients/:id/portal-access (decision 17). Staff with portal.manage only. */
export const PortalAccess = z.object({
  guardianId: Id,
  state: PortalState,
  invitedAt: IsoDateTime.optional(), // the latest invite
  inviteExpiresAt: IsoDateTime.optional(), // invited only: past it, the card says "Invite expired" and offers Resend
  activatedAt: IsoDateTime.optional(),
  turnedOffAt: IsoDateTime.optional(),
  /** Why Invite can't work now, in staff words ("Add a mobile number…", "0917 ••• 4567 already signs in as …"). */
  blocked: z.string().optional(),
});
export type PortalAccess = z.infer<typeof PortalAccess>;

/**
 * How staff ask for an invite. `qr`: a link shown on staff's screen as a QR code and a link to copy, for a parent at the
 * desk or over chat. `text` is only an old page's request (2026-12-30: a texted link doesn't reach Smart), refused with
 * INVITE_QR_ONLY.
 */
export const InviteDelivery = z.enum(["text", "qr"]);
export type InviteDelivery = z.infer<typeof InviteDelivery>;
/** The request body. No body, or no delivery (an older page), reads as `text`; `null` or anything else that isn't this object is a 400. */
export const PortalInviteInput = z.object({ delivery: InviteDelivery.default("text") }).default({ delivery: "text" });
export type PortalInviteInput = z.infer<typeof PortalInviteInput>;

/** POST …/portal-invite: the guardian's access and the link itself. Shown once: only its hash is kept. */
export const PortalInvite = PortalAccess.extend({ link: z.string().url() });
export type PortalInvite = z.infer<typeof PortalInvite>;

/** POST …/portal-reset (texts off, 2026-12-21): a reset link shown once at the desk, as a QR code and a link to copy. */
export const PortalResetLink = z.object({ link: z.string().url(), expiresAt: IsoDateTime });
export type PortalResetLink = z.infer<typeof PortalResetLink>;

/** The token from the link's fragment: 24 random bytes, base64url (32 characters). */
const Token = z.string().regex(/^[\w-]{32}$/, "This link isn't complete. Scan the QR code again, or open the whole link you were sent.");
export const PasswordLinkInput = z.object({ token: Token });
export type PasswordLinkInput = z.infer<typeof PasswordLinkInput>;

/** POST /auth/password-link: what a working link is for. Nothing about the family beyond the parent's own name. */
export const PasswordLink = z.object({
  purpose: z.enum(["invite", "reset"]),
  name: z.string(), // the guardian's full name
  clinicName: z.string(),
  login: z.string(), // maskedNumber: how they will sign in
});
export type PasswordLink = z.infer<typeof PasswordLink>;

export const SetPasswordInput = PasswordLinkInput.extend({ password: NewPassword });
export type SetPasswordInput = z.infer<typeof SetPasswordInput>;

/** POST /auth/password-reset (decision 19): the answer is the same whether or not an account exists. */
export const PasswordResetInput = z.object({ login: LoginId });
export type PasswordResetInput = z.infer<typeof PasswordResetInput>;

/** POST /auth/password-code: a texted code for the token the set-password page takes. "482 913" pastes fine. */
export const ResetCodeInput = PasswordResetInput.extend({
  code: z.string().transform((s) => s.replace(/\D/g, "")).pipe(z.string().regex(/^\d{6}$/, "Enter the 6-digit code from the text")),
});
export type ResetCodeInput = z.infer<typeof ResetCodeInput>;
export const ResetCodeResult = z.object({ token: Token });
export type ResetCodeResult = z.infer<typeof ResetCodeResult>;

/**
 * The mock's stored record per guardian (E7), like StaffCredential: never served. `email` is the sign-in email chosen
 * when the account opened (the guardian's, when no other login has it; a seeded parent's demo address). The mobile
 * sign-in is read live from the guardian, so it follows a number change (decision 15). The prototype keeps the password
 * and the link tokens as typed (CONVENTIONS → deferrals); the API keeps an argon2id hash and only a token's SHA-256.
 */
export const PortalLinkRecord = z.object({
  token: z.string(),
  purpose: z.enum(["invite", "reset"]),
  createdAt: IsoDateTime,
  expiresAt: IsoDateTime,
  usedAt: IsoDateTime.optional(),
  cancelledAt: IsoDateTime.optional(),
  code: z.string().optional(), // a texted reset's code, until it is exchanged for the token
  codeTries: z.number().int().optional(), // its wrong tries
});
export type PortalLinkRecord = z.infer<typeof PortalLinkRecord>;
export const PortalAccount = ClinicScoped.extend({
  guardianId: Id,
  state: PortalState.exclude(["not_invited"]),
  invitedAt: IsoDateTime.optional(),
  invitedBy: z.string().optional(),
  activatedAt: IsoDateTime.optional(),
  turnedOffAt: IsoDateTime.optional(),
  numberChangedAt: IsoDateTime.optional(), // audit #21: an active parent's sign-in number last changed; resets wait a day
  email: z.string().optional(),
  password: z.string().optional(), // none: a seeded parent, on the demo password (decision 13)
  links: z.array(PortalLinkRecord),
});
export type PortalAccount = z.infer<typeof PortalAccount>;

/** Prototype and demo deployments only (E6): parents' invite links, and the links and codes for new passwords. Never served elsewhere. A row with a `code` has the forgot-password page as its `link`. */
export const DemoTexts = z.object({
  texts: z.array(z.object({ name: z.string(), purpose: z.enum(["invite", "reset"]), link: z.string(), code: z.string().optional(), expiresAt: IsoDateTime })),
});
export type DemoTexts = z.infer<typeof DemoTexts>;
