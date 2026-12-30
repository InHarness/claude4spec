# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [2.2.47] - 2026-12-30

Covers 2.2.35–2.2.47: the intermediate versions were never published to npm.

### Breaking

- **A patch has a state instead of the `applied` flag.** `pending`, `applied` or `rejected`. `GET /api/patches` filters by `?state=` (`?applied=` is refused with 400), `c4s list-patches --status` takes `pending|applied|rejected`, and the agent tools return and filter by `state`. The `applied` field can no longer be written directly.
- **Skills are no longer read from `.claude/skills`**, neither the project's nor the one in the home directory. Skills and writing styles come from projects and plugins. "Save as local skills" and `POST /api/external-skills/local` are gone; the ZIP download and the CLI stay.
- **Project config version 7.** A config is saved as version 7 only when one of its commands has parameters. Older versions of the app do not load such a project, and a Remote Run of it needs `c4sVersion` 2.2.47 in `.c4s-runner/environment.json`.
- **Most agent turns have no shell.** Only the main chat keeps `Bash`, outside plan mode and with file access unlocked.

### Added

- **Project commands take parameters.** A command in `commands` can declare `params` and place them in `run` as `{{name}}`, so an agent can run a single test file without a separate command. Values are checked before the start and inserted as quoted shell words.
- **Full output of a command.** `run_command` returns a short excerpt, and the agent reads the rest with the new tool `get_command_output`.
- **Queue of workflow runs.** When another run holds the repository, a new run can wait for its turn: "Queue run" in the UI, `c4s run-workflow --queue`, and always when an agent starts it. A waiting run can be cancelled.
- **Rejecting a patch.** A patch can be rejected with a reason, by an agent or in the UI. The patch page and the release card show the state and the reason.
- **Releases by the codebase agent.** The agent of a codebase project can create a release of that project after you agree to it.
- **Changed files on the GIT page.** The workspace's GIT page lists the uncommitted files of the repository per project, between the repository state and the actions: one collapsible group per project with files, with a „Releases →” link to that project's releases list, then „Outside projects” without a link, and „N more files not shown” when the list is cut at 1000 entries. The list refreshes on `git:status-changed` and when the window regains focus; a failed read shows an error in place of the section while the rest of the page keeps working. New read-only endpoint `GET /api/git/changes` (M28), which takes no repository lock and creates no `index.lock`.
- Host API 2.6.0: `startSeededThread` accepts an optional `planMode`.

### Changed

- **Creating a release is the same everywhere.** A release made by an agent is now pushed too, like one made in the UI.
- **Time limits of commands.** The fixed 10-minute cap is gone: a command gets its own `timeoutSeconds`, shortened only when the agent's turn is about to end.
- `get_code_diff` without `to` compares with the working tree, untracked files included.
- `@inharness-ai/agent-adapters` 0.21.0.

### Fixed

- Opening a chat thread shows a loading state, and a failed load shows an error with Retry instead of an empty thread or a return to the list.
- "Fix it with Agent" starts with plan mode off, so the agent can make the repair.
- The server log no longer prints the full agent configuration of a turn.

[2.2.47]: https://github.com/InHarness/claude4spec/compare/v2.2.34...v2.2.47

## [2.2.34] - 2026-12-25

Covers 2.1.200–2.2.34: the intermediate versions were never published to npm.

### Breaking

- **Plugins, not entity types, are switched on and off.** The config key `entities` (a whitelist of types) no longer has any effect; `disabledPlugins` (a list of plugin package names) replaces it. There is no automatic conversion: a project that limited its types has to disable plugins instead. `GET /api/_meta/entities` changed shape accordingly.
- **Host API 2.5.0** (was 2.3.0). A plugin pinned to `~2.3.0` or to exactly `2.3.0` is skipped with `PLUGIN_HOST_API_MISMATCH`.
- **Artifact reads return windows.** `get_brief`, `get_patch`, `get_plan` and `get_run_input` no longer return a top-level `content` (nor `body` in `get_brief`); the text is in `windows[].content`.
- **`ask` is a question only.** The consulted project leaves nothing behind but the conversation: no plan, no brief, and no `Plan:` / `Brief:` lines in the answer.
- Remote Runs need c4s 2.2.30 or newer: raise `c4sVersion` in `.c4s-runner/environment.json`.

### Added

- **Agent project type.** An Agent orchestrates the projects you connect to it: it reads them and dispatches turns and workflow runs there.
- **Access between projects.** One `access` key in the project config says what a project may read, write or dispatch toward each other project. Refusals across projects share the code `ACCESS_DENIED`. The project config moves to schema version 6 on activation; `code.specProjects` and `skill.uses` become `access` entries, and `skill.contextTypes` is dropped.
- **Reading long artifacts.** An agent can ask for an outline, several line ranges at once, or pattern hits. A `hash` guard (`CONTENT_CHANGED`) stops it from mixing two versions of a file.
- **Quick brief implementation.** A new workflow template, `brief-implementation-quick`, works part by part. The thorough template now plans in two steps: waves first, then each wave. An empty Workflow project starts with a template picker.
- **Browser notifications** when a conversation needs you, with a switch in Settings → Appearance.
- **Remote Run stages.** The Remote Run page shows the stage tree of the workflow. `c4s run-workflow --wait` accepts `--progress-file <file>`.
- A screen for a single workflow run, opened from the Workflow runs tab.
- An agent can create a release when you explicitly agree to it in the conversation.
- Settings has separate Plugins and Sidebar menu cards.
- Plugin authors: named validators `kebab-slug` and `pascal-case`, and warnings about missing or suspicious tool declarations.

### Changed

- **Phones and tablets.** Focusing a field no longer zooms the page, the on-screen keyboard no longer covers the field you type in, and on a narrow window the chat takes the full width and has a close button.
- **Composer drafts** survive a refresh, a tab switch and a failed send.
- The chat thread list is grouped by artifact and no longer shows workflow threads.
- The system prompt opens with `<project>`, which carries the agent's role, followed by the new `<project_roots>` block. `<claude4spec_identity>` and `<project_type>` are gone.
- A project has only the system folders its type uses. Existing folders of other kinds stay on disk but are no longer indexed or committed.
- Read-only subagents decide which tools they may use from the tool's declared class, not from its name.
- Registering a project inside, or around, other projects names every conflicting project.
- The search time budget counts only the time spent on pattern matching, and `search_code` limits the pattern length.

### Fixed

- Agents on claude-code can ask you a question (`AskUserQuestion`) under soft path-scope too, and a question left unanswered no longer ends the turn after 10 minutes (`@inharness-ai/agent-adapters` 0.20.1).
- Fenced code blocks without a language render as blocks in chat.

[2.2.34]: https://github.com/InHarness/claude4spec/compare/v2.1.199...v2.2.34

## [2.1.199] - 2026-12-16

Covers 2.1.194–2.1.199: the intermediate versions were never published to npm.

### Added

- **Patches as workflow input.** Routes and DTOs accept the `patches` input kind. A new built-in workflow template, `patch-application`, applies a patch.
- The patch screen has Run workflow, a last-run badge and Cancel. Patch rows on the releases screen show the same badge and Cancel. A Remote Run with a patch input links to the patch screen.
- Adding, detaching or purging a project in the UI commits and pushes `workspace.json`.

### Changed

- **Plan mode does not delegate out of plan mode.** In a plan-mode turn, `runTransagent` refuses a delegation without `planMode: true`, and `run_workflow` refuses to start a run. Both return `PLAN_MODE_DELEGATION_DENIED`. The plan-mode prompt block says to call with `planMode: true` only.
- The detach and purge confirmations describe what happens to a home workspace.
- A Remote Run task records the artifact kind of a plan as `plans`.

### Fixed

- Fresh projects, and every Remote Run container, failed to create threads with `table chat_thread has no column named delegated_by`: the plan cutover rebuilt `chat_thread` without the column. The rebuild now keeps it and refuses to drop any column, and migration 078 adds `delegated_by` back to affected projects.

## [2.1.193] - 2026-12-16

Covers 2.1.170–2.1.193: the intermediate versions were never published to npm.

### Added

- **Workflow dispatch from agents.** A new `dispatch-tools` server lets an agent start, answer, stop and read workflow runs. Run updates arrive in the dispatching thread as messages, with a delivery log and a wake-up limit. Project types carry the `workflow-dispatch` capability (Specification projects excepted).
- **Delegated threads.** `runTransagent` opens and continues a top-level delegated thread, also in another project. `chat_thread` records `delegated_by`, and migration 076 converts old transagent bubbles. The thread shows a delegation panel with abort, a timer and the agent's questions.
- **Replying to Remote Runs** from the run windows and from `c4s run-remote`. The answer wakes the dispatching thread.
- `release_diff` returns changed entities as hunks. Pass `entityView: 'full'` to get whole entities.
- The shadows screen shows the state of each Remote Run.
- The sidebar has a Shortcuts slot with links to Plans, Briefs and Releases.
- On phones, below 768 px, the sidebar can be hidden and overlays fit the screen.
- Plugins declare subagents through a new column in the context-type registry. The plugin envelope accepts `contextTypes: []`.

### Changed

- **The `ask` context type is now `pages_reader`.** It has no alias. Existing `ask` threads are migrated. Plugins, MCP tools, skills and `c4s` use the new name.
- Workflow engine: node tools come from the pin, `submit_result` is announced in the first message, and nodes take the context-agent posture. A node's run conditions are checked before it starts. A node that cannot run reports `waiting: node-unrunnable` instead of `WORKFLOW_UNAVAILABLE`. A stop now writes its own commit instead of the waiting commit.
- The `turn` operation class is split into `transagent` and `runs`. Workflow sub-threads lose transagent and runs but keep peer. The catalog checks `opClass` against each operation record's `klasa`.
- Plans depend on their own `plans` capability. A workflow artifact is isolated in its thread and declared as not a source of truth.
- `brief-implementation`: each fixer round makes its own commit. The `close` node of `plan-execution` puts the items that need a human in `decisions` instead of writing a follow-up plan.
- Remote Run and workflow-run lists no longer wait for refs to be fetched. They detect the repository once per call and query hosts with supervision timeouts (connect 2 s, headers 3 s).

### Fixed

- `listShadows` takes the detected repository, so `list_runs` detects it only once.

## [2.1.169] - 2026-12-14

Covers 2.1.159–2.1.169: the intermediate versions were never published to npm.

### Added

- **Multiple code roots.** Every `roots[]` entry has a required `kind` (`pages` or `sources`), and a project can hold several `sources` roots. Code tools (`get_code_file`, `list_code_tree`, `search_code`, history, and write/move/delete) take a required `rootId`. Search results are grouped by root. The Directories card has one accordion per code root and a Roots element. Shadows classify and preview files by root.
- **Cross-project reads.** Seven reference tools and six entity tools take an optional `project` parameter, and so do both c4s-reader MCP mounts. A new project-addressing admission step returns `PROJECT_*` codes. spec-explore and `ask` get rules for reading across projects.
- **Workflow runs in the chat list.** The thread list has tabs, including Workflow runs, backed by the new `GET /api/workspace/workflow-runs`. That endpoint merges local runs and Remote Runs.
- **Runner hosts page.** Runner hosts moved from the settings card to `/workspace/hosts`. A Hosts button in the rail footer shows the combined host state.
- **Infinite `/plans` list** with a run badge (the latest run that started) and Cancel. `list_plans` is paged (`applied`, `limit`, `offset`, `total`, `hasMore`).
- `brief-implementation`: a remedy loop after an `incomplete` audit verdict (`auditRounds`), and a `followUp` node that writes a follow-up brief and marks the brief implemented.
- The artifacts list route accepts declared `search`/`order` parameters and rejects undeclared ones with 400.

### Changed

- **Soft file-scope enforcement only.** `claude_sandbox` is no longer enabled. `SANDBOX_REQUIRED` gates are removed, along with `pathScopeStrength` and `hardSandboxRequired`. Settings show a soft-enforcement badge.
- The chat thread list is sorted by `listedAt` and grouped by date and by artifact. Each row has one leading status icon. An unread thread scrolls to the start of the last agent text block.
- The `<project/>` prompt block has a `codeRoots` attribute, and the code-mode templates use it.

### Fixed

- Timestamps in the chat overlay thread list no longer wrap.

## [2.1.158] - 2026-12-13

Covers 2.1.131–2.1.158: the intermediate versions were never published to npm.

### Added

- **Workspace git page.** A GIT button at the bottom of the type rail opens `/workspace/git`: repository state, Fetch, Sync, a new Push and a short history. Every committed release is pushed to the current branch; a branch without an upstream stays silent.
- **Type rail.** A narrow strip at the window's left edge with Home and one button per project type (Specs, Code, Skills, Styles, Workflows); each space reopens its last project. Project lists and the switcher sort alphabetically.
- **`codebase_chat` (M05).** A Codebase project has one conversation mode: ask how the code works or report a defect, answered from the code and the released specification, with a triage bucket (`code-fix` / `spec-fix` / `in-sync`) and, only with consent, a brief or patch. `code_reader` consults other projects through `ask`.
- **Chat thread list.** A full-overlay list of threads with live state (working, needs input, unread result), pushed by the new `thread:changed` WebSocket event; threads are marked read on enter, focus and turn settle.
- **Workflow node types (M66, M71–M73).** A node type registry drives the engine, the run file and the graph views: `forEach`, `branch`, `loop`, `wait`, `end`, `context-agent`, `checks` and `commit` nodes; a read-only node explorer; `GET /api/workflow-node-types`.
- **Large runs are readable.** `get_run_overview` returns an instance index with sizes, `scope` and explicit truncation; also `?view=operation` on `GET /api/workflow-runs/:id` and `c4s run-overview` / `c4s run-diff`.
- **Release over a running workflow run.** A person sees the running run in the create-release dialog and can release anyway; agents still get `RELEASE_WORKFLOW_RUNNING`. The `workflow_editor` agent can release after explicit consent.
- **Shadows screen:** per-project filter, file diff previews for code-root projects, and the patches and briefs a shadow changes.
- Continue an interrupted Remote Run from the workspace UI (`POST /api/workspace/runs/:runId/continue`).
- Bounded host directory listing with a `New folder` action (`POST /api/workspace/fs`).
- `--remote-url` flag overriding the production remote API address.

