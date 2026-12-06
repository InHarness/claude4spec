import fs from 'node:fs';
import path from 'node:path';
import type { ParsedArgs } from '../args.js';
import { optionalString } from '../args.js';
import { delegatePost } from '../delegate.js';
import { CliError } from '../errors.js';
import { writeOutput } from '../output.js';
import type { PatchKind } from '../../../core/briefs/index.js';
import { SERVER_DELEGATING_CODES, type CliCommandContribution } from '../registry.js';

const PATCH_KINDS: PatchKind[] = ['drift', 'missing', 'incorrect', 'clarification'];

/**
 * The only mutating command in the brief/patch family.
 *
 *   printf '%s\n' "$BODY" | c4s create-patch --release <name> --desc <s> [--kind drift|missing|incorrect|clarification] [--created-by <name>]
 *   c4s create-patch --release <name> --desc <s> --body-file <f>
 *
 * 2.1.121 (M23 `m23rel01`) — the patch is pinned to a RELEASE of the
 * specification by name (`--release`, into the frontmatter as `release`), no
 * longer to a brief. A name the project has no release of is the server's
 * `RELEASE_NOT_FOUND`; the file name (`{release-slug}-{slugify(desc)}-{marker}.md`)
 * is minted by the server.
 *
 * 0.2.13 — `server-delegating`, over `POST /api/patches`. The file is written by
 * the SERVER: the missing `patches` root dir is created there, the slug is minted
 * there, and `PATCH_WRITE_FAILED` comes from there. This process no longer knows
 * where the `patches` root is, which is the point — it had a dedicated write path into
 * the specification that nothing else used.
 *
 * The body still comes off the CALLER'S stdin or `--body-file`: that is the
 * caller's own input, not specification content, and reading it here is what the
 * shell pipeline in every skill depends on.
 */
export async function runCreatePatch(args: ParsedArgs): Promise<void> {
  const release = optionalString(args, 'release');
  if (!release) {
    throw new CliError('INVALID_ARGS', '--release <name> is required (the release of the specification the implementation read)');
  }
  const desc = optionalString(args, 'desc');
  if (!desc) {
    throw new CliError('INVALID_ARGS', '--desc <short-desc> is required');
  }
  const kindRaw = optionalString(args, 'kind') ?? 'drift';
  if (!PATCH_KINDS.includes(kindRaw as PatchKind)) {
    throw new CliError('INVALID_ARGS', `--kind must be one of ${PATCH_KINDS.join(', ')}, got '${kindRaw}'`);
  }
  // Not itemized in the brief's own flag list — additive, defaults to 'unknown'
  // (mirrors the SKILL.md's own "created_by: ... # or cursor, aider" guidance).
  const createdBy = optionalString(args, 'created-by') ?? 'unknown';

  const bodyFile = optionalString(args, 'body-file');
  let body: string;
  if (bodyFile) {
    body = fs.readFileSync(path.resolve(process.cwd(), bodyFile), 'utf8');
  } else if (process.stdin.isTTY) {
    throw new CliError(
      'INVALID_ARGS',
      'create-patch requires a body: pass --body-file <f> or pipe the body via stdin',
    );
  } else {
    body = fs.readFileSync(0, 'utf8');
  }

  writeOutput(
    await delegatePost(args, '/patches', {
      release,
      desc,
      patchKind: kindRaw,
      body,
      createdBy,
    }),
    args,
  );
}

export const createPatchCommand: CliCommandContribution = {
  name: 'create-patch',
  operation: 'create_patch',
  executionMode: 'server-delegating',
  flags: ['release', 'desc', 'kind', 'body-file', 'created-by'],
  errorCodes: [...SERVER_DELEGATING_CODES, 'INVALID_ARGS', 'VALIDATION', 'RELEASE_NOT_FOUND', 'PATCH_WRITE_FAILED'],
  handler: runCreatePatch,
};
