/**
 * M29 Entity Store — the file layer that makes entities git-committed text.
 *
 * Each entity = one JSON file `<type>/<slug>.json` in the `entities` root; tag
 * definitions = `tags.json` in the same root. These files are the SOURCE OF TRUTH;
 * SQLite is a derived index rebuilt from them at boot (see EntityIndexerService).
 *
 * File content = `host.snapshot(row)` run through `canonicalize` so two writes
 * of an unchanged entity are byte-identical (the determinism invariant — any
 * non-deterministic field would produce git-diff noise on every rebuild).
 *
 * 0.2.76 — the bytes go through the M42 record store with the JSON adapter, so
 * atomicity, the path guard, per-path serialization and self-write suppression
 * are the shared implementation rather than this file's own.
 *
 * What does NOT move is the mutation ORDER. An entity mutation writes the row,
 * its projections and the `entity_version` capture in ONE SQLite transaction and
 * only then derives the file (`persist`, below) — file-last, not file-first — so
 * a rolled-back transaction leaves no file behind. The reindex is therefore not
 * a phase of this write's chain; it is the INBOUND direction, for edits that
 * arrive from outside the app. The write stays synchronous for the same reason:
 * `TagsService.rename`/`remove` and the projection write path are synchronous by
 * signature all the way up.
 */

import fs from 'node:fs';
import path from 'node:path';
import type { PluginHost } from '../core/plugin-host/types.js';
import { type RawEntityReader, type RawEntityType } from '../discovery/raw-entity-reader.js';
import type { SnapshotData } from '../serialization/types.js';
import { canonicalize } from '../serialization/snapshot.js';
import { attachPayloadVersion } from '../serialization/payload-upgrade.js';
import { DomainError } from './tags.js';
import type { SelfWriteSuppressor } from '../fs/sources.js';
import type { RecordStore } from '../fs/record-store.js';
import { jsonAdapter } from '../fs/record-adapters.js';

const TAGS_FILE = 'tags.json';
const KEBAB_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

/** Tag definition as stored in tags.json (registry source of truth). */
export interface TagSnapshot {
  slug: string;
  name: string;
  color: string | null;
  description: string | null;
}

export interface EntityStoreFile {
  type: RawEntityType;
  slug: string;
  relPath: string;
}

export class EntityStore {
  readonly root: string;
  /**
   * The M42 record store for `entities`. Set after construction — the mount it
   * binds to is claimed later in `buildProjectContext`. `null` in the rigs that
   * have no watcher, which keep the store's own temp→rename.
   */
  records: RecordStore<SnapshotData> | null = null;

  constructor(
    cwd: string,
    entitiesRootDir: string,
    private watcher: SelfWriteSuppressor,
    private reader: RawEntityReader,
    private host: PluginHost,
  ) {
    this.root = path.resolve(cwd, entitiesRootDir);
  }

  // ─── paths ────────────────────────────────────────────────────────────────

  /**
   * 2.0.0 — the OUTBOUND path accepts any type, not just the frozen seven.
   *
   * The layout is `<type>/<slug>.json` and nothing about writing one needs the
   * type to be known in advance; the old `RawEntityType` parameter was a
   * type-level list, not a physical constraint, and it made
   * declaration-driven mechanisms (rename propagation) stop at exactly the
   * plugin-contributed types they exist to serve.
   *
   * `parseRelPath` below deliberately still gates: the INBOUND direction has to
   * decide whether an arbitrary path under the entities root is an entity file
   * at all, and that is a question about the active type set rather than about
   * path shape.
   */
  relPathFor(type: string, slug: string): string {
    return `${type}/${slug}.json`;
  }

