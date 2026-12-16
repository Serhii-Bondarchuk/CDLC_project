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
