import { CliError } from './errors.js';

export interface ParsedArgs {
  command: string | null;
  positional: string[];
  flags: Map<string, string | boolean>;
  /**
   * 2.1.11 — every value a flag was given, in order. `flags` stays last-wins for
   * the commands that read one value; a REPEATABLE flag (`c4s release-diff
   * --paths p1 --paths p2`) reads all of them here.
   */
  multi: Map<string, string[]>;
  project?: string;
  /** M31: workspace selector — disambiguates a cwd registered in N workspaces. */
  workspace?: string;
  format: 'json' | 'text';
  compact: boolean;
  sortKeys: boolean;
}

// `force`/`no-install` (M38 `create-plugin`) must be declared here: without it
// `c4s create-plugin --force my-plugin` swallows the positional as the flag's value.
const KNOWN_BOOLEAN_FLAGS = new Set([
  'compact',
  'sort-keys',
  'help',
  'version',
  'force',
  'no-install',
  // 0.2.6 — declared for the same reason: `c4s get-sections --include-subtree
  // --anchors a,b` must not swallow the next token as this flag's value.
  'include-subtree',
  'include-tag-matches',
  'with-counts',
  // 2.1.11 — `c4s release-diff --summary-only --limit 3` must not swallow `--limit`'s neighbour.
  'summary-only',
  // `c4s run-workflow --new <nazwa> <artefakt>` must not swallow the name as its value.
  'new',
  // `c4s run-workflow --wait <nazwa> <artefakt>` must not swallow the name as its value.
  'wait',
  // 2.1.129 — `c4s run-workflow --draft <workflow> <artefakt>` must not swallow the id as its value.
  'draft',
  // 2.2.43 (M66) — `c4s run-workflow --queue <workflow> <artefakt>` must not swallow the id as its value.
  'queue',
  // 2.1.112 (M31) — `c4s convert-to-workspace --yes --cwd <dir>` must not swallow `--cwd`'s neighbour.
  'yes',
  // 2.1.134 (M66) — `c4s run-overview --stat <id>` must not swallow the run id as its value.
  'stat',
]);

export function parseArgs(argv: string[]): ParsedArgs {
  const result: ParsedArgs = {
    command: null,
    positional: [],
    flags: new Map(),
    multi: new Map(),
    format: 'json',
    compact: false,
    sortKeys: false,
  };

  let i = 0;
  if (argv[0] && !argv[0].startsWith('-')) {
    result.command = argv[0];
    i = 1;
  }

  for (; i < argv.length; i++) {
    const token = argv[i];
    if (!token) continue;
    if (!token.startsWith('--')) {
      result.positional.push(token);
      continue;
    }
    const eqIdx = token.indexOf('=');
    const name = eqIdx >= 0 ? token.slice(2, eqIdx) : token.slice(2);
    let value: string | boolean;
    if (eqIdx >= 0) {
      value = token.slice(eqIdx + 1);
    } else if (KNOWN_BOOLEAN_FLAGS.has(name)) {
      value = true;
    } else {
      const next = argv[i + 1];
      if (next === undefined || next.startsWith('--')) {
        value = true;
      } else {
        value = next;
        i++;
      }
    }
    result.flags.set(name, value);
    if (typeof value === 'string') result.multi.set(name, [...(result.multi.get(name) ?? []), value]);
  }

  const format = result.flags.get('format');
  if (typeof format === 'string') {
    if (format !== 'json' && format !== 'text') {
      throw new CliError('INVALID_ARGS', `--format must be 'json' or 'text', got '${format}'`);
    }
    result.format = format;
  }

  if (result.flags.get('compact') === true) result.compact = true;
  if (result.flags.get('sort-keys') === true) result.sortKeys = true;
  const project = result.flags.get('project');
  if (typeof project === 'string') result.project = project;
  const workspace = result.flags.get('workspace');
  if (typeof workspace === 'string') result.workspace = workspace;

  return result;
}

/**
 * 2.1.23 — the argv parser's own rule, for EVERY command whatever its execution
 * mode: argv that cannot be READ ends locally in `INVALID_ARGS`, before the
 * command settles its operation and before it addresses the server. A flag that
 * takes a value (anything outside `KNOWN_BOOLEAN_FLAGS`) given without one is
 * unreadable argv; so is a value that does not convert to the flag's declared
 * type (`optionalInt` below). `INVALID_ARGUMENT` stays for argv that was read
 * but contradicts the command's contract (missing required flag, unknown flag…).
 */
export function assertFlagValues(args: ParsedArgs): void {
  for (const [name, value] of args.flags) {
    if (value === true && !KNOWN_BOOLEAN_FLAGS.has(name)) {
      throw new CliError('INVALID_ARGS', `--${name} requires a value`);
    }
  }
}

export function requireString(args: ParsedArgs, flag: string): string {
  const v = args.flags.get(flag);
  if (typeof v !== 'string' || !v) {
    throw new CliError('INVALID_ARGS', `--${flag} is required`);
  }
  return v;
}

