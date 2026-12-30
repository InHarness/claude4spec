import path from 'node:path';
import type { Dispatcher } from 'undici';
import { resolveWorkspaceProject, WorkspaceResolveError } from '../workspace/resolve.js';

/**
 * The `c4s` process talking to a claude4spec server: address resolution, the
 * identity health-check, and JSON verbs.
 *
 * ## Why this is its own module as of 0.2.13
 *
 * All of it used to live inside `run-agent.ts`, because for two releases the
 * only thing the CLI sent over HTTP was an agent turn. Everything else read
 * SQLite in-process. Item 22 ends that: **execution of a catalog operation
 * belongs to the server**, so every read command is now an HTTP call, and
 * `c4s catalog` importing `postJson` from a module called `run-agent` would be
 * a lie about what the CLI is.
 *
 * Nothing here knows about agents, operations, or commands. It answers three
 * questions and no others: which server, is it the right one, and what did it
 * say.
 *
 * ## The one rule worth restating
 *
 * A non-2xx carrying a claude4spec error envelope propagates the SERVER'S code,
 * message and hint. The CLI re-frames those into its own exit codes; it never
 * invents a diagnosis. That is what makes "the four channels answer with the
 * same codes" true rather than aspirational.
 */

/**
 * Codes the agent flow documents. Not exhaustive for the transport — a
 * `server-delegating` read command propagates whatever the operation answered
 * (`INVALID_TYPE`, `ENTITY_NOT_FOUND`, `PAGE_NOT_FOUND`, …), which is why
 * `AgentError.code` is a plain string.
 */
export type AgentErrorCode =
  | 'PROJECT_NOT_FOUND'
  | 'AMBIGUOUS_WORKSPACE'
  | 'PROJECT_ID_NOT_FOUND'
  | 'AMBIGUOUS_PROJECT'
  // 2.1.58 (M11 `tcs1yuku`) — `cli` channel only, raised by the resolver.
  | 'WORKSPACE_NOT_REGISTERED'
  | 'WORKSPACE_FILE_INVALID'
  | 'PROJECT_NOT_IN_WORKSPACE'
  // 2.1.88 (M11 `m11dcore`) — HTTP 422 from the peer's create-thread route: its
  // registry has no value with `Wejście: konsultacja`.
  | 'PROJECT_WITHOUT_CONSULTATION'
  // 2.2.8 (M11 `c9fiknse`, `g24dkd8t`; M77 `3wkpfj2n`) — the access evaluation's
  // refusal (`consultations:dispatch` toward the peer), before
  // PROJECT_WITHOUT_CONSULTATION; HTTP 403 when a server answers with it.
  | 'ACCESS_DENIED'
  | 'SERVER_NOT_RUNNING'
  | 'SERVER_NOT_RECOGNIZED'
  | 'PROJECT_BUILD_FAILED'
  | 'NOT_FOUND'
  | 'STREAM_IN_PROGRESS'
  // 2.1.26 (M11 `m11dcore`) — HTTP 409 from the peer: a `threadId`
  // continuation with a changed session config (model, reasoning level, file
  // scope). Propagated verbatim from the server's envelope by `readJson`.
  | 'RESUME_CONFIG_LOCKED'
  // M05 (`hnlgssmw`, operation `ask`) — HTTP 409 from the peer's ask route: the
  // named peer thread is a workflow thread, which has no turns.
  | 'WORKFLOW_THREAD_NO_TURN'
  | 'AGENT_UNAVAILABLE'
  | 'AGENT_ERROR'
  | 'TIMEOUT'
  | 'IDLE_TIMEOUT'
  | 'ABORTED'
  | 'INVALID_ARGS'
  // 0.1.104 create-mode (`POST /api/briefs`) error propagation.
  | 'VALIDATION'
  | 'BRIEF_SAME_RELEASE'
  | 'RELEASE_NOT_FOUND'
  // 2.1.121 (M21 `m21srvct`) — the origin's validation against the attached specification.
  | 'BRIEF_WINDOW_REVERSED'
  | 'SPEC_PROJECT_UNAVAILABLE'
  // 0.1.106 `c4s mark-brief-implemented` (M36: `PATCH /api/artifacts/brief/:path/frontmatter`).
  | 'BRIEF_NOT_FOUND'
  | 'IMMUTABLE_FIELD'
  // 2.2.47 (M36 `7kzxldee`) — the family's shared refusal of a field value on the same route.
  | 'INVALID_FIELD_VALUE'
  // 2.2.47 (M23 `z0xgexf6`) — a patch state transition refused from the state found under the per-path lock.
  | 'PATCH_TRANSITION_DENIED';

