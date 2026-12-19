/**
 * M52 — the projects of a workspace exposed as a skill, and the CONNECTIONS of a
 * consumer to them (2.2.8: M52 `ybbal0vf`, `9j9cxrsr`, `gx7f584v`, `rkbsi6ky`;
 * M77 `tz2eshcu`, `q7663nq1`, `sk51nzdg`, `9tul0ejb`).
 *
 * A provider is a project whose TYPE has the capability `skill-exposure` (read
 * from the type copy in the workspace record, never by opening the provider),
 * with a `skill.name` and a `skill.description`. A consumer is CONNECTED to a
 * provider when the `skills:read` cell toward the provider's project id passes
 * the access evaluation (M77 `sk51nzdg`, `access/evaluate.ts`): the cell has
 * mode `pick` in every type, so the consumer's `access` entry for that id — or
 * a `"*"` entry, which changes the effective mode toward every target — turns
 * it on. The key of a connection is the provider's project id: it survives the
 * provider's directory moving and its `skill.name` changing (the name is the
 * skill's slug, never the connection's address — a changed name gives a new
 * slug, no redirect).
 *
 * The consumer's own project is never a provider of its own registry (an entry
 * toward oneself is refused at write with 400, M77 `m5rt1n64`; a hand-written
 * one is ignored here). Connections are not transitive: only the consumer's
 * own `access` is read. An entry that points at no provider — a project outside
 * the workspace, a type without `skill-exposure` or one the version does not
 * know, no `skill.name` or `skill.description` — is UNAVAILABLE: a warning,
 * never an error.
 *
 * The exposure of every project comes from the M31 project list through the one
 * sanctioned peer-config read (`workspace/peer-config.ts`) — this module never
 * opens a `config.json` itself.
 */

import type { ExposedProjectRow } from '../../shared/spec-skills.js';
import type { CellMode } from '../../shared/project-types.js';
import {
  ACCESS_ALL_TARGETS,
  DEFAULT_PROJECT_TYPE,
  SKILLS_PACKAGE,
  accessAllowCells,
  accessCovers,
  accessTargetsWith,
} from '../config.js';
import type { AccessConfig, AccessEntry, NormalizedSkillConfig } from '../config.js';
import { SKILL_EXPOSURE_SWITCH } from '../../shared/subjects.js';
import { hostProjectTypeRegistry } from '../project-types/registry.js';
import { readPeerSkillConfig } from '../workspace/peer-config.js';
import { evaluateAccess } from '../access/evaluate.js';

/** A project of the workspace as the M31 registry lists it (no other field is needed). */
export interface WorkspaceProjectRef {
  id: string;
  cwd: string;
  /** 2.1.77 (M31): the copy of the project's type in the workspace record; absent = `spec`. */
  projectType?: string;
}

/** What the provider read needs from the project-type registry. */
export interface ProjectTypeLookup {
  get(slug: string): { capabilities: { switches: readonly string[] } } | undefined;
}

/**
 * 2.1.77 — the scope of a provider's global-skill entry, from its type (the
 * one place this module reads a type: M52 `8zu57gsf`, M37 `r8sajsmk`):
 *
 *  - a type the registry does not know → `null`: the provider does not
 *    activate, so it brings no entry (a connection to it is unavailable);
 *  - a type without `skill-exposure` → `null`: the project is no provider
 *    (whether it is one is read from the capability, never from the type);
 *  - `writing-style` → `writing-style`: a selectable writing style;
 *  - any other providing type (`skill`) → `contextual`: a listing entry, never
 *    a position of `listSelectable()`.
 */
export function exposedScopeOf(
  projectType: string | undefined,
  types: ProjectTypeLookup = hostProjectTypeRegistry(),
): 'writing-style' | 'contextual' | null {
  const slug = projectType ?? DEFAULT_PROJECT_TYPE;
  const entry = types.get(slug);
  if (!entry || !entry.capabilities.switches.includes(SKILL_EXPOSURE_SWITCH)) return null;
  return slug === 'writing-style' ? 'writing-style' : 'contextual';
}

