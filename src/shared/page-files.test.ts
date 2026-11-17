import { describe, expect, it } from 'vitest';
import {
  findIndexFile,
  isMarkdownPath,
  markdownExtension,
  MARKDOWN_PAGE_EXTENSIONS,
  resolveDirectoryDefault,
} from './page-files.js';
import type { PageNode } from './types.js';

const file = (p: string): PageNode => ({ type: 'file', name: p.split('/').pop()!, path: p, fileType: 'markdown' });
const folder = (p: string, children: PageNode[]): PageNode => ({ type: 'folder', name: p.split('/').pop()!, path: p, children });

describe('page-files', () => {
  it('treats .md and .mdx as markdown, nothing else', () => {
    expect(isMarkdownPath('a/b/foo.md')).toBe(true);
    expect(isMarkdownPath('foo.mdx')).toBe(true);
    expect(isMarkdownPath('foo.html')).toBe(false);
    expect(isMarkdownPath('foo.txt')).toBe(false);
    expect(isMarkdownPath('foo')).toBe(false);
  });

  it('derives the icon extension from the name', () => {
    expect(markdownExtension('guide.md')).toBe('md');
    expect(markdownExtension('guide.mdx')).toBe('mdx');
    expect(markdownExtension('preview.html')).toBeNull();
  });

  it('exposes both markdown extensions', () => {
    expect([...MARKDOWN_PAGE_EXTENSIONS]).toEqual(['.md', '.mdx']);
  });
});

describe('directory-default resolver (M02 e16qvg1n)', () => {
  it('[ac:ac-directory-default-resolver-katalog-zawi] a directory holding index.md resolves to that page; navigating to the directory path opens index.md — independently of .mdx', () => {
    const tree: PageNode[] = [
      file('index.md'),
      folder('modules', [file('modules/m01-auth.md'), file('modules/index.md'), file('modules/zz.md')]),
      folder('guides', [folder('guides/setup', [file('guides/setup/a.md'), file('guides/setup/INDEX.md')])]),
      folder('empty', [file('empty/notes.md')]),
    ];
    // The folder's default page, whatever its position among the children.
    expect(resolveDirectoryDefault(tree, 'modules')).toBe('modules/index.md');
    expect(resolveDirectoryDefault(tree, 'modules/')).toBe('modules/index.md');
    // Nested folders too, the name matched case-insensitively.
    expect(resolveDirectoryDefault(tree, 'guides/setup')).toBe('guides/setup/INDEX.md');
    // A folder with no index page, a path that is a file and a path absent from the tree: no default.
    expect(resolveDirectoryDefault(tree, 'empty')).toBeNull();
    expect(resolveDirectoryDefault(tree, 'modules/m01-auth.md')).toBeNull();
    expect(resolveDirectoryDefault(tree, 'nope')).toBeNull();
    // The base mechanism needs no .mdx anywhere in the tree.
    expect(JSON.stringify(tree)).not.toContain('.mdx');
  });

  it('[ac:ac-index-mdx-jest-strona-domyslna-katalog] index.mdx is the directory default when there is no index.md; with both, index.md wins', () => {
    const onlyMdx = [folder('docs', [file('docs/a.md'), file('docs/index.mdx')])];
    expect(resolveDirectoryDefault(onlyMdx, 'docs')).toBe('docs/index.mdx');
    // Both present, in either order: the explicit tie-break picks index.md.
    for (const children of [
      [file('docs/index.mdx'), file('docs/index.md')],
      [file('docs/index.md'), file('docs/index.mdx')],
    ]) {
      expect(resolveDirectoryDefault([folder('docs', children)], 'docs')).toBe('docs/index.md');
      expect(findIndexFile(children)?.path).toBe('docs/index.md');
    }
    expect(findIndexFile([file('index.mdx')])?.path).toBe('index.mdx');
  });
});
