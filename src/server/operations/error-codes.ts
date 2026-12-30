import type { AgentTurnErrorCode } from '../../shared/agent-turn.js';
/**
 * L3 — the shared error taxonomy of the operation catalog.
 *
 * The rule the four channels are held to: **a channel MAPS the taxonomy, it
 * never invents codes of its own.** `internal` and `mcp` carry the code inside
 * the MCP error envelope, `rest` maps it onto a status, `cli` maps it onto an
 * exit code — but they are all naming the same refusal, so a caller that learns
 * one channel's vocabulary has learned all four.
 *
 * These two tables used to live in `routes/errors.ts`, which made REST look like
 * their owner. They moved here in 0.2.13 so the layering matches the contract:
 * the catalog owns the codes, `routes/errors.ts` is one renderer of them (it
 * still imports and applies them — nothing about the HTTP behaviour changed).
 *
 * Error CONTENT is contractual too, not just the code. `NOT_FOUND` carries the
 * alternatives; `INVALID_ARGUMENT` carries the repair path. The discovery core
 * already builds both (`invalidType(type, activeTypes)`, `entityNotFound`), and
 * a transport must forward that `hint` rather than re-phrasing it — two surfaces
 * paraphrasing the same refusal is how they start disagreeing about it.
 */

import type { DiscoveryErrorCode } from '../discovery/errors.js';

/**
 * 2.1.199 (M43 `j9aeyfam`, rule `plan-mode-delegation`) — from a turn in
 * effective plan mode, an operation founding a turn in another thread founds
 * only a plan-mode turn and refuses any other with this code, before anything
 * is founded (`spawn_child_turn`, `run_workflow` in channel `internal`).
 *
 * Declared here as a catalog code only: it carries no message of its own and
 * has no entry in {@link STATUS_FOR_CODE} — no channel renders it over HTTP.
 */
export const PLAN_MODE_DELEGATION_DENIED = 'PLAN_MODE_DELEGATION_DENIED' as const;

/**
 * 2.2.8 (M77 `3wkpfj2n`, brief §2.5) — the one refusal of the access
 * evaluation: a call toward a project (cell × target) that fails one of the
 * five levels. Owned by M77 and declared ONCE here, not per operation: like
 * the project-addressing codes below, it is the explicit exception of rule
 * `error-code-once` — any operation with a target parameter may answer it,
 * and channels only map it. Its details are `{ level, cell, target, hint }`
 * (`access/access-denied.ts` builds it). REST renders it as `403` on every
 * route ({@link STATUS_FOR_CODE}): the target exists, the refusal is about
 * access.
 *
 * Conditions of the target that are not a level of the evaluation keep their
 * owners' codes: `PROJECT_WITHOUT_CONSULTATION`, an invalid dispatch value
 * (`INVALID_ARGS`), `PLAN_MODE_UNAVAILABLE`, `PLAN_MODE_DELEGATION_DENIED`.
 */
export const ACCESS_DENIED = 'ACCESS_DENIED' as const;

