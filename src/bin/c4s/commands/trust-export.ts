import type { ParsedArgs } from '../args.js';
import { optionalString } from '../args.js';
import { CliError } from '../errors.js';
import { writeOutput } from '../output.js';
import { exportPluginTrust } from '../../../server/workspace/trust-transfer.js';
import { registryWriteCliError } from './_registry-write.js';
import type { CliCommandContribution } from '../registry.js';

/**
 * 2.1.116 (M31 `m31cli01`, record `trust-export`, mode `registry-read`):
 * print the plugin trust of the projects of ONE workspace home as a file for
 * `c4s trust-import` on another machine — server-free.
 *
 *   c4s trust-export --cwd <home> > trust.json
 *
 * Delegates to the export of the M31 registry core (`exportPluginTrust`); this
 * file only parses argv and maps the refusals.
 */
export async function runTrustExport(args: ParsedArgs): Promise<void> {
  const cwd = optionalString(args, 'cwd');
  if (!cwd) throw new CliError('INVALID_ARGS', '--cwd is required');
  if (args.positional.length > 0) {
    throw new CliError('INVALID_ARGS', `trust-export takes no positional arguments, got '${args.positional.join(' ')}'`);
  }
  let result;
  try {
    result = exportPluginTrust({ cwd });
  } catch (err) {
    throw registryWriteCliError(err) ?? err;
  }
  writeOutput(result, args);
}

export const trustExportCommand: CliCommandContribution = {
  name: 'trust-export',
  // `registry-read`: no server, no db slot, no project resolution — the
  // registry entry of the home `--cwd` names.
  executionMode: 'registry-read',
  flags: ['cwd'],
  errorCodes: ['INVALID_ARGS', 'REGISTRY_READ_FAILED'],
  handler: runTrustExport,
};
