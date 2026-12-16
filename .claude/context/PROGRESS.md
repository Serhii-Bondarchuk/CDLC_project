## 2026-12-16 — Planning Complete

Plan created with 33 increments (see `.claude/context/PLAN.md`, mirrored in `context/PLAN.md`). No increments started.

> Superseded by the revision below: the current plan has **43 increments**.

## 2026-12-16 — Plan Review (independent audit)

- Report: `context/PLAN_REVIEW.md` (mirrored in `.claude/context/PLAN_REVIEW.md`).
- Verdict: **approved with required changes**, 3.5 / 5 (completeness 4.0, atomicity/testability 3.0, stack/architecture 3.5, security/RBAC 3.5).
- 34 findings: 4 High (F-01 TypeScript 7 vs ESLint toolchain, F-02 financial dead end, F-03 non-atomic audit, F-04 UI increments without tests), 16 Medium, 14 Low.
- 7 defects found in `TASK.md` itself (review § 5.4).

## 2026-12-16 — Spec Fix (`TASK.md` revision 2)

- Payments: financial invariants and refunds (rule 14); R3 and T8/T9 require `paidAmount == 0`; payments/refunds immutable.
- T3 (clinical sign-off) restricted to the assigned Veterinarian; doctor reassignment by the Administrator (rule 13); `doctorId` optional at booking.
- New § 5.4 HTTP status code matrix (7-step evaluation order; 401/403/404/409/400 plus 405/413/415/500/503).
- Current-weight rule (§ 3.4); atomic status+audit (rule 2); BE-1 limited to the § 2 matrix; deactivated employee ⇒ 401.
- Dependencies: `typescript` pinned to `~6.0.3` in `package.json` (peer range of `typescript-eslint` / `eslint-config-next` is `<6.1.0`); `npm run build` verified.

## 2026-12-16 — Plan Revision (Mode 2) Complete

- Cycle: Planning (Mode 1, 33 increments) → Review → Revision (Mode 2) → **43 increments** (31 × M, 12 × S, no L). All `pending`; no increment started.
- Closed: all four High findings (F-01…F-04) plus F-05…F-12, F-16, F-17, F-18, F-21, F-22, F-26, F-29. Folded in: F-14, F-15, F-19, F-23, F-24, F-25, F-27, F-30…F-34. Deferred (reasons in the plan Overview): F-13 (login provisioning), F-20 (rate limiting / token revocation), F-28 (diagram generated from `EDGES`).
- Key design changes: single-document atomic audit via embedded outbox with idempotent projection (Increments 11, 18); refunds and the financial-invariant sequence test (Increments 20, 21); E2E infrastructure (Increment 29) before every feature UI increment, one E2E spec per UI increment (30–38); HTTP matrix suite and route inventory (Increment 26).
- Verified on disk: `context/PLAN.md` and `.claude/context/PLAN.md` are byte-identical; headings 1–43 consecutive; every `Depends on` refers only to lower numbers; all 40 `TASK.md` § 6.2 checkboxes are mapped in the plan appendix.
- Assumptions to confirm: 413/415 are evaluated after § 5.4 steps 1–5 and before step 7; Mongoose 9 pipeline-style `findOneAndUpdate` (spike in Increment 11); chip uniqueness index uses a mirrored `isDeleted` boolean (spike in Increment 4); an owner or employee created in the UI cannot log in (accounts come from the seed).
- Next: implementation starting at Increment 1 (or one more independent review pass of the revised plan).

## 2026-12-16 — Review Verification and Approval

- `context/PLAN_REVIEW.md` § 6 (Post-Revision Verification) added and mirrored: all four High findings (F-01…F-04) and the `TASK.md` defects closed; F-13, F-20, F-28 consciously moved to the backlog; verdict **APPROVED FOR IMPLEMENTATION, 4.8 / 5.0** (conditional on the spikes in Increments 4 and 11).
- `npm run build` passes (exit 0), `typescript@6.0.3`; temporary Playwright artifacts removed.

## 2026-12-16 — Amendment: shadcn.io UI component source

- `TASK.md` revision 3: UI-9 and § 6.1 fix https://www.shadcn.io/ui as the source of UI components (Base UI `@base-ui/react`, Tailwind CSS token variables, `lucide-react`; Field/FieldLabel/FieldError + shared Zod pattern; `SHADCNIO_TOKEN` is a developer-only CLI secret, Manual tab as fallback); new acceptance checkboxes (Frontend and Project-level), Out of Scope (Pro blocks, MCP server), § 8 note.
- `PLAN.md` (both copies, identical): **Increment 28** rewritten as "UI foundation: providers, API client, Tailwind and shadcn.io primitives" — installs Button, Input, Select, Combobox, Date Picker, Dialog, Tabs, Card, Sonner, Field into `src/components/ui/` (CLI or Manual), provenance table, `react-dom/server` label/ARIA tests, size S → M, depends on 1, 2, 3; `SHADCNIO_TOKEN` placeholder in Increment 2; usage notes in Increments 29–36; README section in Increment 43; new risks, success criterion, Architecture Notes sentence (still 8 bullets), appendix rows. Still 43 increments, none renumbered, all `pending`; sizes now 32 × M, 11 × S (`PLAN_REVIEW.md` § 6 quotes the earlier 31 × M, 12 × S).
- Facts taken from the site: Base UI default, CSS-variable tokens, `lucide-react`, CLI example `npx shadcn@latest add @shadcnio/button`, token read from `SHADCNIO_TOKEN` in `.env.local`, Manual tab per component, free components need an account. **Not stated on the site and left to the implementer:** registry URL, how the token is issued, Tailwind version, the `cn` helper, the licence name (recorded in the provenance table; re-check before distributing).
- Not changed: application code, `package.json` (Tailwind, Base UI etc. are installed by Increment 28).
