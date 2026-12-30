import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { type Root } from '../shared/types.js';
import type { ElementsMenuEntry } from '../shared/elements-menu.js';
import {
  RESERVED_SYSTEM_ROOT_IDS,
  FIXED_COLLISION_TARGETS,
  USER_ROOT_KINDS,
  admittedUserRootKinds,
  isSystemRootId,
  isUserRootKind,
  multiRootViolation,
  namespacesOverlap,
  systemRootDir,
  userRootKindSubject,
  type SystemRootKind,
  type UserRootKind,
} from '../shared/root-kinds.js';
import { PAGES_SUBJECT } from '../shared/subjects.js';
import { CELL_ACTIONS, cellModeOf, type CellAction, type CellMode } from '../shared/project-types.js';
import { hostSubjectRegistry } from './project-types/capabilities.js';
import { implementationChecksError, type ImplementationCheck } from '../shared/implementations.js';
import {
  commandParamsVersionError,
  commandsNeedParamsVersion,
  COMMAND_PARAMS_MIN_SCHEMA_VERSION,
  copyProjectCommands,
  moveChecksToCommands,
  projectCommandsError,
  type ProjectCommand,
} from '../shared/project-commands.js';
import { pluginBlacklistEntry, parseDisabledPluginsField, type DisabledPluginsConfig } from './core/plugin-host/disabled-plugins.js';

/**
 * 2.2.26 (M13 `no8witqs`, `o4ju2d7m`): the per-project plugin blacklist is the
 * plugin host's slice ({@link DisabledPluginsConfig}) — this type does not name
 * its key, and only the plugin host reads it.
 */
export interface Config extends DisabledPluginsConfig {
  $schemaVersion: number;
  name: string;
  /**
   * 0.1.96 multiroot: ordered list of the USER roots. 2.1.169 (M01 `nai0sy86`):
   * each entry carries `id`, `name`, `dir` and the mandatory `kind` (`pages` or
   * `sources`); a `pages` entry also `builtin`. With the `pages` capability
   * exactly one `pages` entry carries `builtin: true`. The system
   * roots (plans, briefs, patches, entities, releases) are registered in code
   * (`src/shared/root-kinds.ts`) and have no keys here — the former
   * `plansDir`/`briefsDir`/`patchesDir`/`entitiesDir`/`releasesDir` are gone.
   */
  roots: Root[];
  /**
   * 2.1.77 (M57 `y47yl4xt`, `zy42cyj7`): the project's type — a slug of the
   * project-type registry, set once at registration and never changed. Absent ⇒
   * `spec` (every project from before types). API write mode `fixed`.
   */
  projectType?: string;
  writingStyle: string | null;
  /**
   * 0.1.58: one-line "elevator pitch" (0–200 chars) describing this specification.
   * Surfaced to chat agents of OTHER workspace projects via the
   * `<workspace_projects>` prompt block, so a peer agent knows what this spec is
   * before consulting it through `c4s-tools.ask`. Local-only — distinct from the
   * remote `project.description` (peer-spec, different endpoint, no sync).
   * Additive — no `$schemaVersion` bump; missing/`null` = no description.
   */
  description?: string | null;
  /**
   * 0.1.51: language the agent writes SPEC CONTENT in (pages, entity descriptions,
   * briefs). Display name from `SUPPORTED_LANGUAGES` (src/shared/languages.ts) or
   * `null` = no language directive (pre-0.1.51 behaviour). Top-level because it
   * governs the produced artifact, not the conversation. Additive — no
   * `$schemaVersion` bump; missing field = `null`.
   */
  language: string | null;
  onboardingCompleted: boolean;
  // 2.2.26 (M13 `o4ju2d7m`, `m13actv0`): the plugin blacklist comes from the
  // plugin host's slice (`extends DisabledPluginsConfig`). The type whitelist
  // `entities` it replaces is gone: a leftover `entities` key is a key without a
  // registry row — ignored, warned about once per project, left in the file.
  /**
   * 2.1.50 (M13 `o4ju2d7m`): the team's ELEMENTS menu layout — committed with
   * the rest of the shared config. Absent = flat list in `sidebarTab.order`.
   * The loader checks the SHAPE only ({@link parseElementsMenu}); the save
   * rules (labels, uniqueness, non-empty groups) are enforced by PATCH, so a
   * file that breaks them after a git merge still loads. Additive — no
   * `$schemaVersion` bump.
   */
  elementsMenu?: ElementsMenuEntry[];
  consistency?: ConsistencyConfig;
  agent?: AgentConfig;
  // 2.1.142 (M24, code-snippet `config-json-shape`): `remoteApiUrl` left the
  // file — the remote address is the production constant, overridden only by
  // the `--remote-url` start flag. A legacy key in an existing file is an
  // unknown key now — neither validated nor copied, so it never fails a build.
  // 2.1.55 (code-snippet `config-json-shape`): `remoteProjectId` left the file with
  // M25 (release push removed). A legacy key in an existing file is an unknown key
  // now — neither validated nor copied, so the next write drops it.
  // 2.1.158 (M28, M26 `hozcm4w5`): `git` left the file — git sync has no
  // settings (a push follows every committed release). A legacy `git.*` key
  // (`syncPushOnRelease`, `enabled`, `commitTarget`, `switchAfterRelease`) is a
  // key without a registry row: it loads without an error, a warning is logged
  // and the file is not rewritten.
  /**
   * 2.1.9 (M52 `wqvq1esb`): the project as a skill of its workspace — the
   * exposure fields (`name`, `description`, `entry`; 2.1.77: active only with
   * the type's `skill-exposure`). 2.2.8 (M77 `m5rt1n64`, file v6): the
   * attachments (`skill.uses`) and the exposer's `skill.contextTypes` left the
   * file — the step `5 → 6` ({@link migrateConfigToV6}) turns `skill.uses` into
   * `access` entries with `skills:read`. Read through {@link normalizeSkillConfig},
   * never field by field with `??`.
   */
  skill?: SkillConfig;
  // 2.2.8 (M64 `88s95dfu`, M77 `m5rt1n64`, file v6): `code.specProjects` left
  // the file — the spec projects of a code project are the `access` entries
  // with the `#spec-projects` package; the step `5 → 6` moves the list there.
  // A legacy `code` key is an unknown key now (read through the thin adapter
  // {@link normalizeCodeConfig} over `access`).
  /**
   * 2.1.109 (M65): `implementation.checks`, the legacy check list the file's
   * step `4 → 5` moves into `commands`; active only in a project that admits
   * brief implementation (`sources` + `commands` + `briefs`). Read through {@link normalizeImplementationConfig}.
   * 2.1.129 (M65 `t7fw7nwq`, M63 `kxc054ww`): `implementation.gates`, `.review`,
   * `.maxRounds` and the whole `planExecution` left the file — the settings of a
   * workflow are declared by its description and chosen when a run starts. A
   * legacy key in an existing file is an unknown key now: neither validated nor
   * copied, so the next write drops it.
   */
  implementation?: ImplementationConfig;
  /**
   * 2.1.117 (M68 `v38b9gxj`): the project's command registry — a list of
   * `{ id, kind, run, timeoutSeconds }`, default `[]`. Hand-edited only — not
   * writable through the API; validated whole when the file is read. `run`
   * carries no secrets (it is copied into workflow run files committed to git);
   * a secret reaches the command through the process's environment variables.
   * Brought in by the file's schema version 5 (`migrateConfigToV5`). Read through
   * {@link normalizeCommandsConfig}.
   */
  commands?: ProjectCommand[];
  /**
   * 2.2.8 (M77 `tz2eshcu`, `q7663nq1`, `m5rt1n64`): the access relation — what
   * this project may do toward other projects, one entry per target (a project
   * id or `"*"` for every target). Ordered by insertion: a read keeps the
   * file's order. Present in every project type; absent = `{}`. Validated on
   * load (hard error) and on write (`400`) by {@link checkAccessConfig}.
   */
  access?: AccessConfig;
}

/**
 * 2.2.8 (M77 `q7663nq1`): one entry of the access relation.
 *  - `allow` — cells of effective mode `pick` the project gets toward the
 *    target: a list of cells, `"*"` (every cell), or the attachment map
 *    `cell → context types | "*"` (it concerns only what the host puts into a
 *    turn, never access);
 *  - `deny` — cells of effective mode `open` the project does not get toward it.
 */
export interface AccessEntry {
  allow?: string[] | Record<string, string[] | '*'> | '*';
  deny?: string[];
}

/** 2.2.8 (M77 `m5rt1n64`): the `access` key — target id (or `"*"`) → entry, in insertion order. */
export type AccessConfig = Record<string, AccessEntry>;

/** The `access` entry that changes the effective mode toward every target (M77 `q7663nq1`). */
export const ACCESS_ALL_TARGETS = '*';

/**
 * 2.1.117 (M68 `v38b9gxj`): the single place the `commands` default is applied —
 * absent ⇒ `[]`. A copy, in file order, with exactly the four fields of a command.
 */
export function normalizeCommandsConfig(c: Pick<Config, 'commands'>): ProjectCommand[] {
  return copyProjectCommands(c.commands ?? []);
}

/** 2.1.103 (M65) — `implementation.*` as the file holds it; every key optional. */
export interface ImplementationConfig {
  /**
   * 2.1.109 (M65 `8chskqxk`, `ao0op0lo`): the commands the loop runs from the
   * code root after the builder's step. Hand-edited only — not writable through
   * the API; validated whole when the file is read.
   */
  checks?: ImplementationCheck[];
}

/** 2.1.109 (M65) — `implementation.*` with its default applied: `checks` `[]` (no check). */
export type NormalizedImplementationConfig = { checks: ImplementationCheck[] };

/**
 * The single place the `implementation.*` default is applied. 2.1.129: only
 * `checks` is left — `gates`, `review` and `maxRounds` are the settings of the
 * workflow's description, chosen when a run starts (M66 `84y3pgo2`).
 */
export function normalizeImplementationConfig(c: Pick<Config, 'implementation'>): NormalizedImplementationConfig {
  const k = c.implementation ?? {};
  return {
    // A copy, in file order, with exactly the three fields of a check.
    checks: (k.checks ?? []).map((c) => ({ name: c.name, run: c.run, timeoutSeconds: c.timeoutSeconds })),
  };
}

/**
 * 2.2.8 (M64 `88s95dfu`, M64 `sgayj9tv`): the cells of the `#spec-projects`
 * card's package — an `access` entry whose `allow` holds both connects the
 * target as a spec project of a code project.
 */
export const SPEC_PROJECTS_PACKAGE: readonly string[] = ['releases:read', 'patches:write'];

/**
 * 2.2.8 (M52 `ybbal0vf`, `1osy2o5r`): the cells of the `#skills` card's
 * package — an `access` entry whose `allow` holds it connects the target as a
 * provider of a skill.
 */
export const SKILLS_PACKAGE: readonly string[] = ['skills:read'];

/** `true` when `entry` allows `cell` (`subject:action`) by the cell itself or a wildcard, and does not deny it. */
function accessEntryAllows(entry: AccessEntry, cell: string): boolean {
  const [subject, action] = cell.split(':') as [string, CellAction];
  return accessCovers(accessAllowCells(entry), subject, action) && !accessCovers(entry.deny ?? [], subject, action);
}

/**
 * 2.2.8 (M77 `m5rt1n64`): the concrete targets of `access` — never the `"*"`
 * entry, which has no place in the order of targets (M64 `88s95dfu`) — whose
 * entry allows every cell of `cells`, in the relation's append order.
 */
export function accessTargetsWith(access: AccessConfig | undefined, cells: readonly string[]): string[] {
  const out: string[] = [];
  for (const [target, entry] of Object.entries(access ?? {})) {
    if (target === ACCESS_ALL_TARGETS || !isPlainObject(entry)) continue;
    if (cells.every((cell) => accessEntryAllows(entry, cell))) out.push(target);
  }
  return out;
}

/** 2.1.93 (M64) — the spec projects of a code project, as its readers see them. */
export interface NormalizedCodeConfig {
  specProjects: string[];
}

/**
 * 2.2.8 (file v6): a THIN ADAPTER for the readers of the former
 * `code.specProjects` — the targets of the `access` entries holding the whole
 * `#spec-projects` package ({@link SPEC_PROJECTS_PACKAGE}), in the relation's
 * append order. An entry with part of the package does not connect (M64
 * `88s95dfu`). The readers (`listCodeSpecProjects`, the spec-project reads,
 * the external skills' source) are rebuilt on `access` itself later.
 */
export function normalizeCodeConfig(c: Pick<Config, 'access'>): NormalizedCodeConfig {
  return { specProjects: accessTargetsWith(c.access, SPEC_PROJECTS_PACKAGE) };
}

/** 2.1.9 (M52) — `skill.*` as the file holds it; every key optional. */
export interface SkillConfig {
  /** The skill's address in the workspace (kebab-case); absent ⇒ no listing entry. */
  name?: string | null;
  description?: string | null;
  /** Path of a page of the base root; absent ⇒ {@link DEFAULT_SKILL_ENTRY}. */
  entry?: string | null;
}

/** 2.1.9 (M52) — `skill.*` with every default applied. */
export interface NormalizedSkillConfig {
  name: string | null;
  description: string | null;
  entry: string;
}

/** The default of `skill.entry`: the index page of the base root (M52 `wqvq1esb`). */
export const DEFAULT_SKILL_ENTRY = 'index.md';

/**
 * The single place the `skill.*` defaults are applied (no name/description,
 * entry = the base root's index page). 2.2.8 (M52 `ybbal0vf`): the
 * connections are not here — they are the `access` entries whose `skills:read`
 * passes the access evaluation, keyed by the provider's project id
 * (`services/exposed-projects.ts`).
 * 2.1.77 (M52 `ybbal0vf`): no `exposed`, no `scope` — exposure is the type's
 * capability `skill-exposure`, the scope follows from the type. Kept out of {@link defaults} so the
 * normalized config's existing shape — and every reader of it — stays as it was.
 */
export function normalizeSkillConfig(c: Pick<Config, 'skill'>): NormalizedSkillConfig {
  const s = c.skill ?? {};
  const str = (v: unknown): string | null => (typeof v === 'string' && v.trim() !== '' ? v.trim() : null);
  return {
    name: str(s.name),
    description: str(s.description),
    entry: str(s.entry) ?? DEFAULT_SKILL_ENTRY,
  };
}

export type ConsistencySeverity = 'off' | 'warn' | 'error';

export interface ConsistencyConfig {
  requireAcCoverage?: ConsistencySeverity;
  requireModuleAc?: ConsistencySeverity;
  /**
   * 0.2.35 — rule 14 (`tag-without-consumer`): a tag carried by entities that no
   * `<tagged_list>` embed anywhere selects on.
   *
   * OFF BY DEFAULT, like its two neighbours and for a sharper reason: a tag is
   * also a free-form filter axis (`list_entities({tags})`), so "nothing embeds
   * it" is a smell an author opts into hearing about, not a defect the host may
   * assert on a corpus that never agreed to the convention. Additive — no
   * `$schemaVersion` bump.
   */
  requireTagConsumer?: ConsistencySeverity;
}

