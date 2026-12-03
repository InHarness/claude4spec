import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { invalidProjectIds, mintProjectId, ProjectIdSyntaxError } from './project-id.js';
import { invalidSkillNames, SkillNameSyntaxError } from '../services/skill-name.js';
import { readPeerConfigSummary, readPeerSkillConfig } from './peer-config.js';
import {
  isMigrationPendingFor,
  planRegistryMigration,
  READABLE_IDS_SCHEMA_VERSION,
  type ProjectIdRename,
} from './registry-migration.js';
import { findSlotIdForCwd, listSlotIds, readSlotMarker, writeSlotMarker } from './slot-marker.js';
import { withAdvisoryLock, writeJsonAtomic } from './advisory-lock.js';
import {
  ensureHomeDescription,
  firstFreePort,
  homeEntryName,
  isProjectDirectory,
  WorkspaceSelectionError,
  type WorkspaceSelection,
} from './start-selection.js';
import {
  ensureHomeGitignore,
  homeLocalDir,
  mutateWorkspaceFile,
  readWorkspaceFile,
  canonicalProjectPath,
  sameProjectPath,
  toProjectPath,
  WorkspaceFileError,
  workspaceFilePath,
  type WorkspaceFile,
} from './home-workspace.js';
import type {
  ConfirmedSpecProject,
  HomeProjectTrust,
  ProjectRecord,
  StoredWorkspaceRecord,
  WorkspaceRecord,
  WorkspacesFile,
} from './types.js';

// v2 (M33): WorkspaceRecord gains optional `plugins[]`. Legacy v1 records lack
// the field and read as predefined-only — no rewrite needed on read.
// v3 (2.1.0): readable project ids (M31 #13) + workspace `bindHost`/`publicUrl`.
// A v≤2 file with projects needs the id migration, which ONLY the server runs
// (`migrateIfNeeded`, before listen). Until then reads see the migrated ids in
// memory and writes refuse with REGISTRY_MIGRATION_PENDING. An older binary
// refuses a v3 file (read() forward-compat guard): a one-way upgrade.
export const WORKSPACES_SCHEMA_VERSION = READABLE_IDS_SCHEMA_VERSION;
export const DEFAULT_WORKSPACE_PORT = 4500;
const DEFAULT_WORKSPACE_NAME = 'default';

/**
 * M33: plugin packages built into claude4spec core deps — always present in
 * every workspace regardless of the persisted `plugins[]`, trusted by virtue of
 * installation (outside the workspace `trustProjectPlugins` gate) and loaded
 * FIRST, before any workspace-declared plugin.
 *
 * Currently EMPTY. `@inharness-ai/c4s-plugin-simple-database-tables` used to sit
 * here as the preinstalled owner of `database-table`; it is retired in favour of
 * `@inharness-ai/c4s-plugin-database-tables`, the full spec implementation,
 * which a workspace declares in its own `plugins[]`. Leaving the retired package
 * here would not merely duplicate the type — base-tier registration is a plain
 * `Map.set` keyed by entity type, so the two would silently race for ownership
 * on load order, and their migrations share one `plugin_schema_migrations`
 * namespace (keyed by TYPE, not by package). The successor reads the same
 * on-disk format, so removing this entry loses no data.
 */
export const PREDEFINED_PLUGINS: readonly string[] = [];

/**
 * Find a project record by its stored directory. Single source of truth for
 * this lookup — reused by `resolveWorkspacesForCwd` below and by
 * `resolveWorkspaceProject` in `src/core/workspace/resolve.ts`. A hand-edited
 * `cwd` (moved repo) is found under its NEW path and keeps its stored `id`.
 */
export function findProjectByCwd(projects: ProjectRecord[], cwd: string): ProjectRecord | undefined {
  const target = path.resolve(cwd);
  return projects.find((p) => path.resolve(p.cwd) === target);
}

/**
 * True when `child` is the directory `parent` itself or lies under it (both
 * resolved). The one path-containment rule — "inside this home", "under this
 * root" — shared by the CLI resolution (`src/core/workspace/resolve.ts`), the
 * trust write (`trust-plugins.ts`) and the release shadow scope, so the rules
 * cannot drift apart.
 */
export function isPathWithin(parent: string, child: string): boolean {
  const rel = path.relative(path.resolve(parent), path.resolve(child));
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

/**
 * 2.1.89 (M31 `bzgfftsf`): a directory is compared by its CANONICAL path —
 * symlinks resolved, and the letter case the file system itself reports
 * (`realpath` of the OS), so on a case-insensitive volume `/a/Proj` and
 * `/a/proj` are one directory and on a case-sensitive one two. A path that
 * does not exist (a registered project whose directory is gone) is resolved
 * through its nearest existing ancestor.
 */
export function canonicalDirPath(dir: string): string {
  const abs = path.resolve(dir);
  const tail: string[] = [];
  let cur = abs;
  for (;;) {
    try {
      return path.join(fs.realpathSync.native(cur), ...tail);
    } catch {
      const parent = path.dirname(cur);
      if (parent === cur) return abs;
      tail.unshift(path.basename(cur));
      cur = parent;
    }
  }
}

/**
 * 2.1.89 (M31 `bzgfftsf`): the registration's nesting refusal. A project
 * directory may neither lie inside the directory of another project of the
 * registry nor contain one.
 */
export class ProjectNestedError extends Error {
  readonly code = 'PROJECT_NESTED';
  constructor(
    readonly dir: string,
    readonly other: string,
    readonly relation: 'inside' | 'contains',
  ) {
    super(
      relation === 'inside'
        ? `${dir} lies inside the directory of another project of the workspace (${other})`
        : `${dir} contains the directory of another project of the workspace (${other})`,
    );
    this.name = 'ProjectNestedError';
  }
}

/**
 * 2.1.89 (M31 `bzgfftsf`) — THE one definition of the nesting condition. The
 * registration core calls it before any write (every path: a new project, an
 * existing directory, `c4s trust-plugins`), and so does the first step of a
 * registered project's activation (M01 `dsh8ezbz`), because a hand edit of
 * `workspace.json` bypasses the registration. `projects` are the other
 * projects' directories; one canonically equal to `dir` is a reuse of that
 * record, not a nesting — and the registration looks the reuse up the same
 * way (`findProjectByCanonicalDir`). Throws {@link ProjectNestedError}.
 */
export function assertNotNested(dir: string, projects: readonly string[]): void {
  const self = canonicalDirPath(dir);
  for (const other of projects) {
    const canon = canonicalDirPath(other);
    if (canon === self) continue;
    if (isPathWithin(canon, self)) throw new ProjectNestedError(path.resolve(dir), path.resolve(other), 'inside');
    if (isPathWithin(self, canon)) throw new ProjectNestedError(path.resolve(dir), path.resolve(other), 'contains');
  }
}

/** The entry whose directory is canonically `dir` (see {@link canonicalDirPath}); the reuse lookup of a registration. */
function findProjectByCanonicalDir<T>(entries: ReadonlyArray<readonly [string, T]>, dir: string): T | undefined {
  const self = canonicalDirPath(dir);
  return entries.find(([d]) => canonicalDirPath(d) === self)?.[1];
}

/**
 * Every `(workspace, project)` whose `id` equals `id` — 0 or 1 per workspace,
 * 0/1/N across workspaces. The only project selector (`--project <id>`).
 */
export function findProjectsById(
  workspaces: WorkspaceRecord[],
  id: string,
): Array<{ workspace: WorkspaceRecord; project: ProjectRecord }> {
  const matches: Array<{ workspace: WorkspaceRecord; project: ProjectRecord }> = [];
  for (const workspace of workspaces) {
    const project = workspace.projects.find((p) => p.id === id);
    if (project) matches.push({ workspace, project });
  }
  return matches;
}

/**
 * The stored registry entry of a workspace this process serves is gone (another
 * process of this machine detached it after the view was taken). Registration
 * and removal refuse it the same way, before anything is written.
 * ASSUMPTION:dev-0603 — the routes answer it as 409 WORKSPACE_NOT_REGISTERED.
 */
export class WorkspaceEntryGoneError extends Error {
  readonly code = 'WORKSPACE_NOT_REGISTERED';
  constructor(name: string, file: string) {
    super(`workspace "${name}" no longer exists in ${file}`);
  }
}

/**
 * The stored entry a view was taken from: by name, with the same home (a
 * registry entry has none, so `undefined === undefined` there).
 */
function isStoredEntryOf(stored: StoredWorkspaceRecord, ws: Pick<WorkspaceRecord, 'name' | 'home'>): boolean {
  return stored.name === ws.name && stored.home === ws.home;
}

export class RegistryMigrationPendingError extends Error {
  readonly code = 'REGISTRY_MIGRATION_PENDING';
  constructor(file: string) {
    super(`${file} still uses pre-2.1.0 hash project ids — start the claude4spec server once to migrate it`);
  }
}

/**
 * 2.1.67 (M31 `zktorogu`): a refusal of `registerHome` that the start's
 * selection rule does not have — `$HOME` (the start selects `default` there,
 * the registration refuses: `INVALID_ARGS`, as is an invalid `name`), a
 * directory without `<home>/.claude4spec/workspace.json`
 * (`WORKSPACE_FILE_MISSING`) and a description that does not validate
 * (`WORKSPACE_FILE_INVALID`). The selection rule's own refusals stay
 * `WorkspaceSelectionError`. Every one is raised before anything is written.
 */
export type RegisterHomeErrorCode = 'INVALID_ARGS' | 'WORKSPACE_FILE_MISSING' | 'WORKSPACE_FILE_INVALID';

export class RegisterHomeError extends Error {
  constructor(
    readonly code: RegisterHomeErrorCode,
    message: string,
    readonly hint?: string,
  ) {
    super(message);
    this.name = 'RegisterHomeError';
  }
}

/** `registerHome`: the stored entry, and whether this call created it. */
export interface RegisterHomeResult {
  entry: StoredWorkspaceRecord;
  created: boolean;
}

/**
 * `setSkillUsesConfirmation`: the list now stored (deduplicated, in the order
 * given) and, separately, the names of it that the project's `skill.uses` does
 * not carry — accepted all the same (M31 `naxqsfra`).
 */
export interface SkillUsesConfirmationResult {
  workspace: string;
  projectId: string;
  cwd: string;
  confirmedSkillUses: string[];
  notInSkillUses: string[];
}

/**
 * 2.1.95 (M31 `m87ebqar`): the outcome of `setSpecProjectsConfirmation` — the
 * pairs now stored, the ids of them confirmed by the consent rule (the stored
 * path equals the spec project's current path in the workspace view, M64
 * `2okosg8t`), and, apart, the ids not written: from `confirm` without a project
 * in the workspace, from `keep` without a stored pair.
 */
export interface SpecProjectsConfirmationResult {
  workspace: string;
  projectId: string;
  confirmedSpecProjects: ConfirmedSpecProject[];
  confirmed: string[];
  ignored: string[];
}

/**
 * A machine-local consent of one project changed (`setProjectTrust`,
 * `setSkillUsesConfirmation`). The server process subscribes and invalidates
 * the project's context (M31 `m31ctx001`); a CLI process has no listener.
 */
export type ProjectConsentListener = (ws: Pick<WorkspaceRecord, 'name' | 'home'>, projectId: string) => void;

/**
 * Effective workspace plugin package set = predefined ∪ user-added, deduped,
 * predefined first. This is what the M33 loader dynamic-imports at bootstrap.
 */
export function resolvePluginPackages(ws: Pick<WorkspaceRecord, 'plugins'>): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const pkg of [...PREDEFINED_PLUGINS, ...(ws.plugins ?? [])]) {
    if (!seen.has(pkg)) {
      seen.add(pkg);
      out.push(pkg);
    }
  }
  return out;
}

