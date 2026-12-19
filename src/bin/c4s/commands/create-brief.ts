import fs from 'node:fs';
import path from 'node:path';
import type { ParsedArgs } from '../args.js';
import { optionalString, optionalStringList, refuseFlags } from '../args.js';
import { delegatePost } from '../delegate.js';
import { CliError } from '../errors.js';
import { writeOutput } from '../output.js';
import { SERVER_DELEGATING_CODES, type CliCommandContribution } from '../registry.js';

const USAGE =
  'usage: c4s create-brief [--body-file <path>] [--spec <projectId> [--from <release>] --to <release> [--roots <ids>]] [--suffix <slug>] [--project <id>] [--workspace <name>]';

/**
 * `c4s create-brief` — mint a brief of a Codebase project, with the body the
 * CALLER already wrote or with the heading only.
 *
 *   c4s create-brief --body-file <path> [--suffix <slug>]
 *   c4s create-brief --body-file <path> --spec <projectId> [--from <release>] --to <release> [--roots <ids>]
 *   c4s create-brief [--spec <projectId> [--from <release>] --to <release> [--roots <ids>]]
 *       && c4s agent "<msg>" --brief <briefPath>
 *
 * 2.1.151 (M11 `s1wqnvkb`): this is the ONLY way to found a brief from a
 * terminal — `c4s agent` has no create-mode. Without `--body-file` the brief
 * carries its heading only, and a C4S agent turn on it (`c4s agent "<msg>"
 * --brief <briefPath>`) writes the content. Calling the command is the user's
 * action and is itself the consent to the brief.
 *
 * 0.2.94. The command exists for one caller: an external coding agent that has
 * read the repository and the specification, knows what drifted, and needs a
 * durable artifact for the implementer. Here the body is an argument, and no
 * turn runs at all.
 *
 * ## The origin (2.1.121, cli-command `create-brief`)
 *
 * Without `--spec` the brief has no origin — a brief from a conversation — and
 * `--from` / `--to` / `--roots` have nothing to point at, so they are REFUSED
 * rather than ignored. With `--spec` the brief comes from a window of RELEASED
 * releases of that declared specification: `--to` is required, `--from`
 * omitted means the beginning of the specification (`origin.from: null`),
 * `--roots` omitted means every page root. Both refusals happen HERE, before
 * the server is addressed; whether the releases exist, and in which order, is
 * the server's call (`RELEASE_NOT_FOUND`, `BRIEF_WINDOW_REVERSED`).
 *
 * ## The body comes from a file, never from an argument
 *
 * Multi-line markdown full of backticks does not survive a shell, so
 * `--body-file` is the only source of a body; omitted, no `content` goes on the
 * wire and the server writes the heading only. Its readability is checked HERE, before the
 * address is even resolved: a typo in a path should not cost a health-check and
 * should not be reported as though the server had an opinion about it.
 */
export async function runCreateBrief(args: ParsedArgs): Promise<void> {
  const spec = optionalString(args, 'spec');
  if (spec === undefined) {
    refuseFlags(
      args,
      ['from', 'to', 'roots'],
      'without --spec the brief has no origin, so there is no window to point at. Legal flags: --body-file <path>, --spec <projectId>, --suffix <slug>, plus --project / --workspace / --server',
      'pass --spec <projectId> to give the brief an origin in a window of that specification',
    );
  }
  const to = optionalString(args, 'to');
  if (spec !== undefined && to === undefined) {
    throw new CliError(
      'INVALID_ARGUMENT',
      '--spec needs --to <release>: the origin of a brief requires the end of its window',
      USAGE,
    );
  }

  const bodyFile = optionalString(args, 'body-file');
  if (args.flags.has('body-file') && !bodyFile) {
    // Present but empty (`--body-file "$UNSET"`) is not "no body": a script
    // meant to pass a file, so it is refused rather than silently ignored.
    throw new CliError(
      'INVALID_ARGUMENT',
      '--body-file needs a path (got an empty value); omit the flag for a brief with the heading only',
      USAGE,
    );
  }
  let content: string | undefined;
  if (bodyFile !== undefined) {
    // Resolved before it is reported, so the message names the path that was
    // actually looked for rather than the one that was typed.
    const resolved = path.resolve(process.cwd(), bodyFile);
    try {
      content = fs.readFileSync(resolved, 'utf8');
    } catch (err) {
      throw new CliError(
        'INVALID_ARGUMENT',
        `--body-file is not readable: ${resolved} (${(err as NodeJS.ErrnoException).code ?? 'unknown error'})`,
        'pass a path to a readable file holding the brief body',
      );
    }
  }

  const suffix = optionalString(args, 'suffix');
  const roots = optionalStringList(args, 'roots');
  const origin =
    spec === undefined
      ? undefined
      : {
          specProjectId: spec,
          // Omitted `--from` = the beginning of the specification.
          fromReleaseName: optionalString(args, 'from') ?? null,
          toReleaseName: to as string,
          ...(roots !== undefined && roots.length > 0 ? { roots } : {}),
        };

  const created = (await delegatePost(args, '/briefs', {
    // Omitted `--body-file` = no `content` at all: the server writes the heading only.
    ...(content === undefined ? {} : { content }),
    ...(origin === undefined ? {} : { origin }),
    ...(suffix === undefined ? {} : { suffix }),
  })) as { path: string; hash: string };

  // `hash` comes back with the path because it arms the caller's first
  // `update_brief` — having just written the brief, it should not have to read
  // it again to be allowed to edit it.
  writeOutput({ briefPath: created.path, hash: created.hash }, args);
}

export const createBriefCommand: CliCommandContribution = {
  name: 'create-brief',
  operation: 'create_brief',
  executionMode: 'server-delegating',
  flags: ['body-file', 'spec', 'from', 'to', 'roots', 'suffix'],
  errorCodes: [
    ...SERVER_DELEGATING_CODES,
    'INVALID_ARGUMENT',
    'VALIDATION',
    'BRIEF_NOT_FOUND',
    'IMMUTABLE_FIELD',
    'BRIEF_SAME_RELEASE',
    'BRIEF_WINDOW_REVERSED',
    // 2.2.8 (M77 `3wkpfj2n`): `origin.spec` is read through `releases:read`.
    'ACCESS_DENIED',
    'SPEC_PROJECT_UNAVAILABLE',
    'RELEASE_NOT_FOUND',
  ],
  handler: runCreateBrief,
};
