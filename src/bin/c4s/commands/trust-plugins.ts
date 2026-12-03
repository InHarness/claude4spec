import type { ParsedArgs } from '../args.js';
import { optionalString } from '../args.js';
import { CliError } from '../errors.js';
import { writeOutput } from '../output.js';
import { setPluginTrustForDirectory } from '../../../server/workspace/trust-plugins.js';
import { registryWriteCliError } from './_registry-write.js';
import type { CliCommandContribution } from '../registry.js';

/**
 * Docker plugin-smoke-test bootstrap: sets the machine-local plugin trust of a
 * project BEFORE the server ever starts, in the global workspace registry
 * (`$C4S_HOME` honoured) — no running server required. Unlike every other CLI
 * command, this does NOT resolve an EXISTING registered project: it mirrors the
 * server's own registration so the project record exists (idempotently) with
 * trust already set, and the server later reuses that SAME record.
 *
 *   c4s trust-plugins --cwd /workspace true
 *   c4s trust-plugins --cwd <dir> --workspace <name> --mode prod true
 *
 * 2.1.58 (M31 `m31cli01`): a `--cwd` that is a project of a workspace with a
 * home directory takes that workspace and the id its committed
 * `workspace.json` gives it; a `--cwd` inside such a home that the file does
 * not list is refused — the CLI never writes that file.
 *
 * 2.1.112 (record `trust-plugins`): `--port` is gone — a port selects no
 * workspace. Otherwise the registry workspace is the one the shared
 * `--workspace` selector names, and without it the one the CLI runtime
 * resolves. Every step lives in the M31 core (`setPluginTrustForDirectory`);
 * this file only parses argv and maps the refusals.
 */
export async function runTrustPlugins(args: ParsedArgs): Promise<void> {
  const cwd = optionalString(args, 'cwd');
  if (!cwd) throw new CliError('INVALID_ARGS', '--cwd is required');

  const valueRaw = args.positional[0];
  if (valueRaw !== 'true' && valueRaw !== 'false') {
    throw new CliError('INVALID_ARGS', `expected a trailing 'true' or 'false', got '${valueRaw ?? ''}'`);
  }

  const mode = optionalString(args, 'mode');
  if (mode !== undefined && mode !== 'dev' && mode !== 'prod') {
    throw new CliError('INVALID_ARGS', `--mode must be 'dev' or 'prod', got '${mode}'`);
  }
  const workspace = args.workspace;

  let result;
  try {
    result = setPluginTrustForDirectory({
      cwd,
      value: valueRaw === 'true',
      ...(workspace !== undefined ? { workspace } : {}),
      ...(mode !== undefined ? { mode } : {}),
    });
  } catch (err) {
    throw registryWriteCliError(err) ?? err;
  }
  writeOutput(result, args);
}

export const trustPluginsCommand: CliCommandContribution = {
  name: 'trust-plugins',
  // `registry-write`, not `fs-scoped`: it never resolves a project, it writes
  // the workspace registry directly and creates the project record on demand.
  // `--workspace` is the shared selector (GLOBAL_FLAGS), not declared here.
  executionMode: 'registry-write',
  flags: ['cwd', 'mode'],
  errorCodes: [
    'INVALID_ARGS',
    'REGISTRY_MIGRATION_PENDING',
    'PROJECT_NOT_IN_WORKSPACE_FILE',
    'WORKSPACE_FILE_INVALID',
    'PROJECT_NOT_IN_REPO',
    'PROJECT_NESTED',
    // 2.1.112: without --workspace, a directory registered in more than one
    // registry workspace is refused rather than guessed (CLI runtime 0/1/N).
    'AMBIGUOUS_WORKSPACE',
  ],
  handler: runTrustPlugins,
};
