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
