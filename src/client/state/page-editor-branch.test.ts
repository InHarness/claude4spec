import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { previewFileTypeOf } from './htmlViewer.js';
import { setProjectRegistry } from '../lib/root-kind.js';
import { hasSourcesSubject } from '../lib/capabilities.js';

const ROUTER_SRC = readFileSync(fileURLToPath(new URL('../router.tsx', import.meta.url)), 'utf-8');

/**
 * 2.1.89 (ui-view `page-editor`, M50 `l5editor`): the page route's render branch
 * follows the tree node's `fileType` (the root kind's file map, as
 * `PagesService.walk` builds `PageNode.fileType`), not the extension:
 * `markdown` → the editor, `html` → the HTML viewer, `code` → the code viewer.
 */
describe('page route render branch by fileType (2.1.89)', () => {
  afterEach(() => setProjectRegistry(undefined, undefined));
  it('[entity:page-editor] the branch is chosen by fileType: a `.md` of the code root is `code` (not the editor), a `.ts` of a page root is not `code`', () => {
    // A Codebase project: the registry (config) carries the subject `sources`.
    setProjectRegistry([{ id: 'pages', name: 'Pages', dir: 'pages', kind: 'pages', builtin: true }], ['sources']);
    expect(previewFileTypeOf('sources', 'README.md')).toBe('code');
    expect(previewFileTypeOf('sources', 'img/logo.svg')).toBe('html');
    expect(previewFileTypeOf('pages', 'notes.md')).toBe('markdown');
    expect(previewFileTypeOf('pages', 'mock.html')).toBe('html');
    const body = ROUTER_SRC.slice(ROUTER_SRC.indexOf('function PageRouteBody('));
    expect(body).toMatch(/previewFileTypeOf\(rootId, path\) === 'code' && hasSources[\s\S]*?<CodeViewer /);
    expect(body).toMatch(/previewFileTypeOf\(rootId, path\) === 'html'[\s\S]*?<HtmlViewer /);
    expect(body).not.toMatch(/\.endsWith\('\.html'\)|\.endsWith\('\.md'\)/);
  });

  it('[M50 0p15a2js] the `code` branch needs the subject `sources`, not a project type: without it there is no code preview', () => {
    // A project with pages and entities but without `sources` (any type): the
    // registry holds no code root, so no node of it is `fileType: code`.
    setProjectRegistry([{ id: 'pages', name: 'Pages', dir: 'pages', kind: 'pages', builtin: true }], ['pages', 'entities']);
    expect(previewFileTypeOf('sources', 'README.md')).not.toBe('code');
    expect(previewFileTypeOf('sources', 'src/index.ts')).not.toBe('code');
    // The router's guard reads the subject itself.
    expect(hasSourcesSubject(['pages', 'entities'])).toBe(false);
    expect(hasSourcesSubject(['pages', 'sources'])).toBe(true);
    expect(hasSourcesSubject(['sources'])).toBe(true);
    const body = ROUTER_SRC.slice(ROUTER_SRC.indexOf('function PageRouteBody('));
    expect(body).toMatch(/const hasSources = hasSourcesSubject\(config\?\.capabilities\)/);
    expect(body).not.toMatch(/projectType|config\?\.type\b/);
  });
});