/** The discovery core's catalogue, mapped onto HTTP. */
export const STATUS_FOR_DISCOVERY_CODE: Record<DiscoveryErrorCode, number> = {
  ENTITY_NOT_FOUND: 404,
  SECTION_NOT_FOUND: 404,
  PAGE_NOT_FOUND: 404,
  INVALID_TYPE: 404,
  INVALID_ARGUMENT: 400,
  /**
   * 2.1.26 (M39 `7dad4wt0`) — kept because the code is still in the catalogue,
   * but no operation answers with it: the server builds the projection before it
   * serves a project. The `AMBIGUOUS_*` pair that used to sit above it is gone —
   * ambiguity has no code.
   */
  INDEX_NOT_MATERIALIZED: 503,
  /**
   * 0.2.77 (M39/M06) — the projection is there but marked stale.
   *
   * 409 and NOT 503, one line below the sibling that IS 503, because the two ask
   * the caller for opposite things. `INDEX_NOT_MATERIALIZED` is "this server has
   * nothing built for you" — an availability problem the caller cannot fix from
   * where it stands. This is a CONFLICT with server state the caller can resolve:
   * rebuild the projection, retry the identical request, and it succeeds.
   *
   * It shares 409 with `PAGE_CONFLICT` deliberately, and the pair is not an
   * ambiguity trap: the retry instruction is the same either way ("refresh and
   * retry"), and the code says only WHAT to refresh — the page hash, or the index.
   */
  INDEX_STALE: 409,
  /**
   * 0.2.95 (M39) — a search run spent its time budget before finishing.
   *
   * 504 and not 400, although the refusal came from this server deliberately:
   * the argument was VALID. A 4xx tells the caller its request was malformed and
   * sends it to fix a pattern that was never the problem; the problem was the
   * SCOPE, which `message` names the valves for. 504 is the family a client
   * already reacts to correctly — retry, narrower or not at all — and it keeps
   * the code's whole reason for existing legible through the HTTP rendering too.
   */
  SEARCH_BUDGET_EXCEEDED: 504,
};

