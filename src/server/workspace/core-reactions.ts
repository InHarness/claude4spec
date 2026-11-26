import { defineReaction, type ReactionHandler } from '../fs/reactions.js';
import type { WatchSubscriber } from '../fs/watcher.js';
import { fileChangedNotifier, planUpdatedNotifier } from '../fs/notifications.js';
import type { WsEmitter } from '../ws/project-emitter.js';
import { BASE_REACTION_ID, SIDEBAR_REDUCER_ID } from '../../shared/root-kinds.js';

/**
 * 2.1.8 — the definitions of the reactions the core modules own, registered
 * once per process when this module is first imported (process start: the
 * server imports it through the project-context factory).
 *
 * Each definition declares its acceptance contract — the file-map formats it
 * runs on and the reactions it requires on the same kind — and a factory that
 * builds the handler from a project's {@link CoreReactionContext}. The owner of
 * each reaction is named in its id (`m06-…` is the sections module, M06).
 * Binding them to sources is the root-registry implementor's job, in the
 * context build; nothing here mounts or subscribes. The page reactions (M06,
 * M08, M14, M17) take `rootId` from the binding's input, never from the source
 * name.
 */
export interface CoreReactionContext {
  ws: WsEmitter;
  /** M02 */
  frontmatterIndexer: WatchSubscriber;
  /** M06 — the write-back for a source: roots whose kind also selects the section indexer mint against `section_index` (project-wide), the others per file. */
  anchorInjectionFor(source: string): ReactionHandler;
  /** M06 */
  sectionIndexer: ReactionHandler;
  /** M08 */
  todosIndexer: ReactionHandler;
  /** M14 */
  linkIndexer: ReactionHandler;
  /** M17 */
  versionCapture: ReactionHandler;
  /** M29 */
  entityIndexer: WatchSubscriber;
  /** M29 */
  releaseIndexer: WatchSubscriber;
  /**
   * M02 (2.1.9, `x6avfb5q`) — the sidebar-reducer projection. Optional because
   * only a context whose registry has a kind declaring a reducer binds it; a
   * binding without it fails fast.
   */
  sidebarReducer?: ReactionHandler;
}

const NOOP: WatchSubscriber = { onChange: () => {}, onUnlink: () => {} };

let registered = false;

