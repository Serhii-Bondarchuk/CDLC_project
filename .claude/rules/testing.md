---
paths:
  - "**/*.test.ts"
  - "**/*.test.tsx"
  - "tests/**"
  - "e2e/**"
---

# Testing

- **Unit** (Vitest project `unit`, `*.test.ts(x)` next to the code): pure logic — state machine, totals, money, Zod schemas, view mappers, the API client; UI primitives are smoke-tested with `react-dom/server` (label and `aria-describedby` wiring).
- **Integration** (Vitest project `integration`, `tests/integration/**`, serial): real MongoDB (`vetclinic_test`), handlers invoked with a `Request`, users and login cookies from `tests/helpers`. Do not mock the database or the services under test.
- **E2E** (Playwright, `e2e/**`): the real application on its own port against the real `vetclinic_e2e` database, reset and seeded in `globalSetup`; one worker; unique data per test; web-first assertions, no fixed sleeps. **No API mocking.**
- **Locators:** only `getByRole`, `getByLabel`, `getByText`, `getByPlaceholder`, `getByAltText`, `getByTitle`. ESLint forbids `page.route`, `route.fulfill`, `page.locator`, `page.$` / `$$` and `getByTestId`. If a locator is ambiguous, fix the accessible name in the app — never fall back to CSS, XPath or test ids. A toast is never the only evidence in an assertion.
- **Every behavioural change has a test**, and every UI increment ships its own `e2e/*.spec.ts`.
- **Required suites:** one test per row of the § 5.4 status matrix; every state-machine edge; the exhaustive `status × status` loop; the financial-invariant operation-sequence test; audit fault-injection and interleaved-write tests; the architecture tests (transition logic only in the state machine, route inventory with an explicit auth mode); direct-API RBAC checks per resource.
- **Coverage:** merged unit and integration coverage ≥ 80% on `src/server` and `src/shared`.
- **Test data** that depends on the seed uses the exported seed constants, not hard-coded strings.

## Stopping test servers (strict safety rule)

When cleaning up after tests (`npm run db:mem`, `next start`, the E2E web server, wrapper processes), it is **forbidden** to end processes by name or by pattern. Never use `Stop-Process`, `Get-Process`, `taskkill /IM`, `pkill`, `killall`, `wmic` or a `Where-Object` / `grep` / `findstr` filter on a process name or command line that matches by pattern or regular expression (for example `mongo|node|code`, `mongo-mem|mongod`). Such a match also kills the editor, other terminals and other sessions' servers (it has happened: `old_Code.exe`, `cmd.exe`, `node.exe` and `bash.exe` were killed).

Only two ways to stop a process are allowed:

1. **The exact PID of a process started by the current command or run.** Capture the PID when starting it (for example `$p = Start-Process ... -PassThru`, or `$!` in bash) and stop exactly that PID, with its child tree if needed (`taskkill /PID <pid> /T /F`).
2. **The process that listens on one specific test port**, looked up by port, not by name: `27017` (`db:mem` MongoDB) or `3105` (E2E / `next start`). Resolve the owning PID of that port (`Get-NetTCPConnection -LocalPort <port> -State Listen`, or `netstat -ano` filtered on that exact port), then stop only that PID.

If no PID is known and no test port matches, leave the process running and report it; do not guess. Never stop a PID you did not start in this run unless it is the listener of one of the two ports above.
