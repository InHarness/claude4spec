// @vitest-environment happy-dom
/**
 * 2.1.89 (M50 `8h2a734u`, `0p15a2js`; M62 `uyjyjg68`, `ppy5esvs`) — the sidebar
 * of a Codebase project (capabilities `['sources']`, the host registry's own
 * entry): a `Code` accordion with the code directory's tree, no ELEMENTS, the
 * `Skróty` slot with Briefs and Releases and no OTHERS link (2.1.193; the
 * "Spec briefs" item left with the view `spec-briefs-list`); and after a branch switch outside C4S the tree shows the target
 * branch's files through the live-update socket, without a page reload.
 *
 * The accordion array is the registry's own (`registryList` + `accordionCase`,
 * what `GET /api/sidebar-accordions` serves for the code root — 2.1.169: the
 * `roots[]` entry `{ id: code, kind: sources }`); the tree
 * comes over `fetch` through the real `usePages`, and `file:changed` reaches it
 * through the real `useFileWatcher` over a stand-in WebSocket.
 *
 * 2.2.8 (M50 `0p15a2js`, brief §14): the sidebar's items drop out by subject,
 * never by project type — the retired "Codebase sidebar has no ELEMENTS" and
 * "Codebase OTHERS has no Briefs" cases are rewritten below on the subjects
 * `entities`, `pages` and `briefs`.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, createElement, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  accordionCase,
  admittedUserRootKinds,
  enforceAccordionRules,
  registryList,
  sidebarReducerOf,
} from '../../shared/root-kinds.js';
import type { PageNode, Root as ConfigRoot, SidebarAccordion } from '../../shared/types.js';

/** 2.1.169 (M02 `l13model0`): the code root is a `config.roots[]` entry with `kind: sources`. */
const CODE_ROOTS: ConfigRoot[] = [{ id: 'code', name: 'Code', dir: '.', kind: 'sources' }];
/** The `roots[]` of the rendered project; {@link CODE_ROOTS} unless a test sets several code roots. */
let codeRoots: ConfigRoot[] = CODE_ROOTS;
/** Trees of further code roots, by root id (`GET /pages/<rootId>`). */
const otherTrees: Record<string, PageNode[]> = {
  frontend: [{ type: 'file', name: 'index.tsx', path: 'index.tsx', fileType: 'code' }] as PageNode[],
  api: [{ type: 'file', name: 'server.ts', path: 'server.ts', fileType: 'code' }] as PageNode[],
};

/**
 * The registry of a project with these capabilities over {@link CODE_ROOTS} (the kinds it admits only).
 * 2.2.20 (M02 `l13model0`): built over the project's Capability Model (type items +
 * `inEveryType` subjects), as the server's registry is — a `code` kind's root is
 * present only with its subject.
 */
function registryOf(capabilities: string[]) {
  const caps = capabilityModelOf(capabilities);
  const admitted = admittedUserRootKinds(caps);
  return registryList(codeRoots.filter((r) => admitted.includes(r.kind)), caps);
}

const h = vi.hoisted(() => ({
  config: undefined as undefined | { projectType: string; capabilities: string[] },
  tree: [] as unknown[],
  /** 2.1.96: the `skills` root's tree (`GET /pages/skills`); `[]` = no package. */
  skillsTree: [] as PageNode[],
  treeFetches: 0,
  sockets: [] as Array<{ onmessage: ((e: { data: string }) => void) | null }>,
  reloads: 0,
}));

vi.mock('@tanstack/react-router', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@tanstack/react-router')>();
  return {
    ...actual,
    Link: ({ to, params, role, children }: { to: string; params?: { rootId?: string; _splat?: string }; role?: string; children?: ReactNode }) =>
      createElement('a', { href: params?._splat ? `/space/${params.rootId}/${params._splat}` : to, role }, children),
    useNavigate: () => () => {},
    useRouterState: ({ select }: { select: (s: { location: { pathname: string } }) => unknown }) =>
      select({ location: { pathname: '/' } }),
  };
});

vi.mock('../hooks/useConfig.js', async () => {
  const { hasEntitiesCapability } = await import('../lib/capabilities.js');
  return {
    useRoots: () => [],
    useBaseRootId: () => null,
    useElementsMenuLayout: () => ({ ready: true, layout: undefined }),
    useConfig: () => ({ data: h.config }),
    useHasEntities: () => hasEntitiesCapability(h.config?.capabilities),
  };
});

// The accordion array as the registry implementor computes it for the project.
vi.mock('../hooks/usePages.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('../hooks/usePages.js')>();
  return {
    ...real,
    useSidebarAccordions: () => ({ data: accordionsOf(h.config?.capabilities ?? []), isSuccess: true }),
    usePagesSearch: () => ({ data: [], isFetching: false }),
  };
});
vi.mock('./ProjectSwitcher.js', () => ({ ProjectSwitcher: () => null }));
vi.mock('../lib/project-reload.js', () => ({ reloadProjectRoute: () => void (h.reloads += 1) }));

