# Claude Code Rules

Coding standards and guidelines that Claude follows when working in this repository. Each file applies only to the paths it lists, so a file gets the repository-wide [`CLAUDE.md`](../CLAUDE.md) plus the rule files whose globs match it.

[Back to .claude/](../CLAUDE.md) · [Requirements](../../TASK.md)

---

## Available instructions

| File | Scope (`paths`) | Description |
|------|-----------------|-------------|
| [`api-routes.md`](api-routes.md) | `src/app/api/**`, `src/server/services/**`, `src/server/http/**`, `src/server/auth/**`, `src/server/storage/**` | Thin Route Handlers, `withApi({auth})`, the single HTTP status order of TASK § 5.4, problem+json, allow-list views, Next.js 16 async APIs |
| [`state-machine-and-money.md`](state-machine-and-money.md) | `src/server/state-machine/**`, `src/server/audit/**`, payment / line-item / appointment services, `src/shared/appointment-status.ts`, `src/shared/total.ts`, `src/shared/money.ts` | One edge table with pure guards, financial invariants, atomic writes with the audit outbox |
| [`mongoose-data.md`](mongoose-data.md) | `src/server/models/**`, `src/server/db/**`, `src/server/seed/**`, `src/server/env.ts`, `src/instrumentation.ts`, `scripts/**` | Cached connection, start-up indexes, soft delete, UTC dates, seed safety |
| [`shared-code.md`](shared-code.md) | `src/shared/**` | Zod schemas shared by client and server, no server imports, strict objects |
| [`ui-components.md`](ui-components.md) | `src/components/**`, `src/app/**/*.tsx`, `src/lib/**` | shadcn.io primitives, the Field + Zod pattern, TanStack Query, accessible names, no transition logic in the UI |
| [`testing.md`](testing.md) | `**/*.test.ts(x)`, `tests/**`, `e2e/**` | Unit vs integration vs E2E, real MongoDB, semantic locators only, required suites |

---

## How scoping works

- **Repository-wide** — `.claude/CLAUDE.md` applies to every Claude session in the repo
- **Path-specific** — `.claude/rules/*.md` files apply only when working with files matching their `paths` glob patterns
- Both are combined when applicable — a route handler gets both the repo-wide and the API instructions

---

## Adding a new instruction file

1. Create `NAME.md` in this folder
2. Add YAML frontmatter with `paths` (list of glob patterns); omit it to apply the rule everywhere
3. Write the guidelines in Markdown below the frontmatter, keep them short and testable
4. Add a row to the table above
5. See [Claude Code docs — Memory & rules](https://docs.claude.com/en/docs/claude-code/memory) for the full spec
