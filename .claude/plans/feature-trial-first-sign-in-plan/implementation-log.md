# Implementation log: the free trial starts at the Owner's first sign-in

Decided by John on 2026-12-31: the 3 free days start when the Owner first signs in and chooses their own password; they
have 14 days from the day the clinic is created to do it.

## Phase 1: shared rules — 2026-12-31
**Files changed:** `packages/shared/src/domain/subscription.ts` (+ test), `schemas/subscription.ts`, `schemas/operator.ts`
**Deviations from plan:** the helper is `trialSignInEndsOn` (it answers the first locked day, as `trialEndsOn` does). No `startedTrial` helper: the API and the mock each write three fields from `trialEndsOn`.
**Gate:** typecheck green.

## Phase 2: database — 2026-12-31
**Files changed:** `schema.prisma`, `migrations/20261231120000_trial_waiting`, `subscription.rows.ts`
**Deviations from plan:** none. **Gate:** `db:drift`: "No difference detected."
**Notes:** additive, default false, so running trials keep their dates.

## Phase 3: API — 2026-12-31
**Files changed:** `subscription-records.service.ts` (`startTrial`, `beginTrial`, `extendTrial`, `convertTrial`, `confirmReceipt`, view), `auth.service.ts` (`open`), `operator/account-overview.ts`, `test/int/free-trial.int.test.ts`
**Deviations from plan:** Reactivate on a trial that lapsed unstarted has its own words (`TRIAL_NEVER_STARTED`), because "Add 3 more days" isn't on that card. The `auth.service.test.ts` stub needed no change (its login is not an Owner).
**Gate:** typecheck, API unit and integration suites green.

## Phase 4: offline mock — 2026-12-31
**Files changed:** `mocks/subscriptions.ts`, `mocks/receipts.ts`, `features/auth/mocks.ts`, `features/operator/mocks.ts`, their tests
**Deviations from plan:** none. The four new mock tests have API twins with the same titles.

## Phase 5: screens — 2026-12-31
**Files changed:** `create-account-dialog.tsx`, `owner-password.tsx`, `status-badge.tsx`, `trial-card.tsx`, `billing-only-screen.tsx`, `plan-panel.tsx`, `e2e/trial-first-sign-in.spec.ts`, `e2e/support/password-pin.ts`
**Deviations from plan:** no "Founding slot: Given back" row on the lapsed card: the subscription view doesn't say whether this trial held one, so the card's first line says "any founding slot it held is given back".
**Gate:** screenshots at 1440 and 390 looked at; the offline browser suite.

## Phase 6: notes — 2026-12-31
**Files changed:** `CONVENTIONS.md`. The Library note follows the deploy.
**Not done:** the operator manual's trial page (`docs/operator-manual/`). It is uncommitted in John's main folder, so it is his call.
