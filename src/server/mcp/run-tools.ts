/**
 * `run-tools` — M55's in-process MCP server: the agent's surface for Runs.
 *
 * 2.1.64 builds `run_remote`, `get_run` and `cancel_run`. 2.2.8 (L15, M55
 * `7bo43wak`, M44 `3f5ej79s`, `7q3ny9bb`; brief §10.1): which of them a turn
 * has is the turn's cell filter's, never this module's — `run_remote` and
 * `cancel_run` when the row has `remote-runs:dispatch` and no turn modifier
 * (plan mode, consultation turn, workflow sub-thread, delegated thread)
 * subtracts it; `get_run` as the companion of `run_remote` (M43 `1bym2p10`),
 * so it stays in plan mode. The server is mounted when one of its tools is
 * left. The module never branches on `context_type`; no row has the cell
 * today. The context builds one fresh server per query through
 * {@link RunToolsFactory}.
 *
 * 2.2.8 (M55 `7bo43wak`, `fvmgyimv`; M77 `n9aokqj2`, `3wkpfj2n`): the call
 * check of `run_remote`'s target parameters — `workflow` → `workflow:dispatch`
 * toward the Workflow project, `projectId` → `workflow-runs:dispatch` toward a
 * Remote Run project other than the turn's — runs first ({@link
 * RunToolsOptions.admitCall}); its refusal is `ACCESS_DENIED`, before the
 * start commit and the registry row.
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
  /**
   * 2.2.8 (M55 `7bo43wak`, M77 `n9aokqj2`): the turn's call check of
   * `run_remote`'s target parameters (levels 1–5, with the turn's row and
   * modifiers); throws `ACCESS_DENIED` (`AccessDeniedError`). Called before
   * the operation, so a refusal writes no registry row. Absent (rigs) =
   * nothing is evaluated here.
   */
  admitCall?: (args: Readonly<Record<string, unknown>>) => void;
}

/** 2.2.8: what the turn hands the server it builds — the call check bound to the turn. */
export interface RunToolsTurn {
  admitCall?: (args: Readonly<Record<string, unknown>>) => void;
}

/** The server's name — the key it is mounted under. */
export const RUN_TOOLS_SERVER = 'run-tools';

/** What a project context hands the turn: a fresh `run-tools` server for one thread. */
export interface RunToolsFactory {
  build(threadId: string, turn?: RunToolsTurn): CapturedMcpServer;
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
        // 2.2.8 (M55 `7bo43wak`, `fvmgyimv`): the access evaluation of the target parameters first.
        opts.admitCall?.(args);
        // 2.1.193 (M55 `a7zq1uuk`, `1ebjftvg`): the agent's channel — a chain ordered from this
        // project only (`RUN_NOT_DISPATCHED`), an answer with `--answered-by agent`.
        const result = await runRemote(opts.deps, { ...args, threadId: opts.threadId, channel: 'agent' });
        return toolSuccess(result, { operation: 'run_remote', channel: 'internal', project: opts.deps.projectId });
      } catch (err) {
        if (err instanceof RunRemoteError) return toolError(err.code, err.message, err.hint, err.extra);
        // `ACCESS_DENIED` (`AccessDeniedError`) goes through the shared envelope with
        // its `details { level, cell, target, hint }` (M77 `3wkpfj2n`).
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

