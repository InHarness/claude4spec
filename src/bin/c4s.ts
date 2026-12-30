#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readPackageVersion } from './c4s/package-version.js';
import { assertFlagValues, assertKnownFlags, parseArgs, waitServerSeconds } from './c4s/args.js';
import { setServerWaitSeconds } from '../core/agent/http.js';
import { CliError, codeToExit } from './c4s/errors.js';
import { runWithStreamDiscipline } from './c4s/streams.js';
import { assertExecutionModeSelectors, type CliCommandContribution } from './c4s/registry.js';
import { inlineMentionCommand } from './c4s/commands/inline-mention.js';
import { singleElementCommand } from './c4s/commands/single-element.js';
import { elementListCommand } from './c4s/commands/element-list.js';
import { taggedListCommand } from './c4s/commands/tagged-list.js';
import { taggedListMixedCommand } from './c4s/commands/tagged-list-mixed.js';
import { detailCommand } from './c4s/commands/detail.js';
import { catalogCommand } from './c4s/commands/catalog.js';
import { describeCommand } from './c4s/commands/describe.js';
import { listTagsCommand } from './c4s/commands/list-tags.js';
import { findReferencesCommand } from './c4s/commands/find-references.js';
import { getEntitiesCommand } from './c4s/commands/get-entities.js';
import { getFieldContentCommand } from './c4s/commands/get-field-content.js';
import { listEntitiesCommand } from './c4s/commands/list-entities.js';
import { listPagesCommand } from './c4s/commands/list-pages.js';
import { getPageOutlineCommand } from './c4s/commands/get-page-outline.js';
import { getSectionsCommand } from './c4s/commands/get-sections.js';
import { getPageCommand } from './c4s/commands/get-page.js';
import { searchPagesCommand } from './c4s/commands/search-pages.js';
import { searchEntitiesCommand } from './c4s/commands/search-entities.js';
import { checkConsistencyCommand } from './c4s/commands/check-consistency.js';
import { resolveIdentityCommand } from './c4s/commands/resolve-identity.js';
import { resolveCommand } from './c4s/commands/resolve.js';
import { agentCommand } from './c4s/commands/agent.js';
import { askCommand } from './c4s/commands/ask.js';
import { pluginsCommand } from './c4s/commands/plugins.js';
import { trustPluginsCommand } from './c4s/commands/trust-plugins.js';
import { registerHomeCommand } from './c4s/commands/register-home.js';
import { trustExportCommand } from './c4s/commands/trust-export.js';
import { trustImportCommand } from './c4s/commands/trust-import.js';
import { waitReadyCommand } from './c4s/commands/wait-ready.js';
import { convertToWorkspaceCommand } from './c4s/commands/convert-to-workspace.js';
import { createBriefCommand } from './c4s/commands/create-brief.js';
import { listBriefsCommand } from './c4s/commands/list-briefs.js';
import { getBriefCommand } from './c4s/commands/get-brief.js';
import { createPatchCommand } from './c4s/commands/create-patch.js';
import { listPatchesCommand } from './c4s/commands/list-patches.js';
import { markBriefImplementedCommand } from './c4s/commands/mark-brief-implemented.js';
import { createPlanCommand } from './c4s/commands/create-plan.js';
import { runWorkflowCommand } from './c4s/commands/run-workflow.js';
import { stopWorkflowCommand } from './c4s/commands/stop-workflow.js';
import { runRemoteCommand } from './c4s/commands/run-remote.js';
import { runOverviewCommand } from './c4s/commands/run-overview.js';
import { runDiffCommand } from './c4s/commands/run-diff.js';
import { listSkillsCommand } from './c4s/commands/list-skills.js';
import { loadSkillFileCommand } from './c4s/commands/load-skill-file.js';
import { installSkillsCommand } from './c4s/commands/install-skills.js';
import { createPluginCommand } from './c4s/commands/create-plugin.js';
import { listWorkspacesCommand } from './c4s/commands/list-workspaces.js';
import { releaseListCommand } from './c4s/commands/release-list.js';
import { releaseShowCommand } from './c4s/commands/release-show.js';
import { releaseDiffCommand } from './c4s/commands/release-diff.js';

/**
 * L14 — CLI Commands: every command a module contributes to this bin, keyed
 * by name. The bin itself holds no domain logic — each contribution's
 * `handler` delegates to its owning module's core (see registry.ts).
 */
