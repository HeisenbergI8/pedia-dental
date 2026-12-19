# Primolar

Rules, commands and traps live in `CONVENTIONS.md` (the API's own rules: `apps/api/CONVENTIONS.md`).
There is no AGENTS.md. Do not copy those rules here.

## Done means

- `pnpm check && pnpm lint` passes. Paste the real output (at least the last lines); never just say
  "it passed". Lint warnings are fine, lint errors are not.
- A screen change: open the page in the browser, take a screenshot and look at it. With no API
  running, use the offline mode: `NEXT_PUBLIC_API_MOCKING=enabled pnpm dev`.
- A bigger task: split it into small steps. Each step has its own check (a test, the command or a
  screenshot) and passes before the next step starts.