/** A project of the workspace that exposes itself as a skill, with a usable name. */
export interface ExposedProject {
  projectId: string;
  /** `skill.name` — the skill's slug (never the connection's address). */
  name: string;
  description: string | null;
  entry: string;
  /** 2.1.86: the provider's type slug, from the record's type copy (absent there = `spec`). */
  projectType: string;
  /** 2.1.77: from the provider's type (`writing-style` → `writing-style`, `skill` → `contextual`). */
  scope: 'writing-style' | 'contextual';
  /**
   * The context types the skill is listed in. 2.2.8 (M37 `ddj327uy`, M77
   * `9tul0ejb`): the carrier is the CONSUMER's attachment map — the context
   * types its `access` entry assigns to `skills:read`; `undefined` ⇒ the entry
   * has no map, so every value of the consumer's registry. A provider never
   * narrows it.
   */
  contextTypes: string[] | undefined;
}

/**
 * The exposure of a project, or `null` when it is no provider: its type does
 * not provide (see {@link exposedScopeOf}), or it has no `skill.name` or no
 * `skill.description`.
 */
export function exposureOf(
  projectId: string,
  skill: NormalizedSkillConfig | null,
  scope: 'writing-style' | 'contextual' | null,
  projectType: string = DEFAULT_PROJECT_TYPE,
): ExposedProject | null {
  if (!skill || scope === null || skill.name === null || skill.description === null) return null;
  return {
    projectId,
    name: skill.name,
    description: skill.description,
    entry: skill.entry,
    projectType,
    scope,
    contextTypes: undefined,
  };
}

/**
 * Every project of the workspace exposed as a skill — a type with
 * `skill-exposure` (from the record's type copy), a `skill.name` and a
 * `skill.description` — in the registry's order. A project whose type does not
 * provide is not read at all; an unreadable config exposes nothing. Read live:
 * a provider renaming or clearing its name is seen by the next call.
 */
export function listExposedProjects(
  projects: readonly WorkspaceProjectRef[],
  readSkill: (cwd: string) => NormalizedSkillConfig | null = readPeerSkillConfig,
  types?: ProjectTypeLookup,
): ExposedProject[] {
  const out: ExposedProject[] = [];
  for (const p of projects) {
    const scope = exposedScopeOf(p.projectType, types);
    if (scope === null) continue;
    const exposed = exposureOf(p.id, readSkill(p.cwd), scope, p.projectType ?? DEFAULT_PROJECT_TYPE);
    if (exposed) out.push(exposed);
  }
  return out;
}

// ── connections (2.2.8) ───────────────────────────────────────────────────────

/**
 * The consumer's side of a connection: its relation (`config.access`, read
 * per query) and its type's modes toward others (M77 `v11xnvt3`, level 1).
 */
export interface SkillConnectionRelation {
  readonly access: AccessConfig | undefined;
  readonly others: Readonly<Record<string, CellMode>>;
}

/**
 * The type mode of `skills:read` toward others — `pick` in every type (M52
 * `ybbal0vf`). The default of a caller that does not hand in its type's modes.
 */
export const SKILLS_READ_OTHERS: Readonly<Record<string, CellMode>> = { 'skills:read': 'pick' };

/**
 * Does `skills:read` toward `targetId` pass the access evaluation (levels 1 and
 * 2 — the type's mode and the relation, `"*"` included; there is no turn
 * here)? The consumer itself is never connected to itself.
 */
export function skillsReadPasses(consumerId: string, relation: SkillConnectionRelation, targetId: string): boolean {
  if (targetId === consumerId || targetId === ACCESS_ALL_TARGETS) return false;
  return evaluateAccess({
    source: { id: consumerId, capabilities: new Set<string>(), others: relation.others, access: relation.access },
    toward: { kind: 'others', projectId: targetId },
    subject: 'skills',
    action: 'read',
    row: null,
    modifiers: null,
    mode: 'call',
  }).pass;
}

const SKILLS_READ_MAP_KEYS = ['skills:read', 'skills:*', '*:read', '*:*'] as const;

/**
 * The attachment map of one entry for `skills:read`: `null` when the entry has
 * no map covering the cell, `undefined` for `"*"` (every value), else the list.
 */
