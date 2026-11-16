import fs from 'node:fs';
import path from 'node:path';
import { globToRegExp, type KindDeclaration } from '../../shared/root-kinds.js';
import { hasDotSegment } from '../../shared/page-files.js';

/**
 * 2.1.89 (M02 `l13model0`, snippet `page-root-runtime-construction`) — the
 * namespace of a registry root: the files under its `dir` minus the kind's
 * `exclusions`. A kind without `exclusions` keeps the dot rule (no subtree
 * through a dot-segment). A kind with `exclusions` replaces the dot rule with
 * its list, and the value `.gitignore` adds the patterns of the root's
 * `.gitignore`. The exclusions hold for the tree, the walker, the observation
 * (the predicate goes to the M40 mount) and the content operations.
 */

/** The value of `exclusions` that brings in the root's `.gitignore` patterns. */
export const GITIGNORE_EXCLUSION = '.gitignore';

export interface RootNamespace {
  readonly rootId: string;
  /** Does the kind's `exclusions` list `.gitignore` — a change of that file re-computes the namespace and re-mounts. */
  readonly followsGitignore: boolean;
  /**
   * True when `relPath` (relative to the root's dir) lies outside the namespace.
   * `isDir` — the path is a directory, so a pattern naming its subtree
   * (`node_modules/**`, a `.gitignore` `build/`) covers the directory itself.
   */
  excludes(relPath: string, isDir?: boolean): boolean;
  /** Re-read the root's `.gitignore` (no-op without `followsGitignore`). True when its patterns changed. */
  reload(): boolean;
}

/**
 * The `.gitignore` lines of a root as globs of {@link globToRegExp}, relative to
 * the root's dir. A pattern without an inner `/` matches at any depth; a leading
 * `/` anchors it at the root; a trailing `/` names a directory only; an ignored
 * directory takes its subtree with it.
 *
 * ASSUMPTION:dev-0892 — only the `.gitignore` at the root's dir is read (not
 * nested ones) and negations (`!pattern`) are not applied.
 */
export function gitignoreGlobs(text: string): string[] {
  const out: string[] = [];
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.replace(/\s+$/, '');
    if (line === '' || line.startsWith('#') || line.startsWith('!')) continue;
    let p = line.startsWith('\\') ? line.slice(1) : line;
    const dirOnly = p.endsWith('/');
    if (dirOnly) p = p.replace(/\/+$/, '');
    const anchored = p.includes('/');
    p = p.replace(/^\/+/, '');
    if (p === '') continue;
    const base = anchored || p.startsWith('**/') ? p : `**/${p}`;
    if (!dirOnly) out.push(base);
    out.push(`${base}/**`);
  }
  return out;
}

function readGitignore(absDir: string): string {
  try {
    return fs.readFileSync(path.join(absDir, GITIGNORE_EXCLUSION), 'utf-8');
  } catch {
    return '';
  }
}

/**
 * `namespaceExclusions(kind, root)` of the snippet: the kind's exclusions (+ the
 * root's `.gitignore`), or the dot rule when the kind declares none.
 */
export function namespaceExclusions(
  kind: Pick<KindDeclaration, 'exclusions'>,
  root: { id: string; dir: string },
  cwd: string,
): RootNamespace {
  const list = kind.exclusions;
  if (list === undefined) {
    return {
      rootId: root.id,
      followsGitignore: false,
      excludes: (relPath) => relPath !== '' && hasDotSegment(relPath),
      reload: () => false,
    };
  }
  const absDir = path.resolve(cwd, root.dir);
  const followsGitignore = list.includes(GITIGNORE_EXCLUSION);
  const declared = list.filter((p) => p !== GITIGNORE_EXCLUSION).map((p) => globToRegExp(p));
  let ignoreText = followsGitignore ? readGitignore(absDir) : '';
  let ignored = gitignoreGlobs(ignoreText).map((p) => globToRegExp(p));
  const test = (p: string): boolean => declared.some((re) => re.test(p)) || ignored.some((re) => re.test(p));
  return {
    rootId: root.id,
    followsGitignore,
    excludes: (relPath, isDir = false) => {
      const p = relPath.replace(/\\/g, '/');
      if (p === '') return false;
      return test(p) || (isDir && test(`${p}/`));
    },
    reload: () => {
      if (!followsGitignore) return false;
      const next = readGitignore(absDir);
      if (next === ignoreText) return false;
      ignoreText = next;
      ignored = gitignoreGlobs(next).map((p) => globToRegExp(p));
      return true;
    },
  };
}