/**
 * A failure carrying the code the SERVER used.
 *
 * `code` is a plain string rather than {@link AgentErrorCode}: since 0.2.13 the
 * same transport carries every catalog operation, and narrowing the field would
 * force each new operation's codes into this union — the exact "declare it in
 * two places" pattern the release exists to remove. {@link AgentErrorCode}
 * stays as the documented set for the agent flow.
 */
export class AgentError extends Error {
  constructor(
    public code: string,
    message: string,
    public hint?: string,
    /** Extra fields for the stderr envelope (e.g. `threadId` of a thread created before the failure). */
    public details?: Record<string, unknown>,
  ) {
    super(message);
    this.name = 'AgentError';
  }
}

/**
 * Encode an artifact path for a URL path segment, refusing traversal FIRST.
 *
 * ## Why this is one function rather than an encode at each call site
 *
 * A relative artifact path (a brief under the `briefs` root, a plan under the `plans` root)
 * used to be read in this process, where `assertSafeRelPath` refused `..` before
 * anything opened. Once the read moved to the server, the obvious translation —
 * `p.split('/').map(encodeURIComponent).join('/')` — looks like it carries the
 * path verbatim and does not:
 *
 *   - `encodeURIComponent` leaves `..` alone. It is not a reserved character,
 *     so there is nothing for it to escape.
 *   - WHATWG URL resolution, inside `fetch`, then COLLAPSES the dot segments
 *     before the request goes out.
 *
 * So `../../config` appended to `/api/projects/<id>/artifacts/brief/` is sent as
 * `/api/projects/<id>/config` — a different, existing endpoint that answers 200.
 * The command prints an object with none of the fields it expected and exits 0.
 * The traversal is not refused by the server because the server never sees it.
 *
 * An absolute path is refused for the same reason: a leading `/` resets the
 * resolution to the origin.
 */
export function encodeArtifactPath(p: string): string {
  /**
   * `.` is NORMALIZED away; `..` is refused.
   *
   * Only the second one escapes. A `.` segment resolves to the directory it is
   * already in, so `./x.md` and `x.md` name the same file — and `path.join`,
   * shell completion and hand-typed paths all produce the first spelling
   * routinely. Refusing it made `c4s get-brief ./0-2-12-to-0-2-13.md` exit 4
   * with "escapes the artifact directory", which is both a refusal of something
   * safe and a false description of it.
   *
   * It also split the channels. `assertSafeRelPath`, which guards the same
   * paths server-side, runs `path.normalize` first — so `create-patch --brief
   * ./x.md` (the path travels in a POST body) succeeded while `get-brief
   * ./x.md` on the identical string failed. Two answers for one input is the
   * drift this release exists to remove; normalizing here makes both channels
   * agree, and agree with the filesystem.
   *
   * Empty segments go too: `a//b.md` is `a/b.md` everywhere except in a URL,
   * where the empty segment survives and addresses nothing.
   */
  const segments = p.split('/').filter((s) => s !== '.' && s !== '');
  if (p.startsWith('/') || segments.some((s) => s === '..')) {
    throw new AgentError(
      'INVALID_ARGS',
      `path '${p}' escapes the artifact directory`,
      'give a path relative to the artifact directory, with no `..` segments',
    );
  }
  if (segments.length === 0) {
    throw new AgentError(
      'INVALID_ARGS',
      `path '${p}' names no artifact`,
      'give a path relative to the artifact directory',
    );
  }
  return segments.map(encodeURIComponent).join('/');
}

