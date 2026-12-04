# Implementation log: finance export

## Phase 1: Shared contract and rules — 2026-12-04

**Steps completed:** 1.1, 1.2, 1.3
**Files changed:** `packages/shared/src/schemas/finance.ts`, `packages/shared/src/domain/finance-export.ts` (new), `packages/shared/src/domain/finance-export.test.ts` (new), `packages/shared/src/index.ts`
**Deviations from plan:** none. (`schemas/finance` was already re-exported; only `domain/finance-export` was added to the index.)
**Gate:** `pnpm --filter @pedia/shared exec vitest run src/domain/finance-export.test.ts` → 6 passed; `pnpm run typecheck` → green.
**Notes:** the unit test titles are the plan's six.

## Phase 2: The API endpoint — 2026-12-04

**Steps completed:** 2.1, 2.2, 2.3
**Files changed:** `apps/api/src/patients/patients.service.ts`, `apps/api/src/reports/reports.service.ts`, `apps/api/src/reports/reports.module.ts`, `apps/api/src/reports/reports.controller.ts`, `apps/api/src/auth/access-rules.ts`, `apps/api/test/clinical-routes.test.ts`, `packages/shared/src/domain/finance-export.ts`
**Deviations from plan:** `reportBranchLabel`'s fallback is `String(branchIds[0])`, not `branchIds[0]`: under `noUncheckedIndexedAccess` the plan's version returns `string | undefined` and fails the API's typecheck once called. `branchIds` is never empty (reportBranches answers at least the device's branch), so behaviour is unchanged.
**Gate:** `pnpm run typecheck` → green; `pnpm --filter api exec vitest run src/reports test/clinical-routes.test.ts` → 3 files, 55 passed.
**Notes:** `access-rules.test.ts` is red until Phase 4.2 adds the mock's rule (expected per the plan; checked at 4.4).

## Phase 3: API integration tests — 2026-12-04

