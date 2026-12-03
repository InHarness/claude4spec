import path from 'node:path';
import type { ParsedArgs } from '../args.js';
import { optionalString } from '../args.js';
import { CliError } from '../errors.js';
import { writeOutput } from '../output.js';
import {
  convertToWorkspace,
  ConvertToWorkspaceError,
  type ConvertToWorkspaceOptions,
  type ConvertToWorkspaceResult,
} from '../../../server/workspace/convert-to-workspace.js';
import { RegistryMigrationPendingError, WorkspaceRegistry } from '../../../server/workspace/registry.js';
import { StartCancelledError } from '../../../server/workspace/start-rule.js';
import { hasInteractiveTerminal, terminalPromptIO, type PromptIO } from '../../start-prompts.js';
import { registryWriteCliError } from './_registry-write.js';
import type { CliCommandContribution } from '../registry.js';

/**
 * 2.1.112 (M31 `udmmamcq`, `m31cli01`; mode `home-write`, M11 `e6zl4ble`):
 * turn the project in the root of a git repository into a project of a
 * workspace with its home in that same repository — server-free.
 *
 *   c4s convert-to-workspace --cwd <repo-root> [--to <dir>] [--yes]
 *
 * `--cwd` names the project directory, which becomes the home (default: the
 * process directory); `--to` the target directory relative to the repository
 * root (default: the project's id). The operation is not idempotent, so it asks
 * for a confirmation in a terminal; `--yes` confirms without asking, and
 * without a terminal and without `--yes` it is refused `TTY_REQUIRED`. As a
 * `home-write` command it takes no `--project` / `--workspace` / `--server`
 * (the dispatcher refuses them); the source registry workspace is the most
 * recently opened one holding the project.
 *
 * Registry administration outside the operations catalog (M43 `hueys3ol`): it
 * renders no catalog operation. Every rule lives in the M31 core
 * (`convertToWorkspace`); this file parses argv, confirms and maps refusals.
 * Refusals leave through the M11 envelope with the generic exit status of
 * their code (`codeToExit`); the cause travels in `error.code`.
 */

export interface ConvertCommandDeps {
  registry?: WorkspaceRegistry;
  /** Whether the process can ask (default: an interactive stdin and stdout). */
  interactive?: boolean;
  /** Where the confirmation is asked (default: the process terminal, on stderr). */
  io?: PromptIO & { close?(): void };
  /** The conversion core (default `convertToWorkspace` on the registry). */
  convert?: (registry: WorkspaceRegistry, opts: ConvertToWorkspaceOptions) => Promise<ConvertToWorkspaceResult>;
}

/** A refusal of the conversion as a CLI error; `null` for anything else. */
export function convertCliError(err: unknown): CliError | null {
  if (err instanceof ConvertToWorkspaceError) {
    if (err.code === 'WORKTREE_DIRTY') {
      return new CliError(err.code, err.message, err.hint, {
        paths: err.paths ?? [],
        steps: [
          { action: 'commit-or-stash', paths: err.paths ?? [] },
          { action: 'rerun' },
        ],
      });
    }
    return new CliError(err.code, err.message, err.hint);
  }
  return registryWriteCliError(err);
}

async function confirm(io: PromptIO, dir: string, to: string | undefined): Promise<boolean> {
  io.say(`Converting ${dir} into a workspace with its home in this repository moves .claude4spec/ and the`);
  io.say(`page roots into ${to !== undefined ? `${to}/` : "the directory named by the project's id"}, with git history; the rest`);
  io.say('of the repository stays in its root. Nothing is committed, and the conversion is not undone by a repeat.');
  for (;;) {
    const a = (await io.ask('Convert? [y/N] ')).trim().toLowerCase();
    if (a === '' || a === 'n' || a === 'no') return false;
    if (a === 'y' || a === 'yes') return true;
    io.say('  answer y or n');
  }
}

export async function runConvertToWorkspace(args: ParsedArgs, deps: ConvertCommandDeps = {}): Promise<void> {
  if (args.positional.length > 0) {
    throw new CliError(
      'INVALID_ARGS',
      `convert-to-workspace takes no positional arguments, got '${args.positional.join(' ')}'`,
      'name the project directory with --cwd and the target with --to',
    );
  }
  const cwd = path.resolve(optionalString(args, 'cwd') ?? process.cwd());
  const to = optionalString(args, 'to');
  const yes = args.flags.get('yes') === true;
  const registry = deps.registry ?? new WorkspaceRegistry();
  const convert = deps.convert ?? convertToWorkspace;

  try {
    if (registry.isMigrationPending()) throw new RegistryMigrationPendingError(registry.filePath);
  } catch (err) {
    throw convertCliError(err) ?? err;
  }

  if (!yes) {
    const interactive = deps.interactive ?? hasInteractiveTerminal();
    if (!interactive) {
      throw new CliError(
        'TTY_REQUIRED',
        `converting ${cwd} into a workspace needs a confirmation, and there is no terminal to ask in`,
        'run it in a terminal, or pass --yes',
      );
    }
    const io = deps.io ?? terminalPromptIO();
    let go: boolean;
    try {
      go = await confirm(io, cwd, to);
    } catch (err) {
      if (err instanceof StartCancelledError) go = false;
      else throw err;
    } finally {
      io.close?.();
    }
    if (!go) {
      throw new CliError('ABORTED', `the conversion of ${cwd} was cancelled — nothing was changed`, 'pass --yes to convert without asking');
    }
  }

  let result: ConvertToWorkspaceResult;
  try {
    result = await convert(registry, { cwd, ...(to !== undefined ? { to } : {}) });
  } catch (err) {
    throw convertCliError(err) ?? err;
  }
  writeOutput(result, args);
}

export const convertToWorkspaceCommand: CliCommandContribution = {
  name: 'convert-to-workspace',
  executionMode: 'home-write',
  flags: ['cwd', 'to', 'yes'],
  errorCodes: [
    'INVALID_ARGS',
    'REGISTRY_MIGRATION_PENDING',
    'NOT_A_ROOT_PROJECT',
    'PROJECT_IS_CODEBASE',
    'WORKTREE_DIRTY',
    'CONVERT_TARGET_EXISTS',
    'SERVER_RUNNING',
    'TTY_REQUIRED',
    'ABORTED',
  ],
  output: {
    unit: 'one converted project',
    fields: ['home', 'workspace', 'created', 'id', 'path', 'moved', 'slot', 'unpinned'],
  },
  handler: (args) => runConvertToWorkspace(args),
};