export interface AgentConfig {
  // 0.1.62: the agent's own ANTHROPIC API key is intentionally NOT a config field.
  // It is a per-user secret kept in the per-project, gitignored
  // `agent_credential` table (M05 agcrdtbl), encrypted at-rest — never in this
  // team-shared / committed `config.json`. No `anthropicApiKey` field, no `$schemaVersion` bump.
  //
  // Brak pola = effective false (0.2.112; wczesniej true — zmiana lamiaca, bez
  // migracji: preset wlacza wylacznie jawne `true`). 0.2.8: default stosuje `normalizeConfig` przy
  // wczytaniu (konsumenci czytaja `config.agent.claudeUsePreset` wprost).
  // Additive — bez bumpu `$schemaVersion`.
  claudeUsePreset?: boolean;
  /**
   * 0.1.51: language the agent REPLIES TO THE USER in (chat), regardless of the
   * question's language. Display name from `SUPPORTED_LANGUAGES` or `null`/absent =
   * no directive. Nested under `agent` because it governs chat behaviour, not the
   * artifact. Additive — no `$schemaVersion` bump.
   */
  conversationalLanguage?: string | null;
  /**
   * 0.1.90: filesystem path scope for the chat agent. The implicit base (`cwd`
   * ∪ `pagesDir` when outside `cwd`) is added by the agent-adapters library;
   * these widen/narrow it. `allowedPaths` extends scope beyond the base;
   * `disallowedPaths` carves out (precedence: deny > allow > base). Absolute
   * recommended; relative entries resolve vs `cwd` in the runtime resolver
   * (M05). Read+write combined. Additive — no `$schemaVersion` bump.
   */
  allowedPaths?: string[];
  disallowedPaths?: string[];
  /**
   * 0.2.53: odbiera agentowi wbudowanemu grupy narzedzi `file-read` /
   * `file-write` / `shell`, wiec `Read`, `Grep`, `Glob`, `Edit`, `Write`,
   * `Bash`, `NotebookEdit` i `Skill` ZNIKAJA z katalogu modelu (a nie odmawiaja
   * dopiero przy uzyciu). Specyfikacja jest odtad czytana i zapisywana wylacznie
   * operacjami rdzenia — MCP jest poza gatingiem bez wyjatkow.
   *
   * BRAK POLA = `true`. Domyslka obejmuje rowniez istniejace projekty — swiadoma
   * regresja wsteczna, ta sama klasa decyzji co `git.enabled`. Powod: zapis
   * strony built-inem `Write` omijal `expectedHash`, capture wersji i
   * wstrzykiwanie anchorow, czyli caly kontrakt spojnosci C4S.
   *
   * Additive — no `$schemaVersion` bump.
   */
  disableDirectFilesystemAccess?: boolean;
}

export interface NormalizedConsistencyConfig {
  requireAcCoverage: ConsistencySeverity;
  requireModuleAc: ConsistencySeverity;
  requireTagConsumer: ConsistencySeverity;
}

export interface NormalizedAgentConfig {
  claudeUsePreset: boolean;
  conversationalLanguage: string | null;
  allowedPaths: string[];
  disallowedPaths: string[];
  disableDirectFilesystemAccess: boolean;
}

/**
 * 0.2.8 (C23): the shape `readConfig` GUARANTEES. Every nested branch that
 * `defaults()` covers is present with a real value, so consumers read
 * `config.agent.claudeUsePreset` / `config.consistency.requireAcCoverage` directly — never
 * `?? false` / `?? true` at the point of use. Applying those defaults is the
 * job of exactly one function ({@link normalizeConfig}); `defaults()` remains
 * the only source of the VALUES.
 *
 * 2.2.26: the plugin blacklist stays optional in the type (its absent state is
 * equivalent to `[]`, which `defaults()` supplies); its one reader, the plugin
 * host, treats `undefined` as `[]`.
 *
 * Assignable to `Config`, so every consumer typed against `Config` keeps
 * compiling; only consumers that WANT the guarantee widen their param type to
 * `NormalizedConfig` and drop their `??`.
 */
export type NormalizedConfig = Config & {
  projectType: string;
  access: AccessConfig;
  agent: NormalizedAgentConfig;
  consistency: NormalizedConsistencyConfig;
  description: string | null;
};

/**
 * v3 (M31): `port`/`mode` left the project config — they are workspace
 * settings now (`~/.claude4spec/workspaces.json`).
 * v4 (0.1.96): `pagesDir` scalar replaced by `roots[]` (a list of named page
 * roots). Migrated by `migrateConfigToV4` at project activation.
 * v5 (2.1.117, M26 `hozcm4w5`, M68 `v38b9gxj`): the envelope carries the
 * project's command registry `commands`; `implementation.checks` moves into it
 * (`kind: check`) and leaves the file. Migrated by `migrateConfigToV5` at
 * project activation.
 * v6 (2.2.8, M26 `hozcm4w5`, M77 `m5rt1n64`): the envelope carries the access
 * relation `access`; `code.specProjects` and `skill.uses` move into it and
 * leave the file together with `skill.contextTypes`. Migrated by
 * `migrateConfigToV6` at project activation.
 * v7 (2.2.47, M26 `hozcm4w5`, M68 `v38b9gxj`): a `commands` entry may carry
 * non-empty `params`. No migration step `6 → 7`: a write stamps the version its
 * content requires ({@link contentSchemaVersion}) — `7` while some entry has
 * non-empty `params`, otherwise `6`.
 */
export const CURRENT_SCHEMA_VERSION = 7;

/**
 * 2.2.47 (M26 `hozcm4w5`): the version the last migration step reaches and the
 * stamp of a file whose content any reader of version 6 understands.
 */
export const BASE_SCHEMA_VERSION = 6;

/**
 * 2.2.47 (M26 `hozcm4w5`, M68 `v38b9gxj`): the lowest `$schemaVersion` whose
 * reader understands the whole content — `7` while some `commands` entry has
 * non-empty `params`, otherwise {@link BASE_SCHEMA_VERSION}, also after the
 * last `params` is removed.
 */
export function contentSchemaVersion(content: { commands?: unknown }): number {
  return commandsNeedParamsVersion(content.commands) ? COMMAND_PARAMS_MIN_SCHEMA_VERSION : BASE_SCHEMA_VERSION;
}

/**
 * 2.2.47 (M26 `hozcm4w5`): the refusal of a file from a newer claude4spec —
 * it names the file version and advises an update. The file is not loaded,
 * migrated or written; the project's build fails (`PROJECT_BUILD_FAILED`).
 */
function schemaVersionTooHighMessage(version: number): string {
  return `config.json: schema version ${version} not supported by this claude4spec version (newest known: ${CURRENT_SCHEMA_VERSION}) — update claude4spec to open this project`;
}

/**
 * 2.2.47 (M68 `v38b9gxj`): the version gate of `params` on the file's own
 * version — a file below 7 with non-empty `params` does not load. A file with
 * no `$schemaVersion` is below every version.
 */
function paramsVersionGateError(commands: unknown, version: unknown): string | null {
  if (typeof version === 'number') return commandParamsVersionError(commands, version);
  const error = commandParamsVersionError(commands, 0);
  return error === null ? null : error.replace(/file has 0$/, 'file has no "$schemaVersion"');
}

/** 2.1.77 (M57 `y47yl4xt`): the `projectType` default — the Specification entry's slug (M58). */
export const DEFAULT_PROJECT_TYPE = 'spec';

export function configPath(cwd: string): string {
  return path.join(cwd, '.claude4spec', 'config.json');
}

/**
 * The base page root with full behaviour, dir defaulting to 'pages'.
 *
 * 0.2.101: `'pages'` here is the DEFAULT identifier of a new project's base
 * root — the value the v3→v4 migration and the bootstrap hand out — and nothing
 * more. The ROLE lives in `builtin: true`; a project whose base root answers to
 * `docs` and which carries no entry named `pages` at all is fully valid, so no
 * consumer may recognise the base root by this literal.
 */
/**
 * The base page root of a validated `roots[]`: the single entry carrying
 * `builtin: true`. Every consumer that needs "the root the host ships" asks
 * this, and never `roots.find(r => r.id === 'pages')` — the identifier carries
 * no role since 0.2.101.
 *
 * `parseRootsArray` guarantees exactly one such entry, so this throws only for
 * a caller that built a `Root[]` by hand and skipped validation.
 */
/**
 * sha256 of `config.json` exactly as it sits on disk — the optimistic-concurrency
 * token of `GET/PATCH /api/config` and the `expectedConfigHash` a rename must
 * match. Same mechanism as `expectedHash` on a page write, and hashed over the
 * same bytes a reader would read back, so a client that read the config and a
 * server that is about to write it are comparing the same thing.
 *
 * A project with no `config.json` yet hashes the empty string — a stable value
 * that no written file can collide with.
 */
export function configHash(cwd: string): string {
  const file = configPath(cwd);
  const bytes = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
  return crypto.createHash('sha256').update(bytes, 'utf-8').digest('hex');
}

export function builtinRoot(roots: readonly Root[]): Root {
  const found = roots.find((r) => r.kind === 'pages' && r.builtin);
  if (!found) throw new Error('config.json: no pages root carries builtin: true');
  return found;
}

export function builtinPagesRoot(dir: string = 'pages'): Root {
  return { id: 'pages', name: 'Pages', dir, kind: 'pages', builtin: true };
}

/**
 * 2.1.169 (M01 `v878dqht`): the code root of the bootstrap set of a project
 * with the subject `sources` — one `kind: sources` entry on the project
 * directory. Activation creates no directory for it: `.` is the project's own.
 */
export function bootstrapCodeRoot(): Root {
  return { id: 'code', name: 'Code', dir: '.', kind: 'sources' };
}

/**
 * 2.1.169 (M01 `nai0sy86`): a root as `config.json` holds it — `builtin` only
 * on a `pages` entry, the fields in the file's order `id, name, dir, kind,
 * builtin`.
 */
export function serializeRoot(root: Root): Root {
  return root.kind === 'pages'
    ? { id: root.id, name: root.name, dir: root.dir, kind: root.kind, builtin: root.builtin === true }
    : { id: root.id, name: root.name, dir: root.dir, kind: root.kind };
}

/**
 * The single source of DEFAULT VALUES — including the nested branches
 * (`agent`/`consistency`), which before 0.2.8 had no defaults
 * anywhere and were re-invented with `??` at every point of use.
 * {@link normalizeConfig} is the single MECHANISM that applies them; adding a
 * new nested field means editing this function and nothing else.
 *
 * Not everything here is persisted: a fresh `config.json` is seeded from
 * {@link bootstrapDefaults}, so the nested branches stay out of the file and
 * keep tracking future default changes instead of freezing today's values.
 */
export function defaults(cwd: string): NormalizedConfig {
  return {
    ...bootstrapDefaults(cwd),
    // 2.1.77 (M57 `y47yl4xt`): no type key = Specification (M58).
    projectType: DEFAULT_PROJECT_TYPE,
    // 0.1.58: no elevator pitch.
    description: null,
    // 2.2.8 (M77 `m5rt1n64`): no access entries, in every project type.
    access: {},
    // 2.2.26 (M13 `o4ju2d7m`): no plugin disabled (the plugin host's slice).
    ...pluginBlacklistEntry([]),
    // M26/0.1.51/0.1.90: agent flags. 0.2.112: `claudeUsePreset` default false —
    // the agent gets only the project's prompt; the Claude Code preset is opt-in.
    agent: {
      claudeUsePreset: false,
      conversationalLanguage: null,
      allowedPaths: [],
      disallowedPaths: [],
      // 0.2.53: brak pola = `true`. Ten default jest JEDYNYM miejscem, w ktorym
      // ta domyslka zyje — konsumenci czytaja `config.agent.disableDirectFilesystemAccess`
      // wprost, bez `?? true` rozsianego po call-siteach.
      disableDirectFilesystemAccess: true,
    },
    // 2.1.158 (M28): no `git` branch — git sync has no settings.
    // Consistency gates report only when explicitly turned on.
    consistency: { requireAcCoverage: 'off', requireModuleAc: 'off', requireTagConsumer: 'off' },
  };
}

/**
 * The subset of {@link defaults} that a fresh bootstrap SERIALIZES into
 * `config.json`. Deliberately the pre-0.2.8 key set: writing the nested
 * branches would freeze their values per project, so a later change to a
 * default would never reach existing projects. Absent keys are filled in on
 * every read by {@link normalizeConfig}.
 */
export function bootstrapDefaults(cwd: string): Config {
  return {
    // 2.2.47: a fresh file carries no `params` — the version its content requires.
    $schemaVersion: contentSchemaVersion({}),
    name: path.basename(cwd),
    roots: [builtinPagesRoot()],
    writingStyle: null,
    // 0.1.51: brak dyrektywy jezykowej dla tresci spec (dotychczasowe zachowanie).
    language: null,
    // Forward compat: brak pola w istniejacym configu = projekt sprzed M16,
    // traktowany jako ukonczony onboarding (zaden retroaktywny redirect).
    // Swiezy bootstrap nadpisuje to na false w loadOrCreateConfig.
    onboardingCompleted: true,
  };
}