/** Idempotent: the definitions are registered once per process. */
export function registerCoreReactions(): void {
  if (registered) return;
  registered = true;

  // M02 — the base reaction, bound on every registry root (no kind can opt out).
  // It accepts EVERY file-map format, so a change of any file of any root is
  // announced — also the `text` entries of the `sources` kind (M62), which a
  // narrower list would filter out at the binding.
  defineReaction<CoreReactionContext>({
    id: BASE_REACTION_ID,
    phase: 'notification',
    accepts: ['markdown', 'json', 'raw', 'text'],
    factory: (ctx) => fileChangedNotifier(ctx.ws),
  });

  // M02 — frontmatter projection (own writes and watcher), with initial sync and
  // `file:frontmatter-changed`.
  defineReaction<CoreReactionContext>({
    id: 'm02-frontmatter-indexer',
    phase: 'projection',
    accepts: ['markdown'],
    factory: (ctx) => ctx.frontmatterIndexer,
  });

  // M02 (2.1.9, `x6avfb5q`) — `m02-sidebar-reducer`: recomputes the accordion
  // array of a root whose kind declares a reducer in its `sidebar` field. Bound
  // by the L13 implementor (step 5), not through the kind's reaction list.
  // Acceptance: every file-map entry (the path set); frontmatter is read only
  // from markdown entries matching the reducer's glob, which the handler applies
  // itself. Runs after the frontmatter indexer where that one is bound, so it
  // reads the fresh record.
  defineReaction<CoreReactionContext>({
    id: SIDEBAR_REDUCER_ID,
    phase: 'projection',
    after: ['m02-frontmatter-indexer'],
    accepts: ['markdown', 'json', 'raw'],
    factory: (ctx) => {
      if (!ctx.sidebarReducer) throw new Error('[m02] m02-sidebar-reducer bound in a context without a sidebar reducer handler');
      return ctx.sidebarReducer;
    },
  });

  // M06 — `<!-- anchor: … -->` lines above headings the section parser returned
  // (never inside a code block, never into the frontmatter block), written once
  // with `suppress()` before the write. Write-back phase: before `projection` and
  // `capture`, so the index and the snapshot see the anchors. Occupancy is
  // checked in `section_index` on kinds that also select the section indexer,
  // within the file on kinds with injection alone (plans).
  defineReaction<CoreReactionContext>({
    id: 'm06-anchor-injection',
    phase: 'write-back',
    accepts: ['markdown'],
    factory: (ctx) => ({
      onChange: (scope, source, relPath, origin, input) =>
        ctx.anchorInjectionFor(source).onChange(scope, source, relPath, origin, input),
      onUnlink: (scope, source, relPath, origin, input) =>
        ctx.anchorInjectionFor(source).onUnlink(scope, source, relPath, origin, input),
    }),
  });

  // M06 — `section_index` + `section_entity_link`, the 8-step pass over a file
  // the injection has already anchored. Requires anchor injection on the same
  // kind (the index is keyed by anchor) and `references = true` (the indexer
  // builds `section_entity_link`, part of the reference graph).
  defineReaction<CoreReactionContext>({
    id: 'm06-section-indexer',
    phase: 'projection',
    accepts: ['markdown'],
    requires: ['m06-anchor-injection'],
    requiresFlags: ['references'],
    factory: (ctx) => ctx.sectionIndexer,
  });

  // M08 — `TodosIndexerService`, in-memory `(rootId, path)`, `todos:changed`.
  defineReaction<CoreReactionContext>({
    id: 'm08-todos-indexer',
    phase: 'projection',
    accepts: ['markdown'],
    factory: (ctx) => ctx.todosIndexer,
  });

  // M14 — the link index runs after the section indexer where that one is bound.
  defineReaction<CoreReactionContext>({
    id: 'm14-link-indexer',
    phase: 'projection',
    after: ['m06-section-indexer'],
    accepts: ['markdown'],
    factory: (ctx) => ctx.linkIndexer,
  });

  // M14 — `@a.md` → `@b.md` after a move. A move is not observable from a single
  // file event, so the watcher-side handler does nothing; the binding is what
  // admits a root to `renameSync` (the move primitive's propagation).
  defineReaction<CoreReactionContext>({
    id: 'm14-rename-sync',
    phase: 'write-back',
    accepts: ['markdown'],
    factory: () => NOOP,
  });

  // M17 — a `file_version` row via `FileVersionService`, keyed `(rootId, path)`,
  // after every write-back so the version carries the anchors. Accepts the
  // file-map entries whose version track is `file_version`, in any format;
  // entries of another track (`entity_version`, `HEAD`, `none` — e.g. `.html`
  // in a pages root) are skipped. Capture covers every accepted entry; narrowing
  // to `pages`-kind roots happens only at `assignToRelease()`.
  defineReaction<CoreReactionContext>({
    id: 'm17-capture',
    phase: 'capture',
    after: ['write-back'],
    accepts: ['markdown', 'json', 'raw'],
    acceptsTracks: ['file_version'],
    factory: (ctx) => ctx.versionCapture,
  });

  // M10 (m10ws000, 2.1.14) — selected by the `plans` kind. Acceptance: markdown
  // with the plan contract; requirements: none — the version number in the
  // payload comes from the `recordVersion` `PlanService` calls itself (M10
  // jo0r7uh9), not from the `capture` phase. Order: independent, own phase
  // `notification`; no `after: [capture]` — `notification` runs before
  // `capture`, and a dependency on a later phase is a DAG validation error
  // (M40 v90cvq22). The plan write goes with the chain switched off (M42
  // 544jcpq5), so neither the watcher nor an in-band chain fires this
  // definition for the service's own write: it carries the acceptance contract
  // and the event shape; the service broadcasts `plan:updated` itself, after its
  // own `recordVersion`. An outside edit is announced by the base `file:changed`.
  defineReaction<CoreReactionContext>({
    id: 'm10-plan-updated',
    phase: 'notification',
    accepts: ['markdown'],
    factory: (ctx) => planUpdatedNotifier(ctx.ws),
  });

  // M29 (m29idx001) — entity files → incremental reindex. M29 mounts no source:
  // the L13 implementor mounts the `entities` root's source and binds this
  // definition there because the `entities` kind selects it. Acceptance: json —
  // both entries of the kind's file map, `tags.json` (track `HEAD`) and entity
  // files `*/*.json` (`<type>/<slug>.json`, track `entity_version`); the binding's
  // filter is that map, so no other file of the source reaches the indexer.
  // No requirements. `rootId` arrives as the binding's input — the kind has one
  // root, so it is always `entities` — and the projection keys its state as
  // `(type, slug)` derived from the path.
  defineReaction<CoreReactionContext>({
    id: 'm29-entity-indexer',
    phase: 'projection',
    accepts: ['json'],
    factory: (ctx) => ctx.entityIndexer,
  });

  // M29 (m29idx001) — rebuilds the `spec_release` cache from the `releases`
  // root's files. Acceptance: json of a release metadata record (`<slug>.json`);
  // other files of the source are skipped. No requirements. `rootId` arrives as
  // the binding's input (`releases`); the cache keys on the `slug` derived from
  // the path. Which source it is bound to is chosen by the `releases` kind (M17).
  defineReaction<CoreReactionContext>({
    id: 'm29-release-cache',
    phase: 'projection',
    accepts: ['json'],
    factory: (ctx) => ctx.releaseIndexer,
  });
}
