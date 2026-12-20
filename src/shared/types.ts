import type { ProjectionScope, ProjectionState } from './projection-status.js';
import type { UserRootKind } from './root-kinds.js';
export type PageNodeType = 'file' | 'folder';

/**
 * M30: discriminator for a `type='file'` node. Missing ⇒ `'markdown'` (backward
 * compatible). It follows the FORMAT of the root kind's file-map entry, not the
 * extension: markdown → `'markdown'`, raw → `'html'` (the read-only preview),
 * 2.1.89 text → `'code'` (the read-only code preview, M02 `e16qvg1n`).
 */
export type PageFileType = 'markdown' | 'html' | 'code';

export interface PageNode {
  type: PageNodeType;
  name: string;
  path: string;
  children?: PageNode[];
  /** M30: only for `type='file'`. Raw (`'html'`) and text (`'code'`) entries are read-only previews, excluded from indexing/versioning. */
  fileType?: PageFileType;
}

export interface PageContent {
  path: string;
  frontmatter: Record<string, unknown>;
  body: string;
  /**
   * 0.2.15 — sha256 of the FULL file (frontmatter included) as read.
   *
   * Added because `expectedHash` became mandatory on `update_page`: a reader
   * that cannot obtain a hash has no legal way to write. The editor is the
   * caller this is for — it reads through this shape and had, until now, nothing
   * to arm the guard with, which is why the guard had been left optional.
   */
  hash: string;
  /**
   * 2.1.9 — present only when the file opens with a frontmatter block whose YAML
   * does not parse: the literal block (fences included). `frontmatter` is then
   * `{}` and `body` is what follows the block. The page editor writes the block
   * back verbatim in front of its body, so a broken header (an invalid skill
   * package, M52) is editable rather than unreadable or silently dropped.
   */
  frontmatterRaw?: string;
}

/**
 * 2.1.6 — DTO `page-detail`: what `GET /api/pages/:rootId/*` answers — M02's own
 * read for the editor, not a rendering of the agent-facing `get_page` (which has
 * no REST channel). `content` is the WHOLE file byte for byte: frontmatter in the
 * text, anchor lines in place, XML tags unexpanded. `hash` is the sha256 of that
 * same file — the value `get_page` returns and the one the editor sends back as
 * `expectedHash`. No budget, no cut, no `truncated`/`hasMore`/`total` and no
 * section listing: the editor writes the file back whole.
 *
 * `frontmatter` and `body` stay alongside as the editor's split of the same
 * read, so it keeps writing through `PUT` without re-parsing the file itself.
 */
export interface PageDetail extends PageContent {
  rootId: string;
  /**
   * 2.1.17 — the page's label: `frontmatter.title` → first H1 → `path`. With a
   * header whose YAML does not parse, `frontmatter` is `{}` and the label comes
   * from the H1 (the literal block rides in `frontmatterRaw`).
   */
  title: string;
  content: string;
}

/**
 * What `PUT /api/pages/:rootId/<path>` answers with: what the caller could not
 * have predicted, and nothing it already had. Deliberately NOT `PageContent` —
 * see the echo-free rule in `server/services/page-write.ts`.
 *
 * No `content` (since 0.2.88): the write-back phase injects anchors, so the bytes on
 * disk are not the bytes sent, and a caller that needs them re-reads the page.
 * `changedAnchors` diffs disk-before against disk-after, so it cannot tell the
 * caller whether its own text still matches.
 */
export interface PageWriteAck {
  hash: string;
  version: number;
  changedAnchors: string[];
  /** 2.1.6 — anchors the write removed, when it removed any. */
  droppedAnchors?: string[];
}

/**
 * What `POST /api/pages/:rootId/move` answers with.
 *
 * `hash` is deliberately the SAME value the page had before the move: the
 * content is relocated by an atomic rename and never re-serialized, so nothing
 * about it changed. It is reported anyway because the caller needs it to arm its
 * next write at the new path, and re-reading a file it just moved to get a value
 * it already held would be a round trip for nothing.
 *
 * No `content`: a move is the one write that never reads what it writes.
 */
export interface PageMoveAck {
  rootId: string;
  /** The NEW path. */
  path: string;
  hash: string;
  version: number;
  /**
   * The citation rewrite that followed the move — reported, never thrown. The
   * move had already committed when it ran, so a failure here leaves the page
   * moved and some `@old/path.md` unrewritten; `error` says so instead of
   * turning a completed move into an error the caller would undo nothing for.
   */
  citationSync: { rewritten: string[]; error?: string };
}

export interface PageWriteInput {
  frontmatter?: Record<string, unknown>;
  body: string;
}

export interface PageSearchHit {
  path: string;
  line: number;
  snippet: string;
  matchesPath: boolean;
}

/** M49 (`7xmafzkd`) — what happened to a thread, the `change` of `thread:changed`. */
export type ThreadChange = 'created' | 'updated' | 'turn-started' | 'turn-settled' | 'read' | 'deleted';

/** What a CRUD write did to its subject — the `action` of `entity:changed` / `tag:changed`. */
export type WsChangeAction = 'create' | 'update' | 'delete';