### Changed

- **The app no longer manages branches.** Release and shadow-accept commits always land on the current HEAD; branch listing, checkout, `git.commitTarget`, `git.switchAfterRelease` and `git.syncPushOnRelease` are gone. The header branch badge and the `#git` settings card are removed.
- **Remote account and Anthropic API key live in the workspace.** Login is done once on `/workspace/settings`; the session and the key are encrypted records in the workspace entry of `~/.claude4spec/workspaces.json`. Existing per-project keys are adopted automatically.
- **Remote Runs list does not block on the network.** Final states are cached (`remote_run_outcome`), shadows are read from local refs and refreshed by a non-blocking fetch; unknown rows show a `pending` shadow status.
- Every app write (code write tools, the workflow run file) goes through the record store, so the UI gets `file:changed` and files are never half-written.
- `plan-execution` ends with a `close` node: it always marks the input plan applied and moves leftovers into a follow-up plan instead of ending `partial`.
- Agents and skills get a precise definition of a patch: unfinished or out-of-scope work is not one.
- Shell: branding sits on the rail, the sidebar header is one bar, and the project directory is no longer shown in the header or welcome list.
- Plugin Host API 2.3.0 (`codebase_chat` in `ContextType`).

### Fixed

- Server timestamps are parsed as UTC: fresh threads show `just now` instead of `1h ago`, and lists no longer show `Invalid Date`.
- Scrolling to a section anchor lands on the heading after XML tag content loads.
- The `brief-implementation` auditor no longer reports the unset `implemented` flag as a gap.

## [2.1.130] - 2026-12-09

Covers 2.1.126–2.1.130: the intermediate versions were never published to npm.

### Added

- **Workflow project type (M70).** A `workflow` project holds a workflow description (`c4s-workflow/1`: context-agent, checks, commit, wait, branch, forEach and loop nodes joined by ports and edges), released like any other project. A graph view of the workflow, the `workflow_editor` context type with `update_workflow_description`, a template catalog with `brief-implementation` and `plan-execution`, and import of a template into a Workflow project.
- **Workflows from released Workflow projects.** The workflow registry reads the description from the newest release marker of each Workflow project; a run starts and resumes from that release's tree, and a Remote Run orders a workflow by its project and release marker.
- Run workflow, Implement and run badges on briefs and plans.
- `agent.hardSandboxRequired` in the project config, shown on the #agent card and in the composer when a conversation needs a hard sandbox.

### Changed

- **The workflow engine is a graph executor (M66).** Run file v3 holds a cursor and node instances keyed by instance path; sub-thread pins are `{ runPath, node, path }`; node results are validated against the node's result schema; the report comes from the description's `outputs` with `runState` and `endReason`; commits carry instance-path trailers. The run panel renders the tree of node instances; `GET /api/workflow-runs/:id/diff`.
- `brief-implementation` and `plan-execution` run as graphs from their templates; the code declarations of workflows are gone from the run path.
- Turn policy: built-in tool groups are a keep-list; exclusive subagent spawning; plan-mode lists and the `<builtin>` prompt line derive from the turn policy. A hard sandbox is required only from turns that keep a built-in group; `code_reader`, `brief_implementation` and `workflow_editor` turns run on a host without one.

### Removed

- The step model of workflow runs (`steps`, groups, whole-run result). Run files from earlier versions are refused.

## [2.1.125] - 2026-12-08

Covers 2.1.112–2.1.125: the intermediate versions were never published to npm.

### Added

- **Workflow engine (M66).** Plan execution and brief implementation run as declared workflows: a node graph with steps, checks and a fixer loop, group/step gates, finalize, resume and stop. `c4s run-workflow <name> <artifact> [--new] [--wait [--handoff <file>]]`, `run-workflow --resume <id>`, `c4s stop-workflow <id>`; workflow run screens, a thread panel and a run report.
- **Remote Runs for any workflow (M55).** One order shape for every workflow, continuation that resumes the parent run, two-phase cancel, a Remote runs screen at `/workspace/runs` (`GET /api/workspace/runs`, cancel action, `list_runs` operation), and order toasts. The master refuses an environment recipe pinning c4s below 2.1.116.
- **Machine readiness (M31, M11).** `c4s wait-ready`, workspace-level command mode with server waiting, `c4s convert-to-workspace`; the Docker container starts a workspace. Runner protocol v2 (M54).
- **Codebase projects.** Briefs live in the Codebase project's `briefs` root with an `origin`; brief threads in Codebase projects; external skills carry both the Codebase and the specification identity; patches pin to a specification release.
- **Releases in every project type**, with a `files` dimension in the delta; shadows of all projects on one workspace screen with multi-project accept.
- Project command registry (project config schema v5); workflow checks run through it.
- Plugin pool diagnostics: package status with codes, base and overlay load status.

### Changed

- **A release is a fixed point in time.** Its state is the tree of its marker commit; work committed after the newest release stays unreleased until the next one, and `release_diff(latest, current)` shows it. Pull is gone from Release Detail, the repair dialog, git settings and `GitService`.
- `release_diff` builds snapshots from the delta only and reads files with one `git cat-file --batch`.
- Plugin trust has no confirmations; trust is exported and imported with the workspace.

### Removed

- The separate implementation loop (`c4s implement`, `/api/implementations`, its views and storage): brief implementation runs on the workflow engine (`run-workflow brief-implementation <brief>`).
- The semantic audit backend of `c4s-plugin-ac`; the `ac-audit` subagent assesses criteria without it.

## [2.1.111] - 2026-12-02

Covers 2.1.89–2.1.111: the intermediate versions were never published to npm.

### Added

- **Brief implementation loop (M65).** A server-side loop implements a brief in waves and units with builder, verifier and reviewer roles; `/api/implementations`, the implementation list and page, loop checks (`settings.checks`), a final report, and `c4s implement <brief> --wait --handoff <file>`.
- **Brief-implementation Runs (M55).** A Run can be ordered with a brief (agent definition of the command kind, brief columns in the Run registry, branch publishing via `publishBranch`), and a brief's Run can be cancelled.
- **Codebase projects (M64, M22).** The `code-write` capability next to `code-root`; spec-project consent and the `#spec-projects` card; the Spec briefs view; read operations on declared spec projects; a workflow-implementer skill renderer and local saving of external skills.
- **Shadow review.** Reject next to Accept on the Shadows tab; conflict preview with three versions; per-file diff preview of files outside the specification; plan files and plan proposals carried by a shadow and applied on accept.
- **Server defaults for model and reasoning level**, used by `c4s ask`/`c4s agent`, MCP ask and the thinking control.
- `smart_replace` file editing for the builder role; code file reads return a sha256 of the content.

### Changed

- **Git is detected, not switched on.** The project must live in a git repository; git services, shadows, code history and Runs follow the detected repository; releases are read from git only; the Git card has no main switch.
- Optimistic concurrency for entity writes by file hash.
- `plan-execution` agent definition up to v10 with a declared Run write scope; the human-decision catalog no longer covers plan and brief marking.
- Version history: at most one version per save and none for flag-only or header-only writes; the release commit stages only writable roots; root kinds no longer carry a gitignore flag.

## [2.1.88] - 2026-11-15

Covers 2.1.69–2.1.88: the intermediate versions were never published to npm.

### Added

- **Host API 2.2.0 (M33).** Ends the stabilisation phase: API additions now bump the minor version. Plugins that declare `^2.2.0` load from this version on.
- **Project types and capabilities (M57–M60).** Projects register with a type; the type registry (`GET /api/workspace/project-types`) gives capabilities, and without `entities` or `briefs` nothing entity- or brief-related exists. Project creation page with type cards, an onboarding wizard per type, and project lists grouped by type in registry order (M31, M52).
- **Context-type registry, stage 1.** Chat shell, subagents, system prompt composition and child-thread dispatch follow the project's registry row; a separate consultation entry when opening a thread (`entry=consultation`).
- **Patch threads from the terminal (M11, M23).** `c4s agent --ct patch --patch <path>` and `c4s list-patches`; `mark_patch_applied` outside the human-decision catalog; `plan-execution` v5.
- **`<remote_execution>` system prompt block (M55)**, and the Run registry records the ordering thread and the Run's project and plan.
- **Images from tool results** in the chat tool card (M53).

### Changed

- **Plugin tool classes (M44, M48).** A plugin server's operation class comes from the base layer of the envelope; the plan-mode "Do not call" list follows effective class and effects; one host-tool record shared by the profile gate and the plan-mode list.
- `release_diff`: floor and retry without entities for single-section windows, wide-window hint.
- Shadow supersession, ancestor record release, canonical project paths in the registry, and separate stdout/stderr streams for `c4s` commands (patches from 2.1.67–2.1.68).

## [2.1.68] - 2026-11-04

Covers 2.1.65–2.1.68: the intermediate versions were never published to npm.

### Added

- **Continuation Runs (M55).** `run_remote` takes `fromRunId` and `instruction` to continue an earlier Run from the tip of its shadow ref. The base is that tip, and no plan is published. The master refuses a continuation before writing the record when the parent is unusable (`RUN_PARENT_*` codes), or when the parent's host lacks the `run-continuation` capability. `get_run` reports `resultSha`, `parentRunId` and the shadow's `supersededBy`.
- **Shadow supersession and chain accept (M28, M17).** The shadow list and the shadow read compute `supersededBy` from the commit graph. Accepting a superseded shadow is refused with `ACCEPT_SUPERSEDED`, and its Accept is inactive on the Releases screen. Accepting the end of a chain releases the record directories of its ancestors.
- **`plan-execution` agent definitions v3 and v4.** v3 adds a catalog of human-decision operations (tag `decyzja-czlowieka`). v4 adds the obligations of a continuation Run. Both require c4s 2.1.67 or later in the Run's environment recipe (`RUN_C4S_VERSION_INCOMPATIBLE` otherwise).
- **Registry commands without a server.** `c4s register-home`, `c4s confirm-skill-uses` and `c4s trust-plugins` write the workspace registry. A registry entry with a home directory keeps trust per project: plugin consent and confirmed skill attachments.
- **Skill attachment confirmation (M52).** An attachment from `skill.uses` resolves only after its name is confirmed on this machine. Confirmation uses `PUT` uses-confirmation, and the `#skills` card shows a row flag, a marker and an action.
- **Local consent in a Run order.** A Run order carries the local consent of the Run's project only when the paths match. Warnings come back in the response, and `get_run` gives a hint to the reason.

### Changed

- **Client address (M31).** The client builds a request address by replacing the API segment with the project prefix; `/api` after the prefix is a 404.
- Non-content ranges (M51), full reads (M06, M19), raw JSX in the editor (M20) and registration with an envelope (M13).
- Headless question and CLI via the SDK (M05). A runner host with an incompatible protocol is reported as such (M54). The Run order carries its project (M55).

## [2.1.64] - 2026-11-01

Covers 2.1.12–2.1.64: the intermediate versions were never published to npm.

### Added

- **Runs (M55).** A top-level chat agent can order a plan or a prompt to run in shadow mode on an external runner host with `run_remote`, hand the conversation back before the work ends, then poll it with `get_run` and stop it with `cancel_run`. The result reaches the master only as a shadow a human accepts. The `run-tools` MCP server is mounted only in a top-level chat thread. A workspace with a home directory gets its own SQLite database with a separate migration chain.
- **Runner hosts (M54).** The workspace settings card `#runner-hosts` and `/api/workspace/runner-hosts` register external `c4s-runner` hosts. The server authenticates with a token (stored encrypted, masked in the UI), keeps a listening connection to each host and shows its status.
- **Shadows.** Foreign, not yet accepted versions of the specification live under the shadow ref namespace. The Releases screen gains a Shadows tab with a trial-merge diff and Accept (`POST /api/shadow-accept`), which ends in a new release and a merge commit, or in the state from before the click on any failure before the point of no return. Work in progress in `plans`, `briefs`, `patches` and `skills` blocks an accept only when it collides with the shadow's paths; pending changes in release content still block it.
- **Team-defined sidebar layout (`elementsMenu`).** A committed project config orders, groups and hides entity types in the ELEMENTS section; it is edited on the `#entities` settings card.
- **Plugin testing harness.** `createPluginTestApp` under `@inharness-ai/claude4spec/plugin-testing`.
- **`c4s agent --plan <planPath>`** starts an execution turn on an existing plan; `c4s create-plan` prints its threads.
- **Unreleased-changes counter.** One number behind the Compare tab label, the create-release warning and the release banner.
- **Plugin UI kit.** `refLookup` / `useRefLookup` and `EntityRefValue` for `ref: <type>` fields across packages, `tagLookup` in `renderRow` props, a public `Tag` type, and the `--text-sm` / `--text-xs` / `--text-2xs` theme tokens. The kit catalog is kept as `ui-kit-component` records.
- Artifact detail projections and whole-file artifact screens.

### Changed

- **BREAKING (plugin authors, `@c4s/plugin-runtime/ui`): `Badge` is a value marker only; tag chips are the new `TagChip`.**
  - `Badge` loses the props `color`, `active`, `onClick`, `onRemove` and `dot`, and is no longer reachable with Tab: it has no button role, no dot and no click. Its text defaults to `var(--c-ink)`; `foreground`, `mono`, `minWidth`, `small` and `variant` stay.
  - Move tag chips to the new catalog component `TagChip` (`label`, `color`, `active`, `small`, `onClick`, `onRemove`; group `actions`, `experimental`, `presentational`). It draws the leading dot in `color`, is a Tab stop with Enter/Space activation when it has `onClick`, and its "×" (`aria-label="remove"`) never reaches `onClick`.
  - Read-only values (an enum value, a count, a state) stay on `Badge` without the removed props — a former `color` of a marker moves to `foreground`. Editable values go to `EnumBadgePicker`, actions to `ActionButton`.
  - `Badge variant='broken'` puts ⚠ before the label (red ink and hairline, winning over `foreground`).
  - A broken entity chip (`renderChip` with `entity === null`) is `<Badge variant="broken" label={slug} />` and is not clickable — `onOpen` stays in `EntityChipProps` but is not wired in that branch.
  - `TagFilterBar`, `TagPicker` and `EntityListRow` draw their chips with `TagChip`; their props are unchanged. `TagPicker`'s collapsed "+N" control is a ghost `ActionButton`.
  - `hostApiVersion` is unchanged: both components are `experimental`.
