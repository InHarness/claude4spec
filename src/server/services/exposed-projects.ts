/**
 * M52 — the projects of a workspace exposed as a skill, and how an attachment
 * (`skill.uses` entry) resolves against them (2.1.9, `ybbal0vf`, `9j9cxrsr`,
 * `gx7f584v`, `rkbsi6ky`).
 *
 * A provider is addressed by its `skill.name`, never by its project id or path:
 * an attachment survives the provider's directory moving, not its rename. An
 * attachment resolves when exactly one OTHER project of the workspace exposes
 * the name; none → dangling (`unavailable`), more than one → ambiguous (resolves
 * to none). Attaching oneself is ignored. Neither dangling nor ambiguous is an
 * error: it is a warning, because a change in someone else's project must not
 * stop this one.
 *
 * The exposure of every project comes from the M31 project list through the one
 * sanctioned peer-config read (`workspace/peer-config.ts`) — this module never
 * opens a `config.json` itself. Attachments are not transitive: only the current
 * project's own `skill.uses` is read.
 *
 * 2.1.77 (M52 `ybbal0vf`, `8zu57gsf`, `0ay8qh6u`; M37 `prwobscq`, `r8sajsmk`):
 * a provider is a project whose TYPE has the capability `skill-exposure` —
 * exposed from founding, no toggle. The type is read from the copy in the
 * workspace record (`ProjectRecord.projectType`, absent = `spec`), never by
 * opening the provider: a type without `skill-exposure` exposes nothing, and a
 * type the current version does not know is a provider that does not activate
 * — its name stays unresolved (a dangling attachment). The scope of the entry
 * follows from the type, not from a config key (see {@link exposedScopeOf}).
 * A provider without `skill.name` or `skill.description` (onboarding skipped)
 * is no listing entry and no row of the list.
 */

import type { ExposedProjectRow } from '../../shared/spec-skills.js';
import { DEFAULT_PROJECT_TYPE, type NormalizedSkillConfig } from '../config.js';
import { SKILL_EXPOSURE_CAPABILITY } from '../project-types/capabilities.js';
import { hostProjectTypeRegistry } from '../project-types/registry.js';
import { readPeerSkillConfig } from '../workspace/peer-config.js';

/** A project of the workspace as the M31 registry lists it (no other field is needed). */
export interface WorkspaceProjectRef {
  id: string;
  cwd: string;
  /** 2.1.77 (M31): the copy of the project's type in the workspace record; absent = `spec`. */
  projectType?: string;
}


/** What the provider read needs from the project-type registry. */
export interface ProjectTypeLookup {
  get(slug: string): { capabilities: readonly string[] } | undefined;
}

/**
 * 2.1.77 — the scope of a provider's global-skill entry, from its type (the
 * one place this module reads a type: M52 `8zu57gsf`, M37 `r8sajsmk`):
 *
 *  - a type the registry does not know → `null`: the provider does not
 *    activate, so it brings no entry (the source reports the name as known,
 *    unresolved — provider unreachable);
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
  if (!entry || !entry.capabilities.includes(SKILL_EXPOSURE_CAPABILITY.name)) return null;
  return slug === 'writing-style' ? 'writing-style' : 'contextual';
}

/** A project of the workspace that exposes itself as a skill, with a usable name. */
export interface ExposedProject {
  projectId: string;
  /** `skill.name` — the attachment address. */
  name: string;
  description: string | null;
  entry: string;
  /** 2.1.86: the provider's type slug, from the record's type copy (absent there = `spec`). */
  projectType: string;
  /** 2.1.77: from the provider's type (`writing-style` → `writing-style`, `skill` → `contextual`). */
  scope: 'writing-style' | 'contextual';
  /** `undefined` ⇒ all four context types. */
  contextTypes: string[] | undefined;
}

/**
 * The exposure of a project, or `null` when it is no provider: its type does
 * not provide (see {@link exposedScopeOf}), or it has no `skill.name` to be
 * addressed by or no `skill.description`.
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
    contextTypes: skill.contextTypes,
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

/** How one attachment of the consumer resolves. */
export type AttachmentResolution =
  | { name: string; status: 'ok'; provider: ExposedProject }
  | { name: string; status: 'unavailable' }
  | { name: string; status: 'ambiguous'; providers: ExposedProject[] }
  | { name: string; status: 'self' };

/**
 * Resolve the consumer's attachments against the exposed projects. `self` — the
 * consumer's own exposed `skill.name` (`ownName`, from its own config) — is
 * reported apart (ignored with a warning by the callers), whatever other project
 * shares the name.
 *
 * 2.1.116 (M52 `ybbal0vf`): an attachment needs no confirmation on the machine —
 * every name of `uses` resolves against the workspace as it is.
 *
 * Duplicate names in `uses` collapse to one attachment.
 */
export function resolveAttachments(
  consumerId: string,
  uses: readonly string[],
  ownName: string | null,
  exposed: readonly ExposedProject[],
): AttachmentResolution[] {
  const out: AttachmentResolution[] = [];
  for (const name of new Set(uses)) {
    if (ownName !== null && name === ownName) {
      out.push({ name, status: 'self' });
      continue;
    }
    const providers = exposed.filter((p) => p.name === name && p.projectId !== consumerId);
    if (providers.length === 1) out.push({ name, status: 'ok', provider: providers[0]! });
    else if (providers.length === 0) out.push({ name, status: 'unavailable' });
    else out.push({ name, status: 'ambiguous', providers });
  }
  return out;
}

/**
 * Operation `list_exposed_projects` (sheet `katalog-operacji-m52`, row 4): the
 * exposed projects of the workspace with the status of the current project's
 * attachments. One row per name:
 *
 *  - every name exposed by another project — `ok` with its provider's id,
 *    description and (2.1.86) type slug, or `ambiguous` (no id, no description) when several share it;
 *  - every `skill.uses` entry no project exposes — `unavailable`, `uses: true`.
 *
 * The current project has no row (attaching oneself is not offered), and neither
 * has its own name when it sits in its `uses`. Sorted by name; one answer, no
 * paging — the list is short by nature and an incomplete one would be useless
 * for choosing attachments. 2.1.116: a row carries no confirmation field — an
 * attachment needs none on the machine.
 */
export function listExposedProjectRows(
  consumerId: string,
  uses: readonly string[],
  exposed: readonly ExposedProject[],
): ExposedProjectRow[] {
  const used = new Set(uses);
  const own = exposed.find((p) => p.projectId === consumerId)?.name ?? null;
  const byName = new Map<string, ExposedProject[]>();
  for (const p of exposed) {
    if (p.projectId === consumerId) continue;
    byName.set(p.name, [...(byName.get(p.name) ?? []), p]);
  }
  const rows: ExposedProjectRow[] = [];
  for (const [name, providers] of byName) {
    if (name === own) continue;
    if (providers.length === 1) {
      const p = providers[0]!;
      rows.push({
        name,
        ...(p.description !== null ? { description: p.description } : {}),
        projectId: p.projectId,
        projectType: p.projectType,
        uses: used.has(name),
        status: 'ok',
      });
    } else {
      rows.push({ name, uses: used.has(name), status: 'ambiguous' });
    }
  }
  for (const name of used) {
    if (name === own || byName.has(name)) continue;
    rows.push({ name, uses: true, status: 'unavailable' });
  }
  return rows.sort((a, b) => a.name.localeCompare(b.name));
}
