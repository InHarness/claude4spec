import { EventEmitter } from 'node:events';
import { nanoid } from 'nanoid';
import {
  architectureCapabilities,
  createAdapter,
  observeStream,
  AdapterAbortError,
  AdapterIdleTimeoutError,
  AdapterInitError,
  AdapterTimeoutError,
  AdapterBackgroundHoldExpiredError,
  AdapterToolPolicyError,
  type Architecture,
  type RuntimeAdapter,
  type StreamObserver,
  type UsageStats,
  type UserInputHandler,
  type UserInputResponse,
  type McpServerConfig,
  type ToolGroup,
} from '@inharness-ai/agent-adapters';
import {
  BACKGROUND_WAKEUP_GRACE_MS,
  CLAUDE_CODE_TASK_TRACKING_TOOLS,
} from '@inharness-ai/agent-adapters/claude-code';
import { projectSdkConfigForLog } from '../services/sdk-config-log.js';
import type { ChatService } from '../services/chat.js';
import type { AgentCredentialSource } from '../services/workspace-agent-credential.js';
import type { PagesService } from '../services/pages.js';
import { DomainError, type TagsService } from '../services/tags.js';
import type { SectionsService } from '../services/sections.js';
import { buildPlanToolsServer } from '../mcp/plan-tools.js';
import { buildSkillToolsServer } from '../mcp/skill-tools.js';
import { buildPatchToolsServer } from '../mcp/patch-tools.js';
import { buildBriefToolsServer } from '../mcp/brief-tools.js';
import { buildC4sToolsServer } from '../mcp/c4s-tools.js';
import { buildWorkspaceToolsServer } from '../mcp/workspace-tools.js';
import { SPEC_SKILL_TOOLS_SERVER, type SpecSkillTools } from '../mcp/spec-skill-tools.js';
import { RUN_TOOLS_SERVER, type RunToolsFactory } from '../mcp/run-tools.js';
import { turnHasCell } from '../services/system-prompt/glue.js';
import { CODE_TOOLS_SERVER, type CodeToolsFactory } from '../mcp/code-tools.js';
import {
  WORKFLOW_DESCRIPTION_TOOLS_SERVER,
  type WorkflowDescriptionToolsFactory,
} from '../mcp/workflow-description-tools.js';
import { IMPLEMENTATION_TOOLS_SERVER, type ImplementationToolsFactory } from '../mcp/implementation-tools.js';
import { WORKFLOW_TOOLS_SERVER, type WorkflowToolsFactory } from '../mcp/workflow-tools.js';
import { DISPATCH_TOOLS_SERVER, type DispatchToolsFactory } from '../mcp/dispatch-tools.js';
import { interactionRulesForTurn } from '../services/interaction-rules.js';
import { BRIEF_IMPLEMENTATION_CONTEXT_TYPE } from '../../shared/implementations.js';
import { hostOperationCells, overlayServerNamesFor, pluginServerNamesFor, turnToolCell, type ToolCell } from '../operations/profile-gate.js';
import {
  assembleTurnMcpServers,
  turnCellGateFor,
  turnDeclaresReadProject,
  turnDeclaresTargetParam,
  turnOperationPresent,
  turnProjectCells,
  turnSpecExploreProjectReads,
  type TurnMountContext,
  type TurnServerEntry,
} from '../services/turn-mcp-servers.js';
import { hostProjectTypeRegistry } from '../project-types/registry.js';
import type { McpServerFactory } from '../../shared/plugin-host/mcp.js';
import { withTurnCells, type ListProjectsResult } from '../workspace/list-projects.js';
import { connectedPeers } from '../services/system-prompt/blocks/m31-workspace.js';
import {
  buildSystemPrompt,
  compositionCarries,
  subagentsFor,
  CONTEXT_TYPE_REGISTRY,
  assertRegisteredContextType,
  type PeerProject,
} from '../services/chat-context.js';
import { readConfig } from '../config.js';
import {
  normalizeResumePathScope,
  TURN_ARCHITECTURE,
  resolveAgentExecutionScope,
  withSessionScope,
} from '../services/agent-execution-scope.js';
import {
  captureLockedConfig,
  captureThreadPromptConfig,
  parseSessionConfigSnapshot,
} from '../services/session-config.js';
import {
  resolveAgentToolPolicy,
  turnCallableBuiltins,
  unenforceableToolGroups,
} from '../services/agent-tool-posture.js';
import type { PlanService } from '../services/plan.js';
import type { BriefService } from '../services/brief.js';
import type { PatchService, PatchDetail } from '../services/patch.js';
import type { ReleaseService } from '../services/release.js';
import { admittedTransagentContextTypes, TransagentDispatcher } from '../services/transagent-dispatcher.js';
import {
  buildTransagentToolsServer,
  TRANSAGENT_TOOL_FULL_NAME,
  TRANSAGENT_TOOLS_SERVER,
} from '../mcp/transagent-tools.js';
import { effectivePlanMode, rowKeptGroups, rowRestoredTools } from '../services/context-types/registry.js';
import type { FileVersionService } from '../services/file-version.js';
import type { SkillResolver, SkillRegistry } from '../services/skill-registry.js';
import { SKILLS_ROOT_KIND, currentSkillOf } from '../services/project-rooted-skills.js';
import { PAGES_KIND } from '../../shared/root-kinds.js';
import type { Annotation, Brief, ChatContextType, ChatMessage, ChatThread, Plan } from '../../shared/entities.js';
import type { Root } from '../../shared/types.js';
import type { WsEmitter } from '../ws/project-emitter.js';
import type { Db } from '../db/index.js';
import type { ProjectPluginHost } from '../core/plugin-host/types.js';

/** Deps potrzebne do uruchomienia tury agenta. Wspolne dla `POST /api/chat`
 *  (SSE) i `POST /api/threads/:id/ask` (headless). */
export interface AgentTurnDeps {
  /** M31: per-project host — MCP factories + entity counts come from here. */
  pluginHost: ProjectPluginHost;
  /** M31: per-project adapter registry (was module-global) — keyed by threadId. */
  activeAdapters: Map<string, ActiveAdapter>;
  /** M31: per-project pending user-input registry (was module-global). */
  pendingInputs: Map<string, PendingInput>;
  /**
   * M31: pinged in the turn's `finally` — the context cache uses it to retry
   * disposing retired (invalidated) contexts once they go idle.
   */
  onTurnFinished?: () => void;
  chatService: ChatService;
  /**
   * M05 0.1.62 / 2.1.158 (`agcrdinj`, `lvstwefd`): the user's own Anthropic API
   * key, injected per-turn into custom_env — read from the workspace entry's
   * `agentCredential` (the process's `WorkspaceAgentCredentialStore`).
   */
  agentCredentialService: AgentCredentialSource;
  /** The base root's service; `null` in a project without `pages` (2.1.89, M61). */
  pagesService: PagesService | null;
  /** Resolve a page-root's service by id (for root-aware current-page reads). */
  resolvePagesService?: (rootId: string) => PagesService | undefined;
  tagsService: TagsService;
  sectionsService: SectionsService;
  planService: PlanService;
  briefService: BriefService;
  patchService: PatchService;
  /** 0.1.69 Transagents: dispatcher resolves "latest release" for analysis briefs. */
  releaseService: ReleaseService;
  pageVersions: FileVersionService;
  skillResolver: SkillResolver;
  /** 0.2.36: the live registry `skill-tools` reads through. Separate from the resolver
   *  because `load_skill_file` serves the WHOLE registry, not one context's listing. */
  skillRegistry: SkillRegistry;
  /**
   * 2.1.9 (M52 `6evgp041`): whether the project's `skills` root holds at least one
   * file — read per turn for the hit-translation line of `<available_skills>`.
   * Absent (rigs without a skills root) = no.
   */
  skillsRootHasFiles?: () => boolean;
  /** 2.1.77 (M19 `wjjr1oc0`, M18 `rxlzqki1`): the project has the capability `entities`. Absent = yes. */
  hasEntities?: boolean;
  /**
   * 2.1.77 (M46 `qq84x14h`): the project has the capability `briefs`. Read by the
   * mount gate of capability-bound servers. Absent = yes.
   */
  hasBriefs?: boolean;
  /**
   * 2.1.89 (L19 `Moduł wymaga`): the project's capability set, read by the
   * servers' mount conditions. 2.1.121 (M46 `tu1lzvra` removed): M46 requires no
   * capability; `transagent-tools` reads `pages` only for its lists of patches
   * and plans. Absent (rigs) = every module mounted.
   */
  capabilities?: ReadonlySet<string>;
  /**
   * 2.1.77 (M48 `7yqp77g8`, M57 `7ngvgv5z`): the project's type slug — the
   * `type` attribute of `<project>` and the entry whose prompt description is
   * that block's body (2.2.26). Absent (rigs) = `spec`.
   */
  projectType?: string;
  /**
   * 2.1.77 (M44 `1j39ajh8`): the context types this project registers
   * (`contextTypesFor(capabilities)`). Absent (rigs) = every row of the code map.
   */
  contextTypes?: readonly ChatContextType[];
  ws: WsEmitter;
  cwd: string;
  /** 0.1.96 multiroot: every configured page root (was the single `pagesDir` scalar).
   *  Folded into the agent's FS path scope; the roots are listed by `<project_roots>` (2.2.26). */
  roots: Root[];
  /**
   * 2.1.169 (M48 `y4du1cvp`): the `config.roots[]` entries of kind `sources`,
   * in configuration order — listed as `<root kind="sources">` in `<project_roots>`
   * (2.2.26; `<project>` no longer carries a `codeRoots` attr). Absent (rigs) = none.
   */
  codeRoots?: readonly Root[];
  /**
   * 2.2.26 (M02 `gkdiydfw`): every `config.roots[]` entry in configuration
   * order — the one list `<project_roots>` is rendered from. Absent (rigs) =
   * `roots` then `codeRoots`.
   */
  configRoots?: readonly Root[];
  mode: 'dev' | 'prod';
  db: Db;
  /**
   * 0.1.58: workspace name (registry identity) — the `workspace="…"` attr on the
   * `<workspace_projects>` prompt block.
   */
  workspaceName?: string;
  /**
   * The project these turns run for, stamped onto the response-size telemetry
   * record. Optional only because the hand-built test rigs omit it; a turn that
   * cannot name its project measures as `null`, not as another project's.
   */
  projectId?: string;
  /**
   * 0.2.13 M31: the `list_projects` operation, as a thunk so the registry is
   * re-read per call. Renders into the tool channel as `workspace-tools`.
   * Absent ⇒ the server is not mounted (hand-built test rigs).
   */
  listWorkspaceProjects?: () => ListProjectsResult;
  /**
   * 0.1.58: workspace peers (current project excluded) for the
   * `<workspace_projects>` discovery block. Lazily read from each peer's
   * `config.json` per turn so peer-config edits surface on the next thread's
   * first turn. Absent ⇒ no peers (e.g. single-project workspace).
   */
  listWorkspacePeers?: () => PeerProject[];
  /**
   * 2.1.9 (M52): the context-scoped `spec-skill-tools` element — the write channel
   * of the project's skill packages. Mounted where the registry's `specSkillTools`
   * column says so (`chat`, `patch`). Absent ⇒ not mounted (hand-built test rigs).
   */
  specSkillTools?: Pick<SpecSkillTools, 'build'>;
  /**
   * 2.1.64 (M55 `7bo43wak`, M44 `3f5ej79s`): the `run-tools` server (`run_remote`,
   * `get_run`, `cancel_run`), built fresh per query for the calling thread.
   * 2.2.8 (brief §10.1): mounted when one of its tools passes the turn's cell
   * filter (`remote-runs:dispatch` minus the turn modifiers; `get_run` as the
   * companion); `run_remote` gets the turn's call check of its target
   * parameters. Absent ⇒ not mounted (hand-built test rigs).
   */
  runTools?: RunToolsFactory;
  /**
   * 2.1.89 (M62 `hi30kf0r`): the `code-tools` server — the eight read-only
   * operations over the root of kind `sources`. Built by the project context
   * only when the registry has that root (the subject `sources`); mounted
   * outside the pool, for a value whose row names it. Absent ⇒ not mounted.
   */
  codeTools?: CodeToolsFactory;
  /**
   * 2.1.129 (M70 `eaej3gkh`): the `workflow-description-tools` server — the
   * operations over the project's one workflow description. Built by the
   * project context only when the registry has a root of kind `workflow` (the
   * `workflow` capability); mounted outside the pool, for a value whose row
   * names it (`workflow_editor`). Absent ⇒ not mounted.
   */
  workflowDescriptionTools?: WorkflowDescriptionToolsFactory;
  /**
   * 2.1.103 (M65 `pj3hrslu`, `g6kq8zug`): the `implementation-tools` server of a
   * role thread, built per query from the thread's pin. Built by the project
   * context only where the model admits brief implementation (`sources` +
   * `commands` + `briefs`, admitsBriefImplementation); mounted for a value whose row
   * names it, and only on a thread that has a pin. `codeRoot` is the absolute
   * code root the tools work on. Absent ⇒ not mounted. 2.1.115: the pin is the
   * thread's `workflow_step_pin` — the `implementations` root kind and
   * `chat_thread.implementation_pin` are gone.
   */
  implementationTools?: ImplementationToolsFactory & { codeRoot: string };
  /**
   * M66 (`8icfbtzp`): the `workflow-tools` server of a workflow sub-thread,
   * built per query from the thread's `workflow_step_pin`, with the tools of
   * the pin's role. Mounted for a value whose row names it, and only on a
   * thread that has the pin (its owner's condition). Absent ⇒ not mounted.
   */
  workflowTools?: WorkflowToolsFactory;
  /**
   * 2.1.193 (M66 `8icfbtzp`): the `dispatch-tools` server of a top-level,
   * undelegated thread (no project-type gate since 2.2.8), built per query
   * for the calling thread (the dispatcher). Mounted for a value whose row
   * names it, under its owner's condition. Absent ⇒ not mounted.
   */
  dispatchTools?: DispatchToolsFactory;
  /**
   * 2.1.70 (M55): the runner-host records (M54) of the workspace — every record,
   * whatever its connection status. Read per turn and COUNTED (never filtered) for
   * the `<remote_runs>` emission condition. Absent ⇒ none (hand-built test rigs).
   */
  runnerHosts?: () => readonly unknown[];
  /**
   * 2.1.193 (M46 `4sbakmtp`, M31 `bblc0pf2`): the release of another project's
   * context for a turn delegated with `runTransagent({ project })`, and —
   * 2.2.8 (M46 `tr4ndisp` step 1) — the access evaluation of
   * `threads:dispatch` toward the target that precedes it. Absent ⇒ only the
   * current project is reachable (hand-built test rigs).
   */
  crossProjectReader?: Pick<CrossProjectReader, 'forDelegatedTurn' | 'admitDispatch'> &
    Partial<Pick<CrossProjectReader, 'enabled' | 'admitConsultation' | 'admitOperationCall'>>;
}

import type { CrossProjectReader } from '../workspace/project-addressing.js';
import { ALLOWED_MODELS, type Model } from './models.js';
import { TOOL_RESULT_CEILING_TOKENS } from '../discovery/budget.js';
import { moduleMounted } from '../project-types/module-requirements.js';
export { ALLOWED_MODELS, type Model };

export interface PendingInput {
  resolve: (response: UserInputResponse) => void;
  reject: (reason: unknown) => void;
  requestIdsForRequest: string;
}

/** Bufor odtworzeniowy bieżącej tury — pozwala klientowi wznawiającemu (F5 /
 *  switch wątku) odtworzyć turę przez `useEventStream.joinStream`: serwer wysyła
 *  `turn_start`, replay `events` (w kolejności), a potem leci na żywo z emittera.
 *  Reducer `@inharness-ai/agent-chat` po `turn_start` re-aktywuje wiadomość
 *  asystenta i renderuje delty płynnie. `events` koalescuje kolejne `text_delta`
 *  z tej samej ramki, więc nie rośnie liniowo z liczbą tokenów. */
export interface TurnReplay {
  turnStart: TurnEvent;
  events: TurnEvent[];
  /**
   * Set once this iteration's buffer blew the byte budget and degradation was
   * not enough to bring it back under (see `bufferForReplay`). Surfaced to a
   * joining client as `connected.replayTruncated`, and ONLY when true — the
   * field is absent otherwise, so its presence always means something.
   */
  truncated?: boolean;
  /** Running byte estimate of `events`, maintained incrementally. */
  bytes: number;
}

export interface ActiveAdapter {
  requestId: string;
  adapter: RuntimeAdapter;
  /**
   * Settles when this turn's `finally` has finished — its last write to the
   * database included. `abortAllTurns` awaits it so a context's dispose does
   * not close the handle out from under a turn it has just aborted.
   *
   * Optional because the map is also populated by tests and by callers that
   * construct an entry by hand; a missing signal simply means "nothing to wait
   * for", which is the old behaviour.
   */
  finished?: Promise<void>;
  emitter: EventEmitter;
  replay: TurnReplay;
  /**
   * 0.1.69 Transagents: parent thread id of a child banka turn (NULL/undefined
   * for top-level turns). The abort cascade in routes/chat.ts uses this to find
   * and abort children when their parent is consciously aborted.
   */
  parentThreadId?: string | null;
  /**
   * 0.2.107: why a cascade from the PARENT aborted this turn, when it was not a
   * human Stop. Set by `abortChildTurns` just before `adapter.abort()`, read by
   * this turn's own error mapping, so a child stopped because its parent went
   * idle or timed out does not report `ABORTED 'Aborted by user'` — ABORTED is
   * reserved for a person pressing Stop. Absent = a human Stop (direct or
   * cascaded).
   */
  cascadeReason?: TurnAbortReason;
  /**
   * 2.2.47 (M05 `yeplbpzz`, `cfxw2emz`): the turn deadline — epoch ms of the
   * start of the CURRENT adapter call plus the turn limit (the `timeoutMs`
   * handed to `adapter.execute`). Refreshed at every adapter call of the turn
   * (a merged-dispatch iteration starts a new call, and the library arms its
   * limit per call). Every tool of the turn reads the time left from it through
   * `turnRemainingMs` — `run_command` derives its effective limit from it
   * (M68 → M05). Absent until the first adapter call (and on hand-built
   * entries).
   */
  turnDeadline?: number;
  /**
   * 0.2.111 (M46): the CLI session this turn is running — the row's
   * `last_session_id` at registration (the session a resuming turn continues),
   * refreshed by `recordSession` when the adapter reports its id. The banka
   * dispatcher reads it to refuse a continuation (`STREAM_IN_PROGRESS`) while
   * ANY row in flight is resuming the same session: two rows may point at one
   * session, and an unforked parallel resume would interleave its transcript.
   * In-memory by design — no database column tracks liveness.
   */
  sessionId?: string | null;
  /**
   * M05 queue: fan-out for events originating OUTSIDE the turn's stream loop
   * (queue mutations from `POST/DELETE /api/chat/queue/...`). Reaches the
   * original POST client (via the turn's `onEvent`) AND live-join clients (via
   * the emitter) — the same closure the turn uses for its own events.
   */
  emit: (event: TurnEvent) => void;
}