/**
 * Resolve `baseUrl` + `projectId` from `--server`/`--project`/`--workspace`.
 *
 * 2.1.0 contract:
 *  - `--project <id>` is the registry id; without it the CLI walks up from cwd.
 *  - `--server <url>` gives ONLY the address (a remote server) and REQUIRES `--project <id>` — a remote registry cannot be walked
 *    locally. `--server` without `--project` → INVALID_ARGS before any request.
 *  - Local discovery: project → workspace (0/1/N) → the workspace's LOCAL address
 *    (loopback `:defaultPort`, or a concrete `bindHost`) — never `config.json`,
 *    never `publicUrl`, so a reverse proxy cannot lock the local CLI out.
 *    2.1.112 (M11 `euyb84yv`): a server started with `--port <n>` persists
 *    `n` as the selected entry's `defaultPort`, so that port IS the local
 *    address discovery reads — no `--server` is needed to reach it.
 * Every URL is prefixed `/api/projects/<id>`, because a server serves N projects.
 *
 * The only files the `c4s` process reads locally: `.claude4spec/config.json`
 * (the marker, existence only), `~/.claude4spec/workspaces.json`, the
 * `<home>/.claude4spec/workspace.json` of every registered workspace with a
 * home, and files named in argv. They serve to FIND the server, never to read
 * content.
 */
export async function resolveServer(params: {
  project?: string;
  workspace?: string;
  server?: string;
  /** 2.1.53 — who is asking; only `cli` gets the registry-wide 0/1/N rule. */
  channel?: 'cli' | 'mcp' | 'internal';
}): Promise<{ baseUrl: string; apiBase: string; projectId: string; workspaceName?: string }> {
  let baseUrl: string;
  let projectId: string;
  let workspaceName: string | undefined;
  if (params.server) {
    if (!params.project) {
      throw new AgentError(
        'INVALID_ARGS',
        '--server requires --project <id>: the registry of a remote server cannot be walked locally',
        'pass --project <id>',
      );
    }
    baseUrl = params.server.replace(/\/+$/, '');
    projectId = params.project;
  } else {
    let resolved;
    try {
      resolved = resolveWorkspaceProject({
        project: params.project,
        workspace: params.workspace,
        ...(params.channel ? { channel: params.channel } : {}),
      });
    } catch (err) {
      if (err instanceof WorkspaceResolveError) {
        throw new AgentError(err.code, err.message, err.hint);
      }
      throw err;
    }
    baseUrl = resolved.localUrl;
    projectId = resolved.projectId;
    workspaceName = resolved.workspaceName;
  }
  const apiBase = `${baseUrl}/api/projects/${encodeURIComponent(projectId)}`;
  return { baseUrl, apiBase, projectId, ...(workspaceName !== undefined ? { workspaceName } : {}) };
}

/**
 * 2.1.0 — one read against a server given by `--server <url>`, before a local
 * write (`fs-scoped` commands such as `c4s install-skills`): confirms `id` is
 * one of the server's projects and returns the name of the workspace it serves.
 */
export async function confirmRemoteProject(
  server: string,
  projectId: string,
): Promise<{ workspace: string; projectType?: string }> {
  const baseUrl = server.replace(/\/+$/, '');
  let res: Response;
  try {
    res = await fetch(`${baseUrl}/api/workspace`);
  } catch {
    throw new AgentError('SERVER_NOT_RUNNING', `no claude4spec server responding at ${baseUrl}`);
  }
  let body: unknown;
  try {
    body = await res.json();
  } catch {
    body = null;
  }
  const ws = body as { name?: unknown; projects?: Array<{ id?: unknown; projectType?: unknown }> } | null;
  if (!res.ok || !ws || typeof ws.name !== 'string' || !Array.isArray(ws.projects)) {
    throw new AgentError('SERVER_NOT_RECOGNIZED', `process at ${baseUrl} is not a claude4spec server`);
  }
  const ids = ws.projects.map((p) => p.id).filter((id): id is string => typeof id === 'string');
  if (!ids.includes(projectId)) {
    throw new AgentError(
      'PROJECT_NOT_IN_WORKSPACE',
      `the server at ${baseUrl} does not serve project '${projectId}'; available ids: ${ids.join(', ') || '(none)'}`,
    );
  }
  // 2.1.77 (M22 `8tvwx2ry`): the type the server lists for the project (absent = `spec`).
  const listed = ws.projects.find((p) => p.id === projectId)?.projectType;
  return { workspace: ws.name, ...(typeof listed === 'string' ? { projectType: listed } : {}) };
}

