import { isDiscoveryError } from '../../server/discovery/index.js';

export type CliErrorCode =
  | 'PROJECT_NOT_FOUND'
  | 'ENTITY_NOT_FOUND'
  | 'SECTION_NOT_FOUND'
  | 'INVALID_TYPE'
  | 'INVALID_ARGS'
  | 'SCHEMA_OUT_OF_DATE'
  | 'FILE_NOT_FOUND'
  | 'UNKNOWN_COMMAND'
  // M11 `c4s ask` — server discovery + propagacja statusow endpointu M05.
  | 'SERVER_NOT_RUNNING'
  | 'SERVER_NOT_RECOGNIZED'
  | 'NOT_FOUND'
  | 'STREAM_IN_PROGRESS'
  // 2.1.26 (M11 `g24dkd8t`) — HTTP 409 from the peer's turn endpoint: a
  // `--thread` continuation whose model, reasoning level or file scope differs
  // from the thread's first turn. The fifteenth code of the turn family.
  | 'RESUME_CONFIG_LOCKED'
  // 2.1.88 (M11 `m11dcore`) — HTTP 422 from the peer's create-thread route: the
  // peer's registry has no value with `Wejście: konsultacja` (`c4s ask`).
  | 'PROJECT_WITHOUT_CONSULTATION'
  // 2.2.8 (M11 `g24dkd8t`, `c9fiknse`; M77 `3wkpfj2n`) — a code of the turn
  // engine (record `ask`): the access evaluation refused `consultations:dispatch`
  // toward the peer, before PROJECT_WITHOUT_CONSULTATION. Rendered in the usual
  // stderr envelope; no entry in the exit map, so the generic exit 1.
  | 'ACCESS_DENIED'
  // M05 (`hnlgssmw`, operation `ask`) — HTTP 409 from the peer's ask route:
  // `c4s ask --thread` named a workflow thread, which has no turns. The generic exit 1.
  | 'WORKFLOW_THREAD_NO_TURN'
  | 'AGENT_UNAVAILABLE'
  | 'AGENT_ERROR'
  | 'TIMEOUT'
  | 'ABORTED'
  // M31 workspace model — registry-based resolution + per-project URL prefix.
  | 'AMBIGUOUS_WORKSPACE'
  | 'INDEX_NOT_MATERIALIZED'
  // 0.2.77 M39 — MAPPED FROM THE DISCOVERY CORE like the block further down.
  // Kept next to its sibling because the pair is only useful together: one says
  // "nothing is built", the other "what is built is out of date". Deliberately
  // NOT given an exit code of its own — `codeToExit` leaves it at the generic 1,
  // because the recovery is in the message (rebuild the projection, retry), not
  // in a shell-level branch.
  | 'INDEX_STALE'
  | 'PROJECT_NOT_IN_WORKSPACE'
  // 2.1.0 — `--project <id>` matches no registered project id (was
  // PROJECT_SLUG_NOT_FOUND, when --project took a path or a slug). The message
  // lists the available ids — never directories.
  | 'PROJECT_ID_NOT_FOUND'
  | 'AMBIGUOUS_PROJECT'
  // 2.1.58 (M11 `tcs1yuku`) — resolver codes of a workspace with a home
  // directory: the walk-up met a `workspace.json` this machine never registered
  // (2.1.112: run `claude4spec` in the home directory), or a registered home's
  // `workspace.json` is unreadable or off the shape (fix the file by hand).
  | 'WORKSPACE_NOT_REGISTERED'
  | 'WORKSPACE_FILE_INVALID'
  // 2.1.58 (M31 `m31cli01`) — `c4s trust-plugins --cwd` inside a registered
  // home, for a directory its `workspace.json` does not list. The CLI never
  // writes the committed file, so it refuses before any mutation.
  | 'PROJECT_NOT_IN_WORKSPACE_FILE'
  // 2.1.89 (M31 `bzgfftsf`) — the registration core's nesting refusal, met by
  // `c4s trust-plugins` for a directory inside or around another project. The
  // generic exit 1.
  | 'PROJECT_NESTED'
  // 2.1.111 (M31 `bzgfftsf`) — the registration core's repository refusal, met
  // by `c4s trust-plugins` for a directory that lies
  // in no git repository. The generic exit 1.
  | 'PROJECT_NOT_IN_REPO'
  // 2.1.0 — a registry-writing command (`c4s trust-plugins`) met a registry that
  // still carries pre-2.1.0 hash ids. Only the server migrates; start it once.
  | 'REGISTRY_MIGRATION_PENDING'
  // 2.1.67 (M31 `m31cli01`) — `c4s register-home`: the directory carries no
  // `.claude4spec/workspace.json` (only an existing home is registered), and the
  // four refusals of the start's flag-combination table it shares (`qglsgonq`).
  // None has an exit status of its own: the generic 1 (`g24dkd8t`).
  | 'WORKSPACE_FILE_MISSING'
  | 'CWD_IS_PROJECT'
  | 'CWD_INSIDE_HOME'
  | 'WORKSPACE_HOME_MISMATCH'
  | 'PORT_TAKEN_BY_WORKSPACE'
  // 2.1.112 (M31 `m31wsel01`, `qglsgonq`) — the start's selection rule refusals
  // carried by the same `WorkspaceSelectionError` the registry-write commands map.
  | 'GLOBAL_FLAG_CONFLICT'
  | 'HOME_DIR_NOT_ALLOWED'
  | 'WORKSPACE_NESTED'
  | 'AMBIGUOUS_WORKSPACE'
  | 'TTY_REQUIRED'
  | 'GIT_REPO_REQUIRED'
  | 'GIT_IDENTITY_MISSING'
  // 2.1.112 (M31 `udmmamcq`, `m31cli01`) — `c4s convert-to-workspace` (mode
  // `home-write`): the conversion's refusals, all before anything is written.
  // None has an exit status of its own: the generic 1 (`g24dkd8t`).
  | 'NOT_A_ROOT_PROJECT'
  | 'PROJECT_IS_CODEBASE'
  | 'WORKTREE_DIRTY'
  | 'CONVERT_TARGET_EXISTS'
  | 'SERVER_RUNNING'
  // M33 phase 3 — `c4s plugins doctor` exits with this when a pool package was
  // built against an incompatible MAJOR Host API (the only non-zero plugins exit).
  | 'HOST_API_INCOMPATIBLE'
  // 0.1.103 M11 — filesystem-only brief/patch command family.
  | 'BRIEF_NOT_FOUND'
  | 'PATCH_WRITE_FAILED'
  // 0.1.106 M11 — `c4s mark-brief-implemented` (server-delegating). ONE code for
  // the whole M36 artifact family: the guard is structurally blind to which
  // kind's fields it is rejecting, so a per-kind code was a distinction it could
  // not actually draw. Which key was refused travels in the MESSAGE.
  | 'IMMUTABLE_FIELD'
  // 2.2.47 (M36 `7kzxldee`) — the family's shared refusal of a field value
  // (outside the field's domain, or a companion-field violation); passed
  // through 1:1 from the server, the field and value in the MESSAGE.
  | 'INVALID_FIELD_VALUE'
  // 2.2.47 (M23 `z0xgexf6`) — a patch state transition refused from the state
  // found under the per-path lock; passed through 1:1 from the server.
  | 'PATCH_TRANSITION_DENIED'
  // 0.1.104 M22 — `c4s install-skills`.
  | 'SKILLS_WRITE_FAILED'
  // `c4s create-brief` (--spec / window) error propagation, passed through 1:1
  // from the server.
  | 'VALIDATION'
  | 'BRIEF_SAME_RELEASE'
  | 'RELEASE_NOT_FOUND'
  // 2.1.121 (M21 `m21srvct`) — `c4s create-brief --spec`: the origin's
  // validation against the attached specification, passed
  // through 1:1 from the server; no exit code of their own. 2.2.8: an origin
  // without `releases:read` toward the specification is `ACCESS_DENIED`
  // (above); `SPEC_PROJECT_NOT_DECLARED` is gone.
  | 'BRIEF_WINDOW_REVERSED'
  | 'SPEC_PROJECT_UNAVAILABLE'
  // 2.1.11 — `c4s release-list` / `release-show` / `release-diff`. The release
  // operations' own refusals, passed through 1:1 from the server; no exit code
  // of their own.
  | 'INVALID_INCLUDE_FILTER'
  | 'INVALID_ENTITY_TYPES_FILTER'
  | 'INVALID_SLUGS_FILTER'
  | 'INVALID_PATHS_FILTER'
  | 'INVALID_ROOTS_FILTER'
  | 'CONFLICTING_FILTERS'
  | 'INVALID_PAGINATION'
  | 'INVALID_DIFF_RANGE'
  // 0.2.1 M38 — `c4s create-plugin` (mode `scaffold`). INVALID_TARGET and
  // TARGET_EXISTS are raised before anything is fetched or written;
  // TEMPLATE_FETCH_FAILED rolls back what this run created; INSTALL_FAILED
  // deliberately does NOT (the files stay, so a retry needs no refetch).
  | 'INVALID_TARGET'
  | 'TARGET_EXISTS'
  | 'TEMPLATE_FETCH_FAILED'
  // Not in the brief, which has no code for a write failure during expansion:
  // without it a read-only target or ENOSPC escapes untyped and the bin reports
  // it as UNKNOWN_COMMAND/exit 1. Rolls back like the two above it.
  | 'SCAFFOLD_WRITE_FAILED'
  | 'INSTALL_FAILED'
  // 0.2.3 M39 — MAPPED FROM THE DISCOVERY CORE, not raised by the CLI itself.
  // The core codes the dispatcher maps (M11 L14 `ihakwlks`): ENTITY_NOT_FOUND,
  // SECTION_NOT_FOUND, PAGE_NOT_FOUND, INVALID_TYPE, INVALID_ARGUMENT,
  // INDEX_STALE and SEARCH_BUDGET_EXCEEDED, each under the core's own name.
  // `PAGE_NOT_FOUND` is raised by the page reads (`get-page`, `get-page-outline`,
  // and per item in `get-sections`), never by `list-pages`. `INVALID_ARGUMENT`
  // is deliberately NOT folded into the CLI's own `INVALID_ARGS`: one means
  // "you typed the flags wrong", the other carries a correction from the core,
  // and collapsing them would lose the hint.
  //
  // 2.1.26 — the ambiguity codes are gone from this catalog (`AMBIGUOUS_SLUGS`,
  // `AMBIGUOUS_ENTITY`, `AMBIGUOUS_PAGE`): no operation the CLI renders answers
  // with them. The selector ambiguities `AMBIGUOUS_WORKSPACE` /
  // `AMBIGUOUS_PROJECT` stay — they are M11's own, raised by the resolver.
  | 'PAGE_NOT_FOUND'
  | 'INVALID_ARGUMENT'
  // 2.1.53 — `ROOT_NOT_FOUND` left the union. It came from the M02 page router
  // (`/api/pages/:rootId/...`), which refused an unknown or system `--root-id`
  // before the core ran; the page commands now reach the core operation, which
  // refuses the same root with `INVALID_ARGUMENT` (the `kind: pages` roots in
  // `message`) — the code the MCP channel always gave.
  // 0.2.65 M31 — `c4s list-workspaces` (mode `registry-read`) could not read
  // `~/.claude4spec/workspaces.json` at all: invalid JSON, a shape that is not a
  // registry, a schema version from a newer binary, or EACCES. A MISSING file is
  // deliberately not this code — an absent registry is an empty one, exit 0.
  | 'REGISTRY_READ_FAILED'
  // 0.2.95 M39 — MAPPED FROM THE DISCOVERY CORE: a search run that spent the
  // core's time budget before finishing. A fourth CATEGORY beside identity, type
  // and argument, and that is why it is not folded into any of them: nothing
  // about the command was wrong, so `INVALID_ARGS`/`INVALID_ARGUMENT` would send
  // a scripted caller to fix a pattern that was correct. The repair is the
  // SCOPE, and the core's `message` names the flags that narrow it.
  | 'SEARCH_BUDGET_EXCEEDED'
  // 0.2.98 M10 — `c4s create-plan`: slugify(title) names a plan that already
  // exists. A refusal, not a suffixed variant; nothing is written. Arrives
  // verbatim from the server's `create_plan`.
  | 'PLAN_ALREADY_EXISTS'
  // 0.2.99 M37 — `c4s load-skill-file`: the skills registry's taxonomy, verbatim
  // from the server (identical in all four channels). No slug in the registry;
  // no such file in the package; a binary package file (the manifest's
  // `isText: false` announced it).
  | 'SKILL_NOT_FOUND'
  | 'SKILL_FILE_NOT_FOUND'
  | 'NOT_TEXT'
  // Refusals passed through 1:1 from the server, with no exit status of their
  // own (2.1.115: `c4s implement` and its own codes are removed; a brief is
  // implemented by `c4s run-workflow brief-implementation`; 2.1.116: its start
  // refusal `SPEC_PROJECT_NOT_CONFIRMED` is gone with the confirmations).
  | 'ANSWER_NOT_EXPECTED'
  | 'ANSWER_REQUIRED'
  | 'BRIEF_FILE_NAME_INVALID'
  // `c4s run-workflow --wait --handoff <file>`: the final report could not be
  // written to `<file>` (a missing permission, a directory in the way,
  // ENOSPC). The command's own; the generic exit 1.
  | 'HANDOFF_WRITE_FAILED'
  // The refusals of `POST /api/workflow-runs` — the M66 engine's and the
  // `plan-execution` workflow's own — passed through 1:1 by `c4s run-workflow`.
  // (2.1.114: the module command `c4s apply-plan` and its own
  // `APPLY_PLAN_ARGS_CONFLICT` are removed.)
  | 'PLAN_NOT_FOUND'
  | 'PLAN_ALREADY_APPLIED'
  | 'WORKFLOW_RUNNING'
  // 2.2.43 (M66 `yevhwzus`): `409 WORKFLOW_RUN_DEFERRED` — the run has a live entry in the start queue.
  | 'WORKFLOW_RUN_DEFERRED'
  | 'WORKFLOW_DONE'
  | 'WORKFLOW_DIR_IGNORED'
  | 'WORKFLOW_HEAD_MOVED'
  | 'WORKFLOW_NOT_FOUND'
  | 'WORKFLOW_RUN_NOT_FOUND'
  | 'WORKFLOW_RUN_NOT_DISPATCHED'
  // 2.1.129 (M66 `1rjdg8u6`, `vhzwphy5`): a run starts from the description of
  // a Workflow project — the registry's availability reasons, the settings, the
  // input and the run file's version, passed through 1:1 by `c4s run-workflow`.
  | 'WORKFLOW_NOT_RELEASED'
  | 'RELEASE_CONTENT_UNAVAILABLE'
  | 'WORKFLOW_DESCRIPTION_INVALID'
  | 'WORKFLOW_SETTING_INVALID'
  | 'WORKFLOW_RUN_UNSUPPORTED'
  | 'WORKFLOW_INPUT_NOT_FOUND'
  // 2.1.134 (M66) — `c4s run-overview` / `c4s run-diff`: a `--scope` that names
  // no instance of the run (HTTP 404 of the engine's routes), passed through 1:1.
  | 'SCOPE_NOT_FOUND'
  // 2.1.114 M66 — `c4s run-workflow`. The command's own (argv: no Workflow
  // project without `--resume`; a project, an artifact, `--input-project`,
  // `--set`, `--draft`, `--release-sha` or `--new` with `--resume`; `--draft`
  // with `--release-sha`; a `--set` without `=` or with a repeated key;
  // `--answer` without `--resume`; `--handoff` without `--wait`),
  // raised before the server is addressed; the generic exit 1. The engine's
  // refusals above pass through 1:1.
  | 'RUN_WORKFLOW_ARGS_CONFLICT'
  // 2.1.193 (M55, cli-command `run-remote`) — `c4s run-remote`. The command's own
  // (argv: `--from-run` with `--workflow`, `--artifact`, `--set` or `--new`;
  // `--instruction` without `--from-run`; neither `--from-run` nor `--workflow`),
  // raised before the server is addressed; the generic exit 1. The refusals of
  // `POST /api/runs` pass through 1:1.
  | 'RUN_REMOTE_ARGS_CONFLICT'
  // 2.1.116 (M31 `m06sqld7`, DTO `workspace-not-ready-error`) — HTTP 409 of
  // `GET /api/workspace/readiness`, passed through 1:1 by `c4s wait-ready`: a
  // project of the home's repository ended in a failed build or with a negative
  // overlay verdict. The envelope carries every project and its state. Not in
  // the command's own `errorCodes`; the generic exit 1.
  | 'WORKSPACE_NOT_READY'
  // 2.2.10 (cli-command `get-brief`, M36 `7ssg1zgg`) — HTTP 409 of the artifact
  // detail route's `view=operation`: `--hash` no longer matches the whole file.
  // Passed through 1:1 with the current hash in the message; the generic exit 1.
  | 'CONTENT_CHANGED';