- **`@inharness-ai/agent-adapters` 0.9.13 → 0.10.0** (one copy, forced via `overrides` so `agent-chat` shares it).
  - The scheduling tools (`ScheduleWakeup`, `CronCreate`, `CronList`, `CronDelete`) are no longer listed in the system prompt's built-in inventory or plan mode's "Available" line — the adapter always suppresses them, so the prompt no longer advertises tools the model can never call.
  - MCP tools are callable under soft path-scope (no OS sandbox) without "don't ask mode" refusals; shell and web stay withheld.
  - A plugin registering an MCP server under the CLI-reserved key `workspace` is refused at registration with an explicit error.
- **Project contexts build in the background.** The server listens immediately and builds the contexts of all workspace projects one at a time, from a priority queue with five project states.
- **Plugin frontends are served per project.** Each project has its own frontend manifest; project-local overlay assets sit under a project prefix behind a trust gate read live.
- **Workspace-bound MCP takes `project` per call,** not per connection, and a workspace mount can no longer take the process down.
- **Chat contract.** Agent Runtime (M05) and Agent Chat Shell (M53) are split; stream ends, the replay header, migration batches and role validation are settled; the plan-mode toggle shows a "checking" state until enforceability is confirmed.
- **`c4s` error and addressing surface.** Peer consultation through the MCP `ask` tool stays in the serving workspace when `workspace` is omitted; the `--server` hints and argv `INVALID_ARGS` are consistent. Reserved names (`current`, `initial`, `null`) always mean states, not releases.
- **List screens.** `EntityListHeader` has an explicit shrink order, `TagFilterBar` keeps to one line with a "+N" popover and narrows by `entityType`, `/tags` uses the kit header and empty state, and version history names releases. A sidebar side menu opened on hover is a preview; one opened by click is pinned.
- Operation catalog rows follow the `spec-operation` records in every channel; pages read and write with unparsable frontmatter tolerated.

### Removed

- **BREAKING: remote publishing.** Release push (M25), clone (M27) and the tar.gz bundle are gone; a release goes out through `git push`.
- **BREAKING: the `mcp-tool` entity type is no longer part of the host.** A project that needs it brings it through a project-local plugin.

### Fixed

- REST tag create, update and delete broadcast `tag:changed`; `/tags` re-reads the type registry after plugin boot and lists only non-zero per-type counters.
- The chat tab that ordered a Run does not reload on its own plan publication, so its turn's stream is not cut.
- The project switcher popover is bounded in height and scrolls.
- `refLookup` maps rebuild when the plugin registry changes.

## [2.1.11] - 2026-10-09

### Changed

- **BREAKING (MCP, REST, UI): a release is addressed by its name only.** MCP release tools take `releaseName` / `fromReleaseName` / `toReleaseName` and refuse numbers; REST `/api/releases/:name` never parses the segment as an id, and restore works by name; `/api/release-pushes` takes `{ releaseName }` / `?releaseName=`; the UI routes to `/releases/$name`, and a rename re-keys the screen. The names `initial` and `null` are reserved; a missing release is `RELEASE_NOT_FOUND`.
- **Release reads go through one core operation** shared by MCP, REST (`?view=operation` on list, snapshot and diff) and the new CLI commands `c4s release-list`, `c4s release-show` and `c4s release-diff`. `release_diff` gains a `slugs` filter (one entity type), a section window and a stepped `truncationHint`. Releases are ordered on the release axis by `created_at`, and briefs are listed on that axis.
- **One root registry with kinds.** Pages, entities, releases, plans, briefs, patches and skills are root kinds; `config.json` holds only user roots, the agent's file scope and git sync follow the registry, and discovery addresses only `pages` roots.
- **Page editing:** `get_page` returns a page as a collection of sections within a response budget under the MCP ceiling and refuses a stale range on every channel; literal `update_page` reports `ANCHOR_LOSS`; section batches (`update_sections`, `update_plan({edits})`) claim disjoint spans; unknown JSX regions are excluded in `.md` files too.
- One XML markup registry (M51) shared by server, editor and chat.

### Added

- **Spec skills (M52).** A system root `skills` (`.claude4spec/skills`) with a sidebar accordion and editor, an MCP server `spec-skill-tools` with `update_skill_file`, a `spec-skills` command source in the chat composer (`/skills`, `skill_ref` chips), a project exposed as one skill to mounted projects, and the built-in `c4s-plugin-skill-author` envelope. The slash framework takes registered command sources, and the skill registry collects entries from `SkillSource` sources.
- **Git fetch and sync from the remote (M28).** Header Fetch/Sync actions with the last-fetched time and ahead/behind status (`POST /api/git/fetch`, `POST /api/git/sync`, `git:status-changed` WS event), one HEAD-change pipeline that reloads the project, and a non-fast-forward push rejection as its own recovery kind with Sync offered.
- Patch thread tools `get_patch` and `mark_patch_applied`.
- **Workflow brief — a second brief genre in the `layered-vertical-slices` style.** For a change too large for one implementation pass (an initial window, or a release that touches many modules), a brief thread can write a *plan of work units* instead of an inlined narrative. Each unit carries:
  - a goal — one or two sentences on what changes in the system once it is done;
  - a reading recipe — what to read at the release window, grouped rather than spelled out as commands: pages with per-read section ranges, entities by type and slug (criteria included, under their own type). The window and project identity are stated once and the skill builds the `c4s release-diff` commands, so the implementation stays on the window even after the specification moves on. A part a unit must not build yet is marked `not yet` → the later unit that `completes` it;
  - its blocking dependencies on earlier units.

  Units are designed, not projected from modules: data before its consumers, stubs avoided by how units are cut, and a wave 0 only for an initial window. They are ordered in waves, with a stub ledger that is usually empty. The brief carries no loop protocol. It points at the `c4s-workflow-implementer` skill, and the delta brief stays the default. When the user asks for a workflow brief, the style routes there directly; when the map is large, `workflows/brief.md` offers it before writing anything. `BRIEF_RULES` gains the one exception this needs: a plan genre the user asked for refers through the `c4s` CLI instead of inlining.
- **`c4s-workflow-implementer` skill (local, `.claude/skills/`)** — the loop that implements a workflow brief:
  - set-up checks the connection to the specification, parses the brief once into `.c4s-impl/state.json`, and materializes one prompt per role;
  - the skill names no entity type: set-up asks the project for its types (`c4s catalog`, `c4s describe`) and plans, per type the recipes read, its role (criteria, built, context), its counterpart in the repo and the test that proves its shape — shown to the user once, to correct;
  - the brief's content is checked where each unit reads it: a read that does not hold blocks that unit with a deviation while the others go on; the only global check is a green suite before the first unit when resuming an existing repo;
  - fresh implementer (with a split mode), verifier, reviewer and system-verifier runs;
  - code review in the loop (`off | per-unit | per-wave`), where blocking findings reopen their portion;
  - gates, and deviations shipped as `c4s create-patch`;
  - user defaults in `defaults.md`, and adapters for a Claude Code session, Claude Code headless and Codex, with a reference driver (`driver-reference.mjs`, with `--dry-run` and a stub adapter).

  `c4s-brief-implementer` hands a workflow brief over to this skill. The generated template stops and tells the user when the skill is not installed. `PATCH_KINDS` is now exported from `src/core/briefs`.

### Fixed

- A created entity whose embed failed is reported instead of silently dropped; host broken chips read `[broken: <slug|type>]` with the cause in the tooltip.
- The event loop is no longer blocked by context-cache eviction thrash and release snapshot blob reads.
- The `/` slash palette in the chat composer now opens above the caret when there is no room below it, like the `@` mention popup. Both popups share one placement function and re-measure as the listing changes height.
- Agent turns on the default model no longer fail with `400 Claude Code 2.1.263 does not support this model`. `@anthropic-ai/claude-agent-sdk` is raised to `^0.3.280` (resolved 0.3.284), so the SDK's bundled Claude Code CLI is 2.1.284.

## [2.1.0] - 2026-09-29

### Changed

- **BREAKING (registry, CLI, MCP): projects have a readable, immutable id.** The id is minted once from `config.json`'s `name` (falling back to the directory name), with `-2`/`-3` appended on collision, and stays unique across live ids and slot directories. A slot marker (`slot.json`) lets a detached project recover its id and slot from its directory. At server start, a one-way migration renames hash ids to readable ids (registry schema 3), including the slot directories, and resumes if it is interrupted. CLI reads apply the migration in memory only. `trust-plugins` refuses to run with `REGISTRY_MIGRATION_PENDING` until the migration has happened and lists the steps.
- **BREAKING (CLI): `--project <id>` only.** `--project` takes only the id; without it, the CLI walks up from the current directory. `--server` requires `--project`. `PROJECT_SLUG_NOT_FOUND` is now `PROJECT_ID_NOT_FOUND`, and `AMBIGUOUS_PROJECT` returns `{ id, workspace }`.
- **BREAKING (MCP):** `ask.project` is required. `list_projects` returns `{ workspace, projects: [{ id, name?, description? }] }`, and `<workspace_projects>` no longer carries a path. Mounts accept only an id. mcp-config snippets and the generated external skills are built from `publicUrl` + id (`--server <publicUrl> --project <id>`), and all three skills include a hint for when the address is stale. **Re-run `c4s install-skills`.**

### Added

- **Workspace `bindHost` / `publicUrl`** via `--host` / `--public-url`. Both are persisted; passing an empty value resets one, and `publicUrl` is validated. The server listens on `bindHost`, which defaults to loopback, and warns when it listens beyond loopback without auth. The browser opens the local address. An unbindable `--host` exits with a hint (`--host=` returns to loopback).
- **Host allowlist and Origin check** before every route and on WebSocket upgrade. The WebSocket guard fails closed when the registry is unreadable, and a malformed stored `publicUrl` admits no host. `isLoopbackHost` requires a full `127.x.y.z` address.

### Fixed

- The editor's raw JSX block no longer collapses to height 0. It re-measures after mount, and long lines scroll horizontally instead of being clipped.
- SSE responses send `Cache-Control: no-transform`. The Docker entrypoint binds `0.0.0.0`. The MCP settings card names the public URL instead of the default port.

[2.1.0]: https://github.com/InHarness/claude4spec/compare/v2.0.0...v2.1.0

## [2.0.0] - 2026-09-28

### Changed

- **BREAKING (agent): the Claude Code preset is off by default.** A missing `agent.claudeUsePreset` in `.claude4spec/config.json` now means `false` (it meant `true`): the chat agent receives only the prompt the project builds, as a raw system prompt, instead of having it appended to the built-in `claude_code` preset. There is no `$schemaVersion` bump and no migration, so this reaches every existing project that never set the field, and — because the field is read per turn — every conversation already under way, from its next turn. The server still wins over the request body, on `POST /api/chat` and `POST /api/threads/:id/ask` alike; `chat_thread.initial_system_prompt` and the `@inharness-ai/agent-adapters` default are unchanged. To restore the previous behaviour set `"agent": { "claudeUsePreset": true }` in `.claude4spec/config.json`, or tick "Append the Claude Code preset to the system prompt" in Settings › Agent, which now carries a note about the change.

- **Release descriptions are capped at 500 characters.** `createRelease` / `updateRelease` (REST `POST /api/releases`, `PATCH /api/releases/:nameOrId`, MCP `release_create` / `release_update`) refuse a description longer than 500 Unicode code points after trim with the new `400 RELEASE_DESCRIPTION_TOO_LONG` — never truncating it. An empty description on update is `400 RELEASE_DESCRIPTION_REQUIRED`, as on create. Only writes are checked: a longer description saved before this version is still read, rebuilt from `releasesDir` and restored untouched, and a rename-only update of it still passes. The create-release dialog shows a character counter.

- **BREAKING (CLI): `c4s read-brief` → `c4s get-brief`, `c4s file-patch` → `c4s create-patch`; operation `file_patch` → `create_patch`.** The CLI verbs now match the operations they render (`get_brief`, `create_patch`). Flags, defaults (`--kind drift`), exit codes and payloads are unchanged, and there is no alias: the old names answer `UNKNOWN_COMMAND`. The rename also reaches the M23 catalog row, the `POST /api/patches` description, the operation name in the `rest` channel audit, and the `patch-tools` MCP tool (`mcp__patch-tools__create_patch`). The MCP tool `get_brief` is unchanged. `c4s create-patch` now refuses a `--brief` that escapes `briefsDir` (`../`, absolute) locally with `INVALID_ARGS` (exit 4), before any request, the same guard `get-brief` has. `BRIEF_NOT_FOUND` and its hint still come from the server. The generated `c4s-brief-implementer` / `c4s-refactor` skills use the new verbs, and the implementer skill states that a failed `c4s` command stops the work rather than falling back to the specification's files. **Re-run `c4s install-skills`**, or an installed skill will call commands that no longer exist.

