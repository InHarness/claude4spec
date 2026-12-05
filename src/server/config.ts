import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { type Root } from '../shared/types.js';
import type { ElementsMenuEntry } from '../shared/elements-menu.js';
import {
  RESERVED_WRITE_TARGETS,
  SYSTEM_ROOTS,
  isSystemRootId,
  namespacesOverlap,
  systemRootDir,
  type SystemRootKind,
} from '../shared/root-kinds.js';
import {
  IMPLEMENTATION_GATES,
  implementationChecksError,
  type ImplementationCheck,
  type ImplementationGates,
  type ImplementationSettings,
} from '../shared/implementations.js';
import {
  IMPLEMENTATION_MAX_ROUNDS_MAX as MAX_ROUNDS_MAX,
  IMPLEMENTATION_MAX_ROUNDS_MIN as MAX_ROUNDS_MIN,
  IMPLEMENTATION_SETTINGS_DEFAULTS as DEFAULT_IMPLEMENTATION_SETTINGS,
} from './implementations/implementation-settings-fields.js';
import {
  copyProjectCommands,
  moveChecksToCommands,
  projectCommandsError,
  type ProjectCommand,
} from '../shared/project-commands.js';

export interface Config {
  $schemaVersion: number;
  name: string;
  /**
   * 0.1.96 multiroot: ordered list of the USER roots (2.1.8: all of kind
   * `pages`, four fields each). Exactly one carries `builtin: true`. The system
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
  /**
   * Whitelist of active entity-plugin types (M13). Absent (undefined) =
   * all registered plugins are active — backward compat with $schemaVersion: 1
   * projects. Empty array [] = no plugins active (markdown-only project).
   */
  entities?: string[];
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
  /**
   * M24: base URL of the remote claude4spec-API (dev/staging override).
   * `null`/absent = the hardcoded production constant in M24. Additive — no
   * `$schemaVersion` bump; projects from before M24 keep production behaviour.
   */
  remoteApiUrl?: string | null;
  // 2.1.55 (code-snippet `config-json-shape`): `remoteProjectId` left the file with
  // M25 (release push removed). A legacy key in an existing file is an unknown key
  // now — neither validated nor copied, so the next write drops it.
  /**
   * M28: optional Git Sync toggles. Absent/missing ⇒ both `false` (opt-in,
   * forward-compatible with configs written before M28). Additive — no
   * `$schemaVersion` bump. Read per-action (hot-reload).
   */
  git?: GitSyncConfig;
  /**
   * 2.1.9 (M52 `wqvq1esb`): the project as a skill of its workspace — the
   * exposure fields (`name`, `description`, `entry`, `contextTypes`; 2.1.77:
   * active only with the type's `skill-exposure`) and the attachments of other
   * projects' skills (`uses`). Additive — no `$schemaVersion` bump.
   * Read through {@link normalizeSkillConfig}, never field by field with `??`.
   */
  skill?: SkillConfig;
  /**
   * 2.1.93 (M64 `55smxc9f`): the code project's keys — `code.specProjects`,
   * the ordered list of the workspace projects whose briefs this code project
   * implements. Active only with the `code-root` capability. Additive — no
   * `$schemaVersion` bump. Read through {@link normalizeCodeConfig}.
   */
  code?: CodeConfig;
  /**
   * 2.1.103 (M65 `8chskqxk`): the defaults of a NEW brief implementation —
   * `implementation.gates`, `.review`, `.maxRounds`. Read only when an
   * implementation is founded and copied into its file; active only with the
   * `code-write` capability. Additive — no `$schemaVersion` bump. Read through
   * {@link normalizeImplementationConfig}.
   */
  implementation?: ImplementationConfig;
  /**
   * 2.1.113 (M63 `ks6yu53l`): the defaults of a NEW run of the workflow
   * `plan-execution` — `planExecution.review`, `.maxRounds`. Read only when a
   * run is founded and copied into its file; active only with the `pages`
   * capability. Additive — no `$schemaVersion` bump.
   */
  planExecution?: PlanExecutionConfig;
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
}

