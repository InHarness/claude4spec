import type { ParsedArgs } from './args.js';
import { CliError, type CliErrorCode } from './errors.js';

/**
 * L14 — CLI Commands. Each command a module contributes to the `c4s` bin
 * is one of these; `src/bin/c4s.ts` holds no domain logic, only dispatch.
 *
 * `executionMode` is a mandatory declaration — it determines the command's
 * environment requirements and error surface:
 *   - `server-delegating` — renders a catalog operation by calling the owning
 *                           module's SERVER ROUTE under `/api/projects/:id/…`.
 *                           Requires a live server and a health-check. Since
 *                           0.2.13 this is nearly every command.
 *   - `fs-scoped`         — operates on the process CWD, no server, no db-slot.
 *   - `registry-write`    — mutates `~/.claude4spec/workspaces.json` directly (M31
 *                           `trust-plugins`): no project resolution, no db-slot, no
 *                           server; the project record is created on demand rather
 *                           than looked up. Never the committed `workspace.json`
 *                           of a home — the CLI does not write it.
 *   - `registry-read`     — server-free READ of the same global registry, with the
 *                           `workspace.json` of every registered home (M31
 *                           `list-workspaces`): no server, no db-slot, no project
 *                           `cwd` files, no project/workspace resolver. The mirror
 *                           of `registry-write` minus the write path, and without
 *                           its advisory lock — a whole-file read has nothing to
 *                           lose to a race. It exists because the question it
 *                           answers ("which server do I even start?") conditions
 *                           starting a server, so it cannot be delegated to one.
 *   - `scaffold`          — server-free bootstrap of a NEW directory under the CWD
 *                           (M38 `create-plugin`). The only mode that runs outside
 *                           any specification project: no `--project`
 *                           walk-up to `.claude4spec/`, no db-slot, no health-check,
 *                           and the shared `--project` / `--workspace` / `--server`
 *                           selectors do not apply. From the M11 runtime it inherits
 *                           only the error envelope, `codeToExit` and the output
 *                           formats.
 *   - `home-write`        — server-free write under a workspace HOME directory named
 *                           by the command's OWN flag (M11 `e6zl4ble`): the home's
 *                           `workspace.json`, the machine registry and the slots.
 *                           No server, no health-check, no project/workspace
 *                           resolution — so the shared `--project` / `--workspace` /
 *                           `--server` selectors are REFUSED by the dispatcher
 *                           (`INVALID_ARGS`, before the handler runs) rather than
 *                           silently ignored: the command addresses the home it is
 *                           told to, never one a selector would pick. Like
 *                           `scaffold`, it inherits from the M11 runtime only the
 *                           error envelope, `codeToExit` and the output formats.
 *                           The claim that the CLI reads locally only the marker,
 *                           the registry and `workspace.json` holds for the
 *                           DELEGATING commands; a `home-write` command is outside it.
 *   - `workspace-delegating` — (2.1.116, M11 `e6zl4ble`) wraps a WORKSPACE-level server
 *                           route, outside `/api/projects/:id/…`. No project
 *                           resolution: the home comes from the command's
 *                           `--cwd <home>`, the server from that home's registry
 *                           entry, and the health-check runs on `GET /api/workspace`
 *                           (M11 `euyb84yv`). The shared `--project` / `--workspace` /
 *                           `--server` selectors are refused like for `home-write`.
 *                           It inherits the error envelope, `codeToExit`, the
 *                           formats and the server-reachability codes
 *                           (`WORKSPACE_DELEGATING_CODES`). Not a specification
 *                           operation: such a command names no catalog operation.
 *
 * `registry-read` commands read the whole registry, unless the command declares
 * `--cwd <home>` among its flags — then it narrows the read to that one home
 * (`trust-export`); the dispatcher has nothing to do for it.
 *
 * The global `--wait-server <sekundy>` (M11 `hy4dlema`) belongs to the
 * dispatcher, never to a contribution's `flags`: it is honoured by the two
 * modes whose health-check it lengthens (`WAIT_SERVER_MODES`) and refused with
 * `INVALID_ARGS` by every other mode, which addresses no server to wait for.
 *
 * ## `readonly-reader` is gone (0.2.13, item 23)
 *
 * It named the mode where a command opened `db.sqlite` `readonly: true` and
 * answered from its own discovery core. That made the `c4s` process a second
 * execution locus for operations the server also implemented — the drift this
 * release removes. There is no mode for reading the specification without a
 * server any more, because there is no way to do it.
 *
 * `errorCodes` lists only the codes THIS command contributes to the
 * `CliErrorCode` union beyond the shared codes below.
 */

