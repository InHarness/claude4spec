/**
 * M29 EntityIndexerService — rebuilds the derived SQLite index from the
 * committed entity files. Hybrid SQLite-primary indexer modelled on
 * SectionIndexerService (M06): queries go to the DB, no in-memory map.
 *
 *   - indexAll()      full rebuild at EVERY ProjectContext build (in the
 *                     background after the process start, after an activation,
 *                     and on the rebuild after an invalidation), dependency-
 *                     ordered (tags.json → the `dependsOn` topological order of
 *                     the ACTIVE modules). Awaited by the build, so it holds back
 *                     THIS project's readiness; does NOT broadcast. It reads the
 *                     files in slices and yields the event loop between them, so
 *                     one project's build never stalls requests to the others.
 *
 * 0.2.2: neither the order nor the table names are hardcoded here any more. The
 * order comes from each module's declared `dependsOn` (so `dto` precedes
 * `endpoint` because `endpoint` says so) and the table from `compositionOf(module)` in its
 * manifest — so a plugin-contributed type is cleared and rebuilt on exactly the
 * same path as a built-in one, instead of being silently missing from three
 * hand-maintained parallel arrays.
 *   - schedulePage()  debounced (300ms) incremental reindex of one file on watch.
 *   - handleUnlink()  remove the row + junction cascades, broadcast delete.
 *
 * Restore goes through the index path: HostEntityWriter(capture=false) so the
 * rebuild does NOT write entity_version rows (the boot acceptance criterion) and
 * service mutations run with writeFile=false (never re-write the files we read).
 */

import type Database from 'better-sqlite3';
import type { EntityStore } from './entity-store.js';
import type { SelfWriteSuppressor } from '../fs/sources.js';
import type { WsEmitter } from '../ws/project-emitter.js';
import type { PluginHost } from '../core/plugin-host/types.js';
import type { TagsService } from './tags.js';
import type { RawEntityReader, RawEntityType } from '../discovery/raw-entity-reader.js';
import type { RestoreContext, SnapshotData } from '../serialization/types.js';
import { topoSortModules } from '../core/plugin-host/entity-order.js';
import { compositionOf } from '../../shared/plugin-host/composition.js';
import { quoteIdent as q } from '../../shared/plugin-host/data-schema.js';
import { HostEntityWriter } from './entity-writer.js';
import { PROJECTION_IDS, type ProjectionStatusRegistry } from './projection-status.js';
import { projectStamp, safeTable } from './system-stamp-projection.js';
import { readSystemFields } from '../serialization/system-fields.js';
import {
  readPayloadVersion,
  refusalSentence,
  runUpgradeChain,
  stripPayloadVersion,
} from '../serialization/payload-upgrade.js';
import {
  UpgradeRefusalRegistry,
  entryFromRefusal,
  refusalKey,
  type UpgradeRefusalEntry,
} from './upgrade-refusals.js';
import type { WatchSubscriber, WatchScope } from '../fs/watcher.js';

/**
 * 2.1.60 (M29 `m29idx001`) — how many entity files `indexAll()` reads and parses
 * before it hands the event loop back. The build runs in the background while
 * other projects serve requests, so the rebuild may not be one uninterrupted
 * stretch of synchronous work proportional to the project's size.
 */
export const INDEX_SLICE_FILES = 64;

/** One turn of the event loop: pending I/O callbacks (other requests) run first. */
const yieldEventLoop = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));

/** An entity file read, parsed and brought to the current payload shape — not yet written. */
interface PreparedEntity {
  type: RawEntityType;
  slug: string;
  snap: unknown;
  upgraded: boolean;
}

export class EntityIndexerService implements WatchSubscriber {
  /**
   * The paths a watch event touched while the `indexAll()` in flight was
   * between its read slices. Such a path was read BEFORE the event (or not
   * listed at all, if it is new), so the commit re-reads it rather than writing
   * the stale copy over the reaction's fresher row. `null` when no rebuild runs.
   */
  private touchedDuringRebuild: Set<string> | null = null;
  /**
   * The rebuild in flight. `indexAll()` yields between slices, so a second call
   * (the manual projection rebuild during the build's own pass) would
   * interleave with the first: it reuses this promise instead.
   */
  private rebuild: Promise<void> | null = null;
  /** Set by {@link dispose}: a rebuild between its slices ends without a commit. */
  private disposed = false;
  /**
   * 2.1.118 (M29 `ou3zx7q8`) — the refusal register of THIS context's store:
   * one entry per entity file whose payload-upgrade step refused. Process
   * memory only; the full rebuild re-creates it from the files.
   */
  private readonly refusals = new UpgradeRefusalRegistry();
  /**
   * While a full rebuild runs: the NEW refusal entries it met, counted per type,
   * so it can log one summary line per type instead of one line per entry.
   * `null` outside a rebuild — a single load then logs its new entry itself.
   */
  private rebuildRefusals: Map<string, number> | null = null;
  /** While a full rebuild runs: every entity path it read, for the register's sweep. */
  private rebuildSeen: Set<string> | null = null;

