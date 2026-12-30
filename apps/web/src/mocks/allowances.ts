import { TIER_LIMITS, accountUsage, limitTier, uncountedKinds, smsSegments, storageRefusal, textAllowance, type ClinicAccount, type ClinicUsage } from "@pedia/shared";
import type { Db, StoredFileRecord } from "@pedia/seed";
import { subscriptionOf } from "./subscriptions";
import { topUpPartsIn } from "./text-topups";

/*
 * B12 decisions 1–3, 16–19: storage and text allowances. Pure over the Db passed in, so the operator's handlers (which
 * never read the per-request binding) can use them too.
 */

/** Bytes stored toward the plan's storage (decision 16: photos, documents, patient photos, the logo). */
export const storedBytes = (tenant: Db) => tenant.storedFiles.reduce((n, f) => n + f.bytes, 0);

export function recordStored(tenant: Db, key: string, area: StoredFileRecord["area"], bytes: number): void {
  forgetStored(tenant, key);
  tenant.storedFiles.push({ key, area, bytes });
}

export function forgetStored(tenant: Db, key: string | undefined): void {
  if (key) tenant.storedFiles = tenant.storedFiles.filter((f) => f.key !== key);
}

/**
 * The refusal when this upload would pass the plan's storage (decision 1), else undefined. Audit #25: while a downgrade
 * waits, the smaller plan's storage counts (`limitTier`, as branches and logins do), so the clinic can't fill past it.
 */
export const storageRefused = (tenant: Db, account: Pick<ClinicAccount, "id" | "tier">, adding: number) =>
  storageRefusal(limitTier(account.tier, subscriptionOf(account.id)?.downgrade), storedBytes(tenant), adding);

/** A timestamp's Manila month ("2026-10"): Manila is UTC+8 all year. */
export const manilaMonthOf = (iso: string) => new Date(Date.parse(iso) + 8 * 3_600_000).toISOString().slice(0, 7);

/**
 * Billed parts of the texts in `month` (decision 18). The mock never sends, so it counts what it queued or marked
 * sent; the API counts what it handed to the provider (B12 E9). Template texts and, from INVITES_COUNT_FROM, old invite texts
 * (text-abuse limits): resets and number-change warnings are never refused, so they never count (audit #3).
 */
export const textPartsUsed = (tenant: Db, month: string) =>
  tenant.messages
    .filter((m) => (m.status === "queued" || m.status === "sent") && !uncountedKinds(month).includes(m.kind) && manilaMonthOf(m.sendAt) === month)
    .reduce((n, m) => n + smsSegments(m.body), 0);

/** Free trial (decision 5): the clinic is on one, so its text allowance is 0. */
export const onTrial = (clinicId: string) => !!subscriptionOf(clinicId)?.trial;

/** GET /clinic/usage and the console's overview (decision 17). */
export function usageOf(tenant: Db, account: Pick<ClinicAccount, "id" | "tier">, month: string): ClinicUsage {
  const { tier } = account;
  const textTopUp = topUpPartsIn(account.id, month);
  const inUse = accountUsage(tenant);
  return {
    tier,
    branches: { inUse: inUse.branches, limit: TIER_LIMITS[tier].branches },
    staffLogins: { inUse: inUse.staffLogins, limit: TIER_LIMITS[tier].staffLogins },
    storage: { inUse: storedBytes(tenant), limit: TIER_LIMITS[tier].storageBytes },
    texts: { inUse: textPartsUsed(tenant, month), limit: textAllowance(tier, textTopUp, onTrial(account.id)) },
    textTopUp,
    month,
  };
}

/** Texts off, the API's textsOn twin: on unless a test turns them off, or the demo sets this key to "1" and reloads. */
export const DEMO_TEXTS_OFF_KEY = "pedia-dental:demo-texts-off";
let pinnedOff: boolean | null = null;
export function textsOn(): boolean {
  if (pinnedOff !== null) return !pinnedOff;
  if (typeof window !== "undefined") {
    try {
      return window.localStorage.getItem(DEMO_TEXTS_OFF_KEY) !== "1";
    } catch {
      // storage blocked: texts on, as by default
    }
  }
  return true;
}
/** Tests only: true turns texts off; null goes back to the demo setting. */
export const setTextsOff = (off: boolean | null) => {
  pinnedOff = off;
};
