# Claude Code Subagents

Custom subagents for Claude Code. Each agent is a specialised role with its own tools and model. Handoffs are driven by the main session (subagents cannot invoke each other).

[Back to .claude/](../CLAUDE.md) · [Requirements](../../TASK.md)

---

## Available agents

| Agent | File | Description |
|-------|------|-------------|
| **planner** | [`planner.md`](planner.md) | Reads `TASK.md`, researches the repository and writes the implementation plan as small ordered increments — never writes application code. Four modes: 1 initial plan, 2 forward validation, 3 escalation (re-scope), 4 plan revision from a review report |
| **implementation** | [`implementation.md`](implementation.md) | Implements exactly one `pending` increment of `context/PLAN.md` with its tests, verifies every acceptance criterion, records the result in `PROGRESS.md` and marks the increment `completed` in both plan copies only when everything passes. Started by the command `/implement-increment N` |

Handoff targets named in `planner.md` that are **not defined in this repository yet**: `code-review`, `test-runner`. Add them (see below) when needed.

---

## Workflow

```
/start-planning ──► planner (Mode 1) ──► context/PLAN.md (+ .claude/context/PLAN.md, PROGRESS.md)
                                              │
/plan-review (evaluator skill) ◄──────────────┘
      │  writes context/PLAN_REVIEW.md (+ mirror) with exactly one verdict
      │
      ├─ READY                          ──► /implement-increment N ──► implementation agent (one increment)
      ├─ READY WITH MINOR CHANGES       ──► /implement-increment N; close the listed minor changes on the way
      └─ REVISE BEFORE IMPLEMENTATION   ──► /start-planning ──► planner (Mode 4) ──► /plan-review again

after each implemented increment:  planner (Mode 2) validates the next increments against PROGRESS.md
after 3 failed attempts:           planner (Mode 3) re-scopes the increment
```

---

## Shared Context

All agents and skills read and write to the `context/` folders of this project:

| File | Purpose |
|------|---------|
| `context/PLAN.md` and `.claude/context/PLAN.md` | Ordered increments with acceptance criteria (two identical copies) |
| `context/PLAN_REVIEW.md` and `.claude/context/PLAN_REVIEW.md` | Findings and the verdict of the evaluator (two identical copies) |
| `.claude/context/PROGRESS.md` | Actual outcomes — what really exists after each step, including the Review → Revision cycle |

---

## Adding a new agent

1. Create `NAME.md` in this folder
2. Add YAML frontmatter with `name`, `description`, `tools` (comma-separated, e.g. `Read, Grep, Glob, Edit, Bash`), and `model` (`sonnet` / `opus` / `haiku` / `inherit`)
3. Describe handoffs to other agents in the body — Claude Code has no `handoffs` frontmatter
4. Add a row to the table above
5. **Restart the Claude Code session**: agents are loaded when a session starts, so an agent created mid-session is not yet available to the `Agent` tool
6. See [Claude Code docs — Subagents](https://docs.claude.com/en/docs/claude-code/sub-agents) for the full spec