/** Plain JSON object (not an array, not null) — the only shape we recurse into. */
function isPlainObject(v: unknown): v is Record<string, unknown> {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

/**
 * 0.2.8 (C23): the ONE place that applies default values, deeply, once per
 * config read. Rules (each one load-bearing):
 *
 * - key absent / `undefined` → the value from `base`;
 * - key present with `null` → **stays `null`**. `null` carries meaning for
 *   `writingStyle` (no style);
 *   substituting a default there would erase a deliberate choice;
 * - array in `loaded` → **replaces** the base array wholesale (`roots`,
 *   `agent.allowedPaths`, `agent.disallowedPaths`) — never element-wise;
 * - plain object in `loaded` → recursive merge (`agent`, `consistency`).
 */
export function normalizeConfig(loaded: Partial<Config>, base: NormalizedConfig): NormalizedConfig {
  const out = deepMerge(base as unknown as Record<string, unknown>, loaded as Record<string, unknown>, 0) as unknown as NormalizedConfig;
  // 2.1.169 (M01 `m01rootsval` pt 8): a `roots` the file does not hold is the
  // default's, and the default keeps only the kinds the project's type admits —
  // a type without `pages` (codebase) gets no phantom base root of kind `pages`,
  // and a type with the subject `sources` gets the bootstrap code root (M01 `kt5gesnm`,
  // `v878dqht`) — a codebase file written without `roots` still has its code.
  if (loaded.roots === undefined) out.roots = admittedDefaultRoots(out.roots, out.projectType);
  return withChecksFromCommands(loaded, out);
}

/**
 * The default `roots` for the type `projectType`: the base roots narrowed to
 * the kinds the type admits, plus — for a type with the subject `sources` — the one code
 * root of the bootstrap set ({@link bootstrapCodeRoot}). Unknown capabilities:
 * unchanged.
 */
function admittedDefaultRoots(roots: readonly Root[], projectType: string | undefined): Root[] {
  const caps = capabilitiesOfConfigType(projectType);
  const admitted = admittedUserRootKinds(caps);
  const out = roots.filter((r) => admitted.includes(r.kind));
  if (caps !== undefined && admitted.includes('sources') && !out.some((r) => r.kind === 'sources')) {
    out.push(bootstrapCodeRoot());
  }
  return out;
}

/**
 * 2.1.117 (M68 `v38b9gxj`, file v5): the step `4 → 5` moved
 * `implementation.checks` into `commands` (`kind: check`), and the brief
 * implementation still reads its checks from the `implementation.checks` key
 * (its `Checki` key, copied into a new run's `settings`). So that the move
 * loses no check, a file without `implementation.checks` answers that key, in
 * the normalized view only, with its `check` commands — `name` = `id`, the same
 * `run` and `timeoutSeconds`, in file order. Never written to the file; skipped
 * where the key is inactive (a project that does not admit brief
 * implementation — `sources` + `commands` + `briefs`) and where the file
 * still holds `implementation.checks` itself.
 */
function withChecksFromCommands(loaded: Partial<Config>, out: NormalizedConfig): NormalizedConfig {
  if (loaded.implementation?.checks !== undefined) return out;
  const checks = (loaded.commands ?? []).filter((c) => c.kind === 'check');
  if (checks.length === 0) return out;
  if (inactiveConfigPaths(out.projectType).some((segs) => segs.join('.') === 'implementation.checks')) return out;
  return {
    ...out,
    implementation: {
      ...out.implementation,
      checks: checks.map((c) => ({ name: c.id, run: c.run, timeoutSeconds: c.timeoutSeconds })),
    },
  };
}

/**
 * Recursion is bounded: objects are merged at the top level, at branch level
 * (`agent`, `consistency`) and one level below it. Deeper than that, values replace
 * wholesale.
 */
function deepMerge(
  base: Record<string, unknown>,
  loaded: Record<string, unknown>,
  depth: number,
): Record<string, unknown> {
  const out: Record<string, unknown> = { ...base };
  for (const [key, value] of Object.entries(loaded)) {
    if (value === undefined) continue; // absent ⇒ keep the default
    const baseValue = out[key];
    if (depth < 2 && isPlainObject(value) && isPlainObject(baseValue)) {
      out[key] = deepMerge(baseValue, value, depth + 1);
    } else if (depth < 2 && isPlainObject(value) && baseValue === undefined) {
      // Branch with no default at all (e.g. `skill` on a bare base) —
      // take it as-is; there is nothing to merge with.
      out[key] = value;
    } else {
      // Scalars (incl. an explicit `null`) and arrays replace wholesale.
      out[key] = value;
    }
  }
  return out;
}

/** Sets an own enumerable key — an existing key keeps its place, a new one goes last (`__proto__` included). */
function setOwn(obj: Record<string, unknown>, key: string, value: unknown): void {
  Object.defineProperty(obj, key, { value, enumerable: true, writable: true, configurable: true });
}

/**
 * 2.2.8 (M26 `hozcm4w5`, DTO `patch-config-request`): the merge of a partial
 * write onto the file. Returns a new object; neither argument is mutated.
 *
 * - key order is the file's: a key the patch changes keeps its place, a key
 *   new to the object is appended at its end (the `access` relation relies on
 *   it — M77 `m5rt1n64`);
 * - plain objects merge deeply, at any depth; arrays (and scalars) replace
 *   the stored value whole;
 * - `undefined` leaves the key alone;
 * - `null` deletes the key — nested too, as in JSON Merge Patch (RFC 7396) —
 *   unless `admitsNull(path)` says the key's type admits `null`: then `null`
 *   is stored as the value (an empty value can be meaningful, `writingStyle`).
 */
export function mergeConfigPatch(
  target: Record<string, unknown>,
  patch: Record<string, unknown>,
  admitsNull: (path: readonly string[]) => boolean = configKeyAdmitsNull,
  at: readonly string[] = [],
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(target)) setOwn(out, key, value);
  for (const [key, value] of Object.entries(patch)) {
    if (value === undefined) continue;
    const segs = [...at, key];
    if (value === null) {
      if (admitsNull(segs)) setOwn(out, key, null);
      else delete out[key];
      continue;
    }
    if (isPlainObject(value)) {
      const prev = Object.prototype.hasOwnProperty.call(out, key) ? out[key] : undefined;
      setOwn(out, key, mergeConfigPatch(isPlainObject(prev) ? prev : {}, value, admitsNull, segs));
      continue;
    }
    setOwn(out, key, value);
  }
  return out;
}

/**
 * 2.2.8 (M26 `hozcm4w5`): `value` with the key order of the file as written —
 * at every depth where both are plain objects, the keys the file holds come
 * first in the file's order, then the keys new to it in `value`'s order.
 * `validate()` rebuilds a branch in its own field order; this puts the file's
 * order back, so a write never shuffles keys it did not add.
 */
function inFileOrder(value: unknown, file: unknown): unknown {
  if (!isPlainObject(value) || !isPlainObject(file)) return value;
  const out: Record<string, unknown> = {};
  const has = (o: object, k: string) => Object.prototype.hasOwnProperty.call(o, k);
  for (const key of Object.keys(file)) {
    if (has(value, key)) setOwn(out, key, inFileOrder(value[key], file[key]));
  }
  for (const key of Object.keys(value)) {
    if (!has(out, key)) setOwn(out, key, value[key]);
  }
  return out;
}

/**
 * 2.2.8 (M26 `hozcm4w5`): does the type of the config key at `path` admit
 * `null`? A write reaches the merge only after `validate()`, which refuses a
 * `null` wherever the declared type has no `null` — so a `null` outside
 * `access` is a nullable key's value (`writingStyle`, `language`,
 * `description`, `agent.conversationalLanguage`, …) and is stored. Inside
 * `access` no type admits `null` (an entry, its `allow`/`deny`, a cell of the
 * attachment map): there `null` deletes the key.
 */
export function configKeyAdmitsNull(path: readonly string[]): boolean {
  return path[0] !== 'access';
}

/**
 * 2.1.50 (M13 `o4ju2d7m` rule 1, `5kkkih9i`) — the SHAPE of `elementsMenu`, the
 * only part of the key that is a hard load error: the value is an array, every
 * entry carries exactly one of `type` and `group`, and `hidden` (always `true`)
 * appears only on a type entry. Rules 2–5 (non-empty and unique group labels,
 * non-empty `types`, a slug at most once) are save rules — a file breaking them
 * loads untouched. Unknown fields of an entry are dropped, as for any key.
 * Throws a message pinned to the offending entry (no `config.json:` prefix — the
 * PATCH route reports it as is).
 */
export function parseElementsMenu(raw: unknown): ElementsMenuEntry[] {
  if (!Array.isArray(raw)) throw new Error('elementsMenu must be an array');
  return raw.map((entry, i): ElementsMenuEntry => {
    const at = `elementsMenu[${i}]`;
    if (entry === null || typeof entry !== 'object' || Array.isArray(entry)) {
      throw new Error(`${at} must be an object`);
    }
    const e = entry as Record<string, unknown>;
    const hasType = 'type' in e;
    const hasGroup = 'group' in e;
    if (hasType === hasGroup) throw new Error(`${at} must have exactly one of 'type' and 'group'`);
    if (hasType) {
      if (typeof e.type !== 'string') throw new Error(`${at}.type must be a string`);
      if (!('hidden' in e)) return { type: e.type };
      if (e.hidden !== true) throw new Error(`${at}.hidden must be true`);
      return { type: e.type, hidden: true };
    }
    if ('hidden' in e) throw new Error(`${at}.hidden is allowed only on a type entry`);
    if (typeof e.group !== 'string') throw new Error(`${at}.group must be a string`);
    if (!Array.isArray(e.types) || !e.types.every((t) => typeof t === 'string')) {
      throw new Error(`${at}.types must be string[]`);
    }
    if (!('icon' in e)) return { group: e.group, types: e.types as string[] };
    if (typeof e.icon !== 'string') throw new Error(`${at}.icon must be a string`);
    return { group: e.group, icon: e.icon, types: e.types as string[] };
  });
}

/**
 * 2.2.8 (M77 `m5rt1n64`) — the SHAPE of `access`: an object of entries
 * `{ allow?, deny? }`; `allow` a list of cells, `"*"` or the attachment map
 * `cell → string[] | "*"`; `deny` a list of cells. The entries are copied in
 * the order the value holds them (a read keeps the file's order); unknown
 * fields of an entry are dropped, as for any key. Throws a message pinned to
 * the offending entry (no `config.json:` prefix — the PATCH route reports it as is).
 */
export function parseAccessConfig(raw: unknown): AccessConfig {
  if (!isPlainObject(raw)) throw new Error('access must be an object');
  const out: AccessConfig = {};
  for (const [target, value] of Object.entries(raw)) {
    const at = `access.${target}`;
    if (!isPlainObject(value)) throw new Error(`${at} must be an object { allow?, deny? }`);
    const entry: AccessEntry = {};
    if ('allow' in value) entry.allow = parseAccessAllow(value.allow, `${at}.allow`);
    if ('deny' in value) {
      const deny = value.deny;
      if (!Array.isArray(deny) || !deny.every((c) => typeof c === 'string')) {
        throw new Error(`${at}.deny must be a list of cells (string[])`);
      }
      entry.deny = [...(deny as string[])];
    }
    Object.defineProperty(out, target, { value: entry, enumerable: true, writable: true, configurable: true });
  }
  return out;
}

function parseAccessAllow(raw: unknown, at: string): NonNullable<AccessEntry['allow']> {
  if (raw === '*') return '*';
  if (Array.isArray(raw)) {
    if (!raw.every((c) => typeof c === 'string')) throw new Error(`${at} must be a list of cells (string[])`);
    return [...(raw as string[])];
  }
  if (isPlainObject(raw)) {
    const map: Record<string, string[] | '*'> = {};
    for (const [cell, types] of Object.entries(raw)) {
      let v: string[] | '*';
      if (types === '*') v = '*';
      else if (Array.isArray(types) && types.every((t) => typeof t === 'string')) v = [...(types as string[])];
      else throw new Error(`${at}.${cell} must be a list of context types (string[]) or "*"`);
      Object.defineProperty(map, cell, { value: v, enumerable: true, writable: true, configurable: true });
    }
    return map;
  }
  throw new Error(`${at} must be a list of cells, "*" or a map cell → context types`);
}

/**
 * 2.2.8 (M77 `m5rt1n64`) — what the `access` rules need beyond the value:
 *  - `ownId` — the project's own id (an entry keyed by it is refused); unknown = not checked;
 *  - `others` — the modes of the project type's cells toward other projects
 *    (M77 `9ck78djl`); unknown = the mode rules are not applied;
 *  - `contextTypes` — the project's context-type registry, the domain of the
 *    attachment map; unknown = not checked;
 *  - `starEntry` — the `"*"` entry in force when `access` itself carries none
 *    (a write of some targets only); absent = the value's own `"*"` entry.
 */
export interface AccessRuleFacts {
  ownId?: string;
  others?: Readonly<Record<string, CellMode>>;
  contextTypes?: readonly string[];
  starEntry?: AccessEntry;
}

/** The outcome of {@link checkAccessConfig}: `errors` refuse the save (`400`) / the load; `warnings` never do. */
export interface AccessRuleReport {
  errors: string[];
  warnings: string[];
}

const ACCESS_ACTIONS: ReadonlySet<string> = new Set([...CELL_ACTIONS, '*']);

/** The cells an entry's `allow` names (`"*"` = every cell). Shared with the access evaluation (`access/evaluate.ts`). */
export function accessAllowCells(entry: AccessEntry | undefined): string[] {
  const allow = entry?.allow;
  if (allow === undefined) return [];
  if (allow === '*') return ['*:*'];
  return Array.isArray(allow) ? allow : Object.keys(allow);
}

/**
 * `true` when a list of cells covers `subject:action` — by the cell itself or by
 * a wildcard. Shared with the access evaluation (`access/evaluate.ts`).
 */
export function accessCovers(cells: readonly string[], subject: string, action: CellAction): boolean {
  return (
    cells.includes(`${subject}:${action}`) ||
    cells.includes(`${subject}:*`) ||
    cells.includes(`*:${action}`) ||
    cells.includes('*:*')
  );
}

/**
 * 2.2.8 (M77 `9ck78djl`, `q7663nq1`): the EFFECTIVE mode of `subject:action`
 * toward a concrete target — the type's mode changed by the `"*"` entry: its
 * `deny` turns `open` into `pick`, its `allow` turns `pick` into `open`; a
 * `none` cell is never changed. For the `"*"` entry itself pass no `star`.
 */
export function effectiveCellMode(
  others: Readonly<Record<string, CellMode>>,
  subject: string,
  action: CellAction,
  star?: AccessEntry,
): CellMode {
  const mode = cellModeOf(others, subject, action);
  if (mode === 'none' || !star) return mode;
  if (mode === 'open' && accessCovers(star.deny ?? [], subject, action)) return 'pick';
  if (mode === 'pick' && accessCovers(accessAllowCells(star), subject, action)) return 'open';
  return mode;
}

/**
 * The concrete cells a cell literal covers, or an error. The subject is a
 * registered subject (never one of scope `host`) or `*`; the action is
 * `read | write | dispatch | *`. A wildcard stands for every non-host subject /
 * every action.
 */
function coveredCells(cell: string): { cells: [string, CellAction][] } | { error: string } {
  const parts = cell.split(':');
  if (parts.length !== 2) return { error: `"${cell}" is not a cell subject:action` };
  const [subject, action] = parts as [string, string];
  const subjects = hostSubjectRegistry();
  if (subject !== '*') {
    const decl = subjects.get(subject);
    if (!decl) return { error: `"${cell}" names an unknown subject "${subject}"` };
    if (decl.scope === 'host') return { error: `"${cell}" is a cell of the host subject, which has no place in the relation` };
  }
  if (!ACCESS_ACTIONS.has(action)) {
    return { error: `"${cell}" names an unknown action "${action}" — read, write, dispatch or *` };
  }
  const ids = subject === '*' ? subjects.list().filter((s) => s.scope !== 'host').map((s) => s.id) : [subject];
  const actions = action === '*' ? CELL_ACTIONS : [action as CellAction];
  return { cells: ids.flatMap((s) => actions.map((a): [string, CellAction] => [s, a])) };
}

/**
 * 2.2.8 (M77 `m5rt1n64`, brief §2.2) — the rules of the `access` key, counted
 * against the EFFECTIVE mode (a concrete target's entry wins over `"*"`).
 * Errors (`400` on write, a hard error on load): a key equal to the project's
 * own id; a `none` cell in `allow`; an unknown subject or action; a cell of the
 * host subject; an unknown context type in the attachment map. Warnings (the
 * save goes through, access does not change): `allow` of an effectively
 * `open` cell, `deny` of a cell that is not effectively `open`. A target
 * outside the workspace, without the cell's subject or not ready is no error.
 */
