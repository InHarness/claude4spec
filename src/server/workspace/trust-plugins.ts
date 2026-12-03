import path from 'node:path';
import { invalidSkillNames, SkillNameSyntaxError } from '../services/skill-name.js';
import {
  DEFAULT_WORKSPACE_PORT,
  findProjectByCwd,
  isPathWithin,
  RegistryMigrationPendingError,
  WorkspaceRegistry,
  type SkillUsesConfirmationResult,
} from './registry.js';
import type { WorkspaceRecord } from './types.js';
import { readFileProjectType } from '../project-types/resolve.js';
import { assertProjectInRepoSync } from './project-repo.js';

/**
 * M31 core of `c4s trust-plugins` (record `trust-plugins`, mode
 * `registry-write`): set the machine-local plugin trust of one project in the
 * global registry, server-free — no server, no db-slot, no write into the
 * project's directory, and never into the committed `workspace.json` of a home
 * (M31 `m31cli01`). The bin keeps only the contribution and the mapping of
 * these refusals onto CLI codes.
 *
 * Steps (the record's `logic`):
 *  1. `cwd` matches a project path in the view of a workspace with a home →
 *     that workspace and the id `workspace.json` gives it; the consent goes to
 *     the entry's `projectTrust`, keyed `(home, id)` with the relative path.
 *  2. `cwd` lies inside a registered home whose `workspace.json` lists no such
 *     path → PROJECT_NOT_IN_WORKSPACE_FILE (unreadable file:
 *     WORKSPACE_FILE_INVALID), before any mutation.
 *  3. otherwise the registry workspace selected by `port` (default 4500) or
 *     created with it → `registerProject` (mints the id under the registry lock
 *     when the directory has no record yet) → `setProjectTrust`. 2.1.111: a
 *     directory outside any git repository is refused `PROJECT_NOT_IN_REPO`
 *     first — before a workspace is created, a record written or the trust set.
 */

export type TrustPluginsErrorCode = 'PROJECT_NOT_IN_WORKSPACE_FILE' | 'WORKSPACE_FILE_INVALID' | 'INVALID_ARGS';

export class TrustPluginsError extends Error {
  constructor(
    public readonly code: TrustPluginsErrorCode,
    message: string,
    public readonly hint?: string,
  ) {
    super(message);
    this.name = 'TrustPluginsError';
  }
}

export interface TrustPluginsResult {
  workspace: string;
  projectId: string;
  cwd: string;
  trustProjectPlugins: boolean;
}

/**
 * Steps 1–3 of the record's `logic`, shared by `trust-plugins` and (2.1.67)
 * `confirm-skill-uses`: the workspace and the project id a `--cwd` names. A
 * registry workspace's project is registered on demand (step 3); a project of
 * a workspace with a home must already stand in its `workspace.json` (step 2).
 * Every refusal is raised before anything is written.
 */
