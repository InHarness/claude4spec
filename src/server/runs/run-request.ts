import type { RemoteRunTask } from '../../shared/runs.js';
import type { TrustExport } from '../workspace/trust-transfer.js';

/**
 * The input of a Remote Run as the master still reasons about it internally —
 * the Remote Run's project and its artifact. 2.1.116: it no longer goes to the
 * runner; the order carries `command` and `task` instead (M55 `4nq84ypu`).
 * A plan's `path` is relative to the plans directory of the project
 * (`<project path>/.claude4spec/plans/`); a brief's to the briefs directory of
 * the specification project `specProjectId`.
 */
export type RunInput =
  | { kind: 'plans'; projectId: string; path: string }
  | { kind: 'brief'; projectId: string; specProjectId: string; path: string };

/**
 * `c4s-runner` dto `run-request`, field `continuation` (2.1.116, M55 `e9ce6072`):
 * only the runId of the direct parent whose result is the Remote Run's base
 * (`baseSha` = the tip of the parent's result ref). The human's answer goes in
 * `command` (M55 `1ebjftvg`).
 */
export interface RunContinuation {
  parentRunId: string;
}

/**
 * 2.1.116 (M55 `4nq84ypu`, `jlgucjnq`) — the `private` of an order: verbatim
 * the plugin-trust export of the workspace home (M31 `yqlkq2xm`), sent always,
 * also with an empty list. Never in the record, `run`, events or `context.json`.
 */
export type RunPrivate = TrustExport;

/**
 * `c4s-runner` dto `run-request` — the body of `PUT /runs/{runId}`, as the
 * master builds it (2.1.116, protocol 2). The shape is CLOSED (M55
 * `e9ce6072`): only `repo`, `home`, `baseSha`, `command`, `task`, `private`,
 * `timeoutMinutes` and `continuation` — the runner refuses any other key with
 * `400` and `field` naming it. `home` is the workspace home relative to the
 * repository root (`.` when they are the same); `repo`, `home` and `baseSha`
 * are computed by the master (M55 `ffb3rhrs`). An absent optional field is left
 * out of the body, never sent as `null`.
 */
export interface RunRequest {
  repo: string;
  home: string;
  baseSha: string;
  /** The argv the runner starts in the clone's home after `prepare` (M55 `4nq84ypu`). */
  command: string[];
  /** The explicit, versioned task (dto `remote-run-task`); the runner carries it without reading it. */
  task: RemoteRunTask;
  /** The data for `prepare`: the trust export, verbatim (M55 `jlgucjnq`). */
  private: RunPrivate;
  /** Only when the caller gave a limit (M55 `arzrwkiq`); absent = the host's default. */
  timeoutMinutes?: number;
  /** Only on a continuation Remote Run (`fromRunId`); absent otherwise. */
  continuation?: RunContinuation;
}

/** The keys of {@link RunRequest}, in the order the master writes them (M55 `e9ce6072`). */
export const RUN_REQUEST_KEYS = ['repo', 'home', 'baseSha', 'command', 'task', 'private', 'timeoutMinutes', 'continuation'] as const;