  constructor(
    private db: Database.Database,
    private store: EntityStore,
    private watcher: SelfWriteSuppressor,
    private ws: WsEmitter,
    private host: PluginHost,
    private tags: TagsService,
    private reader: RawEntityReader,
    /**
     * 0.2.77 — where a rebuild that could not fully finish records that fact.
     * Optional: hand-rolled rigs construct this service with no registry, and a
     * rig that owns no projection status has nothing to mark.
     */
    private projectionStatus?: ProjectionStatusRegistry,
  ) {}

  // ─── index-path restore (no version capture, no file writes) ──────────────

  private indexCtx(): RestoreContext {
    return {
      reader: this.reader,
      // `versions: null` alongside `capture: false` — the rebuild reconstructs
      // the index from files it already trusts, so it captures nothing, and the
      // projection door must have no way to capture either.
      // `unknownTags: 'skip'` (W13-06, M29 `m29edge1`): a `tags[]` entry outside
      // `tags.json` is a dangling ref — skipped with a warning, never auto-created.
      writer: new HostEntityWriter(this.host, this.tags, { capture: false, unknownTags: 'skip' }, {
        db: this.db,
        store: this.store,
        versions: null,
      }),
      releaseId: null,
      actor: 'user',
    };
  }

  // ─── boot full rebuild ────────────────────────────────────────────────────

  /**
   * The ACTIVE modules in declared dependency order. Inactive types are absent —
   * their files are kept on disk, just not indexed.
   */
  private orderedModules(): Array<{ type: string; table?: string }> {
    return topoSortModules(this.host.listEntities(), (remaining) =>
      console.warn(
        `[entity-indexer] dependsOn cycle among [${remaining.join(', ')}] — ` +
          `indexing those types in type order instead`,
      ),
    );
  }

  /**
   * A table name safe to interpolate into DDL/DML, or `null`.
   *
   * 0.2.4: the implementation MOVED to `system-stamp-projection.ts` — the stamp
   * projection interpolates a table name too, and one guard written twice is
   * one guard that drifts. This stays as a thin forwarder so the indexer's own
   * call sites read unchanged.
   */
  private safeTable(table: string | undefined, type: string): string | null {
    return safeTable(table, type);
  }

  /** True when `table` exists in this database. */
  private tableExists(table: string): boolean {
    // W13-10 (13.3-07) — prepared once per service, not once per call: the
    // rebuild asks for every cleared table, and the watch paths per event.
    this.tableExistsStmt ??= this.db.prepare(
      `SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?`,
    );
    return this.tableExistsStmt.get(table) != null;
  }
  private tableExistsStmt: Database.Statement | null = null;

  /**
   * Every entity table this project can address — ACTIVE modules plus merely
   * AVAILABLE (deactivated) ones.
   *
   * The rebuild must clear a deactivated type's rows even though it will not
   * refill them: the pre-0.2.2 code cleared all seven core tables
   * unconditionally, so switching to active-only left orphaned rows that nothing
   * would ever re-index or remove.
   *
   * 0.2.7 — their `entity_tag` rows are NO LONGER cleared with them. The clear
   * is now scoped to the types the rebuild will actually refill, so a deactivated
   * type's tag assignments survive and are still correct when it is reactivated;
   * wiping them made reactivation lose data the files never stopped describing.
   * The assignments outlive the entity rows in the meantime. That is safe only
   * because `entity_tag.entity_slug` carries no FK (it is polymorphic on
   * `entity_type`), so nothing cascades — but it is NOT free: every reader that
   * aggregates `entity_tag` has to scope itself to the active types, or it
   * reports entities under a type whose table it just watched go empty. Two did
   * not, and were corrected alongside this change: `RawEntityReader.listTags`
   * and `coOccurrenceFor`. `TagsService.countsByTagSlug` already filtered on
   * `host.listEntities()`, which is why `GET /api/tags` was right all along and
   * is the answer the discovery surfaces now agree with.
   */
  private clearableTables(): string[] {
    const seen = new Set<string>();
    const out: string[] = [];
    for (const m of this.host.listAvailable()) {
      const table = this.safeTable(compositionOf(m).mainTable, m.type);
      if (!table || seen.has(table)) continue;
      seen.add(table);
      out.push(table);
    }
    return out;
  }