export function optionalString(args: ParsedArgs, flag: string): string | undefined {
  const v = args.flags.get(flag);
  if (typeof v === 'string' && v) return v;
  // 2.1.23 — a valueless flag is unreadable argv, not an absent one.
  if (v === true) throw new CliError('INVALID_ARGS', `--${flag} requires a value`);
  return undefined;
}

/**
 * 0.2.99 — `optionalString` for a flag whose EMPTY value the server must judge.
 *
 * `optionalString` folds `--flag ""` into "absent", which is right where absence
 * and emptiness mean the same thing. It is wrong where they mean opposite things:
 * `c4s list-skills --context-type ""` would silently list the WHOLE registry, and
 * `--file ""` would open the whole package, while REST and MCP answer
 * `INVALID_ARGUMENT` for the same input. One taxonomy on four channels means the
 * empty value has to travel.
 *
 * A VALUELESS flag (`--context-type` as the last token) is a different failure and
 * stays local: nothing was passed, so there is nothing for the server to judge.
 */
export function optionalRawString(args: ParsedArgs, flag: string): string | undefined {
  const v = args.flags.get(flag);
  if (v === undefined) return undefined;
  if (typeof v !== 'string') {
    throw new CliError('INVALID_ARGS', `--${flag} requires a value`);
  }
  return v;
}

/** Parses `--flag N` as an integer; throws INVALID_ARGS for a non-integer value. Absent flag → undefined. */
export function optionalInt(args: ParsedArgs, flag: string): number | undefined {
  const v = args.flags.get(flag);
  if (v === undefined) return undefined;
  if (typeof v !== 'string' || !/^-?\d+$/.test(v)) {
    throw new CliError('INVALID_ARGS', `--${flag} must be an integer, got '${String(v)}'`);
  }
  return Number(v);
}

/**
 * The two flags every LIST command takes, parsed in one place.
 *
 * 0.2.6 — `--limit`/`--offset` are dispatcher-level flags, not each command's
 * invention: a caller that learned them from `list-entities` must not discover
 * that `search-pages` spells them differently or ignores them. They are absent
 * from exactly two kinds of command, and the absence is decidable from the
 * signature alone: fetch-by-key (`get-entities`, `get-sections` — the caller
 * names the rows, so the valve is the input-length cap plus the response
 * budget) and projections bounded by construction (`catalog`, `describe`).
 *
 * An absent flag stays `undefined` rather than becoming a default here — the
 * core owns the per-operation default limit, and a default injected at the
 * transport would be a second answer to the same question.
 */
export function paginationFrom(args: ParsedArgs): { limit?: number; offset?: number } {
  const limit = optionalInt(args, 'limit');
  const offset = optionalInt(args, 'offset');
  return {
    ...(limit === undefined ? {} : { limit }),
    ...(offset === undefined ? {} : { offset }),
  };
}

/**
 * Refuses flags this command does not honour, instead of ignoring them.
 *
 * Ignoring is the worse failure: `c4s get-entities --slugs a,b,c,d,e --limit 2`
 * that quietly returns five leaves the caller believing the answer was scoped to
 * two, and a script built on that belief is wrong everywhere it is used. It is
 * the same reasoning that makes the section commands refuse `--root-id` rather
 * than drop it — a refusal costs one retry, a silent no-op costs trust in every
 * answer the command ever gave.
 */
export function refuseFlags(
  args: ParsedArgs,
  flags: readonly string[],
  why: string,
  hint = 'run `c4s --help` for which commands paginate',
): void {
  const offending = flags.filter((flag) => args.flags.has(flag));
  if (offending.length === 0) return;
  throw new CliError(
    'INVALID_ARGUMENT',
    `${offending.map((f) => `--${f}`).join(', ')} ${offending.length > 1 ? 'are' : 'is'} not accepted here — ${why}`,
    // The default reads as navigation only for the paging/view refusals that
    // were this helper's first callers; a refusal about something else has to
    // bring its own, or it points the reader at an unrelated part of `--help`.
    hint,
  );
}

export function requireStringList(args: ParsedArgs, flag: string): string[] {
  const raw = requireString(args, flag);
  return raw
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
}

/** Same as `requireStringList`, but returns `undefined` when the flag is absent. */
export function optionalStringList(args: ParsedArgs, flag: string): string[] | undefined {
  const raw = optionalString(args, flag);
  if (raw === undefined) return undefined;
  return raw
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
}

/**
 * 2.1.11 — a comma list whose EMPTY elements travel to the server.
 *
 * `optionalStringList` drops empties, which is right where an empty element is
 * noise. It is wrong for an operation that refuses one (`--slugs a,,b` is
 * `INVALID_SLUGS_FILTER` on every other channel): the server judges the list, so
 * the list has to arrive as written. Elements are trimmed, not filtered.
 */
export function optionalRawStringList(args: ParsedArgs, flag: string): string[] | undefined {
  const raw = optionalRawString(args, flag);
  if (raw === undefined) return undefined;
  return raw.split(',').map((s) => s.trim());
}