/**
 * 2.1.117 (M68 `v38b9gxj`): the single place the `commands` default is applied —
 * absent ⇒ `[]`. A copy, in file order, with exactly the four fields of a command.
 */
export function normalizeCommandsConfig(c: Pick<Config, 'commands'>): ProjectCommand[] {
  return copyProjectCommands(c.commands ?? []);
}

/** 2.1.113 (M63) — `planExecution.*` as the file holds it; every key optional. */
export interface PlanExecutionConfig {
  review?: boolean;
  maxRounds?: number;
}

/** 2.1.103 (M65) — `implementation.*` as the file holds it; every key optional. */
export interface ImplementationConfig {
  gates?: ImplementationGates;
  review?: boolean;
  maxRounds?: number;
  /**
   * 2.1.109 (M65 `8chskqxk`, `ao0op0lo`): the commands the loop runs from the
   * code root after the builder's step. Hand-edited only — not writable through
   * the API; validated whole when the file is read.
   */
  checks?: ImplementationCheck[];
}

/**
 * 2.1.103 (M65) — `implementation.*` with every default applied; 2.1.109 adds
 * `checks` (default `[]` — no check, the loop behaves as without checks).
 */
export type NormalizedImplementationConfig = ImplementationSettings & { checks: ImplementationCheck[] };

/**
 * 2.1.103 (M65 `8chskqxk`): the single place the `implementation.*` defaults
 * are applied — `gates` `none`, `review` `true`, `maxRounds` `3`. The result is
 * what a new implementation copies into its `settings`.
 */
export function normalizeImplementationConfig(c: Pick<Config, 'implementation'>): NormalizedImplementationConfig {
  const k = c.implementation ?? {};
  return {
    gates: k.gates ?? DEFAULT_IMPLEMENTATION_SETTINGS.gates,
    review: k.review ?? DEFAULT_IMPLEMENTATION_SETTINGS.review,
    // A hand-edited file may carry an integer outside MAX_ROUNDS_MIN..MAX_ROUNDS_MAX
    // (`validate` checks only the type): it falls back to the default, so a new
    // implementation never writes a `settings.maxRounds` its parser refuses.
    maxRounds:
      k.maxRounds !== undefined && k.maxRounds >= MAX_ROUNDS_MIN && k.maxRounds <= MAX_ROUNDS_MAX
        ? k.maxRounds
        : DEFAULT_IMPLEMENTATION_SETTINGS.maxRounds,
    // A copy, in file order, with exactly the three fields of a check.
    checks: (k.checks ?? []).map((c) => ({ name: c.name, run: c.run, timeoutSeconds: c.timeoutSeconds })),
  };
}

/** 2.1.93 (M64) — `code.*` as the file holds it; every key optional. */
export interface CodeConfig {
  /** Project ids of the same workspace, in file order; absent ⇒ `[]`. */
  specProjects?: string[];
}

/** 2.1.93 (M64) — `code.*` with every default applied. */
export interface NormalizedCodeConfig {
  specProjects: string[];
}

/**
 * 2.1.93 (M64 `55smxc9f`): the single place the `code.*` defaults are applied —
 * `code.specProjects` absent ⇒ `[]`. The list is returned as the file holds it
 * (order, duplicates and the current project's id included): an entry outside
 * the workspace, without briefs, duplicated or equal to the current project's
 * id is no validation error; the read (`listCodeSpecProjects`) handles them.
 */
export function normalizeCodeConfig(c: Pick<Config, 'code'>): NormalizedCodeConfig {
  const list = c.code?.specProjects;
  return { specProjects: Array.isArray(list) ? list.filter((e): e is string => typeof e === 'string') : [] };
}

/** 2.1.9 (M52) — `skill.*` as the file holds it; every key optional. */
export interface SkillConfig {
  /** The skill's address in the workspace (kebab-case); absent ⇒ no listing entry. */
  name?: string | null;
  description?: string | null;
  /** Path of a page of the base root; absent ⇒ {@link DEFAULT_SKILL_ENTRY}. */
  entry?: string | null;
  /** Absent ⇒ all four context types. */
  contextTypes?: string[];
  /** Names (`skill.name`) of exposed projects this project attaches. */
  uses?: string[];
}