// M31: rejestry przeniesione z module-scope do ProjectContext (agentDeps) —
// keyed by threadId, jeden aktywny adapter per watek. `POST /chat` i
// `POST /threads/:id/ask` dostaja te same instancje przez wspolne agentDeps:
// drugi POST/ask na ten sam watek dostaje 409, a GET /chat/stream/:threadId
// dolacza do zywego streamu niezaleznie od tego, ktory endpoint go uruchomil.
/**
 * Annotate an ALREADY-BUFFERED `user_input_request` as resolved.
 *
 * The adapter hands one `AskUserQuestion` to the server over two parallel
 * channels: the `onUserInput(...)` handler (whose promise the answer resolves)
 * and a plain `user_input_request` stream event. The second one goes through
 * `emit`, and `user_input_request` is in `REPLAY_EVENT_TYPES` — so it sits in
 * `replay.events` for the rest of the turn. Nothing used to take it back out
 * once answered, and a mid-turn F5 (or a thread switch away and back) replayed
 * it verbatim: the interactive card came BACK, covered the composer, and its
 * submit answered `404 no pending input for that requestId`, because the
 * `pendingInputs` entry behind it was long gone.
 *
 * The entry is annotated rather than DELETED, and that distinction is
 * load-bearing. A mid-turn joiner restores persisted history only up to BEFORE
 * the last user message, so the `user_input_request` / `user_input_response`
 * rows of the running turn are sliced off — the current turn's transcript is
 * rebuilt from this buffer and nothing else. Dropping the event would take the
 * read-only history card down with the interactive one; annotating it lets the
 * client render `<PersistedUserInputCard />` instead.
 *
 * `response: null` means resolved-but-unanswerable (cancelled, aborted, or a
 * `pendingInputs` entry that no longer exists) — the card shows its `pending`
 * badge and stays read-only.
 *
 * Scans every active adapter rather than taking a threadId: input request ids
 * are `nanoid(12)`, and the one caller that knows the id best (`POST
 * /api/chat/user-input`) gets `threadId` only as an OPTIONAL body field.
 *
 * 2.1.193 (M53 `m05subag`, M46 `vvdn9h5f`): the turn that asked also gets a
 * live `user_input_resolved` event carrying the `requestId` — the signal that
 * closes the question in every place showing it (the caller's delegation panel
 * and the delegated thread both watch this stream). A model-tool question is
 * also closed by its paired `tool_result`, but an MCP elicitation has no
 * `tool_result` under its own id, so without this event the place it was NOT
 * answered from kept a live card until `done`. The event is not buffered for
 * replay: a joiner reads the annotation above instead.
 *
 * Returns whether the request was found in any turn's buffer.
 */
export const USER_INPUT_RESOLVED_EVENT = 'user_input_resolved';

export function emitUserInputResolved(active: ActiveAdapter, inputRequestId: string): void {
  try {
    active.emit({ type: USER_INPUT_RESOLVED_EVENT, requestId: inputRequestId });
  } catch (emitErr) {
    // A client gone mid-write must not cost the resolution its other effects.
    console.error('[chat] user_input_resolved emit failed', emitErr);
  }
}

export function markUserInputResolvedInReplay(
  activeAdapters: Map<string, ActiveAdapter>,
  inputRequestId: string,
  response: UserInputResponse | null,
): boolean {
  let found = false;
  for (const active of activeAdapters.values()) {
    const events = active.replay.events;
    let foundHere = false;
    for (let i = 0; i < events.length; i++) {
      const current = events[i];
      if (!current || current.type !== 'user_input_request') continue;
      const request = (current as { request?: { requestId?: string } }).request;
      if (request?.requestId !== inputRequestId) continue;
      // A COPY, not a mutation: the very same object was already handed to
      // `input.onEvent` and the emitter. Those consumers serialized it long ago,
      // but mutating shared state that other code holds a reference to is how
      // the next reader of this buffer gets surprised.
      events[i] = { ...current, resolved: true, response };
      foundHere = true;
    }
    if (foundHere) {
      found = true;
      emitUserInputResolved(active, inputRequestId);
    }
  }
  return found;
}

/**
 * Abort every turn in these registries and empty them — the sweep a
 * ProjectContext runs when it is disposed.
 *
 * Lives here, next to the registries' own type and to the cancel helper, rather
 * than inline in `dispose()`: the ordering is the load-bearing part and it is
 * the same ordering the abort cascade uses. Pending input promises are rejected
 * BEFORE the adapter is aborted, so a turn parked on a user question fails with
 * the cancellation rather than hanging on a project that no longer exists.
 *
 * Tolerant by construction. An adapter that already finished is the normal case
 * at shutdown, not an error, and a dispose that threw partway would skip
 * everything after it — including closing the database. The two steps get their
 * OWN try/catch for that reason: they are independent, and a throw out of the
 * cancel step must not cost this entry its abort.
 *
 * AWAITS the aborted turns. `adapter.abort()` only starts the unwinding — it
 * surfaces as an asynchronous AdapterAbortError, and the turn's `finally`
 * (`finalizeRunningBackgroundTasks`, `finalizeStreamingRows`) runs after it.
 * Returning here without waiting would let the caller close the database first,
 * leaving those writes to fail into their local try/catch and the turn's rows
 * stuck in `status='streaming'` — the exact defect this sweep exists to close,
 * merely made narrower. The wait is BOUNDED: shutdown must not hang on an
 * adapter that never settles, and a turn still running after the grace window
 * is no worse off than it was before this function existed.
 */
export const ABORT_DRAIN_TIMEOUT_MS = 2_000;

export async function abortAllTurns(
  activeAdapters: Map<string, ActiveAdapter>,
  pendingInputs: Map<string, PendingInput>,
): Promise<void> {
  const draining: Array<Promise<void>> = [];
  for (const [, entry] of [...activeAdapters]) {
    try {
      cancelPendingForRequest(pendingInputs, entry.requestId, activeAdapters);
    } catch {
      /* replay-buffer annotation failed — must not cost this entry its abort */
    }
    try {
      entry.adapter.abort();
    } catch {
      /* already-finished adapter — expected, not a failure */
    }
    if (entry.finished) draining.push(entry.finished);
  }
  activeAdapters.clear();
  pendingInputs.clear();
  if (draining.length === 0) return;
  let timer: NodeJS.Timeout | undefined;
  await Promise.race([
    Promise.allSettled(draining),
    new Promise<void>((resolve) => {
      timer = setTimeout(() => {
        console.warn(
          `[chat] ${draining.length} turn(s) did not finish within ${ABORT_DRAIN_TIMEOUT_MS}ms of abort; disposing anyway`,
        );
        resolve();
      }, ABORT_DRAIN_TIMEOUT_MS);
    }),
  ]);
  // The timer holds the event loop open for its full window otherwise — the
  // very thing item 8 of this release fixes for the base-reload burst timers.
  if (timer) clearTimeout(timer);
}

/**
 * 2.2.47 (M05 `yeplbpzz`): the time the turn running in `threadId` has left —
 * its registry entry's turn deadline minus `now`, floored at 0. `null` when no
 * turn runs under the id or its first adapter call has not started yet (no
 * deadline recorded). The accessor the turn's tools read the remaining time
 * through (M68 `run_command`'s effective limit).
 */
export function turnRemainingMs(
  activeAdapters: ReadonlyMap<string, Pick<ActiveAdapter, 'turnDeadline'>>,
  threadId: string,
  now: number = Date.now(),
): number | null {
  const deadline = activeAdapters.get(threadId)?.turnDeadline;
  if (deadline == null) return null;
  return Math.max(0, deadline - now);
}

/** 0.2.107: a parent turn that ended on its own clock, not by a human Stop. */
export type ChildCascadeReason = 'parent-idle' | 'parent-timeout';

/**
 * Why this turn was aborted, when not by a Stop in its own thread — written to
 * the registry entry BEFORE `adapter.abort()` (M05 `1nd7lrpy`): the library's
 * abort carries no cause. 2.1.193 (M46 `auumb53o`): `caller-abort` — the
 * conscious abort of the turn that delegated this one reached it through the
 * caller's signal; the source of the abort, not the exception class, tells the
 * paths apart.
 */
export type TurnAbortReason = ChildCascadeReason | 'caller-abort';

/**
 * A CONSCIOUS abort cascades to children (0.1.69 Transagents): abort every
 * active turn whose `parentThreadId` is the aborted thread — a bubble cannot
 * outlive a deliberate stop of its parent — transitively, since children can
 * have children. Shared by the Stop routes and (0.2.107) a turn that ended on
 * its idle clock or its timeout; those pass `reason`, so the children report
 * why they stopped instead of a Stop nobody pressed. A plain client disconnect
 * does NOT call this; children keep running so the parent can re-attach via
 * nested live-join.
 */
export function abortChildTurns(
  activeAdapters: Map<string, ActiveAdapter>,
  pendingInputs: Map<string, PendingInput>,
  abortedThreadId: string,
  reason?: ChildCascadeReason,
): void {
  for (const [tid, entry] of activeAdapters.entries()) {
    if (entry.parentThreadId === abortedThreadId) {
      if (reason) entry.cascadeReason = reason;
      cancelPendingForRequest(pendingInputs, entry.requestId, activeAdapters);
      entry.adapter.abort();
      abortChildTurns(activeAdapters, pendingInputs, tid, reason);
    }
  }
}

/**
 * The conscious stop of the turn running in `threadId` (M05 `abort_turn`, M46
 * `hpts6yqk`) — one sequence shared by `POST /api/chat/abort/:threadId` and
 * `DELETE /api/threads/:id`: cancel the turn's open questions, abort its
 * adapter (whose `turnAbort` signal reaches a turn it delegated), cascade to
 * child turns, then clear the thread's queue and broadcast `queue_cleared`, so
 * no queued message is dispatched after the stop. Returns `null` when nothing
 * runs under the id.
 */
export function stopThreadTurn(
  activeAdapters: Map<string, ActiveAdapter>,
  pendingInputs: Map<string, PendingInput>,
  chatService: { clearQueued(threadId: string): string[] },
  threadId: string,
): { clearedTexts: string[] } | null {
  const active = activeAdapters.get(threadId);
  if (!active) return null;
  cancelPendingForRequest(pendingInputs, active.requestId, activeAdapters);
  active.adapter.abort();
  abortChildTurns(activeAdapters, pendingInputs, threadId);
  const clearedTexts = chatService.clearQueued(threadId);
  if (clearedTexts.length > 0) active.emit({ type: 'queue_cleared', texts: clearedTexts });
  return { clearedTexts };
}

export function cancelPendingForRequest(
  pendingInputs: Map<string, PendingInput>,
  requestId: string,
  /**
   * Optional so the pure-`pendingInputs` callers keep working, but every caller
   * that HAS the adapter map should pass it: a cancelled request must not
   * survive in the replay buffer any more than an answered one does.
   */
  activeAdapters?: Map<string, ActiveAdapter>,
): void {
  for (const [inputId, pending] of pendingInputs) {
    if (pending.requestIdsForRequest === requestId) {
      pending.reject(new Error('stream aborted'));
      pendingInputs.delete(inputId);
      if (activeAdapters) markUserInputResolvedInReplay(activeAdapters, inputId, null);
    }
  }
}

/**
 * Typed blad tury. The class moved to `shared/agent-turn.ts` when
 * `runTransagent` had to narrow on it too — re-exported here so the many
 * existing `from './agent-turn.js'` importers keep working.
 */
import {
  AgentTurnError,
  ASK_TURN_TIMEOUT_MS,
  assertTurnClockInvariants,
  BACKGROUND_HOLD_CAP_MS,
  backgroundHoldExpiredMessage,
  IDLE_TIMEOUT_MS,
  isMainModelEvent,
  TURN_TIMEOUT_MS,
} from '../../shared/agent-turn.js';
export { AgentTurnError, type AgentTurnErrorCode, isMainModelEvent } from '../../shared/agent-turn.js';

// 0.2.107: against the library's REAL grace, not a hand-kept copy — a raised
// library default must fail the boot here, not pass a stale sum. Every turn
// limit is checked: the chat limit and the headless / default server-function
// limit (a server-function caller may otherwise pass only the chat limit).
assertTurnClockInvariants({
  turnLimitsMs: { TURN_TIMEOUT_MS, ASK_TURN_TIMEOUT_MS },
  idleTimeoutMs: IDLE_TIMEOUT_MS,
  holdCapMs: BACKGROUND_HOLD_CAP_MS,
  graceMs: BACKGROUND_WAKEUP_GRACE_MS,
});

/** Every MCP tool the model sees is namespaced `mcp__<server>__<tool>`. */
const MCP_TOOL_PREFIX = 'mcp__';

/**
 * Is this `tool_result` the synthesized "no output at all" placeholder?
 *
 * Matched by SHAPE, deliberately narrowly. The placeholder is produced above the
 * adapter, verbatim from the production row this release is built on:
 * `"(mcp__brief-tools__update_brief completed with no output)"`.
 *
 * A blank or absent summary is NOT enough. `UnifiedEvent.tool_result.summary`
 * carries the tool's full content, and a `tool_use_summary`-derived event can
 * legitimately arrive with none — so treating empty as "no output" would arm a
 * fatal check on healthy turns. Only the placeholder means "the handler never
 * ran and there is nothing at all to show".
 */
export function isNoOutputSummary(summary: string | undefined | null): boolean {
  if (summary == null) return false;
  return /^\(.*\bcompleted with no output\b.*\)$/i.test(summary.trim());
}

/** `mcp__<server>__<tool>` → `<server>`, or null if it is not an MCP tool. */
export function mcpServerOfTool(toolName: string | undefined | null): string | null {
  if (!toolName?.startsWith('mcp__')) return null;
  const rest = toolName.slice('mcp__'.length);
  const sep = rest.indexOf('__');
  return sep > 0 ? rest.slice(0, sep) : null;
}

type TurnEvent = { type: string } & Record<string, unknown>;

/**
 * 2.2.8 (M36 `m36bind01`, the one vanish rule) — the artifact a thread with
 * REQUIRED anchoring cannot turn without, when its file is missing.
 *
 * Asked of the row, never of the subject: the row's `Wątek` column names the
 * thread column, and its anchoring decides. Optional anchoring (`plan`,
 * `brief`) and `Wątek: —` never block — the turn runs without the artifact.
 * With required anchoring (today only `patch`) a reference whose file is
 * missing blocks; the reference stays on the thread and nothing is re-created
 * at the old path, so the thread turns again once the file is back. A thread
 * carrying no reference at all is not a vanished file and is not decided here.
 *
 * Only a MISSING file blocks (a `*NOT_FOUND` refusal or `ENOENT`): any other
 * read failure (a malformed frontmatter, an I/O error) means the file exists,
 * and the turn tolerates it as before.
 */
export async function missingRequiredArtifact(
  deps: Pick<AgentTurnDeps, 'planService' | 'briefService' | 'patchService'>,
  row: { threadArtifact: string | null; threadAnchoring: 'required' | 'optional' | null },
  thread: { planPath?: string | null; briefPath?: string | null; patchPath?: string | null },
): Promise<{ column: string; path: string } | null> {
  if (!row.threadArtifact || row.threadAnchoring !== 'required') return null;
  const column = row.threadArtifact;
  const pathOf = (v: string | null | undefined): string | null => (typeof v === 'string' && v !== '' ? v : null);
  let path: string | null;
  let read: (p: string) => Promise<unknown>;
  switch (column) {
    case 'plan_path':
      path = pathOf(thread.planPath);
      read = (p) => deps.planService.assertPlanExists(p);
      break;
    case 'brief_path':
      path = pathOf(thread.briefPath);
      read = (p) => deps.briefService.getBrief(p, { full: true });
      break;
    case 'patch_path':
      path = pathOf(thread.patchPath);
      read = (p) => deps.patchService.getPatch(p, { full: true });
      break;
    default:
      return null;
  }
  if (!path) return null;
  try {
    await read(path);
    return null;
  } catch (err) {
    const missing =
      err instanceof DomainError
        ? /NOT_FOUND$/.test(err.code)
        : typeof err === 'object' && err !== null && (err as { code?: unknown }).code === 'ENOENT';
    return missing ? { column, path } : null;
  }
}

/** The refusal of a turn whose required artifact is missing (`ARTIFACT_MISSING`). */
function artifactMissingError(contextType: string, missing: { column: string; path: string }): AgentTurnError {
  return new AgentTurnError(
    'ARTIFACT_MISSING',
    `a '${contextType}' thread cannot turn without its artifact: the file '${missing.path}' it points at ` +
      `(${missing.column}) is missing — moved or deleted. The thread accepts no new turn until the file is back at that path.`,
  );
}

export interface AgentTurnInput {
  /** Watek juz rozwiazany przez callera (+ planMode zaaplikowany). */
  thread: ChatThread;
  prompt: string;
  annotations?: Annotation[];
  model: Model;
  currentPage?: string | null;
  /** Root the `currentPage` path belongs to; resolves which PagesService reads it. */
  currentPageRootId?: string | null;
  architectureConfig: Record<string, unknown>;
  requestId: string;
  consoleObserver: StreamObserver | null;
  /** Transport callera — SSE forwarder dla `POST /api/chat`, no-op dla `ask`. */
  onEvent: (event: TurnEvent) => void;
  /** Kanal user-input: interaktywny w czacie, odmowa trasy w turze headless (`ask`). */
  onUserInput?: UserInputHandler;
  /**
   * 2.1.66: the turn has no human on the other end (`POST /api/threads/:id/ask`).
   * Its `onUserInput` is the route's own `decline` (see `headless-user-input.ts`),
   * so a transagent child must not be made interactive by it.
   */
  headless?: boolean;
  /**
   * 2.1.66: text appended to the prompt the ADAPTER receives (every query of the
   * turn, merged dispatch included), never to the persisted user message. The
   * headless route passes `HEADLESS_TURN_PROMPT_NOTE` — the carrier that tells the
   * agent to act on its own recommendation when its question is declined.
   */
  agentPromptNote?: string;
  /**
   * Bounds this turn's `adapter.execute()` call so the documented `TIMEOUT`
   * code is actually enforced/emitted, instead of the turn running unbounded.
   * Caller-supplied, NOT defaulted here: only the headless `ask` route passes
   * one (see `ASK_TURN_TIMEOUT_MS`, shared with the client-side run-turn fetch
   * dispatcher in `run-agent.ts`) — interactive `POST /api/chat` turns can
   * legitimately pause for a long time on `onUserInput` and must stay unbounded.
   */
  timeoutMs?: number;
  /**
   * M05 `nue74ncb` ("Zadania w tle"): the caller switches background tasks OFF
   * for this turn — the turn starts none. Only the server function "open thread
   * and run turn" passes it. A workflow sub-thread has them off regardless.
   */
  disableBackgroundTasks?: boolean;
  /**
   * M05 (`8yf0ktv2`): the turn's first message is already in the thread — the
   * delivery of a dispatch message wrote its `user` row (origin `dispatch`) in
   * one transaction with the delivery journal. The turn writes no `user` row of
   * its own and appends no held dispatch message. Only the server function
   * "open thread and run turn" passes it.
   */
  userMessagePersisted?: boolean;
  /**
   * 2.1.193 (M46 `tr4ndisp`, `oyrhae1t`): the abort signal of the CALLING turn
   * of a delegated turn. A conscious abort of the caller aborts this turn too —
   * in the current and in another project, where no parent row links the two.
   * A disconnect of the caller does not fire it. Absent = no caller.
   */
  abortSignal?: AbortSignal;
}