export class CliError extends Error {
  /**
   * 2.1.0 convention: a code whose repair is known and stepwise carries the
   * steps as structured descriptors here (rendered into the stderr envelope),
   * not only as prose in `hint`.
   */
  constructor(
    public code: CliErrorCode,
    message: string,
    public hint?: string,
    public details?: Record<string, unknown>,
  ) {
    super(message);
    this.name = 'CliError';
  }
}

/**
 * 0.2.3 M39 — a discovery-core error, as a CLI error.
 *
 * Every command converts its own failures today, so this is a NET rather than
 * the usual path: it catches a core error that no command anticipated. Without
 * it such an error lands in the bin's generic branch and is reported as
 * `UNKNOWN_COMMAND` with its `hint` discarded — the code replaced by a wrong one
 * and the repair path, which is the half the caller needed, gone. Returns null
 * for anything that is not a core error so the caller keeps its own fallback.
 */
export function cliErrorFromDiscovery(err: unknown): CliError | null {
  if (!isDiscoveryError(err)) return null;
  // The code is the core's, not a translation of it: both unions spell these the
  // same way precisely so a caller scripting `c4s` sees one vocabulary.
  return new CliError(err.code as CliErrorCode, err.message, err.hint);
}

/**
 * The process exit status for a CLI error code. Every code exits non-zero —
 * the generic bucket is 1. Lives here (not in the bin) so a test can read the
 * mapping without running the bin's top-level `main()`.
 */