export function checkAccessConfig(access: AccessConfig, facts: AccessRuleFacts = {}): AccessRuleReport {
  const errors: string[] = [];
  const warnings: string[] = [];
  const star = Object.prototype.hasOwnProperty.call(access, ACCESS_ALL_TARGETS)
    ? access[ACCESS_ALL_TARGETS]
    : facts.starEntry;
  const known = facts.contextTypes ? new Set(facts.contextTypes) : null;
  for (const [target, entry] of Object.entries(access)) {
    const at = `access.${target}`;
    if (facts.ownId !== undefined && target === facts.ownId) {
      errors.push(`${at}: the project's own id — a cell toward the project itself has no meaning`);
      continue;
    }
    const starForTarget = target === ACCESS_ALL_TARGETS ? undefined : star;
    const modesOf = (cells: [string, CellAction][]): CellMode[] =>
      facts.others ? cells.map(([s, a]) => effectiveCellMode(facts.others!, s, a, starForTarget)) : [];
    for (const cell of accessAllowCells(entry)) {
      // `allow: "*"` is the wildcard `*:*`.
      const covered = coveredCells(cell);
      if ('error' in covered) {
        errors.push(`${at}.allow: ${covered.error}`);
        continue;
      }
      if (facts.others) {
        const modes = modesOf(covered.cells);
        if (modes.every((m) => m === 'none')) {
          errors.push(`${at}.allow: "${cell}" has the mode none toward other projects — no relation can enable it`);
          continue;
        }
        if (!modes.includes('pick')) {
          warnings.push(`${at}.allow: "${cell}" is already open toward every project — the entry changes nothing`);
        }
      }
    }
    const allow = entry.allow;
    if (known && allow !== undefined && allow !== '*' && !Array.isArray(allow)) {
      for (const [cell, types] of Object.entries(allow)) {
        if (types === '*') continue;
        for (const t of types) {
          if (!known.has(t)) errors.push(`${at}.allow.${cell}: unknown context type "${t}" — not in the project's context-type registry`);
        }
      }
    }
    for (const cell of entry.deny ?? []) {
      const covered = coveredCells(cell);
      if ('error' in covered) {
        errors.push(`${at}.deny: ${covered.error}`);
        continue;
      }
      if (facts.others && !modesOf(covered.cells).includes('open')) {
        warnings.push(`${at}.deny: "${cell}" is not open toward other projects — the entry changes nothing`);
      }
    }
  }
  return { errors, warnings };
}

/**
 * 2.2.8 (M77 `m5rt1n64`): the facts of a project type the `access` rules
 * need on load — its modes toward others and its context-type registry.
 * Installed at process start by the settings layer
 * (`installInactiveConfigKeys`), because the type registry imports this
 * module; until then, and for an unknown type, `undefined` — the rules bound
 * to them are not applied.
 */
export type ProjectTypeAccessFacts = (
  projectType: string,
) => { others: Readonly<Record<string, CellMode>>; contextTypes: readonly string[] } | undefined;
let projectTypeAccessFacts: ProjectTypeAccessFacts = () => undefined;
export function setProjectTypeAccessFacts(resolve: ProjectTypeAccessFacts): void {
  projectTypeAccessFacts = resolve;
}

/** The access facts of the project type `projectType` (no type = `spec`); `undefined` = unknown. */
export function accessFactsOfConfigType(
  projectType: string | undefined,
): ReturnType<ProjectTypeAccessFacts> {
  return projectTypeAccessFacts(projectType ?? DEFAULT_PROJECT_TYPE);
}

function typeError(field: string, expected: string, got: unknown): Error {
  return new Error(`config.json: field '${field}' expected ${expected}, got ${got === null ? 'null' : typeof got}`);
}

/** A cwd-relative dir must not be absolute nor escape cwd via `..`. */
function isPathSafeRelative(dir: string): boolean {
  if (typeof dir !== 'string' || dir.trim() === '') return false;
  if (path.isAbsolute(dir)) return false;
  const norm = path.normalize(dir);
  if (norm === '..' || norm.startsWith('..' + path.sep) || norm.includes(path.sep + '..' + path.sep)) return false;
  return true;
}

/**
 * 2.1.8 (D4 — the pairwise write-target rule): overlap of NAMESPACES, not of
 * directories. A root's namespace is
 * the files under its `dir`, excluding every subtree passing through a
 * dot-segment. The collision set is the namespace of every registry root — user
 * and system — plus `.claude4spec/plugins`. Only pairs involving a USER root are
 * checked (the system roots are fixed and disjoint by construction).
 *
 * Consequences: a user root at `.` passes (it does not reach `.claude4spec/`,
 * and neither does CLI `--pages .`); a root at or under `.claude4spec/plans` is
 * refused; a root inside a dot-directory (`.notes`) passes next to a root at
 * `.`, whose namespace never reaches it.
 *
 * 2.1.169 (M01 `m01rootsval` pt 3): the rule is pairwise over EVERY user root,
 * whatever its kind — so a code root × code root pair (`.` and `api`) and a
 * code root × page root pair are checked too; two code roots in disjoint
 * subdirectories (`api`, `frontend`) pass.
 *
 * 2.2.20 (M01 `m01rootsval` pt 3, `dklcl4nf`): the collision set is the user
 * roots (pairwise) ∪ the fixed directory of EVERY kind with source `code`,
 * read from the enum, ∪ `.claude4spec/plugins` ({@link FIXED_COLLISION_TARGETS})
 * — never the code roots one project has. A root at or under
 * `.claude4spec/plans` is refused also in a project without the subject
 * `plans`. The verdict therefore does not depend on the project's Capability
 * Model; `_capabilities` stays in the signature for its callers.
 *
 * Returns hard `errors` (→ 400 on PATCH, boot throw).
 */
export function validateRootDirs(
  roots: readonly Pick<Root, 'id' | 'dir'>[],
  _capabilities?: ReadonlySet<string>,
): { errors: string[] } {
  const errors: string[] = [];
  const others = FIXED_COLLISION_TARGETS;
  for (let i = 0; i < roots.length; i++) {
    const a = roots[i]!;
    for (let j = i + 1; j < roots.length; j++) {
      const b = roots[j]!;
      if (namespacesOverlap(a.dir, b.dir)) errors.push(`config.json: '${a.id}' overlaps write-target '${b.id}'`);
    }
    for (const b of others) {
      if (namespacesOverlap(a.dir, b.dir)) errors.push(`config.json: '${a.id}' overlaps write-target '${b.id}'`);
    }
  }
  return { errors };
}

/**
 * Root ids that would be shadowed by a route sharing their prefix.
 *
 * 0.2.13 mounts the cross-root `search_pages` rendering at `GET /api/pages/search`,
 * ahead of `/api/pages/:rootId` — it has to be ahead, or `search` is captured as
 * a root id and the operation answers `ROOT_NOT_FOUND`. That ordering creates the
 * mirror-image trap: a project whose `config.json` declares a root called
 * `search` loses `GET /api/pages/search` for its own tree, and loses it SILENTLY
 * — the symptom is a root missing from the sidebar, not a 500.
 *
 * Refusing the id at config-validation time is the fix at the right depth. The
 * alternative — disambiguating inside the handler — would leave the collision
 * live and merely paper over it, and there is no reading under which one name can
 * mean both things.
 *
 * ## Refused on WRITE, tolerated on READ
 *
 * The refusal has to be asymmetric, because the two directions have different
 * stakes. Refusing a `PATCH /api/config` costs the user a 400 and a rename.
 * Refusing at boot costs them the project: `readConfig` throws, the context
 * build fails, and every request answers `500 PROJECT_BUILD_FAILED` — the UI
 * will not open, the CLI health-check reports the same, and nothing anywhere
 * says the word `search`. A project that worked on 0.2.12 would simply stop
 * opening on upgrade, with the remedy discoverable only by reading this file.
 *
 * A validation rule introduced in release N cannot be allowed to condemn data
 * written under release N-1. So an existing root keeps loading and gets a
 * warning naming the exact remedy; only a NEW one is refused. What the surviving
 * root loses is bounded and already true today: `GET /api/pages/search` resolves
 * to the cross-root search, so that one path does not reach it. Everything else
 * about the root works.
 */
const RESERVED_ROOT_IDS = new Set(['search']);

/** Reserved ids already warned about, so the read path says it once per process. */
const WARNED_RESERVED_IDS = new Set<string>();

/** Non-slug ids already warned about — same once-per-process rule as above. */
const WARNED_NON_SLUG_IDS = new Set<string>();

/**
 * The shape every root identifier must have: a kebab-case slug. Non-empty, no
 * spaces, no slashes, no leading/trailing/doubled dashes — the identifier is an
 * address inside `/space/:rootId/...`, an archive prefix and a watch-source
 * suffix, so anything outside this shape breaks a consumer somewhere.
 */
const ROOT_ID_SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

export function isValidRootId(id: unknown): id is string {
  return typeof id === 'string' && ROOT_ID_SLUG.test(id);
}

/** True for an identifier that names a route under `/api/pages/` (see RESERVED_ROOT_IDS). */
export function isReservedRootId(id: string): boolean {
  return RESERVED_ROOT_IDS.has(id);
}

/**
 * Structural validation of a raw `roots[]` value: each element well-typed +
 * path-safe, ids VALID (kebab slug), unique and not reserved for a system root,
 * and exactly one entry carrying `builtin: true`. Throws on any violation. Shared by `validate()` (boot/read) and
 * the PATCH /api/config route (→ 400).
 *
 * 0.2.101: the base root is recognised by its FLAG, never by `id === 'pages'`.
 * A config whose base root is `id: 'docs'` and which contains no entry named
 * `pages` is fully valid.
 *
 * `opts.retiredIds` carries rule 7 — the identifiers a rename has retired,
 * which stay permanently taken. It is supplied by the WRITE paths only (the
 * rename route and PATCH /api/config). The boot read deliberately omits it: a
 * config already on disk must never become unloadable because of a sidecar
 * file, and every way of introducing a retired id goes through a write anyway.
 */
export function parseRootsArray(
  raw: unknown,
  opts: {
    reservedIds?: 'refuse' | 'warn';
    idShape?: 'refuse' | 'warn';
    retiredIds?: ReadonlySet<string>;
    /**
     * 2.2.8 (M01 `m01rootsval` pts 5, 8, 11): the Capability Model of the
     * project's type (its subjects and switches). Absent = unknown: every
     * user-root kind is admitted and the model-bound rules (5 beyond the base
     * root, 11) are not applied.
     */
    capabilities?: ReadonlySet<string>;
    /**
     * 2.1.169 (M01 `m01rootsval` pt 9): the roots of the SAVED configuration —
     * supplied by the write paths only. An entry whose `id` is among them must
     * keep its `kind`.
     */
    previous?: readonly Root[];
  } = {},
): Root[] {
  if (!Array.isArray(raw)) throw typeError('roots', 'Root[]', raw);
  const roots = raw.map((r, i) => validateRoot(r, i));
  const caps = opts.capabilities;
  // Rule 8 — the kind is the root kind of a subject of the project's type
  // (`pages` needs the subject `pages`, `sources` the subject `sources`).
  const admitted = admittedUserRootKinds(caps);
  for (const root of roots) {
    if (!admitted.includes(root.kind)) {
      throw new Error(
        `config.json: root '${root.id}' has kind '${root.kind}', which this project does not admit (admitted: ${admitted.join(', ') || 'none'}) — '${root.kind}' is the root kind of the subject "${userRootKindSubject(root.kind)}", which the project's type does not have`,
      );
    }
  }
  // Rule 9 — a write never changes the kind of an id the saved config holds.
  if (opts.previous) {
    for (const root of roots) {
      const before = opts.previous.find((p) => p.id === root.id);
      if (before && before.kind !== root.kind) {
        throw new Error(
          `config.json: root '${root.id}' cannot change its kind from '${before.kind}' to '${root.kind}' — a change of kind is removing the root and creating a new one, in two separate saves`,
        );
      }
    }
  }
  const seen = new Set<string>();
  for (const root of roots) {
    if (!ROOT_ID_SLUG.test(root.id)) {
      const why = `invalid root id '${root.id}' — must be a kebab-case slug (lowercase letters, digits and single dashes)`;
      // Same rule as RESERVED_ROOT_IDS: the slug shape arrived in 0.2.101, and
      // releases before it accepted any non-empty id. A config already on disk
      // keeps loading (read path passes 'warn'); only a WRITE is refused.
      if (opts.idShape !== 'warn') throw new Error(`config.json: ${why}`);
      if (!WARNED_NON_SLUG_IDS.has(root.id)) {
        WARNED_NON_SLUG_IDS.add(root.id);
        console.warn(
          `[config] ${why}. The project still loads; use "Change root ID" in Settings to move it to a valid identifier.`,
        );
      }
    }
    if (seen.has(root.id)) throw new Error(`config.json: duplicate root id '${root.id}'`);
    // 2.1.8: the system roots own these identifiers — a user root under one of
    // them would be a second root at the same address. Refused on read too:
    // there is no reading under which the project has a sane registry. 2.1.9:
    // the reserved set is the registry's roots of kinds with source `code`.
    // 2.2.20 (M01 `m01rootsval` pt 6): the ids of EVERY `code` kind from the
    // enum, also of a kind whose root the project lacks — not the roots present.
    if (isSystemRootId(root.id)) {
      throw new Error(
        `config.json: root id '${root.id}' is reserved for a system root (${RESERVED_SYSTEM_ROOT_IDS.join(', ')})`,
      );
    }
    if (opts.retiredIds?.has(root.id)) {
      throw new Error(
        `config.json: root id '${root.id}' was retired by an earlier rename and cannot be reused — a retired identifier stays taken so page history under it keeps naming one space`,
      );
    }
    if (RESERVED_ROOT_IDS.has(root.id)) {
      const why = `root id '${root.id}' is reserved — it names a route under /api/pages/, so a root using it would be unreachable there`;
      if (opts.reservedIds !== 'warn') throw new Error(`config.json: ${why}`);
      // Once per id per process. `readConfig` is a pure disk read that runs per
      // agent turn (`resolveAgentExecutionScope` re-reads it deliberately, so
      // config edits apply without a restart), so warning per call would bury
      // the message in its own repetitions.
      if (!WARNED_RESERVED_IDS.has(root.id)) {
        WARNED_RESERVED_IDS.add(root.id);
        console.warn(
          `[config] ${why}. The project still loads and the root works everywhere else; rename it in config.json to clear this.`,
        );
      }
    }
    seen.add(root.id);
  }
  // Rule 5 (2.2.8) — every subject of the project's type whose root kind has
  // the source „konfiguracja” (today `pages` and `sources`) has at least one
  // `roots[]` entry of its kind, so the last root of a subject cannot be
  // removed (hard error on load, 400 on save). `builtin` on any other kind
  // than `pages` is refused per entry (`validateRoot`).
  // The `pages` kind is answered by the base-root part below (its builtin
  // entry implies the kind's entry), with the message naming the base root.
  if (caps) {
    for (const kind of admitted) {
      if (kind === 'pages') continue;
      if (!roots.some((x) => x.kind === kind)) {
        throw new Error(
          `config.json: a project with the subject "${userRootKindSubject(kind)}" needs at least one root of kind '${kind}' — the last root of a subject cannot be removed`,
        );
      }
    }
  }
  // Rule 5, the base root — with the subject `pages`, exactly one `pages`
  // entry carries `builtin: true`. Zero would leave the project with no space
  // for the welcome page, module pages or `@`-links to land in; two would make
  // "the base root" a question with two answers, and every consumer that asks
  // it would get a different one depending on array order. With the model
  // unknown the rule holds unless the array is made of `sources` entries only.
  const pagesRoots = roots.filter((x) => x.kind === 'pages');
  const needsBase = caps ? caps.has(PAGES_SUBJECT) : pagesRoots.length > 0 || roots.length === 0;
  if (needsBase) {
    const builtins = pagesRoots.filter((x) => x.builtin);
    if (builtins.length !== 1) {
      throw new Error(
        `config.json: exactly one root must have builtin: true (found ${builtins.length}) — the base root is recognised by that flag, not by its id`,
      );
    }
  }
  // Rule 10 is withdrawn (2.2.8) — rule 5 covers the last code root; the number stays reserved.
  // Rule 11 — without the `multi-root` switch at most one root of each kind
  // (the one implementation of the rule, shared with the bootstrap and the
  // context build).
  if (caps) {
    const violation = multiRootViolation(roots, caps);
    if (violation) throw new Error(`config.json: ${violation}`);
  }
  return roots;
}