import { Sidebar } from './Sidebar.js';
import { useFileWatcher } from '../hooks/useFileWatcher.js';
import { setProjectRegistry } from '../lib/root-kind.js';
import { HOST_PROJECT_TYPE_ENTRIES } from '../../server/project-types/entries.js';
import { typeItemsOf } from '../../server/project-types/registry.js';
import { capabilityModelOf } from '../../server/project-types/capabilities.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

/** Every file path of a tree, root-relative. */
function treePaths(nodes: readonly PageNode[]): string[] {
  return nodes.flatMap((n) => (n.type === 'file' ? [n.path] : treePaths(n.children ?? [])));
}

/**
 * The accordion array as the registry implementor computes it: the `sources`
 * root's `accordion` case, and (2.1.96) the `skills` root through its kind's
 * reducer over the root's content — the `SKILL.md` titles as their frontmatter.
 */
function accordionsOf(capabilities: string[]): SidebarAccordion[] {
  return registryOf(capabilities).flatMap((r): SidebarAccordion[] => {
    if (r.kind === 'sources') return accordionCase(r, 'accordion').map((a) => ({ rootId: r.id, ...a }));
    if (r.kind !== 'skills') return [];
    const reducer = sidebarReducerOf(r.kind)!;
    const paths = treePaths(h.skillsTree);
    const frontmatter = new Map(
      paths.filter((p) => /^[^/]+\/SKILL\.md$/.test(p)).map((p) => [p, { title: SKILL_TITLES[p] }] as const),
    );
    return enforceAccordionRules(reducer.reduce({ paths, frontmatter })).map((a) => ({ rootId: r.id, ...a }));
  });
}

/** The `title` of each package's `SKILL.md` in {@link SKILLS_TREE}. */
const SKILL_TITLES: Record<string, string> = { 'release-notes/SKILL.md': 'Release notes' };

/** The `skills` root with one package, `release-notes` (SKILL.md and one subfile). */
const SKILLS_TREE: PageNode[] = [
  {
    type: 'folder',
    name: 'release-notes',
    path: 'release-notes',
    children: [
      { type: 'file', name: 'SKILL.md', path: 'release-notes/SKILL.md', fileType: 'markdown' },
      { type: 'folder', name: 'workflows', path: 'release-notes/workflows', children: [
        { type: 'file', name: 'draft.md', path: 'release-notes/workflows/draft.md', fileType: 'markdown' },
      ] },
    ],
  },
] as PageNode[];

function codebaseConfig() {
  const entry = HOST_PROJECT_TYPE_ENTRIES.find((e) => e.slug === 'codebase')!;
  return { projectType: 'codebase', capabilities: typeItemsOf(entry) };
}

const MAIN_TREE: PageNode[] = [
  { type: 'folder', name: 'src', path: 'src', children: [{ type: 'file', name: 'main.ts', path: 'src/main.ts', fileType: 'code' }] },
  { type: 'file', name: 'package.json', path: 'package.json', fileType: 'code' },
];
const FEATURE_TREE: PageNode[] = [
  {
    type: 'folder',
    name: 'src',
    path: 'src',
    children: [
      { type: 'file', name: 'feature.ts', path: 'src/feature.ts', fileType: 'code' },
      { type: 'file', name: 'main.ts', path: 'src/main.ts', fileType: 'code' },
    ],
  },
  { type: 'file', name: 'package.json', path: 'package.json', fileType: 'code' },
];