- **BREAKING (`get_sections`, fourth break): `includeSubtree` widens the SET of items, not an item's body.** One item PER SECTION: the requested anchors in input order and, with `includeSubtree: true`, every section beneath each of them as its own full item spliced in directly behind it in document order — indistinguishable from a requested one. A parent carries ONLY its own body (up to its first child heading) at either setting of the flag, and its `line_end` is the end of that own body; the indexed range and `content_hash` still run over the subtree, because the write side lives off them. The `{ anchor, coveredBy }` item variant is gone with the body it pointed at, and so is the `truncated` it inherited: an anchor that is both requested and inside another's subtree appears once, at its own input position. A third valve joins the anchors cap and the response budget: after expansion, more than `MAX_SECTION_ITEMS_PER_RESPONSE` (50) items is cut (error items count): every requested anchor keeps its item and the expansion is cut to a prefix in output order, so a large subtree can never push a later requested anchor out of the response with no error item to say so — with `truncated: true` and a `message` that names the ceiling and sends the caller to `get_page_outline` — never "retry with fewer anchors", which would return the same thing. The ceiling bites before the budget; the first item survives both. `edges` on a truncated item are parsed from the FULL OWN body, with no tags from child sections (the `section_entity_link` augmentation subtracts descendants' links). `get_page_outline.size` now measures the same own body, so a measurement before fetching has no hole for the expanded case. Both MCP servers paste one shared `GET_SECTIONS_RETURN` sentence set (thresholds interpolated from the core's constants), declare `includeSubtree` with `default: false`, and name `get_page_outline` in the ceiling hint. `c4s get-sections --include-subtree` renders the same flat list; no flag or exit code changes. An explicit anchor met inside another's expansion is skipped together with its subtree, so its descendants come back behind its own item. A page the index knows but the disk no longer has is a per-item `PAGE_NOT_FOUND` on every section of that page, not a failed batch. The own-body end is `ownEndOf`, the write side's definition, computed once per page; the `spec-explore` subagent prompt and `update_sections`' `content` description teach the new shape (a parent's body is not its whole range — `replace` still splices the subtree).
- **The `layered-vertical-slices` package documents decisions, not contracts — and each rule once.** The style's always-on core (`SKILL.md`, re-sent every turn until the first compaction) drops from 5 540 to under 1 000 words: role, concepts, layout, routing, package map. The quality rules and the two cross-cutting reading protocols move to `parts/` — source files outside the `files` map — and are spliced at import into the workflows whose steps need them (`daily` carries the whole catalogue, `bootstrap` placement + authoring, `patch` placement + the protocols, `brief` only the module-path pattern it can use): one home in source, N deliveries, no extra `load_skill_file`. Rule numbers (1–9, 2a, 3a) stay stable addresses; every decidable rule carries a `*Symptom:*` marker, and the check list is extracted from those markers at load and projected into `daily` step 5 and into the `spec-review` prompt, which imports the projection instead of telling the reviewer to re-derive it. Per thread the words in the window fall by 73 % (`brief`), 41 % (`patch`), 35 % (`bootstrap`) and 17 % (`daily`). `version: 1 → 2`.

  What left the package rather than moved: every restatement of a contract another source already publishes — `search_pages`' default page size and `get_sections`' anchor ceiling as literals, a nine-row error-code table (one code, `BRIEF_ARCHIVED`, existed nowhere), `BRIEF_RULES`/`PATCH_RULES` posture, the `module-dependency` record semantics, `spec-review`'s report shapes. A step that depends on a number now points at the response field that carries it. A host test (`lvs-no-contract-copies`) imports the live constants and reads the error-code catalogue off the MCP sources, so a re-created copy fails against the source. `RATIONALE.md` holds the reasoning, unshipped.

### Added

- **`c4s list-workspaces` — the registry, readable before any server starts.** `~/.claude4spec/workspaces.json` has been CLI-*writable* since `trust-plugins`, but never readable, and "which server do I even start?" cannot by construction require a running server. The command takes no arguments and prints one row per workspace — `name`, `mode`, `defaultPort`, `projectCount`, `lastOpened` — most recently opened first, never-opened workspaces last in registry order. `projects[]` stays collapsed to its count (the expanded list is `list_projects`, and the two are kept disjoint) and `plugins[]` never travels at all: it is load configuration, not workspace identity. No registry file is not an error — a fresh machine gets `[]` and exit 0, and nothing is created; an unreadable one (invalid JSON, a foreign schema version, `EACCES`) gets `REGISTRY_READ_FAILED` on stderr and exit 22, with no partial result.

- **Execution mode `registry-read`.** The mirror of `registry-write`: server-free read of the global registry, with no db-slot, no project `cwd` files and no project/workspace resolver — so `--project`/`--workspace` do not narrow `list-workspaces`. It takes no advisory lock either; the lock exists for read-modify-write paths like `setProjectTrust`, and a whole-file read has nothing to lose to a race. The set of commands that structurally bypass the server grows from three to four, which makes the boundary explicit: it is "navigation vs registry administration", not "read vs write". A REST `list workspaces` for the browser's workspace switcher is a different consumer of the same file and does not replace this.

- **`CliCommandContribution.output`** — an optional declaration of the output payload's shape: the record's fields in order and the unit one row stands for. Commands whose only effect is a file write omit it. The shared M11 envelope (`--format`, `--compact`) stays outside the slot, since it is how every command renders rather than something any one of them declares.

### Changed

- **`c4s plugins doctor` carries the migration descriptors where a reader looks for them.** On `HOST_API_INCOMPATIBLE` each incompatible package's row now has a top-level `migrations[]` alongside the existing `migration` object (which keeps `targetHostApiVersion` and `shimAvailable`). They were already in the payload one level down, which made the one part of the answer you act on the one part you had to go looking for. Crossing the `2.0.0` major this is exactly the envelope slots that major removed; an `engines` miss gets an empty list, since a Node version is not a slot you rewrite.

- **`WorkspaceRecord.lastOpened` is optional.** A workspace that was never opened simply lacks the field — there is no zero value for it, and existing records are never backfilled with one. Every open still stamps it. Ordering that reads it (the bare-start workspace pick, and `list-workspaces`) now places the absent case explicitly instead of leaning on an empty-string fallback that only sorted correctly by accident.

- **The system prompt is ordered by layer, and `<tooling>` is derived from the mount rather than described beside it.** `buildSystemPrompt` was seventeen `parts.push(…)` calls interleaved with `if`s, whose order recorded the release each block was written in; it is now a table of block descriptors in five layers — frame, project, access, writing conventions, current state — so the order can be read in one screen and asserted in one test. `<claude4spec_identity>` shrinks from ~15 KB to four sentences: the entity catalogue, the embed grammar, discovery, tags, anchors and the two handling blocks are separate blocks now, and each handling block sits below the block it explains instead of seven hundred lines above it. `<interaction_context>` opens every frame, as it already did for briefs.

  `<tooling>` is built from the `McpServerFactory.tools` of the servers the turn actually mounted, after the context profile's gate — so a registered tool is advertised by construction. The hand-written list it replaces had drifted in both directions: `page-tools` appeared nowhere in it, in a prompt that instructs the agent to write pages with `update_sections`, and the brief frame advertised `get_release` / `get_release_diff` / `list_releases`, none of which are the names of the five tools that server exposes. `workspace-tools`, `patch-tools`, `transagent-tools` and `mark_plan_applied` were invisible for the same reason. A server that declares no `tools` renders as its bare name rather than an invented list.

- **`SystemPromptContribution.promptBlocks`** — full XML blocks a type contributes to the writing-conventions layer, emitted only while the type is active. Additive within the `2.0.0` baseline; no version bump. First migrant is `<diagram_references>`, which the core builder emitted unconditionally — including for projects with no `diagram` type — while the diagram's own `narrativeBlock` pointed at it. `mcpToolsLine` stops feeding `<tooling>` but stays on the surface: five other subsystems read it as a declaration of a type's custom operations.

- **Falsehoods that broke tool calls, corrected.** `<tags>` documented `create_tag(slug, color)` and `tag_entity(type, slug, tagSlug)`; the real signatures are `{name, color?, description?}` and a `tags` LIST, so a call written from the prompt failed validation. `<entity_discovery>` told the agent to verify slugs with `get_endpoint` / `get_dto`, which have not existed since CRUD went generic. `<brief_tools_usage>` promised that an unknown `insert_after_section` anchor falls back "with warning" — the fallback is real and there is no warning, so the block now says the miss is SILENT, which is the part worth knowing. The operation catalog's `create_tag` and `tag_entity` rows are re-declared to match `reference-tools`: they had DISJOINT required fields (`slug` vs `name`), so REST and CLI validated a contract MCP would reject.

- **`<claude4spec_plan_mode>` states an intention where it used to declare a gate.** It listed MCP tools as "Forbidden (mutating)" beside the built-ins under the same heading. For built-ins that is exact; for MCP it is false and deliberately so — `gateServers` takes `contextType`, never `planMode`, and read-only is what the `ask` profile buys. Every entity mutation is mounted and callable in a plan-mode chat turn. The block now says so, and generates its list from the mounted set and each tool's catalog `opClass`, which catches what the old `create_*`/`update_*`/`delete_*` pattern missed: `file_patch`, `run_turn`, `release_create`, and `ask`, which spends a whole turn in another project.

- **Blocks that inject state now arm the write that follows.** `<current_plan>` inlined a whole plan — ~25 KB in a real thread — without the `hash` that `update_plan` requires on every call but the first, so the agent had to call `get_plan` and receive the same bytes again before it could write; the injection doubled a call rather than saving one. It carries `path` and `hash` now, as `<current_page>` does, and annotations carry the `root` that `get_page` refuses to work without. `<annotation_handling>` documents the trap that an annotation's `text` is the RENDERED selection while `textEdits.find` matches source bytes.

- **The brief frame states its own filesystem posture, and borrows no block to do it.** It used to claim a ban that nothing enforced (`disallowedTools` is set nowhere in production code); the correction over-shot and gave the frame `<agent_path_scope>`, which the specification places in chat / patch / ask only. Under the shipped `disableDirectFilesystemAccess` default that block handed a brief turn a write permission for directories its frame grants nothing in, and forbade it built-ins absent from its tool catalog — with no `<agent_filesystem_access>` beside it to qualify either, since the brief frame deliberately omits that one too. Both omissions hold now, and the posture is carried by `<interaction_context type="brief">` alone: the brief is read and saved through `get_brief` / `update_brief`, the artifact dirs are write-denied at the sandbox level whatever tools the thread holds, and what tools it holds is left to `<builtin>`, which is derived from that same flag.

- **The prompt describes the product, not the project dogfooding it.** Module numbers (`M19`, `M05`), a specific table name, and the `mNN` / `mNN-edge` / `lN` AC tagging convention were shipped to every installation as facts about claude4spec; the tag vocabulary moves to the active writing style, which the agent loads in every context type. `<project_skill>` becomes `<project_writing_skill>` — the slot only ever held the writing style — and stops characterising that skill at all: it says a style exists, that it binds everything you produce, and that you must read it with `load_skill_file`. Asserting what a document contains gives an agent a reason not to open it, and a `description` is the same move by a gentler route — it is a blurb written to help a model DECIDE whether to open a skill, and in this block the decision is already made. `<available_skills>` keeps its descriptions, being the one place that decision is live. `<project>` keeps IDENTITY and drops every COUNTER, `pages` and `sections` included: each was frozen at turn one (silently filtered, for `ac`), no block ever branched on one, and the last block that cited a counter stopped doing so in this same release. An agent that needs a count calls `list_entities({ mode: 'count' })` and gets a current one — while the prompt was paying for a full page-tree walk and a section count on the way to every turn. `roots=` stops listing `briefs` and `patches`, which are not roots and answer `ROOT_NOT_FOUND`. Retired: `<plan_tools_usage>` and `<c4s_tools_usage>`, near-verbatim copies of tool descriptions the model already receives — one of them a release out of date — and `<entity_linking_rule>`, whose decision tree stood in two other places and whose pre-edit ritual called tools that do not exist.

- **`<entities>` rows state RULES, and name one address for shapes.** Every row opened by enumerating its type's fields, enums and content-reading tools — all of which `describe_entity_type` returns DERIVED from the declared data schema, so the tool's answer cannot drift from what the host enforces while a hand-written preview of it can. The rows now carry only what that tool does not answer (when to reach for the type, the conventions no validator enforces) and the block closes by naming the tool once. Cuts land on eight types; `dto` and `endpoint` were already only rules. The `narrativeBlock` budget is restated by SUBJECT rather than by length, because its old wording — "what the entity IS" — invited the previews while the next clause forbade them.

- **The spreadsheet growth rule reaches a prompt again, and stops poisoning a tool allow-list.** *"A write past the current nRows/nCols is REFUSED — grow the sheet first"* lived in `mcpToolsLine`, which stopped feeding `<tooling>` in this release; the rule reached nothing, leaving an agent to read a refusal as a bug. It moves to `narrativeBlock`. The line itself was the repo's only one written as prose rather than `server: tool, tool`, and `entityReadMcpTools` parses that shape to build the `spec-explore` subagent's tool allow-list — so it had been contributing a server named ``"Tools under `spreadsheet-tools`"`` and two tool names carrying their own parenthetical descriptions. It is now the canonical form, and the allow-list gets the two real read tools.

- **`<peer>` carries the address that resolves.** `ask({ project })` matches the WORKSPACE REGISTRY name, not the display name in the peer's `config.json`; a peer shown as "C4S - App Spec" is registered as `app-spec`, and the block now renders the latter as `id` with the former as a label. Found by running the call — the obvious simplification ("drop the path, the name is an address") type-checks, reads correctly and answers `PROJECT_SLUG_NOT_FOUND`.

- **BREAKING — the `view` axis is gone from the read contract; a caller states a field projection instead.** `get_entities(type, slugs, view)` is now `get_entities(type, slugs, select?)`. Omit `select` for every schema field except content-bearing ones, pass `[]` for the identity skeleton (`slug`, `title`, `tags`), or name top-level fields. A dotted path, a `[]` suffix or a name outside the schema is `INVALID_ARGUMENT` carrying the legal names — a value collection is opaque and travels whole, so there is nothing to descend into. The envelope echoes `selectedFields`, so a narrow record is distinguishable from an entity holding little data. On the CLI: `--view` becomes `--select`, and passing it to a fixed-row command points you at `get-entities`.

- **BREAKING — every entity type declares a reserved `title`.** `title: { kind: 'string', required: true, maxLength: 200 }`, rejected at registration when absent, on the same path as a missing `data.schema`. It is the single source of an entity's label, its slug and the identity end of its search scope. `dto`, `design-system`, `ui-view` and `spreadsheet` RENAME their `name` into it; `ac` and `endpoint` DERIVE it (from `text`, and from `"{method} {path}"`); `database-table` is the one type where `name` survives beside it, because a SQL identifier and a human label are two facts. `diagram` gains a name for the first time — its existing entities are titled from their slug, a placeholder worth re-editing. Every type's `payloadVersion` moves, with one `payloadUpgrades` step each.