  /**
   * Auxiliary tables declared by modules (`backend.auxTables`) — junctions and
   * side indexes whose rows are derived from the entity files and therefore have
   * to be cleared before a rebuild repopulates them.
   *
   * Drawn from `listAvailable()`, not `listEntities()`: a deactivated type's
   * junction rows are exactly as stale as its entity rows, and the entity tables
   * below are cleared on the same basis.
   */
  private auxTables(): string[] {
    const seen = new Set<string>();
    const out: string[] = [];
    for (const m of this.host.listAvailable()) {
      for (const declared of m.backend?.auxTables ?? []) {
        // Same identifier validation as the entity tables: these names come from
        // a plugin manifest and are interpolated into `db.exec`.
        const table = this.safeTable(declared, m.type);
        if (!table || seen.has(table)) continue;
        seen.add(table);
        out.push(table);
      }
    }
    return out;
  }

  /**
   * `persistUpgrades: false` (2.1.60, M01 `dsh8ezbz`) — the background context
   * build writes nothing into the project: an entity file in an older payload
   * shape is indexed in its upgraded shape, and the file keeps its old shape
   * until a build with writes (an activation) or the file's next write.
   */
  indexAll(opts: { persistUpgrades?: boolean } = {}): Promise<void> {
    if (this.rebuild) return this.rebuild;
    const run = this.runIndexAll(opts).finally(() => {
      this.rebuild = null;
    });
    this.rebuild = run;
    return run;
  }

  /**
   * The context is released (its dispose, or the cleanup of a failed build):
   * a rebuild still between its read slices ends early — it never commits
   * through a database handle that is about to close.
   */
  dispose(): void {
    this.disposed = true;
  }

  /**
   * 2.1.118 — the entity files whose payload-upgrade step refused, one entry per
   * file (M29 `ou3zx7q8`). The consistency report's source for the slugs the
   * log deliberately leaves out.
   */
  listUpgradeRefusals(): UpgradeRefusalEntry[] {
    // A write under the slug of a refused file (M29 `m29edge1`) goes through the
    // store's own write path — watcher suppressed, no chain — so the indexer
    // never re-prepares the path. Expire, before answering, every entry whose
    // file no longer holds the refused content.
    this.refusals.expireChanged((entry) => this.store.hashOf(entry.type, entry.slug));
    return this.refusals.list();
  }

