# Implementation log: staff confidentiality notice, "Two halves"

John picked design 1 of 5 on 2026-12-30: https://claude.ai/artifact/FZShocXdtRQYJ9wkvxRotq (private).

## All steps (2026-12-30)

**Steps completed:** 1 to 4. Web only; the notice's words and version did not change, so nobody accepts again.
**Decisions kept:** the three rules show only while the server's sentence is the one they were split from (a test holds
them to it, word for word). The parent's notice and the Owner's terms keep their card.
**Deviations from plan:**
- The dark theme is checked by screenshots, not by the browser spec.
- The version shows on the brand panel on a desktop and under the buttons on a phone, as in the design.
**Looked at:** 1440, 720 (200% zoom) and 375 px, light and dark, a short clinic name and a 71-character one.
**Gate:** `pnpm check` 1,705 passed (686 API, 586 web, 348 shared, 53 infra, 32 seed); `pnpm lint` 0 errors; the new
browser spec 3 of 3.

## After the tester and the audit (2026-12-30)

Tester: PASS, no defect from this change. Audit: no product defect, 73 / 100 on its evidence, gaps in the tests.
- **D2 is now tested both ways:** one reworded sentence, and a paragraph added after today's. Each test was seen to fail
  with its half of the condition removed.
- **The test the plan promised and the first log missed:** `acknowledge-screen.test.ts`, the parent's notice and the
  Owner's terms keep their card.
- The title and the error message are matched exactly. "Word for word" above is every word but the joining "and".
- On a tablet the buttons sit under the rules; they were pushed to the bottom of the screen.
- Not changed, there before: two clicks within 5 ms can record the acceptance twice in the offline demo.
- The notice is always Primolar plum: a clinic's own colour loads only inside the app (D4).

**Gate on the final code:** `pnpm check` 1,710 passed (686 API, 591 web, 348 shared, 53 infra, 32 seed); `pnpm lint`
0 errors; offline browser 281 of 281 across the seven specs that pass this screen or its neighbours. The full offline
browser run (518 passed, 2 skipped) was on the build before these last fixes.
