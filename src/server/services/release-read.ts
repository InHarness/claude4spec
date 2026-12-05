/**
 * 2.1.118 (M17 `y6gh55n5`, `87eua06x`, `76xptain`) — the shared pieces of a
 * release read: what `release_diff` uses today and `release_show` reuses.
 *
 *   - FILTERS → PATHSPECS. `entityTypes` becomes one pathspec per type directory
 *     in the `entities` root, `slugs` (always under one type) one pathspec per
 *     entity file. Git then lists and the reader reads only that scope
 *     ({@link entityPathspecs}; the page half is `ReleaseService.resolveGitDiffScope`).
 *   - READ ONCE PER SIDE. An entity file is parsed and run through the payload
 *     upgrade chain ONCE ({@link readEntityFile}); the same result gives the diff
 *     its payload and the projection its snapshot row ({@link ReleaseReadSides}),
 *     so no second read of the state is needed.
 *   - THE REFUSAL MARKER. A step the chain refuses (M47 `x9wf2ani`, the chain's
 *     `StepRefusal`) does not drop the entity: its row keeps the payload in the
 *     shape of the file and carries `rejected` ({@link rejectedMarkerOf}).
 *   - THE LOG. Refusals met in one call are logged at most once per entity type,
 *     as one summary line ({@link ReleaseReadLog}).
 *   - THE CACHE KEY's chain part ({@link chainIdentityKey}).
 */

import nodePath from 'node:path';
import type { RejectedPayloadMarker, Release } from '../../shared/entities.js';
import type { PluginHost } from '../core/plugin-host/types.js';
import {
  readPayloadVersion,
  refusalSentence,
  runUpgradeChain,
  stripPayloadVersion,
  type StepRefusal,
  type UpgradableModule,
} from '../serialization/payload-upgrade.js';
import { stripSystemFields } from '../serialization/system-fields.js';
import { ownBodyOf, parseSections } from '../../shared/section-parser.js';
import type { SnapshotData } from '../serialization/types.js';

/** The release-read row's marker for a refused step: from, to and why (the chain's own refusal). */
export function rejectedMarkerOf(refusal: StepRefusal): RejectedPayloadMarker {
  return { fromVersion: refusal.from, toVersion: refusal.to, reason: refusal.reason };
}

/** One entity file of one side, read once. */
export interface EntityFileRead {
  /**
   * The snapshot row's data: the payload brought to the type's current shape,
   * system fields kept, the `payloadVersion` marker dropped. On a refusal, the
   * payload in the shape of the file.
   */
  snapshot: SnapshotData;
  /** What the entity diff compares: {@link snapshot} without the system fields. */
  payload: SnapshotData;
  /** The version the file was written under. */
  version: number;
  /** The refused step, when the chain refused one. */
  refusal?: StepRefusal;
  /** Gap fills and future-version notes of a chain that succeeded. */
  warnings: string[];
}

/**
 * Parse an entity file and run the upgrade chain once. Throws when the text is
 * not JSON — the caller decides what an unreadable side means.
 */
export function readEntityFile(module: UpgradableModule | null | undefined, text: string): EntityFileRead {
  const raw = JSON.parse(text) as unknown;
  const version = readPayloadVersion(raw);
  const fileShape = stripPayloadVersion(raw as SnapshotData);
  if (!module) return { snapshot: fileShape, payload: stripSystemFields(fileShape), version, warnings: [] };
  const outcome = runUpgradeChain(module, fileShape, version);
  if (!outcome.ok) {
    return { snapshot: fileShape, payload: stripSystemFields(fileShape), version, refusal: outcome.refusal, warnings: [] };
  }
  return { snapshot: outcome.data, payload: stripSystemFields(outcome.data), version, warnings: outcome.warnings };
}

/**
 * The side states one read pass met, collected while the diff reads them:
 * entities by `<type>|<slug>`, pages by their `relPath` (the keys the
 * projection looks rows up by). `from` is the left side, `to` the right one.
 */
export interface ReleaseReadSides {
  entities: { from: Map<string, SnapshotData>; to: Map<string, SnapshotData> };
  pages: { from: Map<string, unknown>; to: Map<string, unknown> };
}

