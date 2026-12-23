import { CliError } from '../errors.js';
import { ProjectNestedError, RegisterHomeError, RegistryMigrationPendingError } from '../../../server/workspace/registry.js';
import { WorkspaceSelectionError } from '../../../server/workspace/start-selection.js';
import { TrustPluginsError } from '../../../server/workspace/trust-plugins.js';
import { TrustTransferError } from '../../../server/workspace/trust-transfer.js';
import { ProjectNotInRepoError } from '../../../server/workspace/project-repo.js';

/**
 * M31 `m31cli01` — the refusals of the `registry-write` commands
 * (`trust-plugins`, `register-home`, 2.1.116 `trust-import` — and the
 * `registry-read` `trust-export`, whose refusals come from the same core) as
 * CLI errors. Every
 * one leaves through the M11 envelope with the generic exit status of its code
 * (`codeToExit`, no entry of their own); the cause travels in `error.code`.
 * The rules themselves live in the M31 core — this maps, it never decides.
 * Returns null for anything that is not one of these refusals.
 */
export function registryWriteCliError(err: unknown): CliError | null {
  if (err instanceof RegistryMigrationPendingError) {
    return new CliError(
      'REGISTRY_MIGRATION_PENDING',
      err.message,
      'start the claude4spec server once (`npx @inharness-ai/claude4spec`) — it migrates the registry — then re-run this command',
      { steps: [{ action: 'start-server', command: 'npx @inharness-ai/claude4spec' }, { action: 'rerun' }] },
    );
  }
  if (err instanceof TrustPluginsError) {
    return new CliError(
      err.code,
      err.message,
      err.hint,
      err.code === 'PROJECT_NOT_IN_WORKSPACE_FILE'
        ? { steps: [{ action: 'add-project', where: 'server UI or workspace.json' }, { action: 'rerun' }] }
        : undefined,
    );
  }
  if (err instanceof TrustTransferError) return new CliError(err.code, err.message, err.hint);
  if (err instanceof RegisterHomeError) {
    return new CliError(
      err.code,
      err.message,
      err.hint,
      err.code === 'WORKSPACE_FILE_MISSING'
        ? {
            steps: [
              { action: 'start-server', command: 'npx @inharness-ai/claude4spec', cwd: '<dir>' },
              { action: 'or-add-workspace-description', where: '<dir>/.claude4spec/workspace.json' },
            ],
          }
        : undefined,
    );
  }
  if (err instanceof WorkspaceSelectionError) return new CliError(err.code, err.message, err.hint);
  // 2.1.89 (M31 `bzgfftsf`): `trust-plugins` registers through the same core.
  if (err instanceof ProjectNestedError) {
    // 2.2.30 (M31 `c79b10cv`): the message is the core's, built from every
    // conflict; the conflicts themselves travel as details.
    return new CliError(
      err.code,
      err.message,
      'run the command for the directory of the project itself, not one inside or around it',
      { conflicts: err.conflicts.map((c) => ({ ...c })) },
    );
  }
  // 2.1.111 (M31 `bzgfftsf`): the directory lies in no git repository — the
  // registration core refused before the record and the trust were written.
  // 2.1.112 (M31 `p0iwgg4o`): the terminal's repair — run `claude4spec` in
  // that directory, whose start creates the repository with consent.
  if (err instanceof ProjectNotInRepoError) {
    return new CliError(err.code, err.terminalMessage, err.terminalHint, {
      steps: [
        { action: 'start-server', command: 'npx @inharness-ai/claude4spec', cwd: err.dir },
        { action: 'rerun' },
      ],
    });
  }
  return null;
}
