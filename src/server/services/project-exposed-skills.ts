/**
 * M52 — the `project-exposed` skill source (2.1.9, `ybbal0vf`, `9j9cxrsr`,
 * `gx7f584v`, `1v62dbhb`; registry contract M37 `zscui1qz`, carrier M37
 * `ddj327uy`, read form M37 `7pj9yx9k`).
 *
 * A provider — a project of the workspace whose type has `skill-exposure`
 * (2.1.77, read from the type copy in the workspace record), with a
 * `skill.name` and a `skill.description` — is ONE skill of the consumers
 * CONNECTED to it (2.2.8): a consumer whose `skills:read` toward the
 * provider's project id passes the access evaluation (M77 `sk51nzdg`; see
 * `exposed-projects.ts`). The slug is the provider's `skill.name` (the source
 * gives it, not a directory); the connection is keyed by the project id. Its
 * entry content is the page named by `skill.entry`, its subfiles are the pages
 * of the provider's base root addressed by their path in that root; the
 * provider's other roots — its own `skills` root included — are not part of
 * the package in v1. `description` comes from the provider's exposure field,
 * the scope from its type (`writing-style` → a selectable style, `skill` →
 * `contextual`), the context types from the CONSUMER's attachment map (none ⇒
 * every value of its registry).
 *
 * The declaration (the registry only names this source, the values are M52's):
 *  - name and `source` value: `project-exposed`;
 *  - admitted scopes: `writing-style` and `contextual`;
 *  - rank: the `project-exposed` rung of both chains; within it the provider
 *    whose entry comes earlier in the relation's append order wins (the
 *    entries are listed in that order, and the registry's same-rung rule is
 *    first-wins);
 *  - writable: NO — a consumer has no right to write someone else's project;
 *    `update_skill_file` refuses such a slug with `SKILL_READ_ONLY`;
 *  - scan: live — the relation and the providers' exposure are read on every
 *    registry query (the listing is still frozen per thread by its consumer);
 *  - file read: the provider's pages read NOW, in the provider's context,
 *    without frontmatter and anchor lines, expanded inline by the M19 core in
 *    that context. No `hash`. Nothing is copied or written anywhere;
 *  - manifest limit: {@link EXPOSED_SKILL_MANIFEST_LIMIT};
 *  - known, unresolved (M37 `vsa4f54s`): a connected entry whose target is no
 *    provider, by the target's `skill.name` when it still has one, and a slug
 *    this source delivered earlier whose connected provider no longer delivers
 *    it — `provider-unreachable`; the slug of an exposed project of the
 *    workspace that is not connected — `project-not-connected` (reason 4,
 *    refused by `load_skill_file` with `ACCESS_DENIED`).
 *
 * The relation is read from the repository's committed `config.json` and works
 * as committed — an entry appended by a commit needs no confirmation and no
 * API call (M52 `ybbal0vf`). The consumer's own project is never a provider of
 * its own registry; connections are not transitive; an unavailable entry is a
 * warning, never a failed start.
 *
 * L10: one instance per consumer context, key `projectId`, released with it (GC).
 * It holds NO handle to a provider's context: it asks the layer's implementor for
 * one on every read, and that context's lifetime and disposal are the
 * implementor's (the M31 context cache).
 */

import { ANCHOR_LINE_RE } from '../../shared/anchor-pattern.js';
import type { ChatContextType } from '../../shared/entities.js';
import type { CellMode } from '../../shared/project-types.js';
import { expandEmbeds } from '../../core/references/expand-embeds.js';
import type { ExpansionContext } from '../../core/references/types.js';
import { DomainError } from './tags.js';
import { isKnownContextType } from './chat-context.js';
import type { AccessConfig, NormalizedSkillConfig } from '../config.js';
import {
  SKILLS_READ_OTHERS,
  resolveSkillConnections,
  type ExposedProject,
  type ProjectTypeLookup,
  type SkillConnections,
  type WorkspaceProjectRef,
} from './exposed-projects.js';
import {
  toPackageFiles,
  type SkillFileRead,
  type SkillMetadata,
  type SkillRung,
  type SkillScope,
  type SkillSourceRegistration,
  type SkillSourceScan,
  type UnresolvedSkillSlug,
} from './skill-registry.js';

export const PROJECT_EXPOSED_SOURCE = 'project-exposed' as const;

/**
 * The manifest limit this source declares (M37 `zscui1qz`): a provider's base root
 * can hold far more pages than a skill package; over the limit `files` is cut and
 * the answer carries `truncated` + `truncationHint`. A page left out stays
 * addressable as `(slug, file)`.
 */
export const EXPOSED_SKILL_MANIFEST_LIMIT = 200;

/** The skill package of a provider, as its own context reads it. */
export interface ExposedSkillPackage extends SkillFileRead {
  /** The base-root path of the entry page (`skill.entry`). */
  entry: string;
}

