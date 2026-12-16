---
paths:
  - "src/components/**/*.tsx"
  - "src/app/**/*.tsx"
  - "src/lib/**/*.ts"
  - "src/lib/**/*.tsx"
---

# UI components, forms and client state

- **Components come from shadcn.io/ui** (TASK § 6.1, UI-9): Base UI (`@base-ui/react`), Tailwind CSS token variables, `lucide-react`. Primitives live in `src/components/ui/` (Button, Input, Select, Combobox, Date Picker, Dialog, Tabs, Card, Sonner, Field). Do not add another component library, and do not restyle the copied files beyond tokens; a local change gets a "modified: reason" line in `src/components/ui/PROVENANCE.md`.
- **Installing a primitive:** CLI `npx shadcn@latest add @shadcnio/<component>` (the `@shadcnio` entry in `components.json` reads `SHADCNIO_TOKEN` from `.env.local`) or copy the files and packages from the component's **Manual** tab. The token is developer-only: never commit it, never read it in app code, never require it to build or test. After any CLI run review the diff of `package.json`, `tsconfig.json` and `globals.css`, and keep `typescript` at `~6.0.x`.
- **Form pattern:** `Field` + `FieldLabel` + control + `FieldError`. `Field`'s `invalid` comes from the shared Zod schema (`safeParse` on submit or blur) and from the server's `errors` mapped by field name. No form library.
- **Choosing a control:** Select for short fixed lists; Combobox for searchable pickers (pet, doctor, service, medication); Date Picker for dates; Dialog for the reason dialog and delete confirmations; Tabs and Card for the owner and pet cards; Sonner for transient confirmations only.
- **Messages:** a blocking message (guard reason, 403 / 409 detail, validation error) is always inline (`role="alert"` or `FieldError`), never toast-only.
- **Data:** fetch on the client with TanStack Query through `apiFetch`; query keys from `src/lib/query-keys.ts`; every mutation invalidates the affected keys. Import only `src/shared/**`, never `src/server/**`.
- **No business rules in the UI.** Render the server's `allowedTransitions` and `permissions`; show status names through `src/lib/status-labels.ts`; no status literals and no transition `if`s. Money input goes through `parseMoney`.
- **Accessibility is the test interface.** Every control has an accessible name (via `FieldLabel`), headings and labels match the contracts listed in the plan's increments, because Playwright uses semantic locators only. Keep label texts exactly as specified.
- **Next.js 16:** `params` in pages is a `Promise`; add `"use client"` only where state or events need it.
