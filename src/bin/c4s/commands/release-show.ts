import type { ParsedArgs } from '../args.js';
import {
  assertFlagSet,
  optionalRawStringList,
  optionalString,
  paginationFrom,
  repeatedStrings,
  requireString,
} from '../args.js';
import { delegateGet } from '../delegate.js';
import { CliError } from '../errors.js';
import { writeOutput } from '../output.js';
import { cliReleasePayload } from '../release-hint.js';
import { SERVER_DELEGATING_CODES, type CliCommandContribution } from '../registry.js';

/**
 *   c4s release-show --release <name> [--include …] [--entity-types …] [--slugs …]
 *                    [--paths <p> …] [--projection presence] [--limit N] [--offset N]
 *
 * 2.1.11 — renders the `release_show` operation 1:1, `server-delegating` over
 * `GET /api/releases/<name>/snapshot?view=operation`. Prints the operation
 * payload (`MCPSpecSnapshot`).
 *
 * 2.1.118 (cli-command `release-show`) — `--paths` (repeatable, full page keys
 * `<rootId>/<relPath>`) and `--slugs` (comma list, with exactly one
 * `--entity-types`) are the operation's `paths` / `slugs`: they narrow what the
 * server READS, and an item absent in the release is no error.
 * `--projection presence` switches the call to the route's `view=presence` and
 * prints the presence rows (`ReleasePresence`) instead of identification.
 *
 * The binary validates no filter: lists go to the server as written (empty
 * elements included) and its refusal comes back with the server's own code.
 * `--release` is percent-encoded as one path segment and never interpreted —
 * a literal such as `current` reaches the server, which answers for it.
 */
export async function runReleaseShow(args: ParsedArgs): Promise<void> {
  assertFlagSet(args, 'release-show', {
    required: ['release'],
    optional: ['include', 'entity-types', 'paths', 'slugs', 'projection', 'limit', 'offset'],
    repeatable: ['paths'],
  });
  const release = requireString(args, 'release');
  const view = viewOf(optionalString(args, 'projection'));
  const data = (await delegateGet(
    args,
    `/releases/${encodeURIComponent(release)}/snapshot`,
    {
      view,
      include: optionalRawStringList(args, 'include'),
      entityTypes: optionalRawStringList(args, 'entity-types'),
      paths: repeatedStrings(args, 'paths'),
      slugs: optionalRawStringList(args, 'slugs'),
      ...paginationFrom(args),
    },
    { lists: 'repeat' },
  )) as { truncationHint?: string };
  writeOutput(cliReleasePayload(data), args);
}

/**
 * `--projection` → the route's view. The route chooses the projection by
 * `view` alone (`projection` is not a route parameter), so the one value the
 * flag takes, `presence`, becomes `view=presence`; without the flag the
 * identification payload is `view=operation`. Any other value is unreadable
 * argv, refused before the server is called.
 */
function viewOf(projection: string | undefined): 'operation' | 'presence' {
  if (projection === undefined) return 'operation';
  if (projection === 'presence') return 'presence';
  throw new CliError('INVALID_ARGS', `--projection takes the value presence, got '${projection}'`);
}

export const releaseShowCommand: CliCommandContribution = {
  name: 'release-show',
  operation: 'release_show',
  executionMode: 'server-delegating',
  flags: ['release', 'include', 'entity-types', 'paths', 'slugs', 'projection', 'limit', 'offset'],
  errorCodes: [
    ...SERVER_DELEGATING_CODES,
    'INVALID_ARGS',
    'INVALID_ARGUMENT',
    'RELEASE_NOT_FOUND',
    'INVALID_INCLUDE_FILTER',
    'INVALID_ENTITY_TYPES_FILTER',
    'INVALID_PATHS_FILTER',
    'INVALID_SLUGS_FILTER',
    'CONFLICTING_FILTERS',
    'INVALID_PAGINATION',
  ],
  handler: runReleaseShow,
};