- **BREAKING — a content-bearing field is issued by no generic read, on any surface.** The `contentBearing` flag used to mean "excluded from the five generated views"; it now means excluded from every read, including one whose `select` names the field, and including the REST layer behind the UI. Callers get `has<Field>`, `<field>Bytes` and the name of the operation that hands over the content. The host generates that operation for every flagged field on all three channels: MCP `get_field_content({type, slug, field})`, REST `GET /api/entities/:type/:slug/content/:field` (one route per field), CLI `c4s get-field-content`. In exchange, the rule forbidding a type with its own `views?` from declaring the flag is GONE, and a type may name a richer operation in `contentOperation` — which registration rejects if it does not resolve. `diagram.source` is the first consumer: its computed `sourceLines` is replaced by the host's `sourceBytes`, its diff reports `source_changed: { fromBytes, toBytes }`, and the editor loads the body through the content route.

- **BREAKING — `list_entities` rows freeze at `{ slug, title }`.** Discovery answers with keys; ask `get_entities` with a `select` for content. `type` moves to the envelope, `tags` leave the row, and `filter` is spelled `tagFilter` on every surface (unchanged default: `and`). New `sort: createdAt | title | slug` and `dir` — only the default `createdAt` order has an offset window that survives a concurrent write. `search_entities` hits become `{ slug, title, score }`, and content-bearing fields leave its scanning scope.

- **BREAKING — `c4s list-slugs` is removed with no alias.** It existed to work around an N+1 that a bare-slug row created; the row carries `title` now, so the problem is gone. `describe_types` / `describe_entity_type` drop `views` (a caller cannot pick one any more) and gain `constraints`, `contentFields` and `selectableFields` — call them before a READ as well as before a write. `resolve_identity` candidates carry `title` rather than `label`.

- **BREAKING — Host API `3.0.0`.** A new required field and a redefined flag are not additive under any reading, so the loader refuses a 2.x package with a `migrations[]` descriptor naming exactly what to change. Value constraints join the versioned surface: `type: 'enum'` + `values` and `maxLength`, enforced on WRITE only (`VALIDATION_ERROR` per item) and deliberately outside `data.integrity`. The `slugPattern` grammar is now shared with `computedDefault` and loses `nanoid(n)`: a derived title may not be random, and `diagram` reports a repeated title as `SLUG_CONFLICT` rather than minting a second entity behind a random suffix.

- **BREAKING — no entity type contributes an XML tag of its own.** Both declarative reference-type slots are gone: `PluginManifest.contributes.referenceTypes[]` and `EntityModule.frontend.referenceType`. `<diagram/>` and `<spreadsheet/>` no longer exist as tags; every entity, hidden ones included, is embedded through the generic M19 tags dispatched on the `type` attribute. If you have these tags in your own pages, rewrite them:
  - `<diagram slug="X" caption="Y"/>` → `<single_element type="diagram" slug="X" caption="Y"/>`
  - `<spreadsheet slug="X"/>` → `<single_element type="spreadsheet" slug="X"/>`

  An unrewritten tag is **not** data loss: it is no longer a registered tag, so it survives in the markdown as literal text rather than being reinterpreted. `HOST_API_VERSION` deliberately stays at `2.0.0` — a plugin that still declares `contributes.referenceTypes` keeps loading, and the declaration is simply inert. The M19 registry survives for NON-entity tags, with M06's `<section_ref/>` as its only caller; the dispatch allowlist shrinks from 8 names to 7.