const COMMANDS: CliCommandContribution[] = [
  inlineMentionCommand,
  singleElementCommand,
  elementListCommand,
  taggedListCommand,
  taggedListMixedCommand,
  detailCommand,
  resolveCommand,
  catalogCommand,
  describeCommand,
  listTagsCommand,
  findReferencesCommand,
  // 0.2.6 — the CLI stops narrowing the core's operation set. Every one of the
  // fourteen M39 operations is reachable from here: these ten by their own name,
  // the other four through the tag commands and `catalog`/`describe` above,
  // which are aliases with a fixed `--view`.
  getEntitiesCommand,
  getFieldContentCommand,
  listEntitiesCommand,
  listPagesCommand,
  getPageOutlineCommand,
  getSectionsCommand,
  getPageCommand,
  searchPagesCommand,
  searchEntitiesCommand,
  checkConsistencyCommand,
  resolveIdentityCommand,
  // 2.1.11 — the release module's readers, the first commands a module beyond
  // the M39 core contributes; each renders its catalog row 1:1.
  releaseListCommand,
  releaseShowCommand,
  releaseDiffCommand,
  agentCommand,
  askCommand,
  pluginsCommand,
  trustPluginsCommand,
  registerHomeCommand,
  // 2.1.116 (M31 `m31cli01`) — moving plugin trust between machines, server-free;
  // registry administration outside the operations catalog, like the two above.
  trustExportCommand,
  trustImportCommand,
  // 2.1.116 (M31 `m31cli01`, `m06sqld7`) — the workspace readiness, the first
  // command of mode `workspace-delegating`; outside the operations catalog as
  // the state of the environment (M43 `l3admit0`).
  waitReadyCommand,
  // 2.1.112 (M31 `udmmamcq`) — mode `home-write`: registry administration
  // outside the operations catalog (M43 `hueys3ol`), like the two above.
  convertToWorkspaceCommand,
  createBriefCommand,
  listBriefsCommand,
  getBriefCommand,
  createPatchCommand,
  listPatchesCommand,
  markBriefImplementedCommand,
  createPlanCommand,
  // 2.1.114 (M66 `n0f2z4dn`) — the generic start/resume and stop of a run of any
  // workflow of the registry; the `cli` channel of `run_workflow` / `stop_workflow`.
  runWorkflowCommand,
  stopWorkflowCommand,
  // 2.1.193 (M55 `uvihvstj`) — ordering and continuing a Remote Run from the terminal; the `cli`
  // channel of `run_remote`, delegating to `POST /api/runs`.
  runRemoteCommand,
  // 2.1.134 (M66) — the overview and the diff of a run, read from the terminal.
  runOverviewCommand,
  runDiffCommand,
  listSkillsCommand,
  loadSkillFileCommand,
  installSkillsCommand,
  createPluginCommand,
  listWorkspacesCommand,
];
const COMMANDS_BY_NAME = new Map(COMMANDS.map((c) => [c.name, c]));