/** Structural validation of one raw `roots[]` element. Throws on any violation. */
function validateRoot(raw: unknown, index: number): Root {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) {
    throw typeError(`roots[${index}]`, 'object', raw);
  }
  const r = raw as Record<string, unknown>;
  const str = (k: string): string => {
    if (typeof r[k] !== 'string' || (r[k] as string).trim() === '') {
      throw typeError(`roots[${index}].${k}`, 'non-empty string', r[k]);
    }
    return r[k] as string;
  };
  const bool = (k: string): boolean => {
    if (typeof r[k] !== 'boolean') throw typeError(`roots[${index}].${k}`, 'boolean', r[k]);
    return r[k] as boolean;
  };
  const id = str('id');
  const name = str('name');
  const dir = str('dir');
  if (!isPathSafeRelative(dir)) {
    throw new Error(`config.json: root '${id}' dir '${dir}' must be a relative path inside cwd`);
  }
  // 2.1.169 (M01 `nai0sy86`, `m01rootsval` pt 8; M26 `hozcm4w5`): `kind` is
  // mandatory and has no default — the one exception to "a missing field falls
  // back to its default". An entry without it stops the load like a type
  // mismatch, instead of mounting a root of a guessed kind.
  if (!('kind' in r) || r.kind === undefined) {
    throw new Error(
      `config.json: root '${id}' (roots[${index}]) has no kind — every roots[] entry carries kind (${USER_ROOT_KINDS.join(' | ')}), there is no default`,
    );
  }
  if (!isUserRootKind(r.kind)) {
    throw new Error(
      `config.json: root '${id}' (roots[${index}]) has kind ${JSON.stringify(r.kind)} — a roots[] entry is of kind ${USER_ROOT_KINDS.join(' | ')}`,
    );
  }
  const kind: UserRootKind = r.kind;
  // `builtin` belongs to `pages` entries only (M01 `m01rootsval` pt 5).
  if (kind !== 'pages') {
    if ('builtin' in r) {
      throw new Error(`config.json: root '${id}' of kind '${kind}' must not carry builtin — builtin belongs to pages roots only`);
    }
    return { id, name, dir, kind };
  }
  // Anything else on the entry (the pre-2.1.8 `releasable`/`sectionIndexed`/
  // `referenceValidated`/`linkTargets`/`sidebar`/`briefTarget`, or any other
  // key) is an unknown field: ignored, no effect. Nothing is defaulted — an
  // entry is complete or invalid.
  return { id, name, dir, kind, builtin: bool('builtin') };
}

/**
 * 2.1.169 (M01 `m01rootsval` pts 5, 8, 10, 11) — the capability set of a project
 * type, for the `roots[]` rules that depend on it. Installed at process start
 * by the settings layer (`installInactiveConfigKeys`), like the inactive keys;
 * until then, and for a type the registry does not know, `undefined` — the
 * capabilities are unknown and the rules bound to them are not applied.
 */
export type ProjectTypeCapabilities = (projectType: string) => ReadonlySet<string> | undefined;
let projectTypeCapabilities: ProjectTypeCapabilities = () => undefined;
export function setProjectTypeCapabilities(resolve: ProjectTypeCapabilities): void {
  projectTypeCapabilities = resolve;
}

/** The capability set of the project type `projectType` (no type = `spec`); `undefined` = unknown. */
export function capabilitiesOfConfigType(projectType: string | undefined): ReadonlySet<string> | undefined {
  return projectTypeCapabilities(projectType ?? DEFAULT_PROJECT_TYPE);
}

/**
 * `opts.projectType` — the type whose capabilities bind the `roots[]` rules
 * when `raw` itself carries none (a partial write); by default the type `raw`
 * declares, `spec` without the key.
 */
function validate(raw: unknown, opts: { projectType?: string; partial?: boolean } = {}): Partial<Config> {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error(`config.json: expected JSON object at root, got ${Array.isArray(raw) ? 'array' : raw === null ? 'null' : typeof raw}`);
  }
  const r = raw as Record<string, unknown>;
  const out: Partial<Config> = {};

  if ('$schemaVersion' in r) {
    if (typeof r.$schemaVersion !== 'number') throw typeError('$schemaVersion', 'number', r.$schemaVersion);
    if (r.$schemaVersion > CURRENT_SCHEMA_VERSION) {
      throw new Error(schemaVersionTooHighMessage(r.$schemaVersion));
    }
    // Starsze wersje (<CURRENT) obsługiwane tu w przyszłości (migracje). V1: tylko 1 istnieje.
    out.$schemaVersion = r.$schemaVersion;
  }
  if ('name' in r) {
    if (typeof r.name !== 'string') throw typeError('name', 'string', r.name);
    out.name = r.name;
  }
  // 'port' / 'mode' (pre-v3) are intentionally NOT validated nor copied —
  // stale keys are silently ignored, physically removed by migrateConfigToV3.
  if ('roots' in r) {
    // Read path: an id written under an older release warns, it does not brick
    // the project. `PATCH /api/config` still refuses — see RESERVED_ROOT_IDS.
    const type = typeof r.projectType === 'string' ? r.projectType : opts.projectType;
    out.roots = parseRootsArray(r.roots, {
      reservedIds: 'warn',
      idShape: 'warn',
      capabilities: capabilitiesOfConfigType(type),
    });
  }
  // 2.1.77 (M57 `y47yl4xt`): type only here; an unknown slug is the activation's
  // refusal (`PROJECT_TYPE_UNKNOWN`), not a load error.
  if ('projectType' in r) {
    if (typeof r.projectType !== 'string') throw typeError('projectType', 'string', r.projectType);
    out.projectType = r.projectType;
  }
  if ('writingStyle' in r) {
    if (r.writingStyle !== null && typeof r.writingStyle !== 'string') {
      throw typeError('writingStyle', 'string | null', r.writingStyle);
    }
    out.writingStyle = r.writingStyle;
  }
  if ('language' in r) {
    // Type-only here (mirror writingStyle). Membership in SUPPORTED_LANGUAGES is
    // enforced at the PATCH /api/config route (returns 400 inline).
    if (r.language !== null && typeof r.language !== 'string') {
      throw typeError('language', 'string | null', r.language);
    }
    out.language = r.language;
  }
  if ('description' in r) {
    // 0.1.58 type-only here (mirror language). The 0–200 length cap is enforced
    // at the PATCH /api/config route (returns 400 inline).
    if (r.description !== null && typeof r.description !== 'string') {
      throw typeError('description', 'string | null', r.description);
    }
    out.description = r.description;
  }
  if ('onboardingCompleted' in r) {
    if (typeof r.onboardingCompleted !== 'boolean') throw typeError('onboardingCompleted', 'boolean', r.onboardingCompleted);
    out.onboardingCompleted = r.onboardingCompleted;
  }
  // 2.2.26 (M13 `o4ju2d7m`): type only here — a name outside the pool is not a
  // load error (warned about by the plugin host at context build). A leftover
  // `entities` (the removed type whitelist) is neither validated nor copied.
  // The check itself is the plugin host's (M13 `no8witqs`).
  const disabled = parseDisabledPluginsField(r);
  if (disabled !== undefined) Object.assign(out, pluginBlacklistEntry(disabled));
  if ('elementsMenu' in r) {
    try {
      out.elementsMenu = parseElementsMenu(r.elementsMenu);
    } catch (err) {
      throw new Error(`config.json: ${(err as Error).message}`);
    }
  }
  if ('consistency' in r) {
    const c = r.consistency;
    if (c === null || typeof c !== 'object' || Array.isArray(c)) {
      throw typeError('consistency', 'object', c);
    }
    const consistency: ConsistencyConfig = {};
    const validSev = new Set(['off', 'warn', 'error']);
    const cr = c as Record<string, unknown>;
    if ('requireAcCoverage' in cr) {
      if (typeof cr.requireAcCoverage !== 'string' || !validSev.has(cr.requireAcCoverage)) {
        throw new Error(
          `config.json: field 'consistency.requireAcCoverage' expected 'off' | 'warn' | 'error', got ${JSON.stringify(cr.requireAcCoverage)}`,
        );
      }
      consistency.requireAcCoverage = cr.requireAcCoverage as ConsistencySeverity;
    }
    if ('requireModuleAc' in cr) {
      if (typeof cr.requireModuleAc !== 'string' || !validSev.has(cr.requireModuleAc)) {
        throw new Error(
          `config.json: field 'consistency.requireModuleAc' expected 'off' | 'warn' | 'error', got ${JSON.stringify(cr.requireModuleAc)}`,
        );
      }
      consistency.requireModuleAc = cr.requireModuleAc as ConsistencySeverity;
    }
    if ('requireTagConsumer' in cr) {
      if (typeof cr.requireTagConsumer !== 'string' || !validSev.has(cr.requireTagConsumer)) {
        throw new Error(
          `config.json: field 'consistency.requireTagConsumer' expected 'off' | 'warn' | 'error', got ${JSON.stringify(cr.requireTagConsumer)}`,
        );
      }
      consistency.requireTagConsumer = cr.requireTagConsumer as ConsistencySeverity;
    }
    out.consistency = consistency;
  }
  if ('agent' in r) {
    const a = r.agent;
    if (a === null || typeof a !== 'object' || Array.isArray(a)) {
      throw typeError('agent', 'object', a);
    }
    const agent: AgentConfig = {};
    const ar = a as Record<string, unknown>;
    if ('claudeUsePreset' in ar) {
      if (typeof ar.claudeUsePreset !== 'boolean') {
        throw typeError('agent.claudeUsePreset', 'boolean', ar.claudeUsePreset);
      }
      agent.claudeUsePreset = ar.claudeUsePreset;
    }
    if ('disableDirectFilesystemAccess' in ar) {
      if (typeof ar.disableDirectFilesystemAccess !== 'boolean') {
        throw typeError('agent.disableDirectFilesystemAccess', 'boolean', ar.disableDirectFilesystemAccess);
      }
      agent.disableDirectFilesystemAccess = ar.disableDirectFilesystemAccess;
    }
    if ('conversationalLanguage' in ar) {
      // Type-only here; membership enforced at PATCH /api/config route.
      if (ar.conversationalLanguage !== null && typeof ar.conversationalLanguage !== 'string') {
        throw typeError('agent.conversationalLanguage', 'string | null', ar.conversationalLanguage);
      }
      agent.conversationalLanguage = ar.conversationalLanguage;
    }
    // 0.1.90: agent FS path scope — both string[] (same shape check as `entities`).
    for (const field of ['allowedPaths', 'disallowedPaths'] as const) {
      if (field in ar) {
        if (!Array.isArray(ar[field])) throw typeError(`agent.${field}`, 'string[]', ar[field]);
        if (!(ar[field] as unknown[]).every((e) => typeof e === 'string')) {
          throw new Error(`config.json: field 'agent.${field}' expected string[], got non-string element`);
        }
        agent[field] = ar[field] as string[];
      }
    }
    out.agent = agent;
  }
  // 2.1.142 (M24): a legacy `remoteApiUrl` key is ignored whatever its value —
  // never validated, never copied, never an error.
  // 2.1.158 (M28, M26 `hozcm4w5`): `git` is no key of the file any more — a
  // legacy `git` (`syncPushOnRelease`, `enabled`, `commitTarget`, …) is ignored
  // whatever its value or shape: never validated, never copied, never an error
  // (`readValidatedFile` logs the unregistered-key warning; the file is not
  // rewritten).
  // 2.1.21 (M26 `vm9rajvn`): `plugins` is no longer a key of the file — plugins
  // have no reserved settings namespace. A legacy `plugins` key is an unknown key
  // now: neither validated nor copied (forward compat — ignored, not an error).
  // 2.1.9 (M52): `skill.*` — shape only here (this also runs on every boot);
  // the semantic rules (kebab-case name, a non-empty description, an existing entry
  // page, the context-type enumeration) belong to the field declarations, which
  // the PATCH route applies. 2.2.8 (file v6): a legacy `skill.uses` /
  // `skill.contextTypes` is an unknown key — neither validated nor copied; the
  // step `5 → 6` removes it from the file.
  if ('skill' in r) {
    const k = r.skill;
    if (k === null || typeof k !== 'object' || Array.isArray(k)) throw typeError('skill', 'object', k);
    const kr = k as Record<string, unknown>;
    const skill: SkillConfig = {};
    // 2.1.77 (M52 `wqvq1esb`): `skill.exposed` and `skill.scope` are no keys of
    // the file any more — a legacy one is an unknown key: neither validated nor copied.
    for (const field of ['name', 'description', 'entry'] as const) {
      if (field in kr) {
        if (kr[field] !== null && typeof kr[field] !== 'string') throw typeError(`skill.${field}`, 'string | null', kr[field]);
        skill[field] = kr[field] as string | null;
      }
    }
    out.skill = skill;
  }
  // 2.2.8 (M64 `88s95dfu`, file v6): `code.specProjects` is no key of the file
  // any more — a legacy `code` is an unknown key: neither validated nor copied.
  // The step `5 → 6` moves it into `access` and removes it.
  // 2.1.103 (M65): `implementation.*`. 2.1.129 (M65 `t7fw7nwq`): only `checks` is
  // left; a legacy `gates`, `review` or `maxRounds` is an unknown key, not copied.
  if ('implementation' in r) {
    const k = r.implementation;
    if (k === null || typeof k !== 'object' || Array.isArray(k)) throw typeError('implementation', 'object', k);
    const kr = k as Record<string, unknown>;
    const implementation: ImplementationConfig = {};
    // 2.1.109 (M65 `8chskqxk`): `implementation.checks` is hand-edited only, so
    // its whole rule (shape, unique non-empty `name`, non-empty `run`,
    // `timeoutSeconds` 1..3600) is applied here, on read: a check is never
    // silently dropped or run with a value outside its rule.
    if ('checks' in kr) {
      const error = implementationChecksError(kr.checks);
      if (error) throw new Error(`config.json: field ${error}`);
      implementation.checks = (kr.checks as ImplementationCheck[]).map((c) => ({
        name: c.name,
        run: c.run,
        timeoutSeconds: c.timeoutSeconds,
      }));
    }
    out.implementation = implementation;
  }
  // 2.1.129 (M63 `kxc054ww`): `planExecution` is gone — a legacy key is an unknown key.
  // 2.1.117 (M68 `v38b9gxj`): `commands` is hand-edited only, so its whole rule
  // (shape, unique kebab-case `id`, the `kind` enum, non-empty `run`,
  // `timeoutSeconds` 1..3600) is applied here, on read: a command is never
  // silently dropped or run with a value outside its rule.
  if ('commands' in r) {
    const error = projectCommandsError(r.commands);
    if (error) throw new Error(`config.json: field ${error}`);
    // 2.2.47 (M68 `v38b9gxj`): non-empty `params` requires `$schemaVersion` 7 —
    // a file below it stops loading. A partial write carries no version: the
    // write stamps the version of the merged content instead.
    if (!opts.partial) {
      const versionError = paramsVersionGateError(r.commands, r.$schemaVersion);
      if (versionError) throw new Error(versionError);
    }
    // `params` is copied with the entry, so writing another key keeps it.
    out.commands = copyProjectCommands(r.commands as ProjectCommand[]);
  }
  // 2.2.8 (M77 `m5rt1n64`): `access` — the shape, then the rules that need no
  // project id (the own-id rule is the write's: the file does not know the
  // id). A broken rule is a hard load error; a no-op entry is not.
  if ('access' in r) {
    let access: AccessConfig;
    try {
      access = parseAccessConfig(r.access);
    } catch (err) {
      throw new Error(`config.json: ${(err as Error).message}`);
    }
    const type = typeof r.projectType === 'string' ? r.projectType : opts.projectType;
    const facts = accessFactsOfConfigType(type);
    const { errors } = checkAccessConfig(access, facts ? { others: facts.others, contextTypes: facts.contextTypes } : {});
    if (errors.length > 0) throw new Error(`config.json: ${errors[0]}`);
    out.access = access;
  }
  return out;
}

