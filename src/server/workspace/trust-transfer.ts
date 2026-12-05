import fs from 'node:fs';
import { canonicalDirPath, RegistryMigrationPendingError, WorkspaceRegistry } from './registry.js';
import { canonicalProjectPath, readWorkspaceFile, sameProjectPath, WorkspaceFileError } from './home-workspace.js';
import type { StoredWorkspaceRecord } from './types.js';

/**
 * 2.1.116 — M31 core of `c4s trust-export` (mode `registry-read`) and
 * `c4s trust-import` (mode `registry-write`): moving the machine-local plugin
 * consent of the projects of ONE workspace home between machines, server-free
 * (M31 `m31cli01`, `44viw74p`). The bin keeps only the contributions and the
 * mapping of these refusals onto CLI codes — it holds no trust logic.
 *
 * The export reads the home's registry entry and prints the pairs
 * `(projectId, path)` whose consent is `trustProjectPlugins: true`, the path in
 * canonical form. The import reads such a file, compares each pair with the
 * project of that `id` in the home's `workspace.json` and writes the consent
 * for the pairs whose path is equal — the same consent the trust prompt gives,
 * keyed `(home, project-id)` with the path — in one registry write under its
 * advisory lock; any other pair is skipped with a warning. A repeat changes
 * nothing in the registry.
 */

/** Version of the export format — the one `trust-import` accepts. */
export const TRUST_EXPORT_VERSION = 1;

export interface TrustPair {
  projectId: string;
  path: string;
}

/** The result of `c4s trust-export`, and the file `c4s trust-import` reads. */
export interface TrustExport {
  version: typeof TRUST_EXPORT_VERSION;
  projects: TrustPair[];
}

export interface TrustImportResult {
  home: string;
  imported: TrustPair[];
  skipped: Array<TrustPair & { warning: string }>;
}

export type TrustTransferErrorCode = 'INVALID_ARGS' | 'REGISTRY_READ_FAILED' | 'WORKSPACE_FILE_INVALID';

export class TrustTransferError extends Error {
  constructor(
    public readonly code: TrustTransferErrorCode,
    message: string,
    public readonly hint?: string,
  ) {
    super(message);
    this.name = 'TrustTransferError';
  }
}

/**
 * The registered entry whose home is `cwd`, compared canonically (symlinks,
 * the file system's letter case). ASSUMPTION: a `--cwd` that is not the home
 * of a registered entry is the caller's argument — `INVALID_ARGS` — for both
 * commands; the records name no code of their own for it.
 */
function homeEntry(entries: readonly StoredWorkspaceRecord[], cwd: string): StoredWorkspaceRecord {
  const self = canonicalDirPath(cwd);
  const entry = entries.find((w) => w.home !== undefined && canonicalDirPath(w.home) === self);
  if (!entry) {
    throw new TrustTransferError(
      'INVALID_ARGS',
      `${cwd} is not the home directory of a workspace registered on this machine`,
      'pass --cwd <home> of a registered workspace home (c4s list-workspaces lists them; c4s register-home --cwd <home> registers one)',
    );
  }
  return entry;
}

/**
 * `c4s trust-export --cwd <home>`: the pairs of the home's entry with
 * `trustProjectPlugins: true`, ordered by `projectId`. A registry that cannot
 * be read refuses with `REGISTRY_READ_FAILED` — never a partial result.
 */
export function exportPluginTrust(
  opts: { cwd: string },
  registry: WorkspaceRegistry = new WorkspaceRegistry(),
): TrustExport {
  let entries: StoredWorkspaceRecord[];
  try {
    entries = registry.listStoredEntries();
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    throw new TrustTransferError(
      'REGISTRY_READ_FAILED',
      message.includes(registry.filePath) ? message : `${registry.filePath}: ${message}`,
      'repair or remove the registry file, then re-run',
    );
  }
  return pluginTrustExportOf(homeEntry(entries, opts.cwd).projectTrust);
}

/**
 * The export of one stored `projectTrust` map: the pairs with
 * `trustProjectPlugins: true`, the path in canonical form, ordered by
 * `projectId`. 2.1.116: also what M55 sends verbatim in an order's `private`
 * (`jlgucjnq`).
 */
