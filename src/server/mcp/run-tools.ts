/**
 * `run-tools` — M55's in-process MCP server: the agent's surface for Runs.
 *
 * 2.1.64 builds `run_remote`, `get_run` and `cancel_run`. The server is mounted
 * (L15, M55 `7bo43wak`, M44 `3f5ej79s`) by the turn handler only in a `chat`
 * thread with `parent_thread_id IS NULL`, whatever its plan mode — never in
 * `patch`, `pages_reader` (2.1.176, formerly `ask`), `brief`, a child thread or a new context type (the registry's
 * declared `runTools` column, `operations/profiles.ts`). The context builds one
 * fresh server per query through {@link RunToolsFactory}.
 *
 * The rendering is a pure adapter: it maps the wire arguments onto
 * `runRemote` (the one function of the operation) and its result or refusal
 * back. A refusal carries its remedy — the host list of `RUN_HOST_REQUIRED`,
 * the refused `field` of `RUN_REJECTED`, the children of `RUN_PARENT_SUPERSEDED`.
 * 2.1.68: `run_remote` takes `fromRunId` and `instruction` (a continuation).
 * 2.1.109 (M55 `7afo6tc0`): the agent's channel is no longer the operation's
 * only one — `POST /api/runs` orders a new Run with a brief. This tool takes no
 * `brief` input, and `agent: brief-implementation` without `fromRunId` is
 * refused by the operation with `INVALID_ARGS`.
 * 2.1.116 (M55 `ffb3rhrs`): one shape of a first order for every workflow —
 * `workflow`, `artifact`, optionally `projectId` and `new`;
 * no `prompt`, `planPath`, `agent`, `notes` or `model`.
 * 2.1.121 (M55 `ffb3rhrs`): no `inputProjectId` — the artifact's project is
 * the Remote Run's; the operation refuses the key with `INVALID_ARGS`.
 * 2.1.129 (M55 `gwi3zty5`, `e9ce6072`): `workflow` is a Workflow project's id;
 * `settings` carries the values the user asks for; `draft` and `releaseSha` are
 * refused by the operation with `INVALID_ARGS`.
 * 2.1.110 (M55 `0e8792bl`): the handoff `get_run` and `cancel_run` report has
 * no `planProposals` — a plan the Run's turn created or changed rides with the
 * shadow (M56 `qiujabss`), and a write the turn could not make goes to
 * `conflicts`. `get_run` hints at marking the plan only when the accepted
 * shadow did not carry the input plan's flag.
 */

import { z } from 'zod';
import { createMcpServer, mcpTool, type CapturedMcpServer } from '../plugin-runtime/index.js';
import { toolError, toolFailure, toolSuccess } from '../operations/envelope.js';
import { WORKFLOW_DISPATCH_CAPABILITY_NAME } from '../project-types/capabilities.js';
import { RunRemoteError, runRemote, type RunRemoteDeps } from '../runs/run-remote.js';
import { RUN_REMOTE_DESCRIPTION, RUN_REMOTE_INPUT_SCHEMA } from '../runs/run-remote-schema.js';
import { cancelRun, getRun, RunReadError, type RunReadDeps } from '../runs/run-read.js';
import { CANCEL_RUN_DESCRIPTION, GET_RUN_DESCRIPTION, RUN_ID_INPUT_SCHEMA } from '../runs/run-read-schema.js';

export interface RunToolsOptions {
  /** The operation's dependencies, bound to the calling thread's project. */
  deps: RunRemoteDeps;
  /** The dependencies of `get_run` and `cancel_run` (hosts, registry, git with the repository's shadow list). */
  readDeps: RunReadDeps;
  /** The calling thread — the address of the plan pinned to it. */
  threadId: string | null;
}

/** The server's name — the key it is mounted under. */
export const RUN_TOOLS_SERVER = 'run-tools';

/** What a project context hands the turn: a fresh `run-tools` server for one thread. */
export interface RunToolsFactory {
  build(threadId: string): CapturedMcpServer;
}