/** 2.1.9 (M52) — `skill.*` with every default applied. */
export interface NormalizedSkillConfig {
  name: string | null;
  description: string | null;
  entry: string;
  /** `undefined` ⇒ every value of the project context-type registry (2.1.88, M52 `wqvq1esb`; the same convention as `SkillMetadata.contextTypes`). */
  contextTypes: string[] | undefined;
  uses: string[];
}

/** The default of `skill.entry`: the index page of the base root (M52 `wqvq1esb`). */
export const DEFAULT_SKILL_ENTRY = 'index.md';

/**
 * The single place the `skill.*` defaults are applied (no name/description,
 * entry = the base root's index page, all four context types, no attachments).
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
    contextTypes: Array.isArray(s.contextTypes) ? [...s.contextTypes] : undefined,
    uses: Array.isArray(s.uses) ? s.uses.filter((u): u is string => typeof u === 'string' && u.trim() !== '').map((u) => u.trim()) : [],
  };
}

export interface GitSyncConfig {
  /**
   * @deprecated 2.1.111 (M28 `vlxf9jw8`): the retired master switch. A
   * `config.json` carrying `git.enabled` loads without an error (whatever its
   * value), the key has no effect, a warning is logged and the file is not
   * rewritten. `readConfig` NEVER populates this field — the gate of every git
   * operation is the detected repository (`GitService.detect()`), not a switch.
   * Kept on the type only so consumers not yet migrated off it still compile;
   * it always reads `undefined`.
   */
  enabled?: boolean;
  /**
   * 2.1.55 (M28 dj6r1sam): when on (and a repository is detected), creating a release
   * best-effort `git push`es the branch its release commit landed on. Renamed
   * from `syncPushOnPush` WITHOUT a migration: a legacy `syncPushOnPush` in
   * `config.json` is an unknown key — ignored on read, dropped by the next write.
   */
  syncPushOnRelease?: boolean;
  /**
   * 0.1.125: where a release commit lands. Absent/missing ⇒
   * `{ mode: 'current', branch: null, template: null, base: null }` (prior
   * behavior — commit on current HEAD). Additive — no `$schemaVersion` bump.
   */
  commitTarget?: GitCommitTargetConfig;
  /**
   * 0.1.125: after a `named`/`new` commit-target commit succeeds, switch
   * HEAD/working tree to the target branch. Absent/missing ⇒ `false`. Has no
   * effect when `commitTarget.mode === 'current'`.
   */
  switchAfterRelease?: boolean;
}

/**
 * 0.1.125: `config.git.commitTarget` — see `GitSyncConfig.commitTarget`.
 * Conditional-required fields (`branch` for `named`, `template` for `new`)
 * are typed loosely here (`string | null`) — semantic "non-empty when this
 * mode is active" validation lives in the PATCH /api/config route, not here
 * (this shape must also tolerate a config.json where the inactive mode's
 * field was never set, e.g. `mode: 'current'` with `branch: null`).
 */