/**
 * M31 identity health-check: `GET /api/projects/<id>/config` must answer with a
 * claude4spec config shape (`isConfigShape`: the `name` / `$schemaVersion` /
 * `configHash` triple, 2.1.90). Five disjoint outcomes:
 *   connection refused              → SERVER_NOT_RUNNING
 *   not a c4s shape                 → SERVER_NOT_RECOGNIZED
 *   404 with a c4s envelope         → PROJECT_NOT_IN_WORKSPACE
 *   other non-2xx with an envelope  → the envelope's code (e.g. PROJECT_BUILD_FAILED)
 *   200 config                      → OK
 *
 * 0.2.13 item 24 runs this before EVERY `server-delegating` operation, not only
 * before an agent turn. The reason is the same one that made it worth having at
 * all: without it, "no server" and "wrong server" and "project not registered
 * here" all arrive as an unreadable failure from whatever call happened to go
 * first, and only one of the three is fixed by starting a server.
 */
export async function healthCheck(baseUrl: string, apiBase: string, workspaceName?: string): Promise<void> {
  let res: Response;
  try {
    res = await fetchWaitingForServer(`${apiBase}/config`);
  } catch {
    throw new AgentError(
      'SERVER_NOT_RUNNING',
      // 2.1.53 — the message names the workspace whose server is missing, when
      // the address came from the registry (`--server` has no workspace to name).
      workspaceName !== undefined
        ? `no claude4spec server for workspace \`${workspaceName}\` at \`${baseUrl}\``
        : `no claude4spec server responding at ${baseUrl}`,
      workspaceName !== undefined
        ? 'start it with `npx @inharness-ai/claude4spec`, or pass --server <url>'
        : 'start it with `npx @inharness-ai/claude4spec` (or check the --server address)',
    );
  }
  let body: unknown;
  try {
    body = await res.json();
  } catch {
    throw new AgentError(
      'SERVER_NOT_RECOGNIZED',
      `process at ${baseUrl} responded but not with a claude4spec config`,
    );
  }
  if (res.status === 404 && isC4sErrorEnvelope(body)) {
    const err = (body as { error: { code?: string; message?: string } }).error;
    throw new AgentError(
      'PROJECT_NOT_IN_WORKSPACE',
      err.message ?? `project not registered in the workspace served at ${baseUrl}`,
      'register it: POST /api/workspace/projects or run `npx @inharness-ai/claude4spec` in the project',
    );
  }
  // A non-2xx carrying a c4s error envelope means the server IS claude4spec but
  // this project failed to build (e.g. 500 PROJECT_BUILD_FAILED). Surface its own
  // code/message instead of masking it as "not a claude4spec server" — otherwise a
  // bad config.json (e.g. an unselectable writingStyle) looks like a missing server.
  if (!res.ok && isC4sErrorEnvelope(body)) {
    const err = (body as { error: { code?: string; message?: string; hint?: string } }).error;
    throw new AgentError(
      err.code ?? 'PROJECT_BUILD_FAILED',
      err.message ?? `project at ${baseUrl} failed to build`,
      err.hint,
    );
  }
  if (!res.ok || !isConfigShape(body)) {
    throw new AgentError(
      'SERVER_NOT_RECOGNIZED',
      `process at ${baseUrl} is not a claude4spec server (unexpected GET ${apiBase}/config shape)`,
    );
  }
}