**Steps completed:** 3.1
**Files changed:** `apps/api/test/int/finance-export.int.test.ts` (new)
**Deviations from plan:** the refunds/restricted case builds its own child (register → fluoride plan → visit → signed note → complete → bill, as `finance.int.test.ts`'s `doneFluoride`) and records a payment with a reference number, a refund with a note, a deposit and a deposit credit, instead of refunding a seeded bill. That way it never depends on the seed having a paid bill this month, and it checks all five kinds' rows by amount. The restriction is undone in `finally`.
**Gate:** `pnpm --filter api exec vitest run --config vitest.int.config.ts test/int/finance-export.int.test.ts` → 6 passed (local MySQL 3307, `pedia_dental_test`).
**Notes:** branch names and the "all" id list are read from `prisma.branch` (archived included), not typed.

## Phase 4: The MSW mock — 2026-12-04

**Steps completed:** 4.1, 4.2, 4.3, 4.4
**Files changed:** `apps/web/src/features/billing/mocks.ts` (`byReceived` exported), `apps/web/src/features/dashboard/mocks.ts`, `apps/web/src/mocks/access.ts`, `apps/web/src/mocks/passthrough.ts`, `apps/web/src/mocks/passthrough.test.ts`, `apps/web/src/mocks/cross-branch.test.ts`
**Deviations from plan:** the mock's refunds/restricted case mirrors Phase 3's (a new child via `POST /patients`, then bill, payment, refund, deposit, credit), not a refund on a seeded bill. The tests read the day from `mocks/clock.ts` `today()`, the handler's own clock. `sessionOf(...).name` is what `recordAudit` writes as `actorName`, so `requestedBy` and the audit entry name the same person (checked). `db.procedures` is the right `Db` field (checked).
**Gate:** `pnpm --filter web typecheck` green; `pnpm --filter web exec vitest run src/mocks/passthrough.test.ts` → 7 passed; `… src/mocks/cross-branch.test.ts` → 13 passed (6 new); `pnpm --filter api exec vitest run test/port-ledger.test.ts src/auth/access-rules.test.ts` → 24 passed; `pnpm run typecheck` green.
**Notes:** no import cycle: `billing/mocks.ts` doesn't import `dashboard/mocks.ts`.

## Phase 5: The workbook and the Download button — 2026-12-04

**Steps completed:** 5.1, 5.2, 5.3, 5.4, 5.5
**Files changed:** `apps/web/package.json`, `pnpm-lock.yaml`, `apps/web/src/features/dashboard/finance-workbook.ts` (new), `apps/web/src/features/dashboard/finance-workbook.test.ts` (new), `apps/web/src/features/dashboard/api.ts`, `apps/web/src/features/dashboard/components/finance-export.tsx` (new), `apps/web/src/features/dashboard/components/finance-dashboard.tsx`
**Deviations from plan:**
- 5.1: installed with `--save-exact` (`write-excel-file` 4.1.1, published 2026-06-08; dev `fflate` 0.8.3). The lock gained 14 lines; `fflate@` resolves only to 0.8.3.
- 5.2: Questions 3 resolved by reading `node_modules/write-excel-file/{browser,node}/index.d.ts`: the package exports `Cell` and `SheetData`, and its `Sheet` shape is `{ data, sheet?, columns?: { width? }[], stickyRowsCount? }`. So the module imports `type { Cell, SheetData }` from `write-excel-file/browser` (types only, no code loaded) instead of declaring its own `Cell`. The plan's unused `isCredit` was dropped (lean-code). The "N patients owe" text is built once (`owe`) instead of two ternaries.
- 5.3: the real-file test confirms the library writes a UTC `Date` as serial 46357 for 2026-12-01, so `excelDay` keeps 00:00 UTC (the plan's first choice).
- 5.5: `FinanceExportButton` takes `today` from `FinanceDashboard` (already `manilaDay(now)` in `DashboardScreen`) instead of calling `manilaDay()` in the dialog; same day, one source. The branch label falls back to "this branch" instead of "" if the branch isn't in the list. `SelectTrigger` gets `w-full`.
**Gate:** `pnpm run audit:deps` → "No known vulnerabilities found"; `pnpm --filter web exec vitest run src/features/dashboard/finance-workbook.test.ts` → 7 passed; `pnpm run typecheck` green; `pnpm run check -- design` → web 6 files, 100 passed.
**Notes:** `pnpm add` prints the pre-existing `@vitest/mocker` peer warning (msw 3); unrelated. Bundle split (library in its own chunk) not checked here: for the tester (`next build`).

## Phase 6: End-to-end proof, docs, closing gate — 2026-12-04

**Steps completed:** 6.1, 6.2 (written, not run), 6.3, 6.4
**Files changed:** `apps/web/e2e/finance-export.spec.ts` (new), `apps/web/e2e/api-billing.spec.ts`, `CONVENTIONS.md`, `apps/api/CONVENTIONS.md`
**Deviations from plan:**
- 6.1: the operator's change and the Owner's sign-in share one page without an explicit sign-out (operator and clinic sessions are separate cookies). Test 1 waits for the Finance header text before asserting there is no Download button.
- 6.2: the case is appended last in `api-billing.spec.ts` as planned, and asserts that the PUT `/operator/accounts/:id/tier` and the POST `/reports/finance/exports` answers came from the API (`x-request-id`). The header now says the last case needs a fresh database to re-run (the move back to Clinic waits for the due date). **Not run:** it needs a fresh e2e database; creating one needs MySQL root on the Docker container, and reading its password was refused by the permission classifier. For the tester.
**Gate (closing):**
- `pnpm run check` → exit 0. infra 52, shared 320, seed 32, api 101 files / 661 tests, web 42 files / 528 tests, all passed (the `HttpErrorFilter` ERROR lines are `test/app.test.ts`'s deliberate "boom").
- `pnpm --filter api run test:int` (MySQL 3307, `pedia_dental_test`) → exit 0, 62 files / 741 tests passed.
- `pnpm audit --prod --audit-level high` → "No known vulnerabilities found".
- Playwright `finance-export.spec.ts` against `web-offline-signup` (3190, MSW `enabled`) → 4 passed, run with a scratch config outside the repo (`/private/tmp/claude-501/s/253859546006/scratchpad/pw.config.ts`: the repo's settings plus `channel: "chrome"`), because Playwright's bundled headless shell (build 1248) isn't installed. No browser was downloaded.
**Notes for the tester:**
- Not done here: the API e2e (6.2), the manual open in Excel and Google Sheets (Step 5.3), and the `next build` check that `write-excel-file` lands in its own chunk.
- `apps/web/tsconfig.json` was not changed by the 3190 server (its `.next-signup-ui` line was already there; compared byte for byte with a copy taken before).