- **`single_element` takes an optional `caption`**, for any `type` — advisory prose belonging to the reference rather than to the entity, so it is never synced back. Attribute order is `['type','slug','caption']`; a tag written without one never acquires `caption=""` on a markdown → editor → markdown round-trip.
- **Hidden entity types are declared, not inferred.** A type with `embedOnly: true` (`diagram`, `spreadsheet`) supplies `renderChip`, `renderCard` and a new `renderOverlay`, and supplies neither `renderRow` nor `detailPanel` — so `<element_list/>` and `<tagged_list/>` of that type are unsupported by contract and say so inline. Clicking such a chip opens a read-only fullscreen overlay instead of navigating to a detail route that does not exist. This retires the `NullRender` stubs the spreadsheets plugin had to ship to satisfy a slot check.
- **BREAKING — `update_section` is now `update_sections`** and takes a batch: `{ expectedHash, edits: [{ anchor, action, content? }] }` → `{ path, hash, version, results }`. Actions are `replace`, `append`, `insert_after` and `delete` (`content` required for all but `delete`). All anchors must be on one page and none may repeat, else `INVALID_ARGUMENT`. The batch is **transactional** — the single exception to the partial-success rule, because every edit rewrites the same file — and applies bottom-up whatever order the edits arrive in, re-measuring each range against the current lines so a batch naming both a section and one of its subsections stays correct. `append` adds at the end of the section's OWN prose (before its first subsection); `insert_after` adds past the whole subtree. Its REST rendering moves from `PUT /api/sections/:anchor` to `PUT /api/sections`.
- **BREAKING — `expectedHash` is now REQUIRED** on `update_page`, `update_sections` and `update_plan` (the plan's exemption being the first call in a thread, which creates it). Missing → `INVALID_ARGUMENT`, mismatch → `PAGE_CONFLICT` / `PLAN_CONFLICT` (409, carrying the current hash). `delete_page` keeps its optional guard and `mark_plan_applied` keeps none, both deliberately. `GET /api/pages/:rootId/*` now returns a `hash`, which is what makes the guard obtainable for the editor; `get_plan` likewise returns `hash`. Creating a page is `create_page` (`POST /api/pages/:rootId`) rather than an update with a blank guard — which also makes creating a page that already exists a `PAGE_EXISTS` refusal instead of a silent overwrite. Concurrent saves to one page are serialized client-side, each guarded by the previous one's ack, so the editor cannot conflict with itself; a save that is refused now says so instead of failing silently.
- **`update_plan` answers `{ path, version, hash }`** instead of `{ planPath, version, currentVersion }`, per the echo-free rule.
- **`plan:updated` carries `threadId: string | null`**, meaning the AUTHOR of the write rather than an owner of the plan (a plan has none — several threads may attach). A write through the generic artifact frontmatter route reports `null` rather than substituting the most recently attached thread. Cache invalidation keys off `planPath` and only `planPath`.
- **Every collection operation now reports `truncated`.** `list_pages`, `list_sections`, `list_entities`, `list_tags`, `search_pages`, `search_entities`, `find_references`, `check_consistency` and `resolve_identity` carry an explicit flag when the response was cut, alongside the `hasMore` that answers the different question of whether more rows exist past the window. Response size is measured on every call at the point the envelope is built, in the same unit as the budget.

### Fixed

- **`check_consistency` truncated its report silently.** `limit` is a per-bucket cap while `summary` counts the whole project before any filter, so a cut report and a complete one were indistinguishable unless the caller compared the counter against each array's length — and a short report reads as a healthy project. The envelope now carries `truncated`.
- **Section auto-linking skipped whole classes of reference.** `section_entity_link` was fed only from tags carrying a `type` attribute, and by a local slug extractor that handled three of the five generic tags — so hidden entity types produced no links at all and `tagged_list` / `tagged_list_mixed` produced none either. All five tags now close the link, for every entity type, and `detail._references` closes uniformly.
- **`STREAM_IN_PROGRESS` was raised as a hand-rolled 409 literal** in two routes and was absent from the shared status table, despite being the one code both the CLI and the agent client branch on.

### Removed

- `BRIEF_FRONTMATTER_IMMUTABLE` and `PLAN_FRONTMATTER_IMMUTABLE` are gone from the last places they survived (a skill's error table and a CLI comment). `IMMUTABLE_FIELD` is the one code for the whole M36 artifact family: the guard is structurally blind to which kind's fields it is refusing, so a per-kind code was a distinction it could not draw. Which key was refused travels in the message.
- The unreachable `IMMUTABLE_FIELD` on `mark_plan_applied`, whose input shape accepts only `path` and `applied` and so cannot provoke it.

### Fixed
- **Releases covered five entity types, not all of them.** A release snapshot iterated a hardcoded list that `design-system`, `diagram` and every plugin-contributed type were not among, so those entities were invisible in every release diff and unrecoverable from every release — while `restoreSpec` cheerfully restored types the snapshot had never captured. The covered types now come from the host registry. **No data was lost and none needs backfilling**: the `UPDATE entity_version SET release_id` that binds versions to a release was always untyped, so this history was captured and correctly bound all along and only the read path refused to look at it. Consequence: **past releases become complete retroactively** — design systems and diagrams appear in diffs that previously showed nothing for them, which can look like data materialising out of nowhere. Relatedly, the ordering of `snapshot.entities[]` (and so of `GET /api/releases/:id/snapshot` and the UI diff list) now follows each type's `displayOrder`.
- **Design systems and diagrams never reached a release bundle.** The archive's singular→plural file-name map was hand-written and had no entry for them, and the writer skips a type it cannot name — so they were dropped from every bundle, and therefore from every export, clone and push, in silence. File names now derive from the module's own `pathPrefix`, which reproduces all five pre-existing names exactly (`endpoints.json`, `dtos.json`, `ui-views.json`, `acs.json`, `database-tables.json`), so **existing bundles remain readable with no compatibility shim**.
- **Restoring a bundle silently dropped rows it had just validated.** `restoreBundleArchive` checked every entity file against the active type set and then iterated a *different*, hardcoded order — so a bundle carrying any type outside that list passed validation and was then never restored. It now uses the declared `dependsOn` order over active modules, the same one `restoreSpec` has used since 0.2.2.
- **Version restore refused every plugin-contributed type** with `type '<x>' is not restorable`, on no basis beyond a seven-literal predicate. Likewise, the entity store wrote a plugin type's file to disk but did not recognise it on read back, and AC analysis classified every verify pointing at one as `unknown-type`.
- **13 `c4s` commands were unusable for plugin types.** The eager `--type` check tested membership of a five-literal list, before a project (and therefore any registry) was open. It now validates only that the argument is shaped like a type id; existence is answered by the discovery core, which reports the project's real type list.
- **Client gaps from the same cause.** The XML-chip popovers offered exactly three entity types, so `ui-view`, `ac`, `design-system`, `diagram` and every plugin type were unreachable from the editor. A `tag:changed` event invalidated three hardcoded lists, leaving every other entity list showing stale tags. A deleted `ac`/`design-system`/`diagram`/plugin entity rendered as a raw JSON dump instead of a card, in the view whose purpose is explaining what was deleted.
- **A config the loader rejects can now be repaired instead of stranding the project.** `roots[]` entries are validated strictly (no field defaults at load time), so a `config.json` written before a root field existed failed to open — and the migration that would have fixed it ran *after* the validating load, i.e. never. Migrations now run before the load, and on project activation rather than only at bootstrap, so a workspace's other projects get the same repair as the one the server was started on. Only ABSENT behaviour flags are filled: identity (`id`, `name`, `dir`) is never invented, because a fabricated `dir` would silently point a root at a directory nobody chose instead of reporting the missing field. The file is validated before it is written, so a config the repair cannot complete is left untouched rather than half-rewritten, and a `config.json` from a NEWER schema version is refused rather than stamped back down to v4.
- **A legacy `git.syncCommitOnRelease` is carried onto `git.enabled` instead of being dropped.** The key predates the `enabled` master switch, so projects that had commit-on-release lost it silently when `enabled` arrived defaulting to `false`. The migration restores that intent (an explicit `enabled` always wins) and logs a line when it does — `enabled` is the master switch, so a project whose repo starts taking commits again can see why.
- **The subagent tool renders under both its names.** Claude Code v2.1.63 renamed `Task` → `Agent`; the SDK emits `Agent` in `tool_use` blocks while `system:init` still reports `Task`, and the renderer registry is an exact-name lookup — so every `Agent` call fell back to the generic tool card.
- **A full index rebuild no longer wipes every tag assignment.** `indexAll()` used to empty the `tag` registry along with the other derived tables; because `entity_tag.tag_slug` is a real foreign key with `ON DELETE CASCADE`, that swept **all** assignments in the project — for active, inactive and out-of-scope types alike — a few statements after the assignment clear had run correctly. The registry is now RECONCILED against `tags.json` (upsert what the file lists, delete only the slugs that left it), so the cascade fires only for tags genuinely removed, and the assignment clear is scoped to the types the rebuild will refill. A deactivated type keeps its tag assignments across a rebuild instead of losing them silently. An empty `tags.json` is not treated as authority to empty the registry.
- **A partial update no longer takes `createdAt` from the derived index.** The entity file is the source and the SQLite row is its projection; the update path read `created_at` off the row it had just selected, so once the two disagreed the following `persist` wrote the divergence back into the file. `createdAt` now comes from the existing entity file, with the row kept only as a fallback for a mutation with no file behind it. Unreachable through `snapshot → restore → snapshot`, which never assembles an object from a delta.
- **`list_tags` counts only ACTIVE types.** The counts always described themselves as a product of tags by *active* types, and `GET /api/tags` filtered accordingly, but the discovery-core query did not — previously masked because a rebuild left a deactivated type no rows to miscount. `--co-occurring-with` is scoped the same way.

### Added
- **`spreadsheet` is a built-in type again — and the keyed-collection machinery finally has a real consumer.** Sheets ship as a second built-in envelope (`plugins/c4s-plugin-spreadsheets`) declaring a keyed `cells` collection: a token-light grid read by 1-based inclusive windows, with an overview that returns dimensions, header flags and the perimeter header labels and **never** body cells. The published plugin `c4s-plugin-spreadsheets 0.0.6` was authored against Host API `^1.0.0`, and the loader's version gate skips a mismatched plugin *before* registration — so under 2.0.0 it did not fail loudly, it simply was not there: no type, no tools, no embed, and one `PLUGIN_HOST_API_MISMATCH` line as the only evidence. Almost none of it needed porting. The host derives the projection tables, the sparse discipline that makes an empty value a delete, the windowed read, snapshot/restore, the zod CRUD shapes and `/api/spreadsheets` from `data.schema` alone, so v1's 582-line service, its two SQL migrations, its CRUD adapter and its four read routes are all gone. What remains is the type declaration plus the two surfaces a declaration cannot produce: the `spreadsheet-tools` MCP server (`get_overview`, `get_range`, `set_cell`, `set_range`, and `insert_row`/`delete_row`/`insert_column`/`delete_column`, which v1 never exposed as tools at all) and the `<spreadsheet slug caption/>` embed. The type is **hidden** — no sidebar tab, no list, no detail page — leaving exactly three surfaces: the embed, the `/spreadsheet` slash command, and the tools.
  - **The cell index is a NEW table, and v1's is left where it is.** The `spreadsheet` row table carries over unchanged — same columns, same order, same defaults, with the two system timestamps added by column reconciliation the way any new field is. The CELL table cannot: v1's `spreadsheet_cell` is `(slug, r, c, value)` keyed on `slug`, while a keyed collection projects to a table bound on `<parent>_slug`. Reusing that name would not adopt the old table, it would **collide** with it — `CREATE TABLE IF NOT EXISTS` no-ops, a nullable `spreadsheet_slug` gets bolted on, every read then filters a column that is NULL in every legacy row, and the first write dies on an `ON CONFLICT` clause matching no constraint *inside the rebuild transaction*, leaving the project on a permanently stale index. So cells project to `spreadsheet_cells`, built fresh from the entity files. **v1's `spreadsheet_cell` is neither migrated nor dropped**: it is derived data with the files behind it, so orphaning it loses nothing, and deleting a table of your rows on first boot after an upgrade is not a decision to make silently. Drop it by hand once you are satisfied.
  - **Two host-level repairs came with it, and both apply to every keyed type.** A keyed row whose coordinate sits past its axis's declared extent is now removed when the entity is written. Nothing else in the host believed such a row existed — the write door refuses that coordinate, an axis op refuses that position, and `overview` reports the grid from the extent columns — but the projection kept it, and since the snapshot reads the projection it was being written into the entity FILE: shrinking a grid did not survive a round trip, and growing it back resurrected content the author had deleted. Separately, `data.schema` gains `integer` / `min` / `max` on a `kind: 'number'` leaf, applied to the generated create/update shapes; without them a declaration could not say "this is a count", and an axis extent of `-1` produced a sheet that accepts no content and cannot be grown, only deleted. Both are recorded in `HOST_API_UNVERSIONED_CHANGES`.
  - **Existing sheets migrate themselves, once.** Every spreadsheet file on disk carries v1's dense `cells: string[][]`, while the host's keyed restore reads a flat array of items — so without a migration each dense *row* would be read as one item, every key tuple would come out `null`, and a sheet whose content is intact on disk would read back **empty, silently**. `payloadVersion` is therefore 2 with a dense→sparse upgrade behind it. The marker makes the corpus exact rather than heuristic: an absent version is 1, and every v1 file was written without one. The rewrite happens once per file, stamps no `updatedAt` and captures no `entity_version` row, so the bump does not rewrite the audit history of every sheet.
  - **Two behaviour changes worth knowing before you hit them.** v1's `setCell` grew the sheet to fit a coordinate; the 2.x write door **refuses** a coordinate past the declared `nRows`/`nCols` and rolls the whole block back — grow the sheet first with `insert_row`/`insert_column`. And the dimensions are authored rather than inferred, so clearing the last written cell does **not** shrink the sheet, and a sheet may legitimately carry trailing empty rows. Cell editing in the UI remains deliberately absent: the embed is read-only, and cells are written through the tools.
- **A plugin can finally write into a keyed collection.** `ctx.crud` gains `writeCollectionWindow(type, slug, field, entries, actor)` and `mutateCollectionAxis(type, slug, field, axisKey, op, at, actor)`. The domain write-path behind both has been complete since 0.2.9 — a merge in one transaction, the parent's `updatedAt` stamped, exactly one `entity_version` row per call whether it carried one key or a hundred — but nothing on the host-facing surface reached it, so the only route to a single cell was `crud.update`, which reconciles a supplied keyed collection **replace-all**. That defeated windowing and let two writers to disjoint cells overwrite each other. An entry with an empty payload deletes its key, per the sparse rule — but emptiness is judged on the MERGED item, so clearing one field of a two-field cell no longer deletes the sibling field the caller never mentioned (the upsert half has merged at field granularity since it was written; the delete half now agrees with it). Being a live write rather than a restore, this door **rejects rather than warns**: a coordinate past the axis's declared extent, an entry list that is not an array, an axis op outside `insert`/`delete`, or any entry the database refuses rolls the whole window back instead of returning as a success carrying a note. An empty window is not a mutation at all — no stamp, no version row, no file write. The M39 core's `.../collections/:field/{overview,window}` routes stay **read-only**, unchanged: a write is a domain mutation and belongs on the write path, not on a REST verb that would quietly do it with none of the guarantees. This is additive within Host API 2.0.0 — recorded in `HOST_API_UNVERSIONED_CHANGES`, no version bump, nothing required of any existing plugin.
- **The `c4s` CLI reaches every discovery-core operation.** Ten new commands — `get-entities`, `list-entities`, `list-pages`, `list-sections`, `get-sections`, `get-page`, `search-pages`, `search-entities`, `check-consistency`, `resolve-identity` — make the path from a phrase to a section's text walkable with no server running: `search-pages` returns hits carrying an `anchor`, `list-sections --by anchor` measures the subtree, `get-sections` fetches several bodies in one call. Pages are addressed by the full `(rootId, path)` key (`--root-id` is required, with no fallback to the built-in root); sections are addressed by `anchor` alone and take no root. Every list command accepts `--limit`/`--offset` and reports `total` + `hasMore`.

### Changed
- **BREAKING: the `database_table` / `ui_view` underscore spellings no longer resolve.** The CLI, the `c4s-reader` MCP, **and XML tags in existing pages** accepted `database_table` as an alias for `database-table`. An entity type id is always kebab-case, so that spelling is malformed rather than alternative — and no other type received the courtesy. **Pages are affected**: a tag already authored as `<single_element type="database_table" slug="…"/>` now resolves to `unknown type` and renders as an unresolved tag instead of an entity card, in the page, in MCP `get_page` output and in the editor. Nothing rewrites those tags automatically — search your spec repo for `type="database_table"` (and any other underscore spelling) and change it to the kebab-case id. `c4s catalog` lists what a project has.
- **BREAKING: `release_get` / `release_diff` accept any entity type in `entityTypes`.** The argument was a closed five-value enum that rejected anything else at the MCP boundary, so a caller could not ask about a design system, a diagram or a plugin type even once releases began covering them. An unknown type is no longer an error — it simply matches nothing. The empty-array and `entityTypes`-without-`entities` refusals are unchanged.
- **BREAKING: the bundle schema version moves to 3.** `entities/` now carries one file per active entity type (derived from each module's `pathPrefix`) instead of the five a static map allowed, so a bundle written by 0.2.11 can contain `design-systems.json`, `diagrams.json` or a plugin type's file. A pre-0.2.11 reader cannot map those, so the version had to move: an older installation receiving such a bundle (via `release_push`, `c4s clone` or a restore) now fails with `BUNDLE_SCHEMA_UNSUPPORTED`, naming the version skew, rather than aborting on the first unrecognised file and blaming the archive. **Reading v1 and v2 bundles is unaffected** — the derivation reproduces all five historical names exactly.
- **Importing a bundle now refuses a type that is installed but deactivated locally.** Previously unreachable, because the static map never wrote a file for `design-system`, `diagram` or any plugin type; now that it does, `restoreBundleArchive` reports `BUNDLE_UNKNOWN_ENTITY_TYPE: entity type '<x>' is not active locally`. This is deliberate rather than a skip — the alternative is dropping every row of that type from the restore without saying so, and a half-restored spec is worse than a refused one. Activate the type in `config.entities` to import. Note the previous behaviour was not "it worked": those entities were silently absent from the bundle entirely.
- **`database_table` leaves the host's baseline schema.** It was the last entity table the baseline created without owning — grandfathered because the type comes from an external plugin — and the schema-ownership collision exemption that existed solely to excuse it is gone with it. The table now comes from the plugin contributing the type, generated from its `data.schema` like every other entity table. **Existing databases are unaffected** (nothing drops the table); a fresh database without that plugin installed simply has none.
- **The host no longer holds a static entity-type vocabulary.** `RawEntityType` and `EntityType` are plain strings; the type→table map, the "all types" list, the `isRawEntityType` predicate, the store's directory list and the nine `DatabaseTable*` interfaces are all deleted. Which types exist, and what backs one, are answered by the registry. `RawEntityReader` now requires a host: it was optional only so a host-less reader could fall back to the static map, and without it such a reader cannot answer truthfully. Two architecture gates keep the release tier and the MCP release tools at exactly zero entity-type literals.
- **BREAKING (`c4s find-references`): the payload is the core's `{ references, total, hasMore }`** instead of a bare JSON array, and each hit carries `rootId` (and `anchor` where the position falls inside an indexed section). The transport projection is gone — MCP and the CLI now hand back the core envelope unchanged, because a page is keyed by `(rootId, pagePath)` and a projection dropping the root makes two hits from different roots indistinguishable. The sweep is still exhaustive and still refuses `--limit`/`--offset`, so `hasMore` is normally `false`; it is reported rather than hardcoded so a sweep stopped by the helper's runaway guard cannot claim it ran to the end. REST `GET /api/references` keeps its historical projection (`raw`, no `via`), and the external `c4s-reader` MCP keeps calling the collection `items`.
- **BREAKING (`c4s describe`): the payload is the core's `{ types: [ … ] }`** instead of a bare `{ version, views, schemas }`, and it gains `label` + `searchableFields`. The command had been calling the serialization registry directly, so it was the one discovery command answering differently from the MCP tool of the same name — and it could not say what a search would cover, which the `c4s-spec-reader` skill had documented for two releases. Consumers doing `c4s describe … | jq .schemas` must read `.types[0].schemas`.
- **BREAKING (`c4s list-tags`): the payload is the paginated `{ items, total, hasMore }`** instead of `{ tags: [ … ] }`, and per-type counts are now opt-in behind `--with-counts` (they are a product of tags by active types). Adds `--min-count` and `--co-occurring-with`. The command had been reading straight off the reader, so `list_tags`' pagination and flags were unreachable from the CLI.
- **BREAKING (`get_sections` / section `detail` view): `content_hash` is gone.** The response carries the content, so nothing is left for a version of it to settle. The hash remains on the `section_index` table and on `GET /api/sections` + `/api/sections/:anchor`, where it still drives change detection and cache invalidation.
- **`get_entities` no longer drops what it cannot afford.** It shares one budget branch with `get_sections`: every slug you name is answered, and rows past the response budget come back `entity: null` with `truncated: true` rather than vanishing (a vanished row read as "that entity does not exist"). The retry instruction moved from a per-result `truncationHint` to the envelope's `message`. The first item is never degraded. Host-side `getEntitiesAll` re-asks for truncated rows one slug at a time, so page rendering is unaffected.
- **An unknown `rootId` is `INVALID_ARGUMENT`** naming the roots that exist, not `PAGE_NOT_FOUND` — that code is now reserved for "the root exists, the path does not", which is the answer that authorizes a caller to stop looking.
- **`c4s find-references` has no page walk of its own**, consuming the same `src/core/references/` sweep behind MCP and REST, so the CLI answer equals the UI answer by construction. `--pages <dir>` still narrows the sweep to that one directory. Listing a page root no longer creates it: `PagesService.listMarkdownFiles()` returns an empty list for a missing directory instead of `mkdir`-ing it, so a `readonly-reader` command cannot write to the working tree.
- **Commands that do not paginate now refuse `--limit`/`--offset`** instead of ignoring them (`catalog`, `describe`, `get-entities`, `get-sections`; `--offset` on `check-consistency` and `resolve-identity`). A silently ignored flag leaves the caller believing the answer was scoped.

## [1.0.25] - 2026-07-10

### Added
- **Multiroot: `pagesDir` → `config.roots[]`.** Pages now live in any number of independently configured named roots instead of one fixed `pages` directory, each with its own lifecycle toggles (releasable, section-indexed, reference-validated, brief-target). Full UX to match: a root registry hub in Settings, a shared directory picker with a "Browse…" affordance (bounded to the project directory), per-root sidebar accordions, and root-aware navigation everywhere a page could be referenced (TODOs, section-ref chips, entity reference rows, the chat composer's "current page" chip). Brief generation can now be scoped to one or more roots — a picker in the "Generate brief" modal, `roots` frontmatter on the brief, and root-scoped `release_diff` calls in the brief-author prompt.
- **Git Sync (M28).** An opt-in `git.enabled` master switch turns on: a `releasesDir` for on-disk release-identity files, git-anchored (file-level) release diffs computed from actual commit history when two releases resolve to real commits, a sidebar Git-status badge with ahead/behind counts, and a Briefs section on `/releases` cards.
- **Consolidated entity CRUD onto one generic MCP server.** `entity-tools` (create/get/update/delete/list/search/describe_entity_type, type-parametrized) replaces six separate per-type MCP servers. Entity plugins move from imperative `backend.mount` to declarative `backend.{service,crud,routes,mcpServer}` slots, synthesized uniformly for built-in and external plugins.
- **Plugin version-diff surface.** Plugin authors get the same version-history + diff experience the host's own entity panels have: a new `GET /:type/:slug/versions/:from/diff/:to` route, a `useVersionDiff` hook, a `DiffView` UI-kit component, and a `VersionHistory` `timeline` variant with a "Compare to" affordance. `entity_version` capture is now generic for any active plugin type, not just the seven built-ins.
- **Host UI Kit growth (M34).** Two new groups — Overlay/Create (`Dialog`, `FormShell`) and Pickers (`EnumBadgePicker`, `GroupedRelationPicker`) — plus `Popover` (controlled), `ToastViewport`/`useToast`, `DocumentBody` and `DocEditor` (host-wired rich text with cross-entity mentions), a real rich-markdown `RichTextField` (was a `<textarea>` stub), and a `collapsed` `TagPicker` variant. `Popover`, `GroupedRelationPicker`, and `TagPicker` all gained an opt-in scrollable body with a pinned footer. Typography and layering tokens extended the color-only token bridge. All five built-in entity panels (dto/ac/endpoint/ui-view/design-system) now use the new components.
- **Agent filesystem path scoping.** `agent.allowedPaths`/`agent.disallowedPaths` narrow or widen a chat agent's filesystem access (deny > allow > cwd/pages default); Settings now shows the actually-probed enforcement strength (hard/soft/none) instead of a static claim.
- **`effort` pass-through.** An optional `low`/`medium`/`high` reasoning-level parameter on the headless agent turn, mirroring the existing `model` pass-through end-to-end (CLI `--effort`, MCP `ask`, `POST /api/threads/:id/ask`).
- **Portable, on-demand external skills.** `c4s install-skills` (CLI) and a Settings "Download ZIP" button replace the old bootstrap step that silently wrote skills to a location Claude Code never loaded. Generated `SKILL.md` files now carry a resolved `--project`/`--workspace` identity so they work correctly when copied into a different code repo. Also adds a generated `c4s-refactor` drift-router skill for reconciling spec and code.
- **Filesystem-only brief/patch CLI.** `c4s list-briefs`, `read-brief`, and `file-patch` resolve entirely through the workspace registry — no running server or SQLite required. New `c4s mark-brief-implemented` command flips a brief's `implemented` flag via the server.
- **`CliCommandContribution` registry** formalizes the `c4s` CLI's command contract (typed name/execution-mode/error-codes/handler) in place of a hand-written switch; adds `--model` to `c4s agent`/`c4s ask`.
- Project names now accept full Unicode (display-only; folder identity is unaffected) instead of being restricted to an ASCII-safe pattern.
- Projects are now keyed by a stored, immutable id minted at registration instead of a re-derived hash of the cwd — editing a project's directory no longer changes its URL, API prefix, database slot, or local storage scope.
- `--project <name>` on the CLI now falls back to matching a registered project's display name when no project exists at that literal filesystem path.
- Plan-anchor `section_ref` chips in chat replies now resolve to a working link instead of always rendering as broken (plan headings weren't reachable through the pages-only anchor lookup).

### Changed
- `search_entities`/`list_entities` no longer trust each entity type's `.search()` — several implemented it as a literal whole-phrase `LIKE` match that silently returned no results for ordinary natural-language queries. Search now correctly reports `searchSupported: false` so agents fall back to listing instead of trusting a false "no matches."
- User-authored skills under `.claude/skills`/`~/.claude/skills` are now re-scanned on demand (short TTL-coalesced) instead of only at server boot, so a new writing style is usable without a restart.
- `mcp__c4s-tools__ask` now defaults to the calling agent's own workspace instead of throwing `AMBIGUOUS_WORKSPACE` when a project is registered under more than one workspace.

### Fixed
- A long-running headless agent turn (undici's default 300s timeout) was being misreported as `SERVER_NOT_RUNNING` instead of a real timeout; interactive chat turns paused on a human tool-approval prompt no longer time out at all (previously unbounded, now explicitly so).
- Restoring a version that was captured as a delete tombstone crashed instead of routing through the entity's own delete path; a new project's id could collide with another project's id after a manual cwd edit; tag-creation idempotency failed on any casing/whitespace difference from the existing tag; restoring a version no longer left an open detail view showing stale data.
- The host now actually runs a plugin's declarative `backend.migrations` — previously parsed but never executed, so a plugin's own table was never created and any query against it failed with "no such table."
- The base-tier plugin hot-reload watcher resolved an ESM-only plugin package differently than bootstrap did, so edits to an ESM-only plugin required a full process restart instead of hot-reloading.

### Removed
- The short-lived M35 Progress view (route, endpoint, service, sidebar entry), added and removed within this same release window. Its useful parts — ahead/behind git status and a per-release brief list — were redistributed into the sidebar Git badge and the `/releases` cards instead.

[2.0.0]: https://github.com/InHarness/claude4spec/compare/v1.0.25...v2.0.0
[1.0.25]: https://github.com/InHarness/claude4spec/compare/v1.0.24...v1.0.25

## [1.0.24] - 2026-06-28

### Changed
- Pin the preinstalled `@inharness-ai/c4s-plugin-simple-database-tables` dependency to `^0.1.1`, which fixes the database-table list (its frontend now calls the project-scoped `/api/projects/<id>/database-tables` path instead of 404'ing on `/api/database-tables`). `^0.1.0` already resolved 0.1.1 on a fresh install; this makes the minimum explicit.

## [1.0.23] - 2026-06-27

### Fixed
- **Scoped plugin frontends 404'd → missing sidebar entry.** The frontend-manifest built asset URLs with a raw package name, so a scoped plugin (`@scope/pkg`) produced `/api/plugins/@scope/pkg/frontend.js` — an extra path segment the `/api/plugins/:name/:asset` route never matched. The preinstalled database-table plugin (`@inharness-ai/c4s-plugin-simple-database-tables`) loaded on the backend but its sidebar link vanished. The name is now percent-encoded into a single path segment (the route already decodes it).

## [1.0.22] - 2026-06-27

### Added
- **Published Host API types.** The CLI package now ships TypeScript declarations under type-only subpaths `@inharness-ai/claude4spec/plugin-runtime` and `@inharness-ai/claude4spec/plugin-runtime/ui`, plus an ambient binding (`@inharness-ai/claude4spec/plugin-runtime/ambient`) so a single reference types both the `@c4s/plugin-runtime` value specifier and all type names. Plugin authors reference the host's published types directly instead of vendoring a `c4s-runtime.d.ts` copy. `hostApiVersion` is unchanged — this is additive DX infrastructure. (brief 0.1.85→0.1.86)
- **Host UI Kit** (`@c4s/plugin-runtime/ui`, M34/L12) — a presentational component catalog delivered to plugins through the import-map shim: four `stable` core components (`EntityListHeader`, `DetailPanelShell`, `FieldRow`, `FieldGrid`) whose prop contracts are part of the versioned surface, plus experimental list/action/form components and a token bridge.
- **M33 plugin system (phase 3)** — the database-table entity now ships as the preinstalled `@inharness-ai/c4s-plugin-simple-database-tables` plugin; workspace-tier plugin frontend serving behind a trust gate; a plugin page-routing contract; per-plugin Settings and editor-command hot-reload.

### Fixed
- The preinstalled database-table plugin was referenced under a non-existent unscoped name; corrected to the published scoped `@inharness-ai/c4s-plugin-simple-database-tables` so a registry install resolves.
- Workspace plugin frontend was dropped when the install name differed from the package's `package.json` name.

## [1.0.21] - 2026-06-22

### Added
- Transagents — agents can now delegate work to nested child threads. A new `TransagentDispatcher` and `transagent-tools` MCP server manage parent→child thread relationships (migration `041`), and the client renders child activity in a dedicated `TransagentPanel` inside `ChatOverlay`, with `useChat` tracking child-thread start/complete state.
- Pagination and summary options for the `release-tools` MCP server — `release_list` and `release_show` accept `limit`/`offset`, and `release_diff` gains a `summaryOnly` mode that returns a light delta map (identifiers + operation types only, no full snapshots).

### Changed
- `c4s-brief-implementer` skill now documents pointing `c4s ask` at the symlinked spec dir via `--project .claude/skills/specyfikacja` (and warns against `cd`-ing into it, which resolves to the real path → `PROJECT_NOT_FOUND`).

### Fixed
- Chat thread-list over-fetch and frontend refetch storm. Server-side, `listThreads`/`forBrief`/`forPatch` drop the `LEFT JOIN chat_message + GROUP BY` (which aggregated `COUNT` over the full message table before `LIMIT`) for a correlated indexed `COUNT` subquery and a shared column list that omits the large `initial_system_prompt` blob — ~1962ms → ~10ms on a 506-thread/37k-message DB. `entity-indexer.indexAll` now rebuilds inside one transaction (~2s → ~117ms). Frontend uses a single shared `ThreadListProvider` with an in-flight guard, pagination, and a light `/entities/counts` aggregate replacing five full entity-list fetches.

## [1.0.20] - 2026-06-19

### Added
- Raw JSX passthrough in pages — a new `RawJsxNode` TipTap extension (with `RawJsxView`) lets pages carry raw JSX/MDX expressions through the markdown pipeline untouched. Backed by shared `jsx-passthrough`, `raw-jsx-escape`, `xml-tag-kinds`, `code-ranges`, and `page-files` modules with full round-trip serialization, so authored JSX survives parse → store → render.

### Changed
- Subagent panel reworked — `SubagentPanel` now renders richer subagent activity (expanded tool/turn detail and styling), supported by new chat-context service helpers and a `theme.css` palette refresh.
- `remoteApiUrl` validation hardened in `config` — validation moved into config resolution (with project-context plumbing), removing the duplicated check in the remote HTTP client.
- Bumped `@inharness-ai/agent-adapters` to `^0.8.4`.



### Added
- Diagram is now a full entity type (the 7th). A mermaid diagram's `source` lives in a `diagram` entity (`.claude4spec/entities/diagram/<slug>.json` + a derived `diagram` SQLite table, migration `040`), and pages reference it with a self-closing `<diagram slug="…" caption="…"/>` tag. `caption` is per-reference prose and is never stored on the entity. The slice mirrors the design-system module: serializer, services, REST routes, a `diagram-tools` MCP server (create/get/update/delete/list), system prompt, and client/server plugins. `source` is validated best-effort via `mermaid.parse()` (warnings only, never blocking). On the client, `<diagram/>` is a self-closing reference: `DiagramView` fetches `source` by slug and renders mermaid, `/diagram` authors source then creates the entity and inserts the reference, and editing PATCHes the entity while the caption stays per-reference.

### Changed
- The `c4s` spec-reader and brief-implementer skills (and their templates) now document the `c4s ask --project <symlink-path>` workaround for `PROJECT_NOT_FOUND` when the project directory is reached through a symlink.

### Removed
- Retired the inline content-bearing diagram block (`<diagram>…DSL…</diagram>`) along with the dead `xml_block_content` parser rule and the `diagram-source-escape` shared module, in favor of the entity-backed reference.

## [1.0.18] - 2026-06-16

### Added
- User-supplied ANTHROPIC API key management — a new `agent_credential` table stores the user's API key encrypted at-rest, with `GET`/`PUT`/`DELETE` `/api/agent/credentials` endpoints that never return the key in plaintext. The `AgentSection` component lets users enter and manage their key with success/error feedback, and `ChatService` injects the key into the environment for agent turns so users can run chat on their own credentials.

### Changed
- Bumped `@inharness-ai/agent-adapters` to 0.8.1.

## [1.0.17] - 2026-06-14

### Added
- Design system entity — a complete new module for creating, listing, and managing design systems through a dedicated UI (`NewDesignSystemPopover`, list page, and a full detail panel), backed by client/server plugins, REST routes, services, a `design-system` MCP server, and migrations `036`–`038`. UI views can now reference a design system by slug.
- Mid-turn chat message queuing — messages typed during a live turn are queued and delivered mid-turn (or merged after the turn). Queued messages render inline in the conversation as dimmed, dashed "ghost" bubbles that become solid once delivered, with a compact "N queued" counter and a clear-all action in the input area. Backed by migration `038_chat_queued_message` and queue state in `useChat`.

## [1.0.16] - 2026-06-11

### Added
- Project-less welcome page — a new `/welcome` route serves as an entry point when no project is active, letting users view and add projects to their workspace before selecting one. `WelcomePage` pairs with a server-side directory browser in `AddProjectDialog` for picking project directories.
- Multi-workspace support — projects can now belong to multiple workspaces, resolved through a new workspace registry. A `--workspace` CLI option disambiguates a project registered in more than one workspace, and a `ProjectSwitcher` UI plus `/api/workspace` routes manage workspace membership and project context.
- `describe` CLI command — returns on-demand JSON Schema for a given entity type or view, with error handling for invalid views, improving schema discovery for agents.
- Vitest testing framework — test infrastructure (`tsconfig.test.json`, `vitest.config.ts`, `tests/` helpers) plus an AC-coverage script (`scripts/ac-coverage.mjs`) and a broad initial suite of unit and integration tests across CLI, serialization, references, and DB migrations.
- `fable-5` chat model with adaptive thinking, surfaced across `ChatOverlay`, `UsageBadge`, and chat state.
- Onboarding configuration fields — a `DirectoriesSection` for specifying directory paths, `LanguageFields` (backed by `shared/languages.ts`), and a local "elevator pitch" project description field.
- Danger Zone settings section for destructive project actions.

### Changed
- Major server refactor — `src/server/index.ts` (~1000 lines) decomposed into dedicated `server/workspace/` modules (registry, bootstrap, project-context, context-cache, middleware, db-migration) with project-scoped DB access and a per-project plugin host (`host.ts` → `project-host.ts`).
- `useEntityDraftEditor` hook standardizes draft management and autosave across all entity detail panels (AC, DTO, endpoint, table, UI view); `CreateBriefDialog` simplified by removing the extra prompt input.
- `catalog` command enriched with row counts, descriptions, `roleNoun`, and `mcpToolsLine` for better smoke-test output; entity system prompts clarified.
- `ChatOverlay` now prioritizes a one-shot seed prompt over draft input via a new `seedPrompt` store state, ensuring fresh context when starting seeded threads.
- Bumped `@inharness-ai/agent-adapters` to 0.6.4.

## [1.0.15] - 2026-06-09

### Added
- M30 Static HTML preview — new `HtmlViewer` component renders read-only previews of `.html` files, backed by a static file server (`static.ts` / `static-html.ts`) with secure access and proper MIME-type handling. `router.tsx` routes `.html` files to the viewer, the `Sidebar` shows distinct icons for `.html` vs `.md`, and `PagesService` plus the file watcher now recognize HTML files.
- Chat orchestration for seeded threads — `startSeededThread` seeds new chat threads with a prompt for immediate agent interaction, paired with a sticky `ActionBar` UI and a new AC analysis service (`ac-analysis.service.ts`). `StyleOption` / `WritingStyleList` / `ProjectSection` now badge user-defined writing styles.
- `find-references` CLI command and core reference-search logic (`core/references`) supporting static and dynamic references, with `ReferencesService` delegating to the shared core and extended XML-tag matching.

### Changed
- M29 Slug-Based Entity Identity — entities are now identified solely by slug, replacing the previous integer-ID system. Adds an `entitiesDir` config option for committed entity JSON files, an `EntityStore` / `EntityIndexer` / `EntitiesWatcher`, a `MutateOpts` interface for granular control over file persistence, and migration `035_m29_slug_identity` for the ID→slug transition.
- `UsageBadge` context-window occupancy now uses the sum of input and output tokens for accurate context-utilization display.

## [1.0.14] - 2026-06-03

### Removed
- Obsolete acceptance criteria seed migration `026_ac_seed.sql` (stale AC data for modules M06, M19, M20 and associated tags), as part of cleaning up unused database migration scripts.

## [1.0.13] - 2026-06-03

### Added
- `projectKey` utility for consistent, project-scoped key management across components.

### Changed
- Chat state is now persisted under project-specific keys, isolating chat state across different project contexts.
- System prompt messages translated to English, with refined layout in `ChatOverlay` and `SystemPromptView`.
- Bumped `@inharness-ai/agent-adapters` to 0.6.3.

## [1.0.12] - 2026-06-02

### Added
- M28 Git Sync — release activities can now be automatically synced with your git repository. A new Git section in `SettingsPage` (`GitSection`) manages sync options for commits and pushes, backed by a `GitService` that detects the git repository and performs best-effort commit/push operations during release creation and remote pushes. Outcomes surface to the user via toast notifications, and API responses include git sync results for visibility into success or failure. New `/api/git` route, `useGitStatus` hook, and shared `git` / `release-push` types.

## [1.0.11] - 2026-05-31

### Added
- M27 Project Clone — bootstrap a local project from a published remote project. New `--clone <slug>` CLI option, backed by `ReleaseImportService` (validation, error handling) and the `release_import` table (migration `034_release_import`) that logs each clone attempt with its success or error state.
- `--remote-url <url>` CLI option for a sticky override of the remote API base URL.
- Chat session-lock — model and reasoning settings are now immutable for the duration of a chat session, with a chat configuration API exposing session resume constraints (migration `033_chat_initial_architecture_config`).
- Error handling for unknown writing styles in `ProjectSection`, surfacing a relevant message to the user.

### Changed
- `BriefsList` now sorts briefs by release order via the new `useReleases` hook.
- Bumped `@inharness-ai/agent-adapters` to 0.6.2.

## [1.0.10] - 2026-05-29

### Added
- `UnreleasedBanner` component surfacing unreleased changes in `ReleasesList` and `ReleaseDetail`.
- Remote project update flow — `RemoteProjectSection` gains create/update with validation and error handling, backed by an expanded `/api/remote-project` route, `useRemoteProject` hook, and `remote-http-client` / `remote-auth` support. Migration `032_release_push_remote_project_id_nullable` makes the release-push remote project id nullable.

### Changed
- Chat model support extended to Opus 4.8 — updated model labels and reasoning levels across `ChatOverlay`, `UsageBadge`, and chat state.
- Bumped `@inharness-ai/agent-adapters` and `@inharness-ai/agent-chat` dependencies; extended `reference-tools` and shared `xml-tags` helpers.

## [1.0.9] - 2026-05-28

### Added
- `SettingsPage` — centralized settings UI with dedicated sections (`AppearanceSection`, `AgentSection`, `EntitiesSection`, `ProjectSection`, `RemoteProjectSection`, `ServerSection`, `UserSettingsSection`, `AboutSection`) wrapped in a shared `SettingsCard`. The `Sidebar` and `UserSection` now navigate to it, and a new `RestartRequiredBanner` surfaces when settings changes require a server restart.
- Remote project plumbing — `/api/remote-project` route, `useRemoteProject` hook, and `shared/remote-project.ts` types, plus `RemoteAuthService` / `RemoteHttpClient` extensions.
- `shared/code-ranges.ts` and `shared/xml-tags.ts` helpers, and a `usePagesIndex` hook.

### Changed
- Rewrote `xml-chip-preprocess` and tightened `Editor` / `PlanEditor` around the new code-range helpers.
- `UserSection` and `Sidebar` simplified — settings navigation replaces inline controls.

### Removed
- `WritingStyleSelector` component (UI cleanup).

## [1.0.8] - 2026-05-26

### Added
- Push to remote — bundle a release into a tarball and push it to the remote claude4spec API. Adds the `/api/release-pushes` route, `ReleasePushService` and `ReleaseBundleService` (tarball packaging via `tar`), and migration `031_release_push`, with `RemoteHttpClient` / `RemoteAuthService` support for the authenticated upload. Client side: a "Push to remote" release action, the `ReleasePushesList` panel, the `useReleasePushes` hook, and `releasePushesApi`. Includes a `verify-bundle` script for validating produced tarballs.

## [1.0.7] - 2026-05-25

### Added
- M24 Remote Account — device-flow login to the remote claude4spec API with a local session store (migration `030_remote_session`). Adds the `/api/remote-account` route (`GET /`, `POST /login/start`, `POST /login/poll`, `POST /logout`), `RemoteAuthService`, a single-per-process `RemoteHttpClient` with a startup reachability check, and a `remoteApiUrl` config override (defaults to the production remote). Client side: `remoteAccountApi`, the `useRemoteAccount` hook, and a `UserSection` in the sidebar.
- `SegmentedControl` component for view switching, plus a `ContextLinkBar` in the chat overlay.
- Shared entity-list primitives under `entities/_shared/` (`EntityListRow`, `ListPageHeader`, `ListPageLayout`, `ListScrollArea`, `TagFilterBar`, `EntityViewSwitcher`, `EntityDetailToolbar`, `useEntityListQuery`) that deduplicate the per-entity list and detail pages.

### Changed
- Reworked every entity list page (ac, dto, endpoint, database-table, ui-view) onto the shared `_shared/` primitives, replacing `ChatToggleButton` with `SegmentedControl` and centralizing tag filtering, list scrolling, and view switching.
- `EditorToolbar` now takes a `path` prop instead of `selection`, simplifying its callers (`PlanPage`, `PatchDetail`, `BriefDetail`, `ReleaseDetail`).
- Improved localization and wording in `SystemPromptView` and `OutlineFloater`.

### Removed
- Legacy marketing `site/index.html` and the unused `ChatToggleButton` component.

## [1.0.6] - 2026-05-21

### Added
- `c4s-tools` MCP server — exposes the cross-spec `c4s ask` Q&A flow over MCP, so it works in plan mode where Bash tools are filtered out. The plugin host registers MCP server factories and builds a fresh instance per turn.
- Brief "implemented" workflow, with a status pill and collapsible patch view in the UI.

### Changed
- Extracted the shared `ask` logic into `src/core/ask/run-ask.ts`; the `c4s ask` CLI is now a thin wrapper over it.

### Removed
- `list_brief_versions` / `get_brief_version` tools from the brief-tools MCP surface.

### Fixed
- Restored a green client typecheck (`tsconfig.client.json`): widened the sidebar-tab `icon` contract to accept lucide-react's `size?: number | string`, and guarded `Tag.counts[...]` lookups against `undefined` under `noUncheckedIndexedAccess`.

## [1.0.5] - 2026-05-19

### Added
- `c4s ask` — synchronous CLI Q&A against a running `npx claude4spec` server. Supports `--ct chat | brief | patch`, thread continuation via `--thread <id>`, and explicit server override via `--server <url>`. Skill templates (`c4s-spec-reader`, `c4s-brief-implementer`) document the escalation path as optional — only available when both `c4s` and the server are present.
- `POST /api/threads/:id/ask` — synchronous JSON sibling of `POST /api/chat` (SSE). Shares the same adapter pool, `pendingInputs` map, and tool whitelist via a new `routes/agent-turn.ts` module extracted from `chat.ts`.

### Changed
- The server now binds to a single, deterministic port (the `port+1` fallback is gone). `EADDRINUSE` fails fast with a clear message so that `c4s ask` can reliably discover the server through `.claude4spec/config.json.port`.

## [1.0.4] - 2026-05-18

### Added
- M23 Patches — patches (`.claude4spec/patches/`) become a first-class source alongside pages and briefs: versioned in `page_version` (`kind='patch'`) and chat-enabled (`chat_thread.context_type='patch'`). Adds a patches route/service, patch chat context, frontmatter indexing, and client views (`PatchDetail`, `PatchEditor`, `usePatches`, `PageViewSwitcher`).

### Changed
- Dropped the `CHECK` constraints on `page_version.kind` and `chat_thread.context_type` (migrations 028/029); allowed values are now validated in the application layer, so future source and context types need no migration.

## [1.0.3] - 2026-05-16

### Changed
- Set `package.json` `homepage` to `https://claude4spec.inharness.ai` (was the GitHub `#readme` anchor) — npm now links the package to the project site.
- Added `Homepage` link to the README's Links section.

### Fixed
- Included `docs/screenshots` in the `files` whitelist so the README hero image ships in the npm tarball instead of 404-ing on the package page.

## [1.0.2] - 2026-05-14

### Changed
- Rewrote `README.md` with new positioning ("plan the whole system before your agent writes a line of code"), badges, requirements section, screenshot embeds, and clearer CLI/MCP guidance.
- Updated `package.json` `description` to match the new positioning.
- Polished marketing site (`site/index.html`): chat-overlay mock layout, copy refinements, command-box width.

### Added
- `docs/screenshots/hero.png` and `docs/screenshots/hero-dark.png` referenced by the README.

## [1.0.1] - 2026-05-13

### Fixed
- Added `@openai/codex-sdk`, `@opencode-ai/sdk`, `@google/gemini-cli-core` as direct dependencies to satisfy static imports in `@inharness-ai/agent-adapters@0.4.0` (declared as optional peers there, but statically bundled).

## [1.0.0] - 2026-05-13

Initial public release.

### Added
- `claude4spec` CLI — local-first editor for system specifications (markdown + SQLite).
- `c4s` CLI — read specification entities (endpoints, DTOs, tables, AC, UI views) by slug.
- `c4s-mcp` — MCP server for reading specification entities.
- React-based web editor with tiptap, chat overlay, and live page rendering.
- Skills `c4s-spec-reader` and `c4s-brief-implementer` for Claude Code integration.
- Acceptance Criteria entity and tooling.
- Briefs and patches workflow for spec-driven implementation.

[1.0.21]: https://github.com/InHarness/claude4spec/compare/v1.0.20...v1.0.21
[1.0.20]: https://github.com/InHarness/claude4spec/compare/v1.0.19...v1.0.20
[1.0.19]: https://github.com/InHarness/claude4spec/compare/v1.0.18...v1.0.19
[1.0.18]: https://github.com/InHarness/claude4spec/compare/v1.0.17...v1.0.18
[1.0.17]: https://github.com/InHarness/claude4spec/compare/v1.0.16...v1.0.17
[1.0.16]: https://github.com/InHarness/claude4spec/compare/v1.0.15...v1.0.16
[1.0.15]: https://github.com/InHarness/claude4spec/compare/v1.0.14...v1.0.15
[1.0.14]: https://github.com/InHarness/claude4spec/compare/v1.0.13...v1.0.14
[1.0.13]: https://github.com/InHarness/claude4spec/compare/v1.0.12...v1.0.13
[1.0.12]: https://github.com/InHarness/claude4spec/compare/v1.0.11...v1.0.12
[1.0.11]: https://github.com/InHarness/claude4spec/compare/v1.0.10...v1.0.11
[1.0.10]: https://github.com/InHarness/claude4spec/compare/v1.0.9...v1.0.10
[1.0.9]: https://github.com/InHarness/claude4spec/compare/v1.0.8...v1.0.9
[1.0.8]: https://github.com/InHarness/claude4spec/compare/v1.0.7...v1.0.8
[1.0.7]: https://github.com/InHarness/claude4spec/compare/v1.0.6...v1.0.7
[1.0.6]: https://github.com/InHarness/claude4spec/compare/v1.0.5...v1.0.6
[1.0.5]: https://github.com/InHarness/claude4spec/compare/v1.0.4...v1.0.5
[1.0.4]: https://github.com/InHarness/claude4spec/compare/v1.0.3...v1.0.4
[1.0.3]: https://github.com/InHarness/claude4spec/compare/v1.0.2...v1.0.3
[1.0.2]: https://github.com/InHarness/claude4spec/compare/v1.0.1...v1.0.2

[1.0.22]: https://github.com/InHarness/claude4spec/compare/v1.0.21...v1.0.22

[1.0.23]: https://github.com/InHarness/claude4spec/compare/v1.0.22...v1.0.23

[1.0.24]: https://github.com/InHarness/claude4spec/compare/v1.0.23...v1.0.24

[2.1.11]: https://github.com/InHarness/claude4spec/compare/v2.1.0...v2.1.11
[2.1.64]: https://github.com/InHarness/claude4spec/compare/v2.1.11...v2.1.64
[2.1.68]: https://github.com/InHarness/claude4spec/compare/v2.1.64...v2.1.68
[2.1.88]: https://github.com/InHarness/claude4spec/compare/v2.1.68...v2.1.88
[2.1.111]: https://github.com/InHarness/claude4spec/compare/v2.1.88...v2.1.111
[2.1.125]: https://github.com/InHarness/claude4spec/compare/v2.1.111...v2.1.125
[2.1.130]: https://github.com/InHarness/claude4spec/compare/v2.1.125...v2.1.130
[2.1.193]: https://github.com/InHarness/claude4spec/compare/v2.1.169...v2.1.193
[2.1.200]: https://github.com/InHarness/claude4spec/compare/v2.1.199...v2.1.200
[2.1.199]: https://github.com/InHarness/claude4spec/compare/v2.1.193...v2.1.199
[2.1.169]: https://github.com/InHarness/claude4spec/compare/v2.1.158...v2.1.169
[2.1.158]: https://github.com/InHarness/claude4spec/compare/v2.1.130...v2.1.158
