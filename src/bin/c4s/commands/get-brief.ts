import type { ParsedArgs } from '../args.js';
import { delegateGet } from '../delegate.js';
import { AgentError, encodeArtifactPath } from '../../../core/agent/http.js';
import { CliError, type CliErrorCode } from '../errors.js';
import { writeOutput } from '../output.js';
import { optionalRawString } from '../args.js';
import { SERVER_DELEGATING_CODES, type CliCommandContribution } from '../registry.js';
import { booleanFlag } from './run-overview.js';

/**
 * Wypisuje nagłówek jednego briefu oraz jego treść, konspekt albo trafienia
 * według kontraktu odczytu artefaktu.
 *
 *   c4s get-brief <brief-path> [--range <start>-<end>[,<start>-<end>…]] [--stat]
 *                 [--query <fraza> | --regex <wzorzec>] [--limit <n>] [--offset <n>]
 *                 [--hash <hash>] [--format json|text]
 *
 * `<brief-path>` is relative to the `briefs` root's dir — parity with the `--brief` argument
 * elsewhere.
 *
 * 0.2.13 — `server-delegating`, over `GET /api/artifacts/brief/<path>`.
 *
 * 0.2.40 — `--range` is the artifact read family's window (2.1.8: `c4s get-page`
 * no longer has one — page reads resume through the outline). It is unconditionally available: a brief never enters
 * `section_index`, so a line window is the only way to read a large one through,
 * and there is no root kind for it to be gated on.
 *
 * 2.1.48 (M36 `r2nekhf5`) — the command is the `rest` rendering of `get_brief`,
 * so it reads the detail route's OPERATION projection (`?view=operation`), not
 * the editor's whole-file default. The window and the budget belong to that
 * projection: the bin computes no budget, cuts nothing and does not validate
 * `--range` — the raw value goes to the server, which judges it. When the
 * budget cut the answer, `truncated` + `truncationHint` pass through, the hint
 * rewritten from the route's query spelling into a runnable `c4s get-brief`
 * call with `--range`.
 *
 * 2.2.10 (cli-command `get-brief`, M21 `01ytpznn`, M36 `r2nekhf5`) — the
 * flags are the artifact read contract's seven parameters: `--range` (a list
 * of windows, the route's `<start>:<offset>-<end>` included), `--stat`,
 * `--query` / `--regex` with the hit list's `--limit` / `--offset`, and the
 * version guard `--hash`. Each value goes RAW into the route's query (`--stat`
 * as `stat=true`); the bin validates none of them — `stat` with a pattern, a
 * window past the end, a stale hash (409 `CONTENT_CHANGED`) are the server's
 * refusals, passed through with their code. The hint of a cut answer or of a
 * refusal is rewritten into a `c4s get-brief` call carrying every contract
 * parameter the route's spelling named.
 */
export async function runGetBrief(args: ParsedArgs): Promise<void> {
  const briefPath = args.positional[0];
  if (!briefPath) {
    throw new CliError(
      'INVALID_ARGS',
      'get-brief requires a brief path',
      'usage: c4s get-brief <brief-path>',
    );
  }
  /**
   * The traversal guard stays HERE, and cannot be delegated.
   *
   * `readBriefFs` used to refuse `../..` via `assertSafeRelPath` before reading
   * anything. Moving the read to the server does not move that check with it,
   * because the traversal never arrives at the server as a path:
   * `encodeURIComponent` leaves `..` untouched (it is not a reserved character),
   * and WHATWG URL resolution inside `fetch` collapses the dot segments before
   * the request goes out. So `c4s get-brief ../../config` was rewritten into
   * `GET /api/projects/<id>/config` — a different, existing endpoint, which
   * answers 200 with the project config. The command then printed `{}` (none of
   * `frontmatter`/`body`/`content` are on that payload) and exited 0.
   *
   * A confidently empty answer where the old code refused outright.
   * `encodeArtifactPath` refuses it again, before the URL is built.
   */
  try {
    const encoded = encodeArtifactPath(briefPath);
    const query: Record<string, string> = { view: 'operation' };
    for (const flag of RAW_CONTRACT_FLAGS) {
      const value = optionalRawString(args, flag);
      if (value !== undefined) query[flag] = value;
    }
    if (booleanFlag(args, 'stat')) query.stat = 'true';
    const brief = (await delegateGet(args, `/artifacts/brief/${encoded}`, query)) as Record<string, unknown> & {
      truncationHint?: string;
    };
    // 2.2.10 (spec-operation `get-brief`) — the operation projection answers
    // the payload of the artifact read contract: the header (`path`, `hash`,
    // `frontmatter`, `lines`, `chars`), one view and `truncated`, never `body`
    // or `content`. The command prints it as served; only the hint is rewritten
    // into a call this channel can make.
    writeOutput(
      typeof brief.truncationHint === 'string'
        ? { ...brief, truncationHint: toCliHint(brief.truncationHint, briefPath) }
        : brief,
      args,
    );
  } catch (raw) {
    /**
     * Any `AgentError` becomes a `CliError` carrying the SAME code.
     *
     * `encodeArtifactPath` throws one, and it used to be thrown outside this
     * block — so the traversal refusal reached the bin's generic fallback and
     * was reported as `UNKNOWN_COMMAND`, exit 1. The refusal was correct and its
     * exit status was not, which for a wrapper script is the same bug in a
     * different place: `INVALID_ARGS` is exit 4, and only the mapping says so.
     */
    const err =
      raw instanceof AgentError ? new CliError(raw.code as CliErrorCode, raw.message, raw.hint) : raw;
    if (!(err instanceof CliError)) throw err;
    // 2.1.13: the artifact route answers BRIEF_NOT_FOUND itself (the row's
    // code), which passes through below unchanged. A server from before that
    // still 404s as the generic NOT_FOUND; this command's entire domain is one
    // brief path, so it is re-framed to the brief-specific code.
    // A refused window's hint (`?view=operation&range=…`) is rewritten into a
    // runnable command, like the truncation hint.
    throw new CliError(
      err.code === 'NOT_FOUND' ? 'BRIEF_NOT_FOUND' : err.code,
      err.message,
      toCliHint(err.hint, briefPath),
      err.details,
    );
  }
}