/**
 * Most-recently-opened first; never-opened last, in registry order.
 *
 * Partitioned rather than sorted with a `?? ''` fallback, because `lastOpened`
 * is optional (`types.ts`) and an empty string only sorts below every ISO
 * timestamp by accident of the comparison. The rule the readers want stated is
 * "no timestamp means last, in file order", so it is stated. Shared by the two
 * places that order workspaces — the bare-start pick below and
 * `c4s list-workspaces` — so they cannot drift apart on the absent case.
 */
export function byLastOpenedDesc<T extends { lastOpened?: string }>(rows: readonly T[]): T[] {
  const opened = rows.filter((r) => r.lastOpened !== undefined);
  const neverOpened = rows.filter((r) => r.lastOpened === undefined);
  opened.sort((a, b) => b.lastOpened!.localeCompare(a.lastOpened!));
  return [...opened, ...neverOpened];
}

/**
 * Global registry root. `C4S_HOME` override exists for dev/E2E so a test run
 * never touches the real `~/.claude4spec/`.
 */
export function workspaceBaseDir(): string {
  return process.env.C4S_HOME ?? path.join(os.homedir(), '.claude4spec');
}

function nowIso(): string {
  return new Date().toISOString();
}

/**
 * The flag-combination table's port rule (M31 `qglsgonq`): a port that is the
 * `defaultPort` of another entry than `self` is refused.
 */
function assertPortFreeIn(data: WorkspacesFile, port: number, self: string | null): void {
  const owner = data.workspaces.find((w) => w.name !== self && w.defaultPort === port);
  if (owner) {
    throw new WorkspaceSelectionError(
      'PORT_TAKEN_BY_WORKSPACE',
      `port ${port} is the port of workspace '${owner.name}'`,
      `pass another --port, or start workspace '${owner.name}' with --workspace ${owner.name}`,
    );
  }
}

const WORKSPACE_NAME_RE = /^[a-zA-Z0-9._-]{1,40}$/;

/** The registry's workspace-name syntax; throws a plain Error naming the rule. */
export function assertValidWorkspaceName(name: string): void {
  if (!WORKSPACE_NAME_RE.test(name) || name === '.' || name === '..') {
    throw new Error(
      `workspace name "${name}" invalid — 1-40 chars, allowed [a-zA-Z0-9._-] (it becomes a directory under ~/.claude4spec/)`,
    );
  }
}

/**
 * M31 / L1: single-file registry over `~/.claude4spec/workspaces.json`.
 * Every mutation re-reads the file under an advisory lock (`wx` lock file,
 * pid content, ~5s stale timeout) and writes atomically (tmp + rename), so
 * N concurrent server processes can share the registry.
 *
 * 2.1.58 (M31 `fjsgq19h`, `t97gncju`): an entry is either a REGISTRY workspace
 * (projects and plugins in the entry) or a workspace WITH A HOME (projects and
 * plugins in the committed `<home>/.claude4spec/workspace.json`, the entry
 * keeps only what belongs to the machine). Every read API returns the composed
 * VIEW. The home file is read once per registry instance and kept: a change
 * made from outside (`git pull`) applies from the next process start, while
 * this registry's own writes (registration, removal) update the view at once.
 *
 * A home file that does not validate refuses only the START of its own
 * workspace (`openView`) and the writes into it. Every other read keeps
 * answering: the broken entry reads with no projects and no plugins and carries
 * `fileError` (ASSUMPTION:dev-0103), so one broken repo never takes listing,
 * resolution or registration in the other workspaces down with it.
 */
export class WorkspaceRegistry {
  readonly baseDir: string;
  private readonly file: string;
  /**
   * The `workspace.json` of each home as this process sees it — or the refusal
   * reading it produced, kept as well (a broken file is not re-read on every
   * listing; like any outside change, its fix applies from the next start).
   */
  private readonly homeFiles = new Map<string, WorkspaceFile | WorkspaceFileError>();
  /** Homes whose directory was absent when their file failed to read (kept like the refusal). */
  private readonly missingHomes = new Set<string>();
  /** Consent-change listeners of this process (the server's context cache). */
  private readonly consentListeners = new Set<ProjectConsentListener>();

  constructor(baseDir: string = workspaceBaseDir()) {
    this.baseDir = baseDir;
    this.file = path.join(baseDir, 'workspaces.json');
  }

  get filePath(): string {
    return this.file;
  }

  // ─── read API ─────────────────────────────────────────────────────────────

  listWorkspaces(): WorkspaceRecord[] {
    return this.read().workspaces.map((w) => this.compose(w));
  }

  getWorkspace(name: string): WorkspaceRecord | null {
    const stored = this.read().workspaces.find((w) => w.name === name);
    return stored ? this.compose(stored) : null;
  }

  /**
   * 2.1.112: the stored entries as the registry file holds them — no view is
   * composed, so no home's `workspace.json` is read. The start's rule matches
   * project directories and nested homes against these before it selects.
   */
  listStoredEntries(): StoredWorkspaceRecord[] {
    return this.read().workspaces.map((w) => ({ ...w }));
  }

