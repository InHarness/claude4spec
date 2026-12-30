import type { ParsedArgs } from '../args.js';
import { optionalInt, optionalString } from '../args.js';
import { delegateGet } from '../delegate.js';
import { CliError } from '../errors.js';
import { writeOutput } from '../output.js';
import type { ArtifactListItem } from '../../../shared/entities.js';
import { SERVER_DELEGATING_CODES, type CliCommandContribution } from '../registry.js';

/**
 *   c4s list-patches [--limit N] [--offset M] [--status <pending|applied|rejected>] [--release <name>]
 *
 * 2.1.74 (M23 `h0njz264`) — the `cli` rendering of the catalog operation
 * `list_patches`, `server-delegating` over `GET /api/artifacts/patch`. Zero patch
 * logic in the bin: that route's patch adapter calls `PatchService.listPatches`,
 * the same function the `transagent-tools · list_patches` tool calls, so the
 * filter semantics (2.1.121: the `release` field matched by name among the
 * project's releases; 2.2.47: `state` compared RESOLVED by the `patches` kind
 * contract, the predecessor `applied` included) and the ORDER (`created_at` ascending,
 * ties by `path`, undated last by `path`) are the server's. This command must
 * not filter or sort.
 *
 * - `--release <name>` (a release name, as in `create-patch`) → `?release=`; a
 *   release that does not exist is an empty list, not a refusal.
 * - 2.2.47 (brief §1.6, breaking): `--status <pending|applied|rejected>` →
 *   `?state=<value>` (before: `?applied=true|false`), the patch's resolved
 *   state; the flag's parameter is `state`, type enum. `pending` means only
 *   pending — a rejected patch does not meet it. Any other value is refused
 *   here, before addressing the server, with the same `VALIDATION` code the
 *   server would answer — in the flag's terms (`--status`), listing all three
 *   values. Example: `c4s list-patches --status rejected` (rejected patches,
 *   with the reason in `frontmatter`).
 *
 * The window is the operation's (M39 implicit matrix: default `limit` 50,
 * ceiling 1000, `offset` 0). The route answers the whole filtered, sorted set,
 * so the window lands here on that list: `total` counts it before the window and
 * `hasMore` says whether rows remain after it — pages concatenate into the full
 * order. Each row is the route's `ArtifactListItem` untouched (`path` relative
 * to the patches root; `state`, and `rejected_reason` when rejected, inside
 * `frontmatter`).
 */
/**
 * The operation's window — `DEFAULT_LIMITS.listPatches` and `MAX_LIMIT` of the
 * discovery core — duplicated as numbers, the way `delegate.ts` duplicates
 * `SWEEP_PAGE_SIZE`: a bin command may import only TYPES from
 * `server/discovery/` (M39 — executing a catalog operation belongs to the server
 * process). `brief-patch-commands.test.ts` pins both copies to the live values,
 * so a constant that moves fails there instead of drifting silently.
 */
export const LIST_PATCHES_DEFAULT_LIMIT = 50;
export const LIST_PATCHES_MAX_LIMIT = 1000;

export async function runListPatches(args: ParsedArgs): Promise<void> {
  const rawLimit = optionalInt(args, 'limit');
  if (rawLimit !== undefined && rawLimit <= 0) {
    throw new CliError('INVALID_ARGS', '--limit must be > 0');
  }
  const offset = optionalInt(args, 'offset') ?? 0;
  if (offset < 0) {
    throw new CliError('INVALID_ARGS', '--offset must be >= 0');
  }
  const limit = Math.min(rawLimit ?? LIST_PATCHES_DEFAULT_LIMIT, LIST_PATCHES_MAX_LIMIT);

  const status = optionalString(args, 'status');
  if (status !== undefined && status !== 'pending' && status !== 'applied' && status !== 'rejected') {
    throw new CliError('VALIDATION', `--status must be 'pending', 'applied' or 'rejected', got '${status}'`);
  }
  const release = optionalString(args, 'release');

  const rows = (await delegateGet(args, '/artifacts/patch', {
    ...(release === undefined ? {} : { release }),
    ...(status === undefined ? {} : { state: status }),
  })) as ArtifactListItem[];

  const items = rows.slice(offset, offset + limit);
  writeOutput({ items, total: rows.length, hasMore: offset + items.length < rows.length }, args);
}

export const listPatchesCommand: CliCommandContribution = {
  name: 'list-patches',
  operation: 'list_patches',
  executionMode: 'server-delegating',
  flags: ['release', 'status', 'limit', 'offset'],
  errorCodes: [...SERVER_DELEGATING_CODES, 'INVALID_ARGS'],
  handler: runListPatches,
};
