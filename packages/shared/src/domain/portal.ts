import type { LoggedMessageKind } from "../schemas/message";
import { FAILURE, smsNumber } from "./sending";

/** Decisions 5 and 6: how long a link works, from when it was made (a texted reset is a code: RESET_CODE). Data, not `if` statements. */
export const PORTAL_LINK_LIFETIME_MS = { invite: 72 * 60 * 60_000, reset: 30 * 60_000 } as const;
export type PortalLinkPurpose = keyof typeof PORTAL_LINK_LIFETIME_MS;
/** Decision 19: reset texts per number (or email) per hour. */
export const RESET_TEXTS_PER_HOUR = 3;
/** Where the link sat in a logged invite text (none is made since 2026-12-30). A waiting one still gets its real link only from the sender (B11 E5). */
export const LINK_MARK = "[link]";
/** Where a texted reset's code sits in the logged text. The real code is put in only by the sender. */
export const CODE_MARK = "[code]";
/** A texted reset's code: how long it works, the wrong try that kills it, how soon a new one can be asked for. */
export const RESET_CODE = { lifetimeMs: 10 * 60_000, tries: 5, resendMs: 60_000 } as const;
/** Code tries in a rolling hour: per sign-in value (across resends), and per address (across many sign-in values). */
export const RESET_CODE_TRIES_PER_HOUR = { login: 10, address: 60 } as const;
/** One answer for wrong, expired, dead and unknown. */
export const RESET_CODE_WRONG = `That code isn't right, or it has expired. Check the text and try again. After ${RESET_CODE.tries} wrong tries you'll need a new code.`;
export const RESET_CODE_LIMIT = "Too many codes tried. Try again in an hour, or ask your clinic's front desk to show you a reset QR code.";
export const FORGOT_PASSWORD_PATH = "/forgot-password";
/** The web page a link opens; the token rides in the fragment, which no server log sees (E1). */
export const SET_PASSWORD_PATH = "/set-password";
export const linkPath = (token: string) => `${SET_PASSWORD_PATH}#t=${token}`;

/**
 * What a sign-in box holds, in the one form every side compares (decision 4, E3): a Philippine mobile as `smsNumber`
 * gives it (639XXXXXXXXX), an email lowercased. Undefined for anything else.
 */
export function loginIdOf(raw: string): { kind: "phone" | "email"; value: string } | undefined {
  const s = raw.trim();
  if (s.includes("@")) return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s) ? { kind: "email", value: s.toLowerCase() } : undefined;
  const phone = smsNumber(s);
  return phone ? { kind: "phone", value: phone } : undefined;
}

/** "0917 ••• 4567": enough for a parent to recognise their number, too little to learn someone else's. */
export function maskedNumber(phone: string | undefined): string {
  const n = smsNumber(phone);
  return n ? `0${n.slice(2, 5)} ••• ${n.slice(-4)}` : "your number";
}

/**
 * A texted reset (E4): not a clinic template but fixed words, what the text is for first. It carries a 6-digit code,
 * never a link: Smart drops a text that holds one. (Invites are handed over as a QR code or a copied link, never texted.)
 */
export const resetText = (clinicName: string, code = CODE_MARK) =>
  `Password reset from ${clinicName}. Your code is ${code}. It works for 10 minutes. If you did not ask, ignore this text.`;

/** Audit #21: to the old number when a parent's sign-in number changes. No link, so nothing to take over. */
export const numberChangedText = (clinicName: string) =>
  `Sign-in number changed: your Primolar number for ${clinicName} was changed. If this was not you, call the clinic.`;

/** Fixed-word texts about a parent's portal account: sent at any hour, and never deciding a child's "no contact". `portal_invite`: old rows only. */
export const ACCOUNT_TEXT_KINDS = ["portal_invite", "password_reset", "sign_in_changed"] as const;
export const isAccountText = (kind: string | undefined) => (ACCOUNT_TEXT_KINDS as readonly string[]).includes(kind ?? "");

/**
 * Text-abuse limits (2026-11-27): the account texts a clinic never pays for, because a parent or a stranger asks for
 * them (audit #3: a stranger asking for resets must not use up the clinic's month). They never count toward the month's
 * texts, are never refused for it, and pass the platform's daily cap. An invite text was sent by the clinic's staff, so
 * those in the log (none is made since 2026-12-30) count like a template text.
 */
export const FREE_TEXT_KINDS = ["password_reset", "sign_in_changed"] as const;
export const isFreeText = (kind: string | undefined) => (FREE_TEXT_KINDS as readonly string[]).includes(kind ?? "");