function mapOf(entry: AccessEntry | undefined): string[] | undefined | null {
  const allow = entry?.allow;
  if (allow === undefined || allow === '*' || Array.isArray(allow) || typeof allow !== 'object') return null;
  for (const key of SKILLS_READ_MAP_KEYS) {
    if (!Object.prototype.hasOwnProperty.call(allow, key)) continue;
    const value = allow[key];
    return value === '*' ? undefined : Array.isArray(value) ? [...value] : undefined;
  }
  return null;
}

/**
 * The context types a connected provider is attached in (M77 `9tul0ejb`). The
 * target's own entry wins over `"*"` (as in `relationAdmits`): when its
 * `allow` covers `skills:read` it decides alone — its map, or `undefined`
 * (every value of the consumer's registry) when it allows the cell without a
 * map (a list or `"*"`). Only when the own entry is missing or does not allow
 * `skills:read` (e.g. deny-only) does the map of the `"*"` entry apply;
 * `undefined` when neither carries one. The map decides attachment only, never
 * access.
 */
export function attachmentContextTypes(access: AccessConfig | undefined, targetId: string): string[] | undefined {
  const rel = access ?? {};
  const has = (key: string) => Object.prototype.hasOwnProperty.call(rel, key);
  const ownEntry = targetId !== ACCESS_ALL_TARGETS && has(targetId) ? rel[targetId] : undefined;
  if (ownEntry !== undefined && accessCovers(accessAllowCells(ownEntry), 'skills', 'read')) {
    const own = mapOf(ownEntry);
    return own === null ? undefined : own;
  }
  const star = has(ACCESS_ALL_TARGETS) ? mapOf(rel[ACCESS_ALL_TARGETS]) : null;
  return star ?? undefined;
}

/** A connected entry that resolves to no provider. */
export interface UnavailableSkillConnection {
  projectId: string;
  /** The project's `skill.name` when it still has one (so its slug is known), else `null`. */
  name: string | null;
}

/** The consumer's connections, read for one query. */
export interface SkillConnections {
  /** The connected providers, in the relation's append order; `contextTypes` from the consumer's map. */
  connected: ExposedProject[];
  /** Concrete entries with `skills:read` whose target is no provider (warning, not error). */
  unavailable: UnavailableSkillConnection[];
  /** The other exposed projects of the workspace, toward which `skills:read` does not pass. */
  notConnected: ExposedProject[];
}

/**
 * The consumer's connections over the workspace (one read of its relation, one
 * of the project list, one config read per providing peer). A provider whose
 * `skills:read` passes is connected — by its own entry or by the `"*"` entry —
 * and ordered by the position of the entry that connects it (its own entry,
 * else `"*"`): within the rank `project-exposed` the earlier entry wins. The
 * consumer's own project is never a provider here.
 */
export function resolveSkillConnections(
  consumerId: string,
  relation: SkillConnectionRelation,
  projects: readonly WorkspaceProjectRef[],
  readSkill: (cwd: string) => NormalizedSkillConfig | null = readPeerSkillConfig,
  types?: ProjectTypeLookup,
): SkillConnections {
  const peers = projects.filter((p) => p.id !== consumerId);
  const exposed = listExposedProjects(peers, readSkill, types);
  const keys = Object.keys(relation.access ?? {});
  const starAt = keys.indexOf(ACCESS_ALL_TARGETS);
  const position = (id: string): number => {
    const own = keys.indexOf(id);
    if (own >= 0) return own;
    return starAt >= 0 ? starAt : keys.length;
  };

  const connected: Array<{ p: ExposedProject; at: number; order: number }> = [];
  const notConnected: ExposedProject[] = [];
  exposed.forEach((p, order) => {
    if (skillsReadPasses(consumerId, relation, p.projectId)) {
      connected.push({ p: { ...p, contextTypes: attachmentContextTypes(relation.access, p.projectId) }, at: position(p.projectId), order });
    } else {
      notConnected.push(p);
    }
  });
  connected.sort((a, b) => a.at - b.at || a.order - b.order);

  const providerIds = new Set(exposed.map((p) => p.projectId));
  const unavailable: UnavailableSkillConnection[] = [];
  for (const id of accessTargetsWith(relation.access, SKILLS_PACKAGE)) {
    if (id === consumerId || providerIds.has(id)) continue;
    if (!skillsReadPasses(consumerId, relation, id)) continue;
    const peer = peers.find((p) => p.id === id);
    let name: string | null = null;
    if (peer) {
      try {
        name = readSkill(peer.cwd)?.name ?? null;
      } catch {
        name = null;
      }
    }
    unavailable.push({ projectId: id, name });
  }
  return { connected: connected.map((c) => c.p), unavailable, notConnected };
}