/**
 * 2.1.16 (M50 `8h2a734u`) — why a project's context was disposed, when the SPA
 * must NOT treat it as the M31 "reload the page" signal.
 */
export type ProjectDisposedReason = 'activation-changed';

/** Options an invalidation carries down to the disposed context's `project:disposed`. */
export interface ContextInvalidation {
  reason?: ProjectDisposedReason;
}

export type WsEvent =
  | { kind: 'file:changed'; event: 'add' | 'change' | 'unlink'; path: string; rootId: string; origin: 'server' | 'external' }
  /**
   * 0.2.106 (M49) — `action` says what the write did to `slug`. A write that only
   * touched a relation of the entity (a DTO link, a tag assignment) is `update`.
   */
  | { kind: 'entity:changed'; entityType: string; slug: string; action: WsChangeAction }
  /**
   * M40 0.2.76 — a `projection`-phase reaction failed twice on one path, so the
   * projection it owns is out of step with the file.
   *
   * The signal only STATES the fact. M40 does not know what the projection's
   * owner will do with it, and neither marking a projection stale nor enforcing
   * staleness (refusing to serve coordinates from a marked one) is closed in
   * this release; nor is the UI warning.
   */
  | { kind: 'projection:stale'; source: string; path: string; subscription: string }
  /**
   * 0.2.77 — a projection changed freshness. The fifth server→client event, and
   * the half `projection:stale` above deliberately left open.
   *
   * `projection:stale` is M40 REPORTING a reaction that failed twice; this is the
   * projection's OWNER stating what it decided that means. Only the owner can:
   * M40 does not know how many artifacts somebody else's projection divides into,
   * so it cannot say whether one bad page poisons the whole thing.
   *
   * Emitted in BOTH directions — the return to `fresh` is what takes the banner
   * down. The client invalidates the index-status cache key on it; nothing polls.
   */
  | {
      kind: 'index:status-changed';
      projection: string;
      state: ProjectionState;
      /** Present only with `state: 'stale'`: `'global'` or the marked artifacts. */
      scope?: ProjectionScope;
    }
  // M29: emitted by EntityIndexerService after a file-watch reindex (external
  // edit / git pull / self-write that slipped past suppress) and after an
  // unlink removed the row — the same `{ type, slug }` either way (M29
  // `m29idx001`), to the WS room of the entity's project only. Boot
  // indexAll() does NOT emit (runs before listen()).
  | { kind: 'entity:indexed'; type: string; slug: string }
  /** `slug: ''` with `action: 'update'` — the watcher re-read tags wholesale. */
  | { kind: 'tag:changed'; slug: string; action: WsChangeAction }
  | { kind: 'section:indexed'; rootId: string; pagePath: string; anchors: string[] }
  | { kind: 'todos:changed'; rootId?: string; pagePath?: string }
  | { kind: 'pageLinks:changed'; rootId?: string; sourcePath?: string }
  | { kind: 'page:renamed'; from: string; to: string }
  /**
   * A plan changed. `planPath` is the routing key AND the only cache-invalidation
   * key — `threadId` never is, and must not be used as one.
   *
   * 0.2.15 — `threadId` is NULLABLE, and means the AUTHOR of this write, not the
   * owner of the plan. A plan has no owning thread: several can attach to one
   * (N:1), and the generic `PATCH /api/artifacts/plan/…/frontmatter` route has
   * no thread at all. `null` is the single representation of "no thread" — an
   * empty string is forbidden, and substituting the most-recently-attached
   * thread is forbidden too, because a consumer cannot tell a real author from
   * a guess and will attribute the write to someone who did not make it.
   *
   * Also emitted for a frontmatter-only write, which does NOT bump `version` —
   * so a consumer cannot infer a new version from having received the event.
   */
  | {
      kind: 'plan:updated';
      planPath: string;
      threadId: string | null;
      version: number;
      changedBy: 'agent' | 'user' | 'system';
    }
  /**
   * 2.1.9 (M02 `m02l13001`, M49) — the accordion array of a root whose kind's
   * `sidebar` declares a reducer changed after a recompute (also after a context
   * rebuild). The client refetches `GET /api/sidebar-accordions`.
   */
  | { kind: 'sidebar:accordions-changed'; rootId: string }
  /**
   * 2.1.10 (M49 `7xmafzkd`, M28) — after every M28 operation that changes refs
   * or HEAD: release commit, "pull" commit, project commit (`commitProject`), push, fetch, sync, checkout. `headChanged` = the current branch's HEAD
   * moved or the branch switched (sync `fast-forwarded`/`merged`, checkout
   * `switched`). The server emits the event first and THEN invalidates the
   * project's `ProjectContext` (M31 reload contract), so `project:disposed` may
   * follow it. The client refetches `GET /api/git/status`; on `headChanged`
   * from another client's operation it reloads the project route
   * (`src/client/lib/git-ws.ts`). 2.1.64 — `threadId`: the agent thread whose
   * turn made the change (`run_remote` publishing its plan); a tab showing
   * that thread does not reload under its own turn.
   */
  | { kind: 'git:status-changed'; headChanged: boolean; threadId?: string }
  /**
   * M49 (`7xmafzkd`), M05 — the state of a top-level thread visible on the thread
   * list changed. Goes to the project room like the rest; child threads never
   * emit it. When and with which `change` it is emitted is M05's to say.
   */
  | { kind: 'thread:changed'; threadId: string; change: ThreadChange }
  /**
   * M49 (`7xmafzkd`), M05 (`zyaxeyh8`) — a thread was found to need attention
   * (rested, unread and standing on a person after the grace period). Scope
   * `każdy pokój` (`every-room`): it reaches the room of every project, so the
   * payload carries the project's identity — the receiving room does not say
   * where the event came from, and `threadId` is unique only within a project.
   */
  | {
      kind: 'thread:attention';
      projectId: string;
      projectName: string;
      threadId: string;
      title: string;
      /** The settle is the write of a question awaiting an answer. */
      awaitingInput: boolean;
      /** The moment of the settle (`last_settled_at`). */
      settledAt: string;
      /** The thread's pins; each may be `null`. */
      planPath: string | null;
      briefPath: string | null;
      patchPath: string | null;
    }
  | { kind: 'release:created'; releaseId: number; name: string }
  | { kind: 'release:updated'; releaseId: number; name: string }
  // M21 Briefs / M02 frontmatter indexer
  | { kind: 'pages:frontmatter-changed'; path: string; rootId: string }
  | { kind: 'briefs:changed'; path?: string; origin?: 'server' | 'external' }
  // M23 Patches
  | { kind: 'patches:changed'; path?: string }
  // 0.1.127 M36/M10: plans, filesystem-backed like briefs/patches.
  | { kind: 'plans:changed'; path?: string }
  | { kind: 'hello'; ts: number }
  // M31: sent to a room right before its sockets close (context invalidated/removed).
  // 2.1.16 (M50 `8h2a734u`): `reason: 'activation-changed'` — the context was
  // rebuilt because a Settings → Entities save changed which entity types are
  // active (a Trust plugins answer sends no reason). The SPA keeps the page:
  // the acting tab re-applies activation itself, other tabs keep theirs until a
  // reload. Without a reason the SPA reloads (the M31 contract).
  | { kind: 'project:disposed'; reason?: ProjectDisposedReason }
  // M33 phase 3: a plugin in the effective pool was installed/removed/edited on
  // disk and hot-reloaded (no process restart). The client invalidates the
  // plugin's React Query keys, refetches the frontend-manifest + import-map, and
  // remounts the plugin's frontend (editor extensions) WITHOUT resetting the
  // open document. `tier` distinguishes a base (workspace/npm) reload from a
  // project-local overlay reload.
  | { kind: 'plugin:reloaded'; name: string; version: string; tier: 'base' | 'overlay' };

