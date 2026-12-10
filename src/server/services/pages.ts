import fs from 'node:fs/promises';
import path from 'node:path';
import matter from 'gray-matter';
import type { PageContent, PageDetail, PageNode, PageWriteInput, PageSearchHit } from '../../shared/types.js';
import { PAGES_KIND, fileMapEntryOf } from '../../shared/root-kinds.js';
import type { RecordStore } from '../fs/record-store.js';
import type { MarkdownRecord } from '../fs/record-adapters.js';
import type { MultiFileOperation } from '../fs/multi-file-operation.js';
import { MarkdownFileStore } from './markdown-file-store.js';
import { DomainError } from './tags.js';

/** M02 `e16qvg1n`: frontmatter `type` values the page tree hides (briefs, patches). */
const HIDDEN_TREE_TYPES: ReadonlySet<string | null> = new Set(['brief', 'patch']);

export { MarkdownFileStore } from './markdown-file-store.js';

/**
 * 2.1.6 — M02's frontmatter parser for readers that must not fail on a broken
 * block: the parsed YAML keys of a frontmatter block (fences included), or
 * `undefined` when the YAML does not parse. A syntax error is an absence of
 * `fields`, never an error of the read — the literal block is what lets the
 * caller repair it.
 */
export function parseFrontmatterFields(block: string): Record<string, unknown> | undefined {
  try {
    // `{}` as options bypasses gray-matter's string-keyed cache, whose entries
    // are shared mutable objects.
    return { ...((matter(block, {}).data ?? {}) as Record<string, unknown>) };
  } catch {
    return undefined;
  }
}

/** The root a facade serves — a registry root with a facade (or a user-root record). */
export interface PagesRootRef {
  id: string;
  dir: string;
}

/**
 * 2.1.8 — M02's FACADE (D9) over the `MarkdownFileStore` primitive,
 * `new PagesService({ root, store })`. 2.1.9: the facade of the roots with a
 * tree in the sidebar — built by the registry loop for every root whose kind's
 * `sidebar` is not `hidden` (`root-registry-runtime.ts`); there is no
 * `PagesService` outside them — the system roots `plans` / `briefs` / `patches`
 * (`sidebar: hidden`) get the bare store. The facade adds the tree resolution
 * (`listTree`, `fileType` from the root kind's file map) on top of the store's
 * CRUD + frontmatter + sha256, which it forwards unchanged.
 *
 * The positional `(cwd, dir, rootId)` form builds its own store — no production
 * code uses it any more (the discovery reader builds `{ root, store }` too). It
 * stays for the colocated test rigs of `pages` roots, which have no registry
 * loop; a rig for a system root builds the bare `MarkdownFileStore` instead.
 */
export class PagesService {
  readonly store: MarkdownFileStore;
  /** Absolute directory of the root (the store's). */
  readonly root: string;
  /** Registry id of the root (with a facade) this facade serves. */
  readonly rootId: string;
  /**
   * 2.1.89 (M02 `m02multidir`) — the facade of a root whose kind has
   * `zapis = nie`: it gives the tree and the file reads, and every write through
   * it refuses `ROOT_NOT_WRITABLE` before it touches a file. 2.1.134 (M02
   * `m02l13001`): the gate sits here, on the generic content operations, and
   * not in the store's write primitive — a write outside them (the code writes
   * of `brief_implementation`) goes to the primitive past this facade.
   */
  readonly readOnly: boolean;

  constructor(opts: { root: PagesRootRef; store: MarkdownFileStore; readOnly?: boolean });
  constructor(cwd: string, pagesDir: string, rootId: string);
  constructor(
    a: string | { root: PagesRootRef; store: MarkdownFileStore; readOnly?: boolean },
    pagesDir?: string,
    rootId?: string,
  ) {
    // 0.2.101: no `'pages'` defaults — a service constructed without an explicit
    // root would serve whatever directory that literal happens to name today.
    if (typeof a === 'string') {
      this.store = new MarkdownFileStore({ cwd: a, dir: pagesDir!, rootId: rootId! });
    } else {
      if (a.store.rootId !== a.root.id) {
        throw new Error(`[m02] facade for root '${a.root.id}' over the store of '${a.store.rootId}'`);
      }
      this.store = a.store;
    }
    this.root = this.store.root;
    this.rootId = this.store.rootId;
    this.readOnly = typeof a === 'string' ? false : a.readOnly === true;
  }

  /**
   * 2.1.89 — `ROOT_NOT_WRITABLE` on a read-only facade. The page write
   * operations call it before anything reads or writes the file; the facade's
   * own `write` / `remove` call it too, so no write path gets around it.
   */
  assertWritable(): void {
    if (this.readOnly) {
      throw new DomainError(
        'ROOT_NOT_WRITABLE',
        `root '${this.rootId}' is read-only — its kind does not accept writes`,
        'the files of this root are only read; write pages in a root of kind pages',
      );
    }
  }

  /** The M42 record store the primitive writes through (see `MarkdownFileStore.records`). */
  get records(): RecordStore<MarkdownRecord> | null {
    return this.store.records;
  }
  set records(records: RecordStore<MarkdownRecord> | null) {
    this.store.records = records;
  }

  // ── tree resolution (the facade's own) ─────────────────────────────────────

