---
name: start-planning
description: Start or refresh implementation planning. Use when the user asks to plan, to create or regenerate PLAN.md, or to revise the plan after a review. Verifies that TASK.md exists and is complete, picks the planner mode (1 create, 4 revise from PLAN_REVIEW.md), launches the planner agent and checks its output. Does not write application code.
---

# Start planning

Launches the `planner` agent (`.claude/agents/planner.md`) for the right mode, but only when the requirements exist. Optional argument: a mode number `1`–`4` to force a mode.

## Preconditions — stop and report if any fails (do not call the planner)

1. `TASK.md` exists in the repository root and is not empty. If missing, answer: *`TASK.md` not found — write it first (purpose, roles and main user flows, business rules, technology constraints, acceptance criteria, out of scope).*
2. `TASK.md` covers the required topics. Check the headings and content for each and list the missing ones: purpose / context · user roles · **main user flows** · domain model and business rules (state machine) · functional requirements · technology constraints · acceptance criteria · out of scope. If something is missing, ask the user whether to continue anyway; continue only on an explicit yes.
3. `.claude/agents/planner.md` exists.

## Pick the mode

| State of the repository | Mode |
|-------------------------|------|
| No `context/PLAN.md` | **1** — initial planning |
| `context/PLAN_REVIEW.md` exists with verdict `REVISE BEFORE IMPLEMENTATION`, or `READY WITH MINOR CHANGES` and the user asks to apply the minor changes | **4** — plan revision from the review |
| Plan exists, no review yet, nothing implemented | Do not replan: suggest `/plan-review` first |
| `PROGRESS.md` shows implemented increments and the user asks whether the plan still holds | **2** — forward validation |
| The user reports an increment that failed repeatedly | **3** — escalation (ask for the failure context) |

An explicit mode argument wins, except that Mode 1 must be refused when a plan already has `in_progress` or `completed` increments (it would overwrite real work).

## Launch

1. Call the `Agent` tool with `subagent_type: "planner"` and a self-contained prompt: the mode, today's date, the paths to read (`TASK.md`, `context/PLAN.md`, `context/PLAN_REVIEW.md`, `.claude/context/PROGRESS.md`), the output rule *write identical plan content to `context/PLAN.md` and `.claude/context/PLAN.md`, in parts for large plans*, the instruction to update `PROGRESS.md`, and a request for a final report under 300 words.
2. If the `planner` agent type is not available (agents load when the session starts — restart the session), tell the user. Use a general-purpose agent that reads `.claude/agents/planner.md` and follows the mode **only if the user agrees**, and make the changelog Author say `<agent> (stand-in for planner)`.

## Verify the result (run the checks, do not trust the report)

- `context/PLAN.md` and `.claude/context/PLAN.md` exist and are identical (`cmp`).
- Increment headings are consecutive from 1; every `Depends on` refers only to lower numbers; every increment has Goal, Scope, Files, Tasks, Expected outputs, Acceptance criteria and Notes; statuses are `pending` (unless `PROGRESS.md` says otherwise).
- `.claude/context/PROGRESS.md` has a new entry; the plan's Changelog has a new row with the right mode.

## Report

State the mode used, the increment count, key decisions and open questions, any failed check, and suggest `/plan-review` as the next step.

## Rules

- Never write application code.
- Never edit `TASK.md` or `context/PLAN_REVIEW.md` — if the spec is incomplete, say so.
- Never overwrite a plan that has started increments.