// 0.1.96 multiroot: a file is keyed by `(rootId, path)`. 2.1.8: `rootId` is
// always the id of a ROOT REGISTRY entry — a user root (`kind: pages`) or one of
// the five system roots, whose id is `systemRootId(kind)` (root-kinds.ts). There
// are no per-artifact root-id literals: ask `systemRootId` or the store's rootId.

/**
 * A user root from `config.json` → `roots[]`. 2.1.169 (M01 `nai0sy86`): the
 * entry is complete or invalid — `id`, `name`, `dir` (a cwd-relative path,
 * validated path-safe) and the mandatory `kind` (`pages` or `sources`, no
 * default); a `pages` entry also carries `builtin`, which marks the single base
 * root, and an entry of another kind never does. Behaviour comes from the
 * root's KIND (`src/shared/root-kinds.ts`), never from per-root flags.
 */
export interface Root {
  id: string;
  name: string;
  dir: string;
  kind: UserRootKind;
  /** Present on a `pages` entry only. */
  builtin?: boolean;
}

/**
 * 2.1.169 — the root record a facade (or a reference-only reader) keeps: the
 * root's own `config.roots[]` entry when it comes from the configuration, or a
 * code-source root's `id`, `name`, `dir` and `builtin` — such a record carries
 * NO `kind` (its registry kind sits beside it, outside the `config.roots[]`
 * kinds). Every {@link Root} is one.
 */
export type FacadeRoot = Omit<Root, 'kind'> & { kind?: UserRootKind };

/**
 * 2.1.9 — DTO `sidebar-accordion`: one accordion of the sidebar's page tree, an
 * element of the ordered array `GET /api/sidebar-accordions` answers (in
 * `{ data }`). The array's order is the accordions' order in the sidebar.
 */
export interface SidebarAccordion {
  /** The root the accordion comes from; with `key` it keys the UI's expanded state. */
  rootId: string;
  /** Stable accordion id, unique within the root's array. */
  key: string;
  /** The accordion's label. */
  label: string;
  /** Subtree within the root, relative to its `dir`; `''` = the whole root. */
  path: string;
}

export interface TodoHit {
  /** 0.1.96: which root this page belongs to. */
  rootId: string;
  pagePath: string;
  line: number;
  col: number;
  comment: string;
  anchor: string;
}

export interface TodoCounts {
  byPath: Record<string, number>;
  total: number;
}