/**
 * 2.1.116 (M11 `euyb84yv`, `hy4dlema`) — the global `--wait-server <sekundy>`.
 *
 * The dispatcher sets it once per process from argv; every health-check of the
 * process reads it — the project one above and the workspace one below, and so
 * every `server-delegating` and `workspace-delegating` command, whichever path
 * reaches its health-check (the delegate verbs, the agent flow, mark-brief-
 * implemented). It changes ONE outcome only: a refused connection is retried
 * until a server listens or the limit passes, and then the health-check answers
 * `SERVER_NOT_RUNNING` as before. A foreign process, a 404 of the projects layer
 * or a build failure answer at once, with or without the flag. Nothing here
 * starts a server: the command waits for one somebody else started.
 */
let serverWaitMs = 0;

/** Pause between two attempts while waiting for a server to listen. */
const SERVER_WAIT_POLL_MS = 200;

/** Set the `--wait-server` limit, in seconds; `0` (the default) waits for nothing. */
export function setServerWaitSeconds(seconds: number): void {
  serverWaitMs = Number.isFinite(seconds) && seconds > 0 ? Math.round(seconds * 1000) : 0;
}

/** The current `--wait-server` limit in milliseconds (test seam). */
export function serverWaitLimitMs(): number {
  return serverWaitMs;
}

/**
 * `fetch(url)` that, under `--wait-server`, retries a request that never got a
 * response (the server not listening yet) until the limit passes; then the last
 * failure is rethrown for the caller to map onto `SERVER_NOT_RUNNING`. Any HTTP
 * response — whatever its status — ends the wait at once.
 */
async function fetchWaitingForServer(url: string): Promise<Response> {
  const deadline = Date.now() + serverWaitMs;
  for (;;) {
    try {
      return await fetch(url);
    } catch (err) {
      const left = deadline - Date.now();
      if (left <= 0) throw err;
      await new Promise<void>((resolve) => setTimeout(resolve, Math.min(SERVER_WAIT_POLL_MS, left)));
    }
  }
}

/**
 * 2.1.116 (M11 `euyb84yv`, variant `workspace-delegating`) — the health-check
 * of a command that names no project: `GET /api/workspace`, the workspace-level
 * route OUTSIDE the `/api/projects/:id` prefix. Two outcomes besides OK:
 *   connection refused (after `--wait-server`, when given) → SERVER_NOT_RUNNING
 *   anything but a JSON object with `name` (string) and `projects` (array)
 *                                                        → SERVER_NOT_RECOGNIZED
 * There is no `PROJECT_NOT_IN_WORKSPACE` here: the variant addresses no project.
 */
export async function workspaceHealthCheck(baseUrl: string, workspaceName?: string): Promise<void> {
  let res: Response;
  try {
    res = await fetchWaitingForServer(`${baseUrl}/api/workspace`);
  } catch {
    throw new AgentError(
      'SERVER_NOT_RUNNING',
      workspaceName !== undefined
        ? `no claude4spec server for workspace \`${workspaceName}\` at \`${baseUrl}\``
        : `no claude4spec server responding at ${baseUrl}`,
      'start it with `npx @inharness-ai/claude4spec` in the workspace home',
    );
  }
  let body: unknown;
  try {
    body = await res.json();
  } catch {
    body = null;
  }
  if (!res.ok || !isWorkspaceShape(body)) {
    throw new AgentError(
      'SERVER_NOT_RECOGNIZED',
      `process at ${baseUrl} is not a claude4spec server (unexpected GET ${baseUrl}/api/workspace shape)`,
    );
  }
}

/** The fingerprint of `GET /api/workspace`: `name` (string) and `projects` (array); extra keys do not break it. */
export function isWorkspaceShape(body: unknown): boolean {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return false;
  const w = body as Record<string, unknown>;
  return typeof w.name === 'string' && Array.isArray(w.projects);
}

function isC4sErrorEnvelope(body: unknown): boolean {
  if (!body || typeof body !== 'object') return false;
  const e = (body as { error?: unknown }).error;
  return !!e && typeof e === 'object' && typeof (e as { code?: unknown }).code === 'string';
}

