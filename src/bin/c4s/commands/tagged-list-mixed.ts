import type { ParsedArgs } from '../args.js';
import { optionalString, requireStringList } from '../args.js';
import { delegateGet, delegateGetAll } from '../delegate.js';
import { CliError } from '../errors.js';
import { writeOutput } from '../output.js';
import { pickEntityPage } from './_meta.js';
import type { CliCommandContribution } from '../registry.js';

/**
 * The mixed tag traversal is a COMPOSITION on the transport side, not a core
 * operation: the core answers per type (`list_entities`), and grouping those
 * answers under plural keys is presentation.
 *
 * 0.2.13 — `server-delegating`. The type set comes from the SERVER's activation
 * partition, so the buckets are its host's types by construction. That closes the last way
 * this command could lie: it used to read a loader of its own, so a project
 * whose server had a plugin the `c4s` package did not — or a different version
 * of one — got buckets that did not match the specification it was describing.
 *
 * Seeded from AVAILABLE types, not active ones, so a deactivated type still
 * reports `[]` rather than vanishing: `jq '.endpoints | length'` breaks on a
 * missing key, and a script cannot tell "this type has nothing" from "this key
 * was never emitted".
 */
export async function runTaggedListMixed(args: ParsedArgs): Promise<void> {
  const tags = requireStringList(args, 'tags');
  // `--tag-filter`, with `--filter` still accepted — see `tagged-list.ts`.
  const filterRaw = optionalString(args, 'tag-filter') ?? optionalString(args, 'filter') ?? 'or';
  if (filterRaw !== 'and' && filterRaw !== 'or') {
    throw new CliError('INVALID_ARGS', `--tag-filter must be 'and' or 'or', got '${filterRaw}'`);
  }

  /**
   * TWO calls, because the buckets and the rows come from different questions.
   *
   * `_meta/entities` is the ACTIVATION PARTITION — `types.active` plus `types.inactive` is
   * the installed set, which is what seeds the empty buckets. `overview` reports
   * only the active types, and seeding from those would make a deactivated type
   * VANISH from the payload rather than report `[]`. That distinction is the
   * contract: `jq '.endpoints | length'` breaks on a missing key, and a script
   * cannot tell "this type has nothing" from "this key was never emitted".
   */
  const partition = (await delegateGet(args, '/_meta/entities')) as {
    types?: { active?: string[]; inactive?: string[] };
  };
  const activeTypes = partition.types?.active ?? [];
  const seedTypes = [...activeTypes, ...(partition.types?.inactive ?? [])];

  const grouped: Record<string, unknown[]> = Object.fromEntries(
    seedTypes.map((t) => [`${t}s`, [] as unknown[]]),
  );
  // One flag for the whole call: if ANY type's sweep was cut short, the payload
  // as a whole is incomplete, and a per-bucket flag would invite a reader to
  // trust the other buckets more than the answer deserves.
  let complete = true;
  for (const type of activeTypes) {
    const { items, exhausted } = await delegateGetAll(
      args,
      `/entities/${type}/list`,
      { tags, tagFilter: filterRaw },
      pickEntityPage,
    );
    if (!exhausted) complete = false;
    grouped[`${type}s`] = items;
  }
  writeOutput({ ...grouped, hasMore: !complete, query: { tags, tagFilter: filterRaw } }, args);
}

export const taggedListMixedCommand: CliCommandContribution = {
  name: 'tagged_list_mixed',
  operation: 'list_entities',
  executionMode: 'server-delegating',
  flags: ['tags', 'tag-filter', 'filter'],
  errorCodes: ['INVALID_ARGS'],
  handler: runTaggedListMixed,
};
