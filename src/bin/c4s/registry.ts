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

/** The closed set of execution modes (L14 `mode` enum). */
export type CliExecutionMode =
  | 'server-delegating'
  | 'fs-scoped'
  | 'registry-write'
  | 'registry-read'
  | 'scaffold'
  | 'home-write';

/**
 * The shared selectors a `home-write` command does not take. They resolve a
 * project / workspace / server, and a `home-write` command resolves none: its
 * target is the home directory its own flag names.
 */
export const HOME_WRITE_REFUSED_SELECTORS: readonly string[] = ['project', 'workspace', 'server'];

/**
 * M11 `m11dserv` — the dispatcher's mode branch, run before the handler. For
 * `home-write` it refuses the shared selectors LOCALLY with `INVALID_ARGS`;
 * nothing is resolved and no server is addressed, whatever the outcome. Every
 * other mode passes through unchanged (its handler owns its own resolution).
 */
export function assertExecutionModeSelectors(
  args: ParsedArgs,
  command: Pick<CliCommandContribution, 'name' | 'executionMode'>,
): void {
  if (command.executionMode !== 'home-write') return;
  const offending = HOME_WRITE_REFUSED_SELECTORS.filter((f) => args.flags.has(f));
  if (offending.length === 0) return;
  throw new CliError(
    'INVALID_ARGS',
    `${command.name}: ${offending.map((f) => `--${f}`).join(', ')} ${offending.length > 1 ? 'are' : 'is'} not accepted — a home-write command resolves no project, workspace or server; it writes under the home its own flag names`,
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
 * `implement` (2.1.103, M65) is the fourth: it orders the brief implementation
 * loop of the code project's server (`POST /api/implementations`). M65 owns no
 * catalog operation (the loop is a server process, not an operation on
 * specification content), so there is nothing to name.
 *
 * `apply-plan` (2.1.113, M63) is the fifth, for the same reason: it orders a
 * run of the workflow `plan-execution` (`POST /api/workflow-runs`), a server
 * process, and renders no catalog operation (its name deliberately avoids
 * `execute-plan`).
 */
const NON_CATALOG_DELEGATING = new Set(['agent', 'resolve', 'plugins', 'implement', 'apply-plan']);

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
