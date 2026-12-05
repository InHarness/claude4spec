import { Agent, type Dispatcher } from 'undici';
import type { ParsedArgs } from '../args.js';
import { CliError, type CliErrorCode } from '../errors.js';
import { writeOutput } from '../output.js';
import { resolveWorkspaceTarget } from '../delegate.js';
import type { CliCommandContribution } from '../registry.js';
import type {
  WorkspaceNotReadyError,
  WorkspaceReadinessProject,
  WorkspaceReadinessResponse,
} from '../../../shared/workspace-readiness.js';

/**
 * 2.1.116 (M31 `m31cli01`, `m06sqld7`; M11 `e6zl4ble`, `euyb84yv`) — the
 * workspace readiness command, mode `workspace-delegating`:
 *
 *   c4s wait-ready --cwd <home> [--wait-server <s>]
 *
 * The dispatcher's workspace variant finds the server through the registry
 * entry of the home `--cwd` names and health-checks it outside the project
 * prefix (`resolveWorkspaceTarget`); `--wait-server` lengthens only that
 * health-check — the command never starts a server. Then it calls
 * `GET /api/workspace/readiness` (endpoint `get-api-workspace-readiness`) and
 * waits for its answer, however long the builds of the home's projects take.
 *
 * - **200** (DTO `workspace-readiness-response`) → the projects and their states
 *   and the warnings on stdout, exit 0.
 * - **409** (DTO `workspace-not-ready-error`) → the refusal
 *   `WORKSPACE_NOT_READY` in the M11 stderr envelope, carrying every project
 *   and its state (`projects`, `warnings`), with the generic exit `>0`. The
 *   code is the server's, passed through; it is deliberately not in the
 *   contribution's `errorCodes` (the record's own list has no readiness
 *   refusal, M31 `m31cli01`).
 *
 * The last step of the machine build in an empty HOME: `register-home` →
 * `trust-import` → start of the server → `c4s wait-ready --cwd <home>
 * --wait-server <limit>` (M31 `m31cli01`).
 *
 * Not a specification operation (M43 `l3admit0`: the state of the
 * environment) — the contribution names no catalog operation.
 */

/** The readiness route, outside the project prefix. */
export const READINESS_PATH = '/api/workspace/readiness';

/**
 * The readiness waits for every build of the home's repository — longer than
 * undici's default 300 s headers/body timeout of the global `fetch` may allow
 * (the same reason `run-agent.ts` has its own dispatcher). `0` disables both.
 */
const readinessDispatcher: Dispatcher = new Agent({ headersTimeout: 0, bodyTimeout: 0 });

function isProjectRow(v: unknown): v is WorkspaceReadinessProject {
  if (!v || typeof v !== 'object') return false;
  const r = v as Record<string, unknown>;
  return typeof r.projectId === 'string' && typeof r.path === 'string' && typeof r.state === 'string';
}

function isReadinessShape(body: unknown): body is WorkspaceReadinessResponse {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return false;
  const b = body as Record<string, unknown>;
  return Array.isArray(b.projects) && b.projects.every(isProjectRow) && Array.isArray(b.warnings);
}

function isNotReadyShape(body: unknown): body is WorkspaceNotReadyError {
  return (
    isReadinessShape(body) &&
    (body as unknown as Record<string, unknown>).code === 'WORKSPACE_NOT_READY' &&
    typeof (body as unknown as Record<string, unknown>).error === 'string'
  );
}

/**
 * One call of the readiness route on the home's server. Resolves the 200 body;
 * rejects with a `CliError`: `WORKSPACE_NOT_READY` (with `projects` and
 * `warnings` in its details) for the 409, the server's own code for any other
 * refusal, `SERVER_NOT_RUNNING` when the server went away mid-call.
 */
export async function fetchWorkspaceReadiness(
  baseUrl: string,
  dispatcher: Dispatcher = readinessDispatcher,
): Promise<WorkspaceReadinessResponse> {
  const url = `${baseUrl}${READINESS_PATH}`;
  let res: Response;
  try {
    // `dispatcher` is undici's extension of the global fetch's init (as `postJson`).
    res = await fetch(url, { method: 'GET', ...(dispatcher ? { dispatcher } : {}) });
  } catch (err) {
    const code = (err as { cause?: { code?: string } } | undefined)?.cause?.code;
    if (code === 'ECONNREFUSED' || code === 'ECONNRESET' || code === 'UND_ERR_SOCKET') {
      throw new CliError(
        'SERVER_NOT_RUNNING',
        `the server at ${baseUrl} stopped answering while the workspace readiness waited (${code})`,
        'start the server of the workspace home and run c4s wait-ready again',
      );
    }
    throw err;
  }
  let body: unknown = undefined;
  try {
    body = await res.json();
  } catch {
    /* an empty or non-JSON body — handled below */
  }
  if (res.ok) {
    if (isReadinessShape(body)) return { projects: body.projects, warnings: body.warnings };
    throw new CliError(
      'SERVER_NOT_RECOGNIZED',
      `${url} answered ${res.status} with a body that is not a workspace readiness answer`,
      'the server at that address may be of another version — restart it from the same claude4spec install as c4s',
    );
  }
  if (isNotReadyShape(body)) {
    throw new CliError(
      'WORKSPACE_NOT_READY',
      body.error,
      'see `projects` for every project and its state: a failed build carries its reason, a negative overlay verdict means an overlay plugin did not load (c4s plugins-status in that project)',
      { projects: body.projects, warnings: body.warnings },
    );
  }
  const err = ((body as { error?: unknown } | undefined)?.error ?? {}) as {
    code?: string;
    message?: string;
    hint?: string;
  };
  throw new CliError(
    (typeof err.code === 'string' ? err.code : 'AGENT_ERROR') as CliErrorCode,
    typeof err.message === 'string' ? err.message : `request to ${url} failed with HTTP ${res.status}`,
    typeof err.hint === 'string' ? err.hint : undefined,
  );
}

export async function runWaitReady(args: ParsedArgs): Promise<void> {
  if (args.positional.length > 0) {
    throw new CliError(
      'INVALID_ARGS',
      `wait-ready takes no positional arguments, got '${args.positional.join(' ')}'`,
      'c4s wait-ready --cwd <home> [--wait-server <seconds>]',
    );
  }
  // Step 1–3 of the workspace variant: the home, its registry entry, the
  // health-check on GET /api/workspace (lengthened by --wait-server).
  const { baseUrl } = await resolveWorkspaceTarget(args);
  const outcome = await fetchWorkspaceReadiness(baseUrl);
  writeOutput(outcome, args);
}

export const waitReadyCommand: CliCommandContribution = {
  name: 'wait-ready',
  // `workspace-delegating` (M11 `e6zl4ble`): no project resolution — the home
  // from --cwd, the server from its registry entry, a route outside the
  // project prefix. It inherits `WORKSPACE_DELEGATING_CODES` from the
  // dispatcher; it has no readiness refusal of its own in this list.
  executionMode: 'workspace-delegating',
  flags: ['cwd'],
  errorCodes: [],
  handler: runWaitReady,
};
