import { createHmac, randomInt, timingSafeEqual } from "node:crypto";
import { SCRIPT_ORIGIN_SECRET, type Env } from "../config/env";

export const newCode = () => String(randomInt(1_000_000)).padStart(6, "0");

/**
 * The secret codes are keyed with: ORIGIN_SECRET, which env.ts requires outside APP_ENV=local. Texts are sent and codes
 * checked by the same service, so both read the same one. Fails closed: never the scripts' placeholder, and a made-up
 * key only locally. Changing the secret only kills codes texted in the last 10 minutes.
 */
export function codeKey(env: Pick<Env, "APP_ENV" | "ORIGIN_SECRET">): string {
  if (env.ORIGIN_SECRET === SCRIPT_ORIGIN_SECRET || (!env.ORIGIN_SECRET && env.APP_ENV !== "local")) {
    throw new Error("Reset codes need the real ORIGIN_SECRET");
  }
  return env.ORIGIN_SECRET ?? "local";
}

/**
 * A plain hash of 6 digits is undone by trying all million, so the code is keyed with a server secret the database never
 * holds. The link's id is mixed in, so equal codes give different hashes (tokenHash is unique).
 */
export const codeHash = (key: string, linkId: string, code: string) =>
  createHmac("sha256", key).update(`portal-reset-code:${linkId}:${code}`).digest("hex");

export const sameHash = (a: string, b: string) => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));
