# Implementation log: chairs and fees

Plan: `feature-chairs-and-fees-plan.md`, decisions D1 to D22, mockup approved by the owner on 2026-12-30.

## Phase 1: Shared contract, rules and the QR fix — 2026-12-30

**Steps completed:** 1.1, 1.2, 1.3, 1.4
**Files changed:** `packages/shared/src/schemas/{clinic,payments}.ts` and tests, `domain/{catalog,tenancy}.ts`, `index.ts`, `apps/web/.../payment-qr-card.tsx`
**Deviations from plan:** none
**Gate:** `pnpm run typecheck` passed; shared tests 343 passed

## Phase 2: API and migration — 2026-12-30

**Steps completed:** 2.1 to 2.6
**Files changed:** `prisma/schema.prisma`, migration `20261230120000_chair_archived`, `src/clinic/{catalog.service,clinic.controller,clinic.module,clinic.service}.ts`, `src/appointments/{appointment.rules,appointment-records.service}.ts`, `src/auth/access-rules.ts`, tests
**Deviations from plan:** the integration tests T1 to T16 and T8b are in one new file, `test/int/chairs-and-fees.int.test.ts`, instead of spread over `owner-settings` and `appointments` int files: they need a registered child and the Owner together, and a file of their own leaves the counts in the others alone. Titles are the plan's.
**Gate:** drift "No difference detected"; the new file 26 of 26 on MySQL 8.4; `clinic-reference` and `platform-settings` 17 of 17

## Phase 3: Offline mock and web data — 2026-12-30

**Steps completed:** 3.1 to 3.5
**Files changed:** `features/clinic/{mocks,api}.ts`, `features/appointments/{mocks.ts,components/appointment-calendar.tsx,components/appointment-sheet.tsx}`, `mocks/{access,passthrough}.ts`, tests
**Deviations from plan:** none. The mock's titles equal the API's, so the port ledger needed no line.
**Gate:** `owner-settings.test.ts` 46 of 46; port ledger and access rules 24 of 24

## Phase 4: Screens — 2026-12-30

**Steps completed:** 4.1 to 4.5
**Files changed:** `features/clinic/components/{chairs-panel,fee-dialog,clinic-settings}.tsx`, `lib/peso-input.ts`, `price-list-screen.tsx`, tests
**Deviations from plan:** the "Chairs" heading and its line sit in `clinic-settings.tsx`'s own `Section`, not in the panel. If the branches fail to load, the Owner gets the read-only chairs list's page without the panel.
**Gate:** screenshots at 1440 and 375 (light; a dark system setting shows the same, as the app has one theme) compared with the mockup; typecheck and lint passed

## Phase 5: End-to-end tests and notes — 2026-12-30

**Steps completed:** 5.1 to 5.4
**Files changed:** `e2e/{chairs-and-fees,owner.mobile,api-owner-settings,api-operator}.spec.ts`, both `CONVENTIONS.md`
**Deviations from plan:** E1 to E6 are in a new `chairs-and-fees.spec.ts`, not in `owner.spec.ts` and `dentist.spec.ts`. E9 runs on the real API only: the blank text bug was in the API's parse, and the mock has the same schema and a unit test. E6 also covers the admin.
**Gate:** recorded in the regression report

## Fixes after the Tester's first run — 2026-12-30

**Fixed:** a long chair name with no spaces ran past the Rename and Archive dialogs (`wrap-anywhere`, and a button that may shrink); the keyboard's place was lost when a chair or fee dialog closed (`lib/use-return-focus.ts`, new).
**Files changed:** `features/clinic/components/{chairs-panel,fee-dialog}.tsx`, `lib/use-return-focus.ts`, `e2e/chairs-and-fees.spec.ts`, `e2e/owner.mobile.spec.ts`
**Left as is:** the older dialogs (Branches) lose the focus the same way; the scope says nothing else changes.
**Gate:** both specs pass offline; the long-name check fails with the wrapping switched off

## Fixes after the Auditor's first run (95/100) — 2026-12-30

- **G1, race test:** each side now starts first in half the rounds, by 0 to 40 ms, and a case asserts that the booking and the archive each win at least once.
- **G2, branches fail to load:** the Owner now gets the error with "Try again" (and the loading state), instead of no Chairs section. This replaces the Phase 4 deviation about it. Other roles, as before, only lose the branch names. New case in `api-owner-settings.spec.ts`.
- **G3, `CONVENTIONS.md`:** 13 sign-ins, and where the chairs and fees API cases are.
- **G4, the gate on this code:** `pnpm check` exit 0: 1,672 unit tests (infra 53, shared 343, seed 32, API 679, web 565). `pnpm lint` exit 0: 0 errors, 13 warnings. All `test:int` on MySQL 8.4, in 5 shards: 802 of 802. Offline `chairs-and-fees` and `owner.mobile` 14 of 14; `api-owner-settings` on the real API 10 of 10. All other browser specs and the new-clinic journey are the regression step's.
- **Keyboard after a successful archive:** goes to the branch's "Add chair" button, since the chair's own buttons are gone (`chairs-panel.tsx`). The focus test covers Escape, Cancel and a successful archive.