export function newReleaseReadSides(): ReleaseReadSides {
  return { entities: { from: new Map(), to: new Map() }, pages: { from: new Map(), to: new Map() } };
}

/** The key a side state of an entity is collected under. */
export function entitySideKey(type: string, slug: string): string {
  return `${type}|${slug}`;
}

/**
 * The log of one release read. Refusals (and chain warnings) are collected per
 * entity type while the read runs and written by {@link flush} as ONE line per
 * type: the count, the first refusal sentence, and how many more. Nothing is
 * written for a type with nothing to report, and nothing for a read that met
 * no file of that type — a filter that keeps a type out of the read keeps it
 * out of the log.
 */
export class ReleaseReadLog {
  private readonly byType = new Map<string, { refusals: string[]; warnings: string[] }>();

  record(type: string, slug: string, read: Pick<EntityFileRead, 'refusal' | 'warnings'>): void {
    if (!read.refusal && read.warnings.length === 0) return;
    let entry = this.byType.get(type);
    if (!entry) {
      entry = { refusals: [], warnings: [] };
      this.byType.set(type, entry);
    }
    if (read.refusal) entry.refusals.push(refusalSentence(read.refusal, slug));
    for (const warning of read.warnings) entry.warnings.push(`${type}/${slug}: ${warning}`);
  }

  /** The lines {@link flush} would write, one per type, in type order. */
  lines(label: string): string[] {
    return [...this.byType.entries()]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([type, { refusals, warnings }]) => {
        const parts: string[] = [];
        if (refusals.length > 0) parts.push(summary(refusals, 'payload upgrade refusal(s)'));
        if (warnings.length > 0) parts.push(summary(warnings, 'payload upgrade warning(s)'));
        return `[release] ${label}: ${type}: ${parts.join('; ')}`;
      });
  }

  /** Write the summary lines and forget them — a second flush writes nothing. */
  flush(label: string): void {
    for (const line of this.lines(label)) console.warn(line);
    this.byType.clear();
  }
}

function summary(items: readonly string[], noun: string): string {
  const more = items.length > 1 ? ` (+${items.length - 1} more)` : '';
  return `${items.length} ${noun}, first: ${items[0]}${more}`;
}

/**
 * The entity half of the filter → pathspec translation (M17 `y6gh55n5`). No
 * filter → the whole `entities` root. `entityTypes` → the directory of each
 * named type; `slugs` (given with exactly one type — the operation refuses any
 * other shape) → the file of each named entity of that type. A directory and a
 * file are one category for a pathspec, so no new primitive is needed.
 *
 * The filters are caller input: a type or slug that is not a single path
 * segment (empty, `.`, `..`, or holding a path separator) names no entity file
 * and gets no pathspec — it matches nothing, so the read never leaves the
 * type's directory. Glob characters need no rule here: git reads these
 * pathspecs literally (`GitService.diffRefs` / `diffRefToWorkingTree`).
 */
export function entityPathspecs(
  entitiesDir: string,
  entityTypes: readonly string[] | undefined,
  slugs: readonly string[] | undefined,
  relPathFor: (type: string, slug: string) => string = (type, slug) => `${type}/${slug}.json`,
): string[] {
  if (!entityTypes || entityTypes.length === 0) return [entitiesDir];
  if (slugs && slugs.length > 0 && entityTypes.length === 1) {
    const type = entityTypes[0]!;
    if (!isPathSegment(type)) return [];
    const typeDir = nodePath.join(entitiesDir, type);
    return slugs
      .filter(isPathSegment)
      .map((slug) => nodePath.join(entitiesDir, relPathFor(type, slug)))
      .filter((file) => isInside(typeDir, file));
  }
  return entityTypes.filter(isPathSegment).map((type) => nodePath.join(entitiesDir, type));
}

/** One path segment: non-empty, not `.` / `..`, no `/` or `\`. */
function isPathSegment(name: string): boolean {
  return name.length > 0 && name !== '.' && name !== '..' && !/[\\/]/.test(name);
}