/**
 * Codes any command may raise before it addresses a server — project selection
 * from the registry. Declared once here rather than repeated per contribution.
 *
 * 0.2.13 dropped `INDEX_NOT_MATERIALIZED` and `SCHEMA_OUT_OF_DATE` from this
 * list: both described the state of a db slot THIS PROCESS had opened, and it
 * no longer opens one. A stale or unmaterialized index is now the server's
 * business, and what the caller sees is whatever the operation answered.
 */
export const SHARED_RESOLVER_CODES: readonly CliErrorCode[] = [
  'PROJECT_NOT_FOUND',
  'PROJECT_ID_NOT_FOUND',
  'AMBIGUOUS_WORKSPACE',
  'AMBIGUOUS_PROJECT',
  // 2.1.58 (M11 `tcs1yuku`): the views of a workspace with a home directory.
  'WORKSPACE_NOT_REGISTERED',
  'WORKSPACE_FILE_INVALID',
];

/**
 * Shared error group for `server-delegating` commands: address resolution plus
 * the health-check's five disjoint outcomes (M05/M31), on top of
 * `SHARED_RESOLVER_CODES`.
 */
export const SERVER_DELEGATING_CODES: readonly CliErrorCode[] = [
  'SERVER_NOT_RUNNING',
  'SERVER_NOT_RECOGNIZED',
  'PROJECT_NOT_IN_WORKSPACE',
  'NOT_FOUND',
  'STREAM_IN_PROGRESS',
  'AGENT_UNAVAILABLE',
  'AGENT_ERROR',
  'TIMEOUT',
  'ABORTED',
];

/**
 * 2.1.116 (M11 `tcs1yuku`) — what a `workspace-delegating` command inherits
 * from the dispatcher: the server-reachability codes of its health-check, and
 * the two refusals of the home its `--cwd` names. No `PROJECT_NOT_IN_WORKSPACE`:
 * the variant addresses no project.
 */
export const WORKSPACE_DELEGATING_CODES: readonly CliErrorCode[] = [
  'SERVER_NOT_RUNNING',
  'SERVER_NOT_RECOGNIZED',
  'WORKSPACE_NOT_REGISTERED',
  'INVALID_ARGS',
];

/** The closed set of execution modes (L14 `mode` enum). */
export type CliExecutionMode =
  | 'server-delegating'
  | 'fs-scoped'
  | 'registry-write'
  | 'registry-read'
  | 'scaffold'
  | 'home-write'
  | 'workspace-delegating';

/** The modes whose health-check `--wait-server` lengthens (M11 `euyb84yv`). */
export const WAIT_SERVER_MODES: readonly CliExecutionMode[] = ['server-delegating', 'workspace-delegating'];

/** The modes that resolve no project, workspace or server through the shared selectors. */
const SELECTOR_FREE_MODES: readonly CliExecutionMode[] = ['home-write', 'workspace-delegating'];

/**
 * The shared selectors a `home-write` command does not take. They resolve a
 * project / workspace / server, and a `home-write` command resolves none: its
 * target is the home directory its own flag names.
 */
export const HOME_WRITE_REFUSED_SELECTORS: readonly string[] = ['project', 'workspace', 'server'];

/**
 * M11 `m11dserv` — the dispatcher's mode branch, run before the handler. For
 * `home-write` and (2.1.116) `workspace-delegating` it refuses the shared
 * selectors LOCALLY with `INVALID_ARGS`; nothing is resolved and no server is
 * addressed, whatever the outcome. 2.1.116: the global `--wait-server` is
 * refused the same way by every mode outside `WAIT_SERVER_MODES`. Every other
 * case passes through unchanged (its handler owns its own resolution).
 */
