# Implementation log: reset code (2026-12-28)

## Phase 1: Shared words, limits, contract
**Steps completed:** 1.1, 1.2
**Deviations from plan:** none.
**Gate:** `domain/portal` tests and typecheck pass.

## Phase 2: API
**Steps completed:** 2.1 to 2.7
**Deviations from plan:**
- The key no longer falls back silently: `codeKey(env)` throws for a missing secret outside `APP_ENV=local` and for the scripts' placeholder, now the constant `SCRIPT_ORIGIN_SECRET` in `env.ts`.
- `checkCode` runs its two counters as two plain ifs (same order and answer).
- Integration case 9 is an added check in the existing texts-off case. One extra case: parallel right codes let one through, and four parallel wrong ones count four.
**Gate:** unit tests, `db:drift` and the three portal integration files pass.

**After testing:** a retried send could replace the token of a parent whose code was already used, and text a link inside "Your code is". `mint` now takes `byCode` and sends nothing then; portal.int has the case.

## Phase 3: Offline mock
**Steps completed:** 3.1, 3.2
**Deviations from plan:** none. The mock's db key isn't bumped: the new fields are optional.
**Gate:** web portal and passthrough tests and the port ledger pass.

## Phase 4: Screens
**Steps completed:** 4.1 to 4.3
**Deviations from plan:**
- After a resend, the intro line itself (a `role="status"`) changes to the new-code words, so "If ... has a portal account" isn't said twice.
- The code is re-checked on Continue only (`reValidateMode: "onSubmit"`), so a half-typed code shows no error.
- The number field on Forgot password is autofocused, as in mockup screen 1.
**Gate:** design tests, the api-portal and parent.mobile e2e specs, screenshots against `mockup.png`.

## Phase 5
**Steps completed:** 5.1, 5.2. Step 5.3 (merge, deploy) is left to the owner.