  findByPort(port: number): WorkspaceRecord | null {
    const stored = this.read().workspaces.find((w) => w.defaultPort === port);
    return stored ? this.compose(stored) : null;
  }

  /**
   * rev-0022: refuse a view whose stored entry is gone — BEFORE a caller touches
   * the project directory (the activation's file steps), so the refusal really
   * writes nothing. One raw read of `workspaces.json`: no view is composed (no
   * `workspace.json` read) and no migration is planned. Not a lock: the writes
   * re-check under the registry lock for a detach racing this call.
   */
  assertStoredEntry(ws: WorkspaceRecord): void {
    if (!this.readRaw().workspaces.some((w) => isStoredEntryOf(w, ws))) {
      throw new WorkspaceEntryGoneError(ws.name, this.file);
    }
  }

  getProject(ws: WorkspaceRecord, id: string): ProjectRecord | null {
    const fresh = this.getWorkspace(ws.name) ?? ws;
    return fresh.projects.find((p) => p.id === id) ?? null;
  }

  /**
   * Every workspace containing a project for this cwd (0/1/N rule for the CLI).
   * Matches the project path of each view — the stored `cwd` of a registry
   * record, or a `workspace.json` path resolved against `home` — so after a
   * hand-edited path the project resolves from its new directory with its
   * unchanged `id`. A caller that already holds the views passes them, so the
   * registry is not read a second time.
   */
  resolveWorkspacesForCwd(cwd: string, views: readonly WorkspaceRecord[] = this.listWorkspaces()): WorkspaceRecord[] {
    return views.filter((w) => findProjectByCwd(w.projects, cwd) !== undefined);
  }

  /**
   * 2.1.58 (M31 `vzkw903j`): the workspace's SLOTS DIRECTORY — owned here, not
   * by M41. Registry workspace: `~/.claude4spec/<workspace>/`; workspace with a
   * home: `<home>/.claude4spec/local/`. It also holds the `node_modules` of the
   * workspace's plugin packages and (2.1.64, a home only) the workspace database
   * `workspace.sqlite` (M41 `zyj684t8`, `openWorkspaceDb`) — no clash: ids are
   * `[a-z0-9-]` only. A registry workspace has no workspace database.
   */
  slotsDir(ws: Pick<WorkspaceRecord, 'name' | 'home'>): string {
    return ws.home !== undefined ? homeLocalDir(ws.home) : path.join(this.baseDir, ws.name);
  }

  /**
   * The slots directory of every workspace in the registry, from the stored
   * entries alone (name / home) — no `workspace.json` is read.
   */
  listSlotsDirs(): string[] {
    return this.read().workspaces.map((w) => this.slotsDir(w));
  }

  /** DB slot of one project: `<slots directory>/<project-id>/`. */
  slotDir(ws: Pick<WorkspaceRecord, 'name' | 'home'>, projectId: string): string {
    return path.join(this.slotsDir(ws), projectId);
  }

  /**
   * The slot a context build opens its database in, with its continuity
   * checked (M31 `vzkw903j`). The slot records the directory it serves:
   *  - registry workspace — the marker is (re)pointed at `cwd`, so a hand-edited
   *    `cwd` (moved repo) keeps its slot and a later re-registration from the
   *    new directory recovers it;
   *  - workspace with a home — the `id` comes from `workspace.json`, never from a
   *    slot. A slot whose recorded directory differs from the view's path for
   *    this `id` is QUARANTINED: moved aside under `local/.quarantine/` (a name
   *    no minted id can take), neither assigned nor deleted, and the project
   *    starts on an empty slot. ASSUMPTION:dev-0102 — the quarantine is
   *    `local/.quarantine/<id>-<epoch ms>/`; the spec names no location.
   */
  prepareSlot(ws: WorkspaceRecord, projectId: string, cwd: string): string {
    const dir = this.slotDir(ws, projectId);
    if (ws.home !== undefined) {
      const marker = readSlotMarker(dir);
      if (marker !== null && path.resolve(marker.cwd) !== path.resolve(cwd)) {
        const quarantine = path.join(this.slotsDir(ws), '.quarantine');
        fs.mkdirSync(quarantine, { recursive: true });
        const target = path.join(quarantine, `${projectId}-${Date.now()}`);
        fs.renameSync(dir, target);
        console.warn(
          `[workspace] slot of project '${projectId}' belonged to ${marker.cwd}, not ${path.resolve(cwd)} — quarantined to ${target}; the project starts with an empty slot`,
        );
      }
    }
    writeSlotMarker(dir, cwd);
    return dir;
  }

  /**
   * 2.1.58 (M31 `ssn335r8`): build the workspace VIEW eagerly, before listen.
   * For a workspace with a home this ensures `<home>/.claude4spec/.gitignore`
   * carries `local/`, then reads and validates `workspace.json` — an unreadable
   * or malformed file, an entry without `id`, or a repeated `id` throws a
   * `WorkspaceFileError`, which refuses the start. A registry workspace has
   * nothing to compose. The file is read once: a read this instance already
   * made (or its refusal) is reused, never repeated.
   */
  openView(name: string): WorkspaceRecord {
    const stored = this.read().workspaces.find((w) => w.name === name);
    if (!stored) throw new Error(`workspace "${name}" does not exist in ${this.file}`);
    if (stored.home !== undefined) {
      ensureHomeGitignore(stored.home);
      this.homeFile(stored.home);
    }
    return this.compose(stored);
  }

  // ─── mutations ────────────────────────────────────────────────────────────

  /** `selectOrCreateEntry`, composed into the view. */
  selectOrCreate(sel: WorkspaceSelection = {}): WorkspaceRecord {
    return this.compose(this.selectOrCreateEntry(sel));
  }

  /**
   * 2.1.112 (M31 `m31wsel01`, flag combinations `qglsgonq`): the start's
   * workspace selection rule as it lands in the registry, first match wins —
   *  1. `--workspace <name>` selects (or creates a registry entry of) that name;
   *     `--global` is `--workspace default`, refused (`GLOBAL_FLAG_CONFLICT`)
   *     together with `--workspace` or `--cwd`; `--workspace` with `--cwd`
   *     goes by the combination table;
   *  2. `--cwd <dir>` names the workspace HOME: `$HOME` → `default`; the `home`
   *     of an entry → that entry; otherwise a new entry with that home (the
   *     directory created when absent), named by `--workspace` or the directory
   *     name (`-2`, `-3`… on a collision); a project directory is refused
   *     (`CWD_IS_PROJECT`), a directory under another entry's home or under the
   *     workspace the walk-up to the repository root found too (`CWD_INSIDE_HOME`);
   *  3–5. a bare command arrives resolved (`start-rule.ts`): either as a name
   *     (the registry workspace its project is in, `default` for "globally") or
   *     as `home` — the walk-up's workspace or the place a new one is founded
   *     in — whose entry is selected, or created with its description.
   *
   * `--port` never selects (2.1.112): it overrides and persists the selected
   * entry's `defaultPort`, or seeds a new entry's; a port that is another
   * entry's `defaultPort` is refused (`PORT_TAKEN_BY_WORKSPACE`). A new entry
   * without `--port` gets the first free port from 4500 among the entries;
   * `--mode` seeds a new entry only. `lastOpened` is never read here — it only
   * orders `c4s list-workspaces`. A selection with no selector at all is a
   * caller's error (no silent guess). Every refusal is raised before anything
   * is written.
   *
   * The stored entry only, so no `workspace.json` is read: the start
   * (`openStartWorkspace` in `src/bin/launch.ts`) leaves the single eager read
   * of the home file to `openView`, after `.gitignore` is ensured.
   */
  selectOrCreateEntry(sel: WorkspaceSelection = {}): StoredWorkspaceRecord {
    if (sel.global === true && (sel.name != null || sel.cwd !== undefined)) {
      const other = sel.name != null ? `--workspace ${sel.name}` : `--cwd ${sel.cwd}`;
      throw new WorkspaceSelectionError(
        'GLOBAL_FLAG_CONFLICT',
        `--global selects workspace '${DEFAULT_WORKSPACE_NAME}' and cannot be combined with ${other}`,
        `drop --global, or drop ${sel.name != null ? '--workspace' : '--cwd'}`,
      );
    }
    const name = sel.global === true ? DEFAULT_WORKSPACE_NAME : (sel.name ?? undefined);
    if (name !== undefined) assertValidWorkspaceName(name);
    const userHome = path.resolve(sel.userHome ?? os.homedir());
    const cwdDir = sel.cwd !== undefined ? path.resolve(sel.cwd) : undefined;
    const resolvedHome = cwdDir === undefined && sel.home !== undefined ? path.resolve(sel.home) : undefined;
    if (cwdDir === undefined && resolvedHome === undefined && name === undefined) {
      throw new Error('no workspace selector: pass --workspace, --global or --cwd, or resolve a bare start first');
    }
    const override = sel.port ?? undefined;
    const opens = sel.open !== false;
    return this.withLock((data) => {
      const assertPortFree = (port: number, self: string | null) => assertPortFreeIn(data, port, self);
      const create = (name: string, port: number | undefined, home?: string): StoredWorkspaceRecord => {
        assertValidWorkspaceName(name);
        // Workspace identity is the name: a second entry with it would shadow the first.
        if (data.workspaces.some((w) => w.name === name)) {
          throw new Error(`workspace "${name}" already exists — pass --workspace ${name} explicitly`);
        }
        if (port !== undefined) assertPortFree(port, null);
        const rec: StoredWorkspaceRecord = {
          name,
          ...(home !== undefined ? { home } : {}),
          mode: sel.mode ?? 'prod',
          defaultPort: port ?? firstFreePort(data.workspaces, DEFAULT_WORKSPACE_PORT),
          ...(opens ? { lastOpened: nowIso() } : {}),
          ...(home !== undefined ? {} : { projects: [] }),
        };
        // The home and its description exist before the entry naming them is written.
        if (home !== undefined) ensureHomeDescription(home);
        data.workspaces.push(rec);
        return rec;
      };

      let ws: StoredWorkspaceRecord;
      if (cwdDir !== undefined) {
        const found = this.entryForHome(data, cwdDir, name, userHome, sel.enclosingHome);
        ws = 'existing' in found ? found.existing : create(found.name, override, found.home);
      } else if (resolvedHome !== undefined) {
        // Steps 3 and 5: open the workspace of this home, or found it.
        ws =
          data.workspaces.find((w) => w.home !== undefined && path.resolve(w.home) === resolvedHome) ??
          create(homeEntryName(resolvedHome, new Set(data.workspaces.map((w) => w.name))), override, resolvedHome);
      } else {
        ws = data.workspaces.find((w) => w.name === name) ?? create(name!, override);
      }
      if (override !== undefined && ws.defaultPort !== override) {
        assertPortFree(override, ws.name);
        ws.defaultPort = override;
      }
      if (opens) ws.lastOpened = nowIso();
      return ws;
    });
  }