/** Domain codes, mapped onto HTTP. Anything absent is a client error (400). */
export const STATUS_FOR_CODE: Record<string, number> = {
  NOT_FOUND: 404,
  VERSION_NOT_FOUND: 404,
  SLUG_CONFLICT: 409,
  /**
   * 2.1.111 (M13 `update-entities`) — an `update_entities` item whose
   * `expectedHash` is not the hash of the entity file on disk; it carries the
   * current hash. 409 like `PAGE_CONFLICT`, for the same reason: the refusal is
   * about server state that moved, so re-reading and re-applying the identical
   * intent succeeds. Replaces 2.1.57's `VERSION_CONFLICT`.
   */
  ENTITY_CONFLICT: 409,
  VALIDATION: 400,
  SECTION_NOT_FOUND: 400,
  AMBIGUOUS_HEADING: 400,
  AMBIGUOUS_ANCHOR: 400,
  MISSING_TARGET: 400,
  // M17
  RELEASE_NAME_CONFLICT: 409,
  RELEASE_SLUG_CONFLICT: 409,
  RELEASE_DESCRIPTION_REQUIRED: 400,
  RELEASE_DESCRIPTION_TOO_LONG: 400,
  RELEASE_FROZEN: 409,
  RELEASE_NAME_RESERVED: 400,
  /**
   * 2.1.121 (M17 `1gm93tt7`) — `release_create` while a workflow run in the
   * project's repository is `running`: the release would wait for the
   * repository lock the run holds and then absorb its work in progress. A
   * state of the server, hence 409. 2.1.125: `release_update` never refuses
   * with it — it assigns no work to the release.
   */
  RELEASE_WORKFLOW_RUNNING: 409,
  /**
   * 2.1.111 (M17 `s7554pgt`) — `release_diff` / `release_show` on a release
   * whose content git cannot give: its own commit-marker (for `release_diff`,
   * the marker of a side of the window) is in the history of no ref outside
   * the shadow namespace. A state of the data, not a bad request — hence 409.
   */
  RELEASE_CONTENT_UNAVAILABLE: 409,
  NOT_IMPLEMENTED: 501,
  /**
   * 2.1.121 (M64, endpoint `get-api-code-spec-projects-scope`) — a spec
   * project not readable now, with the entry's status (409). 2.2.8: a project
   * without `releases:read` is `ACCESS_DENIED` (403); `SPEC_PROJECT_NOT_DECLARED`
   * is gone.
   */
  SPEC_PROJECT_UNAVAILABLE: 409,
  // M21 Briefs
  BRIEF_SAME_RELEASE: 400,
  /** 2.1.121 (M21 `m21srvct`) — an origin whose `from` is later than its `to` on the specification's release axis. */
  BRIEF_WINDOW_REVERSED: 400,
  BRIEF_INVALID_FRONTMATTER: 400,
  BRIEF_CONFLICT: 409,
  PAGE_CONFLICT: 409,
  /**
   * 2.1.129 (M70, spec-operation `update-workflow-description`) — the write's
   * `expectedHash` is not the hash of the description on disk. 409 like
   * `PAGE_CONFLICT`: re-reading and redoing the edit succeeds.
   * `WORKFLOW_DESCRIPTION_NOT_JSON` is a bad request and takes the default 400.
   */
  WORKFLOW_DESCRIPTION_CONFLICT: 409,
  /**
   * 2.1.129 (M69, spec-operation `import-workflow-template`) — the import into
   * a project that already has `workflow.json` (409: a state of the project,
   * the file is left as it is), a slug outside the template catalog and a
   * project without a root of kind `workflow` (404). `INVALID_ARGUMENT` takes
   * the discovery table's 400.
   */
  WORKFLOW_DESCRIPTION_EXISTS: 409,
  WORKFLOW_TEMPLATE_NOT_FOUND: 404,
  WORKFLOW_ROOT_MISSING: 404,
  /**
   * 0.2.13 (M02) — the page WRITE operations' own two codes.
   *
   * Both were already produced by `routes/pages.ts`, hand-rolled into a literal
   * `res.status(409)`, which is why neither was in this table: the route never
   * consulted it. They are here now because the codes belong to the operation
   * rather than to its REST rendering — `create_page` answers `PAGE_EXISTS` on
   * every channel, and each channel maps it from this one declaration.
   */
  PAGE_EXISTS: 409,
  ROOT_NOT_FOUND: 404,
  /**
   * 2.1.89 (L13 `zapis`) — a page write addressed a root whose kind has
   * `zapis = nie` (a read-only facade). Deterministic, so a 4xx, and 403 rather
   * than 400: the request is well-formed, the root does not accept writes.
   * ASSUMPTION:dev-0891 — the specification names the code, not its HTTP status.
   */
  ROOT_NOT_WRITABLE: 403,
  /**
   * 0.2.17 (M06) — `update_sections` would destroy an anchor something cites.
   *
   * 400 and not 409, sitting one line from `PAGE_CONFLICT` which IS 409, because
   * the two say opposite things about a retry. `PAGE_CONFLICT` means "your hash
   * is stale" — re-read, re-apply, and the identical intent succeeds. This
   * refusal is deterministic: nothing about the server will change the answer,
   * so replaying the same request refuses again forever. The repair is in the
   * REQUEST (declare the anchors in `dropAnchors`, or send content that
   * reproduces them), which is what the 4xx/`INVALID_ARGUMENT` class means.
   */
  ANCHOR_LOSS: 400,
  /**
   * 0.2.75 (M06) — `update_sections` would bring in an anchor value the caller
   * cannot own: one already held in `section_index`, or one whose comment line
   * belongs to no heading.
   *
   * 400 for the same reason as the line above, and the mirror of it: the caller
   * is never the source of a new anchor value, so this refusal is a statement
   * about the REQUEST and no retry of it can come out differently. The repair
   * is to drop the anchor comment from the content and let the indexer mint one.
   */
  ANCHOR_DUPLICATE: 400,
  /**
   * 0.2.37 (M02/M06) — the differential write's own two refusals.
   *
   * Both are 400 for the reason stated one comment above: they are
   * DETERMINISTIC. A `find` that matched nothing matches nothing on the retry
   * too, and a count that came out wrong comes out wrong again — no amount of
   * re-reading the page changes either answer. The repair is in the REQUEST
   * (fix the pattern, or fix the declaration), which is what the 400 class
   * means here. Sending them as 409 would tell a client to do the one thing
   * that cannot help.
   */
  FIND_NOT_FOUND: 400,
  MATCH_COUNT_MISMATCH: 400,
  /**
   * 0.2.13 — reached HTTP with `POST /api/patches`. It existed before only as a
   * CLI/core code (`core/briefs/types.ts`), because filing a patch was an
   * fs-scoped CLI operation with no server route; the route made the same
   * refusal answerable over REST.
   */
  BRIEF_NOT_FOUND: 404,
  // M23 Patches
  PATCH_CONFLICT: 409,
  PATCH_INVALID_FRONTMATTER: 400,
  /**
   * 2.2.47 (M23 `z0xgexf6`, spec-operations `mark-patch-applied` /
   * `mark-patch-rejected`) — a state transition the agent channel may not make
   * from the state found under the per-path lock: apply on `rejected`, reject on
   * `applied`, or the loser of two parallel transitions out of `pending`. A
   * state of the file, hence 409; the hint says the state is changed in the UI.
   */
  PATCH_TRANSITION_DENIED: 409,
  /** Same story as BRIEF_NOT_FOUND — the write now happens server-side. */
  PATCH_WRITE_FAILED: 500,
  // M36 chat artifacts (brief/patch/plan, shared)
  IMMUTABLE_FIELD: 400,
  /**
   * 2.2.47 (M36 `7kzxldee`) — the family's shared refusal of a mutable field's
   * VALUE: outside the field's domain in the kind's header contract, a value
   * requiring a companion field without it (or with it empty after trim), or a
   * companion sent with a value that does not require it. Which field and which
   * value travel in the message, never in a per-kind code.
   */
  INVALID_FIELD_VALUE: 400,
  UNKNOWN_ARTIFACT_KIND: 404,
  /**
   * 2.2.10 (M36 `7ssg1zgg`, endpoint `get-api-artifacts-kind-path`) — the
   * artifact read contract's version guard: a `hash` that no longer matches the
   * whole file, refused with the current hash in the message. 409 like
   * `PAGE_CONFLICT`: server state moved, and re-reading (`stat`) succeeds.
   */
  CONTENT_CHANGED: 409,
  // 0.1.127 M10 Plans (filesystem-backed)
  PLAN_CONFLICT: 409,
  /**
   * 0.2.43 — a write that names a plan path nothing resolves to.
   *
   * 404 and distinct from the generic `NOT_FOUND` a plan READ answers with,
   * because a write is where the caller is about to lose its edit to a typo:
   * the envelope carries this project's plan paths so the retry has somewhere to
   * go, which a bare "not found" does not.
   */
  PLAN_NOT_FOUND: 404,
  /** 2.1.4 (M23) — a patch path nothing resolves to (get_patch, mark_patch_applied, REST reads). */
  PATCH_NOT_FOUND: 404,
  PLAN_INVALID_FRONTMATTER: 400,
  /** 0.2.98 — `create_plan` refuses a taken slug rather than suffixing it. */
  PLAN_ALREADY_EXISTS: 409,
  MISSING_TITLE: 400,
  THREAD_NOT_ATTACHED_TO_PLAN: 400,
  /**
   * 0.2.13 — `POST /api/chat/abort/:threadId` has to tell "no such thread" apart
   * from "that thread has no turn running". The second is an idempotent no-op;
   * conflating them made an abort against a typo'd id look like a success.
   */
  THREAD_NOT_FOUND: 404,
  /**
   * 0.2.15 — a second turn on a thread that is already streaming is REJECTED,
   * not queued, and 409 is the status that says so.
   *
   * This is the turn family's concurrency guard, and it is STATEFUL where the
   * page and plan families are hash-based: there is no `expectedHash` for "a
   * turn is in flight". It was raised in two routes as a hand-rolled literal,
   * which meant the one code the CLI and the agent client both branch on was
   * absent from the single table that is supposed to define it.
   */
  STREAM_IN_PROGRESS: 409,
  /**
   * M05 (`hnlgssmw`) — a `workflow` thread has no turns: starting, queueing,
   * answering, aborting or asking in one is refused with 409 (`POST /api/chat`,
   * `POST /api/chat/queue/:threadId`, `POST /api/chat/user-input`,
   * `POST /api/chat/abort/:threadId`, `POST /api/threads/:id/ask`), before a
   * stream opens and before anything is written.
   */
  WORKFLOW_THREAD_NO_TURN: 409,
  /**
   * 2.2.10 (spec-operation `submit-result`, M66 `vk0kul02`) — a second valid
   * result of a node instance in the same turn; the result accepted before
   * stays as it was. A state of the turn, hence 409. The operation is rendered
   * only in `internal`, so no channel renders it over HTTP today.
   */
  RESULT_ALREADY_SUBMITTED: 409,
  /**
   * 2.2.8 (spec-operation `run-command`, M68 `vojvlrvo`) — `run_command` with an
   * id outside the command set the mount point granted; the refusal names the
   * ids of that set. A command with no program is a result field, not this
   * refusal. The operation is rendered only in `internal`, so no channel renders
   * it over HTTP today; 404 is the unknown id in the granted set.
   */
  COMMAND_NOT_AVAILABLE: 404,
  /**
   * 2.2.47 (spec-operation `get-command-output`, M68 `nr8w64oi`) —
   * `get_command_output` with an `executionId` the calling thread does not
   * keep: never retained, evicted beyond the per-thread limit, from before a
   * server restart, or another thread's. Shaped like
   * {@link COMMAND_NOT_AVAILABLE}; another thread's id reads exactly like an
   * unknown one, so the refusal does not reveal that its output exists. The
   * operation is rendered only in `internal`; 404 is the unknown id.
   */
  COMMAND_OUTPUT_NOT_AVAILABLE: 404,
  /**
   * 2.2.47 (M68 `0gigzc06`) — a command with non-empty `params` called on a
   * platform without POSIX `sh` (win32, or no `sh` on the PATH): refused
   * before start, even with no values, because values (defaults included) are
   * inserted by `sh` single-quoting. A command without params still runs there.
   * The platform cannot serve this request, hence 422.
   */
  COMMAND_SHELL_UNAVAILABLE: 422,
  /**
   * 2.1.88 (M05 `6vum1iqz`) — `POST /api/threads` with `entry: "consultation"`
   * on a project whose context-type registry has no value with `Wejście:
   * konsultacja`: the project refuses the consultation and no thread is founded.
   */
  PROJECT_WITHOUT_CONSULTATION: 422,
  /**
   * 2.1.89 (M05 `yazwev1g`) — `planMode: true` in a thread whose context-type value
   * has posture `niedostępna` (`POST /api/chat`, `PATCH /api/threads/:id`,
   * `runTransagent`). The flag is not written and no turn starts.
   */
  PLAN_MODE_UNAVAILABLE: 400,
  /** 2.2.8 (M77 `3wkpfj2n`, criterion 2.7-10) — {@link ACCESS_DENIED} is 403 in every route. */
  ACCESS_DENIED: 403,
  // M24 Remote Account
  NO_ACTIVE_FLOW: 400,
  REMOTE_UNAUTHORIZED: 401,
  // M17 — no release under the given name.
  RELEASE_NOT_FOUND: 404,
  // M17 shadow diff (2.1.46, `22u3o5bx`) — the shadow is unknown, unrelated to
  // HEAD or already accepted; the comparison is git-only, so no detected
  // repository refuses instead of answering an empty delta (2.1.111: no switch).
  SHADOW_NOT_FOUND: 404,
  GIT_UNAVAILABLE: 400,
  /**
   * 2.1.111 (M31 `bzgfftsf`) — the registration core refuses a directory that
   * lies in no git repository (`POST /api/workspace/projects`, `c4s
   * trust-plugins`), before the registry is written. 400 like the other path
   * refusals of the registration: deterministic, the repair is on the caller's
   * side (`git init && git commit --allow-empty`), carried in the message.
   */
  PROJECT_NOT_IN_REPO: 400,
  /**
   * 2.1.116 (M31 `m06sqld7`, endpoint `get-api-workspace-readiness`) — the
   * workspace readiness ended with a project of the home's repository in a
   * failed build or with a negative overlay verdict; the body carries every
   * project with its state (DTO `workspace-not-ready-error`).
   */
  WORKSPACE_NOT_READY: 409,
  /**
   * 2.1.167 (M31 `bblc0pf2`) — the project-addressing codes, declared ONCE here
   * and at the release of another project's context
   * (`workspace/project-addressing.ts`), not per operation: the exception of
   * rule `error-code-once` (M43 `bpejzx03`). Any operation of scope `project`
   * may answer them; channels only map them.
   *
   * - `PROJECT_NOT_IN_WORKSPACE` — an id outside the instance's workspace
   *   (admissibility step, address segment, `project` of the external
   *   channels), a project removed while its context was awaited;
   * - `PROJECT_NOT_READY` — the release refused in channel `internal`, with
   *   its refusal state; a state of the server, hence 409;
   * - `PROJECT_BUILD_FAILED` — a failed build outside channel `internal`.
   *
   * 2.2.8 (M31 `bblc0pf2`, M77 `3wkpfj2n`): `PROJECT_READ_DENIED` is gone — a
   * read the source may not make, or toward a target lacking the subject, is
   * the access evaluation's one refusal `ACCESS_DENIED` (levels 1–5).
   */
  PROJECT_NOT_IN_WORKSPACE: 404,
  PROJECT_NOT_READY: 409,
  PROJECT_BUILD_FAILED: 500,
  // M56 conflict preview (2.1.98, `u4sqkp7d`) — the path is not a conflicted file of the
  // trial merge computed at the read (every path when the merge is clean or unavailable).
  SHADOW_CONFLICT_NOT_FOUND: 404,
  // M56 file preview (2.1.106, `upfhq49v`; 2.1.121; 2.1.139; 2.1.149) — the path is in none of the
  // outsideProjectFiles, planFiles, artifactFiles and the code groups' projects[].files of the comparison
  // computed at the read (every path when all four lists are empty).
  SHADOW_FILE_NOT_FOUND: 404,
  // M62 code root (2.1.89, `m62l3ops`) — a path outside the root answers as a
  // missing one; an excluded path, a binary file and an unknown ref have their own code.
  CODE_PATH_NOT_FOUND: 404,
  CODE_PATH_EXCLUDED: 403,
  CODE_FILE_BINARY: 415,
  GIT_REF_NOT_FOUND: 404,
  // M17 shadow acceptance (2.1.47, `rnwev4kg`) — a refusal before the merge
  // leaves the repository untouched (409); a failure after it is rolled back
  // (500), or — `ACCEPT_ABORT_FAILED` — leaves the merge open for repair.
  ACCEPT_NO_BRANCH: 409,
  // 2.1.68 — the shadow is superseded by its child's shadow (M28 `dadc3w49`); only the end of the chain is accepted.
  ACCEPT_SUPERSEDED: 409,
  ACCEPT_BUSY: 409,
  // 2.1.121 (M56 `1v6myis5`) — the context of a project the shadow changes is not ready;
  // `releaseProjects` is empty (no release-flag root changed, no readable own Run record).
  ACCEPT_PROJECT_NOT_READY: 409,
  ACCEPT_NO_RELEASE_PROJECT: 409,
  ACCEPT_STALE: 409,
  ACCEPT_DIRTY: 409,
  // 2.1.121 — replaces ACCEPT_OUTSIDE_SPEC: a path outside the roots of the repository's projects.
  ACCEPT_OUTSIDE_PROJECTS: 409,
  ACCEPT_RELEASES_IN_SHADOW: 409,
  ACCEPT_CONFLICTS: 409,
  ACCEPT_FAILED: 500,
  ACCEPT_ABORT_FAILED: 500,
  // M56 shadow rejection (2.1.97, `e1z9y2lb`) — after every refusal no ref is
  // gone, on the remote or locally; `REJECT_FAILED` leaves the local refs intact.
  REJECT_BUSY: 409,
  REJECT_NO_BRANCH: 409,
  REJECT_SUPERSEDED: 409,
  REJECT_STALE: 409,
  REJECT_FAILED: 500,
  // M37 Skills registry (0.2.99)
  SKILL_NOT_FOUND: 404,
  SKILL_FILE_NOT_FOUND: 404,
  NOT_TEXT: 415,
  // M52 Spec Skills (2.1.9) — a skill of an exposed project is read-only here.
  SKILL_READ_ONLY: 403,
  // M52 (2.1.9) — `fork_writing_style` refuses a slug the `skills` root already holds.
  SKILL_ALREADY_EXISTS: 409,
};