/**
 * Text-abuse limits, rollout: invite texts (old rows only since 2026-12-30) count toward a clinic's month from this Manila month on, so invites clinics sent
 * while onboarding before the change never use up the month they were sent in.
 */
export const INVITES_COUNT_FROM = "2026-12";
/** The kinds a Manila month ("yyyy-MM") never counts nor refuses: the free texts, and invites before INVITES_COUNT_FROM. */
export const uncountedKinds = (month: string): readonly LoggedMessageKind[] =>
  month < INVITES_COUNT_FROM ? [...FREE_TEXT_KINDS, "portal_invite"] : FREE_TEXT_KINDS;

const DAY_MS = 24 * 60 * 60_000;
/**
 * Audit #3, #4, #21: what keeps account texts (never refused, never counted) from being a free bulk-SMS service. Rolling
 * 24 hours. Data, not `if` statements.
 * - `invitesPerGuardian`, `invitesPerClinic`: invite links made by staff; past them the invite is refused (429, `inviteLimitMessage`).
 * - `resetsPerClinic`: reset texts a clinic's parents may be sent; past it a request still answers 202 and sends nothing.
 * - `resetHoldAfterNumberChangeMs`: no reset text for a login whose number changed this recently (202, nothing sent).
 */
export const ACCOUNT_TEXT_LIMITS = {
  windowMs: DAY_MS,
  invitesPerGuardian: 3,
  invitesPerClinic: 200,
  resetsPerClinic: 30,
  resetHoldAfterNumberChangeMs: DAY_MS,
} as const;

/** The 429 staff see past an invite limit, in plain words. */
export const inviteLimitMessage = (scope: "guardian" | "clinic", guardianName?: string) =>
  scope === "guardian"
    ? `${guardianName ?? "This parent"} has had ${ACCOUNT_TEXT_LIMITS.invitesPerGuardian} portal invites in the last day. Try again tomorrow.`
    : `Your clinic has made ${ACCOUNT_TEXT_LIMITS.invitesPerClinic} portal invites in the last day. Try again tomorrow.`;

/** Which invite limit one more invite would pass, given the last day's counts; undefined when it may go. */
export function inviteLimitReached(sentToGuardian: number, sentByClinic: number): "guardian" | "clinic" | undefined {
  if (sentToGuardian >= ACCOUNT_TEXT_LIMITS.invitesPerGuardian) return "guardian";
  if (sentByClinic >= ACCOUNT_TEXT_LIMITS.invitesPerClinic) return "clinic";
  return undefined;
}

/** Why a reset text is held back (still 202, nothing sent), or undefined when it may go. */
export function resetHeld(resetsByClinic: number, numberChangedAt: Date | undefined, now: Date): "clinic_ceiling" | "number_changed" | undefined {
  if (numberChangedAt && now.getTime() - numberChangedAt.getTime() < ACCOUNT_TEXT_LIMITS.resetHoldAfterNumberChangeMs) return "number_changed";
  if (resetsByClinic >= ACCOUNT_TEXT_LIMITS.resetsPerClinic) return "clinic_ceiling";
  return undefined;
}

/**
 * The 409 for an invite asked for by text (2026-12-30): Smart drops a text that holds a link, so staff show a QR code or
 * copy the link. Only a page opened before the change still asks; it shows these words.
 */
export const INVITE_QR_ONLY = "Invites aren't sent by text anymore. Refresh this page, then show the parent the QR code or copy the link.";
/** POST …/portal-reset: a reset QR is only for a parent who already uses the portal. */
export const resetNeedsActive = (name: string) => `${name} doesn't use the portal yet. Invite them instead.`;
/** POST …/portal-reset past the clinic's daily reset ceiling (shared with texted resets). */
export const RESET_LIMIT_MESSAGE = `Your clinic has made ${ACCOUNT_TEXT_LIMITS.resetsPerClinic} password resets in the last day. Try again tomorrow.`;

/**
 * Texts off (2026-12-21): what the clinic phone's camera opens as a ready text (SMSTO), for a text that failed because
 * texts are off. Never for an invite or a reset: their texts carry a secret link or code.
 */
export function clinicPhoneText(m: { kind: string; to: string; body: string; status: string; failureReason?: string }): string | undefined {
  if (m.status !== "failed" || m.failureReason !== FAILURE.textsOff || m.kind === "portal_invite" || m.kind === "password_reset") return undefined;
  const n = smsNumber(m.to);
  return n ? `SMSTO:+${n}:${m.body}` : undefined;
}