  /**
   * Steps 2 and 4 of the selection rule for one home directory (resolved),
   * with the `--workspace` name when given: the entry it selects, or the entry
   * to create. Throws the combination table's refusals; writes nothing.
   */
  private entryForHome(
    data: WorkspacesFile,
    dir: string,
    name: string | undefined,
    userHome: string,
    walkedUpHome?: string,
  ): { existing: StoredWorkspaceRecord } | { name: string; home?: string } {
    const byName = (n: string) => data.workspaces.find((w) => w.name === n);
    if (dir === userHome) {
      if (name != null && name !== DEFAULT_WORKSPACE_NAME) {
        throw new WorkspaceSelectionError(
          'WORKSPACE_HOME_MISMATCH',
          `--cwd ${dir} is your home directory, which selects workspace '${DEFAULT_WORKSPACE_NAME}', not '${name}'`,
          `drop --cwd to start workspace '${name}', or pass --workspace ${DEFAULT_WORKSPACE_NAME}`,
        );
      }
      const existing = byName(DEFAULT_WORKSPACE_NAME);
      return existing ? { existing } : { name: DEFAULT_WORKSPACE_NAME };
    }
    const isHomeOf = (w: StoredWorkspaceRecord) => w.home !== undefined && path.resolve(w.home) === dir;
    const owner = data.workspaces.find(isHomeOf);
    if (name != null) {
      const named = byName(name);
      if (named) {
        if (isHomeOf(named)) return { existing: named };
        throw new WorkspaceSelectionError(
          'WORKSPACE_HOME_MISMATCH',
          named.home !== undefined
            ? `workspace '${name}' has the home ${named.home}, not ${dir}`
            : `workspace '${name}' is a registry workspace — it has no home directory, so --cwd ${dir} cannot select it`,
          named.home !== undefined
            ? `pass --cwd ${named.home}, or drop --cwd to start workspace '${name}'`
            : `drop --cwd to start workspace '${name}', or pass another --workspace name to create a workspace with the home ${dir}`,
        );
      }
      // ASSUMPTION:dev-0504 — a new name over a directory that already is a home is refused too.
      if (owner) {
        throw new WorkspaceSelectionError(
          'WORKSPACE_HOME_MISMATCH',
          `${dir} is already the home of workspace '${owner.name}'`,
          `pass --workspace ${owner.name}, or drop --workspace`,
        );
      }
    } else if (owner) {
      return { existing: owner };
    }
    if (isProjectDirectory(dir)) {
      throw new WorkspaceSelectionError(
        'CWD_IS_PROJECT',
        `${dir} is a project directory (it has .claude4spec/config.json) — a workspace home is not a project`,
        `start claude4spec without flags in ${dir}, or pass --global`,
      );
    }
    const enclosing = data.workspaces.find((w) => w.home !== undefined && isPathWithin(w.home, dir));
    if (enclosing) {
      throw new WorkspaceSelectionError(
        'CWD_INSIDE_HOME',
        `${dir} lies inside the home of workspace '${enclosing.name}' (${enclosing.home})`,
        `pass --cwd ${enclosing.home}`,
      );
    }
    if (walkedUpHome !== undefined && path.resolve(walkedUpHome) !== dir) {
      throw new WorkspaceSelectionError(
        'CWD_INSIDE_HOME',
        `${dir} lies inside the workspace whose description is ${workspaceFilePath(walkedUpHome)}`,
        `pass --cwd ${walkedUpHome}`,
      );
    }
    return { name: name ?? homeEntryName(dir, new Set(data.workspaces.map((w) => w.name))), home: dir };
  }

  /**
   * 2.1.67 (M31 `zktorogu`): register an EXISTING workspace home without a
   * server. The conditions and the outcome of `name` / `port` are those of
   * step 2 of the selection rule (`m31wsel01`) and the flag-combination table
   * (`qglsgonq`), with two differences: `$HOME` is refused (`INVALID_ARGS`), not
   * the choice of `default`, and the directory must already carry
   * `<home>/.claude4spec/workspace.json` (`WORKSPACE_FILE_MISSING`; a file that
   * does not validate → `WORKSPACE_FILE_INVALID`).
   *
   * - Nothing is created on disk: no directory, no `.gitignore`, no
   *   `workspace.json` — the committed description is written neither by the CLI
   *   nor by the registry without a server.
   * - An entry with this `home` already there → returned unchanged
   *   (`created: false`), except `defaultPort`, overwritten by `port` as the
   *   table says (same port: nothing; another one: overwritten and persisted;
   *   another entry's `defaultPort`: `PORT_TAKEN_BY_WORKSPACE`).
   * - A new entry: named `name` or after the directory (`-2`, `-3`… on a
   *   collision), `defaultPort` = `port` or the first free one from 4500 among
   *   the entries, `mode: prod`, and no `lastOpened` — it was never opened.
   *   For the selection rule it is an ordinary entry with a home: a later start
   *   with `--cwd <home>` selects it in step 2.
   * - Written under the registry's advisory lock, with the entry-write
   *   guarantee (fresh read-modify-write of the whole file).
   */
  registerHome(home: string, opts: { name?: string; port?: number; userHome?: string } = {}): RegisterHomeResult {
    const dir = path.resolve(home);
    const userHome = path.resolve(opts.userHome ?? os.homedir());
    if (opts.name != null) {
      try {
        assertValidWorkspaceName(opts.name);
      } catch (err) {
        throw new RegisterHomeError('INVALID_ARGS', (err as Error).message);
      }
    }
    if (dir === userHome) {
      throw new RegisterHomeError(
        'INVALID_ARGS',
        `${dir} is your home directory — it cannot be registered as a workspace home`,
        'pass the directory of the repository that carries .claude4spec/workspace.json',
      );
    }
    const file = workspaceFilePath(dir);
    if (!fs.existsSync(file)) {
      throw new RegisterHomeError(
        'WORKSPACE_FILE_MISSING',
        `${dir} carries no ${file} — only an existing workspace home can be registered`,
        // 2.1.112 (record `register-home`): the start's rule founds the
        // workspace of the repository it is run in.
        `run \`claude4spec\` in ${dir} (\`cd ${dir} && npx @inharness-ai/claude4spec\`), or add the workspace description to the repository`,
      );
    }
    try {
      readWorkspaceFile(dir);
    } catch (err) {
      if (!(err instanceof WorkspaceFileError)) throw err;
      throw new RegisterHomeError('WORKSPACE_FILE_INVALID', err.message, 'fix the file by hand, then re-run');
    }
    return this.withLock((data) => {
      const found = this.entryForHome(data, dir, opts.name ?? undefined, userHome);
      if ('existing' in found) {
        const entry = found.existing;
        if (opts.port !== undefined && entry.defaultPort !== opts.port) {
          assertPortFreeIn(data, opts.port, entry.name);
          entry.defaultPort = opts.port;
        }
        return { entry, created: false };
      }
      if (opts.port !== undefined) assertPortFreeIn(data, opts.port, null);
      const entry: StoredWorkspaceRecord = {
        name: found.name,
        home: found.home ?? dir,
        mode: 'prod',
        defaultPort: opts.port ?? firstFreePort(data.workspaces, DEFAULT_WORKSPACE_PORT),
      };
      data.workspaces.push(entry);
      return { entry, created: true };
    });
  }