/**
 * The `rest` channel's rendering of a catalog code. Discovery codes win when a
 * code appears in both tables (`SECTION_NOT_FOUND` does — 404 from the core's
 * addressing failure, 400 from a malformed domain write).
 */
/**
 * Codes that mean "the server failed", whatever produced them.
 *
 * The 400 default below is right for a code the tables do not carry: an
 * unrecognised refusal from a handler that CHOSE to refuse is a refusal of the
 * request. `INTERNAL` is the one code where that reasoning inverts — it is what
 * `decodeToolFailure` yields when a plugin's handler crashed or answered with
 * something unparseable, and reporting a crash as 400 tells the caller their
 * request was malformed. A client branching on 4xx-versus-5xx then does the
 * opposite of the right thing twice over: it does not retry, and it does not
 * escalate.
 *
 * This is also the status a thrown non-`DomainError` already gets from
 * `routes/errors.ts`, so the two paths out of the same failure now agree —
 * which is what the tool-proxy route's own comment claims ("exactly as it would
 * had the handler thrown").
 */
const SERVER_FAULT_CODES: ReadonlySet<string> = new Set(['INTERNAL']);

export function httpStatusForCode(code: string): number {
  const discovery = STATUS_FOR_DISCOVERY_CODE[code as DiscoveryErrorCode];
  if (discovery !== undefined) return discovery;
  const known = STATUS_FOR_CODE[code];
  if (known !== undefined) return known;
  return SERVER_FAULT_CODES.has(code) ? 500 : 400;
}