/** Is `p` strictly below `dir`? */
function isInside(dir: string, p: string): boolean {
  const rel = nodePath.relative(dir, p);
  return rel.length > 0 && !rel.startsWith('..') && !nodePath.isAbsolute(rel);
}

/**
 * The cache key's chain part (M17 `76xptain`): the identity of each active
 * type's payload upgrade chain — type, target `payloadVersion`, and the version
 * of the package contributing it — the same identity the entity store keys its
 * refusal register on (`upgrade-refusals.ts`, `ChainIdentity`). A new chain is
 * a new key, so a read cached under the old chain is never answered again.
 */
export function chainIdentityKey(host: Pick<PluginHost, 'listEntities' | 'packageVersionOf'>): string {
  return JSON.stringify(
    host
      .listEntities()
      .map((m) => [m.type, m.payloadVersion, host.packageVersionOf?.(m.type) ?? null] as const)
      .sort(([a], [b]) => a.localeCompare(b)),
  );
}

/**
 * 2.1.118 (M17, `release_show`) — one section of a page as the presence
 * projection sees it: its identity and the UTF-8 byte length of its OWN body
 * (below the heading line, up to the next section of any level — subsections
 * are their own rows). `anchor` is `null` for a heading without an anchor.
 */
export interface ReleaseStateSection {
  anchor: string | null;
  heading: string;
  level: number;
  size: number;
}

/**
 * One entity file of a release state, read once: what `release_show` answers
 * about it in either projection — never its payload. `name` comes from the
 * upgraded payload, or from the payload in the shape of the file when the
 * chain refused a step (then `rejected` is set); `size` is the UTF-8 byte
 * length of the file.
 */
export interface ReleaseStateEntityRow {
  type: string;
  slug: string;
  /**
   * Absent when the file exists at the release but does not parse: the row
   * then only says the entity exists and how big its file is (the presence
   * projection keeps it; identification leaves it out).
   */
  name?: string;
  size: number;
  rejected?: RejectedPayloadMarker;
}

/** One page file of a release state: its key, the file's UTF-8 byte length and its section map. */
export interface ReleaseStatePageRow {
  rootId: string;
  /** Relative to the page's root. */
  path: string;
  size: number;
  /** Absent when the page exists at the release but does not parse (see `ReleaseStateEntityRow.name`). */
  sections?: ReleaseStateSection[];
}

/**
 * The state of one release as `release_show` reads it — ONE pass over the
 * files its filters name (the same pathspecs as `release_diff`): entities
 * sorted by type then slug, pages by path then root.
 */
export interface ReleaseStateRead {
  release: Release;
  entities: ReleaseStateEntityRow[];
  pages: ReleaseStatePageRow[];
}

/**
 * 2.1.118 — a page's `relPath` in the one spelling git reports it in: POSIX-
 * normalised (`.` / `..` segments and repeated `/` resolved), without a leading
 * or trailing `/`. `null` when nothing of the root is left (`''`, `.`) or the
 * path leaves the root (`..`).
 */
export function canonicalPageRelPath(relPath: string): string | null {
  const normalised = nodePath.posix.normalize(relPath).replace(/^\/+/, '').replace(/\/+$/, '');
  if (normalised === '' || normalised === '.' || normalised === '..' || normalised.startsWith('../')) return null;
  return normalised;
}

/** UTF-8 byte length of a text — the `size` unit of the presence projection. */
export function utf8Size(text: string): number {
  return Buffer.byteLength(text, 'utf8');
}

/**
 * 2.1.118 — the section rows of one page file, from its whole text: every
 * heading in document order (`anchor: null` without an anchor), each with the
 * UTF-8 byte length of its OWN body. No budget: every section of the page.
 * The one builder of a page's `sections[]` for `release_show` at a release and
 * for `spec_project_release_show` in the current state, so both report the same
 * rows and sizes for the same text.
 * ASSUMPTION:dev-0022 — frontmatter and preamble are no rows; they count in
 * the page's `size` only.
 */
export function pageStateSections(text: string): ReleaseStateSection[] {
  return parseSections(text).sections.map((s) => ({
    anchor: s.anchor,
    heading: s.heading,
    level: s.level,
    size: utf8Size(ownBodyOf(text, s)),
  }));
}
