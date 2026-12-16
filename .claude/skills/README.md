# Claude Skills

Custom skills for Claude Code. Each skill is a focused, reusable capability invoked on demand — distinct from agents, which orchestrate multi-step workflows.

[Back to .claude/](../CLAUDE.md)

---

## Available skills

| Skill | File | Description |
|-------|------|-------------|
| **start-planning** (`/start-planning`) | [`start-planning/SKILL.md`](start-planning/SKILL.md) | Checks that `TASK.md` exists and is complete, picks the planner mode (1 create, 4 revise from a review), launches the `planner` agent and verifies the result |
| **plan-review** (`/plan-review`) | [`plan-review/SKILL.md`](plan-review/SKILL.md) | Evaluator: compares `context/PLAN.md` with `TASK.md`, writes `context/PLAN_REVIEW.md` (mirrored to `.claude/context/`) and gives exactly one verdict — `READY`, `READY WITH MINOR CHANGES` or `REVISE BEFORE IMPLEMENTATION` |

---

## Adding a new skill

1. Create `NAME/SKILL.md` in this folder
2. Add YAML frontmatter with `name` and `description` (the description says *when* to use the skill)
3. Write the skill instructions in Markdown below the frontmatter: preconditions, steps, output, rules
4. Add a row to the table above
5. See [Claude Code docs — Skills](https://docs.claude.com/en/docs/claude-code/skills) for the full spec