  /**
   * The root's page tree. M02 `e16qvg1n` (hidden-tree filter): a markdown file
   * whose frontmatter `type` is `'brief'` or `'patch'` is left out — briefs and
   * patches render under OTHERS through M21/M23, never as pages, even when one
   * lies in a pages directory. `{ includeBriefs: true }` returns everything.
   */
  async listTree(opts: { includeBriefs?: boolean } = {}): Promise<PageNode[]> {
    await this.ensureRoot();
    return await this.walk(this.root, '', opts.includeBriefs === true);
  }

  // ── forwarded to the primitive ─────────────────────────────────────────────

  get kind(): MarkdownFileStore['kind'] {
    return this.store.kind;
  }
  // Not dead surface: the facade stands in for a `MarkdownFileStore` where a
  // writer takes one (`SectionsRootWriteDeps.pages`), so it forwards the
  // primitive's exclusion members too.
  get exclude(): MarkdownFileStore['exclude'] {
    return this.store.exclude;
  }
  excludes(relPath: string, isDir = false): boolean {
    return this.store.excludes(relPath, isDir);
  }
  servesPath(relPath: string): boolean {
    return this.store.servesPath(relPath);
  }
  ensureRoot(): Promise<void> {
    return this.store.ensureRoot();
  }
  listMarkdownFiles(): Promise<string[]> {
    return this.store.listMarkdownFiles();
  }
  listMarkdownFilesReadonly(): Promise<string[]> {
    return this.store.listMarkdownFilesReadonly();
  }
  read(relPath: string): Promise<PageContent> {
    return this.store.read(relPath);
  }
  readDetail(relPath: string): Promise<PageDetail> {
    return this.store.readDetail(relPath);
  }
  readRaw(relPath: string): Promise<string> {
    return this.store.readRaw(relPath);
  }
  stat(relPath: string): Promise<{ size: number; mtimeMs: number }> {
    return this.store.stat(relPath);
  }
  async write(relPath: string, input: PageWriteInput, op?: MultiFileOperation): Promise<PageContent> {
    this.assertWritable();
    return await this.store.write(relPath, input, op);
  }
  async remove(relPath: string): Promise<void> {
    this.assertWritable();
    await this.store.remove(relPath);
  }
  search(query: string, limit = 50): Promise<PageSearchHit[]> {
    return this.store.search(query, limit);
  }
  exists(relPath: string): Promise<boolean> {
    return this.store.exists(relPath);
  }

  private async walk(dir: string, relPrefix: string, includeBriefs: boolean): Promise<PageNode[]> {
    const entries = await fs.readdir(dir, { withFileTypes: true });
    // Children sort by frontmatter `order` ascending, then alphabetically by name.
    // Folders and raw (.html) entries carry no order (Infinity) — there is no
    // folder-ordering mechanism and a raw entry has no frontmatter.
    //
    // 2.1.8 (M02 `e16qvg1n`): a file's `fileType` follows the file map of the
    // root's kind (2.1.9: any kind with a facade; `pages` for the positional test
    // rigs, which carry no kind), not a hard-coded extension list — a markdown entry is
    // `fileType='markdown'`, the raw entry (`.html`, track `none`) is
    // `fileType='html'`: shown in the tree, previewed by M30, never a page.
    // 2.1.89: a `text` entry (the `sources` kind's catch-all) is
    // `fileType='code'` — the read-only code preview.
    const items: { node: PageNode; order: number }[] = [];
    for (const entry of entries) {
      const rel = relPrefix ? `${relPrefix}/${entry.name}` : entry.name;
      // 2.1.89 — the root's namespace: the kind's exclusions, else the dot rule.
      if (this.store.excludes(rel, entry.isDirectory())) continue;
      if (entry.isDirectory()) {
        const children = await this.walk(path.join(dir, entry.name), rel, includeBriefs);
        items.push({ node: { type: 'folder', name: entry.name, path: rel, children }, order: Infinity });
        continue;
      }
      if (!entry.isFile()) continue;
      const mapEntry = fileMapEntryOf(this.store.kind ?? PAGES_KIND, rel);
      if (mapEntry?.format === 'markdown') {
        const { order, type } = await this.readTreeMeta(path.join(dir, entry.name));
        if (!includeBriefs && HIDDEN_TREE_TYPES.has(type)) continue;
        items.push({ node: { type: 'file', name: entry.name, path: rel, fileType: 'markdown' }, order });
      } else if (mapEntry?.format === 'raw') {
        // M30: raw entries are read-only previews served via /api/static/*.
        // ASSUMPTION:dev-0501 — a raw entry that is not `.html` (2.1.9: a file
        // inside a `skills` package, or loose in that root) is listed the same way.
        items.push({ node: { type: 'file', name: entry.name, path: rel, fileType: 'html' }, order: Infinity });
      } else if (mapEntry?.format === 'text') {
        items.push({ node: { type: 'file', name: entry.name, path: rel, fileType: 'code' }, order: Infinity });
      }
    }
    items.sort((a, b) =>
      a.order !== b.order ? a.order - b.order : a.node.name.localeCompare(b.node.name),
    );
    return items.map((i) => i.node);
  }

  /**
   * Read the tree's frontmatter fields from a markdown file: the numeric `order`
   * (Infinity if absent/invalid) and the string `type` (null if absent).
   */
  private async readTreeMeta(abs: string): Promise<{ order: number; type: string | null }> {
    try {
      const data = matter(await fs.readFile(abs, 'utf-8')).data as Record<string, unknown>;
      const o = data?.['order'];
      const t = data?.['type'];
      return { order: typeof o === 'number' ? o : Infinity, type: typeof t === 'string' ? t : null };
    } catch {
      return { order: Infinity, type: null };
    }
  }
}