  /**
   * Idempotent: registers cwd into the workspace, creates the DB slot dir.
   *
   * Registry workspace — 2.1.0 id resolution, in order:
   *  1. a live record for this directory → reused as-is (id never recomputed);
   *  2. a slot in this workspace that belongs to this directory (a detached
   *     project) → its id is recovered, and so is the index in it;
   *  3. otherwise a fresh id minted from `config.json` `name` (an
   *     absent/unreadable config falls back to the directory name), unique
   *     against live ids AND every slot directory — a new project named like
   *     a detached one gets a suffix, never its slot.
   * Minting happens under the registry lock, whoever registers (server or
   * `c4s trust-plugins`).
   *
   * Workspace with a home (2.1.58, M31 `fzno8pd4`, `zovs1ohc`): the record goes
   * to `workspace.json` — `id` + path relative to `home` — under that file's
   * advisory lock. An entry with the same path is reused; otherwise the id is
   * minted unique within `workspace.json`, from committed content only (no
   * slots: they are per machine), so the whole team addresses the project by
   * the same id. The in-memory view is updated at once.
   *
   * The kind is taken from the view passed in (`ws.home`) — no registry read.
   */
  registerProject(ws: WorkspaceRecord, cwd: string, projectType?: string): ProjectRecord {
    const absCwd = path.resolve(cwd);
    if (ws.home !== undefined) return this.registerHomeProject(ws, absCwd, projectType);
    const wsDir = path.join(this.baseDir, ws.name);
    const project = this.withLock((data) => {
      const target = data.workspaces.find((w) => isStoredEntryOf(w, ws));
      if (!target) throw new WorkspaceEntryGoneError(ws.name, this.file);
      const projects = (target.projects ??= []);
      // A reuse is found canonically, as the nesting check compares: a symlink
      // alias (or another letter case on a case-insensitive volume) of a
      // registered directory is that record, never a second one.
      let p = findProjectByCwd(projects, absCwd) ?? findProjectByCanonicalDir(projects.map((x) => [x.cwd, x] as const), absCwd);
      if (!p) {
        // 2.1.89 (M31 `bzgfftsf`): refused before the write, under the lock.
        assertNotNested(absCwd, projects.map((x) => x.cwd));
        const live = new Set(projects.map((x) => x.id));
        const recovered = findSlotIdForCwd(wsDir, absCwd);
        const name = readPeerConfigSummary(absCwd).name;
        const id =
          recovered && !live.has(recovered)
            ? recovered
            : mintProjectId(
                name && name.trim() !== '' ? name : path.basename(absCwd),
                new Set([...live, ...listSlotIds(wsDir)]),
              );
        // 2.1.77 (M31 `t97gncju`): a new record carries the copy of the type.
        p = { cwd: absCwd, id, addedAt: nowIso(), ...(projectType !== undefined ? { projectType } : {}) };
        projects.push(p);
      }
      return p;
    });
    writeSlotMarker(this.slotDir(ws, project.id), project.cwd);
    return project;
  }

  private registerHomeProject(ws: WorkspaceRecord, absCwd: string, projectType?: string): ProjectRecord {
    const home = ws.home!;
    // Both refusals (PROJECT_PATH_IS_HOME / PROJECT_PATH_OUTSIDE_HOME) before any write.
    const rel = toProjectPath(home, absCwd);
    // This process's view already lists the path (the start's own view, or an
    // earlier write here): nothing to write, so `workspace.json` is not read a
    // second time — an outside change applies from the next start anyway.
    const seen = this.homeFiles.get(home);
    const listed =
      seen && !(seen instanceof WorkspaceFileError)
        ? (seen.projects.find((p) => path.resolve(home, p.path) === absCwd) ??
          findProjectByCanonicalDir(seen.projects.map((p) => [path.resolve(home, p.path), p] as const), absCwd))
        : undefined;
    if (listed) {
      this.prepareSlot(ws, listed.id, absCwd);
      return ws.projects.find((p) => p.id === listed.id && path.resolve(p.cwd) === absCwd) ?? { id: listed.id, cwd: absCwd };
    }
    // rev-0006: the committed file is written only while this machine still has
    // the entry — under the registry lock, so a view held since before a detach
    // of the workspace cannot write into its `workspace.json`.
    const id = this.withStoredHomeEntry(ws, () => {
      const { file, result } = mutateWorkspaceFile(home, (data) => {
        const existing =
          data.projects.find((p) => path.resolve(home, p.path) === absCwd) ??
          findProjectByCanonicalDir(data.projects.map((p) => [path.resolve(home, p.path), p] as const), absCwd);
        if (existing) return { next: null, result: existing.id };
        // 2.1.89 (M31 `bzgfftsf`): refused before the write, under the file's lock.
        assertNotNested(absCwd, data.projects.map((p) => path.resolve(home, p.path)));
        const name = readPeerConfigSummary(absCwd).name;
        const minted = mintProjectId(
          name && name.trim() !== '' ? name : path.basename(absCwd),
          new Set(data.projects.map((p) => p.id)),
        );
        const entry = { id: minted, path: rel, ...(projectType !== undefined ? { projectType } : {}) };
        return { next: { ...data, projects: [...data.projects, entry] }, result: minted };
      });
      this.homeFiles.set(home, file);
      return result;
    });
    this.prepareSlot(ws, id, absCwd);
    // The caller's view already folds in the machine-local trust of a project
    // it lists under this path; a newly minted project has none yet.
    return (
      ws.projects.find((p) => p.id === id && path.resolve(p.cwd) === absCwd) ?? {
        id,
        cwd: absCwd,
        ...(projectType !== undefined ? { projectType } : {}),
      }
    );
  }

  /**
   * Registry workspace: drop the record. Workspace with a home: drop the entry
   * from `workspace.json` (under its lock; the view follows at once) and the
   * project's machine-local trust from the registry entry. `false` = the id is
   * not a project of the workspace. A workspace whose stored entry is gone is
   * refused like the registration (`WorkspaceEntryGoneError`), nothing written.
   */
  removeProject(ws: WorkspaceRecord, id: string): boolean {
    if (ws.home !== undefined) {
      const home = ws.home;
      // Under the registry lock, like the registration: an entry this machine
      // no longer has does not get its committed file rewritten (rev-0021).
      return this.withLock((data) => {
        const target = data.workspaces.find((w) => isStoredEntryOf(w, ws));
        if (!target) throw new WorkspaceEntryGoneError(ws.name, this.file);
        const { file, result } = mutateWorkspaceFile(home, (current) => {
          const projects = current.projects.filter((p) => p.id !== id);
          return projects.length < current.projects.length
            ? { next: { ...current, projects }, result: true }
            : { next: null, result: false };
        });
        this.homeFiles.set(home, file);
        if (target.projectTrust) delete target.projectTrust[id];
        return result;
      });
    }
    return this.withLock((data) => {
      const target = data.workspaces.find((w) => isStoredEntryOf(w, ws));
      if (!target) throw new WorkspaceEntryGoneError(ws.name, this.file);
      if (!target.projects) return false;
      const before = target.projects.length;
      target.projects = target.projects.filter((p) => p.id !== id);
      return target.projects.length < before;
    });
  }