/**
 * HTTP status per `AgentTurnErrorCode` (0.2.50).
 *
 * Deliberately its OWN table rather than entries in `STATUS_FOR_CODE`: that one
 * serves `DomainError` and falls back to 400 for anything it does not list, and
 * none of the turn codes were ever in it. Adding only the two new ones there
 * would have left `TIMEOUT`/`ABORTED`/`AGENT_ERROR` mapping elsewhere and made
 * the table lie about being the source of truth for turn failures.
 *
 * Covers the union exhaustively — `Record<AgentTurnErrorCode, number>` makes a
 * new code a compile error here rather than a silent 500.
 */
export const STATUS_FOR_TURN_ERROR: Record<AgentTurnErrorCode, number> = {
  // The `claude` CLI is missing or not logged in — the server cannot serve the
  // turn at all.
  AGENT_UNAVAILABLE: 503,
  // The turn ran and failed.
  AGENT_ERROR: 500,
  TIMEOUT: 504,
  ABORTED: 499,
  /**
   * 0.2.107: the library's idle clock ended a silent turn. Same status as the other
   * turn-clock failures — told apart by the code, not the status.
   */
  IDLE_TIMEOUT: 504,
  /**
   * REFUSED TO START because a deny-group the posture asks for is not
   * enforceable on this architecture. 422, not 500: the request was well-formed
   * and the server is healthy, but the posture it asks for cannot be honoured
   * here. `probeToolGating` answers this synchronously BEFORE `adapter.execute`,
   * so a refusal costs no tokens and persists no assistant message.
   */
  TOOL_POLICY_REFUSED: 422,
  /**
   * 2.2.8 (M36 `m36bind01`): REFUSED TO START — a thread with required anchoring
   * whose artifact file is missing. 409: the request is well-formed, but the
   * thread's state (its artifact is gone) does not admit a turn until the file
   * is back.
   */
  ARTIFACT_MISSING: 409,
  /**
   * `claude_backgroundHoldCapMs` elapsed with background work still in flight.
   * 504: the turn started fine and died waiting, which is the timeout family —
   * distinguished from a whole-turn `TIMEOUT` by the code, not the status.
   */
  BACKGROUND_HOLD_EXPIRED: 504,
};