class FakeSocket {
  onopen: (() => void) | null = null;
  onmessage: ((e: { data: string }) => void) | null = null;
  onclose: (() => void) | null = null;
  onerror: (() => void) | null = null;
  constructor() {
    h.sockets.push(this);
  }
  close() {}
}

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  h.config = codebaseConfig();
  codeRoots = CODE_ROOTS;
  // `useConfig` is mocked: set the registry mirror its read would set.
  setProjectRegistry(CODE_ROOTS, h.config.capabilities);
  h.tree = MAIN_TREE;
  h.skillsTree = [];
  h.treeFetches = 0;
  h.sockets = [];
  h.reloads = 0;
  vi.stubGlobal('WebSocket', FakeSocket);
  vi.stubGlobal('fetch', async (url: string) => {
    if (String(url).endsWith('/pages/skills')) {
      return new Response(JSON.stringify({ tree: h.skillsTree }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }
    for (const [id, tree] of Object.entries(otherTrees)) {
      if (String(url).endsWith(`/pages/${id}`)) {
        return new Response(JSON.stringify({ tree }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
    }
    if (String(url).endsWith('/pages/code')) {
      h.treeFetches += 1;
      return new Response(JSON.stringify({ tree: h.tree }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }
    return new Response(JSON.stringify({ data: [] }), { status: 200, headers: { 'Content-Type': 'application/json' } });
  });
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
  setProjectRegistry(undefined, undefined);
});

async function flush(ms = 0) {
  for (let i = 0; i < 5; i++) {
    await act(async () => {
      await new Promise((r) => setTimeout(r, ms));
    });
  }
}

function Shell() {
  useFileWatcher();
  return createElement(Sidebar, {
    width: 300,
    cwdPath: '/work/code',
    projectName: 'Code',
    headerLoading: false,
    entityCounts: {},
    todoCount: 0,
    todoCountByPath: {},
    brokenLinkCount: 0,
    unresolvedMentionCount: 0,
  });
}

async function renderShell() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  act(() => {
    root.render(createElement(QueryClientProvider, { client: qc }, createElement(Shell)));
  });
  await flush();
}

const fileLinks = () => Array.from(host.querySelectorAll<HTMLAnchorElement>('a[href^="/space/code/"]')).map((a) => a.getAttribute('href'));

describe('M50 — the sidebar of a Codebase project (2.1.89)', () => {
  it('[ac:ac-pasek-boczny-projektu-codebase-ma-ako] the sidebar has a `Code` accordion whose tree is the code directory, each file a link to its preview on the page route', async () => {
    await renderShell();
    const accordion = Array.from(host.querySelectorAll('button[title]')).find((b) => b.getAttribute('title') === 'Code');
    expect(accordion).toBeDefined();
    expect(accordion!.textContent).toContain('Code');
    expect(fileLinks()).toEqual(['/space/code/src/main.ts', '/space/code/package.json']);
    expect(host.textContent).toContain('src');
    // A code file is a read-only preview: no row menu (no rename).
    expect(host.querySelector('button[aria-label="Actions for main.ts"]')).toBeNull();
  });

  it('[ac:ac-dwa-wpisy-config-roots-z-kind-sources] two `roots[]` entries of kind `sources` give two accordions labelled by their `name`, in `roots[]` order, each with its own tree', async () => {
    codeRoots = [
      { id: 'frontend', name: 'Frontend app', dir: 'frontend', kind: 'sources' },
      { id: 'api', name: 'API server', dir: 'api', kind: 'sources' },
    ];
    setProjectRegistry(codeRoots, h.config!.capabilities);
    await renderShell();
    const titles = Array.from(host.querySelectorAll('button[title]'))
      .map((b) => b.getAttribute('title'))
      .filter((t) => t === 'Frontend app' || t === 'API server');
    expect(titles).toEqual(['Frontend app', 'API server']);
    const links = Array.from(host.querySelectorAll<HTMLAnchorElement>('a[href^="/space/"]')).map((a) => a.getAttribute('href'));
    expect(links).toContain('/space/frontend/index.tsx');
    expect(links).toContain('/space/api/server.ts');
    expect(links.indexOf('/space/frontend/index.tsx')).toBeLessThan(links.indexOf('/space/api/server.ts'));
  });

  it('[ac:m50-no-elements-without-entities] without the subject `entities` the sidebar has no ELEMENTS section — no heading, no list, no "no types configured" message', async () => {
    expect(h.config!.capabilities).not.toContain('entities');
    await renderShell();
    const aside = host.querySelector('aside')!;
    expect(Array.from(aside.querySelectorAll('span')).some((s) => s.textContent === 'Elements')).toBe(false);
    expect(aside.querySelector('[data-elements-list]')).toBeNull();
    expect(host.textContent).not.toContain('No entity types configured.');
  });

  it('[section:0p15a2js] the ELEMENTS section follows the subject `entities`, not the project type: a `codebase` project config with `entities` has it', async () => {
    h.config = { projectType: 'codebase', capabilities: [...h.config!.capabilities, 'entities'] };
    await renderShell();
    const aside = host.querySelector('aside')!;
    expect(Array.from(aside.querySelectorAll('span')).some((s) => s.textContent === 'Elements')).toBe(true);
    expect(aside.querySelector('[data-elements-list]')).not.toBeNull();
  });

  it('[ac:ac-projekt-bez-przedmiotu-pages-nie-ma-p] [section:rmykknrt] without `pages` the page-tree group with accordions of other kinds stays, its header has no `+` and there is no page search', async () => {
    expect(h.config!.capabilities).not.toContain('pages');
    await renderShell();
    const headers = () =>
      Array.from(host.querySelectorAll('aside span.uppercase.tracking-wider')).map((s) => s.textContent);
    expect(headers()).toContain('Pages');
    expect(host.querySelector('[data-page-tree-slot]')).not.toBeNull();
    expect(host.querySelector('button[title="New page"]')).toBeNull();
    expect(host.querySelector('input[placeholder="Search pages…"]')).toBeNull();
    act(() => root.unmount());
    root = createRoot(host);
    // The same accordions with the subject `pages`: the header carries the `+`.
    h.config = { projectType: 'codebase', capabilities: [...h.config!.capabilities, 'pages'] };
    await renderShell();
    expect(headers()).toContain('Pages');
    expect(host.querySelector('button[title="New page"]')).not.toBeNull();
  });

  it('[ac:ac-w-projekcie-typu-codebase-slot-skroty] with `briefs` and without `plans` the `Skróty` slot carries Briefs and Releases; without `pages` and `entities` and without a runner host OTHERS has no item (so no link); no link to /spec-briefs', async () => {
    expect(h.config!.capabilities).toContain('briefs');
    for (const subject of ['plans', 'pages', 'entities']) expect(h.config!.capabilities).not.toContain(subject);
    await renderShell();
    const slot = host.querySelector('[data-shortcuts-slot]')!;
    expect(Array.from(slot.querySelectorAll('a')).map((a) => a.getAttribute('href'))).toEqual(['/briefs', '/releases']);
    const trigger = Array.from(host.querySelectorAll<HTMLButtonElement>('button[aria-haspopup="menu"]')).find((b) =>
      b.textContent?.includes('OTHERS'),
    );
    expect(trigger).toBeUndefined();
    expect(host.querySelector('a[href="/spec-briefs"]')).toBeNull();
  });

  it('[ac:ac-po-przelaczeniu-galezi-poza-c4s-drzew] after a branch switch outside C4S (the watcher\'s `file:changed` of the `sources` root, no `headChanged`) the Code tree shows the target branch\'s files, without a page reload', async () => {
    await renderShell();
    expect(fileLinks()).not.toContain('/space/code/src/feature.ts');
    const fetchesBefore = h.treeFetches;
    // `git checkout feature` in a terminal: the files change on disk, the
    // watcher announces each one; C4S itself moved no HEAD.
    h.tree = FEATURE_TREE;
    const socket = h.sockets.at(-1)!;
    act(() => {
      socket.onmessage!({ data: JSON.stringify({ kind: 'file:changed', event: 'add', path: 'src/feature.ts', rootId: 'code', origin: 'external' }) });
      socket.onmessage!({ data: JSON.stringify({ kind: 'file:changed', event: 'change', path: 'src/main.ts', rootId: 'code', origin: 'external' }) });
    });
    await flush(150);
    await flush(150);
    expect(h.treeFetches).toBeGreaterThan(fetchesBefore);
    expect(fileLinks()).toEqual(['/space/code/src/feature.ts', '/space/code/src/main.ts', '/space/code/package.json']);
    expect(h.reloads).toBe(0);
    // No "changed externally" dialog is raised for a code file.
    const { useFileEventsStore } = await import('../state/fileEvents.js');
    expect(JSON.stringify(useFileEventsStore.getState())).not.toContain('src/main.ts');
  });
});

/**
 * 2.1.96 (M52 `i5frb6it`, L13; M62 `kerdl3xv`) — the `skills` root exists in every
 * project type, the Codebase one included: the `code_reader` agent may write a
 * package of the project's own skills there, and the sidebar shows it.
 */
describe('M52 — the skills root in the sidebar of a Codebase project (2.1.96)', () => {
  it('[ac:ac-sidebar-projektu-typu-codebase-pokazu] the sidebar of a Codebase project shows the accordion of a skill package from the `skills` root', async () => {
    // The registry of a Codebase project carries the `skills` root beside the code root (kind `sources`).
    expect(registryOf(h.config!.capabilities).map((r) => r.id)).toEqual(expect.arrayContaining(['skills', 'code']));
    h.skillsTree = SKILLS_TREE;
    await renderShell();
    const titles = Array.from(host.querySelectorAll('button[title]')).map((b) => b.getAttribute('title'));
    // One accordion per package, labelled by its SKILL.md title, beside the Code accordion.
    expect(titles).toContain('Release notes');
    expect(titles).toContain('Code');
    const accordion = Array.from(host.querySelectorAll('button[title]')).find((b) => b.getAttribute('title') === 'Release notes')!;
    expect(accordion.textContent).toContain('Release notes');
    // Its subtree is the package directory: its files link to the `skills` root.
    const skillLinks = Array.from(host.querySelectorAll<HTMLAnchorElement>('a[href^="/space/skills/"]')).map((a) => a.getAttribute('href'));
    expect(skillLinks).toContain('/space/skills/release-notes/SKILL.md');
  });

  it('without a package the `skills` root has no accordion — the Code accordion alone', async () => {
    await renderShell();
    const titles = Array.from(host.querySelectorAll('button[title]')).map((b) => b.getAttribute('title'));
    expect(titles).not.toContain('Release notes');
    expect(titles).toContain('Code');
  });
});