  private async runIndexAll(opts: { persistUpgrades?: boolean }): Promise<void> {
    const persistUpgrades = opts.persistUpgrades ?? true;
    const startedAt = performance.now();
    let count = 0;
    /**
     * 0.2.77 — types whose table this rebuild could not refill.
     *
     * Collected DURING the transaction and acted on only AFTER it closes. Marking
     * from inside would be a write we might roll back, and the marking must
     * survive precisely the case where the data did not: the whole point is that
     * the index is now known-incomplete for these types. This is deliberately NOT
     * a rollback — one type's missing migration must not cost the project every
     * other type's index.
     */
    const skippedTypes = new Set<string>();
    // ONE transaction for the whole rebuild: clear the derived entity/tag/junction
    // tables (children before parents), then rebuild from the files. The inner
    // per-entity `db.transaction()` (service upserts, indexTagsFile) nest as
    // SAVEPOINTs, so a bad file still rolls back just its own savepoint (M29 edge
    // m29edge1: skip + warn, the rest continues) while everything else commits with a
    // SINGLE WAL fsync instead of one per entity — the dominant cost of the build.
    // entity_version (the log) and section_entity_link (derived from pages) are NOT
    // cleared. The whole restore chain is synchronous, so it fits in one transaction.
    const ordered = this.orderedModules();
    /**
     * 2.1.60 — two steps. The files are read and parsed in slices that yield the
     * event loop; the database is then written in ONE synchronous transaction.
     * The transaction does not span the yields on purpose: this connection is
     * shared with the context's other writers (section/todo/link indexers, the
     * reaction chain), so an open transaction across a yield would absorb their
     * writes as savepoints — and lose them on a rollback — and would show a
     * half-cleared index to this context's own readers during a manual rebuild.
     */
    const touched = new Set<string>();
    this.touchedDuringRebuild = touched;
    const newRefusals = new Map<string, number>();
    const seen = new Set<string>();
    this.rebuildRefusals = newRefusals;
    this.rebuildSeen = seen;
    let prepared: Map<string, Map<string, PreparedEntity | null>>;
    try {
      prepared = await this.readSliced(ordered);
      if (this.disposed) return;
      // A watch event between the slices means the copy read earlier may be
      // stale, or the file is new. From here to the commit nothing yields, so
      // this re-read is the last word.
      for (const relPath of touched) {
        const parsed = this.store.parseRelPath(relPath);
        const forType = parsed ? prepared.get(parsed.type) : undefined;
        if (!parsed || !forType) continue; // not a type this rebuild refills
        if (this.store.exists(parsed.type, parsed.slug)) {
          forType.set(parsed.slug, this.prepareEntity(parsed.type, parsed.slug));
        } else {
          forType.set(parsed.slug, null);
          seen.delete(this.store.relPathFor(parsed.type, parsed.slug));
        }
      }
      // The register describes the files as they are: an entry whose file this
      // rebuild did not meet (removed, or of a type no longer rebuilt) goes.
      this.refusals.retainOnly(seen);
    } finally {
      this.touchedDuringRebuild = null;
      this.rebuildRefusals = null;
      this.rebuildSeen = null;
    }
    this.db
      .transaction(() => {
        // Children before parents. Entity tables are cleared in REVERSE dependency
        // order (dependents first), so a dependent's FK never blocks the parent's
        // DELETE. Table names come from the derived descriptor, so an active plugin type is
        // cleared too — the old hardcoded list silently left plugin rows behind.
        // 0.2.7 — SCOPED to the types this rebuild will refill. The unscoped
        // `DELETE FROM entity_tag` used to take every assignment in the project,
        // including those of types outside the rebuild, and nothing put them back.
        // The scope rule is a property of the whole transaction, not of one
        // statement: when it closes, no row whose type lies outside the rebuild
        // may be missing — by explicit DELETE or by FK cascade (see the `tag`
        // reconcile below, which is the other half of the same rule).
        const rebuiltTypes = ordered.map((m) => m.type);
        if (rebuiltTypes.length > 0) {
          this.db
            .prepare(
              `DELETE FROM entity_tag WHERE entity_type IN (${rebuiltTypes.map(() => '?').join(', ')})`,
            )
            .run(...rebuiltTypes);
        }
        // Module-declared auxiliary tables (junctions, side indexes) before the
        // entity tables they hang off. The host does not know what any of them
        // mean — a module declares `backend.auxTables` and the rebuild clears
        // them. Rows would usually also cascade from the parent DELETE, but
        // clearing explicitly keeps the rebuild correct if an FK ever changes.
        for (const table of this.auxTables()) {
          if (!this.tableExists(table)) continue;
          this.db.exec(`DELETE FROM ${q(table)};`);
        }
        // Ordered (active) tables first, dependents before their dependencies;
        // then any remaining addressable table — deactivated types included, so
        // their rows never linger as un-reindexable phantoms.
        const orderedTables = [...ordered]
          .reverse()
          .map((m) => this.safeTable(compositionOf(m).mainTable, m.type))
          .filter((t): t is string => t !== null);
        const clearOrder = [...orderedTables];
        for (const table of this.clearableTables()) {
          if (!clearOrder.includes(table)) clearOrder.push(table);
        }
        /**
         * Which DECLARED type each table belongs to. The staleness flag is keyed
         * on the entity TYPE, not on the table name, because that is the
         * vocabulary every reader gates on (`listEntities({ type })`); a marker
         * spelled as a table name would never match a read.
         */
        const typeForTable = new Map<string, string>();
        for (const m of ordered) {
          const t = this.safeTable(compositionOf(m).mainTable, m.type);
          if (t) typeForTable.set(t, m.type);
        }
        for (const table of clearOrder) {
          // A type may declare a table whose migration never ran (a plugin that
          // shipped no `backend.migrations`, or whose migration failed). Without
          // this check the DELETE throws, the WHOLE rebuild transaction rolls
          // back, and the error is swallowed by the boot catch — leaving every
          // entity in the project served from a permanently stale index.
          if (!this.tableExists(table)) {
            console.warn(
              `[entity-indexer] table '${table}' does not exist — skipping it in the ` +
                `rebuild (its type declared a table no migration created)`,
            );
            /**
             * 0.2.77 — the skip is no longer only a log line.
             *
             * Skipping keeps the rest of the rebuild alive, which is right, but it
             * leaves this type's rows unrefilled while every read goes on
             * answering from them. That is the same condition a failed
             * `projection` phase produces, so it sets the SAME per-type flag —
             * two roads, one state, one degradation rule. Only a DECLARED type
             * counts: a table with no owning module is a phantom nobody reads
             * through a type gate.
             */
            const declaredType = typeForTable.get(table);
            if (declaredType) skippedTypes.add(declaredType);
            continue;
          }
          this.db.exec(`DELETE FROM ${q(table)};`);
        }
        /**
         * 0.2.7 — `tag` is NOT cleared. `entity_tag.tag_slug` is a real FK with
         * `ON DELETE CASCADE`, enforced by the engine (`PRAGMA foreign_keys = ON`),
         * so emptying `tag` swept every assignment in the table — globally, for
         * every type, in scope or not — a few statements after the scoped DELETE
         * above had done its job correctly. Scoping that DELETE alone looks like
         * the fix and is not: it passes "the delete touched only its own types"
         * while the cascade still takes everything.
         *
         * The registry is RECONCILED instead of emptied (see `indexTagsFile`), so
         * the cascade fires only for tags that genuinely left `tags.json`. General
         * rule: a table whose clearing has effects beyond its own scope must not
         * be cleared.
         */
        this.indexTagsFile({ reconcile: true }); // tags first — so entity tag refs resolve to real rows
        for (const m of ordered) {
          for (const entity of prepared.get(m.type)?.values() ?? []) {
            if (entity && this.applyEntity(entity, false, persistUpgrades)) count += 1;
          }
        }
      })();
    // AFTER the transaction has closed — see `skippedTypes`. A rebuild that
    // skipped a declared type's table did not fail, so it reports success; what
    // it cannot claim is that the index for THAT type is complete.
    for (const type of skippedTypes) {
      this.projectionStatus?.markStale(PROJECTION_IDS.entities, type);
    }
    /**
     * 2.1.118 (M29 `ou3zx7q8`, point 7) — one summary line per type, counting
     * only the entries THIS rebuild added. A rebuild meeting the same refused
     * files again (same key) adds none and says nothing. No slugs: those are the
     * consistency report's, not the log's.
     */
    for (const [type, n] of [...newRefusals.entries()].sort(([a], [b]) => a.localeCompare(b))) {
      console.warn(
        `[entity-indexer] payload upgrade refused for ${n} ${type} file(s) — ` +
          `the files stay unchanged and those entities are not indexed`,
      );
    }
    const ms = Math.round(performance.now() - startedAt);
    console.log(`[entity-indexer] indexed ${count} entities from ${this.store.root} in ${ms}ms`);
  }