  /**
   * Invert a relPath → {type, slug}; null if it is not a known-type entity file.
   *
   * 0.2.11: "is this an entity type?" is answered by the registry, not by a
   * seven-literal predicate. The predicate made the inbound direction blind to
   * exactly the plugin types the outbound direction (`relPathFor`) had already
   * been widened to serve in 2.0.0 — so a plugin entity could be written to disk
   * and then not recognised when the watcher read it back.
   *
   * `getAvailable`, NOT `getEntity` — the predicate this replaced ignored
   * activation, and two callers depend on that. `EntityIndexer.handleUnlink`
   * deliberately resolves the table through `getAvailable` so a file removed
   * while its type is DEACTIVATED still has its row dropped (nothing else ever
   * would: the rebuild skips inactive tables too). `release.ts`'s git-anchored
   * diff classifies deletions the same way. Gating here on ACTIVE would return
   * null before either could run, silently stranding the row — the file is gone
   * but the entity keeps showing up in `find_by_tag`, in `<tagged_list>` renders
   * and in the sidebar the moment the type is re-activated.
   *
   * The alphabet matches `KEBAB_RE` (the store's own rule for a slug, and what
   * `normalizeEntityType` accepts for a type): digits are legal in a type id, so
   * `[a-z-]+` would refuse `oauth2-scope` — a directory `relPathFor` writes
   * happily, leaving its files permanently unreadable on the way back in.
   */
  parseRelPath(relPath: string): { type: RawEntityType; slug: string } | null {
    const norm = relPath.replaceAll('\\', '/');
    const m = /^([a-z0-9-]+)\/([^/]+)\.json$/.exec(norm);
    if (!m) return null;
    const [, type, slug] = m;
    if (!type || !slug || !this.host.getAvailable(type)) return null;
    return { type, slug };
  }

  isTagsFile(relPath: string): boolean {
    return relPath.replaceAll('\\', '/') === TAGS_FILE;
  }

  private absFor(relPath: string): string {
    if (!relPath || relPath.includes('\0')) throw new DomainError('VALIDATION', 'invalid path');
    const abs = path.resolve(this.root, relPath);
    const rel = path.relative(this.root, abs);
    if (rel.startsWith('..') || path.isAbsolute(rel)) {
      throw new DomainError('VALIDATION', `path escapes entities root: ${relPath}`);
    }
    return abs;
  }

  // ─── lifecycle ──────────────────────────────────────────────────────────

  ensureRoot(): void {
    fs.mkdirSync(this.root, { recursive: true });
  }

  // ─── entity JSON ──────────────────────────────────────────────────────────

  exists(type: string, slug: string): boolean {
    return fs.existsSync(this.absFor(this.relPathFor(type, slug)));
  }

  /** Parse `<type>/<slug>.json`. Throws on ENOENT or invalid JSON (caller decides). */
  read(type: string, slug: string): SnapshotData {
    return this.readRel(this.relPathFor(type, slug));
  }

  /**
   * 2.1.111 — the hash of `<type>/<slug>.json` as it is on disk, or null when
   * there is no file.
   *
   * The same digest the record primitive compares `expectedHash` against (the
   * JSON adapter's, over the actual bytes), so a value read here arms the
   * per-item guard of `update_entities` exactly as a page hash arms a page write.
   */
  hashOf(type: string, slug: string): string | null {
    const relPath = this.relPathFor(type, slug);
    if (this.records) return this.records.hashOf(relPath);
    try {
      return jsonAdapter.hash(fs.readFileSync(this.absFor(relPath), 'utf-8'));
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null;
      throw err;
    }
  }

  readRel(relPath: string): SnapshotData {
    const raw = fs.readFileSync(this.absFor(relPath), 'utf-8');
    return JSON.parse(raw) as SnapshotData;
  }

  /** Write a snapshot to `<type>/<slug>.json` (atomic + suppress). */
  write(type: string, slug: string, data: SnapshotData): void {
    if (!KEBAB_RE.test(slug)) {
      throw new DomainError('VALIDATION', `slug '${slug}' is not kebab-case`);
    }
    this.writeRel(this.relPathFor(type, slug), data);
  }

  private writeRel(relPath: string, data: SnapshotData): void {
    if (this.records) {
      this.records.writeSync(relPath, data);
      return;
    }
    const abs = this.absFor(relPath);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    const body = JSON.stringify(canonicalize(data), null, 2) + '\n';
    this.watcher.suppress(relPath);
    const tmp = `${abs}.tmp`;
    fs.writeFileSync(tmp, body);
    fs.renameSync(tmp, abs);
  }

  /** Remove `<type>/<slug>.json` (atomic suppress; ignore if already gone). */
  remove(type: string, slug: string): void {
    const relPath = this.relPathFor(type, slug);
    if (this.records) {
      this.records.removeSync(relPath);
      return;
    }
    this.watcher.suppress(relPath);
    try {
      fs.unlinkSync(this.absFor(relPath));
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
    }
  }