/** What the rows of the `#skills` list are read from: the current project's relation and the workspace. */
export interface ExposedProjectRowsInput {
  /** The current project — it never has a row. */
  consumerId: string;
  /** The current project's relation (`config.access`), as committed. */
  access: AccessConfig | undefined;
  /** The workspace's projects as ONE registry read gives them. */
  projects: readonly WorkspaceProjectRef[];
  /** The sanctioned peer-config read (default: `readPeerSkillConfig`). */
  readSkill?: (cwd: string) => NormalizedSkillConfig | null;
  types?: ProjectTypeLookup;
  /**
   * Whether a project of the workspace is ready (M31 build state); absent =
   * every project is. A provider that is not ready is no `ok` row.
   */
  isReady?: (projectId: string) => boolean;
  /** Where an unavailable entry is reported (default: `console.warn`). */
  warn?: (message: string) => void;
}

/**
 * Operation `list_exposed_projects` (sheet `katalog-operacji-m52`, row 4; DTO
 * `exposed-project-row`, M52 `qtq9iusb`, `rkbsi6ky`), over the access relation
 * — never over names. One row per project id:
 *
 *  - every OTHER project of the workspace exposed as a skill (a type with
 *    `skill-exposure`, a `skill.name` and a `skill.description`) that is ready —
 *    `ok`, named by its `skill.name`, with its description and type;
 *  - every concrete `access` entry whose `allow` holds `skills:read` and whose
 *    target is no such provider (outside the workspace, not ready, without
 *    `skill-exposure`, without `skill.name` or `skill.description`) —
 *    `unavailable`, named by the target id, with no description and no type;
 *    each is logged as a warning, never an error.
 *
 * `projectId` is the key of the entry (the provider's id); `uses` says whether
 * the `allow` of the current project's entry toward it has `skills:read`. The
 * current project has no row. The attachment map is no field of the row: the
 * card reads it from the config's `access`. Sorted by name.
 */
export function listExposedProjectRows(input: ExposedProjectRowsInput): ExposedProjectRow[] {
  const { consumerId, access } = input;
  const isReady = input.isReady ?? (() => true);
  const warn = input.warn ?? ((message: string) => console.warn(message));
  const peers = input.projects.filter((p) => p.id !== consumerId);
  const providers = listExposedProjects(peers, input.readSkill ?? readPeerSkillConfig, input.types).filter((p) =>
    isReady(p.projectId),
  );
  const entries = new Set(accessTargetsWith(access, SKILLS_PACKAGE).filter((id) => id !== consumerId));

  const rows: ExposedProjectRow[] = providers.map((p) => ({
    name: p.name,
    ...(p.description !== null ? { description: p.description } : {}),
    projectId: p.projectId,
    projectType: p.projectType,
    uses: entries.has(p.projectId),
    status: 'ok',
  }));
  const providerIds = new Set(providers.map((p) => p.projectId));
  for (const id of entries) {
    if (providerIds.has(id)) continue;
    warn(`[skill] access entry "${id}" with skills:read: ${unavailableCause(id, peers, isReady)} — the entry is unavailable`);
    rows.push({ name: id, projectId: id, uses: true, status: 'unavailable' });
  }
  return rows.sort((a, b) => a.name.localeCompare(b.name));
}

/** Why an entry's target is no provider — for the warning only. */
function unavailableCause(id: string, peers: readonly WorkspaceProjectRef[], isReady: (projectId: string) => boolean): string {
  const peer = peers.find((p) => p.id === id);
  if (!peer) return 'the project is not in this workspace';
  if (!isReady(id)) return 'the project is not ready';
  return 'the project exposes no skill (no skill-exposure, or no skill.name / skill.description)';
}
