---
name: plan-review
description: Evaluate context/PLAN.md against TASK.md. Use when the user asks to review, audit or evaluate the plan, or after the planner created or revised it. Records findings in context/PLAN_REVIEW.md (mirrored to .claude/context/PLAN_REVIEW.md) and gives exactly one verdict — READY, READY WITH MINOR CHANGES or REVISE BEFORE IMPLEMENTATION. Read-only for the plan and the spec; writes no application code.
---

# Plan review (evaluator)

Compare the plan with the requirements, record the issues, assign one strict verdict. Optional argument: a focus area (for example `security`).

## Preconditions — stop and report if any fails

- `TASK.md` and `context/PLAN.md` exist and are non-empty.
- If `context/PLAN_REVIEW.md` already exists this is a **re-review**: keep the earlier report and its finding IDs.

## Inputs to read completely

`TASK.md`; `context/PLAN.md`; the previous `context/PLAN_REVIEW.md` (if any); `.claude/context/PROGRESS.md`; `package.json` and the installed versions when the plan makes claims about the stack.

## Mechanical checks (run them — do not eyeball)

1. Both plan copies exist and are identical (`cmp context/PLAN.md .claude/context/PLAN.md`).
2. Increment headings are consecutive from 1; every `Depends on` refers only to lower numbers (no forward references, no cycles).
3. Every increment has Goal, Scope, Files, Tasks, Expected outputs, Acceptance criteria and Notes for implementer; no `<placeholder>` text is left; statuses are valid.
4. Every acceptance-criteria checkbox of `TASK.md` and every requirement ID (UI-*, BE-*, DB-*), business rule and state-machine edge has an owning increment — build the trace table.
5. Claims about the stack or framework (versions, peer ranges, file conventions, APIs) are checked against `node_modules` docs, `npm view` or the repository — not taken from the plan.

## Review criteria (each gets a short section and a score 1–5)

1. **Requirements coverage** — entities, business rules, state-machine edges, functional requirements, acceptance criteria, out-of-scope respected.
2. **Atomicity and testability** — small ordered increments, concrete files, testable criteria, a named test (unit / integration / E2E) for each, no increment that can only be accepted "by eye".
3. **Stack and architecture conformance** — the constraints of `TASK.md`, the framework's real behaviour, layering, tooling compatibility.
4. **Security and RBAC** — roles and matrix, status codes, data exposure, authentication, uploads.
5. **Contradictions, assumptions and recommendations** — internal contradictions, unstated assumptions, defects in `TASK.md` itself (reported separately, not blamed on the plan).

## Findings register

One row per finding: `F-nn` (continue the numbering on a re-review) · severity · increment(s) · finding with evidence · recommendation.

- **High** — breaks correctness or acceptance: a `TASK.md` requirement or acceptance criterion with no owning increment or infeasible as planned, a contradiction that makes two increments incompatible, a malformed or inconsistent plan.
- **Medium** — should be fixed in the increment it belongs to; does not block starting.
- **Low** — polish.

## Verdict — exactly one of three strings, derived only from this rule

| Verdict | Condition |
|---------|-----------|
| `REVISE BEFORE IMPLEMENTATION` | At least one open **High** finding, or a `TASK.md` acceptance criterion without an owning increment, or the plan files are inconsistent or malformed |
| `READY WITH MINOR CHANGES` | No open High finding; the remaining Medium / Low findings, backlog items and unverified assumptions are non-blocking and are listed explicitly as "minor changes" with the increment that closes each |
| `READY` | No open High or Medium finding and no material unverified assumption; at most Low polish |

Never invent a fourth wording. If something material could not be verified, it is a listed condition and the verdict is at best `READY WITH MINOR CHANGES`.

## Output

Write `context/PLAN_REVIEW.md`, then copy it byte-for-byte to `.claude/context/PLAN_REVIEW.md`. Structure:

1. Title and header table: object reviewed, reference documents, date, method, **verdict row `**Verdict: <ONE OF THE THREE>**`** (uppercase, no extra words on that line).
2. Summary: scores per criterion, finding counts by severity, the blocking items (if any).
3. One section per criterion with the trace tables behind the score.
4. Findings register.
5. Defects found in `TASK.md` (if any).
6. Minor changes list (for `READY WITH MINOR CHANGES`) or required changes (for `REVISE BEFORE IMPLEMENTATION`).
7. What was verified and what was not; a reviewer-independence note (who wrote the plan, who wrote the spec, who reviewed).

On a **re-review**, keep the old report, append `## Re-review N` with a status table (closed / open / new per finding ID), and update the verdict row at the top.

## Handoff

`REVISE BEFORE IMPLEMENTATION` → `/start-planning` (planner Mode 4). Otherwise implementation can start; track the minor changes in `PROGRESS.md`. Append the verdict and date to `.claude/context/PROGRESS.md`.

## Rules

- Do not edit `TASK.md` or `context/PLAN.md`; only the review files and `PROGRESS.md` are written.
- Do not write application code.
- Report limits honestly: static review, what was not run, spikes still pending.
