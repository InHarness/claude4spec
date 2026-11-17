import type { PageNode } from './types.js';

/**
 * Page file-extension classification (M02 `e16qvg1n`). `.md` and `.mdx` are one
 * markdown class — both edited in tiptap, section-indexed (M06), reference-
 * validated (M19) and versioned (M17). `.html` is a read-only preview (M30).
 *
 * The `.md`/`.mdx` distinction is purely an icon affordance derived from the file
 * NAME, never from `fileType` (both map to `fileType='markdown'`).
 */
export const MARKDOWN_PAGE_EXTENSIONS = ['.md', '.mdx'] as const;

/** True when a path/name is a markdown page (`.md` or `.mdx`). */
export function isMarkdownPath(p: string): boolean {
  return MARKDOWN_PAGE_EXTENSIONS.some((ext) => p.endsWith(ext));
}

/** The markdown extension of a name (`'md'` | `'mdx'`), or null if not markdown. */
export function markdownExtension(name: string): 'md' | 'mdx' | null {
  if (name.endsWith('.mdx')) return 'mdx';
  if (name.endsWith('.md')) return 'md';
  return null;
}

/** True when any `/`-or-`\`-separated segment of a path starts with `.` — the
 *  convention page walking, watching, release diffing, and root-overlap
 *  validation all use to mean "not a page". Accepts either separator so
 *  callers can pass POSIX-normalized (`/`) or OS-native (`path.sep`) paths. */
export function hasDotSegment(relPath: string): boolean {
  return relPath.split(/[/\\]/).some((seg) => seg.startsWith('.'));
}

/** Shared PageNode-tree walkers (App.tsx/Sidebar.tsx counting, M02 landing chain, ...). */

/** Total number of `type: 'file'` nodes in a tree, recursively. */
export function countFiles(nodes: PageNode[]): number {
  let n = 0;
  for (const node of nodes) {
    if (node.type === 'file') n++;
    else if (node.children) n += countFiles(node.children);
  }
  return n;
}

/** Depth-first first `type: 'file'` node — callers pass an already-sorted tree. */
export function firstLeaf(nodes: PageNode[]): PageNode | null {
  for (const n of nodes) {
    if (n.type === 'file') return n;
    if (n.children) {
      const found = firstLeaf(n.children);
      if (found) return found;
    }
  }
  return null;
}

/** True when some node in the tree has this exact `path`, recursively. */
export function pathExistsInTree(nodes: PageNode[], path: string): boolean {
  for (const n of nodes) {
    if (n.type === 'file' && n.path === path) return true;
    if (n.children && pathExistsInTree(n.children, path)) return true;
  }
  return false;
}

/**
 * M02 `e16qvg1n` step 4 — the default page of one directory level: its
 * `index.md`, else its `index.mdx`; when both exist `index.md` wins (explicit
 * tie-break). Non-recursive, name matched case-insensitively. The base
 * mechanism of the directory-default resolver; the landing chain reuses it for
 * the base root's top level (`4dcvgivu`).
 */
export function findIndexFile(nodes: PageNode[]): PageNode | null {
  let mdx: PageNode | null = null;
  for (const n of nodes) {
    if (n.type !== 'file') continue;
    const lower = n.name.toLowerCase();
    if (lower === 'index.md') return n;
    if (lower === 'index.mdx' && !mdx) mdx = n;
  }
  return mdx;
}

/**
 * M02 `e16qvg1n` — the directory-default resolver: a path naming a FOLDER of the
 * tree resolves to that folder's default page ({@link findIndexFile}), so
 * navigating to a directory opens its `index.md`. `null` when the path is not a
 * folder of the tree, or the folder has no index page.
 */
export function resolveDirectoryDefault(nodes: PageNode[], dirPath: string): string | null {
  const target = dirPath.replace(/\/+$/, '');
  const find = (level: PageNode[]): PageNode | null => {
    for (const n of level) {
      if (n.type !== 'folder') continue;
      if (n.path === target) return n;
      if (n.children && (target.startsWith(`${n.path}/`))) {
        const hit = find(n.children);
        if (hit) return hit;
      }
    }
    return null;
  };
  const folder = target === '' ? null : find(nodes);
  if (!folder) return null;
  return findIndexFile(folder.children ?? [])?.path ?? null;
}