  /**
   * Read and parse every entity file of the rebuilt types, `INDEX_SLICE_FILES` at
   * a time, yielding the event loop between slices. Per type, in the rebuild's
   * dependency order; `null` marks a file that is skipped (unreadable, not
   * upgradable, or gone).
   */
  private async readSliced(
    ordered: Array<{ type: string }>,
  ): Promise<Map<string, Map<string, PreparedEntity | null>>> {
    const out = new Map<string, Map<string, PreparedEntity | null>>();
    let inSlice = 0;
    for (const m of ordered) {
      const type = m.type as RawEntityType;
      const forType = new Map<string, PreparedEntity | null>();
      out.set(type, forType);
      for (const slug of this.store.listType(type)) {
        if (inSlice === INDEX_SLICE_FILES) {
          await yieldEventLoop();
          if (this.disposed) return out; // the caller ends without a commit
          inSlice = 0;
        }
        inSlice += 1;
        forType.set(slug, this.prepareEntity(type, slug));
      }
    }
    return out;
  }

  // ─── incremental (file-watch) ─────────────────────────────────────────────

  /** M40 subscriber contract. Debounce lives in the mount, not here. */
  onChange(_scope: WatchScope, _source: string, relPath: string): void {
    this.noteTouched(relPath);
    this.indexFromWatch(relPath);
  }

  onUnlink(_scope: WatchScope, _source: string, relPath: string): Promise<void> {
    this.noteTouched(relPath);
    return this.handleUnlink(relPath);
  }

  /** Record a watched path against the `indexAll()` currently between read slices. */
  private noteTouched(relPath: string): void {
    this.touchedDuringRebuild?.add(relPath);
  }