export function pluginTrustExportOf(projectTrust: StoredWorkspaceRecord['projectTrust']): TrustExport {
  const projects = Object.entries(projectTrust ?? {})
    .filter(([, t]) => t.trustProjectPlugins === true && typeof t.path === 'string')
    .map(([projectId, t]) => ({ projectId, path: canonicalProjectPath(t.path) }))
    .sort((a, b) => (a.projectId < b.projectId ? -1 : a.projectId > b.projectId ? 1 : 0));
  return { version: TRUST_EXPORT_VERSION, projects };
}

/**
 * Step 1 of the record's `logic` of `trust-import`: read and validate the file.
 * Anything off the export format is `INVALID_ARGS`, before any mutation.
 */
export function readTrustExportFile(file: string): TrustExport {
  const invalid = (detail: string) =>
    new TrustTransferError('INVALID_ARGS', `${file}: ${detail}`, 'pass a file written by `c4s trust-export`');
  let text: string;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch (err) {
    throw invalid(`cannot be read (${(err as NodeJS.ErrnoException).code ?? (err as Error).message})`);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (err) {
    throw invalid(`invalid JSON — ${(err as Error).message}`);
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw invalid('expected an object { version, projects: [] }');
  }
  const raw = parsed as Record<string, unknown>;
  if (raw.version !== TRUST_EXPORT_VERSION) {
    throw invalid(`unsupported version ${JSON.stringify(raw.version)} — expected ${TRUST_EXPORT_VERSION}`);
  }
  if (!Array.isArray(raw.projects)) throw invalid('"projects" must be an array');
  const projects = raw.projects.map((p, i): TrustPair => {
    const e = p as Record<string, unknown> | null;
    if (
      typeof e !== 'object' ||
      e === null ||
      Array.isArray(e) ||
      typeof e.projectId !== 'string' ||
      e.projectId === '' ||
      typeof e.path !== 'string' ||
      e.path === ''
    ) {
      throw invalid(`projects[${i}] must be an object { projectId, path } of non-empty strings`);
    }
    return { projectId: e.projectId, path: e.path };
  });
  return { version: TRUST_EXPORT_VERSION, projects };
}

/**
 * `c4s trust-import <file> --cwd <home>` — the record's `logic`:
 *  1. read and validate the export file;
 *  2. read the home's `workspace.json` (fresh, not a cached view);
 *  3. a pair whose path equals the path of the project with that `id` →
 *     the consent `(home, project-id)` with that path; any other → skipped
 *     with a warning;
 *  4. one registry write under the advisory lock (`grantProjectPluginTrust`);
 *     a repeat writes nothing.
 * Every refusal comes before the mutation.
 */
export function importPluginTrust(
  opts: { cwd: string; file: string },
  registry: WorkspaceRegistry = new WorkspaceRegistry(),
): TrustImportResult {
  const data = readTrustExportFile(opts.file);
  // The CLI never migrates the registry (only the server renames the slots).
  if (registry.isMigrationPending()) throw new RegistryMigrationPendingError(registry.filePath);
  const entry = homeEntry(registry.listStoredEntries(), opts.cwd);
  const home = entry.home!;

  let projects: Array<{ id: string; path: string }>;
  try {
    projects = readWorkspaceFile(home).projects;
  } catch (err) {
    if (!(err instanceof WorkspaceFileError)) throw err;
    throw new TrustTransferError('WORKSPACE_FILE_INVALID', err.message, 'fix the file by hand, then re-run — nothing is written until you do');
  }

  const imported: TrustPair[] = [];
  const skipped: TrustImportResult['skipped'] = [];
  const seen = new Set<string>();
  for (const pair of data.projects) {
    const project = projects.find((p) => p.id === pair.projectId);
    if (!project) {
      skipped.push({ ...pair, warning: `workspace.json of ${home} lists no project with id '${pair.projectId}'` });
      continue;
    }
    if (!sameProjectPath(project.path, pair.path)) {
      skipped.push({
        ...pair,
        warning: `project '${pair.projectId}' lies at '${canonicalProjectPath(project.path)}' in workspace.json of ${home}, not at '${pair.path}'`,
      });
      continue;
    }
    const canonical = { projectId: pair.projectId, path: canonicalProjectPath(project.path) };
    if (seen.has(canonical.projectId)) continue;
    seen.add(canonical.projectId);
    imported.push(canonical);
  }

  registry.grantProjectPluginTrust({ name: entry.name, home }, imported);
  return { home, imported, skipped };
}