  touchLastOpened(wsName: string, projectId?: string): void {
    this.withLock((data) => {
      const ws = data.workspaces.find((w) => w.name === wsName);
      if (!ws) return null;
      ws.lastOpened = nowIso();
      if (projectId) {
        ws.lastOpenedProject = projectId;
        const p = ws.projects?.find((x) => x.id === projectId);
        if (p) p.lastOpened = nowIso();
      }
      return null;
    });
  }

  /**
   * M33 phase 2: read the machine-local plugin-trust decision for one project.
   * `undefined` = undecided (the loader shows a trust prompt on first open).
   * For a workspace with a home, a consent given under another project path
   * reads as undecided (folded in by the view, see `compose`).
   */
  getProjectTrust(ws: WorkspaceRecord, id: string): boolean | undefined {
    return this.getProject(ws, id)?.trustProjectPlugins;
  }

  /**
   * M33 phase 2: persist the plugin-trust decision per `(workspace × project)`.
   * Lives in `~/.claude4spec/workspaces.json`, NEVER in the repo (nor in
   * `workspace.json`). The caller is expected to trigger a `ProjectContext`
   * rebuild so the overlay (un)loads without a process restart.
   */
  setProjectTrust(ws: WorkspaceRecord, id: string, value: boolean): void {
    // Nothing written (unknown id, entry gone) → nothing invalidated, as in
    // `setSkillUsesConfirmation`.
    if (this.setTrustFlag(ws, id, 'trustProjectPlugins', value)) this.emitConsentChanged(ws, id);
  }

  /**
   * 2.1.67 (M31 `naxqsfra`, `44viw74p`): write the project's confirmed
   * skill-attachment names (`confirmedSkillUses`) — same key, lock and relative
   * path as `setProjectTrust`, never into the repo or `workspace.json`.
   *
   * - The list REPLACES the stored one whole (deduplicated, in the order given;
   *   `[]` clears it).
   * - Names the project's `skill.uses` does not carry are accepted and returned
   *   apart (`notInSkillUses`): a confirmation is not a validation of the config.
   * - In the server process the call invalidates the project's context
   *   (`m31ctx001`, through the consent listener).
   *
   * - 2.1.69: a project outside the workspace — nothing is written, the context
   *   is not invalidated, and the result is none (`null`). The CLI resolves the
   *   project from `--cwd` before it calls, so its refusals do not change.
   * - 2.1.69: every name is validated against the `skill.name` syntax (M52
   *   `wqvq1esb`); one name outside it refuses the whole write with
   *   {@link SkillNameSyntaxError} before anything reaches the registry — each
   *   channel reports it with its own bad-argument code.
   */
  setSkillUsesConfirmation(ws: WorkspaceRecord, id: string, names: readonly string[]): SkillUsesConfirmationResult | null {
    const bad = invalidSkillNames(names);
    if (bad.length > 0) throw new SkillNameSyntaxError(bad);
    const project = ws.projects.find((p) => p.id === id) ?? this.getProject(ws, id);
    if (!project) return null;
    const confirmed = [...new Set(names)];
    if (!this.setTrustFlag(ws, id, 'confirmedSkillUses', confirmed)) return null;
    const uses = new Set(readPeerSkillConfig(project.cwd)?.uses ?? []);
    this.emitConsentChanged(ws, id);
    return {
      workspace: ws.name,
      projectId: id,
      cwd: project.cwd,
      confirmedSkillUses: confirmed,
      notInSkillUses: confirmed.filter((n) => !uses.has(n)),
    };
  }

  /**
   * 2.1.95 (M31 `m87ebqar`, `44viw74p`; M64 `2okosg8t`): write the code
   * project's confirmed specification projects (`confirmedSpecProjects`, pairs
   * `{ id, path }`) — same key and lock as `setProjectTrust`: the `ProjectRecord`
   * of a registry workspace, the entry's `projectTrust[id]` (with the code
   * project's relative path) of a workspace with a home; never `workspace.json`.
   *
   * - An id of `confirm` gets a pair with the spec project's CURRENT path in the
   *   workspace view (the canonical relative path with a home, the record's
   *   `cwd` without one); one with no project in the workspace is not written
   *   and comes back in `ignored`.
   * - An id of `keep` keeps its stored pair, the path unchanged — a stale path
   *   is not moved onto the current one; one without a stored pair is not
   *   written and comes back in `ignored`. An id in both lists counts as `confirm`.
   * - Pairs whose id is in neither list are dropped.
   * - The call does NOT invalidate the project's context: nothing built into
   *   the context reads this field (unlike `setSkillUsesConfirmation`).
   *
   * - A code project outside the workspace: nothing is written, the result is
   *   none (`null`).
   * - Every id is validated against the project-id syntax (`fzno8pd4`); one id
   *   outside it refuses the whole write with {@link ProjectIdSyntaxError}
   *   before anything reaches the registry.
   */
  setSpecProjectsConfirmation(
    ws: WorkspaceRecord,
    id: string,
    keep: readonly string[],
    confirm: readonly string[],
  ): SpecProjectsConfirmationResult | null {
    const bad = invalidProjectIds([...keep, ...confirm]);
    if (bad.length > 0) throw new ProjectIdSyntaxError(bad);
    const homeView = ws.home !== undefined ? this.homeFile(ws.home) : undefined;
    return this.withLock((data) => {
      const target = data.workspaces.find((w) => w.name === ws.name);
      if (!target) return null;
      let stored: readonly ConfirmedSpecProject[];
      let currentPathOf: (specId: string) => string | undefined;
      let write: (pairs: ConfirmedSpecProject[]) => void;
      if (target.home === undefined) {
        const record = target.projects?.find((x) => x.id === id);
        if (!record) return null;
        stored = record.confirmedSpecProjects ?? [];
        currentPathOf = (specId) => target.projects?.find((x) => x.id === specId)?.cwd;
        write = (pairs) => {
          record.confirmedSpecProjects = pairs;
        };
      } else {
        const codePath = homeView?.projects.find((p) => p.id === id)?.path;
        if (!homeView || codePath === undefined) return null;
        const canonical = canonicalProjectPath(codePath);
        const current = target.projectTrust?.[id];
        // A record left from another path of the code project is voided (M31
        // `44viw74p`): none of its consents carries over.
        const base: HomeProjectTrust =
          current && sameProjectPath(current.path, canonical) ? current : { path: canonical };
        stored = base.confirmedSpecProjects ?? [];
        currentPathOf = (specId) => {
          const rel = homeView.projects.find((p) => p.id === specId)?.path;
          return rel === undefined ? undefined : canonicalProjectPath(rel);
        };
        write = (pairs) => {
          (target.projectTrust ??= {})[id] = { ...base, path: canonical, confirmedSpecProjects: pairs };
        };
      }

      const confirmSet = new Set(confirm);
      const pairs: ConfirmedSpecProject[] = [];
      const ignored: string[] = [];
      const seen = new Set<string>();
      for (const specId of [...keep, ...confirm]) {
        if (seen.has(specId)) continue;
        seen.add(specId);
        if (confirmSet.has(specId)) {
          const currentPath = currentPathOf(specId);
          if (currentPath === undefined) ignored.push(specId);
          else pairs.push({ id: specId, path: currentPath });
        } else {
          const kept = stored.find((p) => p.id === specId);
          if (kept) pairs.push({ id: kept.id, path: kept.path });
          else ignored.push(specId);
        }
      }
      write(pairs);
      const confirmed = pairs
        .filter((p) => {
          const currentPath = currentPathOf(p.id);
          return currentPath !== undefined && sameProjectPath(p.path, currentPath);
        })
        .map((p) => p.id);
      return { workspace: ws.name, projectId: id, confirmedSpecProjects: pairs, confirmed, ignored };
    });
  }

  /**
   * 2.1.95 (M64 `2okosg8t`): the current path of a project in the workspace
   * view, the one a spec-project consent is compared with — the canonical
   * relative path from `workspace.json` with a home, the record's `cwd` without
   * one. `null` = no such project in the workspace.
   */
  specProjectPath(ws: WorkspaceRecord, id: string): string | null {
    if (ws.home !== undefined) {
      const rel = this.homeFile(ws.home).projects.find((p) => p.id === id)?.path;
      return rel === undefined ? null : canonicalProjectPath(rel);
    }
    return this.getProject(ws, id)?.cwd ?? null;
  }

  /**
   * Subscribe to the machine-local consent writes of THIS process (M31
   * `m31ctx001`): the server invalidates the project's context on each. Returns
   * the unsubscribe.
   */
  onProjectConsentChanged(listener: ProjectConsentListener): () => void {
    this.consentListeners.add(listener);
    return () => this.consentListeners.delete(listener);
  }

