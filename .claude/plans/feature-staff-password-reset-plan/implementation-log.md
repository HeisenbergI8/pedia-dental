# Implementation log: feature-staff-password-reset

Follow Ups settled by the session owner before implementing: Q1 (demo-login refusal) accepted; Q2 audit text
"Staff login (password reset: <name>)" with `AuditAction.update`, no migration; Q3 (clearing the sign-in lock) accepted;
Q4 10 per hour per Owner login; Q5 "blocked" single-file checks accepted, but `test:int` for the affected files run here;
Q6 five phases.

## Phase 1: Shared contract — 2026-11-28

**Steps completed:** 1.1, 1.2, 1.3
**Files changed:** `packages/shared/src/domain/tenancy.test.ts`, `packages/shared/src/schemas/clinic.ts`, `packages/shared/src/domain/tenancy.ts`
**Deviations from plan:** none
**Gate:** `pnpm run check` — green (shared 306 tests, api 653, web 489, seed 31, infra 52)
**Notes:** none

## Phase 2: API: the reset in `StaffService` and `IdentityService` — 2026-11-28

**Steps completed:** 2.1, 2.2, 2.3, 2.4
**Files changed:** `apps/api/src/auth/rate-limit.test.ts`, `apps/api/src/auth/rate-limit.ts`, `apps/api/src/clinic/staff.service.ts`, `apps/api/src/auth/identity.service.ts`
**Deviations from plan:** none. Step 2.2's own `pnpm run typecheck` was folded into Step 2.4's `pnpm run check` (which runs typecheck first).
**Gate:** `pnpm run check` — green (api 654 tests, +1 for the `staffReset` policy)
**Notes:** no module change needed (`RateLimitService` from `AuthModule`, `ENV` global). `resetPassword` has no caller until Phase 3.

## Phase 3: The route on both sides (controller, rules, passthrough) — 2026-11-28

**Steps completed:** 3.1, 3.2, 3.3, 3.4, 3.5, 3.6
**Files changed:** `apps/api/test/clinic-routes.test.ts`, `apps/web/src/mocks/access.ts`, `apps/api/src/auth/access-rules.ts`, `apps/api/src/clinic/clinic.controller.ts`, `apps/web/src/mocks/passthrough.test.ts`, `apps/web/src/mocks/passthrough.ts`
**Deviations from plan:** none
**Gate:** `pnpm --filter api exec vitest run src/auth/access-rules.test.ts test/clinic-routes.test.ts` — 2 files, 32 tests passed (run although outside the harness allowlist); `pnpm run check` — green (api 655)
**Notes:** MSW has the rule but no handler until Phase 4; nothing calls the route yet.

## Phase 4: MSW handler, web handler tests and their API twins — 2026-11-28

**Steps completed:** 4.1, 4.2, 4.3, 4.4, 4.5
**Files changed:** `apps/web/src/mocks/owner-settings.test.ts`, `apps/web/src/mocks/tenancy.test.ts`, `apps/web/src/features/clinic/mocks.ts`, `apps/api/test/int/auth-sign-in.int.test.ts`, `apps/api/test/int/owner-settings.int.test.ts`
**Deviations from plan:** none
**Gate:** `pnpm --filter web exec vitest run src/mocks/owner-settings.test.ts src/mocks/tenancy.test.ts` — 2 files, 46 tests passed; `pnpm --filter api test:int test/int/owner-settings.int.test.ts test/int/auth-sign-in.int.test.ts` (local MySQL `pedia-dental-mysql`, port 3307, default `pedia_dental_test`) — 2 files, 38 tests passed, all 8 new cases listed as passing in the verbose reporter (the lock case ~2.6 s); `pnpm run check` — green (web 496, +7)
**Notes:** the port ledger needed no entry: every new web title has a same-titled API case. The MSW and API twins of the first case prove "sessions end" differently (MSW: stopped at must-change; API: deleted, 401 and count 0), as the plan says.

## Phase 5: The Staff logins screen, e2e and the conventions — 2026-11-28

**Steps completed:** 5.1, 5.2, 5.3, 5.4, 5.5, 5.6
**Files changed:** `apps/web/src/features/clinic/components/settings.test.ts`, `apps/web/src/features/clinic/components/staff-panel.tsx`, `apps/web/src/features/clinic/api.ts`, `apps/web/e2e/owner.spec.ts`, `CONVENTIONS.md`, `apps/api/CONVENTIONS.md`
**Deviations from plan:** none. The add dialog's lead sentence moved into `AddStaffDialog` word for word.
**Gate:**
- `pnpm --filter web exec vitest run src/features/clinic/components/settings.test.ts`: 6 tests passed
- `pnpm run check`: green (web 498, +2)
- e2e: `NEXT_DIST_DIR=.next-e2e NEXT_PUBLIC_API_MOCKING=enabled pnpm build`, then `NEXT_DIST_DIR=.next-e2e npx next start -p 3170`, then `E2E_BASE_URL=http://localhost:3170 npx playwright test e2e/owner.spec.ts -g "resets a staff login's password" --project=desktop`: 1 passed. The whole `e2e/owner.spec.ts` (desktop) also ran: 52 passed. `.next-e2e` was already in the modified `apps/web/tsconfig.json`, and that file's hash didn't change.
**Notes:**
- `ui-ux-design` was loaded. I took screenshots at 375 and 1280 px with a throwaway spec, deleted afterwards. At 375 px both ghost buttons sit side by side on each card with no overflow. The demo-login refusal shows inline in the confirm as `role="alert"`.
- The result dialog was checked only through the e2e assertions: no PIN row, no X, "I've passed it on". There is no screenshot of it.
- No 200%-zoom or keyboard-only pass was done.
- `pnpm --filter web lint` gives 6 warnings, all in files this plan didn't touch or on lines it didn't touch (`clinic/mocks.ts:82` `imageRef: _` was there before).

## Fixes from the fresh-memory test (fresh-test.md) — 2026-11-30

**Fixed:**
- #1 (high), double-click: the reset confirm sends one reset per dialog (a ref, since `isPending` disables only after a re-render). "I've passed it on" stays disabled for 800 ms after the password shows, so a second click landing there can't close it unseen (Add staff gets the same guard).
- #2 (medium), long names: dialog titles wrap clear of the X, and the Reset and Deactivate confirm buttons shrink and wrap.
- #8 (part): the temporary password no longer wraps at a hyphen (`whitespace-nowrap`).
- Also: `staff-panel.tsx` is back in the repo's long-line style (it had been reformatted with Prettier's defaults, which this repo doesn't use).

**Left as they are:** #3 (demo logins offer Reset; the server explains), #4 (leaving the page loses the password, as with Add staff), #5 (two tabs), #6 (no reason shown when signed out), #7 (limit message), #8 (focus return, alertdialog).

**Gate:** `pnpm run check` exit 0 (52 + 306 + 31 + 655 + 498). e2e on a mock build (`.next-e2e`, port 3170): owner, access-control, owner.mobile and plan-limits.mobile, 126 passed, including the two new tests ("double-clicking the reset confirm…" and "a staff name over 80 characters…", checked at 1280 and 375 px). `apps/web/tsconfig.json` unchanged.