export interface GitCommitTargetConfig {
  mode?: 'current' | 'named' | 'new';
  /** Used only when `mode === 'named'`. */
  branch?: string | null;
  /** Used only when `mode === 'new'`. Supports `{release_slug}`/`{release_name}`/`{date}`. */
  template?: string | null;
  /** Used only when `mode === 'new'`. `null` = auto-detect via `resolveDefaultBranch()`. */
  base?: string | null;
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
  // It is a per-user secret (precedent: `remote_session.access_token`) kept in the
  // gitignored `agent_credential` table (M05), encrypted at-rest — never in this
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

export interface NormalizedGitCommitTargetConfig {
  mode: 'current' | 'named' | 'new';
  branch: string | null;
  template: string | null;
  base: string | null;
}

export interface NormalizedGitSyncConfig {
  syncPushOnRelease: boolean;
  commitTarget: NormalizedGitCommitTargetConfig;
  switchAfterRelease: boolean;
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
 * `config.git.syncPushOnRelease` / `config.agent.claudeUsePreset` directly — never
 * `?? false` / `?? true` at the point of use. Applying those defaults is the
 * job of exactly one function ({@link normalizeConfig}); `defaults()` remains
 * the only source of the VALUES.
 *
 * `entities` is deliberately NOT part of the guarantee: `undefined` carries
 * meaning there ("all registered entity types active", see
 * plugin-host/types.ts) and is not interchangeable with `[]` ("no types").
 * Normalizing it would destroy that three-valued semantic — as it would for any
 * future field whose absent state is not equivalent to a default.
 *
 * Assignable to `Config`, so every consumer typed against `Config` keeps
 * compiling; only consumers that WANT the guarantee widen their param type to
 * `NormalizedConfig` and drop their `??`.
 */
export type NormalizedConfig = Config & {
  projectType: string;
  agent: NormalizedAgentConfig;
  git: NormalizedGitSyncConfig;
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
 */
export const CURRENT_SCHEMA_VERSION = 5;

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
  const found = roots.find((r) => r.builtin);
  if (!found) throw new Error('config.json: no root carries builtin: true');
  return found;
}

export function builtinPagesRoot(dir: string = 'pages'): Root {
  return { id: 'pages', name: 'Pages', dir, builtin: true };
}

/**
 * The single source of DEFAULT VALUES — including the nested branches
 * (`agent`/`git`/`consistency`), which before 0.2.8 had no defaults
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
    // M28/0.1.125: commits land on HEAD. 2.1.111: no master switch — the gate
    // of the git layer is the detected repository.
    git: {
      syncPushOnRelease: false,
      commitTarget: { mode: 'current', branch: null, template: null, base: null },
      switchAfterRelease: false,
    },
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
    $schemaVersion: CURRENT_SCHEMA_VERSION,
    name: path.basename(cwd),
    roots: [builtinPagesRoot()],
    writingStyle: null,
    // 0.1.51: brak dyrektywy jezykowej dla tresci spec (dotychczasowe zachowanie).
    language: null,
    // Forward compat: brak pola w istniejacym configu = projekt sprzed M16,
    // traktowany jako ukonczony onboarding (zaden retroaktywny redirect).
    // Swiezy bootstrap nadpisuje to na false w loadOrCreateConfig.
    onboardingCompleted: true,
    // M24: null = use the hardcoded production remote in M24.
    remoteApiUrl: null,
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
 *   `writingStyle` (no style), `remoteApiUrl` (default remote) and
 *   `commitTarget.branch`; substituting a default there would erase a
 *   deliberate choice;
 * - array in `loaded` → **replaces** the base array wholesale (`roots`,
 *   `agent.allowedPaths`, `agent.disallowedPaths`) — never element-wise;
 * - plain object in `loaded` → recursive merge (`agent`, `git`,
 *   `git.commitTarget`, `consistency`).
 */
export function normalizeConfig(loaded: Partial<Config>, base: NormalizedConfig): NormalizedConfig {
  const out = deepMerge(base as unknown as Record<string, unknown>, loaded as Record<string, unknown>, 0) as unknown as NormalizedConfig;
  return withChecksFromCommands(loaded, out);
}

/**
 * 2.1.117 (M68 `v38b9gxj`, file v5): the step `4 → 5` moved
 * `implementation.checks` into `commands` (`kind: check`), and the brief
 * implementation still reads its checks from the `implementation.checks` key
 * (its `Checki` key, copied into a new run's `settings`). So that the move
 * loses no check, a file without `implementation.checks` answers that key, in
 * the normalized view only, with its `check` commands — `name` = `id`, the same
 * `run` and `timeoutSeconds`, in file order. Never written to the file; skipped
 * where the key is inactive (a project without `code-write`) and where the file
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
 * (`git`, `agent`) and one level below it (`git.commitTarget`). Deeper than
 * that, values replace wholesale.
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
 * 2.1.8 (D4): overlap of NAMESPACES, not of directories. A root's namespace is
 * the files under its `dir`, excluding every subtree passing through a
 * dot-segment. The collision set is the namespace of every registry root — user
 * and system — plus `.claude4spec/plugins`. Only pairs involving a USER root are
 * checked (the system roots are fixed and disjoint by construction).
 *
 * Consequences: a user root at `.` passes (it does not reach `.claude4spec/`,
 * and neither does CLI `--pages .`); a root at or under `.claude4spec/plans` is
 * refused; `.claude/skills` is not in the set (it is a lazy skill reader).
 *
 * Returns hard `errors` (→ 400 on PATCH, boot throw).
 */
export function validateRootDirs(roots: readonly Root[]): { errors: string[] } {
  const errors: string[] = [];
  const others: Array<{ id: string; dir: string }> = [
    ...SYSTEM_ROOTS.map((r) => ({ id: r.id, dir: r.dir })),
    ...RESERVED_WRITE_TARGETS.map((d) => ({ id: d, dir: d })),
  ];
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
  } = {},
): Root[] {
  if (!Array.isArray(raw)) throw typeError('roots', 'Root[]', raw);
  const roots = raw.map((r, i) => validateRoot(r, i));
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
    if (isSystemRootId(root.id)) {
      throw new Error(
        `config.json: root id '${root.id}' is reserved for a system root (${SYSTEM_ROOTS.map((r) => r.id).join(', ')})`,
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
  // Rule 5 — the base root is present and unambiguous. Zero entries would leave
  // the project with no space for the welcome page, module pages or `@`-links to
  // land in; two would make "the base root" a question with two answers, and
  // every consumer that asks it would get a different one depending on array
  // order.
  const builtins = roots.filter((x) => x.builtin);
  if (builtins.length !== 1) {
    throw new Error(
      `config.json: exactly one root must have builtin: true (found ${builtins.length}) — the base root is recognised by that flag, not by its id`,
    );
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
  // 2.1.8: exactly four fields. Anything else on the entry (the pre-2.1.8
  // `releasable`/`sectionIndexed`/`referenceValidated`/`linkTargets`/`sidebar`/
  // `briefTarget`, or any other key) is an unknown field: ignored, no effect.
  // Nothing is defaulted — an entry is complete or invalid.
  return { id, name, dir, builtin: bool('builtin') };
}

function validate(raw: unknown): Partial<Config> {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error(`config.json: expected JSON object at root, got ${Array.isArray(raw) ? 'array' : raw === null ? 'null' : typeof raw}`);
  }
  const r = raw as Record<string, unknown>;
  const out: Partial<Config> = {};

  if ('$schemaVersion' in r) {
    if (typeof r.$schemaVersion !== 'number') throw typeError('$schemaVersion', 'number', r.$schemaVersion);
    if (r.$schemaVersion > CURRENT_SCHEMA_VERSION) {
      throw new Error(`config.json: schema version ${r.$schemaVersion} not supported by this claude4spec version`);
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
    out.roots = parseRootsArray(r.roots, { reservedIds: 'warn', idShape: 'warn' });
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
  if ('entities' in r) {
    if (!Array.isArray(r.entities)) throw typeError('entities', 'string[]', r.entities);
    if (!r.entities.every((e) => typeof e === 'string')) {
      throw new Error("config.json: field 'entities' expected string[], got non-string element");
    }
    out.entities = r.entities as string[];
  }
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
  if ('remoteApiUrl' in r) {
    if (r.remoteApiUrl !== null && typeof r.remoteApiUrl !== 'string') {
      throw typeError('remoteApiUrl', 'string | null', r.remoteApiUrl);
    }
    // Syntactic-only check here (sync): parsable via `new URL()` + an `http(s)://`
    // scheme. Reachability is NOT probed at boot (0.1.65) — the client bootstrap is
    // cold; an unreachable-but-syntactically-valid host lets the process start, and
    // the reachability error surfaces only at the first remote action (today: the
    // M24 login) as a graceful per-action failure.
    if (typeof r.remoteApiUrl === 'string' && r.remoteApiUrl.trim() !== '' && !isRemoteApiUrl(r.remoteApiUrl)) {
      throw new Error(`config.json: field 'remoteApiUrl': invalid URL`);
    }
    out.remoteApiUrl = r.remoteApiUrl;
  }
  if ('git' in r) {
    const g = r.git;
    if (g === null || typeof g !== 'object' || Array.isArray(g)) {
      throw typeError('git', 'object', g);
    }
    const git: GitSyncConfig = {};
    const gr = g as Record<string, unknown>;
    // 2.1.111 (M28 `vlxf9jw8`): `enabled` — the retired master switch — is
    // ignored whatever its value: never an error, never copied into `git`
    // (`readValidatedFile` logs the warning; the file is not rewritten).
    // 0.1.124: `syncCommitOnRelease` is no longer a field — it is not copied
    // into `git` here, and not an error either.
    // 2.1.55: `syncPushOnPush` was renamed to `syncPushOnRelease` with no
    // migration — the old key is not copied, so it is an unknown key.
    if ('syncPushOnRelease' in gr) {
      if (typeof gr.syncPushOnRelease !== 'boolean') {
        throw typeError('git.syncPushOnRelease', 'boolean', gr.syncPushOnRelease);
      }
      git.syncPushOnRelease = gr.syncPushOnRelease;
    }
    // 0.1.125: shape-only validation — semantic checks (non-empty branch/template
    // for the active mode, ref-format) live in the PATCH /api/config route, since
    // this function is also reused by readConfig() on every boot, which must
    // tolerate a config.json where the inactive mode's field was never set.
    if ('commitTarget' in gr) {
      const ct = gr.commitTarget;
      if (ct === null || typeof ct !== 'object' || Array.isArray(ct)) {
        throw typeError('git.commitTarget', 'object', ct);
      }
      const ctr = ct as Record<string, unknown>;
      const commitTarget: GitCommitTargetConfig = {};
      if ('mode' in ctr) {
        if (ctr.mode !== 'current' && ctr.mode !== 'named' && ctr.mode !== 'new') {
          throw typeError('git.commitTarget.mode', "'current' | 'named' | 'new'", ctr.mode);
        }
        commitTarget.mode = ctr.mode;
      }
      for (const field of ['branch', 'template', 'base'] as const) {
        if (field in ctr) {
          const v = ctr[field];
          if (v !== null && typeof v !== 'string') {
            throw typeError(`git.commitTarget.${field}`, 'string | null', v);
          }
          commitTarget[field] = v;
        }
      }
      git.commitTarget = commitTarget;
    }
    if ('switchAfterRelease' in gr) {
      if (typeof gr.switchAfterRelease !== 'boolean') {
        throw typeError('git.switchAfterRelease', 'boolean', gr.switchAfterRelease);
      }
      git.switchAfterRelease = gr.switchAfterRelease;
    }
    out.git = git;
  }
  // 2.1.21 (M26 `vm9rajvn`): `plugins` is no longer a key of the file — plugins
  // have no reserved settings namespace. A legacy `plugins` key is an unknown key
  // now: neither validated nor copied (forward compat — ignored, not an error).
  // 2.1.9 (M52): `skill.*` — shape only here (this also runs on every boot);
  // the semantic rules (kebab-case name, a non-empty description, an existing entry
  // page, the context-type enumeration) belong to the field declarations, which
  // the PATCH route applies. A dangling `uses` entry is never a validation error.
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
    for (const field of ['contextTypes', 'uses'] as const) {
      if (field in kr) {
        if (!Array.isArray(kr[field])) throw typeError(`skill.${field}`, 'string[]', kr[field]);
        if (!(kr[field] as unknown[]).every((e) => typeof e === 'string')) {
          throw new Error(`config.json: field 'skill.${field}' expected string[], got non-string element`);
        }
        skill[field] = kr[field] as string[];
      }
    }
    out.skill = skill;
  }
  // 2.1.93 (M64 `55smxc9f`): `code.*` — shape only (string[]); no entry of
  // `specProjects` is a validation error by its value.
  if ('code' in r) {
    const k = r.code;
    if (k === null || typeof k !== 'object' || Array.isArray(k)) throw typeError('code', 'object', k);
    const kr = k as Record<string, unknown>;
    const code: CodeConfig = {};
    if ('specProjects' in kr) {
      if (!Array.isArray(kr.specProjects)) throw typeError('code.specProjects', 'string[]', kr.specProjects);
      if (!(kr.specProjects as unknown[]).every((e) => typeof e === 'string')) {
        throw new Error(`config.json: field 'code.specProjects' expected string[], got non-string element`);
      }
      code.specProjects = kr.specProjects as string[];
    }
    out.code = code;
  }
  // 2.1.103 (M65 `8chskqxk`): `implementation.*` — the type of each key (the
  // `gates` enum included); the `maxRounds` range is the field rule, applied on save.
  if ('implementation' in r) {
    const k = r.implementation;
    if (k === null || typeof k !== 'object' || Array.isArray(k)) throw typeError('implementation', 'object', k);
    const kr = k as Record<string, unknown>;
    const implementation: ImplementationConfig = {};
    if ('gates' in kr) {
      if (typeof kr.gates !== 'string' || !(IMPLEMENTATION_GATES as readonly string[]).includes(kr.gates)) {
        throw new Error(
          `config.json: field 'implementation.gates' expected ${IMPLEMENTATION_GATES.map((g) => `'${g}'`).join(' | ')}, got ${JSON.stringify(kr.gates)}`,
        );
      }
      implementation.gates = kr.gates as ImplementationGates;
    }
    if ('review' in kr) {
      if (typeof kr.review !== 'boolean') throw typeError('implementation.review', 'boolean', kr.review);
      implementation.review = kr.review;
    }
    if ('maxRounds' in kr) {
      if (!Number.isInteger(kr.maxRounds)) throw typeError('implementation.maxRounds', 'integer', kr.maxRounds);
      implementation.maxRounds = kr.maxRounds as number;
    }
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
  // 2.1.113 (M63 `ks6yu53l`): `planExecution.*` — the type of each key; the
  // `maxRounds` range is the field rule, applied on save.
  if ('planExecution' in r) {
    const k = r.planExecution;
    if (k === null || typeof k !== 'object' || Array.isArray(k)) throw typeError('planExecution', 'object', k);
    const kr = k as Record<string, unknown>;
    const planExecution: PlanExecutionConfig = {};
    if ('review' in kr) {
      if (typeof kr.review !== 'boolean') throw typeError('planExecution.review', 'boolean', kr.review);
      planExecution.review = kr.review;
    }
    if ('maxRounds' in kr) {
      if (!Number.isInteger(kr.maxRounds)) throw typeError('planExecution.maxRounds', 'integer', kr.maxRounds);
      planExecution.maxRounds = kr.maxRounds as number;
    }
    out.planExecution = planExecution;
  }
  // 2.1.117 (M68 `v38b9gxj`): `commands` is hand-edited only, so its whole rule
  // (shape, unique kebab-case `id`, the `kind` enum, non-empty `run`,
  // `timeoutSeconds` 1..3600) is applied here, on read: a command is never
  // silently dropped or run with a value outside its rule.
  if ('commands' in r) {
    const error = projectCommandsError(r.commands);
    if (error) throw new Error(`config.json: field ${error}`);
    out.commands = copyProjectCommands(r.commands as ProjectCommand[]);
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

/** `cwd`s already warned about a legacy `git.enabled` — `readConfig` runs per agent turn. */
const WARNED_LEGACY_GIT_ENABLED = new Set<string>();

/**
 * 2.1.111 (M28 `vlxf9jw8`): the only trace a legacy `git.enabled` leaves — a
 * log warning, once per project directory. The key has no effect and the file
 * is not rewritten.
 */
function warnLegacyGitEnabled(cwd: string, raw: Record<string, unknown>): void {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return;
  const git = raw.git;
  if (git === null || typeof git !== 'object' || Array.isArray(git) || !('enabled' in git)) return;
  if (WARNED_LEGACY_GIT_ENABLED.has(cwd)) return;
  WARNED_LEGACY_GIT_ENABLED.add(cwd);
  console.warn(
    `[config] ${cwd}: 'git.enabled' is no longer read — git sync has no switch; every git operation runs when a repository is detected`,
  );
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
  warnLegacyGitEnabled(cwd, parsed as Record<string, unknown>);
  // Auto-bump older schemas in memory (v1→v2: `entities` undefined = all
  // plugins active; v2→v3: stale port/mode ignored; v3→v4: legacy pagesDir →
  // pages root; v4→5: `implementation.checks` → `commands`). Physical rewrite
  // happens in migrateConfigToV3/V4/V5 (activation hook) or on the next PATCH
  // /api/config.
  if (loaded.$schemaVersion != null && loaded.$schemaVersion < CURRENT_SCHEMA_VERSION) {
    loaded.$schemaVersion = CURRENT_SCHEMA_VERSION;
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
 * type's set has no `pages`) leaves `roots[]` out of the fresh file.
 */
export function loadOrCreateConfig(
  cwd: string,
  projectType: string = DEFAULT_PROJECT_TYPE,
  opts: { pages?: boolean } = {},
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
    const { roots: _baseRoot, writingStyle: _style, ...withoutRoots } = full;
    void _baseRoot;
    void _style;
    const seed = opts.pages === false ? withoutRoots : full;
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
    const { errors } = validateRootDirs(roots);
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
  if (typeof raw.$schemaVersion === 'number' && raw.$schemaVersion >= CURRENT_SCHEMA_VERSION) {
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
 * migrations (v4, then v3, then v5 — the activation's order) rewrite `config.json`?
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
  if (!v4 && !v3 && !v5) return false;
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
  const validated = validate(partial);
  const merged: Partial<Config> = { ...current, ...validated };
  // M28: deep-merge the `git` object so toggling one flag preserves the other
  // (shallow spread would replace the whole object and drop the untouched flag).
  if (validated.git) {
    merged.git = { ...current.git, ...validated.git };
    // 0.1.125: one level deeper for `commitTarget`, so patching e.g. just `mode` preserves the
    // previously-saved `branch`/`template`/`base`.
    if (validated.git.commitTarget) {
      merged.git.commitTarget = { ...current.git?.commitTarget, ...validated.git.commitTarget };
    }
  }
  // 0.1.51: same deep-merge precedent for `agent` — patching `conversationalLanguage`
  // alone must preserve `claudeUsePreset` (and vice versa).
  if (validated.agent) {
    merged.agent = { ...current.agent, ...validated.agent };
  }
  // 2.1.9 (M52): the same deep-merge for `skill` — saving `uses` alone keeps the
  // exposure fields, and the reverse.
  if (validated.skill) {
    merged.skill = { ...current.skill, ...validated.skill };
  }
  // 2.1.93 (M64): the same deep-merge for `code`.
  if (validated.code) {
    merged.code = { ...current.code, ...validated.code };
  }
  // 2.1.103 (M65): the same deep-merge for `implementation`.
  if (validated.implementation) {
    merged.implementation = { ...current.implementation, ...validated.implementation };
  }
  // 2.1.113 (M63): the same deep-merge for `planExecution`.
  if (validated.planExecution) {
    merged.planExecution = { ...current.planExecution, ...validated.planExecution };
  }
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
  // 2.1.117: a write before the activation's step `4 → 5` keeps the file's own
  // version while it still holds `implementation.checks` — stamping 5 there
  // would make the activation skip the move and strand the checks.
  if (pendingV5Move(raw) && isPlainObject(raw) && typeof raw.$schemaVersion === 'number') {
    merged.$schemaVersion = raw.$schemaVersion;
  }
  atomicWrite(file, JSON.stringify(merged, null, 2) + '\n');
  // Return the NORMALIZED view of what was just persisted — callers read
  // `updated.git.syncPushOnRelease` & co. directly (no `??` at the point of use).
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
 * never probed. One rule for `config.remoteApiUrl` and the `--remote-url`
 * start flag.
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