  async handleUnlink(relPath: string): Promise<void> {
    if (this.store.isTagsFile(relPath)) {
      // A true tags.json unlink is degenerate; do NOT mass-delete tags (would
      // cascade entity_tag). Keep the current tag index; warn.
      console.warn('[entity-indexer] tags.json unlinked — keeping tag index');
      return;
    }
    const parsed = this.store.parseRelPath(relPath);
    if (!parsed) return;
    const { type, slug } = parsed;
    // 2.1.118 (M29 `ou3zx7q8`, point 4) — removing the file removes its refusal.
    this.refusals.forget(this.store.relPathFor(type, slug));
    // `getAvailable`, not `getEntity`: a file removed while its type is
    // DEACTIVATED must still have its row dropped. Gating on active-only left the
    // row behind while still broadcasting a delete — and since the rebuild no
    // longer touches inactive tables either, nothing would ever remove it.
    // A resolvable NAME is not an existing table — a module can declare one whose
    // migration never ran, which since 0.2.2 includes an envelope that failed to
    // load. `DELETE FROM` a missing table throws out of the watcher callback,
    // where nothing catches it.
    const named = this.safeTable(compositionOf(this.host.getAvailable(type))?.mainTable, type);
    const table = named && this.tableExists(named) ? named : null;
    if (!table) {
      console.warn(
        `[entity-indexer] ${relPath} unlinked but type '${type}' resolves to no table — ` +
          `the index row (if any) could not be removed`,
      );
      return; // no delete happened; do not broadcast one
    }
    this.db
      .transaction(() => {
        this.db
          .prepare(`DELETE FROM entity_tag WHERE entity_type = ? AND entity_slug = ?`)
          .run(type, slug);
        // endpoint_dto rows cascade via FK ON DELETE CASCADE.
        this.db.prepare(`DELETE FROM ${q(table)} WHERE "slug" = ?`).run(slug);
      })();
    this.ws.broadcast({ kind: 'entity:indexed', type, slug });
  }

  private indexFromWatch(relPath: string): void {
    if (this.store.isTagsFile(relPath)) {
      this.indexTagsFile();
      this.ws.broadcast({ kind: 'tag:changed', slug: '', action: 'update' });
      return;
    }
    const parsed = this.store.parseRelPath(relPath);
    if (!parsed) return;
    if (this.indexEntity(parsed.type, parsed.slug, true)) {
      // broadcast handled inside indexEntity when reindex succeeds
      return;
    }
    /**
     * 2.1.118 (M29 `m29upg001`) — a refused step keeps the entity OUT of the
     * index. A full rebuild gets that for free (it clears first); a single load
     * of a file that was indexed before and now carries a refused older payload
     * must drop the row it would otherwise leave behind.
     */
    if (this.refusals.has(this.store.relPathFor(parsed.type, parsed.slug)) && this.removeRow(parsed.type, parsed.slug)) {
      this.ws.broadcast({ kind: 'entity:indexed', type: parsed.type, slug: parsed.slug });
    }
  }

  /** Delete one entity's row (+ its tag assignments) if its table exists and holds it. */
  private removeRow(type: string, slug: string): boolean {
    const named = this.safeTable(compositionOf(this.host.getAvailable(type))?.mainTable, type);
    if (!named || !this.tableExists(named)) return false;
    let removed = 0;
    this.db
      .transaction(() => {
        this.db.prepare(`DELETE FROM entity_tag WHERE entity_type = ? AND entity_slug = ?`).run(type, slug);
        removed = this.db.prepare(`DELETE FROM ${q(named)} WHERE "slug" = ?`).run(slug).changes;
      })();
    return removed > 0;
  }

  // ─── single-entity reindex ────────────────────────────────────────────────

  /** Returns true if the entity was (re)indexed; false if skipped (inactive/error). */
  private indexEntity(type: RawEntityType, slug: string, broadcast: boolean): boolean {
    const entity = this.prepareEntity(type, slug);
    return entity !== null && this.applyEntity(entity, broadcast, true);
  }