export function assertExecutionModeSelectors(
  args: ParsedArgs,
  command: Pick<CliCommandContribution, 'name' | 'executionMode'>,
): void {
  if (args.flags.has('wait-server') && !WAIT_SERVER_MODES.includes(command.executionMode)) {
    throw new CliError(
      'INVALID_ARGS',
      `${command.name}: --wait-server is not accepted — a ${command.executionMode} command addresses no server, so there is nothing to wait for`,
      'drop --wait-server; it applies to the commands that talk to a running server',
    );
  }
  if (!SELECTOR_FREE_MODES.includes(command.executionMode)) return;
  const offending = HOME_WRITE_REFUSED_SELECTORS.filter((f) => args.flags.has(f));
  if (offending.length === 0) return;
  const why =
    command.executionMode === 'home-write'
      ? 'a home-write command resolves no project, workspace or server; it writes under the home its own flag names'
      : 'a workspace-delegating command resolves no project or workspace; it finds its server through the home --cwd names';
  throw new CliError(
    'INVALID_ARGS',
    `${command.name}: ${offending.map((f) => `--${f}`).join(', ')} ${offending.length > 1 ? 'are' : 'is'} not accepted — ${why}`,
    `drop ${offending.map((f) => `--${f}`).join(', ')}; run \`c4s --help\` for the command's own flags`,
  );
}

export interface CliCommandContribution {
  /** Command name as typed on the CLI, e.g. `find-references`. */
  name: string;
  executionMode: CliExecutionMode;
  /**
   * The catalog operation this command RENDERS, when it renders one.
   *
   * 0.2.13 item 26 makes a contribution invalid if it renders a catalog
   * operation in any mode other than `server-delegating`, or declares
   * `server-delegating` while rendering none. Neither half of that can be
   * checked without naming the operation: the catalog's `cli` channel cell says
   * only `direct`/`via`/`na`, not which command carries it, and a command's own
   * name is not the operation's (`inline_mention` renders `get_entities`; five
   * XML-tag commands front the same one). See
   * `validateCommandContributions` below.
   *
   * Absent means "renders no catalog operation" — the agent flow, and the
   * server-free modes.
   */
  operation?: string;
  /**
   * OPTIONAL shape of the output payload: the record's fields in order, and the
   * unit one row stands for. A command declares it when it prints records;
   * commands whose only effect is a file write omit it, because there is no
   * record to describe.
   *
   * The shared M11 runtime envelope stays OUTSIDE this slot on purpose:
   * `--format json|text` and `--compact` are how every command's payload is
   * rendered, not something any one of them declares.
   */
  output?: { unit: string; fields: readonly string[] };
  /**
   * 2.1.53 — every flag the command reads, without the shared ones
   * (`GLOBAL_FLAGS`). The dispatcher refuses any other flag LOCALLY with
   * `INVALID_ARGS`, before the server is called, whatever the execution mode.
   * A flag the handler deliberately refuses with its own repair path (a
   * `refuseFlags` entry, `get-page --range` forwarded to the core) belongs
   * here: it is part of the command's contract, answered by the code it names.
   */
  flags: readonly string[];
  /** Error codes contributed to the `CliErrorCode` union by this command specifically. */
  errorCodes: readonly CliErrorCode[];
  /** Delegates to the owning module's server route; the bin itself carries no domain logic. */
  handler: (args: ParsedArgs) => Promise<void>;
  /**
   * 2.1.116 — optional: told of a refusal the dispatcher raises for this
   * command before its handler runs (an unknown flag, an unreadable value), so
   * a command that promises an artifact for every failure (`run-workflow
   * --handoff`) can still write it. It never changes the refusal.
   */
  onDispatchError?: (args: ParsedArgs, err: unknown) => void;
}

