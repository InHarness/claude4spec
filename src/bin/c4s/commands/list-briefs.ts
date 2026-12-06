import type { ParsedArgs } from '../args.js';
import { optionalInt, optionalString } from '../args.js';
import { delegateGet } from '../delegate.js';
import { CliError } from '../errors.js';
import { writeOutput } from '../output.js';
import { readBriefOrigin, type BriefFrontmatterRaw } from '../../../core/briefs/index.js';
import { SERVER_DELEGATING_CODES, type CliCommandContribution } from '../registry.js';

/**
 *   c4s list-briefs [--limit N] [--offset M] [--status implemented|pending]
 *
 * 0.2.13 — `server-delegating`, over `GET /api/artifacts/brief`. It used to walk
 * `briefsDir` itself and parse every frontmatter, which worked without a server
 * and is exactly the local specification read item 22 removes.
 *
 * The ORDER is the server's, never this command's: `BriefService.listBriefs`
 * returns `generated_at` descending, a tie by `path` (M21 `0kz2u8g7`), the
 * same rows `/briefs` renders for the same filter. This command must not sort.
 *
 * 2.1.121 (cli-command `list-briefs`) — a row is `{ path, title, origin?,
 * implemented, generatedAt }`: `origin` only for a brief that has one.
 *
 * `--status` maps to the route's `?implemented=`; the window is applied here,
 * because that route answers the whole set by design (a project has tens of
 * briefs, not thousands) and paging it server-side would be a second contract
 * for the UI to keep. The window lands on the already sorted AND filtered list,
 * and `total` counts that list before the window, so pages concatenate into the
 * full order.
 */
export async function runListBriefs(args: ParsedArgs): Promise<void> {
  const limit = optionalInt(args, 'limit');
  if (limit !== undefined && limit <= 0) {
    throw new CliError('INVALID_ARGS', '--limit must be > 0');
  }
  const offset = optionalInt(args, 'offset');
  if (offset !== undefined && offset < 0) {
    throw new CliError('INVALID_ARGS', '--offset must be >= 0');
  }
  const status = optionalString(args, 'status');
  if (status !== undefined && status !== 'implemented' && status !== 'pending') {
    throw new CliError('INVALID_ARGS', `--status must be 'implemented' or 'pending', got '${status}'`);
  }

  const rows = (await delegateGet(args, '/artifacts/brief', {
    ...(status === undefined ? {} : { implemented: status === 'implemented' ? 'true' : 'false' }),
  })) as Array<{ path: string; frontmatter: BriefFrontmatterRaw }>;

  const all = rows.map((r) => {
    const fm = (r.frontmatter ?? {}) as Record<string, unknown>;
    const origin = readBriefOrigin(fm);
    const generatedAt = fm.generated_at instanceof Date ? fm.generated_at.toISOString() : String(fm.generated_at ?? '');
    return {
      path: r.path,
      title: typeof fm.title === 'string' ? fm.title : null,
      ...(origin.kind === 'origin' ? { origin: origin.origin } : {}),
      implemented: fm.implemented === true,
      generatedAt,
    };
  });
  const start = offset ?? 0;
  const items = limit === undefined ? all.slice(start) : all.slice(start, start + limit);
  writeOutput({ items, total: all.length }, args);
}

export const listBriefsCommand: CliCommandContribution = {
  name: 'list-briefs',
  operation: 'list_briefs',
  executionMode: 'server-delegating',
  flags: ['status', 'limit', 'offset'],
  errorCodes: [...SERVER_DELEGATING_CODES, 'INVALID_ARGS'],
  handler: runListBriefs,
};