  /**
   * The read half of a reindex: the file parsed and upgraded, nothing written.
   * `null` when the entity is skipped (inactive type, unreadable or
   * non-upgradable payload).
   */
  private prepareEntity(type: RawEntityType, slug: string): PreparedEntity | null {
    if (!this.host.getEntity(type)) return null; // inactive type
    const relPath = this.store.relPathFor(type, slug);
    this.rebuildSeen?.add(relPath);
    let snap: unknown;
    try {
      snap = this.store.read(type, slug);
    } catch (err) {
      console.warn(`[entity-indexer] skip ${type}/${slug}: ${(err as Error).message}`);
      return null;
    }

    /**
     * 0.2.9 — bring an older payload to the current shape BEFORE it reaches the
     * write path (brief item 12).
     *
     * Here and not inside `restore` because an upgrade must not look like a
     * mutation. This is a pure transform on data; everything downstream is the
     * write path that already suppresses both things a mutation would do — the
     * indexer's writer runs with `capture: false` and `versions: null`, so no
     * `entity_version` row, and `restoreEntity` puts the FILE's stamp on the
     * writer, so `updatedAt` keeps the value the file carried. Bumping a type's
     * `payloadVersion` therefore rewrites file shapes without rewriting anyone's
     * audit history.
     */
    let upgraded = false;
    const module = this.host.getEntity(type);
    if (!module) return null;
    const from = readPayloadVersion(snap);

    /**
     * 2.1.118 (M29 `ou3zx7q8`) — the refusal register, consulted BEFORE the
     * chain. Same path, same content, same chain → the refusal recorded last
     * time stands and the chain is not run again; the entity stays out of the
     * index without a word. Any change of the file or of the chain is a new key.
     */
    let key: string | null = null;
    let fingerprint: string | null = null;
    if (from < module.payloadVersion) {
      try {
        fingerprint = this.store.hashOf(type, slug);
      } catch {
        fingerprint = null; // unreadable for hashing: run the chain, register nothing
      }
      if (fingerprint !== null) {
        key = refusalKey(relPath, fingerprint, {
          type,
          payloadVersion: module.payloadVersion,
          packageVersion: this.host.packageVersionOf?.(type) ?? null,
        });
        if (this.refusals.lookup(relPath, key)) return null;
      }
    }

    let outcome: ReturnType<typeof runUpgradeChain>;
    try {
      outcome = runUpgradeChain(module, snap as SnapshotData, from);
    } catch (err) {
      // Not a refusal (the chain reports those as a value) but a defect around
      // it: skip the entity, keep its siblings, as an unreadable file is.
      console.warn(`[entity-indexer] skip ${type}/${slug}: ${(err as Error).message}`);
      return null;
    }
    if (!outcome.ok) {
      /**
       * A refused step: the file stays on disk unchanged, the entity stays out
       * of the index — and this is NOT a failed reindex, so nothing marks the
       * type stale (`m29idx001`, Stan świeżości). One entity refused must not
       * abort the rebuild of its siblings either.
       */
      const entry = entryFromRefusal(outcome.refusal, slug, relPath);
      const isNew = key !== null ? this.refusals.record(relPath, key, entry, fingerprint) : true;
      if (isNew) {
        if (this.rebuildRefusals) {
          this.rebuildRefusals.set(type, (this.rebuildRefusals.get(type) ?? 0) + 1);
        } else {
          console.warn(`[entity-indexer] ${refusalSentence(outcome.refusal, slug)}`);
        }
      }
      return null;
    }
    // The chain went through, or had nothing to do (the file is at the current
    // version — e.g. rewritten under its slug, the repair path of M29
    // `m29edge1`): no refusal stands for this path any more.
    this.refusals.forget(relPath);
    snap = stripPayloadVersion(outcome.data);
    upgraded = outcome.upgraded;
    for (const warning of outcome.warnings) {
      console.warn(`[entity-indexer] ${type}/${slug}: ${warning}`);
    }
    return { type, slug, snap, upgraded };
  }