const HELP = `Usage: c4s <command> [options]

Tag commands (1:1 with XML tag names):
  inline_mention --type <t> --slug <s>
  single_element --type <t> --slug <s>
  element_list --type <t> --slugs <s1,s2,...>
  tagged_list --type <t> --tags <t1,t2,...> [--tag-filter and|or]
  tagged_list_mixed --tags <t1,t2,...> [--tag-filter and|or]

Detail view (no XML counterpart):
  detail --type <t> --slug <s>

Graph reader (no XML counterpart):
  find-references --type <t> --slug <s> [--include-tag-matches] [--pages <dir>]
                                    exhaustive sweep — every hit, no paging (takes no
                                    --limit/--offset). Prints a JSON ARRAY; since 0.2.6
                                    each hit also carries rootId (and anchor, when the
                                    position falls inside an indexed section), so hits from
                                    two roots are no longer indistinguishable.
                                    --pages <dir> narrows the sweep to that one directory.

Utility:
  resolve <file.md> [--format inline|json]

Agent:
  agent "<msg>" --ct <value>                 generic turn in any value of the project registry;
                                              verbose (all messages + reasoning). 'brief' is in no registry
  agent "<msg>" --brief <path>                new codebase_chat thread on an existing brief, then turn on it
                                              (<path> = briefPath of create-brief, a leading
                                              .claude4spec/briefs/ is stripped; only the default --ct,
                                              no --thread; unknown brief is NOT_FOUND)
  agent "<msg>" --plan <planPath>             new executor thread on an existing plan, then turn on it
                                              (<planPath> relative to the plans dir, a leading
                                              .claude4spec/plans/ is stripped; --ct not needed,
                                              no --thread/--brief; unknown plan is NOT_FOUND)
  agent "<msg>" --ct patch --patch <path>     new patch thread on an existing patch, then turn on it
                                              (<path> as create-patch / list-patches print it, a leading
                                              .claude4spec/patches/ is stripped; no --thread/--brief/--plan;
                                              unknown patch is NOT_FOUND)
                                              agent founds no brief: --spec/--from/--to/--roots/--suffix
                                              are INVALID_ARGS — use create-brief, then agent --brief
  agent "<msg>" --thread <id>                 continue any thread (--ct not needed)
  ask "<msg>"                                 read-only peer-consult shorthand (the peer picks its
                                              consultation value, e.g. pages_reader; terse)
  ask "<msg>" --thread <id>                   continue an existing consultation thread
    --server <url>                                    override server discovery (remote / one-off --port)
                                                      accepted by every server-delegating command, not just these
    --effort <off|low|medium|high|max>                reasoning level for the turn; omitted = the server
                                                      decides (its default on a new thread, the
                                                      first turn's level on --thread)
    --model <id>                                      model for the turn; omitted = the server decides;
                                                      selectable list: the peer's GET /api/chat/config

Discovery (through the server's operations — see "Server required" below):
  catalog                          counts + version + description + roleNoun + mcpToolsLine per type (smoke test)
  describe --type <t>              what a type IS: JSON Schemas, the value constraints a write
                                    must satisfy, selectableFields (the names --select takes),
                                    contentFields (fields no generic read carries, with the
                                    operation that issues them) and searchableFields. Call it
                                    before a read as well as before a write. 'views' left the
                                    payload in 0.2.22 with the view axis itself
  list-tags [--with-counts] [--min-count <n>] [--co-occurring-with <slug>]
                                    Since 0.2.6 this is the paginated { items, total, hasMore }
                                    (was { tags: [...] }), and per-type counts are OPT-IN via
                                    --with-counts — they are a product of tags by types.
                                    --co-occurring-with names the tags sharing entities with one
  list-entities --type <t> [--tags <t1,t2>] [--tag-filter and|or]
                [--sort createdAt|title|slug] [--dir asc|desc] [--mode items|count]
                                    rows are { slug, title }; only the default createdAt order
                                    has a write-stable offset window. Absorbed list-slugs,
                                    which is gone without an alias
  get-entities --type <t> --slugs <s1,s2> [--select <f1,f2>]
                                    several entities in one call. --select names top-level
                                    fields (slug/title/tags always come back); omit it for
                                    everything except content-bearing fields, --select= for the
                                    identity skeleton alone
  get-field-content --type <t> --slug <s> --field <f>
                                    the content of one content-bearing field — the only way to
                                    read one, since no generic read carries it
  search-entities --type <t> (--query <q> | --regex <r>) [--fields <f1,f2>]
                  [--mode count|map|hits]
                                    --type is required, and exactly one of --query/--regex; a hit is
                                    an ENTITY, { slug, title, matchCount }, and --mode hits adds
                                    hunks[] + omittedChars. There is no --context and no --select:
                                    a fragment is evidence, not a projection. Unlike search-pages a
                                    pattern may cross a line. The output always declares
                                    searchedFields
  resolve-identity --query <q> [--types <t1,t2>] [--limit <n>]
                                    the only cross-type command: "what is this called?"
  check-consistency [--severity error|warning] [--rule <r>] [--limit <n>]
                                    the 17 rules: broken references (one list, by reason),
                                    unanchored headings, code blocks, refused payload upgrades,
                                    drift between disk and index

Pages and sections (a page is (rootId, path); an anchor is globally unique):
  list-pages --root-id <id> [--prefix <p>] [--sort path|modified]
  get-page-outline --root-id <id> --path <p>
                                    the page's headings as a TREE in document order — a table of
                                    contents; each node carries its anchor, level and body size
  get-sections --anchors <a,b,c> [--include-subtree]
                                    bodies of several sections in ONE call, one item PER SECTION:
                                    the anchors in input order and, with --include-subtree, each
                                    one's subtree behind it in document order; an unknown anchor
                                    errors inside its own item and the exit code stays 0
  get-page --root-id <id> --path <p>
                                    the page as sections keyed by anchor, with frontmatter and
                                    preamble as fields, XML tags untouched; --format text
                                    assembles markdown; no line window — a cut read resumes
                                    through get-page-outline + get-sections
  search-pages (--query <q> | --regex <r>) [--root-id <id>] [--mode count|map|hits]
               [--path-include <re>] [--path-exclude <re>] [--anchors <a1,a2>] [--context <n>]
                                    hits carry an anchor

Pagination (every list command above):
  --limit <n> / --offset <m>        output carries total + hasMore under a stable sort.
                                    Not accepted by catalog, describe, get-entities, get-sections
                                    (the last two are fetch-by-key: the caller names the rows,
                                    so the valve is the input-length cap plus the response budget),
                                    nor by resolve-identity / check-consistency, whose output is
                                    bounded by its own nature (a top-N ranking; a counted report).

Releases (M17 — server-delegating; each command renders its operation 1:1 and prints the
same payload the MCP tool returns, through GET /api/releases…?view=operation):
  release-list [--limit N] [--offset N]
                                    { releases, total }, newest first
  release-show --release <name> [--include pages,entities] [--entity-types <t1,t2>]
               [--slugs …] [--paths <p> …] [--projection presence] [--limit N] [--offset N]
                                    what the release holds: entity slugs and page paths;
                                    --paths / --slugs narrow what the server reads (same
                                    rules as release-diff). --projection presence answers
                                    presence rows instead: exists and size per page (with
                                    its section map) and per entity, no content; a named
                                    page or slug absent in the release is exists: false
  release-diff --from <name|initial|null> --to <name|current>
               [--include …] [--entity-types …] [--slugs …] [--roots …] [--paths <p> …]
               [--summary-only] [--section-offset N] [--section-limit N] [--limit N] [--offset N]
               [--entity-view <changes|full>]
                                    what changed between two releases, or a release and the
                                    current state; an updated entity comes as changed lines
                                    (hunks), with --entity-view full as both full states; --slugs (with exactly one --entity-types)
                                    narrows to single entities, --paths repeats. The filters
                                    narrow what the server reads, not only the reply: an absent
                                    slug gives an empty list, not an error. An entity whose
                                    payload upgrade is refused comes back with rejected
                                    Flags are the operation's parameters in kebab-case
                                    (fromReleaseName → --from, toReleaseName → --to,
                                    releaseName → --release). Lists are comma-separated and sent
                                    as written — the server judges them. The window is the
                                    operation's: without --limit at most 5 entries in entities[]
                                    and in pages[]. A cut answer carries truncated +
                                    truncationHint, the hint already in flag form. An unknown or
                                    missing flag is INVALID_ARGUMENT before anything is sent.

Plugins (M33 — server-delegating: reports the SERVER host's loader, not a second one):
  plugins list                     pool packages: tier, version, contributed types (exit 0)
  plugins status                   per-package load state + reason + hostApiVersion + overlay trust (exit 0)
  plugins doctor                   migration path per incompatible package (exit HOST_API_INCOMPATIBLE if any)
  trust-plugins --cwd <dir> [--workspace <name>] [--mode dev|prod] <true|false>
                                    server-free: sets trustProjectPlugins for a project directly in
                                    workspaces.json, creating the project record if absent — for
                                    non-interactive Docker plugin smoke-testing (see DOCKER.md). A
                                    project of a workspace with a home is trusted in the registry
                                    only; a <dir> inside that home its workspace.json does not list
                                    → PROJECT_NOT_IN_WORKSPACE_FILE (workspace.json is never written).
                                    Otherwise the shared --workspace selector names the registry
                                    workspace; without it the CLI runtime resolves it (the registry
                                    workspace already holding <dir>, else the global 'default').
                                    A <dir> in no git repository → PROJECT_NOT_IN_REPO: run
                                    claude4spec in <dir> (its start creates the repository)
  register-home --cwd <dir> [--port <n>] [--workspace <name>]
                                    server-free (2.1.67): registers the EXISTING workspace home <dir>
                                    (it must carry .claude4spec/workspace.json — else
                                    WORKSPACE_FILE_MISSING; $HOME → INVALID_ARGS) in workspaces.json;
                                    writes nothing into <dir>. Prints { workspace, home, defaultPort,
                                    created } — created: false when the entry was already there.
                                    --port is the entry's defaultPort, an attribute, never a
                                    selector: a later bare start in <dir> (or with --cwd <dir>)
                                    selects it, and a start's --port overrides and persists it
                                    Build a machine in an empty HOME in this order:
                                    register-home → trust-import → start the server (claude4spec
                                    --cwd <home>) → wait-ready --cwd <home> --wait-server <s>.
                                    The registry commands exit 0 on a write and on an idempotent
                                    repeat.
  trust-export --cwd <home>
                                    server-free, mode registry-read (2.1.116): prints the plugin trust
                                    of the projects of the registered home <home> as
                                    { version, projects: [{ projectId, path }] } — the pairs with
                                    trustProjectPlugins: true, path relative and canonical; none →
                                    projects: []. An unreadable registry → REGISTRY_READ_FAILED.
  trust-import <file> --cwd <home>
                                    server-free, mode registry-write (2.1.116): reads a trust-export
                                    file and grants the plugin trust (the trust prompt's consent) to
                                    each pair whose path equals the path of that id in the
                                    workspace.json of the registered home <home>; any other pair is
                                    skipped with a warning. One registry write; a repeat changes
                                    nothing. Prints { home, imported, skipped }. A bad file →
                                    INVALID_ARGS; a broken workspace.json → WORKSPACE_FILE_INVALID.
  wait-ready --cwd <home> [--wait-server <s>]
                                    mode workspace-delegating (2.1.116): the workspace readiness on
                                    the server of the registered home <home> (GET
                                    /api/workspace/readiness). Waits until no project of the home's
                                    repository is queued or building, activates a project that needs
                                    activation (no browser opens), reads the overlay verdict of every
                                    project with plugin trust. Prints { projects: [{ projectId, path,
                                    state, reason?, overlayVerdict? }], warnings } — a project outside
                                    the home's repository is skipped with a warning. A failed build
                                    or a negative overlay verdict → WORKSPACE_NOT_READY (exit 1) with
                                    every project and its state in the envelope. Starts no server:
                                    --wait-server waits for one to listen.
  convert-to-workspace [--cwd <dir>] [--to <dir>] [--yes]
                                    server-free, mode home-write (2.1.112): turns the project in the
                                    root of its git repository (<dir>, default the current directory)
                                    into a project of a workspace whose home is that repository root.
                                    Moves the project's .claude4spec/ and page roots into <to>/
                                    (default: the project's id) with git history, writes
                                    .claude4spec/workspace.json with the same id, registers the home,
                                    unpins the project from every registry workspace and moves its
                                    db slot; a failed step undoes the earlier ones. Nothing is
                                    committed. Asks for a confirmation in a terminal; --yes skips it.
                                    Prints { home, workspace, created, id, path, moved, slot, unpinned }.
                                    NOT idempotent: a repeat is refused NOT_A_ROOT_PROJECT.
                                    Refusals: NOT_A_ROOT_PROJECT, PROJECT_IS_CODEBASE, WORKTREE_DIRTY
                                    (commit or stash the listed paths), CONVERT_TARGET_EXISTS,
                                    SERVER_RUNNING (stop the server of the source workspace),
                                    TTY_REQUIRED (no terminal and no --yes). Takes no
                                    --project/--workspace/--server. Voids trustProjectPlugins and the
                                    confirmed skill uses and spec projects of the project.

Brief/patch (M11 — server-delegating, like every read above):
  create-brief [--body-file <f>] [--spec <projectId> [--from <release>] --to <release> [--roots <ids>]]
             [--suffix <slug>]      mints a brief of this Codebase project; no agent turn runs.
                                    With --body-file the body you already wrote; without it a
                                    brief with the heading only, written later by
                                    agent "<msg>" --brief <briefPath>. Without --spec the brief
                                    has no origin (--from/--to/--roots refused); with --spec, --to
                                    is required, no --from = from the beginning, --roots go to
                                    origin.roots. Prints briefPath + hash
  list-briefs [--limit N] [--offset M] [--status implemented|pending]
                                    newest generated_at first, ties by path
  get-brief <brief-path> [--range <start>-<end>[,<start>-<end>…]] [--stat] [--query <fraza> | --regex <wzorzec>]
            [--limit <n>] [--offset <n>] [--hash <hash>]
                                    Wypisuje nagłówek jednego briefu oraz jego treść, konspekt albo trafienia według
                                    kontraktu odczytu artefaktu. <brief-path> relative to the briefs root
                                    (.claude4spec/briefs); --range is a list of 1-based inclusive line windows
                                    (<start>:<offset>-<end> from a hint), --stat the outline, --query/--regex the hits
                                    paged by --limit/--offset, --hash the version guard (CONTENT_CHANGED). Every value
                                    is sent as written — the server judges it. A cut answer carries truncated +
                                    truncationHint, the hint a runnable get-brief call with the contract's flags
  create-patch --release <name> --desc <s> [--kind drift|missing|incorrect|clarification]
             [--body-file <f>]      body from --body-file or stdin; --release names the release of
                                    the specification the implementation read (RELEASE_NOT_FOUND
                                    otherwise); the SERVER writes the file under the patches root
                                    and mints its name
  list-patches [--limit N] [--offset M] [--status pending|applied|rejected] [--release <name>]
                                    the project's patches in list_patches order (created_at asc,
                                    ties by path, undated last); --release a release name;
                                    --status the patch's resolved state (→ ?state=), e.g.
                                    c4s list-patches --status rejected (rejected patches, the
                                    reason in frontmatter.rejected_reason).
                                    Prints { items, total, hasMore }
  mark-brief-implemented <brief-path> [--project <id>]
                                     wraps PATCH /api/artifacts/brief/:path/frontmatter
                                     ('implemented' is the only mutable frontmatter key)

Plans (M10 — server-delegating; the one plan command, the rest are agent/UI operations):
  create-plan --title <t> --body-file <f>
                                    founds a plan (slug = slugify(title), immutable) with its
                                    first version and a top-level carrier thread; no agent turn
                                    runs. A taken slug is PLAN_ALREADY_EXISTS (exit 24), never
                                    suffixed. Prints { planPath, hash, threads: [<carrier threadId>] }
                                    — continue with agent --thread <threads[0]> or --plan <planPath>

Workflow runs (M66 — server-delegating; the engine's start and stop, shared by every workflow):
  run-workflow <workflow> <artefakt> [--input-project <id>] [--set <key=value>]...
               [--draft | --release-sha <sha>] [--new] [--queue]
               [--wait [--handoff <file>] [--progress-file <file>]]
                                    orders a new run of the Workflow project <workflow> over the
                                    input artifact <artefakt> (its project: --input-project, by
                                    default the current one; its kind: the description's input),
                                    executing the description of its latest release (the release
                                    and its marker SHA go to the run file). --set key=value: a
                                    value of the description's settings, once per key; a key not
                                    given takes its default (a wrong key or value is
                                    WORKFLOW_SETTING_INVALID). --draft: the description of the
                                    Workflow project's working tree, copied into the run file.
                                    --release-sha: the description of that release marker.
                                    No release: WORKFLOW_NOT_RELEASED; no such Workflow project:
                                    WORKFLOW_NOT_FOUND. A node this project cannot run does not
                                    refuse the start: the run waits there (node-unrunnable).
                                    --new: another run of the same input, suffixed -2, -3.
                                    Plan execution (M63; needs pages): run-workflow plan-execution
                                    <plan>, <plan> relative to the plans root; a plan already
                                    applied is PLAN_ALREADY_APPLIED, an unknown one PLAN_NOT_FOUND.
                                    Brief implementation (M65; a Codebase project with code-write):
                                    run-workflow brief-implementation <brief>, <brief> relative to
                                    the briefs root of the current (Codebase) project
  run-workflow --resume <id> [--answer <text>] [--queue]
               [--wait [--handoff <file>] [--progress-file <file>]]
                                    resumes the run with the Workflow project, release, settings and
                                    draft mode of its run file (a run file of another
                                    $schemaVersion: WORKFLOW_RUN_UNSUPPORTED); --answer answers its
                                    current waiting. --queue (also with --draft and --resume):
                                    at a busy repository the start or resume is admitted to the
                                    repository's start queue (state deferred, deferred: { ahead });
                                    without it a busy repository is WORKFLOW_RUNNING. Without
                                    --wait it prints { id, state, threadId } (POST /api/workflow-runs
                                    answers 202 before the loop's first step); state is deferred
                                    for a queued start, and threadId is absent for a queued new
                                    start. --wait: Wait until the run is in a state other than
                                    \`running\` and \`deferred\`, and return the final report
                                    { outcome, id, summary, decisions, conflicts, commits }
                                    (polls GET /api/workflow-runs/:id); no turn wait limit bounds
                                    it. A queued start that left the queue without starting
                                    (not-started) gives outcome failed with the refusal's code.
                                    Example: run-workflow plan-execution plan.md --queue --wait.
                                    --handoff
                                    writes the report to <file> in the runner's format, always: any
                                    error once --handoff is read writes outcome failed with code and
                                    message (id when the run exists). SIGTERM/SIGINT during --wait
                                    stops the run (report partial); before the start answered,
                                    failed without id (ABORTED). --progress-file: after every
                                    read of the state, the overview projection (GET
                                    /api/workflow-runs/:id?view=operation, no scope) is written
                                    to <file> verbatim and atomically (temp file, then rename);
                                    the last write holds the final state and comes before the
                                    handoff; a failed mirror changes neither the result nor the
                                    exit code. Example: run-workflow plan-execution
                                    silnik-workflow.md --wait --handoff handoff.json
                                    --progress-file progress.json. No <workflow> without
                                    --resume; a <workflow> without its artifact; a <workflow>,
                                    artifact, --input-project, --set, --draft, --release-sha or --new
                                    with --resume; --draft with --release-sha; a --set without = or
                                    with a repeated key; --answer without --resume; --handoff or
                                    --progress-file without --wait
                                    → RUN_WORKFLOW_ARGS_CONFLICT
  stop-workflow <id>                stops the running run at the next checkpoint of its loop (it then
                                    reads interrupted; resume with run-workflow --resume), or
                                    cancels its entry in the start queue. A run without a loop in
                                    process comes back unchanged. Prints { id, state, cancelled?,
                                    cancelTooLate? } — the state at the moment of the answer (also
                                    deferred or not-started); cancelled: true when the queue entry
                                    was cancelled (a new start then reads not-started, a resume
                                    its file's state), cancelTooLate: true when the head of the
                                    queue was already past its decided start (state deferred; the
                                    run starts and stops at its first checkpoint). Example:
                                    stop-workflow silnik-workflow-2
  run-remote --workflow <id> --artifact <artifact> [--set <key=value>]... [--new]
             [--host <id>] [--timeout <min>]
                                    orders a Remote Run of the workflow on a runner host (POST /api/runs
                                    of the --project); without --host the one connected host with runs
                                    is picked. Prints { runId, host, warnings?, unconfirmed? } and
                                    returns before the Remote Run ends
  run-remote --from-run <runId> [--instruction <text>] [--host <id>] [--timeout <min>]
                                    continues a Remote Run of the --project: interrupted without an
                                    answer, waiting with --instruction (recorded as answered by user);
                                    without --host on the parent's host.
                                    --from-run with --workflow, --artifact, --set or --new;
                                    --instruction without --from-run; neither --from-run nor --workflow
                                    → RUN_REMOTE_ARGS_CONFLICT
  run-overview <id> [--scope <instance path>]... [--stat]
                                    the overview of the run (GET /api/workflow-runs/:id?view=operation,
                                    always the operation's projection, never the screen's view):
                                    the header (with --scope only id, state, cursor) and nodes[] in
                                    execution order with path, status, size and the content (result,
                                    findings, items), always truncated. --stat: the instance rows
                                    alone, with status and size, no result — read it before a scope.
                                    --scope repeats, at most MAX_ANCHORS_PER_CALL prefixes; an empty
                                    value or a longer list is INVALID_ARGUMENT, a prefix naming no
                                    instance SCOPE_NOT_FOUND. A cut answer carries truncationHint, a
                                    runnable c4s run-overview <id> --scope … call
  run-diff <id> [--scope <instance path>] [--stat] [--from-path <file>]
                                    the diff of the run, or of its instances in scope
                                    (GET /api/workflow-runs/:id/diff): diff, files[] (path, status,
                                    from, additions, deletions), truncated, nextPath. --stat: files[]
                                    alone; --from-path continues a cut answer from its nextPath.
                                    --scope is given once
    The scope rule of both: an instance is in scope when its path equals the prefix or
    continues it with / or [ — 'waves[0]' covers 'waves[0]/units[2]',
    but 'stages[1]' does not cover 'stages[10]' and 'review' does not cover 'reviewOn'.
    Quote the prefix in the shell: --scope 'waves[0]/units[2]'

Skills registry (M37 — server-delegating; the project's skills, served from memory, never a disk path):
  list-skills [--context-type chat|brief|patch|ask]
                                    { listing: [{ slug, description }], writingStyle } — the
                                    whole registry, or the set that conversation type is offered.
                                    writingStyle is the ACTIVE style, reported beside the listing
                                    (never a row of it); a bad value is INVALID_ARGUMENT, exit 4
  load-skill-file <slug> [--file <relPath>]
                                    no --file: opens the skill (SKILL.md body + manifest of the
                                    package files); --file: one package file. --format text prints
                                    the content alone. Unknown slug/file → exit 25, binary → exit 26

Skills (M22 — filesystem-only, no server; on-demand, no bootstrap side-effect):
  install-skills [--project <id>] [--server <url> --project <id>] [--dir <path>] [--skills <s1,s2>]
                  writes <dir|.claude/skills>/<name>/SKILL.md under process cwd (the
                  CODE repo), not the --project spec repo; --skills: spec-reader,
                  brief-implementer,refactor,workflow-implementer (default: the project's set)

Workspace registry (M31 — mode \`registry-read\`: no server, no project, no db-slot):
  list-workspaces  reads ~/.claude4spec/workspaces.json (and the workspace.json of every
                   registered home) and prints one row per workspace, of both kinds
                   (name, kind, home, mode, defaultPort, bindHost, publicUrl, projectCount,
                   lastOpened, state = ok|home-missing|workspace-file-invalid), most recently
                   opened first; never-opened workspaces last. Takes no arguments, and
                   --project/--workspace do not narrow it. No registry file → [] and
                   exit 0; an unreadable one → REGISTRY_READ_FAILED, exit 22.

Plugin scaffolding (M38 — mode \`scaffold\`: no project, no workspace, no server):
  create-plugin <target-dir> [--template <git-url>] [--branch <name>] [--force] [--no-install]
                  creates <target-dir> under the current working directory and fills it from
                  the scaffold repo (default: github.com/InHarness/c4s-plugin-scaffold), git
                  history NOT carried over, then runs npm install unless --no-install

Server required — for every step:
  Since 0.2.13 the \`c4s\` process holds no database handle and reads no
  specification files. It resolves an ADDRESS locally (.claude4spec/config.json,
  ~/.claude4spec/workspaces.json, the <home>/.claude4spec/workspace.json of each
  registered home, defaultPort) and every command above delegates
  to \`npx @inharness-ai/claude4spec\`. Exceptions: install-skills, trust-plugins,
  register-home, trust-export, trust-import, convert-to-workspace, create-plugin,
  list-workspaces. Those eight address the machine rather than a
  specification — a code repo's skills directory, the workspace registry (written
  by one, read by the other), a new directory — so there is no specification for
  them to ask a server about. Note the boundary is "navigation vs registry
  administration", not "read vs write": reading the registry skips the server too.
  No server → SERVER_NOT_RUNNING, exit 8. \`c4s\` never starts one for you.
  A walk-up that meets the workspace.json of a home this machine never registered
  → WORKSPACE_NOT_REGISTERED: run \`claude4spec\` in the home directory (the bare
  \`npx @inharness-ai/claude4spec\` there registers and opens that workspace).
  A project in no workspace → PROJECT_NOT_FOUND; a project at the root of a
  repository can be turned into a workspace with \`c4s convert-to-workspace\`.
  An unreadable workspace.json of a registered home → WORKSPACE_FILE_INVALID.

The server bin — \`npx @inharness-ai/claude4spec\` (\`claude4spec\`, no subcommands):
  In a git repository the bare command founds or opens the workspace whose home
  is that repository (its root, or the workspace.json a walk-up finds); in a
  directory without git it first asks whether to create a repository. In a
  project of no workspace it asks: open it globally (default), convert it into a
  workspace (as convert-to-workspace; not for a codebase project, nor for a
  repository created in that start), or cancel. Questions
  are asked only in an interactive terminal, before the server listens.
  --global                open the global workspace (= --workspace default)
  --cwd <dir>             found or open the workspace whose home is <dir> (a home, never a project)
  --workspace <name>      open the registry workspace <name>
  --port <n>              the port of the selected workspace, persisted on it (never a selector)
  --yes                   start without questions — every default answer, except creating a repository
  --init-repo             consent to create a git repository without asking
  Refusals: TTY_REQUIRED (a question, no terminal, no --yes), GIT_REPO_REQUIRED
  (no repository and no consent), GIT_IDENTITY_MISSING (--yes, git has no identity).

Global flags:
  (home-write commands — they write under the home their own flag names — and
   workspace-delegating commands — they find their server through the home their
   --cwd <home> names, and health-check it on GET /api/workspace, outside the
   project prefix — refuse --project, --workspace and --server with INVALID_ARGS)
  --project <id>          the project's registry id (default: walk up from cwd to the nearest project)
  --workspace <name>      pick the workspace when the id / directory is registered in more than one
  --server <url>          server address override (remote server or non-default port); requires --project <id>
  --format json|text      output format (default: json; resolve default: inline)
  --compact               minified JSON (for pipelines)
  --sort-keys             deterministic key order in JSON
  --wait-server <s>       server-delegating and workspace-delegating commands: when nothing
                          listens yet, retry the health-check until a server starts listening
                          or <s> seconds pass, then SERVER_NOT_RUNNING (exit 8). Starts no
                          server; other health-check outcomes answer at once. Refused
                          (INVALID_ARGS) by the commands that address no server
  --version               print c4s version
  --help                  show this help
`;