export function atomicWrite(filePath: string, data: string): void {
  const tmp = filePath + '.tmp';
  fs.writeFileSync(tmp, data, 'utf8');
  fs.renameSync(tmp, filePath);
}

export interface LoadResult {
  config: NormalizedConfig;
  created: boolean;
  path: string;
}

/**
 * v3→v4 forward-compat (in-memory): if a raw config predates `roots[]` but has a
 * legacy string `pagesDir`, synthesize the built-in `pages` root from it so
 * readers see the configured dir before the physical `migrateConfigToV4` runs.
 */
function legacyRootsFromRaw(raw: Record<string, unknown>): Root[] | undefined {
  if (Array.isArray(raw.roots)) return undefined;
  if (typeof raw.pagesDir === 'string' && raw.pagesDir.trim() !== '') {
    return [builtinPagesRoot(raw.pagesDir)];
  }
  return undefined;
}

/**
 * 2.1.8: the pre-2.1.8 directory keys, now unknown fields. Each maps to the
 * system root that replaced it.
 */
const LEGACY_DIR_KEYS: ReadonlyArray<readonly [string, SystemRootKind]> = [
  ['plansDir', 'plans'],
  ['briefsDir', 'briefs'],
  ['patchesDir', 'patches'],
  ['entitiesDir', 'entities'],
  ['releasesDir', 'releases'],
];

/** `cwd|key|value` already warned about — `readConfig` runs per agent turn. */
const WARNED_LEGACY_DIRS = new Set<string>();

/**
 * The only trace a legacy `*Dir` key leaves: a log warning when its value
 * differs from the fixed directory of the system root that replaced it. The
 * key is otherwise ignored — that root's files are read ONLY from
 * `.claude4spec/<kind>`, and files left in the old location are no longer
 * visible (without an error). The file is not rewritten.
 */
function warnLegacyDirKeys(cwd: string, raw: Record<string, unknown>): void {
  if (raw === null || typeof raw !== 'object') return;
  for (const [key, kind] of LEGACY_DIR_KEYS) {
    const value = raw[key];
    if (typeof value !== 'string') continue;
    const fixed = systemRootDir(kind);
    if (path.normalize(value).replace(/[\\/]+$/, '') === path.normalize(fixed)) continue;
    const token = `${cwd}|${key}|${value}`;
    if (WARNED_LEGACY_DIRS.has(token)) continue;
    WARNED_LEGACY_DIRS.add(token);
    console.warn(
      `[config] ${cwd}: '${key}' ("${value}") is no longer read — ${kind} live only in the fixed directory '${fixed}'; files left in "${value}" are not visible`,
    );
  }
}

/**
 * 2.1.158 (M26 `hozcm4w5`): the file paths of every row of the settings
 * registry (active or not — a key of an inactive capability has its row).
 * Installed at process start by the settings layer
 * (`installInactiveConfigKeys`), because the declarants live there and import
 * this module; until then (`null`) no key is reported as unregistered.
 */
let registeredConfigPaths: readonly (readonly string[])[] | null = null;
export function setRegisteredConfigPaths(paths: readonly (readonly string[])[] | null): void {
  registeredConfigPaths = paths;
}

/** Envelope keys that are no settings rows: the file's own version. */
const ENVELOPE_ONLY_KEYS = new Set(['$schemaVersion']);

/** `cwd|key` already warned about — `readConfig` runs per agent turn. */
const WARNED_UNREGISTERED_KEYS = new Set<string>();

/**
 * The dotted paths of the keys of `raw` that no registry row covers. A key is
 * covered when it IS a row's path or lies inside one (an array entry of
 * `roots`, …); a container on the way to a row (`agent`, `skill`) is walked
 * into. A container holding a non-object is left to the type validation.
 */
function unregisteredKeys(raw: Record<string, unknown>, rows: readonly (readonly string[])[]): string[] {
  const out: string[] = [];
  const walk = (obj: Record<string, unknown>, prefix: readonly string[]): void => {
    for (const [key, value] of Object.entries(obj)) {
      if (prefix.length === 0 && ENVELOPE_ONLY_KEYS.has(key)) continue;
      const p = [...prefix, key];
      const isRow = rows.some((row) => row.length <= p.length && row.every((seg, i) => seg === p[i]));
      if (isRow) continue;
      const isContainer = rows.some((row) => row.length > p.length && p.every((seg, i) => seg === row[i]));
      if (isContainer) {
        if (isPlainObject(value)) walk(value, p);
        continue;
      }
      out.push(p.join('.'));
    }
  };
  walk(raw, []);
  return out;
}

/**
 * 2.1.158 (M26 `hozcm4w5`): a key without a row in the settings registry is
 * ignored on read (forward compat) and leaves one trace — a log warning, once
 * per key per project directory. Loading never rewrites the file, so the key
 * stays in it untouched. A key of an inactive capability has its row, so it
 * gives no warning. Covers the retired `git.*` keys (`syncPushOnRelease`,
 * `enabled`, `commitTarget`, `switchAfterRelease`).
 */
function warnUnregisteredKeys(cwd: string, raw: unknown): void {
  if (registeredConfigPaths === null || !isPlainObject(raw)) return;
  for (const key of unregisteredKeys(raw, registeredConfigPaths)) {
    const token = `${cwd}|${key}`;
    if (WARNED_UNREGISTERED_KEYS.has(token)) continue;
    WARNED_UNREGISTERED_KEYS.add(token);
    console.warn(
      `[config] ${cwd}: '${key}' has no row in the settings registry — it is not read and stays in config.json untouched`,
    );
  }
}

/**
 * Pure disk read configu — bez side-effectow (mkdir/atomic write/CLI merge).
 * Uzywany przez SkillResolver per query, zeby edycja config.json miedzy turami
 * threadu byla efektywna od nastepnego POST /api/chat.
 * Throws na malformed JSON / type mismatch — ta sama walidacja co loadOrCreateConfig.
 */
export function readConfig(cwd: string): NormalizedConfig {
  const loaded = readValidatedFile(cwd);
  if (loaded === null) return defaults(cwd);
  return normalizeConfig(loaded, defaults(cwd));
}

/**
 * 2.1.77 (M26 `hozcm4w5`, L17 `Wymaga możliwości`) — the file paths of the keys
 * whose required capability a project of the given type lacks. Installed at
 * process start by the settings layer (`installInactiveConfigKeys`), because
 * the declarants live there and import this module; until then (and for a type
 * the registry does not know) no key is inactive.
 */
export type InactiveConfigPaths = (projectType: string) => readonly (readonly string[])[];
let inactiveConfigPaths: InactiveConfigPaths = () => [];
export function setInactiveConfigPaths(resolve: InactiveConfigPaths): void {
  inactiveConfigPaths = resolve;
}

/** The type the file declares (no key = `spec`) — settled before any key is read. */
function fileProjectType(parsed: unknown): string {
  const t = (parsed as Record<string, unknown> | null)?.projectType;
  return typeof t === 'string' ? t : DEFAULT_PROJECT_TYPE;
}

function inactivePathsOf(parsed: unknown): readonly (readonly string[])[] {
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) return [];
  return inactiveConfigPaths(fileProjectType(parsed));
}

function hasRawPath(obj: unknown, segs: readonly string[]): boolean {
  let cur = obj;
  for (const seg of segs) {
    if (cur === null || typeof cur !== 'object' || Array.isArray(cur) || !(seg in (cur as object))) return false;
    cur = (cur as Record<string, unknown>)[seg];
  }
  return true;
}

function getRawPath(obj: unknown, segs: readonly string[]): unknown {
  let cur = obj;
  for (const seg of segs) cur = (cur as Record<string, unknown>)[seg];
  return cur;
}

/** A copy of the parsed file without its inactive keys (an emptied container goes too). */
function withoutInactiveKeys(parsed: unknown): unknown {
  const paths = inactivePathsOf(parsed).filter((segs) => hasRawPath(parsed, segs));
  if (paths.length === 0) return parsed;
  const copy = structuredClone(parsed) as Record<string, unknown>;
  for (const segs of paths) {
    const parents: Record<string, unknown>[] = [copy];
    for (const seg of segs.slice(0, -1)) parents.push(parents[parents.length - 1]![seg] as Record<string, unknown>);
    delete parents[parents.length - 1]![segs[segs.length - 1]!];
    for (let i = parents.length - 1; i > 0; i--) {
      if (Object.keys(parents[i]!).length > 0) break;
      delete parents[i - 1]![segs[i - 1]!];
    }
  }
  return copy;
}

/** The file as parsed JSON; `undefined` = no config.json. Throws on malformed JSON. */
function readRawFile(cwd: string): unknown {
  const file = configPath(cwd);
  if (!fs.existsSync(file)) return undefined;
  const text = fs.readFileSync(file, 'utf8');
  try {
    return JSON.parse(text);
  } catch (err) {
    throw new Error(`config.json: invalid JSON — ${(err as Error).message}`);
  }
}

/**
 * Disk read + type validation + in-memory schema forward-compat, with NO
 * defaults applied. `null` = no config.json. Shared by `readConfig` (which
 * normalizes on top), `loadOrCreateConfig` and `writeConfig` (which merges a
 * patch into the file's own keys, so persisted configs stay minimal).
 */
function readValidatedFile(cwd: string): Partial<Config> | null {
  const parsed = readRawFile(cwd);
  if (parsed === undefined) return null;
  // 2.1.77 (M26 `hozcm4w5`): the type first, then the keys — a key of a
  // capability the project's type lacks is skipped by the normalizer (never
  // validated, never in the normalized view); the file keeps it.
  const loaded = validate(withoutInactiveKeys(parsed));
  warnLegacyDirKeys(cwd, parsed as Record<string, unknown>);
  warnUnregisteredKeys(cwd, parsed);
  // Auto-bump older schemas in memory (v1→v2: no activation key = all
  // plugins active; v2→v3: stale port/mode ignored; v3→v4: legacy pagesDir →
  // pages root; v4→5: `implementation.checks` → `commands`; v5→6: the legacy
  // `code.specProjects` / `skill.uses` are unknown keys, moved into `access`
  // only by the physical step). Physical rewrite happens in
  // migrateConfigToV3/V4/V5/V6 (activation hook) or on the next PATCH
  // /api/config.
  // 2.2.47: up to the version the content requires (6 — a file with `params`
  // below 7 was refused above), never to the newest one.
  if (loaded.$schemaVersion != null) {
    const required = contentSchemaVersion(loaded);
    if (loaded.$schemaVersion < required) loaded.$schemaVersion = required;
  }
  if (!loaded.roots) {
    const legacy = legacyRootsFromRaw(parsed as Record<string, unknown>);
    if (legacy) loaded.roots = legacy;
  }
  return loaded;
}

/**
 * 2.1.58 (M01 `3ebblo1q`, `v878dqht`, `dsh8ezbz` step 4): the activation's config
 * step — first non-empty wins: the field in the file, then the code default. The
 * command line is not an input: no flag reaches a project's config. A missing
 * file is written with the bootstrap key set only (onboarding open); an existing
 * file is validated and never rewritten. Throws on malformed JSON (with the
 * position from `JSON.parse`) and on a type mismatch (with the field name) —
 * never continues with an empty config. 2.1.89: `opts.pages === false` (the
 * type's set has no `pages`) leaves the base root out of the fresh file.
 * 2.1.169 (M01 `v878dqht`, `hbib9dy0`): `opts.codeRoot` (the type's set has
 * the subject `sources`) adds the code root `{ id: code, name: Code, dir: ., kind: sources }`;
 * with neither, the fresh file has no `roots[]` key at all.
 */
export function loadOrCreateConfig(
  cwd: string,
  projectType: string = DEFAULT_PROJECT_TYPE,
  opts: { pages?: boolean; codeRoot?: boolean } = {},
): LoadResult {
  const dir = path.join(cwd, '.claude4spec');
  fs.mkdirSync(dir, { recursive: true });
  const file = configPath(cwd);

  const loaded = readValidatedFile(cwd);
  if (loaded === null) {
    // Swiezy plik przy aktywacji: wymusza onboardingCompleted=false zeby AppShell
    // pokazal /onboarding (M16). Defaults() ma true (forward compat dla projektow
    // sprzed M16); nadpisanie tylko w tym miejscu. Only the bootstrap key set is
    // serialized — the nested branches come from `defaults()` on every read.
    // 2.1.77 (M01 `v878dqht`): `projectType` — the type settled in step 3 —
    // is written explicitly, also when it equals the default, so the file and
    // the copy in the workspace record carry the same value from the start.
    const full: Config = { ...bootstrapDefaults(cwd), projectType, onboardingCompleted: false };
    // 2.1.89 (M01 `hbib9dy0`, steps 4–6; `ac-bootstrap-projektu-bez-mozliwosci-pag`):
    // a type without `pages` gets a bootstrap set without `roots[]` — the base
    // root is a root of kind `pages` (M02 `6h6zkenb`), so the key is not written.
    // M15's `writingStyle` goes too: M15 requires `pages` (`ponc12lm`), so the key
    // is not the project's — the file carries no key of a module it does not mount.
    // 2.1.169 (M01 `v878dqht`, `ac-swiezy-config-json-projektu-typu-code`): a
    // type with the subject `sources` gets one code root on the project directory;
    // a type with neither `pages` nor `sources` gets no `roots[]` key.
    const hasPages = opts.pages !== false;
    const roots: Root[] = [...(hasPages ? full.roots : []), ...(opts.codeRoot === true ? [bootstrapCodeRoot()] : [])];
    const seed: Partial<Config> = {};
    for (const [key, value] of Object.entries(full) as [keyof Config, unknown][]) {
      if (key === 'writingStyle' && !hasPages) continue;
      if (key === 'roots') {
        if (roots.length > 0) seed.roots = roots;
        continue;
      }
      (seed as Record<string, unknown>)[key] = value;
    }
    atomicWrite(file, JSON.stringify(seed, null, 2) + '\n');
    return {
      config: normalizeConfig(seed, defaults(cwd)),
      created: true,
      path: file,
    };
  }

  return { config: normalizeConfig(loaded, defaults(cwd)), created: false, path: file };
}