/** What the source needs from the M31 layer — never a handle it keeps. */
export interface ExposedSkillAccess {
  /**
   * The consumer's connections, read per query: its relation, the workspace's
   * exposed projects and which of them `skills:read` reaches.
   */
  connections(): SkillConnections;
  /** Read the provider's package in the provider's context — the context is obtained for this read only. */
  readProvider(projectId: string): Promise<ExposedSkillPackage>;
}

/**
 * The access the project context wires in. Per query: one read of the
 * consumer's own relation (`config.access`), one read of the registry (the
 * project list) and one config read per providing peer.
 */
export function workspaceExposedSkillAccess(opts: {
  consumerId: string;
  /** The consumer's CURRENT relation (`readConfig(cwd).access`). */
  readOwnAccess: () => AccessConfig | undefined;
  /** The consumer type's modes toward others (default: `skills:read` is `pick`). */
  others?: Readonly<Record<string, CellMode>>;
  /** The workspace's projects as ONE registry read gives them. */
  readWorkspaceProjects: () => readonly WorkspaceProjectRef[];
  /** The sanctioned peer-config read (default: `readPeerSkillConfig`, M31 `peer-config.ts`). */
  readPeerSkill?: (cwd: string) => NormalizedSkillConfig | null;
  /** The project-type registry (default: the host's). */
  types?: ProjectTypeLookup;
  readProvider: (projectId: string) => Promise<ExposedSkillPackage>;
}): ExposedSkillAccess {
  return {
    connections: () =>
      resolveSkillConnections(
        opts.consumerId,
        { access: opts.readOwnAccess(), others: opts.others ?? SKILLS_READ_OTHERS },
        opts.readWorkspaceProjects(),
        opts.readPeerSkill,
        opts.types,
      ),
    readProvider: opts.readProvider,
  };
}

const NO_CONNECTIONS: SkillConnections = { connected: [], unavailable: [], notConnected: [] };

export class ProjectExposedSkillSource implements SkillSourceRegistration {
  readonly name = PROJECT_EXPOSED_SOURCE;
  readonly source = PROJECT_EXPOSED_SOURCE;
  readonly scopes: readonly SkillScope[] = ['writing-style', 'contextual'];
  readonly rank: Readonly<Partial<Record<SkillScope, SkillRung>>> = {
    'writing-style': 'project-exposed',
    contextual: 'project-exposed',
  };
  readonly writable = false;
  readonly scan = 'live' as const;
  readonly manifestLimit = EXPOSED_SKILL_MANIFEST_LIMIT;

  private warned = new Set<string>();
  /**
   * Slugs this source has delivered, with their provider's id: a slug of a
   * listing frozen earlier in a thread whose connected provider no longer
   * delivers it is reported `provider-unreachable` (M52 `rkbsi6ky` case 4).
   */
  private delivered = new Map<string, string>();

  constructor(
    /** The consumer's project id — the project whose registry this source feeds. */
    private readonly consumerId: string,
    private readonly access: ExposedSkillAccess,
  ) {}

  private warnOnce(message: string): void {
    if (this.warned.has(message)) return;
    this.warned.add(message);
    console.warn(message);
  }

  private connections(): SkillConnections {
    try {
      const c = this.access.connections();
      // The own project is never a provider of its own registry.
      return {
        connected: c.connected.filter((p) => p.projectId !== this.consumerId),
        unavailable: c.unavailable.filter((u) => u.projectId !== this.consumerId),
        notConnected: c.notConnected.filter((p) => p.projectId !== this.consumerId),
      };
    } catch (err) {
      this.warnOnce(`[skill] project-exposed: connections unreadable: ${(err as Error).message}`);
      return NO_CONNECTIONS;
    }
  }

  list(): SkillSourceScan {
    const out: SkillSourceScan = { entries: [], skipped: [] };
    const { connected, unavailable } = this.connections();
    for (const u of unavailable) {
      this.warnOnce(
        `[skill] access entry "${u.projectId}" with skills:read: the project is no provider in this workspace — the connection is unavailable`,
      );
    }
    for (const p of connected) {
      this.delivered.set(p.name, p.projectId);
      out.entries.push(metadataOf(p));
    }
    return out;
  }

  async read(metadata: SkillMetadata): Promise<SkillFileRead> {
    const projectId = metadata.project;
    if (!projectId) throw new Error(`project-exposed: entry "${metadata.slug}" carries no provider id`);
    let pkg: ExposedSkillPackage;
    try {
      pkg = await this.access.readProvider(projectId);
    } catch (err) {
      if (err instanceof DomainError) throw err;
      // The provider vanished or its context cannot be built between the listing
      // and this read: the connection is unreachable NOW.
      throw new DomainError(
        'SKILL_NOT_FOUND',
        `no skill "${metadata.slug}" in this project's registry — known but unresolved: attached provider unreachable (${(err as Error).message})`,
        'the provider may have stopped exposing itself, changed its skill.name or left the workspace',
      );
    }
    return { content: pkg.content, files: pkg.files };
  }