export function resolveProjectForDirectory(
  opts: { cwd: string; port?: number; mode?: 'dev' | 'prod' },
  registry: WorkspaceRegistry,
): { ws: WorkspaceRecord; projectId: string; cwd: string } {
  // 2.1.0: only the server migrates hash ids (it renames the DB slots too). A
  // write here would persist a registry whose ids no slot matches.
  if (registry.isMigrationPending()) throw new RegistryMigrationPendingError(registry.filePath);
  const cwd = path.resolve(opts.cwd);

  // 1–2. The registered homes this directory lies in (a deleted checkout
  // contains nothing) — an entry `register-home` wrote a moment ago included.
  const views = registry.listWorkspaces();
  const homes = views.filter((w) => w.home !== undefined && w.homeMissing !== true && isPathWithin(w.home, cwd));
  const broken = homes.filter((w) => w.fileError !== undefined);
  if (broken.length > 0) {
    throw new TrustPluginsError(
      'WORKSPACE_FILE_INVALID',
      broken.map((w) => `workspace '${w.name}': ${w.fileError!.message}`).join('; '),
      'fix the file by hand, then re-run — nothing is written until you do',
    );
  }
  for (const ws of homes) {
    const project = findProjectByCwd(ws.projects, cwd);
    if (project) return { ws, projectId: project.id, cwd };
  }
  if (homes.length > 0) {
    const ws = homes[0]!;
    throw new TrustPluginsError(
      'PROJECT_NOT_IN_WORKSPACE_FILE',
      `${cwd} lies in the home of workspace '${ws.name}' (${ws.home}), but its workspace.json lists no project at that path; c4s never writes that committed file`,
      `add the project from the server's UI or as an entry of ${path.join(ws.home!, '.claude4spec', 'workspace.json')}, then re-run`,
    );
  }

  // 3. A registry workspace by `defaultPort`, created when none has it.
  // 2.1.111 (M31 `bzgfftsf`): the registration core's repository refusal comes
  // before any write — not even the workspace is created for such a directory.
  assertProjectInRepoSync(cwd);
  const port = opts.port ?? DEFAULT_WORKSPACE_PORT;
  const owner = views.find((w) => w.defaultPort === port);
  if (owner?.home !== undefined) {
    // ASSUMPTION:dev-0403 — the port names a workspace with a home this
    // directory is not inside; registering it there would write workspace.json.
    throw new TrustPluginsError(
      'INVALID_ARGS',
      `--port ${port} selects workspace '${owner.name}', which has a home directory (${owner.home}); ${cwd} is not one of its projects`,
      'pass the --port of a registry workspace, or run the command for a project listed in that workspace.json',
    );
  }
  // 2.1.69 (M31 `m31cli01`): a registry-write command does not open the
  // workspace — neither `lastOpened` nor `lastOpenedProject` is stamped, so an
  // idempotent repeat changes nothing in the registry.
  // 2.1.112: `--port` no longer selects in the start's rule, so the command
  // names the entry itself — the one with this port, else a new registry entry
  // (`default`, `ws-<port>` when that name is taken) seeded with the port.
  const name =
    owner?.name ?? (views.some((w) => w.name === 'default') ? `ws-${port}` : 'default');
  const ws = registry.selectOrCreate({
    name,
    port,
    open: false,
    ...(opts.mode !== undefined ? { mode: opts.mode } : {}),
  });
  // 2.1.77 (M31 `t97gncju`, rev-0001): the new record carries the copy of the
  // type its config.json holds — a missing copy reads as `spec`, so a `skill`
  // directory registered without it would fail every later activation with
  // PROJECT_TYPE_MISMATCH. No config.json → no copy (activation writes `spec`).
  const project = registry.registerProject(ws, cwd, readFileProjectType(cwd));
  return { ws, projectId: project.id, cwd };
}

export function setPluginTrustForDirectory(
  opts: { cwd: string; value: boolean; port?: number; mode?: 'dev' | 'prod' },
  registry: WorkspaceRegistry = new WorkspaceRegistry(),
): TrustPluginsResult {
  const { ws, projectId, cwd } = resolveProjectForDirectory(opts, registry);
  registry.setProjectTrust(ws, projectId, opts.value);
  return { workspace: ws.name, projectId, cwd, trustProjectPlugins: opts.value };
}

/**
 * 2.1.67 — M31 core of `c4s confirm-skill-uses` (record `confirm-skill-uses`,
 * mode `registry-write`): steps 1–3 of `trust-plugins`, ending in
 * `setSkillUsesConfirmation` instead of `setProjectTrust`. `names: []` is the
 * `--clear` of the command. A name outside the `skill.name` syntax (kebab-case,
 * M52) is refused with `INVALID_ARGS` before the registry is even read.
 */
export function confirmSkillUsesForDirectory(
  opts: { cwd: string; names: readonly string[]; port?: number },
  registry: WorkspaceRegistry = new WorkspaceRegistry(),
): SkillUsesConfirmationResult {
  const refuse = (err: SkillNameSyntaxError): TrustPluginsError =>
    new TrustPluginsError('INVALID_ARGS', err.message, 'pass the names exactly as the skill.uses of the project lists them');
  const bad = invalidSkillNames(opts.names);
  if (bad.length > 0) throw refuse(new SkillNameSyntaxError(bad));
  const { ws, projectId } = resolveProjectForDirectory(opts, registry);
  let result: SkillUsesConfirmationResult | null;
  try {
    // The core validates the names itself (M31 `naxqsfra`, 2.1.69); the CLI's
    // bad-argument code for its refusal is `INVALID_ARGS`.
    result = registry.setSkillUsesConfirmation(ws, projectId, opts.names);
  } catch (err) {
    if (err instanceof SkillNameSyntaxError) throw refuse(err);
    throw err;
  }
  // The project was resolved (or registered) a moment ago; a null here means
  // the entry vanished under us — a race, not a refusal of the contract.
  if (!result) throw new Error(`project '${projectId}' of workspace '${ws.name}' disappeared while writing the confirmation`);
  return result;
}