/**
 * 2.1.17 (M01 `3zqke46q`): the gate every loader migration passes BEFORE it
 * writes `config.json`. The rewritten file must load — type validation (which
 * refuses a reserved system-root id, D4 rule 6) AND the namespace-overlap rule
 * over its `roots[]` (D4 rule 3). A project from before a system root existed
 * (`skills`, 2.1.9) whose `roots[]` collides with it — by `id`, or by a `dir`
 * at or under `.claude4spec/skills` — does not start, and the loader migrates
 * nothing: no rewrite of the colliding entry, no format bump, the file stays
 * byte for byte as the user left it. The repair is the user's (edit `dir`, or
 * rename the space so the transition is recorded).
 */
function assertMigratable(raw: Record<string, unknown>): void {
  const loaded = validate(raw);
  const roots = loaded.roots ?? legacyRootsFromRaw(raw);
  if (roots) {
    const { errors } = validateRootDirs(roots, capabilitiesOfConfigType(fileProjectType(raw)));
    if (errors.length > 0) throw new Error(errors[0]);
  }
}

/**
 * 2.1.58 (M01 `ac-config-json-type-mismatch-np-schem`): a migration decides by
 * `$schemaVersion` and then stamps its own — so a non-number there must refuse
 * the file BEFORE any decision, or `"3"` would be silently "converted" to `4`.
 */
function assertSchemaVersionType(raw: Record<string, unknown>): void {
  if ('$schemaVersion' in raw && typeof raw.$schemaVersion !== 'number') {
    throw typeError('$schemaVersion', 'number', raw.$schemaVersion);
  }
}

export interface MigrateV3Result {
  config: NormalizedConfig;
  /** True iff this call rewrote config.json on disk. */
  migrated: boolean;
  /** Values harvested from the pre-v3 file — destined for the workspace registry (first-wins). */
  carried: { defaultPort?: number; mode?: 'dev' | 'prod' };
}

/**
 * The raw `config.json` object a migration decides on, or `null` when there is
 * no file. Malformed JSON, a non-object root and a non-number `$schemaVersion`
 * refuse the file BEFORE any decision.
 */
function readRawConfigObject(cwd: string): Record<string, unknown> | null {
  const file = configPath(cwd);
  if (!fs.existsSync(file)) return null;
  const text = fs.readFileSync(file, 'utf8');
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (err) {
    throw new Error(`config.json: invalid JSON — ${(err as Error).message}`);
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('config.json: expected JSON object at root');
  }
  const raw = parsed as Record<string, unknown>;
  assertSchemaVersionType(raw);
  // 2.2.47 (M26 `hozcm4w5`): a file from a newer claude4spec is refused before
  // any migration decides on it — never migrated nor written.
  if (typeof raw.$schemaVersion === 'number' && raw.$schemaVersion > CURRENT_SCHEMA_VERSION) {
    throw new Error(schemaVersionTooHighMessage(raw.$schemaVersion));
  }
  // 2.2.47 (M68 `v38b9gxj`): the `params` gate on the version the file has,
  // before a migration step restamps it.
  const active = withoutInactiveKeys(raw) as Record<string, unknown>;
  const versionError = paramsVersionGateError(active.commands, raw.$schemaVersion);
  if (versionError) throw new Error(versionError);
  return raw;
}

/**
 * The v3 rewrite of `raw`, in place: harvests `port`/`mode`, deletes them and
 * bumps `$schemaVersion` to at least 3. `false` (nothing touched) when the
 * object is already v3-shaped.
 */
function rewriteToV3(raw: Record<string, unknown>, carried: MigrateV3Result['carried']): boolean {
  const alreadyV3 =
    typeof raw.$schemaVersion === 'number' &&
    raw.$schemaVersion >= 3 &&
    !('port' in raw) &&
    !('mode' in raw);
  if (alreadyV3) return false;
  if (typeof raw.port === 'number' && Number.isInteger(raw.port)) carried.defaultPort = raw.port;
  if (raw.mode === 'dev' || raw.mode === 'prod') carried.mode = raw.mode;
  delete raw.port;
  delete raw.mode;
  // Bring the file to at least v3; the pagesDir→roots (v4) bump is owned by
  // the v4 rewrite.
  if (typeof raw.$schemaVersion !== 'number' || raw.$schemaVersion < 3) raw.$schemaVersion = 3;
  return true;
}

/**
 * The v4 rewrite of `raw`, in place: `pagesDir` → the built-in `pages` root,
 * `$schemaVersion` 4. `changed` is `false` (nothing touched) when nothing
 * needed changing. 2.1.111 (M28 `vlxf9jw8`): the `git` branch is never
 * touched — `git.enabled` is neither written nor removed, and a legacy
 * `git.syncCommitOnRelease` is an unknown key like any other.
 */
function rewriteToV4(raw: Record<string, unknown>, opts: MigrateV4Options = {}): { changed: boolean } {
  const pages = opts.pages ?? true;
  // A file from a NEWER claude4spec is not ours to touch. Repairing it would
  // mean re-adding fields that version deliberately dropped and stamping
  // `$schemaVersion` back down to 4 — a silent downgrade. Hand it to readConfig,
  // which refuses it with "schema version N not supported" and leaves it intact.
  if (typeof raw.$schemaVersion === 'number' && raw.$schemaVersion > CURRENT_SCHEMA_VERSION) {
    return { changed: false };
  }

  // 2.1.89 (M61 `2zv0u219`): a project without the `pages` capability has no
  // `roots[]` — its absence is the v4 shape, not something to synthesize.
  const alreadyV4 =
    typeof raw.$schemaVersion === 'number' &&
    raw.$schemaVersion >= 4 &&
    (Array.isArray(raw.roots) || !pages) &&
    !('pagesDir' in raw);

  let changed = false;

  // Map legacy pagesDir → built-in pages root. Preserve an existing `roots[]` if
  // one is somehow already present (defensive); otherwise synthesize from pagesDir.
  if (pages && !Array.isArray(raw.roots)) {
    const legacyDir = typeof raw.pagesDir === 'string' && raw.pagesDir.trim() !== '' ? raw.pagesDir : 'pages';
    raw.roots = [builtinPagesRoot(legacyDir)] as unknown as Root[];
    changed = true;
  }
  if ('pagesDir' in raw) {
    delete raw.pagesDir;
    changed = true;
  }

  if (alreadyV4 && !changed) return { changed: false };
  // 2.1.117: never stamp a v5 file back down to 4 (e.g. a v5 file of a pages
  // project that lost its `roots[]`): the v4 repair keeps the file's version.
  if (typeof raw.$schemaVersion !== 'number' || raw.$schemaVersion < 4) raw.$schemaVersion = 4;
  return { changed: true };
}

/** Does the step `4 → 5` still have something to move in this parsed file? */
function pendingV5Move(parsed: unknown): boolean {
  if (!isPlainObject(parsed)) return false;
  const version = parsed.$schemaVersion;
  if (typeof version === 'number' && version >= 5) return false;
  const implementation = parsed.implementation;
  return isPlainObject(implementation) && 'checks' in implementation;
}

/**
 * 2.1.117 (M26 `hozcm4w5`, M68 `v38b9gxj`): the v5 rewrite of `raw`, in place —
 * the step `4 → 5`: every `implementation.checks` entry moves to `commands`
 * (`kind: check`, `id` = its `name` in kebab-case, suffixed `-2`, `-3`… on a
 * collision), `implementation.checks` leaves the file, `$schemaVersion` 5.
 * `changed` is `false` (nothing touched) only for a file already at 5 or from
 * a newer claude4spec (refused by `readConfig`, never downgraded here). Every
 * file below 5 is stamped 5 — also one with nothing to move (M26 `hozcm4w5`:
 * the activation writes the migrated file with the current version, like the
 * step `3 → 4` did); the presence of `implementation.checks` only decides
 * whether anything moves.
 */
function rewriteToV5(raw: Record<string, unknown>): { changed: boolean } {
  // 2.2.8: at 5 or above (a v6 file included) the step has nothing to do.
  if (typeof raw.$schemaVersion === 'number' && raw.$schemaVersion >= 5) {
    return { changed: false };
  }
  if (pendingV5Move(raw)) moveChecksToCommands(raw);
  raw.$schemaVersion = 5;
  return { changed: true };
}

/**
 * 2.1.117 config v5 migration — runs from the project activation hook after
 * the v4 and v3 ones (M26 `hozcm4w5`: lazily, at activation). Moves
 * `implementation.checks` into the command registry `commands` and bumps
 * `$schemaVersion` to 5 ({@link rewriteToV5}). A file the result could not load
 * (a check breaking the rule of `commands`) is refused untouched — never
 * half-migrated. Atomic write; no-op when the file is already at 5 (or newer).
 */
export function migrateConfigToV5(cwd: string): { config: NormalizedConfig; migrated: boolean } {
  const raw = readRawConfigObject(cwd);
  if (raw === null) return { config: readConfig(cwd), migrated: false };
  const { changed } = rewriteToV5(raw);
  if (!changed) return { config: readConfig(cwd), migrated: false };
  assertMigratable(raw);
  atomicWrite(configPath(cwd), JSON.stringify(raw, null, 2) + '\n');
  return { config: readConfig(cwd), migrated: true };
}

/**
 * 2.2.8 (M77 `m5rt1n64`): what the step `5 → 6` needs beyond the file. The
 * config module does not read the workspace, so the caller (the activation)
 * passes it.
 */
export interface MigrateV6Options {
  /** The project's own id in the workspace — an entry for it is skipped. Absent = not checked. */
  projectId?: string;
  /**
   * The ids of the workspace projects that expose a skill under `name`. One id
   * resolves the name; none or more than one leaves it unresolved (skipped with
   * a warning). Absent = no name resolves.
   */
  resolveSkillName?: (name: string) => readonly string[];
  /** Where the step's warnings go; default the log (`console.warn`). */
  warn?: (message: string) => void;
}

/** The legacy keys the step `5 → 6` removes, as paths of the file. */
const V6_REMOVED_PATHS: readonly (readonly string[])[] = [
  ['code', 'specProjects'],
  ['skill', 'uses'],
  ['skill', 'contextTypes'],
];

/** Does the step `5 → 6` still have a legacy key to move or remove in this parsed file? */
function pendingV6Move(parsed: unknown): boolean {
  if (!isPlainObject(parsed)) return false;
  const version = parsed.$schemaVersion;
  if (typeof version === 'number' && version >= 6) return false;
  return V6_REMOVED_PATHS.some((segs) => hasRawPath(parsed, segs));
}

/** The non-empty strings of a legacy list, in its order; anything else = no entries. */
function legacyStrings(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((v): v is string => typeof v === 'string').map((v) => v.trim()).filter((v) => v !== '');
}

/**
 * Sets `key` on `obj` in place: an existing key keeps its place, a new one goes
 * right before `beforeKey` when the object holds it, else at the end.
 */
function setOwnBefore(obj: Record<string, unknown>, key: string, value: unknown, beforeKey: string): void {
  const has = (k: string) => Object.prototype.hasOwnProperty.call(obj, k);
  if (has(key) || !has(beforeKey)) {
    setOwn(obj, key, value);
    return;
  }
  const entries = Object.entries(obj);
  for (const [k] of entries) delete obj[k];
  for (const [k, v] of entries) {
    if (k === beforeKey) setOwn(obj, key, value);
    setOwn(obj, k, v);
  }
}

/**
 * 2.2.8 (M77 `m5rt1n64`, M26 `hozcm4w5`): the v6 rewrite of `raw`, in place —
 * the step `5 → 6`:
 *
 *  - each id of `code.specProjects` gives the entry `access.<id>` with the
 *    `#spec-projects` package ({@link SPEC_PROJECTS_PACKAGE}), in list order;
 *  - each name of `skill.uses` is resolved to the one workspace project that
 *    exposes a skill under it and gives an entry with the `#skills` package
 *    ({@link SKILLS_PACKAGE}), without an attachment map; an unresolved or
 *    ambiguous name is skipped with a log warning, the rest are still written;
 *  - `code.specProjects` entries first, then `skill.uses`; a target that has an
 *    entry already (in the file, or from the first list) gets the next
 *    package's cells without moving;
 *  - the project's own id and a repetition within the same list are skipped;
 *  - `code.specProjects`, `skill.uses` and `skill.contextTypes` leave the file
 *    (an emptied `code` / `skill` goes too); `skill.contextTypes` is not carried
 *    over — the consumer decides the attachment (M77 `9tul0ejb`);
 *  - a package cell of mode `none` in the project's type is left out of the
 *    entry with a warning — no relation can enable it, and the file must load.
 *
 * A new `access` key is written right before `onboardingCompleted`. `changed`
 * is `false` (nothing touched) only for a file already at 6 or newer.
 */
function rewriteToV6(raw: Record<string, unknown>, opts: MigrateV6Options = {}): { changed: boolean } {
  if (typeof raw.$schemaVersion === 'number' && raw.$schemaVersion >= 6) return { changed: false };
  const warn = opts.warn ?? ((message: string) => console.warn(message));
  const code = isPlainObject(raw.code) ? raw.code : undefined;
  const skill = isPlainObject(raw.skill) ? raw.skill : undefined;
  const specProjects = legacyStrings(code?.specProjects);
  const uses = legacyStrings(skill?.uses);

  const stored = isPlainObject(raw.access) ? raw.access : undefined;
  const access: Record<string, unknown> = {};
  if (stored) for (const [k, v] of Object.entries(stored)) setOwn(access, k, v);
  let granted = false;

  const facts = accessFactsOfConfigType(fileProjectType(raw));
  const cellsOf = (pkg: readonly string[], key: string, count: number): string[] => {
    if (!facts || count === 0) return [...pkg];
    const kept = pkg.filter((cell) => {
      const [subject, action] = cell.split(':') as [string, CellAction];
      return cellModeOf(facts.others, subject, action) !== 'none';
    });
    const dropped = pkg.filter((c) => !kept.includes(c));
    if (dropped.length > 0) {
      warn(
        `[config] migration to v6: ${dropped.map((c) => `"${c}"`).join(', ')} of the ${key} entries has the mode none in the project's type — left out of access`,
      );
    }
    return kept;
  };
  const grant = (target: string, cells: readonly string[]): void => {
    if (cells.length === 0) return;
    granted = true;
    const prev = Object.prototype.hasOwnProperty.call(access, target) ? access[target] : undefined;
    if (!isPlainObject(prev)) {
      setOwn(access, target, { allow: [...cells] });
      return;
    }
    const allow = prev.allow;
    let next: unknown;
    if (allow === '*') next = '*';
    else if (Array.isArray(allow)) next = [...allow, ...cells.filter((c) => !allow.includes(c))];
    else if (isPlainObject(allow)) {
      const map: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(allow)) setOwn(map, k, v);
      for (const c of cells) if (!Object.prototype.hasOwnProperty.call(map, c)) setOwn(map, c, '*');
      next = map;
    } else next = [...cells];
    const entry: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(prev)) setOwn(entry, k, v);
    setOwnBefore(entry, 'allow', next, 'deny');
    setOwn(access, target, entry);
  };
  const own = opts.projectId;
  const usable = (id: string): boolean => id !== ACCESS_ALL_TARGETS && (own === undefined || id !== own);

  const specCells = cellsOf(SPEC_PROJECTS_PACKAGE, 'code.specProjects', specProjects.length);
  const seenIds = new Set<string>();
  for (const id of specProjects) {
    if (seenIds.has(id)) continue;
    seenIds.add(id);
    if (usable(id)) grant(id, specCells);
  }

  const skillCells = cellsOf(SKILLS_PACKAGE, 'skill.uses', uses.length);
  const seenNames = new Set<string>();
  for (const name of uses) {
    if (seenNames.has(name)) continue;
    seenNames.add(name);
    const providers = [...new Set(opts.resolveSkillName?.(name) ?? [])];
    // The project's own name (its own id among the providers) — skipped
    // silently, as attaching oneself always was, whatever other shares it.
    if (own !== undefined && providers.includes(own)) continue;
    const others = providers.filter((id) => usable(id));
    if (others.length === 0) {
      warn(`[config] migration to v6: skill.uses "${name}" — no project of the workspace exposes this name; skipped`);
      continue;
    }
    if (others.length > 1) {
      warn(
        `[config] migration to v6: skill.uses "${name}" — exposed by ${others.length} projects (${others.join(', ')}); ambiguous, skipped`,
      );
      continue;
    }
    grant(others[0]!, skillCells);
  }

  if (code) {
    delete code.specProjects;
    if (Object.keys(code).length === 0) delete raw.code;
  }
  if (skill) {
    delete skill.uses;
    delete skill.contextTypes;
    if (Object.keys(skill).length === 0) delete raw.skill;
  }
  if (stored || granted) setOwnBefore(raw, 'access', access, 'onboardingCompleted');
  raw.$schemaVersion = 6;
  return { changed: true };
}