export function buildRunToolsServer(opts: RunToolsOptions): CapturedMcpServer {
  const runRemoteTool = mcpTool(
    'run_remote',
    RUN_REMOTE_DESCRIPTION,
    // A LOOSE object, not a bare shape: the SDK strips unknown keys from a bare
    // shape, so `prompt`, `planPath` or `agent` would vanish before the operation
    // could refuse them with INVALID_ARGS (spec-operation `run-remote`, "Wejścia
    // odrzucane"). The listed parameters stay the record's.
    z.object(RUN_REMOTE_INPUT_SCHEMA).loose() as unknown as Record<string, unknown>, // the SDK takes a ZodObject; the adapters type says raw shape
    async (args: {
      workflow?: string;
      artifact?: string;
      settings?: Record<string, unknown>;
      draft?: unknown;
      releaseSha?: unknown;
      projectId?: string;
      inputProjectId?: unknown;
      fromRunId?: string;
      instruction?: string;
      new?: boolean;
      host?: string;
      timeoutMinutes?: number;
      prompt?: unknown;
      planPath?: unknown;
      agent?: unknown;
    }) => {
      try {
        // 2.1.193 (M55 `a7zq1uuk`, `1ebjftvg`): the agent's channel — a chain ordered from this
        // project only (`RUN_NOT_DISPATCHED`), an answer with `--answered-by agent`.
        const result = await runRemote(opts.deps, { ...args, threadId: opts.threadId, channel: 'agent' });
        return toolSuccess(result, { operation: 'run_remote', channel: 'internal', project: opts.deps.projectId });
      } catch (err) {
        if (err instanceof RunRemoteError) return toolError(err.code, err.message, err.hint, err.extra);
        return toolFailure(err);
      }
    },
    // The record's hints: only `openWorldHint` (the Run executes on another machine).
    { openWorldHint: true },
  );

  const readTool = (name: 'get_run' | 'cancel_run', run: typeof getRun | typeof cancelRun) =>
    async (args: Record<string, unknown>) => {
      try {
        const result = await run(opts.readDeps, { runId: String(args.runId) });
        return toolSuccess(result, { operation: name, channel: 'internal', project: opts.deps.projectId });
      } catch (err) {
        if (err instanceof RunReadError) return toolError(err.code, err.message, err.hint);
        return toolFailure(err);
      }
    };

  // The record's hints: readOnlyHint false, idempotentHint and openWorldHint true.
  const getRunTool = mcpTool('get_run', GET_RUN_DESCRIPTION, RUN_ID_INPUT_SCHEMA, readTool('get_run', getRun), {
    readOnlyHint: false,
    idempotentHint: true,
    openWorldHint: true,
  });

  // The record's hints: destructiveHint, idempotentHint and openWorldHint true.
  const cancelRunTool = mcpTool('cancel_run', CANCEL_RUN_DESCRIPTION, RUN_ID_INPUT_SCHEMA, readTool('cancel_run', cancelRun), {
    destructiveHint: true,
    idempotentHint: true,
    openWorldHint: true,
  });

  return createMcpServer({ name: RUN_TOOLS_SERVER, tools: [runRemoteTool, getRunTool, cancelRunTool] });
}

/**
 * 2.1.88 (M55 `7bo43wak`) — the mount condition of `run-tools`, held by its owner:
 * a value whose row names the server gets it, and only in a top-level thread. A
 * Run orders work on another machine and pushes the plan file, so only a thread
 * the user drives orders one. Plan mode does not enter it.
 * 2.1.193 (M66 `qys4shys`): only in a project whose type has
 * `workflow-dispatch` — without it no agent of the project orders, reads or
 * cancels a Remote Run, and `<remote_runs>` (emitted only with `run-tools`
 * mounted) is not rendered either. Absent capability set (hand-built rigs) —
 * the capability is taken as present.
 * 2.1.193 (M55 `7bo43wak`): also only in a thread without a delegation marker
 * (`delegated_by IS NULL`, M05 `ihs99qec`) — a delegated thread came from
 * another thread's agent, not from the user, so no work on another machine is
 * ordered from it, also when the user drives it on.
 */
export function runToolsMountCondition(turn: {
  parentThreadId: string | null;
  delegatedBy?: string | null;
  capabilities?: ReadonlySet<string>;
}): boolean {
  if (turn.parentThreadId != null) return false;
  if (turn.delegatedBy != null) return false;
  return turn.capabilities === undefined || turn.capabilities.has(WORKFLOW_DISPATCH_CAPABILITY_NAME);
}