/**
 * Commands that are `server-delegating` and legitimately render NO catalog
 * operation.
 *
 * `agent` is not a catalog operation — the catalog's subject is specification
 * CONTENT (or a turn OVER that content addressed as one), and `c4s agent`
 * addresses the agent runtime itself: it creates a thread of any context type
 * and runs a turn on it. (2.1.26: `ask` left this list — the peer consultation
 * is the catalog operation `ask`, whose record renders it in `cli` directly, so
 * its contribution names it like every other rendering does.) `resolve` is the
 * other kind of exception: it reads a local file
 * and delegates its expansion to the M19 embed-expansion core (whose entity
 * reader is `get_entities`), and deliberately has no operation of its own,
 * because an expanded embed hands the consumer a payload where it had an edge.
 *
 * `plugins` (0.2.13 item 25) is the third kind. Its subject is not
 * specification content at all: it reports the LOADER state of the host process
 * — which packages that host admitted, and why it turned the others away. The
 * release keeps the whole plugin/trust surface out of the catalog on purpose,
 * so there is no operation for it to name; what makes it `server-delegating` is
 * that the answer must come from the host that actually mounted the types,
 * which is the entire point of the item.
 *
 * The list is short and has to stay that way. Its purpose is to make each
 * exception a decision someone wrote down, rather than the check quietly
 * admitting anything it does not recognise.
 *
 * (2.1.114: `apply-plan` of 2.1.113 left the list together with the command —
 * a workflow run is now ordered by `run-workflow`, which renders the catalog
 * operation `run_workflow`. 2.1.115: `implement` of 2.1.103 left it the same
 * way — a brief is implemented by `run-workflow brief-implementation`.)
 */
const NON_CATALOG_DELEGATING = new Set([
  'agent',
  'resolve',
  'plugins',
  // 2.1.134 (M66) — the `cli` channels of the overview and the diff of a workflow
  // run. Both render the engine's own readers (`get_run_overview` /
  // `get_run_diff`, the workflow tools), which the operations catalog does not
  // carry; the routes they call are the engine's (`GET /api/workflow-runs/:id`).
  'run-overview',
  'run-diff',
]);

/**
 * Item 26 — the contribution invariant, in both directions.
 *
 * Returns the problems rather than throwing, so a test can report all of them at
 * once instead of one per run.
 */
export function validateCommandContributions(
  commands: readonly CliCommandContribution[],
  isCatalogOperation: (name: string) => boolean,
): string[] {
  const problems: string[] = [];
  for (const c of commands) {
    if (c.executionMode === 'home-write') {
      const selectors = c.flags.filter((f) => HOME_WRITE_REFUSED_SELECTORS.includes(f));
      if (selectors.length > 0) {
        problems.push(
          `${c.name}: mode 'home-write' declares the shared selector flag${selectors.length > 1 ? 's' : ''} ${selectors.map((f) => `--${f}`).join(', ')} — a home-write command names its home with its own flag and takes no --project/--workspace/--server`,
        );
      }
    }
    if (c.executionMode === 'workspace-delegating') {
      const selectors = c.flags.filter((f) => HOME_WRITE_REFUSED_SELECTORS.includes(f));
      if (selectors.length > 0) {
        problems.push(
          `${c.name}: mode 'workspace-delegating' declares the shared selector flag${selectors.length > 1 ? 's' : ''} ${selectors.map((f) => `--${f}`).join(', ')} — a workspace-delegating command names its home with --cwd and takes no --project/--workspace/--server`,
        );
      }
      if (!c.flags.includes('cwd')) {
        problems.push(
          `${c.name}: mode 'workspace-delegating' does not declare --cwd — the home directory it names is how the dispatcher finds the server`,
        );
      }
    }
    if (c.flags.includes('wait-server')) {
      problems.push(`${c.name}: declares --wait-server — a global flag of the dispatcher, never a command's own`);
    }
    if (c.operation !== undefined) {
      if (!isCatalogOperation(c.operation)) {
        problems.push(`${c.name}: declares operation '${c.operation}', which is not in the catalog`);
      }
      if (c.executionMode !== 'server-delegating') {
        // Executing a catalog operation belongs to the server process. A command
        // that renders one in any other mode is a second locus by definition.
        problems.push(
          `${c.name}: renders the catalog operation '${c.operation}' in mode '${c.executionMode}' — a catalog operation is executed by the server, so the mode must be 'server-delegating'`,
        );
      }
    } else if (c.executionMode === 'server-delegating' && !NON_CATALOG_DELEGATING.has(c.name)) {
      problems.push(
        `${c.name}: declares 'server-delegating' but names no catalog operation — either set \`operation\`, or add it to NON_CATALOG_DELEGATING with a reason`,
      );
    }
  }
  return problems;
}