export function codeToExit(code: string): number {
  switch (code) {
    case 'ENTITY_NOT_FOUND':
    // 0.2.6 — an anchor that names nothing is the same outcome for a script as a
    // slug that names nothing.
    //
    // 0.2.59 — and this row is now UNREACHABLE for sections. `SECTION_NOT_FOUND`
    // had two emitters; the call-level one went with `list-sections --by anchor`,
    // and the survivor is per-item inside a `get-sections` batch, where the exit
    // code stays 0 because the other sections in that call are real answers. The
    // case is kept because the code still exists in the catalog, not because a
    // section command can still reach it.
    case 'SECTION_NOT_FOUND':
      return 3;
    case 'INVALID_TYPE':
    case 'INVALID_ARGS':
    // M39 — the core's refusal shares the "you asked for something the contract
    // does not allow" exit, since a caller scripting c4s branches on the class
    // of failure and these are the same class.
    case 'INVALID_ARGUMENT':
    /**
     * 0.2.13 — `VALIDATION` joins the same class, because the migration to
     * `server-delegating` started routing CLI argument refusals through it.
     *
     * `c4s create-patch --brief ../foo.md` throws `BriefFsError('INVALID_ARGS')`
     * in the core writer; `routes/errors.ts` deliberately renames that to
     * `VALIDATION` on the way out ("`INVALID_ARGS` is the core's name for what
     * REST calls `VALIDATION`"), and the CLI propagates the server's code
     * verbatim rather than translating it back. Without this case the same
     * refusal that exited 4 before the migration exits 1 — the generic bucket
     * that also holds `PROJECT_NOT_IN_WORKSPACE` and agent failures, so a
     * wrapper branching on `[ $? -eq 4 ]` reads a typo as an infrastructure
     * problem. Renaming it back at the transport was the alternative, and that
     * is exactly the fourth error vocabulary this release exists to remove.
     */
    case 'VALIDATION':
      return 4;
    case 'FILE_NOT_FOUND':
    // M39 — a page named by (rootId, path) that does not exist is the same
    // outcome for a script as a file that does not exist.
    case 'PAGE_NOT_FOUND':
      return 5;
    case 'SCHEMA_OUT_OF_DATE':
      return 6;
    case 'AMBIGUOUS_WORKSPACE':
      return 7;
    /**
     * 0.2.13 item 24 — exit 8 changed hands.
     *
     * It used to be `INDEX_NOT_MATERIALIZED`: this process opened the db slot,
     * so "the index has not been built" was a condition it could observe and the
     * caller could act on. It no longer opens one, so it cannot observe that at
     * all — and the condition an external caller now hits in its place is that
     * nothing is listening. Reusing the number rather than adding one is
     * deliberate: a script's `if [ $? -eq 8 ]` branch means "the specification is
     * not readable yet, deal with the environment", and that is still exactly
     * what it means. `INDEX_NOT_MATERIALIZED` survives only on internal paths.
     */
    // 2.1.0 — "something else answers at that address" is the same shell-level
    // branch as "nothing answers": the environment, not the command, is wrong.
    case 'SERVER_NOT_RECOGNIZED':
    case 'SERVER_NOT_RUNNING':
      return 8;
    case 'HOST_API_INCOMPATIBLE':
      return 9;
    // 2.1.0 — `--project <id>` matches no registered id: the same exit status
    // as every other "no such project" (PROJECT_NOT_IN_WORKSPACE falls to the
    // generic 1 as well). The exit-10 slot of the retired PROJECT_SLUG_NOT_FOUND
    // is not reused.
    // 2.1.53 — the explicit environment table: every "no such project" outcome
    // is exit 1, the walk-up's PROJECT_NOT_FOUND included (it was 2).
    case 'PROJECT_NOT_FOUND':
    case 'PROJECT_ID_NOT_FOUND':
    case 'PROJECT_NOT_IN_WORKSPACE':
    // 2.1.58 (M11 `tcs1yuku`) — both workspace-description codes of the table.
    case 'WORKSPACE_NOT_REGISTERED':
    case 'WORKSPACE_FILE_INVALID':
      return 1;
    // 2.1.0 — an ambiguous project id is resolved the same way as an ambiguous
    // workspace (pass --workspace), so it shares its exit status.
    case 'AMBIGUOUS_PROJECT':
      return 7;
    // 2.1.0 — a registry-writing command met a pre-2.1.0 registry (hash ids).
    // The repair is to start the server once; nothing is wrong with the command.
    case 'REGISTRY_MIGRATION_PENDING':
      return 27;
    // 2.1.26 — exit 20 / 21 belonged to the core's ambiguity codes, removed
    // from the catalog with them; the numbers are not reused.
    // 0.2.65 M31 — the registry itself is unreadable. Its own status, not folded
    // into the exit-4 "you typed it wrong" group: the caller typed nothing wrong,
    // and the repair is to the machine's `~/.claude4spec/`, not to the command.
    case 'REGISTRY_READ_FAILED':
      return 22;
    /**
     * 0.2.95 M39 — the search ran out of time, and it gets its own status for
     * the same reason it got its own code: a wrapper branching on exit 4 ("you
     * typed it wrong") would retry with a different pattern, which is the one
     * change that cannot help. The command was right; the scope was too wide.
     */
    case 'SEARCH_BUDGET_EXCEEDED':
      return 23;
    case 'BRIEF_NOT_FOUND':
      return 12;
    case 'PATCH_WRITE_FAILED':
      return 13;
    case 'SKILLS_WRITE_FAILED':
      return 14;
    // M38 `create-plugin` — INSTALL_FAILED is non-zero too, even though it is
    // the one code that leaves the scaffolded files on disk.
    case 'INVALID_TARGET':
      return 15;
    case 'TARGET_EXISTS':
      return 16;
    case 'TEMPLATE_FETCH_FAILED':
      return 17;
    case 'INSTALL_FAILED':
      return 18;
    case 'SCAFFOLD_WRITE_FAILED':
      return 19;
    // 0.2.98 M10 `create-plan` — the slug is taken. Its own status rather than
    // exit 4: the arguments were well-formed; the repair is a different title
    // (or editing the existing plan), not fixing a flag.
    case 'PLAN_ALREADY_EXISTS':
      return 24;
    // 0.2.99 M37 `load-skill-file` — the address named nothing (unknown slug, or
    // a file the package does not have): one status, since the repair is the same
    // — re-read `c4s list-skills` / the manifest. NOT_TEXT is its own: the address
    // was right, the channel just serves text only.
    case 'SKILL_NOT_FOUND':
    case 'SKILL_FILE_NOT_FOUND':
      return 25;
    case 'NOT_TEXT':
      return 26;
    default:
      return 1;
  }
}