  private emitConsentChanged(ws: Pick<WorkspaceRecord, 'name' | 'home'>, id: string): void {
    for (const listener of this.consentListeners) listener({ name: ws.name, home: ws.home }, id);
  }

  /**
   * 2.1.57 (M31 `44viw74p`, M52 `ybbal0vf`): whether this machine confirmed the
   * skill attachments of the project's committed config. Read live by the
   * `project-exposed` skill source on every registry query. ASSUMPTION:dev-0002.
   */
  getSpecSkillHooksTrust(ws: WorkspaceRecord, id: string): boolean {
    return this.getProject(ws, id)?.trustSpecSkillHooks === true;
  }

  /**
   * 2.1.57: persist the skill-attachment confirmation per `(workspace × project)`
   * in `~/.claude4spec/workspaces.json`, NEVER in the repo, next to
   * `trustProjectPlugins`. No context rebuild: the source reads it live, and the
   * listing of a thread is frozen anyway (from the next thread on).
   * ASSUMPTION:dev-0002 — one confirmation for the whole attachment list.
   */
  setSpecSkillHooksTrust(ws: WorkspaceRecord, id: string, value: boolean): void {
    this.setTrustFlag(ws, id, 'trustSpecSkillHooks', value);
  }

  /**
   * One write path for every machine-local consent. Registry workspace: the
   * field on the `ProjectRecord`. Workspace with a home (M31 `44viw74p`): the
   * entry's `projectTrust[id]`, stored together with the project's relative
   * path in the view; a record left from another path is replaced, not merged,
   * so no consent given for other code survives the move — the plugin consent
   * and the confirmed skill attachments alike. A fresh read-modify-write of the
   * whole registry file under its lock (`zovs1ohc`). `false` = nothing written
   * (no such entry or project).
   */
  private setTrustFlag<K extends 'trustProjectPlugins' | 'trustSpecSkillHooks' | 'confirmedSkillUses'>(
    ws: WorkspaceRecord,
    id: string,
    key: K,
    value: NonNullable<ProjectRecord[K]>,
  ): boolean {
    const viewPath = ws.home !== undefined ? this.homeFile(ws.home).projects.find((p) => p.id === id)?.path : undefined;
    return this.withLock((data) => {
      const target = data.workspaces.find((w) => w.name === ws.name);
      if (!target) return false;
      if (target.home === undefined) {
        const p = target.projects?.find((x) => x.id === id);
        if (!p) return false;
        p[key] = value;
        return true;
      }
      if (viewPath === undefined) return false;
      const trust = (target.projectTrust ??= {});
      const current = trust[id];
      // 2.1.69 (M31 `44viw74p`): stored in the canonical form — a trailing `/`
      // the file tolerates is not part of the path.
      const canonical = canonicalProjectPath(viewPath);
      const base: HomeProjectTrust =
        current && sameProjectPath(current.path, canonical) ? current : { path: canonical };
      trust[id] = { ...base, path: canonical, [key]: value };
      return true;
    });
  }

  /**
   * 2.1.62: the stored registry entry of a workspace (matched by name and home),
   * read fresh from `workspaces.json` without the lock and without composing a
   * view — the read side of `updateEntry` for a module that keeps its own data
   * in the entry (M54 lists `runnerHosts[]` through it). `null` = entry gone.
   */
  readStoredEntry(ws: Pick<WorkspaceRecord, 'name' | 'home'>): StoredWorkspaceRecord | null {
    return this.readRaw().workspaces.find((w) => isStoredEntryOf(w, ws)) ?? null;
  }

  /**
   * 2.1.62 (M31 `zovs1ohc`, entry-write guarantee): the one write path into a
   * workspace's registry entry for a module that is not the registry (M54
   * writes `runnerHosts[]` through it). `mutate` runs on the entry of the FRESHLY
   * read `workspaces.json`, under the registry's advisory lock, and changes it in
   * place; the whole file is then written back atomically. Fields of the entry
   * that neither this process nor `mutate` knows are kept as they were read.
   * The entry is matched like every other write — by name, with the same home —
   * and a gone entry is refused (`WorkspaceEntryGoneError`) with nothing written.
   */
  updateEntry<T>(ws: Pick<WorkspaceRecord, 'name' | 'home'>, mutate: (entry: StoredWorkspaceRecord) => T): T {
    return this.withLock((data) => {
      const target = data.workspaces.find((w) => isStoredEntryOf(w, ws));
      if (!target) throw new WorkspaceEntryGoneError(ws.name, this.file);
      return mutate(target);
    });
  }

  /**
   * 2.1.112 (M31 `udmmamcq`): drop one stored entry — matched like every other
   * write, by name with the same home — under the registry lock. The rollback
   * of the entry the conversion of a project into a workspace created; a home's
   * `workspace.json` is not touched, and this instance forgets its read of it.
   * `false` = no such entry.
   */
  removeEntry(ws: Pick<WorkspaceRecord, 'name' | 'home'>): boolean {
    const removed = this.withLock((data) => {
      const before = data.workspaces.length;
      data.workspaces = data.workspaces.filter((w) => !isStoredEntryOf(w, ws));
      return data.workspaces.length < before;
    });
    if (ws.home !== undefined) {
      this.homeFiles.delete(ws.home);
      this.missingHomes.delete(ws.home);
    }
    return removed;
  }

  /**
   * 2.1.0: persist `--host` / `--public-url` on a workspace. `undefined` leaves
   * a field untouched; `''` removes it (back to the default: loopback /
   * `http://localhost:<defaultPort>`). Callers validate `publicUrl` first.
   * Returns the stored entry — no view is composed, so no `workspace.json` is
   * read (the start sets these before its single eager read in `openView`).
   */
  setNetwork(wsName: string, net: { bindHost?: string; publicUrl?: string }): StoredWorkspaceRecord | null {
    return this.withLock((data) => {
      const ws = data.workspaces.find((w) => w.name === wsName);
      if (!ws) return null;
      if (net.bindHost !== undefined) {
        if (net.bindHost === '') delete ws.bindHost;
        else ws.bindHost = net.bindHost;
      }
      if (net.publicUrl !== undefined) {
        if (net.publicUrl === '') delete ws.publicUrl;
        else ws.publicUrl = net.publicUrl;
      }
      return ws;
    });
  }

  /** True while the file on disk still carries pre-2.1.0 hash ids. */
  isMigrationPending(): boolean {
    return isMigrationPendingFor(this.readRaw());
  }

  /**
   * 2.1.0: hash ids → readable ids, run by the server at start, before listen,
   * under the advisory lock. Per project: write the slot marker into the hash
   * slot → rename `<ws>/<hash>/` → `<ws>/<id>/`; then write the registry as v3.
   * Every step is detectable from disk, so a run interrupted after any rename
   * is completed by the next start (the renamed slot's marker names its
   * directory, and the plan adopts it). Detached projects' slots are left as
   * they are and recovered by their directory on re-registration. Entries with
   * a home are not touched (M31 `9yq1j7e8`).
   */
  migrateIfNeeded(): ProjectIdRename[] {
    fs.mkdirSync(this.baseDir, { recursive: true });
    return withAdvisoryLock(this.lockPath(), () => {
      const data = this.readRaw();
      if (!isMigrationPendingFor(data)) return [];
      const { file, renames } = planRegistryMigration(data, this.baseDir);
      for (const r of renames) {
        const from = path.join(this.baseDir, r.workspace, r.from);
        const to = path.join(this.baseDir, r.workspace, r.to);
        if (fs.existsSync(from) && !fs.existsSync(to)) {
          writeSlotMarker(from, r.cwd);
          fs.renameSync(from, to);
        } else if (fs.existsSync(to)) {
          writeSlotMarker(to, r.cwd);
        }
      }
      writeJsonAtomic(this.file, file);
      return renames;
    });
  }

  /**
   * Carry of config-v3 harvested values — first-wins: only fills the workspace
   * when registry creation predated knowing them. A dropped port logs a warn.
   */
  carryDefaults(wsName: string, carried: { defaultPort?: number; mode?: 'dev' | 'prod' }): void {
    if (carried.defaultPort == null && carried.mode == null) return;
    this.withLock((data) => {
      const ws = data.workspaces.find((w) => w.name === wsName);
      if (!ws) return null;
      if (carried.defaultPort != null && ws.defaultPort !== carried.defaultPort) {
        if (ws.defaultPort === DEFAULT_WORKSPACE_PORT && !this.portTakenUnsafe(data, carried.defaultPort, wsName)) {
          ws.defaultPort = carried.defaultPort;
        } else {
          console.warn(
            `[workspace] dropped carried port ${carried.defaultPort} — workspace "${wsName}" already has defaultPort ${ws.defaultPort}`,
          );
        }
      }
      return null;
    });
  }

