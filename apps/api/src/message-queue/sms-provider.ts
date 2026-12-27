/** One text, as the provider takes it. `messageId` is ours: logged, never sent. */
export type SmsSend = { messageId: string; number: string; body: string };
/** What the provider took: its reference, and the parts it billed. */
export type SmsReceipt = { providerRef: string; segments: number };

/** Real contractions only, so a name such as Van't Hoff isn't rewritten. Order matters: the odd ones come first. */
const CONTRACTIONS: [RegExp, string][] = [
  [/\bwon't\b/gi, "will not"],
  [/\bcan't\b/gi, "cannot"],
  [/\blet's\b/gi, "let us"],
  [/\b(is|are|was|were|do|does|did|has|have|had|could|would|should|must|need)n't\b/gi, "$1 not"],
  [/\b(I)'m\b/gi, "$1 am"],
  [/\b(I|you|he|she|it|we|they|that|there|who)'ll\b/gi, "$1 will"],
  [/\b(I|you|he|she|it|we|they|who)'d\b/gi, "$1 would"],
  [/\b(you|we|they|who)'re\b/gi, "$1 are"],
  [/\b(I|you|we|they|who)'ve\b/gi, "$1 have"],
  [/\b(it|he|she|that|there|who|what)'s(?= (?:been|got)\b)/gi, "$1 has"],
  [/\b(it|he|she|that|there|here|who|what|where)'s\b/gi, "$1 is"],
];

/** `words` in the case of `found`: "Won't" gives "Will not", "WON'T" gives "WILL NOT". */
function inCaseOf(found: string, words: string): string {
  if (/'[A-Z]/.test(found)) return words.toUpperCase();
  return found.charAt(0) + words.slice(1);
}

/**
 * Semaphore turns ' into &#039; and the text then never arrives, though it says "Sent" (tried on a Smart number,
 * 2026-12-27: "wasn't" was lost, "was not" arrived). & " < > are encoded the same way in HTML, so they go too.
 */
function withoutEncodedCharacters(body: string): string {
  let text = body.replace(/[‘’`´ʼ′＇]/g, "'");
  for (const [contraction, words] of CONTRACTIONS)
    text = text.replace(contraction, (found, subject: string | number) =>
      inCaseOf(found, words.replace("$1", typeof subject === "string" ? subject : "")));
  return text
    .replace(/(\S)?\s*&\s*/g, (_, before?: string) => (before ? `${before} and ` : "and "))
    .replace(/\s*>\s*(?=\d)/g, " over ")
    .replace(/\s*<\s*(?=\d)/g, " under ")
    .replace(/['"“”″<>]/g, "");
}

/**
 * The words as they go out: no character Semaphore encodes, and the sender name first ("PRIMOLAR: ..."), since Smart
 * silently drops a text that doesn't start with it (Semaphore support, 2026-12-27). Done at send time, so it covers
 * names and wording clinics edited; counted as billed parts.
 */
export function outgoingText(body: string, senderName: string | undefined): string {
  const text = withoutEncodedCharacters(body);
  return !senderName || text.startsWith(`${senderName}:`) ? text : `${senderName}: ${text}`;
}

/** Semaphore, or the log driver until an API key is set (decision 11, E11). Picked once, at startup. */
export interface SmsProvider {
  readonly name: "log" | "semaphore";
  send(sms: SmsSend): Promise<SmsReceipt>;
}
export const SMS_PROVIDER = Symbol("SMS_PROVIDER");

/** The provider refused this text for good (a bad number). No retry; the text shows "refused". */
export class SmsRejected extends Error {
  override name = "SmsRejected";
}
/** The provider definitely didn't take it (down, rate-limited, refused our key). Retried. */
export class SmsUnavailable extends Error {
  override name = "SmsUnavailable";
}
/** It may have been taken (a timeout, a dropped connection, a 500). Never sent again (E3). */
export class SmsInDoubt extends Error {
  override name = "SmsInDoubt";
}