/**
 * 2.1.90 (M11 `euyb84yv`) — the identity fingerprint is the triple the config
 * read guarantees in EVERY project type (M26 `ournm78e`, DTO
 * `app-config-response`): a JSON object with `name` (string), `$schemaVersion`
 * (number) and `configHash` (string). Capability-gated keys (`roots`,
 * `writingStyle`, …) are not part of it — a codebase project answers without
 * them, and their absence means "no such capability", not "a foreign process".
 * Values beyond the types are not checked and extra keys do not break it.
 */
export function isConfigShape(body: unknown): boolean {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return false;
  const c = body as Record<string, unknown>;
  return (
    typeof c.name === 'string' &&
    typeof c.$schemaVersion === 'number' &&
    typeof c.configHash === 'string'
  );
}

/**
 * Distinguishes genuine connection-refused from other fetch failures (e.g. a
 * client-side timeout) — only the former legitimately means "not running".
 */
function throwOnFetchFailure(err: unknown, url: string): never {
  const code = (err as { cause?: { code?: string } } | undefined)?.cause?.code;
  if (code === 'ECONNREFUSED') {
    throw new AgentError('SERVER_NOT_RUNNING', `request to ${url} failed (connection refused)`);
  }
  throw err;
}

/** Read the response, propagating `{ error: { code, message, hint } }` on non-2xx. */
async function readJson(res: Response, url: string): Promise<unknown> {
  let body: unknown = {};
  try {
    body = await res.json();
  } catch {
    /* empty / non-JSON body — handled below by !res.ok */
  }
  if (!res.ok) {
    const err = ((body as { error?: unknown })?.error ?? {}) as {
      code?: string;
      message?: string;
      hint?: string;
    };
    throw new AgentError(
      err.code ?? 'AGENT_ERROR',
      err.message ?? `request to ${url} failed with HTTP ${res.status}`,
      err.hint,
    );
  }
  return body;
}

/**
 * Unwrap the `{ data }` envelope when there is one.
 *
 * REST answers are not uniform here and were not made uniform by this release:
 * `POST /api/patches` answers `{ data: … }`, while the operation renderings
 * answer the core's envelope bare (`{ items, total, hasMore }`). Unwrapping when
 * present and passing through otherwise is what lets one verb serve both without
 * each command knowing which kind it called.
 */
function unwrap(body: unknown): unknown {
  if (body && typeof body === 'object' && 'data' in (body as Record<string, unknown>)) {
    return (body as Record<string, unknown>).data;
  }
  return body;
}

/**
 * GET JSON. Added in 0.2.13 — before it, nothing the CLI did was a read over
 * HTTP.
 *
 * Returns `unknown` rather than `Record<string, unknown>` because a rendered
 * operation may legitimately answer with an array (`find-references` did, for
 * one), and a signature that promised an object would push every command into a
 * cast.
 */
export async function getJson(url: string): Promise<unknown> {
  let res: Response;
  try {
    res = await fetch(url);
  } catch (err) {
    throwOnFetchFailure(err, url);
  }
  return unwrap(await readJson(res, url));
}

/** POST JSON; on non-2xx propagates the endpoint's `{ error: { code, message } }`. */
export async function postJson(
  url: string,
  payload: unknown,
  opts?: { dispatcher?: Dispatcher },
): Promise<Record<string, unknown>> {
  let res: Response;
  try {
    res = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(payload),
      ...(opts?.dispatcher ? { dispatcher: opts.dispatcher } : {}),
    });
  } catch (err) {
    throwOnFetchFailure(err, url);
  }
  return (unwrap(await readJson(res, url)) ?? {}) as Record<string, unknown>;
}

/** PATCH JSON — mirror of {@link postJson}. */
export async function patchJson(url: string, payload: unknown): Promise<Record<string, unknown>> {
  let res: Response;
  try {
    res = await fetch(url, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(payload),
    });
  } catch (err) {
    throwOnFetchFailure(err, url);
  }
  return (unwrap(await readJson(res, url)) ?? {}) as Record<string, unknown>;
}