  unresolved(): UnresolvedSkillSlug[] {
    const out: UnresolvedSkillSlug[] = [];
    const seen = new Set<string>();
    const push = (u: UnresolvedSkillSlug) => {
      if (seen.has(u.slug)) return;
      seen.add(u.slug);
      out.push(u);
    };
    const { connected, unavailable, notConnected } = this.connections();
    const deliveredNow = new Set(connected.map((p) => p.name));
    for (const u of unavailable) {
      if (u.name === null || deliveredNow.has(u.name)) continue;
      push({
        slug: u.name,
        reason: 'provider-unreachable',
        target: u.projectId,
        detail: `project ${u.projectId} is connected but does not expose a skill`,
      });
    }
    const connectedIds = new Set([...connected.map((p) => p.projectId), ...unavailable.map((u) => u.projectId)]);
    for (const [slug, projectId] of this.delivered) {
      if (deliveredNow.has(slug) || !connectedIds.has(projectId)) continue;
      push({
        slug,
        reason: 'provider-unreachable',
        target: projectId,
        detail: `project ${projectId} no longer exposes the skill "${slug}"`,
      });
    }
    for (const p of notConnected) {
      if (deliveredNow.has(p.name)) continue;
      push({
        slug: p.name,
        reason: 'project-not-connected',
        target: p.projectId,
        detail: `skills:read toward project ${p.projectId} is not on`,
      });
    }
    return out;
  }
}

/** The registry entry of one connected provider — metadata only. */
function metadataOf(p: ExposedProject): SkillMetadata {
  const contextTypes = p.contextTypes?.filter((t): t is ChatContextType => isKnownContextType(t));
  return {
    slug: p.name,
    title: p.name,
    description: p.description ?? '',
    language: 'en',
    scope: p.scope,
    source: PROJECT_EXPOSED_SOURCE,
    ...(contextTypes !== undefined ? { contextTypes } : {}),
    path: '',
    project: p.projectId,
  };
}

/** What the provider side needs to read its own package. */
export interface ExposedPackageReader {
  /** Base-root-relative paths of every page of the base root. */
  listPages(): Promise<string[]>;
  readRaw(relPath: string): Promise<string>;
  /** The provider's base root id — the source of relative page links. */
  rootId: string;
  /** The PROVIDER's expansion context (M19). */
  expansion: ExpansionContext;
}

/**
 * Provider side: the package as the provider's own context reads it, NOW — the
 * entry page as `content`, every other page of the base root as a subfile, each
 * without frontmatter and anchor lines and expanded inline (like `c4s resolve`)
 * in the provider's context. Nothing is written.
 */
export async function readExposedPackage(reader: ExposedPackageReader, entry: string): Promise<ExposedSkillPackage> {
  const pages = await reader.listPages();
  if (!pages.includes(entry)) {
    throw new DomainError(
      'SKILL_NOT_FOUND',
      `the exposed project's entry page "${entry}" does not exist in its base root`,
      'the provider sets skill.entry to an existing page of its base root',
    );
  }
  const expanded = async (rel: string): Promise<string> => {
    const text = stripForSkill(await reader.readRaw(rel));
    const res = await expandEmbeds(text, reader.expansion, { format: 'inline', source: { rootId: reader.rootId, path: rel } });
    return res.text;
  };
  const content = await expanded(entry);
  const files: Record<string, string> = {};
  for (const rel of pages) {
    if (rel === entry) continue;
    files[rel] = await expanded(rel);
  }
  return { entry, content, files: toPackageFiles(files) };
}

/** A page without its frontmatter block and without anchor lines — the form a consumer reads. */
export function stripForSkill(raw: string): string {
  let body = raw;
  const fm = /^---\r?\n[\s\S]*?\r?\n---[ \t]*(?:\r?\n|$)/.exec(body);
  if (fm) body = body.slice(fm[0].length);
  return body
    .split('\n')
    .filter((line) => !ANCHOR_LINE_RE.test(line))
    .join('\n')
    .replace(/^\n+/, '');
}

/**
 * `update_skill_file`'s read-only rule (`SKILL_READ_ONLY`): a slug OUTSIDE this
 * project's `skills` root that the registry resolves to an exposed project (the
 * winner's source is `project-exposed`) is refused, pointing the agent at `ask`
 * on the provider — the exposed project changes only at the provider, by its
 * plan. A package directory of that slug in the project's own root is the
 * project's to write, whatever wins the chain. `null` for any other slug.
 */
export function exposedReadOnlyReason(
  winner: Pick<SkillMetadata, 'slug' | 'source' | 'project'> | undefined,
  ownPackageExists = false,
): string | null {
  if (ownPackageExists || !winner || winner.source !== PROJECT_EXPOSED_SOURCE) return null;
  const ask = winner.project ? `ask({ project: "${winner.project}" })` : 'ask on the provider';
  return `skill "${winner.slug}" comes from an exposed project and is read-only here — propose the change to its owner with ${ask}`;
}
