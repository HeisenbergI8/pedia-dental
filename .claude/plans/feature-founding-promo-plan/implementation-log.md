# Implementation log: Founding Clinic Promo

Destination: `.claude/plans/feature-founding-promo-plan/implementation-log.md`. This session could not write inside
`.claude/`, so the parent session should copy this file there.

Implemented 2026-12-04 against `feature-founding-promo-plan.md` and `decisions.md`. Nothing committed. Local MySQL
(docker compose, `localhost:3307`, the int suite's test database) was used; no live or production database was touched.

## Phase 1: Shared contract and the quote rule — 2026-12-04

**Steps completed:** 1.1, 1.2
**Files changed:** `packages/shared/src/schemas/signup.ts`, `packages/shared/src/domain/signup.ts`, `packages/shared/src/domain/signup.test.ts`
**Deviations from plan:** none. The import cycle the plan worried about doesn't exist: `schemas/subscription.ts` imports only `schemas/signup.ts`, and `domain/signup.ts` imports `SubscriptionLine` as a type only. So `upfrontLines` stays in `domain/signup.ts`. The tests reuse the file's existing `PRICES` fixture.
**Gate:** `pnpm --filter @pedia/shared exec vitest run src/domain/signup.test.ts` → 12 passed; `pnpm run typecheck` → green.

## Phase 2: Database columns and row mapping — 2026-12-04

**Steps completed:** 2.1, 2.2, 2.3
**Files changed:** `apps/api/prisma/schema.prisma`, `apps/api/prisma/migrations/20261204120000_founding_clinic_promo/migration.sql` (new), `apps/api/src/signups/signup.rows.ts`
**Deviations from plan:** MySQL was down at the time, so I wrote the migration by hand to the plan's SQL instead of generating it with `migrate dev --create-only`. `db:drift` confirms it matches the schema.
**Gate:** `pnpm --filter api run db:generate` ✔; `pnpm --filter api run db:drift` → "No difference detected."; typecheck green.

## Phase 3: The API takes, holds and returns slots — 2026-12-04

**Steps completed:** 3.1, 3.2, 3.3 (all four paths), 3.4, 3.5
**Files changed:** `apps/api/src/platform-settings/platform-settings.service.ts`, `apps/api/src/platform-settings/prices.controller.ts`, `apps/api/src/auth/access-rules.ts`, `apps/api/test/operator-routes.test.ts`, `apps/api/test/operator-audit-coverage.test.ts`, `apps/api/src/signups/signups.service.ts`, `apps/api/src/subscription-records/subscription-records.service.ts`, `apps/api/src/seed/seed-database.ts`
**Deviations from plan:**
- Step 3.5 depends on Step 5.1, so I did 5.1 here, ahead of Phase 5 (`Platform.foundingSlotsLeft: 3` and its seed test).
- `operator-routes.test.ts`: I also added `GET /signups/founding-promo` to its `PUBLIC_ROUTES` list, beside `/signups/prices`, to show it is served (not 401, 403 or 404).
- Two comments in `SignupsService` changed. The class comment's lock list now names "the Founding Clinic Promo's slots" on the platform row. In `expireUnpaid`, "take this lock first too" became "take this lock too", because the sign-up lock is no longer the first lock there.
**Gate:** `pnpm --filter api exec vitest run test/operator-routes.test.ts test/operator-audit-coverage.test.ts` → 64 passed; typecheck green.

## Phase 4: API integration tests — 2026-12-04

**Steps completed:** 4.1, 4.2, plus the expiry case
**Files changed:** `apps/api/test/int/signups.int.test.ts`, `apps/api/test/int/receipts.int.test.ts`, `apps/api/test/int/platform-settings.int.test.ts`, `apps/api/test/int/operator-audit.int.test.ts`, `apps/api/test/int/seed.int.test.ts`
**Deviations from plan:**
- Status codes follow the real routes, not the sketch: the operator's reject answers **200** (the plan said 201). Payment is 200, approve 201, fix 200.
- `SubscriptionView.payments` is newest first, so the approval case reads the **oldest** payment (`payments.at(-1)`). Its amount is compared to `amountDue(SEED_PRICES, "big", "default", true).total`.
- I wrote the case "never takes a slot for a clinic made in the console" out in full. It posts to `/api/operator/accounts` with signed-on-file data. The stored row has `quoteListSetupFee` null, and the count stays at 2.
- The expiry case is in `receipts.int.test.ts`, the file that drives `expireUnpaid` with a `FixedClock`. It expects `expireUnpaid()` to return 2: the promo sign-up plus the seeded Hagikgik. That file reseeds before every test, so it pins the slots to 0 in `beforeEach`, not `beforeAll`.
- The audit case is in the existing "#28 what changed" test of `operator-audit.int.test.ts`, which the plan allowed.
**Gate:** `pnpm --filter api exec vitest run --config vitest.int.config.ts test/int/signups.int.test.ts test/int/receipts.int.test.ts test/int/platform-settings.int.test.ts test/int/operator-audit.int.test.ts test/int/seed.int.test.ts` → 5 files, 78 passed. The full `pnpm --filter api run test:int` → **61 files, 735 tests passed**, including billing-races, subscriptions and receipts.

## Phase 5: Seed and MSW mocks — 2026-12-04

**Steps completed:** 5.1 (done in Phase 3), 5.2, 5.3, 5.4, 5.5
**Files changed:** `packages/seed/src/platform.ts`, `packages/seed/src/seed.test.ts`, `apps/web/src/mocks/db.ts` (key v35), `apps/web/src/mocks/signups.ts`, `apps/web/src/features/signup/mocks.ts`, `apps/web/src/features/operator/signup-mocks.ts`, `apps/web/src/mocks/subscriptions.ts`, `apps/web/src/mocks/passthrough.ts`, `apps/web/src/mocks/access.ts`, `apps/web/src/mocks/signups.test.ts`, `apps/web/src/mocks/operator-signups.test.ts`, `apps/web/src/mocks/passthrough.test.ts`
**Deviations from plan:**
- **Not in the plan:** `passthrough.test.ts` checks the exact number of `API_ROUTES`. I added `PROMO_ROUTES = 3` to its sum, with a comment, as a deliberate count update.
- A mock `Signup` has no top-level `clinicId`, so the mock's console case finds the new sign-up by `approval.clinicId`.
- `privacy.test.ts` needed no pin; it passes in the full run.
**Gate:** `pnpm --filter web exec vitest run src/mocks/signups.test.ts` → 15 passed. `src/mocks/operator-signups.test.ts`, `src/mocks/passthrough.test.ts` and `src/mocks/operator.test.ts` → all passed. `pnpm --filter api exec vitest run test/port-ledger.test.ts` → 16 passed: every new web test title has an API test of the same title, so no ledger line was needed.

## Phase 6: The screens — 2026-12-04

**Steps completed:** 6.1, 6.2, 6.3, 6.4, 6.5, 6.6
**Files changed:** `apps/web/src/features/signup/api.ts`, `apps/web/src/features/operator/api.ts`, `apps/web/src/features/plans/plans-content.ts`, `apps/web/src/features/plans/plans-content.test.ts`, `apps/web/src/features/plans/download.ts`, `apps/web/src/features/plans/components/plans-screen.tsx`, `apps/web/src/features/signup/components/signup-fields.tsx`, `apps/web/src/features/signup/components/get-started-screen.tsx`, `apps/web/src/features/operator/components/founding-promo-card.tsx` (new), `apps/web/src/features/operator/components/price-list-screen.tsx`, `apps/web/src/features/operator/components/signup-detail.tsx`
**Deviations from plan:**
- The crossed-out amount (`<s>` with a screen-reader-only "Normally ") is one small exported component, `Was`, in `signup-fields.tsx`. The plan picker, the amount-due summary, the Plans cards and the Plans table all use it, instead of four inline copies.
- `FoundingPromoCard`'s form schema follows the transform pattern in `support-cards.tsx`: text in, `FoundingPromo` out, and a blank box refused with "Enter how many free setup slots are left". The plan used a `z.coerce` pipe; the messages are the same.
- The "Holds a … slot" note in the sign-up's Payment card has no `role="status"`: it is static text, not a live update.
- **Plan Step 6.4's note was wrong.** It said the e2e helper `amountRow(page, "Setup fee")` would still find the promo row. The helper matches the label **exactly**, so it does not find "Setup fee (Founding Clinic Promo)". Tests that read the normal fee turn the promo off first, and the promo tests use the full label.
**Gate:** `pnpm run typecheck` green; `pnpm --filter web exec vitest run src/features/plans/` → passed; `pnpm run check -- design` → typecheck and design guards green (100 passed).

## Phase 7: End-to-end proof and docs — 2026-12-04

**Steps completed:** 7.1, 7.2 (written, not run), 7.3
**Files changed:** `apps/web/e2e/signup.spec.ts`, `apps/web/e2e/api-operator.spec.ts`, `CONVENTIONS.md`
**Deviations from plan:**
- **The plan's assumption in Steps 3.4 and 7.1 was wrong.** Subscription invoice lines are **not shown on any screen**. They appear only in the invoice PDF (`features/clinic/primolar-invoice.ts`), so the e2e can't read "Setup fee: FREE (Founding Clinic Promo)" in the console. The console e2e checks the first payment's amount instead: ₱15,000.00 in "Payments to Primolar", i.e. no setup fee. The line itself is proven by the API int test and the mock test. Step 7.2 doesn't check the line on screen either.
- The console e2e ("the Founding Clinic Promo: the console sets the slots, marks a sign-up that holds one, and gives it back on reject") is in **`signup.spec.ts`**, not `operator.spec.ts`, because the form sign-up helpers (`signUp`, `recordPayment`, `approve`) live there. Its counts: two sign-ups take 2 of the 3 slots, so the card reads 1; rejecting one brings it back to 2.
- `SectionCard` renders a `<section>` with no label, so the e2e helpers find the card by its field label ("Free setup slots left") and its button ("Save slots"), not by a region name.
- One more existing test needed the promo off: "a whole sign-up can be filled and sent with the keyboard only", which reads ₱34,999. It now starts with `turnFoundingPromoOff`, like the two tests the plan named.
- Playwright: the repo's `@playwright/test` 1.64 wants a headless-shell browser build that isn't downloaded on this machine. I didn't download it. I ran the e2e with a scratch config that uses the installed Google Chrome (`channel: "chrome"`). It is kept outside the repo at `/private/tmp/claude-501/s/784620765803/scratchpad/playwright.local-chrome.config.ts`; to use it, copy it into `apps/web` (it imports `./playwright.config`).
**Gate:**
- MSW e2e against `NEXT_PUBLIC_API_MOCKING=enabled` on port 3190 (`.claude/launch.json` → "web-offline-signup"): `E2E_BASE_URL=http://localhost:3190 pnpm exec playwright test -c playwright.local-chrome.config.ts e2e/signup.spec.ts e2e/operator.spec.ts e2e/payments.spec.ts e2e/signup.mobile.spec.ts --workers=2` → 100 passed, 1 failed (the keyboard-only test, since pinned). A rerun of that test → passed.
- `pnpm run check` → exit 0 (infra 52, shared 314, seed 32, api 660, web 515 tests; typecheck green). The "Unhandled error" line in its API output is the deliberate `EchoController.boom` test in `apps/api/test/app.test.ts`.
- `api-operator.spec.ts` (Step 7.2) was not run. It needs a fresh seeded MySQL, the API and a `disabled` web server (start-up commands in the spec's header), so it is left for the tester.

## Notes for the tester and auditor

- The demo at `http://127.0.0.1:3190` (MSW) shows "Founding Clinic Promo: only 3 slots left" on `/plans`, and FREE setup on Get started's Plan step, after a fresh load. The store key is now v35, so old browser data is thrown away. The dev server started for this run is still up on 3190.
- Follow Ups Q1 is implemented as planned: the 14-day unpaid expiry gives the slot back, in both the API and the mock.
- Follow Ups Q4 is implemented as planned: the Plans PDF carries the promo in words, e.g. "FREE setup (normally ₱5,000.00)".
- `apps/web/tsconfig.json` was already modified before this session and is not to be committed. The 3190 dev server added one more line to it: `".next-signup-ui/types/**/*.ts"`. I left it, as instructed.
- `waive` in the diff: only in comments and in the tests that check it never appears.
