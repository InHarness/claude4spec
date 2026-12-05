import type { ParsedArgs } from '../args.js';
import { optionalString } from '../args.js';
import { CliError } from '../errors.js';
import { writeOutput } from '../output.js';
import { importPluginTrust } from '../../../server/workspace/trust-transfer.js';
import { registryWriteCliError } from './_registry-write.js';
import type { CliCommandContribution } from '../registry.js';

/**
 * 2.1.116 (M31 `m31cli01`, record `trust-import`, mode `registry-write`):
 * write the plugin trust of a `c4s trust-export` file for the projects of the
 * home `--cwd` names whose path matches its `workspace.json` — server-free.
 *
 *   c4s trust-import trust.json --cwd <home>
 *   c4s trust-import "$C4S_RUN_PRIVATE_FILE" --cwd <home>
 *
 * Delegates to the import of the M31 registry core (`importPluginTrust`); this
 * file only parses argv and maps the refusals.
 */
export async function runTrustImport(args: ParsedArgs): Promise<void> {
  const cwd = optionalString(args, 'cwd');
  if (!cwd) throw new CliError('INVALID_ARGS', '--cwd is required');
  const file = args.positional[0];
  if (file === undefined || file === '') {
    throw new CliError('INVALID_ARGS', 'the file written by `c4s trust-export` is required', 'c4s trust-import <file> --cwd <home>');
  }
  if (args.positional.length > 1) {
    throw new CliError('INVALID_ARGS', `trust-import takes one file, got '${args.positional.join(' ')}'`);
  }
  let result;
  try {
    result = importPluginTrust({ cwd, file });
  } catch (err) {
    throw registryWriteCliError(err) ?? err;
  }
  writeOutput(result, args);
}

export const trustImportCommand: CliCommandContribution = {
  name: 'trust-import',
  executionMode: 'registry-write',
  flags: ['cwd'],
  errorCodes: ['INVALID_ARGS', 'REGISTRY_MIGRATION_PENDING', 'WORKSPACE_FILE_INVALID'],
  handler: runTrustImport,
};
