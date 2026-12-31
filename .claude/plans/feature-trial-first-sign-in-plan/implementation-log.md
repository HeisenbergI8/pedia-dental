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

## After the audit (91/100) — 2026-12-31
1. The operator trail said "extended by 3 days" for Start the 3 days now too: the detail is now "Free trial: 3 days given", true of both.
2. Tests the plan listed and the first commit lacked: starting on the 14th day (to its last minute), parents, Owner reset while waiting, ending and deleting a waiting trial, a real text and an invite while waiting. Keyboard: a browser test ends and restarts a waiting trial with Enter only.
3. The lapsed Owner's Billing card says "Free trial not started, paused until paid" and "Last day to start it".
4. A waiting trial ended by Primolar says so with that day (`trialRanOutUnstarted`), not a deadline of the day before.
5. `clinic-data-return.md` names Start the 3 days now.
6. **Release:** the console checks the clinic list strictly, so a page loaded before the release can't show it once one trial is waiting. Refresh open console tabs after the release, and don't roll the website back alone while a trial is waiting.

## After the Tester (PASS) and Regression (PASS) — 2026-12-31
- Double-clicking Start the 3 days now (or Add 3 more days) gave 6 days: the button now holds from the first click. Two operators pressing at the same moment still give 6, as Add 3 more days always did.
- Starting a trial of a clinic also paused by hand says the clinic stays paused until it is reactivated.
- The re-test found a normal-speed double-click (80 ms or more apart) on Add 3 more days still gave 6, because the answer beat the second click. The button now stays held for a second after it succeeds.