/** Every value of a repeatable flag (`--paths p1 --paths p2`), in order; `undefined` when absent. */
export function repeatedStrings(args: ParsedArgs, flag: string): string[] | undefined {
  if (!args.flags.has(flag)) return undefined;
  const values = args.multi.get(flag);
  // `flags` is last-wins: `true` there means the LAST occurrence had no value
  // (`--paths a --paths`), which `multi` does not record — refuse it rather than
  // answer for the occurrences that did.
  if (!values || values.length === 0 || args.flags.get(flag) === true) {
    throw new CliError('INVALID_ARGS', `--${flag} requires a value`);
  }
  return values;
}

/**
 * Flags every command accepts, whatever its own set — the dispatcher's.
 * 2.1.116 (M11 `hy4dlema`): `wait-server` joins them; the mode branch refuses
 * it where there is no server to wait for (`assertExecutionModeSelectors`).
 */
export const GLOBAL_FLAGS: readonly string[] = [
  'project',
  'workspace',
  'server',
  'format',
  'compact',
  'sort-keys',
  'help',
  'wait-server',
];

/**
 * 2.1.116 (M11 `hy4dlema`, `euyb84yv`) — the global `--wait-server <sekundy>`:
 * how long the health-check waits for a server to start listening. A
 * non-negative number of seconds (a fraction is allowed); absent → `0`, no
 * wait. Anything else is unreadable argv, `INVALID_ARGS`, before any server is
 * addressed.
 */
export function waitServerSeconds(args: ParsedArgs): number {
  const v = args.flags.get('wait-server');
  if (v === undefined) return 0;
  if (typeof v !== 'string' || !/^\d+(\.\d+)?$/.test(v.trim())) {
    throw new CliError(
      'INVALID_ARGS',
      `--wait-server must be a non-negative number of seconds, got '${String(v)}'`,
      'pass --wait-server <seconds>, e.g. --wait-server 30',
    );
  }
  return Number(v.trim());
}

/**
 * 2.1.53 — the dispatcher's boundary: a flag outside the command's list is
 * unreadable argv, refused LOCALLY with `INVALID_ARGS` before any server is
 * addressed, for every execution mode. `INVALID_ARGUMENT` stays the core's code
 * for an argument that contradicts the operation's contract.
 */
export function assertKnownFlags(args: ParsedArgs, command: { name: string; flags: readonly string[] }): void {
  const unknown = [...args.flags.keys()].filter((f) => !command.flags.includes(f) && !GLOBAL_FLAGS.includes(f));
  if (unknown.length === 0) return;
  const listing = command.flags.length
    ? `legal flags: ${command.flags.map((f) => `--${f}`).join(', ')}`
    : 'this command takes no flags of its own';
  throw new CliError(
    'INVALID_ARGS',
    `${command.name}: unknown flag${unknown.length > 1 ? 's' : ''} ${unknown.map((f) => `--${f}`).join(', ')} — ${listing}`,
    listing,
  );
}

/**
 * 2.1.11 — a command whose flag set IS its operation's parameter set refuses
 * any other flag, and a missing required one, LOCALLY: nothing is sent, and the
 * message lists the legal flags. An ignored flag would answer a different query
 * than the one asked — and so would a flag given twice that is not `repeatable`:
 * `flags` is last-wins, so `--slugs a --slugs b` would silently drop `a`.
 */
export function assertFlagSet(
  args: ParsedArgs,
  command: string,
  spec: { required: readonly string[]; optional: readonly string[]; repeatable?: readonly string[] },
): void {
  const legal = [...spec.required, ...spec.optional];
  const listing = `legal flags: ${legal.map((f) => `--${f}`).join(', ')}`;
  const unknown = [...args.flags.keys()].filter((f) => !legal.includes(f) && !GLOBAL_FLAGS.includes(f));
  if (unknown.length > 0) {
    // 2.1.53 — an unknown flag is unreadable argv (`INVALID_ARGS`), the same
    // code the dispatcher gives it; the other refusals below stay the
    // operation-contract `INVALID_ARGUMENT`.
    throw new CliError(
      'INVALID_ARGS',
      `${command}: unknown flag${unknown.length > 1 ? 's' : ''} ${unknown.map((f) => `--${f}`).join(', ')} — ${listing}`,
      listing,
    );
  }
  const missing = spec.required.filter((f) => {
    const v = args.flags.get(f);
    return typeof v !== 'string' || v === '';
  });
  if (missing.length > 0) {
    throw new CliError(
      'INVALID_ARGUMENT',
      `${command}: missing required flag${missing.length > 1 ? 's' : ''} ${missing.map((f) => `--${f}`).join(', ')} — ${listing}`,
      listing,
    );
  }
  const repeated = legal.filter(
    (f) => !(spec.repeatable ?? []).includes(f) && (args.multi.get(f)?.length ?? 0) > 1,
  );
  if (repeated.length > 0) {
    throw new CliError(
      'INVALID_ARGUMENT',
      `${command}: ${repeated.map((f) => `--${f}`).join(', ')} given more than once — pass it once (lists are comma-separated)`,
      listing,
    );
  }
  if (args.positional.length > 0) {
    throw new CliError('INVALID_ARGUMENT', `${command} takes no positional arguments — ${listing}`, listing);
  }
}
