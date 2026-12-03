# claude4spec

> Plan the whole system before your agent writes a line of code.

[![npm](https://img.shields.io/npm/v/@inharness-ai/claude4spec.svg)](https://www.npmjs.com/package/@inharness-ai/claude4spec)
[![node](https://img.shields.io/node/v/@inharness-ai/claude4spec.svg)](https://nodejs.org)
[![license](https://img.shields.io/npm/l/@inharness-ai/claude4spec.svg)](./LICENSE)

`claude4spec` is a local-first planning layer for software built with AI agents. You describe the system as structured entities — endpoints, DTOs, tables, acceptance criteria, UI views — with typed relations and version history. Your agent then generates against the plan, not against chat logs.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/hero-dark.png">
  <img alt="claude4spec editor with sidebar, page editor, and agent chat" src="docs/screenshots/hero.png">
</picture>

## Why claude4spec

- **Structured plan, not prose.** Endpoints, DTOs, and database tables are first-class records with typed relations, tags, and version history. Your agent queries structure, not paragraphs.
- **The plan survives refactors.** Rename a slug — every reference updates. Edit a section — dependents are flagged stale. Impact is visible before the agent ships code.
- **Local-first.** Your spec is a directory of files in your repo, diff-able in PRs. No SaaS, no telemetry, no vendor lock-in.
- **Agent over MCP.** A built-in MCP server exposes entities to any MCP-aware client — Claude Code, Cursor, Windsurf — alongside the in-app agent.

## Install

```bash
npx @inharness-ai/claude4spec
```

Run it in a git repository: it founds or opens the workspace whose home is the repository root (`.claude4spec/workspace.json`), and in a directory without git it first asks whether to create a repository. Git is not optional: the server needs the `git` binary and every project lives in a repository, local or with a remote.

- `--global` opens the global workspace instead.
- `--cwd <dir>` founds or opens a workspace whose home is `<dir>`.
- `--yes` starts without questions (each default answer); consent to create a repository is the separate `--init-repo`.
- Without an interactive terminal a start that needs an answer stops with `TTY_REQUIRED` — pass `--yes` (and `--init-repo` where there is no repository yet).

Global install:

```bash
npm i -g @inharness-ai/claude4spec
claude4spec
```

## Requirements

- Node.js 20+
- For the in-app agent: no separate Claude Code install — the agent CLI ships with `@anthropic-ai/claude-agent-sdk`, a dependency of this package. A turn authenticates with the API key saved in agent settings, else `ANTHROPIC_API_KEY` or `CLAUDE_CODE_OAUTH_TOKEN` from the server's environment, else your local Claude Code login. The editor, entities, and graph work standalone.
- macOS, Linux, Windows.
- Zero extra cost if you already run Claude Code.

## CLIs

| Command       | Purpose                                                                        |
| ------------- | ------------------------------------------------------------------------------ |
| `claude4spec` | Found or open the workspace of this repository and launch the editor.        |
| `c4s`         | Read specification entities from the terminal (e.g. `c4s endpoint <slug>`).    |
| `c4s-mcp`     | MCP server exposing entities to MCP-aware clients (Cursor, Windsurf, others).  |

## How it works

Three layers, one mental model:

- **Pages** — plain `.md` files under `pages/`. Git-friendly, editable in any IDE.
- **Entities** — endpoints, DTOs, database tables, acceptance criteria, UI views stored in a single SQLite file with slugs, tags, full-text search, and a timeline of versions.
- **Bridge** — inline XML tags resolve entity slugs into rendered components in the editor and into structured data for the agent. Slug renames propagate across every page automatically.

Example page fragment:

```markdown
## User registration

The frontend calls <inline_mention type="endpoint" slug="create-user"/> with the payload:

<single_element type="dto" slug="CreateUserRequest"/>

The response matches any DTO tagged with `auth`:

<tagged_list type="dto" tags="auth" filter="or"/>
```

## References

Six XML reference types — plain tags in markdown, structured pointers for the agent.

| Type                | When to use                                                |
| ------------------- | ---------------------------------------------------------- |
| `inline_mention`    | A mention inside a prose sentence.                         |
| `single_element`    | A standalone card describing one entity.                   |
| `element_list`      | A hand-picked group of a single type.                      |
| `tagged_list`       | A dynamic, tag-filtered list of one type.                  |
| `tagged_list_mixed` | A multi-type list (endpoints + DTOs) grouped by type.      |
| `section_ref`       | A link to another section with a typed relation.           |

## Claude Code integration

Two skills install with the package:

- **`c4s-spec-reader`** — resolves XML entity tags (`<inline_mention/>`, `<single_element/>`, `<tagged_list/>`) in markdown pages into full entity data.
- **`c4s-brief-implementer`** — implements features described in self-contained briefs from `.claude4spec/briefs/`.

## Architecture

```
┌─────────────────────────────────────────────────────────────────────┐
│                    npx @inharness-ai/claude4spec                    │
│                                                                     │
│   ┌─────────────────┐   ┌─────────────────┐   ┌─────────────────┐   │
│   │    Sidebar      │   │     Editor      │   │      Agent      │   │
│   │  Pages +        │   │  prose +        │   │  in-app +       │   │
│   │  Entities       │   │  entity nodes   │   │  MCP server     │   │
│   └─────────────────┘   └─────────────────┘   └─────────────────┘   │
│            │                    │                      │            │
│            └────────────────────┼──────────────────────┘            │
│                                 │ REST + SSE + WS                   │
│                    ┌────────────▼──────────────┐                    │
│                    │    Local API server       │                    │
│                    └────────────┬──────────────┘                    │
│         ┌───────────────────────┼───────────────────────┐           │
│         │                       │                       │           │
│   ┌─────▼─────┐          ┌──────▼──────┐        ┌───────▼────────┐  │
│   │ Filesystem│          │   SQLite    │        │  Agent runtime │  │
│   │ pages/*.md│          │ entities.db │        │  (claude CLI)  │  │
│   └───────────┘          └─────────────┘        └────────────────┘  │
└─────────────────────────────────────────────────────────────────────┘
```

### Which Agent SDK actually runs

`@anthropic-ai/claude-agent-sdk` appears in this repo's `dependencies`, but **that version
number is not authoritative** and nothing here imports the SDK directly. It is declared only
to satisfy the peer dependency of `@inharness-ai/agent-adapters` (`>=0.3.0 <0.4.0`), which is
the library that actually drives the agent runtime.

The effective version is therefore chosen by `agent-adapters`, not by us — and when it is
symlinked for local development (`npm run deps:link`), its own `node_modules` wins outright.
Expect three numbers that legitimately disagree: what this repo declares, what a fresh
`npm install` resolves, and what a linked checkout loads. To move the SDK for real, move it in
`agent-adapters`; changing the range here only affects a fresh, unlinked install.

One consequence is worth knowing about, because it has bitten this repo once. From SDK
0.3.233 the task-tracking built-ins (`TodoWrite`, `TaskCreate`, `TaskGet`, `TaskUpdate`,
`TaskList`) are off by default on opus-5 and later, and claude4spec's live task-list panel
depends on them. The turn opts in explicitly (`autoApproveTools` in
`src/server/routes/agent-turn.ts`), so crossing that boundary is safe — which is why the
declared range is deliberately left open rather than pinned below it.

## FAQ

**How is this different from a general knowledge base?**
A general knowledge base stores prose. `claude4spec` is a planning layer with first-class entities, typed relations, slug-rename propagation, and impact analysis — none of which a prose tool gives you.

**Is it free?**
Yes — MIT-licensed. The in-app agent runs against your existing Claude Code session, so there is zero extra cost if you already run Claude Code. The editor, entities, and graph work without any agent.

**Isn't this just a wrapper around an agent?**
No. The editor, entity store, version history, and reference graph are independent of any agent. The in-app agent is one of several ways to interact — you can use the UI alone, or drive entities from Cursor / Windsurf over MCP.

**Does it support team collaboration?**
Through git — both `pages/*.md` and the SQLite file are committed alongside your code. Realtime collaboration (yjs) is on the roadmap, not in today's release.

**What happens when I rename an entity slug?**
The rename propagates across every `pages/*.md` file via the reference layer. Inline mentions, single-element cards, and hand-picked lists all update.

**How do I uninstall?**
`npx` installs nothing globally. To clean up a project, delete its `.claude4spec/` directory and `pages/`.

## Links

- Homepage: <https://claude4spec.inharness.ai>
- Landing page: [`site/index.html`](./site/index.html)
- Issues: <https://github.com/InHarness/claude4spec/issues>
- Changelog: [`CHANGELOG.md`](./CHANGELOG.md)

## Repository

This repository is a read-only mirror. Development happens in a private repository and every change is published here with its full history, so `main` only moves forward. Issues are welcome; pull requests opened here are not merged directly — describe the change in an issue instead.

## License

MIT — see [LICENSE](./LICENSE).