/**
 * M05 (`c82l2zuv`, `h7z5ejrq`): writes the `user` row of a turn. A row of
 * origin `human` takes the dispatch messages held after the wake limit and
 * carries them appended — in one transaction with the row, so a held message is
 * never marked delivered without the row that carries it. Returns the text the
 * row carries (the agent's prompt). A hand-built chat service without the
 * method (tests) gets a plain row.
 */
function addTurnUserMessage(
  chat: AgentTurnDeps['chatService'],
  threadId: string,
  text: string,
  annotations: unknown,
  planMode: boolean,
  origin: 'human' | 'dispatch',
): string {
  if (typeof chat.addUserMessageTakingHeld === 'function') {
    return chat.addUserMessageTakingHeld(threadId, text, annotations, planMode, origin).text;
  }
  const content = JSON.stringify(annotations === undefined ? { text } : { text, annotations });
  if (origin === 'dispatch') {
    chat.addMessage(threadId, 'user', content, null, null, null, planMode, 'complete', 'dispatch');
  } else {
    chat.addMessage(threadId, 'user', content, null, null, null, planMode);
  }
  return text;
}

export interface AgentTurnResult {
  threadId: string;
  answer: string;
  /**
   * 0.1.79: every chat_message persisted during THIS turn (user + assistant +
   * reasoning + tool rows), in id order. Sliced from `chat_message`, returned in
   * one batch after the turn. Feeds `runAgent({ output: 'full' })` / `c4s agent`;
   * `output: 'final'` callers ignore it.
   */
  messages: ChatMessage[];
}

/**
 * 0.2.107: `AdapterTimeoutError` now means the 24 h BACKSTOP fired before the
 * idle clock did — an idle-clock failure, not a slow agent.
 */
const BACKSTOP_TIMEOUT_MESSAGE =
  'Turn backstop timeout expired — the idle clock should have ended this turn first';

/**
 * Uruchamia jedna ture agenta dla istniejacego watku: wstawia wiadomosc user,
 * buduje runtime przez rejestr `context_type`, wykonuje `adapter.execute(...)`,
 * persystuje eventy mapperem `UnifiedEvent → chat_message`. Caller wybiera
 * transport przez `onEvent` (SSE vs collapse). Zwraca `{ threadId, answer }`,
 * gdzie `answer` to skolapsowany tekst assistant tej tury.
 *
 * Pre-flight `activeAdapters.has` (→ 409) NALEZY do callera; ta funkcja
 * rejestruje adapter w `activeAdapters` i zwalnia go w `finally`.
 */
/**
 * The architecture every turn runs on (defined in agent-execution-scope.ts),
 * the one this function hands to `createAdapter`.
 */
export { TURN_ARCHITECTURE };