async function main(): Promise<void> {
  const argv = process.argv.slice(2);
  if (argv.length === 0 || argv[0] === '--help' || argv[0] === '-h') {
    process.stdout.write(HELP);
    return;
  }
  if (argv[0] === '--version' || argv[0] === '-v') {
    process.stdout.write(`c4s ${readPackageVersion()}\n`);
    return;
  }

  const args = parseArgs(argv);
  if (!args.command) {
    throw new CliError('UNKNOWN_COMMAND', 'no command given', 'run `c4s --help`');
  }

  const command = COMMANDS_BY_NAME.get(args.command);
  if (!command) {
    throw new CliError('UNKNOWN_COMMAND', `unknown command '${args.command}'`, 'run `c4s --help`');
  }
  try {
    // 2.1.23 — unreadable argv is refused here, for every command, before it runs.
    // 2.1.53 — and so is a flag the command does not have.
    assertKnownFlags(args, command);
    assertFlagValues(args);
    // M11 `m11dserv` — the `home-write` branch: the shared --project/--workspace/
    // --server selectors are refused here, and nothing is resolved and no server is
    // health-checked on its behalf — the handler writes under the home its own flag
    // names. Every other mode passes through to its handler unchanged.
    assertExecutionModeSelectors(args, command);
    // 2.1.116 (M11 `hy4dlema`, `euyb84yv`) — the global --wait-server: read once
    // here and handed to every health-check this process runs; a refused
    // connection is retried until a server listens or the limit passes.
    setServerWaitSeconds(waitServerSeconds(args));
  } catch (err) {
    // 2.1.116 — the command hears of the dispatcher's refusal (`run-workflow
    // --handoff` writes its `failed` report); the refusal itself is unchanged.
    command.onDispatchError?.(args, err);
    throw err;
  }
  return command.handler(args);
}


// 2.1.69 (M11 `hy4dlema`, `g24dkd8t`) — success on stdout only; an error leaves
// stdout empty and stderr carrying the envelope alone (see `streams.ts`). Every
// exit status comes from `codeToExit` (`./c4s/errors.js`), passed in here.
runWithStreamDiscipline(main, codeToExit).then((exitCode) => {
  if (exitCode !== 0) process.exit(exitCode);
});