  listType(type: RawEntityType): string[] {
    const dir = path.join(this.root, type);
    if (!fs.existsSync(dir)) return [];
    return fs
      .readdirSync(dir)
      .filter((f) => f.endsWith('.json') && !f.startsWith('.'))
      .map((f) => f.slice(0, -'.json'.length))
      .sort();
  }

  /**
   * 0.2.11: the directories to sweep come from the registry, not from a frozen
   * seven-entry list. A plugin type's entities lived under `<type>/` all along
   * (`relPathFor` never gated); they were simply never enumerated here, so every
   * consumer of `listAll()` — the reindex sweep among them — silently skipped
   * them.
   *
   * `listAvailable`, like `parseRelPath` above: this answers "what entity files
   * are on disk", and a deactivated type's files are still on disk. Both callers
   * need that. `project-context` compares this count against the DB's to choose a
   * migration direction, and undercounting files would push it down the wrong
   * branch. The frozen list this replaced was activation-independent, so gating
   * on ACTIVE here would be a behaviour change smuggled in under a
   * generalisation. A caller that must leave inactive types alone filters itself:
   * the timestamp backfill does (W13-11, criterion 13.3-08 — a context build
   * never rewrites the files of a type that is not active).
   */
  listAll(): EntityStoreFile[] {
    const out: EntityStoreFile[] = [];
    for (const type of this.host.listAvailable().map((m) => m.type)) {
      for (const slug of this.listType(type)) {
        out.push({ type, slug, relPath: this.relPathFor(type, slug) });
      }
    }
    return out;
  }

  // ─── tags.json ──────────────────────────────────────────────────────────

  /**
   * Does `tags.json` exist at all?
   *
   * `readTags()` answers `[]` both for "the file lists no tags" and for "there is
   * no file", and the rebuild's tag reconcile has to tell those apart: reconciling
   * against an absent file would delete every row in `tag` — and cascade away every
   * assignment in `entity_tag` — on a project that simply has not exported its
   * registry to text yet.
   */
  tagsFileExists(): boolean {
    return fs.existsSync(path.join(this.root, TAGS_FILE));
  }

  readTags(): TagSnapshot[] {
    const abs = path.join(this.root, TAGS_FILE);
    if (!fs.existsSync(abs)) return [];
    const parsed = JSON.parse(fs.readFileSync(abs, 'utf-8')) as unknown;
    return Array.isArray(parsed) ? (parsed as TagSnapshot[]) : [];
  }

  writeTags(tags: TagSnapshot[]): void {
    const sorted = [...tags].sort((a, b) => a.slug.localeCompare(b.slug));
    this.writeRel(TAGS_FILE, sorted);
  }

  // ─── derive-from-index helpers (write-path + boot export) ─────────────────

  /**
   * Snapshot the entity's CURRENT index row and write its file. The snapshot is
   * derived via `host.snapshot` (the single source of snapshot truth) so the
   * file always equals what a rebuild would produce. Called by services after a
   * committed mutation, and by the boot DB→text export.
   */
  persist(type: string, slug: string): void {
    const entity = this.reader.getEntity(type, slug);
    if (!entity) throw new DomainError('NOT_FOUND', `${type} '${slug}' not found for persist`);
    const snap = this.host.snapshot(type, entity, this.reader);
    /**
     * 0.2.9 — the file records the payload shape it was written under.
     *
     * Stamped HERE and not in `write`, and the difference is load-bearing:
     * `persist` is the only path that DERIVED the payload from the live row
     * through the current generator, so it is the only one entitled to claim the
     * current version. `entity-timestamp-backfill` rewrites a file whose payload
     * it never regenerated — if `write` stamped, that file would be labelled
     * current-shape and its upgrade skipped forever.
     */
    this.write(type, slug, attachPayloadVersion(snap, this.host.getEntity(type)?.payloadVersion));
  }

  /** Read the full tag registry from the index and write tags.json. */
  persistTags(): void {
    const tags: TagSnapshot[] = this.reader.listTags().map((t) => ({
      slug: t.slug,
      name: t.name,
      color: t.color,
      description: t.description,
    }));
    this.writeTags(tags);
  }
}