/**
 * The contract parameters whose value travels as written — the flag name is
 * the query parameter's. `stat` is the boolean one, sent as `stat=true`.
 */
const RAW_CONTRACT_FLAGS = ['range', 'query', 'regex', 'limit', 'offset', 'hash'] as const;

/**
 * One `&<param>=<value>` of the route's read-on spelling. Each value has the
 * shape the server writes it in, so the prose after it (`, then with …`, `, or
 * omit …`) is never swallowed: a window list (or a `<placeholder>`), `stat`'s
 * boolean, a count, and an encoded pattern or hash — `encodeURIComponent`
 * leaves no raw `&`, `,` or space in it.
 */
const ROUTE_PARAM =
  '&(?:range=(?:<[^>\\s]+>|\\d+(?::\\d+)?-\\d+(?:,\\d+(?::\\d+)?-\\d+)*)' +
  '|stat=(?:true|false)' +
  '|(?:limit|offset)=\\d+' +
  '|(?:query|regex|hash)=[^&\\s,]+)';
const ROUTE_CALL = new RegExp(`\\?view=operation((?:${ROUTE_PARAM})*)`, 'g');

/**
 * The route writes its read-on call in its query spelling
 * (`?view=operation&range=a-b,c-d`, `a:off-b`, `&stat=true`, `&regex=…&offset=n`)
 * — a call this channel cannot make. The same call as a `c4s get-brief`
 * invocation with the contract's flags is one the caller can run as written
 * (`n9qp5ja7`: never propose a call the channel cannot make): `--range` with
 * the whole list, `--stat`, `--query` / `--regex` with the pattern decoded,
 * `--limit`, `--offset`, `--hash`. Prose around it is left alone.
 */
function toCliHint(hint: string | undefined, briefPath: string): string | undefined {
  if (hint === undefined) return undefined;
  return hint.replace(ROUTE_CALL, (whole, params: string) => {
    const flags: string[] = [];
    for (const pair of params.split('&').slice(1)) {
      const eq = pair.indexOf('=');
      const name = pair.slice(0, eq);
      const raw = pair.slice(eq + 1);
      if (name === 'stat') {
        if (raw === 'true') flags.push('--stat');
        continue;
      }
      let value: string;
      try {
        value = decodeURIComponent(raw);
      } catch {
        return whole;
      }
      flags.push(`--${name} ${isPlaceholder(value) ? value : shellWord(value)}`);
    }
    return [`c4s get-brief ${shellWord(briefPath)}`, ...flags].join(' ');
  });
}

/** A value the hint names rather than gives (`<section.range>`, `…`) — left as written. */
function isPlaceholder(value: string): boolean {
  return /^<[^>]+>$/.test(value) || value === '…';
}

/** A path as one shell word, so the hint runs as written even with a space in the name. */
function shellWord(value: string): string {
  return /^[A-Za-z0-9_./:@%+=,-]+$/.test(value) ? value : `'${value.replace(/'/g, `'\\''`)}'`;
}

export const getBriefCommand: CliCommandContribution = {
  name: 'get-brief',
  operation: 'get_brief',
  executionMode: 'server-delegating',
  flags: ['range', 'stat', 'query', 'regex', 'limit', 'offset', 'hash'],
  errorCodes: [...SERVER_DELEGATING_CODES, 'INVALID_ARGS', 'INVALID_ARGUMENT', 'BRIEF_NOT_FOUND', 'CONTENT_CHANGED'],
  handler: runGetBrief,
};