/**
 * 2.2.8 config v6 migration (M26 `hozcm4w5`, M77 `m5rt1n64`) — runs from the
 * project activation hook after the v5 one, before the file is validated:
 * `code.specProjects` and `skill.uses` become `access` entries, and they and
 * `skill.contextTypes` leave the file ({@link rewriteToV6}). A file the result
 * could not load is refused untouched — never half-migrated. Atomic write;
 * no-op when the file is already at 6 (or newer).
 */
export function migrateConfigToV6(
  cwd: string,
  opts: MigrateV6Options = {},
): { config: NormalizedConfig; migrated: boolean } {
  const raw = readRawConfigObject(cwd);
  if (raw === null) return { config: readConfig(cwd), migrated: false };
  const { changed } = rewriteToV6(raw, opts);
  if (!changed) return { config: readConfig(cwd), migrated: false };
  assertMigratable(raw);
  atomicWrite(configPath(cwd), JSON.stringify(raw, null, 2) + '\n');
  return { config: readConfig(cwd), migrated: true };
}

/**
 * M31 config v3 migration — runs from the project activation hook (NOT at
 * process start). Harvests `port`/`mode` from the raw JSON (they move to the
 * workspace registry), deletes them and bumps `$schemaVersion` to 3. Atomic
 * write; no-op when already v3-shaped. (2.1.8: no longer materializes
 * `entitiesDir` — the entities root is a system root in code.)
 */
export function migrateConfigToV3(cwd: string): MigrateV3Result {
  const carried: MigrateV3Result['carried'] = {};
  const raw = readRawConfigObject(cwd);
  if (raw === null || !rewriteToV3(raw, carried)) {
    return { config: readConfig(cwd), migrated: false, carried };
  }
  // 2.1.17: a file that cannot load is refused untouched — never half-migrated.
  assertMigratable(raw);
  atomicWrite(configPath(cwd), JSON.stringify(raw, null, 2) + '\n');
  return { config: readConfig(cwd), migrated: true, carried };
}

/**
 * 2.1.89 (M61 `2zv0u219`): what the v4 migration knows of the project's type.
 * `pages: false` (a type without the `pages` capability) — no `roots[]` is
 * synthesized and a missing one is not a pending migration. The caller passes
 * it (the config module does not read the type registry); default `true`.
 */
export interface MigrateV4Options {
  pages?: boolean;
}

/**
 * 0.1.96 config v4 migration — runs from the project activation hook right after
 * `migrateConfigToV3`. Maps the legacy `pagesDir` scalar to the built-in `pages`
 * root (with default props), deletes `pagesDir`, and bumps `$schemaVersion` to 4.
 * (2.1.8: the former `briefsDir`/`patchesDir`/`entitiesDir` keys are gone — unknown fields, never touched.)
 *
 * 2.1.111 (M28 `vlxf9jw8`): the former 0.2.8 repair `git.syncCommitOnRelease`
 * → `git.enabled` is gone — the migration never writes `git.enabled` and never
 * touches the `git` branch. (2.1.8: `roots[]` entries are no longer
 * materialized — four fields, complete or invalid; legacy per-root flags are
 * unknown fields and stay in the file untouched.) Atomic write; no-op when
 * nothing needed changing.
 */
export function migrateConfigToV4(
  cwd: string,
  opts: MigrateV4Options = {},
): { config: NormalizedConfig; migrated: boolean } {
  const raw = readRawConfigObject(cwd);
  if (raw === null) return { config: readConfig(cwd), migrated: false };
  const { changed } = rewriteToV4(raw, opts);
  if (!changed) return { config: readConfig(cwd), migrated: false };
  // Validate BEFORE writing. A file this migration cannot fully repair (missing
  // `id`, a duplicate root `id`, …) fails to load either way — but it must fail
  // with the user's file untouched, not half-rewritten. In a git-tracked spec
  // repo a partial rewrite is a dirty tree the next auto-commit would sweep up.
  assertMigratable(raw);
  atomicWrite(configPath(cwd), JSON.stringify(raw, null, 2) + '\n');
  return { config: readConfig(cwd), migrated: true };
}

/**
 * 2.1.60 (M01 `dsh8ezbz`, M26 `hozcm4w5`): would the activation's config
 * migrations (v4, then v3, then v5, then v6 — the activation's order) rewrite `config.json`?
 * Decides on the file without writing it — the background context build's
 * read. A file the migrations could not repair throws the error the activation
 * would throw (a broken project is an error, not «needs activation»).
 */
export function configMigrationPending(cwd: string, opts: MigrateV4Options = {}): boolean {
  const raw = readRawConfigObject(cwd);
  if (raw === null) return false;
  const v4 = rewriteToV4(raw, opts).changed;
  const v3 = rewriteToV3(raw, {});
  const v5 = rewriteToV5(raw).changed;
  // 2.2.8: the step `5 → 6` — whether it rewrites the file does not depend on
  // how the names resolve, so it is decided without the workspace (and silently).
  const v6 = rewriteToV6(raw, { warn: () => {} }).changed;
  if (!v4 && !v3 && !v5 && !v6) return false;
  assertMigratable(raw);
  return true;
}

/**
 * Atomic patch — czyta biezacy config, merguje partial, waliduje pole-po-polu,
 * zapisuje atomic. Uzywany przez PATCH /api/config (M01 + M16).
 * Throws na malformed input lub blad I/O.
 */
/**
 * `remove` — top-level keys deleted from the file after the merge (a field whose
 * absence is its default, e.g. `elementsMenu` reset to the default order).
 */
export function writeConfig(cwd: string, partial: Partial<Config>, remove: readonly (keyof Config)[] = []): NormalizedConfig {
  const file = configPath(cwd);
  const dir = path.dirname(file);
  fs.mkdirSync(dir, { recursive: true });
  // 0.2.8: merge onto the FILE's own keys, not onto the normalized config —
  // persisting the normalized branches would freeze today's defaults in this
  // project forever (a later change to `defaults()` would never reach it).
  // A missing file is seeded from the bootstrap key set, as at first boot.
  const current: Partial<Config> = readValidatedFile(cwd) ?? bootstrapDefaults(cwd);
  // Walidacja typow przez ponowne uzycie validate() na zmergowanym obiekcie.
  // validate() zignoruje brakujace pola — dlatego najpierw merge, potem walidacja.
  // 2.1.169: the `roots[]` rules bound to capabilities read the FILE's type — a
  // partial write does not carry `projectType`.
  // 2.2.8 (M26 `hozcm4w5`, DTO `patch-config-request`): `access` is a merge
  // patch over the stored relation — an entry of one target leaves the others
  // alone, a new target goes last, `null` deletes the target's entry. It is
  // merged BEFORE validation, so the shape and the rules see the relation that
  // will be written, and that result replaces the stored one in place.
  const accessPatch = isPlainObject(partial.access) ? (partial.access as Record<string, unknown>) : undefined;
  const toValidate: Partial<Config> =
    accessPatch === undefined
      ? partial
      : {
          ...partial,
          access: mergeConfigPatch(
            (current.access ?? {}) as unknown as Record<string, unknown>,
            accessPatch,
            configKeyAdmitsNull,
            ['access'],
          ) as unknown as AccessConfig,
        };
  const { access: nextAccess, ...validated } = validate(toValidate, { projectType: current.projectType, partial: true });
  // 2.2.8 (M26 `hozcm4w5`): one merge for every key — objects deeply (patching
  // `agent.conversationalLanguage` alone keeps `claudeUsePreset`, `skill.entry`
  // alone keeps the other exposure fields), arrays whole, the file's key order kept.
  const merged = mergeConfigPatch(
    current as unknown as Record<string, unknown>,
    validated as unknown as Record<string, unknown>,
  ) as unknown as Partial<Config>;
  if (nextAccess !== undefined) merged.access = nextAccess;
  // 2.1.169 (M01 `nai0sy86`): `roots` replaces the file's array whole and is
  // written in the file's shape — `builtin` on `pages` entries only.
  if (merged.roots) merged.roots = merged.roots.map(serializeRoot);
  for (const key of remove) delete merged[key];
  // 2.1.77 (M26 `hozcm4w5`): a key of a capability the project lacks stays in
  // the file untouched — its value is copied back from the file as written,
  // never through the normalizer (which skipped it) nor from the patch.
  const raw = readRawFile(cwd);
  for (const segs of inactivePathsOf(raw)) {
    if (!hasRawPath(raw, segs)) continue;
    let cur = merged as Record<string, unknown>;
    for (const seg of segs.slice(0, -1)) {
      const next = cur[seg];
      cur[seg] = next !== null && typeof next === 'object' && !Array.isArray(next) ? { ...(next as object) } : {};
      cur = cur[seg] as Record<string, unknown>;
    }
    cur[segs[segs.length - 1]!] = structuredClone(getRawPath(raw, segs));
  }
  // 2.2.26 (M26 `hozcm4w5`; deviation recorded for brief 2-2-20-to-2-2-26): a
  // leftover `entities` (the removed type whitelist) is a key without a
  // registry row — never read, never taken from a patch, and a save leaves it
  // in the file as written.
  if (isPlainObject(raw) && Object.prototype.hasOwnProperty.call(raw, 'entities')) {
    setOwn(merged as Record<string, unknown>, 'entities', structuredClone(raw.entities));
  }
  // 2.2.47 (M26 `hozcm4w5`): the write stamps the lowest version whose reader
  // understands the whole content as it will be written — 7 while some
  // `commands` entry has non-empty `params` (an inactive `commands` copied back
  // above included), otherwise 6 (also after the last `params` is removed).
  // The pending-migration cases below keep the file's own version.
  if (merged.$schemaVersion != null) merged.$schemaVersion = contentSchemaVersion(merged);
  // 2.1.117: a write before the activation's step `4 → 5` keeps the file's own
  // version while it still holds `implementation.checks` — stamping 5 there
  // would make the activation skip the move and strand the checks.
  if (pendingV5Move(raw) && isPlainObject(raw) && typeof raw.$schemaVersion === 'number') {
    merged.$schemaVersion = raw.$schemaVersion;
  }
  // 2.2.8: likewise before the step `5 → 6` — a file still holding
  // `code.specProjects` / `skill.uses` / `skill.contextTypes` keeps its version
  // and those keys (copied back as written), so the activation's step still
  // moves them into `access` instead of losing them.
  if (pendingV6Move(raw) && isPlainObject(raw)) {
    if (typeof raw.$schemaVersion === 'number') merged.$schemaVersion = raw.$schemaVersion;
    else delete (merged as Record<string, unknown>).$schemaVersion;
    for (const segs of V6_REMOVED_PATHS) {
      if (!hasRawPath(raw, segs)) continue;
      const [parent, leaf] = segs as [string, string];
      const m = merged as Record<string, unknown>;
      const branch: Record<string, unknown> = {};
      if (isPlainObject(m[parent])) for (const [k, v] of Object.entries(m[parent] as object)) setOwn(branch, k, v);
      setOwn(branch, leaf, structuredClone(getRawPath(raw, segs)));
      setOwn(m, parent, branch);
    }
  }
  const ordered = inFileOrder(merged, raw) as Record<string, unknown>;
  // 2.2.8 (brief §2.3): `access` new to the file sits right before `onboardingCompleted`.
  if (isPlainObject(raw) && !('access' in raw) && Object.prototype.hasOwnProperty.call(ordered, 'access')) {
    const value = ordered.access;
    delete ordered.access;
    setOwnBefore(ordered, 'access', value, 'onboardingCompleted');
  }
  atomicWrite(file, JSON.stringify(ordered, null, 2) + '\n');
  // Return the NORMALIZED view of what was just persisted — callers read
  // `updated.agent.claudeUsePreset` & co. directly (no `??` at the point of use).
  return normalizeConfig(merged, defaults(cwd));
}

/**
 * Resolves a `config.json` directory field (a root's `dir`; the system roots'
 * fixed `.claude4spec/<kind>` dirs go through it too) to an absolute path, guarding against an
 * absolute value or one that escapes `cwd` via `..`. Extracted from the
 * pattern duplicated 3x in `workspace/project-context.ts`'s `buildInner` —
 * also used by M22's `buildExternalSkillContext` to derive the abs-path
 * fallbacks baked into externally-copied SKILL.md files.
 */
export function resolveDirAbs(cwd: string, dir: string, fieldName: string): string {
  if (path.isAbsolute(dir)) {
    throw new Error(`config.json: ${fieldName} must be relative to cwd, got: ${dir}`);
  }
  const abs = path.resolve(cwd, dir);
  const rel = path.relative(cwd, abs);
  if (rel.startsWith('..') || path.isAbsolute(rel)) {
    throw new Error(`config.json: ${fieldName} must not escape project root, got: ${dir}`);
  }
  return abs;
}

/**
 * M24: the syntactic rule for a remote claude4spec-API base — parsable by
 * `new URL()` with an `http(s)://` scheme and no userinfo; reachability is
 * never probed. The rule of the `--remote-url` start flag, checked once at
 * the start.
 *
 * ASSUMPTION:dev-0802 — an address carrying userinfo (`https://user:pw@host`)
 * is refused: Node's fetch cannot send a request to such a URL, so it could
 * never reach the remote.
 */
export function isRemoteApiUrl(raw: string): boolean {
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    return false;
  }
  if (parsed.username !== '' || parsed.password !== '') return false;
  return parsed.protocol === 'http:' || parsed.protocol === 'https:';
}
