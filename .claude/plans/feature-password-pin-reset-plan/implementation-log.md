# Implementation log: Owner password reset and Change PIN

## Phases 1 and 2: shared rules, API (2026-12-30)

**Steps completed:** 1.1 to 1.3, 2.1 to 2.6
**Deviations from plan:**
- `createIntApp` got a `logStream` option (planned). Nest's logger is one per process, so the test's `beforeAll` hands it back to the first app after making the second.
- T8's unpaid clinic is made to lapse by its dates and paused by the sign-in settle, not by writing `pause` directly.
- T15, T15b and T22 compare new log rows by id: rows written at one moment of a fixed clock have no order.
**Gate:** `password-pin-reset.int.test.ts` 42 of 42.

## Phase 3: offline mock (2026-12-30)

**Steps completed:** 3.1 to 3.4
**Deviations from plan:**
- `POST /auth/pin` in the mock reads the form before the demo-login refusal, the API's order.
- The mock's tokens can't be revoked, so its T1 shows the old session stopped at "Choose your own password" (as the existing staff reset test); the API's T1 and A1 prove the real sign-out.

## Phase 4: screens (2026-12-30)

**Steps completed:** 4.1 to 4.7
**Deviations from plan:**
- After the reset the dialog also says "Read it to them on the call." (its description, for screen readers and the operator).
- `SectionCard`'s action box got `max-w-full`: at 375 px the Owner card's two buttons ran past the card's edge. No other card changes (none was wider than its card).
- The PIN dialog's focus goes back to the account menu's button by a ref, since the menu item that opened it is gone by then.
**Looked at:** 1440 and 375 px, offline: forgot password, Owner card, dialog unticked, ticked and refused, account menu, Change PIN empty and refused.

## Phase 5: browser tests and notes (2026-12-30)

**Steps completed:** 5.1 to 5.4
**Deviations from plan:**
- The steps three specs share (open a clinic, first sign-in, Change PIN, switch user) are in `apps/web/e2e/support/password-pin.ts`.
- E2 uses the demo clinic, which has two branches; it never sends the reset.

**Gate (all phases):** `pnpm check` 1,700 passed (686 API, 581 web, 348 shared, 53 infra, 32 seed), `pnpm lint` 0 errors, offline browser 19 of 19 (new spec and the two phone specs), real API browser 4 of 4.

## Fixes after the Tester's first run on a97d4dc (2026-12-30)

- **A password change could undo a reset sent at the same moment** (also live today for staff resets). `IdentityService.changePassword` now locks the login's row before it reads the password, as `changePin` does. New test, 10 timings: 4 failed without the lock, all pass with it.
- **The reset dialog was wider than a phone with a long branch name, and a very long Owner name pushed its buttons out.** The branch list shrinks, and names wrap in the dialog, the Owner card and the agreement card. New phone test at 375 px.

## The audit's four gaps, 97 / 100 on 3c89772 (2026-12-30)

- G1: T10 and T13 now use a second operator: two operators at once, and a second operator's own hourly count.
- G2: E7 types a known email, an unknown one and a mobile number.
- G3, not logged before: the audit coverage test's title no longer names a number (it said 18 while counting 21, now 22). `staff.email ?? ""` is gone (the column can't be null). The comment on `staffReset` names the operator's count too.
- G4, the gate on this commit's code: `pnpm check` 1,700 passed (686 API, 581 web, 348 shared, 53 infra, 32 seed); `pnpm lint` 0 errors; `test:int` 854 of 854; browser 20 of 20 offline and 4 of 4 on the real API.