  /** The write half of a reindex: restore the prepared payload into the index. */
  private applyEntity(
    { type, slug, snap, upgraded }: PreparedEntity,
    broadcast: boolean,
    persistUpgrades: boolean,
  ): boolean {
    try {
      // 0.2.2: `restore` no longer throws when a type has no registered entity
      // service — it returns `{op:'noop'}` so one unwritable type cannot abort a
      // whole restore. That makes a NOOP indistinguishable from a successful
      // index unless we check: without this, a type whose `backend.service` slot
      // is missing (or whose mount never called `registerEntityService`) reports
      // `indexed N entities` with zero warnings while its table — just emptied by
      // the clear pass — stays empty and every read of it comes back blank.
      const result = this.host.restore(type, snap, this.indexCtx());
      if (result.op === 'noop' && result.entity === null) {
        console.warn(
          `[entity-indexer] skip ${type}/${slug}: ` +
            (result.warnings?.join('; ') ?? 'restore reported noop with no entity'),
        );
        return false;
      }
      /**
       * W13-05 (criterion 13.3-02, M29 `m29edge1`) — a restore that SUCCEEDED
       * can still have skipped part of the entity: a ref-collection junction row
       * (`linkedDtos[]` → `endpoint_dto`) whose target slug has no file is left
       * out by the projection write instead of tripping the FK and aborting the
       * rebuild. The write reports each skip as a warning on its result; the
       * indexer is where that warning is logged, otherwise the row vanishes from
       * the index without a word. (The projection write already prefixes each
       * warning with `<type>/<slug>:`.)
       */
      for (const warning of result.warnings ?? []) {
        console.warn(`[entity-indexer] ${warning}`);
      }
    } catch (err) {
      console.warn(`[entity-indexer] restore failed ${type}/${slug}: ${(err as Error).message}`);
      return false;
    }
    /**
     * 0.2.4 — the file's timestamps are authoritative, so verify they actually
     * landed. `host.restore` already put them on the writer, and the six in-repo
     * services honour that; this catches the types whose SQL predates the rule.
     */
    const stamp = readSystemFields(snap);
    // `expectServiceWrote` — the restore above DID run a service mutation with
    // this stamp on the writer, so a surviving mismatch is the service ignoring
    // it, which is exactly what the warning claims.
    if (stamp) projectStamp(this.db, this.host, type, slug, stamp, { expectServiceWrote: true });

    /**
     * Rewrite the file ONCE, after the upgraded payload has actually landed.
     *
     * Idempotence needs no bookkeeping: `persist` stamps the current
     * `payloadVersion`, so the next read short-circuits in `upgradePayload` and
     * this branch is never reached again for this file. Deliberately after the
     * stamp projection above, so the regenerated file carries the timestamps the
     * old one did rather than the ones a mid-restore row briefly held.
     */
    if (upgraded && persistUpgrades) {
      try {
        this.store.persist(type, slug);
      } catch (err) {
        // The index is correct either way; the file is merely still in the old
        // shape and will be upgraded again next boot. Not worth failing an index.
        console.warn(`[entity-indexer] ${type}/${slug}: upgraded payload but could not rewrite the file: ${(err as Error).message}`);
      }
    }

    // M29 `m29idx001`: `{ kind: 'entity:indexed', type, slug }`, nothing more —
    // `this.ws` is the project's emitter, so it reaches this project's room only.
    if (broadcast) this.ws.broadcast({ kind: 'entity:indexed', type, slug });
    return true;
  }

  /**
   * Project `tags.json` onto the `tag` table.
   *
   * `reconcile: true` (the full rebuild) additionally DELETES the slugs that have
   * disappeared from the file — the half of the rebuild that used to be done by
   * emptying the table first. Reconciling is not the same operation: emptying
   * cascaded `entity_tag` away for every tag, reconciling cascades only for the
   * ones actually removed.
   *
   * The watch path leaves `reconcile` off. It is handed ONE changed file and has
   * no way to tell "this tag was deleted" from "this write has not landed yet",
   * and a wrong guess there cascades away real assignments; the next full rebuild
   * settles it.
   */
  private indexTagsFile(opts: { reconcile?: boolean } = {}): void {
    let tags;
    try {
      tags = this.store.readTags();
    } catch (err) {
      console.warn(`[entity-indexer] tags.json parse failed: ${(err as Error).message}`);
      return;
    }
    // `readTags()` answers `[]` for an absent file too. Reconciling against a file
    // that is not there would delete the whole registry (and cascade every
    // assignment) on a project that has not exported its tags to text yet.
    const reconcile = opts.reconcile === true && this.store.tagsFileExists();
    const upsert = this.db.prepare(
      `INSERT INTO tag (slug, name, color, description) VALUES (?, ?, ?, ?)
         ON CONFLICT(slug) DO UPDATE SET name = excluded.name, color = excluded.color, description = excluded.description`,
    );
    this.db
      .transaction(() => {
        for (const t of tags) upsert.run(t.slug, t.name, t.color ?? null, t.description ?? null);
        if (!reconcile) return;
        const slugs = tags.map((t) => t.slug);
        if (slugs.length === 0) {
          // An EMPTY `tags.json` does not authorize emptying the registry. The
          // reconcile below deletes what the file no longer lists; with nothing
          // listed that degenerates into the unscoped `DELETE FROM tag` this
          // whole change exists to remove — and it would cascade away every
          // assignment in the project, including the ones the scoped DELETE
          // above deliberately spared. A truncated or mid-write file is
          // indistinguishable from a deliberately emptied one, and the two cost
          // wildly different amounts to get wrong: a stale tag row survives
          // until the next real edit (Tag CRUD already removes rows at deletion
          // time), whereas a wrong wipe takes data no file describes any more.
          console.warn(
            '[entity-indexer] tags.json lists no tags — skipping the registry reconcile ' +
              'rather than emptying `tag` (a cleared registry cascades every tag assignment away)',
          );
          return;
        }
        this.db
          .prepare(`DELETE FROM tag WHERE slug NOT IN (${slugs.map(() => '?').join(', ')})`)
          .run(...slugs);
      })();
  }
}