  private portTakenUnsafe(data: WorkspacesFile, port: number, exceptName: string): boolean {
    return data.workspaces.some((w) => w.name !== exceptName && w.defaultPort === port);
  }

  // ─── view ────────────────────────────────────────────────────────────────

  /**
   * A home's `workspace.json` as this process sees it (read once, then kept),
   * or the `WorkspaceFileError` reading it produced — kept too.
   */
  private homeFileOrError(home: string): WorkspaceFile | WorkspaceFileError {
    let file = this.homeFiles.get(home);
    if (!file) {
      try {
        file = readWorkspaceFile(home);
      } catch (err) {
        if (!(err instanceof WorkspaceFileError)) throw err;
        file = err;
        // Probed only on the failure path: a missing directory is a moved or
        // deleted checkout, not a broken file (M31 `459ucmfg` `home-missing`).
        if (!fs.existsSync(home)) this.missingHomes.add(home);
      }
      this.homeFiles.set(home, file);
    }
    return file;
  }

  /** The strict read: the start (`openView`) and writes into the file refuse on a broken one. */
  private homeFile(home: string): WorkspaceFile {
    const file = this.homeFileOrError(home);
    if (file instanceof WorkspaceFileError) throw file;
    return file;
  }

  /**
   * Registry entry → view. A registry entry IS its view. An entry with a home
   * takes `projects` and `plugins` from `workspace.json`; each project's cwd is
   * its path resolved against `home`, and its trust is the entry's consent for
   * that id ONLY while it was given under the same relative path — otherwise
   * the project reads as undecided (M31 `44viw74p`).
   *
   * A `workspace.json` that does not validate does not throw here: the entry
   * reads with no projects and no plugins and carries `fileError`
   * (ASSUMPTION:dev-0103). Only `openView` — the start of that workspace —
   * and the writes into the file refuse on it.
   */
  private compose(stored: StoredWorkspaceRecord): WorkspaceRecord {
    const { projectTrust, projects, ...entry } = stored;
    if (stored.home === undefined) return { ...entry, projects: projects ?? [] };
    const home = stored.home;
    const file = this.homeFileOrError(home);
    if (file instanceof WorkspaceFileError) {
      return {
        ...entry,
        plugins: [],
        projects: [],
        fileError: { code: file.code, message: file.message },
        ...(this.missingHomes.has(home) ? { homeMissing: true as const } : {}),
      };
    }
    return {
      ...entry,
      plugins: [...file.plugins],
      projects: file.projects.map((p) => {
        const record: ProjectRecord = { id: p.id, cwd: path.resolve(home, p.path) };
        if (p.projectType !== undefined) record.projectType = p.projectType;
        const trust = projectTrust?.[p.id];
        if (trust && sameProjectPath(trust.path, p.path)) {
          if (trust.trustProjectPlugins !== undefined) record.trustProjectPlugins = trust.trustProjectPlugins;
          if (trust.trustSpecSkillHooks !== undefined) record.trustSpecSkillHooks = trust.trustSpecSkillHooks;
          if (trust.confirmedSkillUses !== undefined) record.confirmedSkillUses = [...trust.confirmedSkillUses];
          if (trust.confirmedSpecProjects !== undefined) {
            record.confirmedSpecProjects = trust.confirmedSpecProjects.map((c) => ({ id: c.id, path: c.path }));
          }
        }
        return record;
      }),
    };
  }

  // ─── persistence ─────────────────────────────────────────────────────────

  /**
   * Registry as callers see it: a pre-2.1.0 file is presented with its ids
   * migrated IN MEMORY (read-only CLI commands never migrate the file).
   */
  private read(): WorkspacesFile {
    const data = this.readRaw();
    return isMigrationPendingFor(data) ? planRegistryMigration(data, this.baseDir).file : data;
  }

  private readRaw(): WorkspacesFile {
    // 0.2.65: the read is ATTEMPTED, not pre-checked with `existsSync`.
    // `existsSync` answers false for two very different situations — the file
    // is absent, and the file cannot be reached because its directory is
    // unreadable (`~/.claude4spec` at mode 000, a root-owned home). Collapsing
    // them made `c4s list-workspaces` answer `[]` with exit 0 on a machine that
    // has workspaces, i.e. report "fresh machine" for "I am not allowed to
    // look". Only ENOENT is an empty registry; a permission or path error is a
    // read failure and propagates to REGISTRY_READ_FAILED.
    let text: string;
    try {
      text = fs.readFileSync(this.file, 'utf8');
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
        return { $schemaVersion: WORKSPACES_SCHEMA_VERSION, workspaces: [] };
      }
      throw new Error(`${this.file}: ${(err as Error).message}`);
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch (err) {
      throw new Error(`${this.file}: invalid JSON — ${(err as Error).message}`);
    }
    const data = parsed as WorkspacesFile;
    if (typeof data !== 'object' || data === null || !Array.isArray(data.workspaces)) {
      throw new Error(`${this.file}: expected { $schemaVersion, workspaces: [] }`);
    }
    // 2.1.12 (M31 edge cases): a damaged RECORD is a damaged registry. Without
    // this a workspace whose `projects` is not an array read through — a string
    // answered `.length`, so `c4s list-workspaces` printed the intact records
    // plus a garbage one instead of refusing: a partial answer is worse than none.
    // 2.1.58: an entry with a home is recognised by an absolute `home` and
    // carries no `projects` (its composition lives in `workspace.json`).
    data.workspaces.forEach((w, i) => {
      const rec = w as unknown as Record<string, unknown> | null;
      const base = typeof rec === 'object' && rec !== null && typeof rec.name === 'string' && typeof rec.defaultPort === 'number';
      const ok =
        base &&
        (rec!.home !== undefined
          ? typeof rec!.home === 'string' && path.isAbsolute(rec!.home) && rec!.projects === undefined
          : Array.isArray(rec!.projects) &&
            (rec!.projects as unknown[]).every(
              (p) => typeof p === 'object' && p !== null && typeof (p as { cwd?: unknown }).cwd === 'string',
            ));
      if (!ok) throw new Error(`${this.file}: workspaces[${i}] is not a workspace record`);
    });
    if (typeof data.$schemaVersion === 'number' && data.$schemaVersion > WORKSPACES_SCHEMA_VERSION) {
      throw new Error(
        `${this.file}: schema version ${data.$schemaVersion} not supported by this claude4spec version`,
      );
    }
    return data;
  }

  private lockPath(): string {
    return this.file + '.lock';
  }

  /**
   * Run `fn` under the registry lock while the stored entry of `ws` — by name,
   * with the same home — still exists; refuse otherwise. The registry is only
   * read here, never rewritten: `fn` writes the home's own file.
   */
  private withStoredHomeEntry<T>(ws: WorkspaceRecord, fn: () => T): T {
    fs.mkdirSync(this.baseDir, { recursive: true });
    return withAdvisoryLock(this.lockPath(), () => {
      const stored = this.readRaw().workspaces.find((w) => isStoredEntryOf(w, ws));
      if (!stored) throw new WorkspaceEntryGoneError(ws.name, this.file);
      return fn();
    });
  }

  /** Re-read under lock → mutate → atomic write. Returns the mutator's value. */
  private withLock<T>(mutate: (data: WorkspacesFile) => T): T {
    fs.mkdirSync(this.baseDir, { recursive: true });
    return withAdvisoryLock(this.lockPath(), () => {
      const data = this.readRaw();
      // Writing would persist ids nobody migrated the slots for — the server
      // migrates first (`migrateIfNeeded`), the CLI refuses.
      if (isMigrationPendingFor(data)) throw new RegistryMigrationPendingError(this.file);
      // 2.1.69 (M31 `m31cli01`): a mutation that changes nothing writes
      // nothing — an idempotent repeat leaves the registry file as it was.
      const before = JSON.stringify(data);
      data.$schemaVersion = WORKSPACES_SCHEMA_VERSION;
      const result = mutate(data);
      if (JSON.stringify(data) !== before) writeJsonAtomic(this.file, data);
      return result;
    });
  }
}