export async function runAgentTurn(
  deps: AgentTurnDeps,
  input: AgentTurnInput,
): Promise<AgentTurnResult> {
  const { thread, prompt, requestId } = input;
  const annotations = input.annotations ?? [];
  const currentPage = input.currentPage ?? null;
  const currentPageRootId = input.currentPageRootId ?? null;
  // 0.1.79: snapshot the highest message id BEFORE this turn inserts anything, so
  // we can slice exactly this turn's messages at the end (for `output: 'full'`).
  const turnStartMessageId = deps.chatService.latestMessageId(thread.id);
  // M05 m05ctxreg: the context-type registry is the single source of truth for this
  // thread's five dispatch dimensions (skill / MCP set / chrome / subagent / posture).
  // 0.2.87: backstop for call-sites that bypass the routes (transagent continuation).
  // 2.1.77 (M44 `1j39ajh8`): and against THIS project's registry — without
  // `briefs` a `brief`/`patch` row assembles no server set, subagent or prompt.
  assertRegisteredContextType(thread, deps.contextTypes);
  const ctx = CONTEXT_TYPE_REGISTRY[thread.contextType];
  // Builtin posture: a PINNED posture forces its plan-mode value EVERY turn regardless of the
  // thread's stored plan_mode flag. "Read-only" is the wrong word for what that buys:
  // plan mode is the library preset denying `file-write` + `shell`, which touches
  // BUILT-INS ONLY — the MCP surface is narrowed by the value row's cells and the turn
  // modifiers instead (M44 `317cwhlj`, `sf7rtxwi`; see
  // `assembleTurnMcpServers` below). One site, so it covers both POST /api/threads/:id/ask and
  // POST /api/chat. (Today only `ask` forces; the rest follow the thread flag.)
  // 2.1.88 (M44 `3f5ej79s`): the row's `Postura` — pinned forces its value, unavailable is off.
  const planMode = effectivePlanMode(ctx, thread.planMode);
  /**
   * A PEER turn — any turn of a thread founded as a consultation thread
   * (`chat_thread.consultation`, M05 `6vum1iqz`), whatever its value. It follows
   * the turn's origin, not the value. 2.1.88 (M05 `057mv7pz`): it switches
   * background tasks off; 2.1.96 (M44 `3f5ej79s`, `m44-requires-m05`): the
   * consultation-turn modifier (M44 `sf7rtxwi`) narrows the row's cells to
   * `*:read` for it.
   */
  const peerTurn = deps.chatService.isConsultationThread(thread.id);
  /**
   * M66 (`666gobpq`, `8icfbtzp`): the step pin of a workflow sub-thread, read
   * once per turn — immutable from the thread's founding. It decides whether
   * `workflow-tools` is mounted at all and which of its tools the role gets.
   */
  const workflowStepPin = deps.chatService.getWorkflowStepPin?.(thread.id) ?? null;
  /**
   * 2.1.115 (M65 `1zgve19j`, `pj3hrslu`, `u8q0d4zj`): a role of the workflow
   * `brief-implementation` is a `brief_implementation` sub-thread pinned by the
   * engine's step pin — the module has no pin of its own. The pin's `role`
   * picks the `{role}` and the rules of the rules body and the tool set of
   * `implementation-tools` (not the built-in groups nor the path scope — the
   * same for every role).
   */
  const roleStepPin = thread.contextType === BRIEF_IMPLEMENTATION_CONTEXT_TYPE ? workflowStepPin : null;

  const adapter = createAdapter(TURN_ARCHITECTURE);
  /**
   * 2.1.122 (`ac-przerwanie-tury-roli-w-trakcie-komend`): the abort of this turn, as a signal
   * for the in-process servers that run something outside the adapter — `run_command` of
   * `implementation-tools` kills its command's process tree on it. Every interruption of the
   * turn goes through `adapter.abort()` (Stop, the abort cascade, a closed sub-thread,
   * shutdown), so the signal rides on it; a turn that ends any other way (its
   * idle clock or timeout inside the adapter, an error) aborts it in the turn's `finally`.
   */
  const turnAbort = new AbortController();
  const abortAdapter = adapter.abort.bind(adapter);
  adapter.abort = () => {
    if (!turnAbort.signal.aborted) turnAbort.abort();
    abortAdapter();
  };
  const emitter = new EventEmitter();
  // `turn_start` jest syntetyzowany serwerowo wyłącznie dla wznawiających klientów
  // (`joinStream` → reducer re-aktywuje wiadomość asystenta). NIE jest wysyłany do
  // oryginalnego klienta POST — ten ma już aktywną wiadomość z `sendUserMessage`.
  // 0.2.114: `turnStartedAt` — start of the turn (or of the last merged
  // dispatch). It scopes both the replay buffer and the client's turn clock;
  // RAM only (lives on `replay.turnStart`), no DB column.
  const turnStartIso = new Date().toISOString();
  // 2.1.193 (M53 `yekka16t`, `gen9181n`): `origin` — the origin of the `user`
  // row this turn opens. A wake turn (`userMessagePersisted`) runs on the
  // dispatch message its delivery already wrote (origin `dispatch`); every
  // other turn writes a `human` row. A tab that joins the turn (joinStream,
  // replay) renders a dispatch message as the "Run update" bar at once.
  const turnStartOrigin: 'human' | 'dispatch' = input.userMessagePersisted ? 'dispatch' : 'human';
  const turnStart = {
    type: 'turn_start',
    userMessageId: nanoid(12),
    assistantMessageId: nanoid(12),
    prompt,
    timestamp: turnStartIso,
    turnStartedAt: turnStartIso,
    origin: turnStartOrigin,
  } as TurnEvent;
  const replay: TurnReplay = { turnStart, events: [], bytes: 0 };

  // Zdarzenia istotne dla reducera (replay buduje stan bieżącej tury u joinera).
  const REPLAY_EVENT_TYPES = new Set([
    'text_delta',
    'thinking',
    'tool_use',
    'tool_result',
    'subagent_started',
    'subagent_progress',
    'subagent_completed',
    // M05: engine-backgrounded tasks (shell/monitor/workflow) — a reload or
    // late-joining client rebuilds the background-task panel from history.
    'background_task_started',
    'background_task_progress',
    'background_task_completed',
    'todo_list_updated',
    'user_input_request',
    // 0.1.69 Transagents: bracket markers so reload/joiners reconstruct the
    // nested child panel.
    'transagent_started',
    'transagent_completed',
    'result',
    'error',
    // C21: the adapter's ONLY channel for "a runtime guarantee just got weaker"
    // — a filesystem scope degraded from a hard OS sandbox to a soft one, an
    // execute param the architecture ignores. It is forwarded over SSE, so
    // leaving it out of the replay meant a reload or a late join silently
    // dropped a SECURITY notice. A warning nobody sees is no warning.
    'warning',
  ]);
  /**
   * Byte budget for the WHOLE replay buffer (0.2.50).
   *
   * The buffer is unbounded RAM held for the whole turn, and a turn that reads
   * a lot of large files can push tens of MB of `tool_result` summaries through
   * it. The cap covers the turn since the last merged dispatch — continuations
   * after a background task or a delegation share it — because merged dispatch
   * is the only reset.
   */
  const REPLAY_BUDGET_BYTES = 4 * 1024 * 1024;

  /** `tool_use` id → tool name, for the header of a degraded `tool_result`. */
  const replayToolNames = new Map<string, string>();

  const sizeOf = (event: TurnEvent): number => {
    try {
      return JSON.stringify(event).length;
    } catch {
      // A non-serializable event cannot be replayed anyway; charge it nothing
      // rather than letting the estimator throw inside the hot path.
      return 0;
    }
  };

  /**
   * Bring the buffer back under budget by DEGRADING the oldest `tool_result`
   * entries to a header — `{ toolUseId, toolName, truncated: true }` — instead
   * of dropping them.
   *
   * Degrade rather than delete, because a deleted `tool_result` leaves the
   * paired `tool_use` card spinning forever in the joiner's reducer: the card
   * closes on the RESULT, so an absent one is not "less detail", it is a stuck
   * UI. A degraded entry still closes the card, just without the body — and the
   * full text is recoverable from `chat_message` once the turn ends.
   *
   * Oldest-first, because the newest results are the ones a joining client is
   * most likely to still care about.
   */
  const degradeOldestToolResults = () => {
    for (const entry of replay.events) {
      if (replay.bytes <= REPLAY_BUDGET_BYTES) return;
      const ev = entry as { type: string; truncated?: boolean; summary?: unknown };
      if (ev.type !== 'tool_result' || ev.truncated) continue;
      const before = sizeOf(entry);
      const degraded = entry as unknown as Record<string, unknown>;
      /**
       * Empty the PAYLOAD (`summary`), and only the payload.
       *
       * Everything else on a `tool_result` is routing, not detail, and dropping
       * any of it turns a degraded entry into a wrong one: without `isSubagent`
       * / `subagentTaskId` a joiner appends a subagent's result to the main
       * transcript and leaves the subagent's own card spinning — the exact
       * failure degradation exists to prevent — and without `isError` a failed
       * tool replays as a successful one.
       */
      degraded.summary = '';
      degraded.truncated = true;
      // The adapter's `tool_result` has no name; the header takes it from the
      // paired `tool_use` (see `replayToolNames`).
      const toolName = replayToolNames.get(String(degraded.toolUseId));
      if (toolName !== undefined) degraded.toolName = toolName;
      replay.bytes -= before - sizeOf(entry);
    }
  };

  const pushToReplay = (event: TurnEvent) => {
    /**
     * `tool_result` is buffered as a COPY, and that is load-bearing.
     *
     * `emit` runs BEFORE the persistence switch, so the object handed here is
     * the same one `case 'tool_result'` is about to read `summary` off in order
     * to write the `chat_message` row. Degradation mutates in place, and when a
     * single result is itself bigger than the whole budget the sweep runs out of
     * older entries and degrades the newest — this very event. Buffering the
     * original would then let the replay cap silently empty the DB row,
     * destroying exactly the full copy that makes degradation safe to do at all.
     */
    const buffered = event.type === 'tool_result' ? ({ ...event } as TurnEvent) : event;
    if (event.type === 'tool_use') {
      replayToolNames.set(String(event.toolUseId), String(event.toolName));
    }
    replay.events.push(buffered);
    replay.bytes += sizeOf(buffered);
    if (replay.bytes <= REPLAY_BUDGET_BYTES) return;
    degradeOldestToolResults();
    // Still over after degrading everything degradable — the overflow is text,
    // not tool output. Nothing more to give back, so tell the joiner its replay
    // is incomplete rather than pretending it is whole.
    if (replay.bytes > REPLAY_BUDGET_BYTES) replay.truncated = true;
  };

  const bufferForReplay = (event: TurnEvent) => {
    if (!REPLAY_EVENT_TYPES.has(event.type)) return;
    // Koalescuj kolejne `text_delta` z tej samej ramki (main vs subagent) — replay
    // jednym deltą daje identyczny wynik w reducerze, a bufor nie rośnie z tokenami.
    if (event.type === 'text_delta') {
      const last = replay.events[replay.events.length - 1];
      if (
        last &&
        last.type === 'text_delta' &&
        Boolean(last.isSubagent) === Boolean(event.isSubagent) &&
        last.subagentTaskId === event.subagentTaskId
      ) {
        const before = sizeOf(last);
        last.text = String(last.text ?? '') + String(event.text ?? '');
        replay.bytes += sizeOf(last) - before;
        if (replay.bytes > REPLAY_BUDGET_BYTES) {
          degradeOldestToolResults();
          if (replay.bytes > REPLAY_BUDGET_BYTES) replay.truncated = true;
        }
        return;
      }
      // Kopia — kolejne koalescje mutują bufor, nie obiekt już wysłany na żywo.
      pushToReplay({ ...event });
      return;
    }
    pushToReplay(event);
  };

  // `onEvent` to transport callera; `emitter` zasila GET /api/chat/stream/:threadId.
  const emit = (event: TurnEvent) => {
    input.onEvent(event);
    emitter.emit('event', event);
    bufferForReplay(event);
  };
  // 0.1.69 Transagents: race-free correlation between the SDK's
  // `tool_use(runTransagent)` id and the dispatcher. The loop pushes the id when
  // it observes the tool_use event; the dispatcher (invoked from the MCP handler)
  // takes it. Queue + waiter handles either interleaving.
  const transagentToolUseQueue: string[] = [];
  const transagentWaiters: Array<(id: string) => void> = [];
  const pushTransagentToolUse = (id: string) => {
    const waiter = transagentWaiters.shift();
    if (waiter) waiter(id);
    else transagentToolUseQueue.push(id);
  };
  const takeTransagentToolUse = (): Promise<string> => {
    const queued = transagentToolUseQueue.shift();
    if (queued !== undefined) return Promise.resolve(queued);
    return new Promise<string>((resolve) => transagentWaiters.push(resolve));
  };

  let assistantBuf = '';
  let thinkingBuf = '';
  // 0.1.58: `answer` = treść OSTATNIEJ wiadomości assistant tury (finalne
  // podsumowanie po terminalnym evencie `result`), NIE konkatenacja wszystkich
  // bloków. `flushMainBuf` nadpisuje to każdym wypchniętym main-assistant
  // blokiem; po `result` zostaje wyłącznie końcowy. Pośrednie wpisy nadal lądują
  // w `chat_message` (źródło prawdy, dostępne przez GET /api/threads/:id).
  let lastAssistantText = '';
  const subagentBuffers = new Map<string, { text: string; thinking: string }>();
  let lastMainAssistantRowId: number | null = null;
  let lastToolResultRowId: number | null = null;
  let lastTurnUsage: UsageStats | null = null;

  /**
   * Background tasks STARTED minus COMPLETED, for this turn (0.2.50).
   *
   * The application has to keep this itself, because the contract gives no way
   * to recover it: `AdapterBackgroundHoldExpiredError` carries only `capMs` and
   * no task list, and a task killed by cap expiry or abort never receives a
   * `background_task_completed` at all. Whatever is still in this set when the
   * generator ends is exactly the work that was abandoned.
   *
   * Turn-scoped and in memory only — the DB rows are finalized separately by
   * `finalizeRunningBackgroundTasks`.
   */
  const hold = new Set<string>();

  /**
   * 0.2.109: the SECOND abandoned-work registry — subagent delegations STARTED
   * minus COMPLETED, for this turn.
   *
   * A live delegation keeps the run open after `result` exactly like a
   * background task, but it never appears in `result.backgroundTasks`. Counted
   * from the turn's EVENTS, never from `chat_subagent_task` rows: when the cap
   * expires those rows still say `running`, because the finalizer only closes
   * them in `finally`. The two registries are never summed; this one feeds only
   * the end-of-turn message, never the hold spinner's N.
   */
  const delegations = new Set<string>();

  /**
   * 0.2.109: between a `result` and the next main-model event — the turn is
   * parked. Whether that `result` was terminal is only known once the
   * generator is exhausted; if the model speaks again, it was not, and the
   * continuation gets its `turn_start` (see the loop).
   */
  let parked = false;

  /**
   * 0.2.109: a mid-turn `user_message` was forwarded in THIS iteration. The
   * client reducer answers it by opening a fresh assistant message under an id
   * the server never learns, so a continuation `turn_start` carrying the
   * iteration's original `assistantMessageId` would no longer be a no-op there:
   * agent-chat reads "a turn the thread already holds" and TEARS the live
   * stream down. Once a push landed, the continuation is not sent — the client
   * unparks on the main-model event itself (`nextParked`).
   */
  let pushedThisIteration = false;

  /**
   * The terminal error EVENT captured inside the loop (0.2.50).
   *
   * EVERY adapter error arrives this way. The contract is explicit that "the
   * iterator never throws (M01/M13)" — including the abort and timeout cases
   * that an earlier draft of this file assumed were thrown, and that the
   * `catch` below still handles defensively in case a future release changes
   * its mind. `terminalRuntimeError()` in the claude-code adapter yields
   * `AdapterTimeoutError`, `AdapterBackgroundHoldExpiredError` and
   * `AdapterAbortError` alike as `{ type: 'error', phase: 'runtime' }`.
   *
   * Recording rather than throwing on the spot keeps the generator draining to
   * exhaustion (so late `background_task_completed` events still land) and
   * funnels every turn failure — delivered or thrown — through one exit path.
   */
  let deliveredError: AgentTurnError | null = null;

  const getSubBuf = (taskId: string) => {
    let buf = subagentBuffers.get(taskId);
    if (!buf) {
      buf = { text: '', thinking: '' };
      subagentBuffers.set(taskId, buf);
    }
    return buf;
  };
  const flushSubBuf = (taskId: string) => {
    const buf = subagentBuffers.get(taskId);
    if (!buf) return;
    if (buf.text) {
      deps.chatService.addMessage(
        thread.id,
        'assistant',
        JSON.stringify({ text: buf.text }),
        null,
        null,
        taskId,
      );
      buf.text = '';
    }
    if (buf.thinking) {
      deps.chatService.addMessage(
        thread.id,
        'assistant',
        JSON.stringify({ text: buf.thinking, thinking: true }),
        null,
        null,
        taskId,
      );
      buf.thinking = '';
    }
  };
  const flushMainBuf = () => {
    if (assistantBuf) {
      const row = deps.chatService.addMessage(
        thread.id,
        'assistant',
        JSON.stringify({ text: assistantBuf }),
      );
      lastMainAssistantRowId = row.id;
      // 0.1.58: capture the last persisted main-assistant block; the final
      // flush (on `result`) leaves the turn's closing summary here.
      lastAssistantText = assistantBuf;
      assistantBuf = '';
    }
    if (thinkingBuf) {
      deps.chatService.addMessage(
        thread.id,
        'assistant',
        JSON.stringify({ text: thinkingBuf, thinking: true }),
      );
      thinkingBuf = '';
    }
  };

  /**
   * Registration lives INSIDE the try, and that placement is load-bearing.
   *
   * `finally` below is the only thing that removes this entry, so every
   * statement that can throw between the `set` and the `try` was a permanent
   * leak: the thread keeps an `activeAdapters` entry with no turn behind it, so
   * `POST /api/chat` answers 409 STREAM_IN_PROGRESS forever and
   * `hasInFlightTurn()` pins the whole `ProjectContext` against disposal — the
   * "wedged until the process restarts" state, reachable from any throw during
   * setup. Registering here makes the register/release pair span exactly one
   * try/finally.
   *
   * Still AFTER `emit` is defined — the out-of-band queue routes (`POST/DELETE
   * /api/chat/queue/...`) broadcast `queue_updated`/`queue_cleared` through it.
   */
  // Resolved by this turn's `finally`, below. `abortAllTurns` awaits it, so a
  // context dispose that aborts this turn waits for its last write before
  // closing the database.
  let markFinished: () => void = () => {};
  const finished = new Promise<void>((resolve) => {
    markFinished = resolve;
  });

  /**
   * 0.2.107: the library's idle clock ended the run (`AdapterIdleTimeoutError`).
   *
   * The Stop button's side effects, minus the HTTP request and minus
   * `adapter.abort()` — the run is already over. There is no
   * `POST /api/chat/abort` behind it, so it clears the queue itself and has no
   * response body to carry `clearedTexts`: the `queue_cleared` broadcast and
   * the terminal SSE `error` are the only channels to the user. Children go
   * too — a bubble cannot outlive its parent's turn. Called from exactly one
   * of the two mapping sites per turn (a delivered error is re-raised as an
   * `AgentTurnError` and passed through by the `catch`).
   */
  const idleTimeoutError = (err: AdapterIdleTimeoutError): AgentTurnError => {
    console.warn(
      `[chat] thread ${thread.id}: idle for ${err.idleTimeoutMs}ms with nothing outstanding — the library's idle clock ended the turn`,
    );
    try {
      const clearedTexts = deps.chatService.clearQueued(thread.id);
      if (clearedTexts.length > 0) emit({ type: 'queue_cleared', texts: clearedTexts });
    } catch (queueErr) {
      console.error('[chat] idle timeout: queue clear failed', queueErr);
    }
    abortChildTurns(deps.activeAdapters, deps.pendingInputs, thread.id, 'parent-idle');
    return new AgentTurnError(
      'IDLE_TIMEOUT',
      `Agent went idle for ${Math.round(err.idleTimeoutMs / 60_000)} min with nothing in flight — the turn was stopped`,
    );
  };

  /**
   * `AdapterTimeoutError`: the caller's own cap (`input.timeoutMs`, e.g. `ask`)
   * or, for everyone else, the 24 h backstop. Children go with the turn, like
   * on the idle clock — a bubble cannot outlive its parent's turn.
   */
  const timeoutError = (): AgentTurnError => {
    abortChildTurns(deps.activeAdapters, deps.pendingInputs, thread.id, 'parent-timeout');
    return new AgentTurnError(
      'TIMEOUT',
      input.timeoutMs != null
        ? `Agent took too long to respond (${Math.round(input.timeoutMs / 60_000)} min cap)`
        : BACKSTOP_TIMEOUT_MESSAGE,
    );
  };

  /**
   * `AdapterAbortError`: a human Stop — unless the abort came down a cascade
   * from a parent that ended on its own clock (`cascadeReason`), which keeps
   * that parent's code.
   */
  const abortedError = (): AgentTurnError => {
    switch (deps.activeAdapters.get(thread.id)?.cascadeReason) {
      case 'parent-idle':
        return new AgentTurnError('IDLE_TIMEOUT', 'Parent turn went idle — this turn was stopped with it');
      case 'parent-timeout':
        return new AgentTurnError('TIMEOUT', 'Parent turn timed out — this turn was stopped with it');
      case 'caller-abort':
        return new AgentTurnError('ABORTED', 'The calling turn was aborted — this delegated turn was stopped with it');
      default:
        return new AgentTurnError('ABORTED', 'Aborted by user');
    }
  };

  try {
    deps.activeAdapters.set(thread.id, {
      requestId,
      adapter,
      emitter,
      replay,
      finished,
      emit,
      // 0.1.69 Transagents: lets the abort cascade find this turn's children (when
      // this turn IS a child, parentThreadId is set from the row).
      parentThreadId: thread.parentThreadId,
      sessionId: thread.lastSessionId,
    });
    // 2.1.193 (M46 `tr4ndisp`): the caller's conscious abort reaches a delegated
    // turn through its signal — the delegated thread has no parent row the
    // cascade could follow, and may lie in another project's registry.
    if (input.abortSignal) {
      const callerSignal = input.abortSignal;
      const onCallerAbort = () => {
        const entry = deps.activeAdapters.get(thread.id);
        if (entry?.adapter !== adapter) return;
        // M05 `1nd7lrpy`: the reason goes to the entry before the abort.
        entry.cascadeReason = 'caller-abort';
        cancelPendingForRequest(deps.pendingInputs, requestId, deps.activeAdapters);
        adapter.abort();
      };
      if (callerSignal.aborted) onCallerAbort();
      else {
        callerSignal.addEventListener('abort', onCallerAbort, { once: true });
        turnAbort.signal.addEventListener(
          'abort',
          () => callerSignal.removeEventListener('abort', onCallerAbort),
          { once: true },
        );
      }
    }
    // M05 (`h0bp59vl`): the registry entry was added — the turn started. A child
    // thread announces nothing (the service checks). Never fatal to the turn.
    try {
      deps.chatService.announceTurnStarted(thread.id);
    } catch (announceErr) {
      console.error('[chat] announceTurnStarted failed', announceErr);
    }
    emit({ type: 'connected', requestId, threadId: thread.id });

    // 2.2.8 (M36 `m36bind01`): a thread whose row declares REQUIRED anchoring
    // (today only `patch`) takes no new turn while its artifact file is missing.
    // Refusal to START — thrown before the user row is written, so nothing of the
    // turn is persisted; the `catch` emits the one `error`, then `done`. Optional
    // anchoring (`plan`, `brief`) keeps turning without the artifact.
    {
      const missing = await missingRequiredArtifact(deps, ctx, thread);
      if (missing) throw artifactMissingError(thread.contextType, missing);
    }

    // M05 (`c82l2zuv`): a turn of a person appends the dispatch messages held
    // after the wake limit; its `human` row resets the wake counter.
    const agentPrompt = input.userMessagePersisted
      ? prompt
      : addTurnUserMessage(deps.chatService, thread.id, prompt, annotations, planMode, 'human');
    if (!thread.title) {
      const title = prompt.slice(0, 60) + (prompt.length > 60 ? '...' : '');
      deps.chatService.updateTitle(thread.id, title || '(annotations only)');
    }

    // 0.2.97 (M44 × M48): a read that feeds exactly one prompt block is skipped when the
    // thread's declared composition has no position for that block — today the brief
    // type's own composition, which carries neither the page nor the plan. Asked of the
    // composition rather than of a chrome flag, so a new type with its own composition
    // gets the right skips by declaring it.
    const carriesCurrentPage = compositionCarries(thread.contextType, 'current_page');
    const carriesCurrentPlan = compositionCarries(thread.contextType, 'current_plan');
    const carriesCurrentSkill = compositionCarries(thread.contextType, 'current_skill');

    // M21: dla brief context czytamy aktualny snapshot brief'u (frontmatter+body+hash)
    // i wkladamy do system promptu.
    // 2.2.8: gated on the row's `Wątek` column carrying `brief_path` — the row
    // names no servers any more (M44 `7q3ny9bb`).
    let briefSnapshot: Brief | null = null;
    if (ctx.threadArtifact === 'brief_path' && thread.briefPath) {
      try {
        briefSnapshot = await deps.briefService.getBrief(thread.briefPath, { full: true });
      } catch (err) {
        console.warn(`[chat] brief read failed for ${thread.briefPath}:`, (err as Error).message);
      }
    }

    // M23: patch threads keep the FULL spec-editing toolset plus `patch-tools` — their
    // job is to edit the spec. The snapshot read here feeds only the prompt's address +
    // frontmatter (2.1.4: never the body or hash — that is `get_patch`'s). `patch_path`
    // is set iff context_type='patch' (chat.ts invariant), so its presence IS the gate.
    let patchSnapshot: PatchDetail | null = null;
    if (thread.patchPath) {
      try {
        patchSnapshot = await deps.patchService.getPatch(thread.patchPath, { full: true });
      } catch (err) {
        console.warn(`[chat] patch read failed for ${thread.patchPath}:`, (err as Error).message);
      }
    }

    // Read the attached page from the root the user is viewing. `currentPageRootId`
    // comes from the `/space/$rootId/$` route. 0.2.101: when it is absent (older
    // clients) or unknown, `deps.pagesService` — the BASE root's service, picked
    // by the `builtin` flag in project-context — answers; there is no `'pages'`
    // literal to fall back to, because no identifier carries that role anymore.
    const currentPageService =
      (currentPageRootId ? deps.resolvePagesService?.(currentPageRootId) : undefined) ?? deps.pagesService;
    // 2.1.9 (M02 `cg80qj0e`): `<current_page>` is a page of a root of kind `pages`
    // only — an open file of another kind is not read for it (`kind` is unset on the
    // positional rigs' services, which are `pages`).
    const currentRootKind = currentPageService?.kind ?? PAGES_KIND;
    let currentPageBody: string | null = null;
    if (currentPageService && carriesCurrentPage && currentPage && currentRootKind === PAGES_KIND) {
      try {
        const page = await currentPageService.read(currentPage);
        currentPageBody = page.body;
      } catch {
        currentPageBody = null;
      }
    }

    // 0.1.127: stale-plan reminder pipeline removed along with `plan_id`/
    // `last_seen_plan_version` — plans no longer track a "last seen version"
    // per thread (see brief 0-1-126-to-0-1-127). `currentPlan` (shown in the
    // system prompt) is unrelated and stays.
    //
    // 2.2.8 (M36 `m36bind01`, the one vanish rule): a thread can point at a
    // plan_path whose file was moved or deleted. The reference stays and the
    // rows carrying `plan_path` declare OPTIONAL anchoring, so the turn runs on
    // without the plan (no `<current_plan>`) — hence the try/catch, mirroring
    // the brief/patch/current-page reads above, instead of letting
    // getByThread's NOT_FOUND fail the turn. Required anchoring was refused
    // before the user row (`missingRequiredArtifact`).
    // 2.1.9 (M52 `9zio901p`): an open file of the `skills` root → `<current_skill>`,
    // shadowed when the slug's registry winner is another source's skill.
    const currentSkill =
      carriesCurrentSkill && currentPage && currentRootKind === SKILLS_ROOT_KIND
        ? currentSkillOf(currentPage, (slug) => deps.skillRegistry.winnerOf(slug))
        : null;

    // 2.1.89 (L19 `Moduł wymaga`): a module the project's capability set does not
    // mount contributes no block — M10 no `<current_plan>`, M15 no writing style
    // as the turn's binding skill (M05 `9nf8klq0`: the style slot is empty).
    // Capabilities absent (rigs) = every module mounted.
    const turnMounts = (module: string) => !deps.capabilities || moduleMounted(deps.capabilities, module);
    let currentPlan: Plan | null = null;
    if (carriesCurrentPlan && turnMounts('M10')) {
      try {
        currentPlan = await deps.planService.getByThread(thread.id, { full: true });
      } catch (err) {
        console.warn(`[chat] plan read failed for thread ${thread.id}:`, (err as Error).message);
      }
    }

    /**
     * M37: per-context skill resolution — the resolver takes the context type itself
     * and unions the three sources (hardcoded contextual slugs from M05 dim 1, the
     * unconditional fan-out of plugin contextual skills, the active writing style).
     *
     * 0.2.36: it returns METADATA. `listing` becomes the `<available_skills>` block
     * and `bindingSkill` (2.1.121; before it, `writingStyle`) the single binding block — the two are separate
     * fields rather than one list to classify, so nothing here has to infer which
     * entry is binding from a `scope` marker. No skill CONTENT is loaded on this
     * path at all; the model fetches it through `skill-tools` if it wants it.
     */
    // 0.1.51: language directives travel the same path as writingStyle — NOT via
    // architectureConfig.
    const cfg = readConfig(deps.cwd);
    /**
     * 0.2.113: the session's config snapshot, on a RESUMED turn only. The `new-thread`
     * prompt inputs (name, languages, writing style) and the path scope are settled on
     * the turn that opened the session, and a resumed turn reuses them rather than
     * re-reading config: a changed writing style reaches the first turn of a NEW
     * thread, never the next turn of a running one. Before 0.2.113 this leaned on the
     * CLI ignoring a system prompt on resume; now nothing is left for it to ignore.
     * A snapshot from before 0.2.113 has no such half and the turn reads config.
     */
    const session = thread.lastSessionId
      ? parseSessionConfigSnapshot(deps.chatService.getInitialArchitectureConfig(thread.id))
      : null;
    const promptConfig = session?.promptConfig ?? captureThreadPromptConfig(cfg);
    // 2.1.121 (M37 `m37attach`): the resolver answers the turn's `bindingSkill`,
    // its source chosen by the row's `Wiążący skill` column; the skill it names is
    // already left out of `availableSkills`. It reaches the prompt as `<binding_skill>`.
    const { listing: availableSkills, bindingSkill } =
      deps.skillResolver.resolveForContext(thread.contextType, { writingStyle: turnMounts('M15') ? promptConfig.writingStyle : null });

    // 0.1.90 (M05): agent FS path scope, read per-turn (hot-reload, same as
    // conversationalLanguage). The resolver folds in the implicit base (each root
    // dir-if-outside-cwd) and normalizes everything to absolute, so the agent never
    // loses root access.
    // 0.1.130: scoping is now UNCONDITIONAL — the resolver always injects the implicit
    // artifact deny-set (plans/briefs/patches/entities/releases), so every turn is scoped
    // even when the user configured nothing. The library keeps `cwd` writable as its base
    // (deny > allow > cwd), so an empty user allow-list means "cwd writable, artifact dirs
    // denied" — the agent can still touch its own project, just never hand-edit artifacts.
    // 0.2.8 (A19): composed by the shared builder, so the AC-analysis turn gets the
    // identical deny-set from the identical code (it re-reads config itself — the extra
    // disk read is the price of a single source of truth).
    //
    // 0.2.113: computed ONCE per session. A resumed turn runs on the scope its session
    // opened with (`withSessionScope`), so neither a config edit nor a change of
    // `roots[]` moves it mid-session — a change of a locked field is refused on resume
    // instead (`checkResumeConfigLock`), and a change of `roots[]` waits for a new thread.
    const resolvedPathScope = withSessionScope(
      resolveAgentExecutionScope({ cwd: deps.cwd, roots: deps.roots, capabilities: deps.capabilities }),
      session,
    );
    /**
     * 2.1.128 (M05 `tpyeltwu`): the OTHER axis of the turn's posture — the group
     * policy the adapter gets, from the one shared builder, so no call-site gets
     * a local branch that could weaken it.
     *
     *  - `keepToolGroups`: the groups the row keeps (L15 `Grupy wbudowane`), minus
     *    `file-read`/`file-write`/`shell` when the project blocks direct file
     *    access. Every other library group — `orchestration`, `product-surface`,
     *    `mcp-resources`, `skills` and `product-files` included — is removed
     *    (`odebranie`) in the turn.
     *  - `planMode`: travels on its own, as the library's preset; it never enters
     *    `keepToolGroups`, so toggling it leaves the keep-list unchanged.
     *  - `subagentsExclusive`: `true` exactly when the row brings a subagent.
     *  - `restoredTools` (2.2.41, M05 `ucq47pqq`): the row's restorations
     *    (`przywrócenia`) read off its `Grupy wbudowane` field — no branch on the
     *    context type's name, no condition on plan mode or the file-access flag.
     *    They undo the file scope's hiding (`ukrycie`) only; whether one returns
     *    under a removal is the library's answer.
     */
    const toolPolicy = resolveAgentToolPolicy({
      cwd: deps.cwd,
      rowKeptGroups: rowKeptGroups(ctx),
      rowRestoredTools: rowRestoredTools(ctx),
      planMode,
      rowHasSubagent: ctx.subagent !== null,
    });
    const keptGroups = new Set<ToolGroup>(toolPolicy.keepToolGroups);
    /**
     * 2.1.128, 2.2.41 (M48 `kaasgyj8`, M05 `lr7b5blv`): the built-ins this turn
     * may call — the catalog the model actually holds: core plus the kept groups'
     * members, minus every removal (`odebranie`: outside `keepToolGroups`, the
     * plan preset), minus what the soft file scope hides (`ukrycie`), plus the
     * row's restorations (`przywrócenie`) of a kept, not removed group. The
     * prompt derives the same set from `keepToolGroups` + `planMode` +
     * `restoredTools` (below); the plugin-subagent surface reads it here, so a
     * contributed subagent keeps no built-in the turn itself cannot call.
     */
    const callableBuiltins = turnCallableBuiltins(toolPolicy);
    /**
     * 2.2.41 (M05 `6k0a2os9`, `25mntsy2`): whether the turn lacks a shell — read
     * off the catalog it actually holds, not off the removed groups alone. Under
     * the soft scope `shell` is hidden even where the row keeps it, and only a
     * restored `Bash` brings the shell back; with plan mode on the preset removes
     * the group, so no `Bash`. No `Bash` in the turn ⇒ no new background tasks.
     */
    const shellDenied = !callableBuiltins.includes('Bash');
    /**
     * The PROJECT-CONSTANT half, isolated: plan mode denies `file-write` +
     * `shell` but deliberately keeps reads, so keying the prompt and the
     * subagents on `shell` would tell a plan-mode turn that Read/Grep/Glob are
     * gone when they are not. Derived from the applied keep-list rather than
     * re-read from config, so the prompt cannot describe a posture the turn does
     * not actually run with.
     */
    const directFilesystemDenied = !keptGroups.has('file-read');

    // 0.1.69 Transagents: the dispatcher is turn-scoped, NOT execute-scoped. It is
    // itself stateless (two injected fields), but the correlation state it reaches —
    // `takeTransagentToolUse` above — belongs to the turn, and capturing
    // `input.model`/`input.architectureConfig` once keeps the child-turn posture
    // identical across every execute of this turn.
    /**
     * 2.2.8 (brief §3.2, M44 `317cwhlj`): what the turn's cell filter reads of the
     * turn — the facts of the four turn modifiers, the project's Capability Model
     * and its type's modes toward others. One object for the dispatcher below and
     * for every assembly of the turn's servers.
     */
    const turnMount: TurnMountContext = {
      parentThreadId: thread.parentThreadId ?? null,
      delegatedBy: thread.delegatedBy ?? null,
      capabilities: deps.capabilities,
      peerTurn,
      workflowStep: workflowStepPin !== null,
      // 2.2.18 (M72 `0n2vkgtm`): the node's `enableTransagent: false`, carried by the step pin.
      ...(workflowStepPin?.enableTransagent === false ? { workflowStepNoTransagent: true } : {}),
      planMode,
      ...(deps.projectId ? { projectId: deps.projectId } : {}),
      ...(deps.projectType ? { others: hostProjectTypeRegistry().get(deps.projectType)?.capabilities.others ?? {} } : {}),
    };
    // 2.2.8 (M43 `r7tzdg5b`): the turn's read tools declare `project` only where the
    // cell toward others passes presence evaluation. The decision of the `ask` source
    // rule (page reads); `spec-explore` takes its own, per half, below.
    const turnReadsOtherProjects = deps.crossProjectReader !== undefined && turnDeclaresReadProject(ctx, turnMount);
    // 2.2.18 (M45 `45ftkn3d`): `spec-explore` reads another project when `pages:read`
    // OR `entities:read` toward others passes presence evaluation, per half.
    const specExploreProjectReads =
      deps.crossProjectReader !== undefined ? turnSpecExploreProjectReads(ctx, turnMount) : { pages: false, entities: false };
    // 2.1.88: built only when the turn has `runTransagent` — 2.2.8: the same cell
    // decision `assembleTurnMcpServers` makes for `spawn_child_turn` (`threads:dispatch`).
    const transagentGate = turnCellGateFor(ctx, turnMount);
    // 2.2.8 (M77 `n9aokqj2`, brief §5.4): `runTransagent` declares `project` only
    // when `threads:dispatch` toward others passes presence evaluation.
    const transagentDeclaresProject = turnDeclaresTargetParam(ctx, turnMount, 'spawn_child_turn', 'project');
    const transagentDispatcher = turnOperationPresent(ctx, turnMount, 'spawn_child_turn')
      ? new TransagentDispatcher(deps, {
          model: input.model,
          architectureConfig: input.architectureConfig,
          takeToolUseId: takeTransagentToolUse,
          // 2.1.193 (M46 `tr4ndisp`): the delegated turn runs on the deps of the
          // project its thread lies in — this one, or the released target.
          runTurn: (turnDeps, childInput) => runAgentTurn(turnDeps, childInput),
          // 2.1.193: a conscious abort of this turn aborts the delegated one.
          abortSignal: turnAbort.signal,
          // A headless caller has nobody to answer its delegated turn's questions.
          callerHeadless: input.headless === true,
          // 2.1.199 (M05 `snotvxlk`, M46 `tr4ndisp`): the turn's effective plan
          // mode, fixed once above — not the live `chat_thread.plan_mode`.
          callerPlanMode: planMode,
          // 2.2.8 (M46 `tr4ndisp` step 1): levels 4 and 5 of the evaluation of
          // `threads:dispatch` toward another project — this turn's row and modifiers.
          callerAccess: { row: transagentGate.access.row, modifiers: transagentGate.access.modifiers },
        })
      : null;
    /**
     * Which of the mounted servers are a PLUGIN's own surface. Turn-scoped: plugin
     * activation cannot change mid-turn (a config change builds a whole new
     * `ProjectPluginHost`), so this is computed once and handed to every execute.
     */
    const pluginServerLayers = deps.pluginHost.pluginServerLayers?.();
    const pluginServerNames = pluginServerNamesFor(
      deps.pluginHost.listEntities().map((m) => m.type),
      pluginServerLayers,
    );
    // 2.1.78 (M44) — the subset from a project-local overlay, whose declared
    // `operationClass` the gate ignores.
    const overlayServerNames = overlayServerNamesFor(pluginServerLayers);

    /**
     * 0.2.50 — the `<tooling>` block's contents, DERIVED rather than described.
     *
     * The prompt used to carry a hand-written inventory: one line per entity type
     * from its `mcpToolsLine`, plus three hardcoded literals. It drifted, in both
     * directions at once. `page-tools` appeared nowhere in it while a neighbouring
     * block instructed the agent to call `create_page` / `update_sections`; the
     * brief frame advertised `get_release` / `get_release_diff` / `list_releases`,
     * none of which are the names of the five tools that server actually exposes.
     * Neither could be caught by a test, because there was nothing to compare the
     * list against.
     *
     * Now there is. The same `buildMcpEntries()` that mounts the servers for the
     * turn is run through the same profile gate (`assembleTurnMcpServers`), and the
     * surviving handles are read for their DECLARED tool names. A server the
     * profile empties out is dropped by the gate and never named; a server built
     * against the pre-0.2.13 contract, which declares no `tools`, renders as its
     * bare name — "I cannot enumerate this", which is a true statement, rather
     * than an invented list, which is not.
     */
    const hostCellRecords = hostOperationCells();
    const mcpInventory = buildMcpEntries().map(
      ({ name, server }) => ({
        name,
        tools: server.tools?.map((t) => t.name),
        // Carried for classification, not for rendering: `<tooling>` draws no
        // line between host and plugin servers, but the plan-mode list must,
        // since a catalog row only speaks for the surface it was declared on.
        plugin: pluginServerNames.has(name),
        // 2.1.79 (M44/M48) — the server's layer, as the filter sees it.
        overlay: overlayServerNames.has(name),
        // 2.2.8 (brief §3.2) — each tool's cell from the filter's own
        // `turnToolCell` (a plugin tool's `entities:<action>`), so the plan-mode
        // list reads the cell the filter admitted the tool by.
        toolCells: Object.fromEntries(
          (server.tools ?? []).flatMap((t) => {
            const overlay = overlayServerNames.has(name);
            const cell = turnToolCell(
              t,
              { server: name, plugin: overlay || pluginServerNames.has(name), overlay },
              hostCellRecords,
            );
            return cell ? [[t.name, cell]] : [];
          }),
        ),
      }),
    );
    /**
     * 2.2.33 (M45 `hmz4m74c`, `fzhla3cc`; M44 `3f5ej79s`) — the same cells, keyed by the
     * qualified `mcp__<server>__<tool>` a subagent definition names. The subagent
     * sanitizer reads its "mutating" verdict off this lookup and nothing else:
     * `undefined` is a tool with no cell (a host tool without a record, a record without
     * `przedmiot`/`dzialanie`, or a tool this turn did not mount) and is dropped. The
     * key is only the address; no consumer reads a verb out of it.
     */
    const turnToolCells = new Map<string, ToolCell>(
      mcpInventory.flatMap((entry) =>
        Object.entries(entry.toolCells).map(([tool, cell]) => [`mcp__${entry.name}__${tool}`, cell] as const),
      ),
    );
    const turnToolCellLookup = (qualified: string): ToolCell | undefined => turnToolCells.get(qualified);

    const systemPrompt = buildSystemPrompt({
      host: deps.pluginHost,
      projectName: promptConfig.name,
      cwd: deps.cwd,
      roots: deps.roots,
      codeRoots: deps.codeRoots ?? [],
      ...(deps.configRoots ? { configRoots: deps.configRoots } : {}),
      // 0.2.50: `briefsDir`/`patchesDir` no longer travel here. They were rendered into
      // the (since removed) `<project roots>` attr as `briefs=…;patches=…` for a "full spatial map",
      // which made that attribute self-contradicting: neither is a root, passing either
      // id to page-tools answers ROOT_NOT_FOUND, and `<agent_path_scope>` names the same
      // two dirs as ALWAYS DISALLOWED. They keep the one home where they mean something.
      currentPagePath: currentPage,
      // rootId of the service the page was actually read from (viewed root, or the
      // 'pages' fallback) — rendered into the `<current_page root="…">` context.
      currentPageRootId: currentPageService?.rootId,
      currentPageRootKind: currentRootKind,
      currentPageBody,
      currentSkill,
      skillsRootHasFiles: deps.skillsRootHasFiles?.() ?? false,
      ...(deps.hasEntities === false ? { entities: false } : {}),
      // 2.1.89 (M48 `j9sxaiqy`): without `pages`, no `<discovery_and_impact>` in
      // any composition; 2.1.176 (M06): no `<sections_and_anchors>`.
      ...(deps.capabilities && !deps.capabilities.has('pages') ? { pages: false } : {}),
      ...(deps.projectType ? { projectType: deps.projectType } : {}),
      annotations,
      planMode,
      // 2.1.128 (M48 `kaasgyj8`): with `planMode`, decides the `<builtin>` line and
      // plan mode's "Available" line — the turn's callable built-ins.
      keepToolGroups: toolPolicy.keepToolGroups,
      // 2.2.41 (M05 `ucq47pqq`): the row's restorations, so the prompt's
      // callable built-ins are the catalog the turn holds (restored `Bash` included).
      restoredTools: toolPolicy.restoredTools,
      currentPlan,
      // 0.2.50: replaces the `planToolsAvailable` / `c4sToolsAvailable` flag pair. Those
      // mirrored the registry's MCP set by hand so the prompt could "match what is
      // actually mounted"; this IS what is actually mounted, so there is nothing left to
      // mirror. `<workspace_projects>` gates itself on `c4s-tools` appearing here.
      mcpInventory,
      // 0.1.58: peer-discovery block. Gated on `c4s-tools` being in this turn's
      // mount; skip the disk reads when it is absent (the block is gated out anyway).
      // 2.2.8 (M31 `qtqqqwfp`, brief §5.3): only the peers toward which the turn has
      // some cell (levels 1, 2, 4, 5); none of them ⇒ no block.
      workspaceProjects: mcpInventory.some((s) => s.name === 'c4s-tools')
        ? connectedPeers(deps.listWorkspacePeers?.() ?? [], turnProjectCells(ctx, turnMount, cfg.access))
        : [],
      workspaceName: deps.workspaceName,
      // 2.2.8 (M55 `0mkhmlts`): `<remote_runs>` needs ≥ 1 runner-host record AND the
      // turn's cell `remote-runs:dispatch`, read from this turn's mount (`mcpInventory`,
      // the same set the turn is given); the records are counted only with that cell.
      runnerHostCount: turnHasCell(mcpInventory, 'remote-runs', 'dispatch') ? (deps.runnerHosts?.().length ?? 0) : 0,
      bindingSkill,
      // 0.2.36: the prompt is now the ONLY carrier of the fact that skills exist —
      // `adapter.execute` is handed no `skills` field below.
      availableSkills,
      // M05 m05ctxreg dim 6 (0.2.19): domain rules of this interaction type, owned by
      // the genre's module and rendered verbatim as <interaction_context type="…">.
      // 2.1.122 (M65 `rcs4dsha`): a `brief_implementation` thread has one body for every node, nothing filled from its pin.
      // 2.1.167 (M11 `yc1hokya`): `cross-project-read` adds the source rule to the `ask` body.
      interactionRules: interactionRulesForTurn(thread.contextType, {
        readsOtherProjects: turnReadsOtherProjects,
      }),
      // 2.1.89 (M01 `kt5gesnm`): `<spec_language>` goes away with the `language`
      // key — a project without `pages` has no spec language.
      specLanguage: !deps.capabilities || deps.capabilities.has('pages') ? (promptConfig.language ?? undefined) : undefined,
      conversationalLanguage: promptConfig.conversationalLanguage ?? undefined,
      // 0.1.90 soft layer: config-level lists drive the <agent_path_scope> block's
      // ALLOWED/DISALLOWED lines (rendered from the raw config lists). 0.1.130: the block
      // is always emitted because `artifactDenyDirs` is always non-empty — it carries the
      // absolute artifact deny-set for the unconditional ALWAYS-DISALLOWED line.
      //
      // Passed for every context type, and rendered only where the thread's composition
      // has a position for the block: the `codebase_chat` composition deliberately does
      // not (see `system-prompt/compositions/codebase-chat.ts` for why).
      agentPathScope: {
        allowedPaths: resolvedPathScope.userAllowedPaths,
        disallowedPaths: resolvedPathScope.userDisallowedPaths,
        artifactDenyDirs: resolvedPathScope.artifactDenyDirs,
        // 0.2.13 item 28: the soft half of the page write block. The hard half is
        // `claude_sandbox.filesystem.denyWrite`, further down in the same scope object.
        pageRootDirs: resolvedPathScope.pageRootDirs,
      },
      /**
       * 0.2.53: the NEGATION of the config flag — the field names what is taken
       * away, the prompt names what the model has. Keyed on the `file-read` group
       * rather than re-reading config, so the prompt can never describe a posture
       * different from the one the turn's `keepToolGroups` above actually applies.
       */
      agentFilesystemAccess: { enabled: !directFilesystemDenied },
      contextType: thread.contextType,
      brief: briefSnapshot,
      patch: patchSnapshot,
    });

    // claude-code CLI po resumeSessionId ignoruje kolejne systemPrompty —
    // wiążący dla audytu jest tylko pierwszy. UPDATE idempotentny (no-op na 2.+ turze).
    // 0.2.111 (M46): zapis tylko na turze, ktora NIE wznawia sesji. Wiersz kontynuacji
    // banki startuje z przepisanym `last_session_id` i pustym promptem — zapis tutaj
    // twierdzilby cos, czego agent nie widzial; prompt sesji zostaje na wierszu, ktory ja zalozyl.
    if (!thread.lastSessionId) deps.chatService.setInitialSystemPrompt(thread.id, systemPrompt);

    // M05 session-lock: snapshot { model, architectureConfig } pierwszej tury — punkt
    // odniesienia dla guarda RESUME_CONFIG_LOCKED w routes. Idempotentny (no-op na 2.+ turze).
    // 0.1.62: `custom_env` jest wyłączane ze snapshotu — niesie odszyfrowany ANTHROPIC_API_KEY,
    // który nie może trafić do plaintextowego `db.sqlite` (to obeszłoby szyfrowanie at-rest);
    // nie jest też polem RESUME_CONFIG_LOCKED, więc snapshot go nie potrzebuje.
    // 0.2.8 (C15): the FS path scope joins the snapshot. The library declares
    // `allowedPaths`/`disallowedPaths` resume-immutable and `findResumeViolations` already
    // checks them — it just never fired, because a field absent from the snapshot counts as
    // "not changed". Normalized (deduped + sorted) on the way in, because the library
    // compares by JSON.stringify and a mere reorder must not read as a change.
    //
    // 0.2.8: the snapshot is written WITH the session id, not before `adapter.execute`.
    // The guard only engages once `lastSessionId` is set, so a snapshot persisted by a turn
    // that died before producing a session (adapter init error, timeout, abort) would become
    // a permanent reference point for a session it never created: the next turn is waved
    // through (still no session), creates the session under the CURRENT config, and every
    // turn after that is compared against the stale snapshot — an unresumable thread. The
    // write stays idempotent (`… WHERE initial_architecture_config_json IS NULL`), so it
    // still records the config of the turn that actually opened the session.
    const { custom_env: _customEnv, ...snapshotArchitectureConfig } = input.architectureConfig;
    const recordSession = (sessionId: string): void => {
      const live = deps.activeAdapters.get(thread.id);
      if (live && live.requestId === requestId) live.sessionId = sessionId;
      deps.chatService.recordSession(thread.id, sessionId, {
        model: input.model,
        architectureConfig: snapshotArchitectureConfig,
        allowedPaths: normalizeResumePathScope(resolvedPathScope.allowedPaths),
        disallowedPaths: normalizeResumePathScope(resolvedPathScope.disallowedPaths),
        /**
         * 2.1.128 (M05 `tpyeltwu`, `z9g82hug`): the CONFIG FIELD, deliberately —
         * and none of the group-policy fields the adapter gets. Neither
         * `keepToolGroups` nor `planMode` (nor `subagentsExclusive`) is recorded.
         *
         * `planMode` is a per-turn switch and must stay one: recording it would
         * make every mid-thread Plan Mode flip a `409 RESUME_CONFIG_LOCKED`.
         * `keepToolGroups` follows from the thread's row and this flag, so the flag
         * is the one thing locked for a thread's lifetime — the resume guard compares
         * it and stops a turn that would run with a different group policy.
         */
        disableDirectFilesystemAccess: cfg.agent.disableDirectFilesystemAccess,
        /**
         * 0.2.113: the config half of the snapshot — the DECLARED values of every
         * resume-locked field (what a resume is compared on), the `new-thread` prompt
         * inputs a resumed turn reuses, and the page-root write block, so the whole
         * resolved scope can be replayed verbatim (see `session-config.ts`).
         */
        lockedConfig: captureLockedConfig(cfg),
        promptConfig,
        pageRootDirs: resolvedPathScope.pageRootDirs,
      });
    };

    /**
     * MOUNTING IS LOUD — the two guards that make a failed mount fatal.
     *
     * Everything below the SDK boundary is silent by construction:
     * `connectSdkMcpServer` does `t.connect(r).catch(o => debugLog(o))` and then
     * advertises the server regardless, so a rejected `connect()` produces a
     * tool the model can call and can never reach. The observable result is a
     * `tool_result` with no output, in the same second as the `tool_use`, with
     * the handler never entered. There is no "advertised but broken" state worth
     * keeping: a server we cannot guarantee is reachable must abort the turn.
     *
     * Since the SDK reports nothing, the failure is caught from both sides:
     *
     * 1. `assertFreshMount` — BEFORE the mount, refuse to hand the adapter an
     *    instance already mounted in this turn. Re-mounting a live instance IS
     *    the 'Already connected to a transport' rejection, and rebuilding per
     *    execute means a repeat can only be a memoizing factory. Prevention,
     *    and the only guard that can act before damage is done.
     * 2. `assertMountedServerWasReachable` — check the binding the SDK would not
     *    report on. `Protocol` exposes `get transport()`, so "advertised but
     *    unbound" is directly observable rather than inferred.
     *
     * The second one is deliberately NOT a probe at a fixed moment. sdk-type
     * servers connect lazily and are ALL unbound again after `Query.cleanup()`,
     * so "unbound" is a normal state both before the first call and after the
     * last one — probing at query start (or trusting a bare snapshot at the end)
     * turns healthy turns into fatal errors. It runs on evidence instead: an MCP
     * call that came back with no output at all, judged against whether that
     * server was ever seen bound during this query.
     *
     * Both throw from inside the turn's `try`, so the catch maps them to
     * `AgentTurnError('AGENT_ERROR')` and `emit`s an `error` event — visible on
     * the live stream, in the replay buffer for a re-joining client, and as a
     * non-2xx for headless callers.
     */
    const mountedInstances = new Set<object>();

    /** The live `McpServer` behind an adapter config, if it carries one. */
    const instanceOf = (config: McpServerConfig): object | null => {
      const candidate = (config as { instance?: unknown }).instance;
      return typeof candidate === 'object' && candidate !== null ? candidate : null;
    };

    const assertFreshMount = (servers: Record<string, McpServerConfig>): void => {
      for (const [name, config] of Object.entries(servers)) {
        const instance = instanceOf(config);
        if (!instance) continue;
        if (mountedInstances.has(instance)) {
          throw new Error(
            `MCP mount failed: server "${name}" was rebuilt as the SAME instance already mounted ` +
              `in this turn. An McpServer binds to exactly one transport, so mounting it twice ` +
              `leaves tool calls with no result at all. Its factory must return a fresh server ` +
              `per call.`,
          );
        }
        mountedInstances.add(instance);
      }
    };

    /**
     * Which servers have been SEEN bound at least once during this query.
     *
     * This set is what keeps the check honest against the SDK's own teardown.
     * `Query.cleanup()` closes every sdk transport and clears its map, and
     * `Protocol._onclose` nulls the binding — so once a query ends, EVERY
     * instance reads as unbound. Events can still be draining out of the
     * adapter at that point, so a late `tool_result` would otherwise look
     * exactly like a total mount failure and kill a turn that had already
     * succeeded. A server that was reachable earlier is not a failed mount,
     * whatever its binding says afterwards.
     */
    const everBound = new Set<string>();

    /** Records currently-live bindings. Cheap: a handful of servers. */
    const sampleBindings = (servers: Record<string, McpServerConfig>): void => {
      for (const [name, config] of Object.entries(servers)) {
        const instance = instanceOf(config);
        if (instance && (instance as { server?: { transport?: unknown } }).server?.transport != null) {
          everBound.add(name);
        }
      }
    };

    /**
     * An MCP call came back with nothing. Was its server ever actually mounted?
     *
     * Scoped to the ONE server the call named — an empty result from
     * `brief-tools` says nothing about `release-tools`, and blaming a bystander
     * was how this failure stayed unreadable in the first place. The report then
     * says whether that server alone went dark or the whole advertised set did,
     * which is the property that makes the two production signatures tell
     * themselves apart from the outside.
     *
     * Known limit: an instance shared with a CONCURRENT turn still reads as
     * bound here, because the binding it carries is the other turn's. That case
     * is caught before it happens — by `assertFreshMount` within a turn, and by
     * the host refusing a repeat instance within a composition — not here.
     */
    const assertMountedServerWasReachable = (
      servers: Record<string, McpServerConfig>,
      serverName: string,
      toolName: string,
    ): void => {
      // Reachable at some point in this query ⇒ not a mount failure. Whatever
      // emptied this particular result, it was not "advertised but unbound".
      if (everBound.has(serverName)) return;
      const config = servers[serverName];
      const instance = config ? instanceOf(config) : null;
      // Not one of ours (no live instance) — nothing to assert about.
      if (!instance) return;
      if ((instance as { server?: { transport?: unknown } }).server?.transport != null) return;

      const advertised = Object.entries(servers)
        .filter(([, c]) => instanceOf(c) != null)
        .map(([n]) => n);
      const live = advertised.filter((n) => everBound.has(n));
      const allDark = live.length === 0;
      throw new Error(
        allDark
          ? `MCP mount failed: the whole mounted set is dark — none of the ${advertised.length} ` +
            `advertised server(s) (${advertised.join(', ')}) ever bound to a transport. ` +
            `\`${toolName}\` returned no result at all, and every other MCP tool this turn ` +
            `would do the same.`
          : `MCP mount failed: server "${serverName}" is advertised but never bound to a ` +
            `transport, while ${live.length} other server(s) mounted cleanly (${live.join(', ')}). ` +
            `\`${toolName}\` returned no result at all; the rest of the tool surface is healthy.`,
      );
    };

    /**
     * ONE `McpServer` SET PER `adapter.execute` — NOT per turn.
     *
     * An MCP `McpServer` binds to exactly one transport: `Protocol.connect`
     * (@modelcontextprotocol/sdk 1.29.0) throws `'Already connected to a
     * transport'` while a binding is live, and `_onclose` both nulls the binding
     * and aborts every in-flight request handler. So an instance shared by two SDK
     * queries is a dead instance for at least one of them.
     *
     * The failure is SILENT: the Claude Agent SDK's `connectSdkMcpServer` swallows
     * the `connect()` rejection into a debug log and still advertises the server, so
     * the symptom is tool calls that complete with no `tool_result` at all — every
     * whitelisted server at once, terminal for the rest of the turn.
     *
     * `consume()` below runs once for the initial prompt AND once per iteration of
     * the merged-dispatch drain loop, so "per turn" and "per query" stopped
     * coinciding the moment that loop landed. Rebuilding is cheap — every server is
     * already registered as a zero-arg factory (`project-context.ts`) and the whole
     * set measures ~6 ms — and `RuntimeExecuteParams.mcpServers` takes only concrete
     * configs carrying a live instance, so freshness has to be arranged here.
     *
     * Nothing is disposed on the way out. The SDK closes the transports it opened,
     * an `McpServer` holds no OS resource, and closing a set ourselves would abort
     * handlers of a query that may still be live (the M05 held-result path, a
     * transagent child running inside a blocked parent handler) — i.e. reproduce
     * this very bug from the other side.
     */
    const buildMcpServersForExecute = (): Record<string, McpServerConfig> => {
      /**
       * ONE assembly, producing the final map. There is deliberately no second
       * place where a server can enter it: `buildMcpEntries` is the only
       * producer, and it is shared with the prompt's `<tooling>` inventory
       * (built ~250 lines above, before the system prompt) so the set the model
       * is TOLD about and the set it is GIVEN cannot describe different things.
       */
      const gated = buildMcpEntries();

      const mcpServers: Record<string, McpServerConfig> = Object.fromEntries(
        // 0.2.2: `McpServerFactory.config` is deliberately `unknown` — the host
        // only forwards it. THIS is the adapter boundary where it is re-widened to
        // the vendor's config type, and the only place in the host that needs to.
        gated.map(({ name, server }) => [name, server.config as McpServerConfig] as const),
      );
      assertFreshMount(mcpServers);
      return mcpServers;
    };

    /**
     * 0.2.50 — the SERVER-BUILDING half of the old `buildMcpServersForExecute`,
     * split out so it has two callers instead of one.
     *
     * A `function` declaration rather than a `const` arrow, deliberately: it is
     * hoisted, so the `<tooling>` inventory can call it up where the system
     * prompt is assembled without moving a hundred and fifty lines of server
     * construction up there with it.
     *
     * Calling it twice per turn is safe and is the point. Each call builds FRESH
     * handles — `ProjectPluginHost.buildMcpServers` keeps its `seenHandles` /
     * `seenInstances` dedup sets local to one invocation, so a second call is
     * not a repeat instance — and an `McpServer` that is never mounted holds no
     * OS resource and is simply collected. Only the per-query call's map reaches
     * `assertFreshMount`; the inventory call's handles are read for their
     * declared `tools` and discarded.
     */
    function buildMcpEntries(): TurnServerEntry[] {
      /**
       * 2.1.88 (M44 `3f5ej79s`, `7q3ny9bb`) — the handler's own servers, BY NAME.
       * Which of them a turn mounts is not decided here: `assembleTurnMcpServers`
       * keeps a server only when one of its tools passes the turn's cell filter
       * (2.2.8, brief §3.2); the engine's `workflow-tools` only with the pin. A builder returning `null` mounts
       * nothing — the artifact servers close over the thread's anchor and exist
       * only when it is set (`brief_path` / `patch_path`).
       */
      const handlerServers: Record<string, () => McpServerFactory | null> = {
        'plan-tools': () =>
          buildPlanToolsServer({
            threadId: thread.id,
            planService: deps.planService,
            pageVersions: deps.pageVersions,
          }, deps.projectId ?? null),
        // 2.1.151 (M21 `01ytpznn`, M74 `t6h0l0p3`): every `codebase_chat` thread, with a
        // brief or without one — without one, the first `update_brief` with `title` founds it.
        'brief-tools': () =>
          buildBriefToolsServer({
            threadId: thread.id,
            briefPath: thread.briefPath ?? null,
            briefService: deps.briefService,
          }, deps.projectId ?? null),
        // M23 `patch-tools`: `get_patch`, `mark_patch_applied` and (2.2.47) `mark_patch_rejected`,
        // closed over the thread's `patch_path`.
        'patch-tools': () =>
          thread.patchPath
            ? buildPatchToolsServer({
                threadId: thread.id,
                patchPath: thread.patchPath,
                patchService: deps.patchService,
              }, deps.projectId ?? null)
            : null,
        // M11 `c4s-tools`: the consultation server; closes over `deps.workspaceName`
        // so `ask` defaults to the caller's workspace.
        // 2.2.8 (M11 `c9fiknse`, brief §5.5): `ask` evaluates `consultations:dispatch`
        // toward the peer first (`ACCESS_DENIED`), with this turn's row and modifiers.
        'c4s-tools': () => {
          const admit = deps.crossProjectReader?.admitConsultation;
          return buildC4sToolsServer(
            deps.workspaceName,
            admit
              ? {
                  admitConsultation: (project, outsideWorkspace) =>
                    admit(
                      project,
                      { row: transagentGate.access.row, modifiers: transagentGate.access.modifiers },
                      { outsideWorkspace },
                    ),
                }
              : {},
          );
        },
        /**
         * 0.1.69 transagent-tools. The dispatcher is turn-scoped and null when the
         * row does not name the server or its owner's condition (top-level only)
         * fails; only the SERVER is rebuilt here.
         */
        [TRANSAGENT_TOOLS_SERVER]: () =>
          transagentDispatcher
            ? buildTransagentToolsServer({
                parentThreadId: thread.id,
                dispatcher: transagentDispatcher,
                // 2.1.18 (M23/M44) — the orchestrator's `list_patches` rides this server.
                patches: deps.patchService,
                // 2.1.121 (M46 `qq84x14h`): without `pages` the server leaves `list_patches`
                // and `list_plans` out. 2.1.151: `list_briefs` rides `brief-tools`.
                hasPages: deps.capabilities ? deps.capabilities.has('pages') : true,
                // 2.1.176 (M10 `sr593wes`): `list_plans` follows `plans` too.
                hasPlans: deps.capabilities ? deps.capabilities.has('plans') : true,
                // 2.1.18 (M10/M44) — and M10's `list_plans`, the plan set a banka's `planPath` comes from.
                plans: deps.planService,
                projectId: deps.projectId ?? null,
                // 2.2.8 (M77 `n9aokqj2`, brief §5.4): `project` is declared only when
                // `threads:dispatch` toward others passes presence evaluation (M46
                // `tr4ndisp`: the delegation into another project is an active path);
                // `contextType` is the enum of the values open to delegation here.
                crossProjectTransagent: transagentDeclaresProject,
                contextTypes: admittedTransagentContextTypes(deps.contextTypes),
              })
            : null,
        // 2.1.9 (M52 `hdkx97wq`) spec-skill-tools: `update_skill_file`, for a value whose row names it.
        [SPEC_SKILL_TOOLS_SERVER]: () => (deps.specSkillTools ? deps.specSkillTools.build() : null),
        // 2.1.64 (M55 `7bo43wak`) run-tools: its tools pass the cell filter (`remote-runs:dispatch`
        // minus the turn modifiers; `get_run` as the companion). 2.2.8 (brief §10.1): `run_remote`
        // evaluates `workflow` / `projectId` toward their projects first (`ACCESS_DENIED`), with
        // this turn's row and modifiers.
        [RUN_TOOLS_SERVER]: () => {
          if (!deps.runTools) return null;
          const admitOperationCall = deps.crossProjectReader?.admitOperationCall;
          return deps.runTools.build(
            thread.id,
            admitOperationCall
              ? {
                  admitCall: (args) =>
                    admitOperationCall('run_remote', args, {
                      row: transagentGate.access.row,
                      modifiers: transagentGate.access.modifiers,
                    }),
                }
              : {},
          );
        },
        // 2.2.20 (M62 `hi30kf0r`, `m62ctxreg`) code-tools: outside the pool, no subject gate of its
        // own — the factory exists exactly when a root of kind `sources` exists (no root ⇒ no
        // server); the turn mounts it by its cells (`sources:read` / `releases:read`).
        [CODE_TOOLS_SERVER]: () => (deps.codeTools ? deps.codeTools.build() : null),
        // 2.2.20 (M70 `eaej3gkh`, `bl2pozns`) workflow-description-tools: outside the pool, no
        // subject gate of its own — the factory exists exactly when a root of kind `workflow`
        // exists (no root ⇒ no server); the turn mounts it by its cells (`workflow:read` / `workflow:write`).
        [WORKFLOW_DESCRIPTION_TOOLS_SERVER]: () =>
          deps.workflowDescriptionTools ? deps.workflowDescriptionTools.build() : null,
        // 2.1.103 (M65 `pj3hrslu`) implementation-tools: only on a `brief_implementation` workflow
        // sub-thread (2.1.115), with the whole set whatever the node (2.1.122, M65 `1zgve19j`);
        // only where the model admits brief implementation (`sources` + `commands` + `briefs`,
        // admitsBriefImplementation — its owner's condition). A `code_reader` thread never has it —
        // the reading nodes of the run (planner, verifier, reviewer) are `code_reader` threads.
        [IMPLEMENTATION_TOOLS_SERVER]: () =>
          deps.implementationTools && roleStepPin
            ? deps.implementationTools.build({ threadId: thread.id, pin: roleStepPin, signal: turnAbort.signal })
            : null,
        // M66 (`8icfbtzp`) workflow-tools: on every thread with `workflow_step_pin` (its
        // owner's only condition), in every value — from the pin, not from the row (2.1.176).
        [WORKFLOW_TOOLS_SERVER]: () =>
          deps.workflowTools && workflowStepPin
            ? deps.workflowTools.build({ threadId: thread.id, pin: workflowStepPin })
            : null,
        // 2.1.193 (M66 `8icfbtzp`) dispatch-tools: top-level, undelegated (no project-type gate
        // since 2.2.8 — its owner's condition), for a value whose row names it; the thread is the dispatcher.
        // 2.2.8 (M66 `drq85i8v`, brief §10.2): every call evaluates its target parameters first
        // (`workflowProject`, a foreign `project`) with this turn's row and modifiers —
        // `ACCESS_DENIED` before the admissibility step and the dispatcher check.
        [DISPATCH_TOOLS_SERVER]: () => {
          if (!deps.dispatchTools) return null;
          const admitOperationCall = deps.crossProjectReader?.admitOperationCall;
          return deps.dispatchTools.build(
            thread.id,
            planMode,
            admitOperationCall
              ? {
                  admitCall: (operation, args) =>
                    admitOperationCall(operation, args, {
                      row: transagentGate.access.row,
                      modifiers: transagentGate.access.modifiers,
                    }),
                }
              : {},
          );
        },
        // 0.2.13 workspace-tools — base set. Absent only in hand-rolled rigs without a workspace.
        // 2.2.8 (M31 `2y6f9py8`, brief §5.3): in this channel every project carries
        // `cells`, the turn's cells toward it over the relation as it is at the call.
        'workspace-tools': () => {
          const list = deps.listWorkspaceProjects;
          if (!list) return null;
          return buildWorkspaceToolsServer(() =>
            withTurnCells(list(), turnProjectCells(ctx, turnMount, readConfig(deps.cwd).access)),
          );
        },
        // 0.2.36 skill-tools — base set: the only channel to a skill's content, so every value has it.
        'skill-tools': () => buildSkillToolsServer(deps.skillRegistry, deps.projectId ?? null),
      };

      /**
       * The pool (`buildMcpServers`, `strict`: this is the mount, where a repeat
       * instance is fatal) minus the names a handler server owns; 2.2.8: every
       * tool, pool and handler alike, goes through the turn's cell filter (the
       * row's cells, `except`, the turn modifiers, the companions) inside the same call.
       */
      return assembleTurnMcpServers({
        row: ctx,
        turn: turnMount,
        buildPool: (include) => deps.pluginHost.buildMcpServers({ strict: true, include }),
        handlerServers,
        pluginServerNames,
        overlayServerNames,
      });
    }

    // M05 queue: streaming-input keeps the SDK input channel open across turns so
    // queued messages can be pushed into the LIVE turn (`adapter.pushMessage`).
    // Opt-in per architecture capability; one-shot path unchanged for the rest.
    const streamingInput = architectureCapabilities('claude-code').midTurnPush;
    // 0.1.103: request HARD (OS-syscall) enforcement so agent-adapters' probePathScope()
    // can return strength:'hard' on hosts with bubblewrap/seatbelt — previously only the
    // soft (prompt + SDK deny-list) layer was ever requested. Built as a copy, not a
    // mutation of input.architectureConfig: that object is also read above for the
    // session-lock snapshot and passed into TransagentDispatcher for child turns, each of
    // which recomputes its own scope independently via its own runAgentTurn recursion.
    // 0.1.130: unconditional — the artifact deny-set is always present in
    // resolvedPathScope.disallowedPaths, so the sandbox is built every turn. `allowWrite`
    // may be empty (no user allow-list, roots inside cwd); the library keeps `cwd`
    // writable as its base, so empty allowWrite means "cwd writable, artifact dirs denied".
    /**
     * 0.2.50 — background tasks are switched OFF where there is nowhere to show
     * a hold.
     *
     * `ask` is headless: `POST /api/threads/:id/ask` blocks the HTTP request
     * until the turn ends and has no UI in which to render a spinner. A child
     * thread is switched off because `runTransagent` must stay blocking and
     * terminal — detach mode is deliberately absent in v1, and without this
     * flag a bubble's `result` could carry `backgroundTasks` and break that
     * decision as a side effect of a library upgrade.
     *
     * 0.2.109: this blocks ONE of the two reasons a run stays open after
     * `result`. A subagent delegation is the other, and nothing here blocks it —
     * so even with the flag on, `result` is not an end of turn. `ask` and a
     * bubble both wait for the generator to be exhausted like everyone else.
     *
     * This is the third guard keyed on `parentThreadId`, alongside the
     * `transagent-tools` recursion strip and the bubble's exclusion from lists.
     */
    /**
     * 0.2.53 adds a third reason, on a different axis from the two above: the
     * turn holds no shell, so a background shell is not a capability this turn
     * has. 2.2.41 (M05 `6k0a2os9`): read off the catalog the turn actually holds
     * (`shellDenied` = no `Bash` in `callableBuiltins`) — a removed (`odebranie`)
     * `shell`, or a `shell` the soft scope hides (`ukrycie`) with no restored
     * `Bash`; a restored `Bash` keeps background tasks. Only STARTS are blocked — a task already in flight from an
     * earlier turn runs to completion, because a capability gate applies to what
     * the model may reach for, not to work already handed to the OS.
     */
    /**
     * 2.2.18 (M05 `057mv7pz`, M44 `haoz3kd0`): a consultation turn is NOT a case
     * beyond the row — the value with `Wejście: konsultacja` has `Zadania w tle:
     * wyłączone` in its own row (checked at start-up, M44 `8rnqx0vu`), so
     * `ctx.backgroundTasks === 'disabled'` already covers it.
     */
    /**
     * M05 `nue74ncb`: also off when the caller of the server function "open
     * thread and run turn" switched them off for this turn (it does so for every
     * workflow sub-thread, regardless of its own parameter).
     */
    const backgroundTasksDisallowed =
      ctx.backgroundTasks === 'disabled' ||
      thread.parentThreadId != null ||
      shellDenied ||
      input.disableBackgroundTasks === true;

    const clientEnv = input.architectureConfig.custom_env;
    const architectureConfigForExecute = {
      ...input.architectureConfig,
      /**
       * 2.1.5 — the MCP tool-result ceiling, pinned on EVERY turn: chat, brief,
       * patch and ask (and `c4s ask` through `runAgent`), every transagent
       * bubble turn — spawn and continuation alike, since the dispatcher runs
       * them through here — whether or not a user API key is set (that one
       * stays conditional, added by the routes). Even Claude Code's own default
       * is pinned: a new CLI default must not silently pull the transport away
       * from the response budget derived from the same constant.
       *
       * Written AFTER the client's keys, so the server wins over a client-sent
       * `MAX_MCP_OUTPUT_TOKENS`. Built here, past the turn-1 snapshot (which
       * reads `input.architectureConfig` and strips `custom_env` whole), so it
       * is never persisted and a changed constant reaches resumed threads on
       * their next turn. Subagents run in the same Claude Code process and
       * inherit it — an assumption about the adapter, not its contract.
       */
      custom_env: {
        ...(clientEnv && typeof clientEnv === 'object' ? (clientEnv as Record<string, unknown>) : {}),
        MAX_MCP_OUTPUT_TOKENS: String(TOOL_RESULT_CEILING_TOKENS),
      },
      /**
       * 2.1.167 (M05 `gb3hn349`): never `enabled` — no turn switches the hard
       * sandbox on, so the file scope always runs soft (`dontAsk` + deny rules
       * while a list is non-empty). The filesystem lists ride along unused.
       */
      claude_sandbox: resolvedPathScope.claudeSandbox,
      /**
       * Cap the hold at 5 min rather than the library's 90 s: silence during a
       * hold is normal, because `background_task_progress` is not guaranteed.
       * Must never be null/Infinity — the library reads either as "disarm".
       */
      claude_backgroundHoldCapMs: BACKGROUND_HOLD_CAP_MS,
      ...(backgroundTasksDisallowed ? { claude_disallowBackgroundBash: true } : {}),
    };

    /**
     * 2.1.167, 2.2.41 (M05 `ucq47pqq`, `gb3hn349`, inharness-packages `xkyowcpq`):
     * the turn's `autoApproveTools` — exactly three parts, nothing added per type:
     *
     *  - the task-tracking family of the library's core (`CLAUDE_CODE_CORE_TOOLS`,
     *    built-ins outside every group). From Agent SDK 0.3.233 `TodoWrite`/
     *    `TaskCreate`/`TaskGet`/`TaskUpdate`/`TaskList` are off by default on
     *    opus-5 and its generation and a session opts back in by naming one; the
     *    turn forwards that list as `todo_list_updated`. The constant is imported
     *    so a rename upstream cannot drift past us in silence;
     *  - every MCP server the turn mounts, as `mcp__<server>`. The scope always
     *    runs soft with a non-empty list (the deny-list always carries the system
     *    roots), so the library uses `permissionMode: 'dontAsk'`, where a tool
     *    that is not auto-approved is refused permission. MCP servers write from
     *    the host process and are outside the file scope; the names come from the
     *    mounted, gated inventory, so nothing the turn does not mount is approved;
     *  - the row's restorations (`przywrócenia`, `toolPolicy.restoredTools`): an
     *    identifier of a kept group the soft scope hides (`ukrycie`) returns to
     *    the catalog when named here (chat: `Bash`). Taken from the row's field,
     *    in every turn of the thread: no branch on the type's name, no condition
     *    on plan mode or the file-access flag, no stripping by the host. That a
     *    restoration of a removed group (`odebranie` — by the row, the project
     *    setting or the plan preset) does not return is the library's rule.
     *
     * `autoApproveTools` maps onto the SDK's `options.allowedTools`: it
     * auto-approves and restores hidden identifiers, it never brings back a
     * removed group (removal rides `options.tools`/`disallowedTools`, which win).
     * Constant for the whole thread, like `keepToolGroups`. The same list goes to
     * the pre-dispatch probe below and to `adapter.execute`.
     */
    const autoApproveTools: string[] = [
      ...new Set<string>([
        ...CLAUDE_CODE_TASK_TRACKING_TOOLS,
        ...mcpInventory.map((entry) => `mcp__${entry.name}`),
        ...toolPolicy.restoredTools,
      ]),
    ];

    /**
     * SYNCHRONOUS pre-dispatch probe (0.2.50; 2.1.128 M05 `tpyeltwu`).
     *
     * Asked BEFORE `adapter.execute` so an unenforceable posture is a refusal to
     * start rather than a degradation discovered after the fact. It probes EVERY
     * group the turn removes (`odebranie`) — `(ALL_TOOL_GROUPS \ keepToolGroups) ∪ plan
     * preset`, plus what the library implies — so a group removed only because
     * the thread's row does not keep it refuses the turn just like one the
     * project setting or plan mode removes. `subagentsExclusive` goes along, so
     * the probe sees the policy the adapter gets. On `claude-code` every group
     * is enforceable (at `soft` strength — a model-behaviour gate, not a
     * sandbox), so this path is defensive here; it is what makes the refusal
     * contract real on any other architecture.
     *
     * 2.2.41 (M05 `bm9htlri`): the probe knows the scope and the restorations —
     * `pathScope: 'soft'`, the turn's path lists and the same `autoApproveTools`
     * `adapter.execute` gets — so its report carries the groups the scope hides
     * (`impliedBy`) and the restorations (`restoredBy`). The turn refuses on the
     * library's signal (the report, or an `AdapterToolPolicyError` the probe
     * throws), never on a host computation; either is an ordinary refusal.
     */
    {
      let unenforceable: string[];
      try {
        unenforceable = unenforceableToolGroups('claude-code', toolPolicy, {
          allowedPaths: resolvedPathScope.allowedPaths,
          disallowedPaths: resolvedPathScope.disallowedPaths,
          autoApproveTools,
        });
      } catch (err) {
        if (!(err instanceof AdapterToolPolicyError)) throw err;
        throw new AgentTurnError(
          'TOOL_POLICY_REFUSED',
          `tool policy not enforceable on this architecture: ${err.unenforceable.join(', ') || 'unknown group'}`,
        );
      }
      if (unenforceable.length > 0) {
        const refusal = new AgentTurnError(
          'TOOL_POLICY_REFUSED',
          `this turn takes away tool groups that this architecture cannot enforce: ${unenforceable.join(', ')}`,
        );
        // Refusal to START: exactly one `error`, then `done`. No `adapter_ready`,
        // no `result`, and nothing persisted as an assistant message.
        //
        // Thrown WITHOUT emitting here — the `catch` emits the one `error`
        // frame for every failure path. Emitting first as well is how this
        // refusal used to put two identical errors on the wire (and two into
        // the replay buffer, since `error` is a replayed type).
        throw refusal;
      }
    }
    /**
     * 2.2.47 (M05 `cfxw2emz`): the turn limit — the caller's (`ask` and the
     * server-function turn pass theirs) or the chat route's 24 h backstop. The
     * idle clock is armed by the limit's VALUE, never by the route: only a limit
     * longer than the idle budget (`IDLE_TIMEOUT_MS`, 60 min) gets one, because
     * in a shorter turn the clock could never run out before the limit.
     */
    const turnLimitMs = input.timeoutMs ?? TURN_TIMEOUT_MS;
    const armIdleClock = turnLimitMs > IDLE_TIMEOUT_MS;
    const baseExecuteArgs = {
      systemPrompt,
      model: input.model,
      cwd: deps.cwd,
      // NOTE: no `mcpServers` here on purpose — see `buildMcpServersForExecute`.
      // It is the one execute argument that must NOT be shared across the turn's
      // queries, so it is built inside `consume` below rather than captured here.
      /**
       * NOTE: no `skills` here either, and its absence is the whole of 0.2.36.
       *
       * `RuntimeExecuteParams.skills` materializes each inline skill's package into
       * a library tmpdir for the model to open with the native `Skill()` tool. That
       * made the read channel a function of the sandbox: a `brief` turn runs with
       * the FS built-ins off, so a style pointing at `workflows/brief.md` could not
       * open the file it was pointing at. Nothing from the M37 registry touches disk
       * now — the prompt names skills, `skill-tools` serves them.
       */
      // 0.1.67 m05ctxreg: inject the per-context read-only explorer subagent. Mapped onto the
      // SDK's `options.agents`; does NOT narrow the parent's toolset. (0.2.65: nor does
      // `autoApproveTools` below — that field auto-approves and restores, it does not restrict.)
      /**
       * 0.2.53: the run's deny-groups apply to each subagent by INTERSECTION —
       * the library does it (`subagentToolPolicy`), silently, and a `tools` entry
       * naming a denied built-in is not an error, it just falls out. So the
       * definitions keep naming Read/Grep/Glob and simply lose them here; only
       * the prompt has to stop PROMISING them, which is what the flag below does.
       */
      // 2.2.26 (M13 `m13plset`): the project's context supplies its host — only the
      // subagents of the plugins active in this project reach the turn.
      subagents: subagentsFor(
        { pluginHost: deps.pluginHost },
        thread.contextType,
        !directFilesystemDenied,
        (slug) => deps.skillRegistry.has(slug),
        {
          mcpServers: new Set(mcpInventory.map((entry) => entry.name)),
          builtins: new Set(callableBuiltins),
          // 2.2.33 (M45 `hmz4m74c`): the effective cell of each mounted tool — for the
          // contributions and the built-in alike.
          toolCell: turnToolCellLookup,
          // 2.2.33 (M45 `45ftkn3d`): the addresses that lookup answers for, in mount
          // order — `spec-explore` picks its entity half off them without another pool build.
          mcpTools: [...turnToolCells.keys()],
        },
        // 2.1.77 (M45 `37ogwcgx`): the project's capabilities shape the built-ins.
        {
          has: (name: string) =>
            name === 'entities' ? deps.hasEntities !== false : name === 'briefs' ? deps.hasBriefs !== false : true,
        },
        // 2.2.8 (M43 `r7tzdg5b`): the cross-project rules of `spec-explore` only where
        // the turn's read tools declare `project` (presence of the cell toward others);
        // 2.2.18 (M45 `45ftkn3d`): page reads and entity reads each by their own cell.
        specExploreProjectReads,
      ),
      architectureConfig: architectureConfigForExecute,
      /**
       * 2.1.128 (M05 `tpyeltwu`): the turn's group policy, and never
       * `disallowedToolGroups`. `keepToolGroups` is always present, so no turn
       * runs without a policy and gets the SDK's full catalogue. `planMode` is the
       * library's preset — a deny that `keepToolGroups` can never weaken.
       * `subagentsExclusive` makes the spawn tool admit only this turn's
       * definitions; a row without a subagent keeps no `delegation` at all.
       *
       * MCP is deliberately NOT filtered anywhere near here: the library gates
       * built-ins only, and the whole default posture depends on the core
       * operations surviving it.
       */
      keepToolGroups: toolPolicy.keepToolGroups,
      planMode: toolPolicy.planMode,
      subagentsExclusive: toolPolicy.subagentsExclusive,
      /**
       * 2.2.41 (M05 `ucq47pqq`): the turn's `autoApproveTools`, composed above
       * from the task-tracking core, the mounted MCP servers and the row's
       * restorations — the very list the pre-dispatch probe was asked about.
       *
       * `autoApproveTools`, not `allowedTools`: the field was renamed in
       * agent-adapters 0.9.6 with no alias and maps onto the SDK's
       * `options.allowedTools` — auto-approval, not a restriction. It never
       * narrows the catalog; it does widen it by the restored identifiers the
       * soft scope hides (`ukrycie`), and never by a removed group (`odebranie`).
       * Named EXPLICITLY on every turn rather than left to the library's
       * defaults, so the task family and the MCP servers survive `dontAsk`
       * whatever the posture.
       */
      autoApproveTools,
      onUserInput: input.onUserInput,
      /**
       * `timeoutMs` is always the turn limit. `idleTimeoutMs` (the library's
       * cumulative, never-reset idle clock — see `shared/agent-turn.ts`) is
       * passed iff the limit is longer than `IDLE_TIMEOUT_MS`: a 24 h turn (the
       * chat route, a bubble child, a server-function turn given the 24 h limit)
       * arms it; `ask` and a 15 min server-function turn do not — their limit
       * alone bounds the turn, so they never end with `IDLE_TIMEOUT`.
       * Invariant: every turn limit (24 h chat, 15 min `ask`, the default
       * server-function limit) > claude_backgroundHoldCapMs +
       * claude_backgroundGraceMs (315 000 ms); the idle clock has no inequality
       * with the hold cap. A hold whose cap zero point falls within one cap of
       * the end of the limit ends with the time-limit error (accepted risk).
       */
      timeoutMs: turnLimitMs,
      ...(armIdleClock ? { idleTimeoutMs: IDLE_TIMEOUT_MS } : {}),
      ...(streamingInput ? { streamingInput: true } : {}),
      // 0.1.90 hard layer: resolved, absolute scope handed to the native sandbox
      // every turn (hot-reload). 0.1.130: always present — disallowedPaths always carries
      // the implicit artifact deny-set, so the library's path-scope enforcement always
      // engages (its own gate is `allowed.length || disallowed.length`).
      allowedPaths: resolvedPathScope.allowedPaths,
      disallowedPaths: resolvedPathScope.disallowedPaths,
    };
    // Resume anchor threaded across turns of THIS request (merged dispatch resumes
    // the just-finished session). `chatService.recordSession` only writes the DB, so we
    // track the latest id in-memory too.
    let currentSessionId: string | undefined = thread.lastSessionId ?? undefined;

    const consume = async (execPrompt: string): Promise<void> => {
      // A new iteration opens with its own `turn_start` (merged dispatch), so it
      // never starts parked.
      parked = false;
      pushedThisIteration = false;
      // Called HERE, per invocation — never hoisted into a variable this closure
      // captures across queries. That distinction is the entire fix. Held in a
      // local only so the binding check below can look at THIS query's set.
      const mountedForQuery = buildMcpServersForExecute();
      // 2.2.47 (M05 `yeplbpzz`): turn deadline = start of THIS adapter call +
      // the turn limit, recorded in the registry entry before the call starts so
      // a tool of the turn never reads a stale (or missing) deadline.
      const registered = deps.activeAdapters.get(thread.id);
      if (registered?.adapter === adapter) registered.turnDeadline = Date.now() + turnLimitMs;
      const stream = adapter.execute({
        ...baseExecuteArgs,
        mcpServers: mountedForQuery,
        prompt: execPrompt,
        resumeSessionId: currentSessionId,
      });
      /**
       * `tool_use` id → tool name, for THIS query's MCP calls only.
       *
       * The binding check below needs to know that an empty `tool_result`
       * belonged to an MCP tool, and the result event carries only the id.
       */
      const mcpToolUseNames = new Map<string, string>();
      /**
       * `adapter_ready` of THIS query, held until the first event that is not an
       * `error`.
       *
       * Forwarded live but never replayed — it is not in `REPLAY_EVENT_TYPES`.
       * Held rather than sent at once because a refusal the adapter delivers as
       * `AdapterToolPolicyError` must reach the client as exactly `error` +
       * `done`: if the next event is that error, the held frame is dropped. The
       * wire copy carries only the adapter name — the library's `sdkConfig`
       * holds `custom_env` with a decrypted API key.
       */
      let heldAdapterReady: TurnEvent | null = null;
      const observed = input.consoleObserver
        ? observeStream(stream, [input.consoleObserver])
        : stream;
      for await (const event of observed) {
        if (event.type === 'adapter_ready') {
          heldAdapterReady = { type: 'adapter_ready', adapter: event.adapter };
        } else if (event.type === 'error') {
          heldAdapterReady = null;
        } else if (heldAdapterReady) {
          input.onEvent(heldAdapterReady);
          emitter.emit('event', heldAdapterReady);
          heldAdapterReady = null;
        }
        if (parked && isMainModelEvent(event)) {
          // 0.2.109: the model woke up after a non-terminal `result` — a
          // delegation or a background task settled and the adapter resumed.
          // The adapter emits no marker for that, so the continuation's
          // `turn_start` is ours. It REUSES this iteration's ids: the continuation
          // belongs to the same user prompt and no user row is persisted for it,
          // so new ids would give every client a phantom user bubble and cut a
          // joiner's history at the wrong row. For the reducer an equal
          // `assistantMessageId` is a no-op; for the client it is the "parked is
          // over" signal. Buffered (not via `emit` — `turn_start` is not a replay
          // type), so a joiner replays it after the `result` it follows.
          parked = false;
          if (!pushedThisIteration) {
            // 0.2.114: the spread also INHERITS `turnStartedAt` — a continuation
            // resets neither the replay buffer nor the turn clock.
            const continuation: TurnEvent = { ...replay.turnStart, timestamp: new Date().toISOString() };
            input.onEvent(continuation);
            emitter.emit('event', continuation);
            pushToReplay(continuation);
          }
        }
        // Mid-turn `user_message` carries an epoch-ms `timestamp` (number); map to
        // ISO on the wire so it matches `turn_start.timestamp`.
        if (event.type === 'user_message') {
          pushedThisIteration = true;
          emit({
            type: 'user_message',
            text: event.text,
            timestamp: new Date(event.timestamp).toISOString(),
          });
        } else if (event.type !== 'adapter_ready' && event.type !== 'error') {
          emit(event as unknown as TurnEvent);
        }
        // `error` is withheld here on purpose. The adapter's event carries a
        // live `Error` instance under `error` and no `code`; forwarding it
        // raw would put an unshaped, mostly-empty object on the wire AND then
        // duplicate it, because the `catch` below emits the typed
        // `{ code, error: message }` frame that the client actually reads.

        switch (event.type) {
          case 'text_delta':
            if (event.isSubagent && event.subagentTaskId) {
              getSubBuf(event.subagentTaskId).text += event.text;
            } else if (!event.isSubagent) {
              assistantBuf += event.text;
            }
            break;
          case 'thinking':
            if (event.isSubagent && event.subagentTaskId) {
              getSubBuf(event.subagentTaskId).thinking += event.text;
            } else if (!event.isSubagent) {
              thinkingBuf += event.text;
            }
            break;
          case 'user_message': {
            // A queued message was pushed into the live session. Close the current
            // assistant segment and persist the injected user message; subsequent
            // `text_delta`s start a fresh assistant block. The row was already
            // removed from the queue by the enqueue handler on a successful push.
            flushMainBuf();
            deps.chatService.addMessage(
              thread.id,
              'user',
              JSON.stringify({ text: event.text }),
              null,
              null,
              null,
              planMode,
            );
            break;
          }
          case 'warning': {
            /**
             * C21. This used to be a lone `console.warn` further down the
             * switch — which is to say the ONLY channel reporting a weakened
             * runtime guarantee (an FS scope degraded from a hard OS sandbox to
             * a soft one, an ignored execute param) ended in a server log the
             * user never reads. It now also becomes a transcript row.
             *
             * A point event, not a stream: one row, `status: 'complete'`, no
             * streaming phase to close. Flushed first so the warning lands in
             * the transcript where it happened rather than after whatever the
             * assistant went on to say.
             */
            console.warn('[agent warning]', event.message);
            flushMainBuf();
            deps.chatService.addMessage(thread.id, 'warning', JSON.stringify({ message: event.message }));
            /**
             * 2.1.167 (M05 `lr7b5blv`): a scope-degradation warning never ends
             * the turn — it is forwarded, persisted and replayed like any other,
             * the one channel reporting the weakened guarantee.
             */
            break;
          }
          case 'assistant_message': {
            if (!event.message.subagentTaskId && event.message.usage) {
              lastTurnUsage = event.message.usage;
              deps.chatService.setLastUsage(thread.id, event.message.usage);
            }
            break;
          }
          case 'tool_use': {
            if (event.toolName?.startsWith(MCP_TOOL_PREFIX) && event.toolUseId) {
              mcpToolUseNames.set(event.toolUseId, event.toolName);
              // Sampled HERE because this is the moment a healthy server is
              // necessarily bound: the model is calling it. What this records is
              // what the check below trusts.
              sampleBindings(mountedForQuery);
            }
            const taskId = event.subagentTaskId ?? null;
            if (taskId) flushSubBuf(taskId);
            else flushMainBuf();
            // Transagents: feed the dispatcher the real tool_use id. Since 2.1.193
            // the delegated thread is linked to its caller by `delegated_by`
            // (written when runTransagent founds it), not by this id; the id
            // only ties the caller-stream render hints (`transagent_started` /
            // `transagent_completed`) to this `runTransagent` tool_use.
            if (event.toolName === TRANSAGENT_TOOL_FULL_NAME && event.toolUseId) {
              pushTransagentToolUse(event.toolUseId);
            }
            deps.chatService.addMessage(
              thread.id,
              'tool_use',
              JSON.stringify({ input: event.input }),
              event.toolName,
              event.toolUseId,
              taskId,
              planMode,
              'streaming',
            );
            break;
          }
          case 'tool_result': {
            /**
             * THE SIGNATURE, caught at the only moment it is actually visible.
             *
             * An MCP call that comes back with no output at all is the symptom
             * this release exists to end: same-second `tool_use`/`tool_result`,
             * handler never entered, nobody told. Checking the bindings HERE —
             * rather than speculatively at query start — is what keeps the guard
             * honest: the SDK connects its sdk-type servers lazily, so "not yet
             * bound" is a normal state right up until a call has to reach one.
             * By the time an empty result exists, a live binding was required.
             *
             * If the bindings are live the call failed somewhere else and this
             * says nothing (per-call observability is deliberately out of scope,
             * being specified separately). If they are not, the turn dies loudly
             * and names whether one server or the whole set went dark.
             */
            const mcpToolName = mcpToolUseNames.get(event.toolUseId);
            const mcpServerName = mcpServerOfTool(mcpToolName);
            if (mcpServerName && mcpToolName && isNoOutputSummary(event.summary)) {
              assertMountedServerWasReachable(mountedForQuery, mcpServerName, mcpToolName);
            }
            const taskId = event.subagentTaskId ?? null;
            deps.chatService.markToolUseComplete(thread.id, event.toolUseId);
            const row = deps.chatService.addMessage(
              thread.id,
              'tool_result',
              JSON.stringify({ summary: event.summary, isError: event.isError }),
              null,
              event.toolUseId,
              taskId,
            );
            if (taskId === null) lastToolResultRowId = row.id;
            break;
          }
          case 'subagent_started':
            flushMainBuf();
            delegations.add(event.taskId);
            deps.chatService.startSubagentTask(
              thread.id,
              event.taskId,
              event.description,
              event.toolUseId ?? null,
            );
            break;
          case 'subagent_progress':
            deps.chatService.updateSubagentTaskProgress(thread.id, event.taskId, event.description);
            break;
          case 'subagent_completed':
            flushSubBuf(event.taskId);
            delegations.delete(event.taskId);
            deps.chatService.completeSubagentTask(
              thread.id,
              event.taskId,
              event.status,
              event.summary ?? null,
            );
            break;
          // M05: engine-backgrounded tasks. Persist (emission is automatic via the
          // `emit` above); the client renders them in a distinct panel — a
          // backgrounded shell/monitor/workflow is NOT a subagent. `taskType` is
          // stored by name so a future SDK kind is observable, not dropped.
          case 'background_task_started':
            flushMainBuf();
            hold.add(event.taskId);
            deps.chatService.startBackgroundTask(
              thread.id,
              event.taskId,
              event.taskType,
              event.description,
            );
            break;
          case 'background_task_progress':
            deps.chatService.updateBackgroundTaskProgress(
              thread.id,
              event.taskId,
              event.taskType,
              event.description ?? null,
              event.status ?? null,
              event.outputFile ?? null,
            );
            break;
          case 'background_task_completed':
            // Settles ONE task; it never ends the turn. The run stays open until
            // the generator is exhausted, and a continuation turn usually
            // follows this event.
            hold.delete(event.taskId);
            deps.chatService.completeBackgroundTask(
              thread.id,
              event.taskId,
              event.taskType,
              event.status,
              event.outputFile ?? null,
              event.summary ?? null,
            );
            break;
          case 'result': {
            /**
             * 0.2.109: EVERY `result` is handled here, and none ends anything.
             * Terminality is read from the class and position of events, never
             * from this payload: a `result` emitted during a live subagent
             * delegation carries no `backgroundTasks` and is byte-for-byte a
             * terminal one. The terminal `result` is simply the one after which
             * the generator is exhausted. Forwarded to the client like any other
             * — since agent-chat 0.4.0 a `result` closes a block, not the turn.
             */
            parked = true;
            flushMainBuf();
            for (const tid of Array.from(subagentBuffers.keys())) flushSubBuf(tid);
            if (event.sessionId) {
              currentSessionId = event.sessionId;
              recordSession(event.sessionId);
            }
            // Feeds the background-task registry only — a delegation is never here.
            for (const task of event.backgroundTasks ?? []) hold.add(task.taskId);
            // Each segment stamps its OWN anchor row; a continuation that adds
            // rows gets a new anchor, so segments are never stamped twice.
            const turnAnchor = lastMainAssistantRowId ?? lastToolResultRowId;
            if (lastTurnUsage) {
              deps.chatService.setLastUsage(thread.id, lastTurnUsage);
              if (turnAnchor !== null) {
                deps.chatService.attachTurnUsage(thread.id, turnAnchor, lastTurnUsage);
              }
            }
            if (typeof event.contextSize === 'number') {
              deps.chatService.setLastContextSize(thread.id, event.contextSize);
              if (turnAnchor !== null) {
                deps.chatService.attachTurnContextSize(thread.id, turnAnchor, event.contextSize);
              }
            }
            break;
          }
          case 'todo_list_updated':
            if (!event.isSubagent) {
              deps.chatService.updateCurrentTodoItems(thread.id, event.items);
            }
            break;
          /**
           * Internal delimiter meaning "every start-up warning has now been
           * emitted". Forwarded live (held at the top of the loop, as a
           * name-only frame), never persisted, never replayed — it renders
           * nothing, and the client's marker for "an iteration began" is
           * `turn_start`.
           *
           * Logged because it is the only record of what the turn actually ran
           * with. `sdkConfig` is library-owned and carries the whole host env
           * (plus `custom_env` with a decrypted API key), so it is never
           * redacted and logged: it is projected through an allow-list
           * (`projectSdkConfigForLog`), which builds a new object holding only
           * the fields the application chose.
           */
          case 'adapter_ready':
            console.info(
              '[agent] adapter ready',
              JSON.stringify({
                adapter: event.adapter,
                sdkConfig: projectSdkConfigForLog(event.sdkConfig),
              }),
            );
            break;
          /**
           * Context-compaction boundary, empty payload. Side-band: forwarded so
           * the client can draw a separator, but it takes no part in
           * end-of-turn detection — nothing here does, since an iteration ends
           * on generator exhaustion alone. Nothing to persist.
           */
          case 'flush':
            break;
          /**
           * Terminal error events. ALL of them are DELIVERED, not thrown — the
           * iterator yields and then ends, so the `catch` below never sees
           * them. Every class therefore has to be mapped HERE; anything left to
           * fall through would end the loop normally and make a failed turn
           * resolve as a success with an empty answer.
           *
           * Recognized by class, not by a code — `.name` survives serialization
           * where a code would have to be invented.
           */
          case 'error': {
            const err = event.error;
            if (err instanceof AdapterToolPolicyError) {
              // Refusal to START, not a turn that failed. No assistant message
              // is persisted; the stream is exactly this error plus `done`.
              deliveredError = new AgentTurnError(
                'TOOL_POLICY_REFUSED',
                `tool policy not enforceable on this architecture: ${err.unenforceable.join(', ') || 'unknown group'}`,
              );
            } else if (err instanceof AdapterBackgroundHoldExpiredError) {
              // The abandoned count comes from OUR registry — the library's
              // error carries `capMs` and nothing else.
              // 0.2.109: from BOTH registries of this turn, each named separately
              // — the library's error carries `capMs` and nothing else, and a
              // hold kept only by a delegation expires the same way.
              deliveredError = new AgentTurnError(
                'BACKGROUND_HOLD_EXPIRED',
                backgroundHoldExpiredMessage(err.capMs, hold.size, delegations.size),
              );
            } else if (err instanceof AdapterIdleTimeoutError) {
              // A SIBLING of AdapterTimeoutError, not a subclass — the order
              // here is for readability, not for `instanceof` shadowing.
              deliveredError = idleTimeoutError(err);
            } else if (err instanceof AdapterTimeoutError) {
              deliveredError = timeoutError();
            } else if (err instanceof AdapterAbortError) {
              deliveredError = abortedError();
            } else if (err instanceof AdapterInitError) {
              deliveredError = new AgentTurnError(
                'AGENT_UNAVAILABLE',
                'Claude CLI not found or not logged in. Run `claude login` first.',
              );
            } else {
              deliveredError = new AgentTurnError(
                'AGENT_ERROR',
                err instanceof Error ? err.message : String(err),
              );
            }
            break;
          }
          /**
           * REQUIRED, and not a matter of style: `UnifiedEvent` gains members
           * between library releases, and an unhandled new type must be a
           * silent no-op rather than a crash inside the turn loop.
           */
          default:
            break;
        }
      }
      /**
       * The generator is exhausted — THE only unconditional end of an
       * iteration. Any terminal error the stream delivered rather than threw is
       * re-raised now, so it reaches the same `catch` as a thrown one.
       */
      if (deliveredError) throw deliveredError;
    };

    const toAgentPrompt = (p: string): string =>
      input.agentPromptNote ? `${p}\n\n${input.agentPromptNote}` : p;
    await consume(toAgentPrompt(agentPrompt));

    // After-turn merged dispatch: whatever piled up in the queue while the turn
    // ran (push declined, or a non-streaming architecture) is delivered now as a
    // single merged turn that resumes the just-finished session — same SSE
    // response. Loop until the queue drains.
    let batch = deps.chatService.popAllQueued(thread.id);
    while (batch.length > 0) {
      emit({ type: 'queue_updated', queued: [] });
      // M05 (`h7z5ejrq`): a merged continuation with at least one entry of a
      // person is `human` — it carries a person's message, so it also takes the
      // held dispatch messages (`c82l2zuv`); one of dispatch messages only is `dispatch`.
      const mergedOrigin = batch.some((b) => b.origin !== 'dispatch') ? 'human' : 'dispatch';
      // Persist the merged user message and re-seed the replay so a late joiner
      // sees the current turn (not the original prompt).
      const merged = addTurnUserMessage(
        deps.chatService,
        thread.id,
        batch.map((b) => b.prompt).join('\n\n---\n\n'),
        undefined,
        planMode,
        mergedOrigin,
      );
      // A merged dispatch is the only reset: new ids, and `turnStartedAt`
      // restarts the turn clock together with the replay buffer below.
      const mergedIso = new Date().toISOString();
      // 2.1.193 (M53 `yekka16t`, `gen9181n`): `origin` — the origin of the
      // `user` row this `turn_start` opens, so a tab that has the thread open
      // renders a dispatch message as the "Run update" bar live, without a
      // reload (the history carries it for a reload).
      const mergedTurnStart = {
        type: 'turn_start',
        userMessageId: nanoid(12),
        assistantMessageId: nanoid(12),
        prompt: merged,
        timestamp: mergedIso,
        turnStartedAt: mergedIso,
        origin: mergedOrigin,
      } as TurnEvent;
      replay.turnStart = mergedTurnStart;
      replay.events = [];
      replayToolNames.clear();
      // The byte budget covers the buffer since the last merged dispatch, so
      // the counter and the truncation flag reset with the events they describe.
      replay.bytes = 0;
      delete replay.truncated;
      // The usage anchors belong to the turn too: a merged turn with no main
      // assistant row must not stamp its usage onto the previous turn's row.
      lastMainAssistantRowId = null;
      lastToolResultRowId = null;
      emit(mergedTurnStart);
      await consume(toAgentPrompt(merged));
      batch = deps.chatService.popAllQueued(thread.id);
    }

    // Terminal `done`/`error` ida tylko transportem callera (`onEvent`).
    // Emitter dla GET /stream/:threadId dostaje `done` raz, w `finally`.
    input.onEvent({ type: 'done' });
  } catch (err) {
    // Mapuj na typed blad — `onEvent` dostaje `event: error` (parytet z SSE),
    // a caller (headless `ask`) lapie `AgentTurnError` i mapuje na status HTTP.
    let turnErr: AgentTurnError;
    if (err instanceof AgentTurnError) {
      // Already typed — a terminal error the STREAM delivered (tool-policy
      // refusal, hold-cap expiry), re-raised after the generator ended. Passing
      // it through keeps its specific code instead of flattening it to
      // AGENT_ERROR.
      turnErr = err;
    } else if (err instanceof AdapterIdleTimeoutError) {
      turnErr = idleTimeoutError(err);
    } else if (err instanceof AdapterAbortError) {
      // Since 0.2.107 a human Stop, or a cascade from a parent's idle/timeout
      // end (`abortedError` tells them apart) — idle expiry of THIS turn has its
      // own class above.
      turnErr = abortedError();
    } else if (err instanceof AdapterTimeoutError) {
      turnErr = timeoutError();
    } else if (err instanceof AdapterInitError) {
      turnErr = new AgentTurnError(
        'AGENT_UNAVAILABLE',
        'Claude CLI not found or not logged in. Run `claude login` first.',
      );
    } else {
      turnErr = new AgentTurnError('AGENT_ERROR', err instanceof Error ? err.message : String(err));
    }
    // `emit` (nie samo `input.onEvent`) — error musi trafić też do emittera/bufora,
    // żeby klient wznawiający przez `joinStream` sfinalizował turę (reducer: isStreaming=false).
    emit({ type: 'error', code: turnErr.code, error: turnErr.message });
    // `done` is the only unconditional end of the stream, on the error path too
    // (a refusal is exactly `error` + `done`). The emitter gets its own in `finally`.
    input.onEvent({ type: 'done' });
    throw turnErr;
  } finally {
    try {
      flushMainBuf();
      for (const tid of Array.from(subagentBuffers.keys())) flushSubBuf(tid);
    } catch (flushErr) {
      console.error('[chat] final flush failed', flushErr);
    }
    try {
      // Whatever is STILL in `hold` here was abandoned: the generator is
      // exhausted, so no further `background_task_completed` can arrive.
      if (hold.size > 0) {
        console.warn(
          `[chat] turn ended with ${hold.size} background task(s) still running: ${Array.from(hold).join(', ')}`,
        );
      }
      deps.chatService.finalizeRunningBackgroundTasks(thread.id);
    } catch (bgErr) {
      console.error('[chat] finalizeRunningBackgroundTasks failed', bgErr);
    }
    try {
      // 0.2.109: same for delegations — a separate query, a separate registry.
      if (delegations.size > 0) {
        console.warn(
          `[chat] turn ended with ${delegations.size} subagent delegation(s) still running: ${Array.from(delegations).join(', ')}`,
        );
      }
      deps.chatService.finalizeRunningSubagentTasks(thread.id);
    } catch (subErr) {
      console.error('[chat] finalizeRunningSubagentTasks failed', subErr);
    }
    try {
      deps.chatService.finalizeStreamingRows(thread.id);
    } catch (finalizeErr) {
      console.error('[chat] finalizeStreamingRows failed', finalizeErr);
    }
    emitter.emit('event', { type: 'done' });
    // Sweep BEFORE the entry is dropped — `cancelPendingForRequest` reaches the
    // replay buffer through `activeAdapters`, so the other order would leave
    // every still-unanswered request of this turn un-annotated.
    cancelPendingForRequest(deps.pendingInputs, requestId, deps.activeAdapters);
    deps.activeAdapters.delete(thread.id);
    // M05 (`7jn1p21d`, `h0bp59vl`): the entry left the registry — the turn
    // settled. Every path of a turn ends here (chat, headless, consultation,
    // queue delivery), so a turn nobody watches leaves the thread unread too.
    // A child thread records and announces nothing.
    try {
      deps.chatService.settleTurn(thread.id);
    } catch (settleErr) {
      console.error('[chat] settleTurn failed', settleErr);
    }
    // A command still running past the end of the turn dies with it.
    if (!turnAbort.signal.aborted) turnAbort.abort();
    try {
      deps.onTurnFinished?.();
    } finally {
      // LAST, and in a `finally` of its own: a dispose parked on this promise
      // must be released even when the callback above throws, or the timeout in
      // `abortAllTurns` becomes the only way out of a shutdown.
      markFinished();
    }
  }

  // 0.1.79: slice the messages this turn persisted (id > pre-turn snapshot).
  const messages = deps.chatService
    .getMessages(thread.id)
    .filter((m) => m.id > turnStartMessageId);
  return { threadId: thread.id, answer: lastAssistantText.trim(), messages };
}

