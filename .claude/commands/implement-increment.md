---
description: Implement one increment of context/PLAN.md with the implementation agent (user-invoked only)
argument-hint: <increment number, e.g. 1>
disable-model-invocation: true
---

# Implement increment `$ARGUMENTS`

Launches the `implementation` agent (`.claude/agents/implementation.md`) for one increment, but only when the increment is `pending` and everything it depends on is `completed`. This command writes no code itself.

## 1. Read the argument

`$ARGUMENTS` must be a single positive integer `N` (for example `12`). If it is empty, not an integer, or has more than one token, stop and answer: *Usage: `/implement-increment <number>`; pick the next `pending` increment whose dependencies are `completed`.*

## 2. Preconditions — stop and report on the first failure, do not call the agent

Run the checks with Grep, Read and Bash; do not rely on memory.

1. `context/PLAN.md` and `.claude/context/PLAN.md` exist and are identical: `cmp context/PLAN.md .claude/context/PLAN.md`. If they differ, stop and say so.
2. Increment `N` exists: search `^### Increment N — ` in `context/PLAN.md` (grep with `-A 4`; the heading is followed by the `- **Status:**` and `- **Depends on:**` lines). If it does not exist, report the highest increment number that does.
3. Its `Status` is exactly `pending`. Otherwise stop and report the actual status:
   - `completed` — already done, nothing to run.
   - `in_progress` — another run has started it or was interrupted; check `git status` and `.claude/context/PROGRESS.md` before changing anything.
   - `blocked` — read the `blocked` entry in `PROGRESS.md`, remove the cause, then set the status back to `pending` yourself (or ask) and run the command again.
4. Dependencies: the plan names them in the `Depends on` field (the plan's word for "Dependencies"): a list of increment numbers or `none`. For each listed number, read that increment's `Status`. All must be `completed`. If not, stop and list each dependency with its status, for example `Increment 3: pending`.
5. No other increment has `Status: in_progress` (`grep -n "Status:\*\* in_progress" context/PLAN.md`). If one does, stop and name it: increments are implemented one at a time.
6. The `implementation` agent type is available. If the `Agent` tool does not list it, tell the user to restart the session (agents are loaded at session start) and stop. Do not substitute another agent.

## 3. Launch

Call the `Agent` tool with `subagent_type: "implementation"` and a self-contained prompt that contains:

- the increment number `N` and its title (from the heading), and today's date;
- the instruction to implement **only** increment `N` and to follow `.claude/agents/implementation.md`;
- the paths to read: `context/PLAN.md`, `.claude/context/PLAN.md`, `.claude/context/PROGRESS.md`, `TASK.md`, `.claude/CLAUDE.md`, `.claude/rules/`;
- the reminder that on a blocker it must stop, set `blocked`, write `PROGRESS.md` and not start another increment, and that it must not commit or push;
- a request for a final report under 250 words.

## 4. Verify the result (run the checks, do not trust the report)

- Read the `Status` of increment `N` in both plan files; they must be identical (`cmp`) and be `completed` or `blocked`.
- If `completed`: `.claude/context/PROGRESS.md` ends with a `## [date] — Increment N: … — completed` entry that lists the acceptance criteria with evidence and the test results, and the plan has no other changed `Status` lines (`git diff --stat -- context/PLAN.md` and a search for added `completed` or `in_progress` lines). If the entry is missing or any other status changed, say so plainly.
- If the agent reports `completed` but a check fails, report the discrepancy and do not accept the result silently.
- Do not run the full test suite again yourself unless the agent's report is missing the results; it is the agent's job.

## 5. Report

State: increment `N` and its title; the final status; files changed; the test results; open questions or deviations. Then name the next step: after `completed`, optionally `/start-planning` with planner Mode 2 if later increments may be affected, then the next `pending` increment whose dependencies are `completed`; after `blocked`, the decision needed.

## Rules

- Only the user starts this command (`disable-model-invocation: true`); never invoke it on your own.
- Never write application code here, and never change an increment's `Status` yourself, except resetting `blocked` to `pending` when the user asks.
- Never start a second increment in the same run.
