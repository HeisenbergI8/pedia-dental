# Implementation log: portal invites by QR code and Copy link only

John's decision (2026-12-30): staff invite parents by QR code or a copied link; the texted invite goes. Smart drops a
text that holds a link, yet the app showed "Sent" and 2 credits were lost.

The architect's plan is not in this folder: `guard-write.mjs` refused the architect's write inside a worktree. It was
handed to the tester and auditor as a scratch file. Its decisions, as built:

- `{delivery:"text"}`, `{}` and no body get a 409 (`INVITE_QR_ONLY`) before any read or write: the older link lives, no
  daily limit is used, the API audits nothing (the mock's gate audits every allowed call first, as for any refusal).
  A 200 would make an old page say "Invite sent". `null`, bad JSON and an unknown delivery stay a 400.
- The new web still sends `{delivery:"qr"}`, so either deploy order is safe.
- One click makes the invite and opens the dialog, which can't be closed until the link is there. "Any earlier link no
  longer works" is decided at the click.
- Old `portal_invite` rows stay in the log and in their month's count; one still waiting at deploy is sent as before
  (a new invite, a turn-off or a number change withdraws it). No migration, no enum change.

## Phase 1: the refusal, on the API and the mock (2026-12-30)

**Steps completed:** 1.1 to 1.4
**Deviations from plan:** `PortalInvite.link` became required here, not in phase 2 (one schema change instead of two).

## Phase 2: the screen (2026-12-30)

**Steps completed:** 2.1, 2.2
**Deviations from plan:** none. **Looked at:** 1440 and 375 px, first invite and resend.

## Phase 3: words no longer true (2026-12-30)

**Steps completed:** 3.1, 3.2
**Deviations from plan:** `apps/api/.env.example` line 58's comment was changed too (an example file, no secrets).

## Phase 4: browser proof (2026-12-30)

**Steps completed:** 4.1, 4.2
**Deviations from plan:** the old-page refusal in `api-portal.spec.ts` is asked through the page's own session, not by an old
build (the tester then ran the real old build). `portal-invite.spec.ts` takes no screenshots; they were made apart. The
comment at `message-send.handler.ts:111` stays: it is still true for old rows.

**Gate (phases 1 to 4):** `pnpm check` 1,698 passed (686 API, 581 web, 346 shared, 53 infra, 32 seed); `pnpm lint` 0
errors, 10 warnings; `test:int` 855 of 855; browser 6 of 6 offline and 4 of 4 on the real API.

## Release

Web first (it goes live on merge), then the API by `deploy.yml` once `check` is green on master. Never from 7:45 to
8:20 AM Manila. Rollback: the API to the image it printed as "Running now"; the web by reverting the merge. Each side
works with the other's old version, and there is nothing to undo in the database.

Until the API is deployed, a page left open from before the merge can still text an invite and say "Invite sent", so
deploy the API soon after the merge. Rolling the API back brings that back too. To return to texted invites: API first,
then web.

After the deploy, read-only: `/api/health/ready` answers ok and the site opens.

## Checks (2026-12-30)

- **Tester:** pass, with the old web on the new API and the new web on the old API. Left as is: a 200 with no link,
  which no API sends, would show raw words in the red message.
- **Regression:** pass. Three offline operator tests fail at times, on `b4bf674` too.
- **Auditor:** 77 of 100, five low gaps. Fixed: "invite expired (sent ...)" now says "made", and these notes. Accepted:
  no test retries an old invite text whose first send failed (the reset code's retry test covers that path).
