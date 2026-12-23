// @vitest-environment happy-dom
/**
 * 2.1.77 (M31 ui-view `create-project-page`, `/create-project`). The page that
 * replaces the `project-create` window: two paths — `New project` (type cards
 * from `GET /api/workspace/project-types` in registry order, a required choice,
 * then the directory list; `Create project` posts the directory and the slug)
 * and `Add existing directory` (the list only; `Add project` posts the directory
 * alone). Its states: `types-loading`, `types-error`, `directory-error`,
 * `wrong-path`, `submitting`. Server side of the registration — the registry
 * left unchanged by a refusal — is pinned in
 * tests/integration/api/workspace-projects.test.ts and
 * src/server/routes/workspace-project-type.route.test.ts.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

const nav = vi.hoisted(() => ({ hrefs: [] as string[] }));
vi.mock('../lib/document-nav.js', () => ({
  navigateDocument: (href: string) => {
    nav.hrefs.push(href);
  },
}));

import { CreateProjectPage } from './CreateProjectPage.js';
import { DirectoryList } from './DirectoryList.js';
import { toProjectRelative } from './DirectoryPickerModal.js';
import { PathControl, startPathOf } from './settings/controls.js';
import { BASE_ROUTE_CHILDREN } from '../router.js';
import { needsOnboarding } from './onboarding/onboardingFlow.js';
import { UI_EVENTS } from '../ui/events.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

type Answer = { status: number; body: unknown };

const TYPES = [
  { slug: 'spec', name: 'Specification', description: 'Pages and entities of a product specification.' },
  { slug: 'skill', name: 'Skill', description: 'One agent skill package.' },
  { slug: 'writing-style', name: 'Writing Style', description: 'One writing style.' },
];
const listing = {
  path: '/home/u',
  parent: '/home',
  entries: [
    { name: 'fresh', path: '/home/u/fresh' },
    { name: 'repo', path: '/home/u/repo' },
  ],
};
const listingOf = (p: string) => ({ path: p, parent: '/home/u', entries: [] });

let host: HTMLDivElement;
let root: Root;
let requests: Array<{ url: string; method: string; body?: unknown }>;
let toasts: unknown[];
let typesAnswer: Answer | (() => Promise<Answer>);
let fsAnswer: (url: string, method: string, body?: unknown) => Answer;
let postAnswer: Answer | (() => Promise<Answer>);
const onToast = (e: Event) => toasts.push((e as CustomEvent).detail);

async function flush() {
  for (let i = 0; i < 6; i += 1) {
    await act(async () => {
      await new Promise((r) => setTimeout(r, 0));
    });
  }
}

async function render() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  await act(async () => {
    root.render(createElement(QueryClientProvider, { client }, createElement(CreateProjectPage)));
  });
  await flush();
}

const buttons = () => Array.from(host.querySelectorAll('button'));
const button = (label: string) => buttons().find((b) => b.textContent?.trim() === label) ?? null;
const tab = (label: string) =>
  Array.from(host.querySelectorAll<HTMLButtonElement>('[role="tab"]')).find((b) => b.textContent?.trim() === label)!;
const cards = () => Array.from(host.querySelectorAll<HTMLButtonElement>('[role="radio"]'));
const card = (name: string) => cards().find((c) => c.textContent?.includes(name))!;
const posts = () => requests.filter((r) => r.method === 'POST');
const selectedDir = () => host.querySelector('[data-testid="directory-list-path"]')!.textContent;
const dirErrors = () => Array.from(host.querySelectorAll('[data-testid="directory-list-error"]')).map((e) => e.textContent);

async function click(el: HTMLElement | null) {
  expect(el).not.toBeNull();
  await act(async () => {
    el!.click();
  });
  await flush();
}

const upButton = () => host.querySelector<HTMLButtonElement>('[data-testid="directory-list-up"]');
const newFolderErrors = () => Array.from(host.querySelectorAll('[data-testid="new-folder-error"]')).map((e) => e.textContent);

/** Type into a React-controlled input. */
async function typeInto(el: HTMLInputElement | null, value: string) {
  expect(el).not.toBeNull();
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(el, value);
    el!.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await flush();
}

/** Open `New folder`, type the name and submit the form. */
async function newFolder(name: string) {
  await click(button('New folder'));
  await typeInto(host.querySelector<HTMLInputElement>('[data-testid="new-folder-name"]'), name);
  const form = host.querySelector('[data-testid="new-folder-form"]')!;
  await act(async () => {
    form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
  });
  await flush();
}

/** Drill into a folder of the directory list (the selection is the browsed folder). */
async function enter(name: string) {
  await click(buttons().find((b) => b.textContent?.trim() === name) ?? null);
}

async function resolveAnswer(a: Answer | (() => Promise<Answer>)): Promise<Answer> {
  return typeof a === 'function' ? a() : a;
}

beforeEach(() => {
  nav.hrefs = [];
  requests = [];
  toasts = [];
  typesAnswer = { status: 200, body: { types: TYPES } };
  fsAnswer = (url) => {
    const m = url.match(/\?path=(.*)$/);
    return { status: 200, body: m ? listingOf(decodeURIComponent(m[1]!)) : listing };
  };
  postAnswer = { status: 201, body: { projectId: 'fresh' } };
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      const method = init?.method ?? 'GET';
      const body = init?.body ? JSON.parse(String(init.body)) : undefined;
      requests.push({ url: String(url), method, body });
      let a: Answer;
      if (String(url).startsWith('/api/workspace/project-types')) a = await resolveAnswer(typesAnswer);
      else if (String(url).startsWith('/api/workspace/fs')) a = fsAnswer(String(url), method, body);
      else a = await resolveAnswer(postAnswer);
      return new Response(JSON.stringify(a.body), { status: a.status });
    }),
  );
  window.addEventListener(UI_EVENTS.TOAST, onToast);
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  window.removeEventListener(UI_EVENTS.TOAST, onToast);
  vi.unstubAllGlobals();
  window.history.replaceState(null, '', '/');
});

describe('create-project-page (/create-project)', () => {
  it('[entity:create-project-page] a workspace route at /create-project, titled `Create project`, two paths with `New project` as default; New project shows the type cards then the directory list (server start: no `path`), Add existing directory the list only', async () => {
    const route = BASE_ROUTE_CHILDREN.find((r) => (r.options as { path?: string }).path === '/create-project');
    expect(route).toBeDefined();
    expect(route!.options.staticData).toEqual({ routeKind: 'workspace' });
    expect(route!.options.staticData?.fullscreen).toBeUndefined();

    await render();
    expect(host.querySelector('h1')!.textContent).toBe('Create project');
    expect(Array.from(host.querySelectorAll('[role="tab"]')).map((t) => t.textContent)).toEqual([
      'New project',
      'Add existing directory',
    ]);
    expect(tab('New project').getAttribute('aria-selected')).toBe('true');
    // Step 1 then step 2 on New project; the list started where the server says.
    expect(host.querySelector('[data-testid="project-type-step"]')).not.toBeNull();
    expect(host.querySelector('[data-testid="directory-step"]')).not.toBeNull();
    expect(requests.some((r) => r.url === '/api/workspace/fs')).toBe(true);
    expect(selectedDir()).toBe('/home/u');
    // Each card shows the type's name and its description for the user.
    expect(card('Skill').textContent).toBe('SkillOne agent skill package.');
    expect(button('Create project')).not.toBeNull();

    await click(tab('Add existing directory'));
    expect(host.querySelector('[data-testid="project-type-step"]')).toBeNull();
    expect(host.querySelector('[data-testid="directory-step"]')).not.toBeNull();
    expect(button('Add project')).not.toBeNull();
    expect(button('Create project')).toBeNull();
  });

  it('[ac:m31-create-project-type-cards-registry-order] New project shows one card per type of GET /api/workspace/project-types, in that answer\'s order', async () => {
    // An order that is not alphabetical, to tell registry order from sorting.
    typesAnswer = { status: 200, body: { types: [TYPES[2], TYPES[0], TYPES[1]] } };
    await render();
    expect(requests.filter((r) => r.url === '/api/workspace/project-types')).toHaveLength(1);
    expect(cards().map((c) => c.getAttribute('data-slug'))).toEqual(['writing-style', 'spec', 'skill']);
    expect(cards().map((c) => c.querySelector('span')!.textContent)).toEqual(['Writing Style', 'Specification', 'Skill']);
  });

  it('[ac:m31-create-project-requires-type-choice] on New project the `Create project` button stays disabled until a type card is chosen', async () => {
    await render();
    // A directory is selected (the browsed folder) but no type yet.
    await enter('fresh');
    expect(selectedDir()).toBe('/home/u/fresh');
    expect(cards().every((c) => c.getAttribute('aria-checked') === 'false')).toBe(true);
    expect(button('Create project')!.disabled).toBe(true);
    await click(button('Create project'));
    expect(posts()).toEqual([]);

    await click(card('Skill'));
    expect(card('Skill').getAttribute('aria-checked')).toBe('true');
    expect(button('Create project')!.disabled).toBe(false);
  });

  it('[ac:ac-katalog-wskazany-w-modalu-welcome-i-z] [ac:ac-po-udanym-dodaniu-projektu-z-modala-w] the directory picked on /create-project is sent to POST /api/workspace/projects (with the chosen type on New project, alone on Add existing directory) and a success loads /p/<project-id>/ of the added project', async () => {
    await render();
    await click(card('Specification'));
    await enter('fresh');
    await click(button('Create project'));
    expect(posts()).toEqual([
      { url: '/api/workspace/projects', method: 'POST', body: { cwd: '/home/u/fresh', projectType: 'spec' } },
    ]);
    expect(nav.hrefs).toEqual(['/p/fresh/']);

    // The existing-directory path posts the directory alone.
    act(() => root.unmount());
    root = createRoot(host);
    requests = [];
    nav.hrefs = [];
    postAnswer = { status: 201, body: { projectId: 'repo' } };
    await render();
    await click(tab('Add existing directory'));
    await enter('repo');
    await click(button('Add project'));
    expect(posts()).toEqual([{ url: '/api/workspace/projects', method: 'POST', body: { cwd: '/home/u/repo' } }]);
    expect(nav.hrefs).toEqual(['/p/repo/']);
  });

  it('[ac:ac-swiezy-katalog-dodany-z-modala-welcom] a project created on the New project path ends on /onboarding: the page loads the new project\'s route, whose fresh config sends it to the onboarding route', async () => {
    await render();
    await click(card('Specification'));
    await enter('fresh');
    await click(button('Create project'));
    expect(posts()[0]!.body).toEqual({ cwd: '/home/u/fresh', projectType: 'spec' });
    expect(nav.hrefs).toEqual(['/p/fresh/']);
    // The project route's landing: a project whose onboarding is not completed
    // (a fresh registration writes `onboardingCompleted: false`, pinned in
    // workspace-project-type.route.test.ts) is redirected to /onboarding.
    const onboarding = BASE_ROUTE_CHILDREN.find((r) => (r.options as { path?: string }).path === '/onboarding')!;
    const redirectIf = (onboarding.options.staticData as { redirectIf?: typeof needsOnboarding }).redirectIf!;
    expect(redirectIf).toBe(needsOnboarding);
    expect(redirectIf({ onboarding: { completed: false } } as Parameters<typeof needsOnboarding>[0])).toBe(true);
  });

  it('[ac:ac-dodanie-z-modala-sciezki-nieistniejac] [entity:create-project-page] state `directory-error`: a nonexistent or unreadable path is shown inline under the directory list, not as a toast, and the type choice stays', async () => {
    await render();
    await click(card('Skill'));
    // The listing refuses a path (ENOENT).
    fsAnswer = (url) =>
      url.includes('?path=')
        ? { status: 400, body: { error: { code: 'VALIDATION', message: 'directory does not exist: /home/u/fresh' } } }
        : { status: 200, body: listing };
    await enter('fresh');
    expect(dirErrors()).toEqual(['directory does not exist: /home/u/fresh']);
    const list = host.querySelector('[data-testid="directory-list"]')!;
    // Under the list: after the bordered listing box, inside the list component.
    expect(list.lastElementChild!.getAttribute('data-testid')).toBe('directory-list-error');
    expect(toasts).toEqual([]);
    expect(card('Skill').getAttribute('aria-checked')).toBe('true');

    // The registration refuses a path it cannot read/write (EACCES → 400 VALIDATION).
    fsAnswer = (url) => ({ status: 200, body: url.includes('?path=') ? listingOf('/home/u/repo') : listing });
    await enter('repo');
    expect(dirErrors()).toEqual([]);
    postAnswer = { status: 400, body: { error: { code: 'VALIDATION', message: 'no read/write permission for directory: /home/u/repo' } } };
    await click(button('Create project'));
    expect(dirErrors()).toEqual(['no read/write permission for directory: /home/u/repo']);
    expect(toasts).toEqual([]);
    expect(card('Skill').getAttribute('aria-checked')).toBe('true');
  });

  describe('bounded directory list and `New folder` (2.1.134)', () => {
    const atHome = { path: '/home/u', boundary: '/home/u', parent: null, entries: listing.entries };

    it('[ac:m31-create-project-up-disabled-at-home] [entity:create-project-page] [section:j6b1z37u] at the workspace home the listing answers `parent: null` and going up is disabled; below it going up is enabled and follows `parent`', async () => {
      fsAnswer = (url) => {
        const m = url.match(/\?path=(.*)$/);
        if (!m) return { status: 200, body: atHome };
        const p = decodeURIComponent(m[1]!);
        return { status: 200, body: p === '/home/u' ? atHome : { path: p, boundary: '/home/u', parent: '/home/u', entries: [] } };
      };
      await render();
      expect(selectedDir()).toBe('/home/u');
      expect(upButton()!.disabled).toBe(true);
      // The page passes no boundary: the server decides it.
      expect(requests.filter((r) => r.url.startsWith('/api/workspace/fs')).every((r) => !r.url.includes('boundary='))).toBe(true);

      await enter('fresh');
      expect(selectedDir()).toBe('/home/u/fresh');
      expect(upButton()!.disabled).toBe(false);
      await click(upButton());
      expect(requests.at(-1)!.url).toBe(`/api/workspace/fs?path=${encodeURIComponent('/home/u')}`);
      expect(selectedDir()).toBe('/home/u');
      expect(upButton()!.disabled).toBe(true);
    });

    it('[entity:create-project-page] [section:j6b1z37u] state `directory-error`: the listing refusal FS_PATH_OUTSIDE_BOUNDARY stands inline under the list, not as a toast, and the type choice stays', async () => {
      await render();
      await click(card('Skill'));
      fsAnswer = (url) =>
        url.includes('?path=')
          ? { status: 400, body: { error: { code: 'FS_PATH_OUTSIDE_BOUNDARY', message: '/home lies outside the boundary /home/u' } } }
          : { status: 200, body: listing };
      await click(upButton());
      expect(dirErrors()).toEqual(['/home lies outside the boundary /home/u']);
      expect(newFolderErrors()).toEqual([]);
      expect(toasts).toEqual([]);
      expect(card('Skill').getAttribute('aria-checked')).toBe('true');
    });

    it('[ac:m31-create-project-new-folder-selected] [entity:create-project-page] [section:j6b1z37u] `New folder` posts the name in the current directory; on success the list enters the new directory and it is the selection sent by `Create project`', async () => {
      fsAnswer = (url, method, body) => {
        if (method === 'POST') {
          const b = body as { path: string; name: string };
          return { status: 201, body: { path: `${b.path}/${b.name}` } };
        }
        const m = url.match(/\?path=(.*)$/);
        return { status: 200, body: m ? listingOf(decodeURIComponent(m[1]!)) : atHome };
      };
      await render();
      await click(card('Specification'));
      await newFolder('billing');
      expect(posts()[0]).toEqual({ url: '/api/workspace/fs', method: 'POST', body: { path: '/home/u', name: 'billing' } });
      expect(selectedDir()).toBe('/home/u/billing');
      expect(host.querySelector('[data-testid="new-folder-form"]')).toBeNull();
      expect(newFolderErrors()).toEqual([]);

      await click(button('Create project'));
      expect(posts().at(-1)).toEqual({
        url: '/api/workspace/projects',
        method: 'POST',
        body: { cwd: '/home/u/billing', projectType: 'spec' },
      });
    });

    it('[entity:create-project-page] [section:j6b1z37u] a `New folder` refusal (FS_ENTRY_EXISTS, FS_NAME_INVALID) stands under the name field, not in `directory-error`, and the selection stays', async () => {
      let refusal = { status: 409, code: 'FS_ENTRY_EXISTS', message: '/home/u/fresh already exists' };
      fsAnswer = (url, method) =>
        method === 'POST'
          ? { status: refusal.status, body: { error: { code: refusal.code, message: refusal.message } } }
          : { status: 200, body: url.includes('?path=') ? listingOf('/x') : atHome };
      await render();
      await newFolder('fresh');
      expect(newFolderErrors()).toEqual(['/home/u/fresh already exists']);
      expect(dirErrors()).toEqual([]);
      expect(selectedDir()).toBe('/home/u');
      // The error stands under the name field, inside the form's block.
      const field = host.querySelector('[data-testid="new-folder-name"]')!;
      const errorEl = host.querySelector('[data-testid="new-folder-error"]')!;
      expect(field.compareDocumentPosition(errorEl) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

      refusal = { status: 400, code: 'FS_NAME_INVALID', message: 'name must not start with a dot' };
      await typeInto(host.querySelector<HTMLInputElement>('[data-testid="new-folder-name"]'), '.secret');
      expect(newFolderErrors()).toEqual([]);
      await act(async () => {
        host
          .querySelector('[data-testid="new-folder-form"]')!
          .dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
      });
      await flush();
      expect(newFolderErrors()).toEqual(['name must not start with a dot']);
      expect(dirErrors()).toEqual([]);
      expect(toasts).toEqual([]);
    });
  });

  it('[entity:create-project-page] state `directory-error`: the home-workspace refusals PROJECT_PATH_OUTSIDE_HOME / PROJECT_PATH_IS_HOME stand inline under the list', async () => {
    await render();
    await click(tab('Add existing directory'));
    for (const code of ['PROJECT_PATH_OUTSIDE_HOME', 'PROJECT_PATH_IS_HOME']) {
      postAnswer = { status: 400, body: { error: { code, message: `${code} message` } } };
      await click(button('Add project'));
      expect(dirErrors()).toEqual([`${code} message`]);
    }
    expect(toasts).toEqual([]);
    expect(nav.hrefs).toEqual([]);
  });

  const nested = (conflicts?: unknown[]): Answer => ({
    status: 400,
    body: { error: { code: 'PROJECT_NESTED', message: 'server wording', ...(conflicts ? { conflicts } : {}) } },
  });

  it('[entity:create-project-page] [ac:ac-przy-project-nested-komunikat-pod-lis] [ac:ac-przy-project-nested-komunikat-pod-lis-2] state `directory-error`: the 400 PROJECT_NESTED refusal stands inline under the list naming the colliding project and its directory, on both paths, and the type choice stays', async () => {
    await render();
    await click(card('Skill'));
    await enter('fresh');
    postAnswer = nested([{ projectId: 'api', name: 'API', path: 'code/app/api', relation: 'contains' }]);
    await click(button('Create project'));
    const expected = 'This directory contains the project "API" (code/app/api).';
    expect(dirErrors()).toEqual([expected]);
    expect(dirErrors()[0]).toContain('API');
    expect(dirErrors()[0]).toContain('code/app/api');
    // The name is plain text, not a link.
    expect(host.querySelector('[data-testid="directory-list-error"] a')).toBeNull();
    expect(card('Skill').getAttribute('aria-checked')).toBe('true');

    postAnswer = nested([{ projectId: 'mono', name: 'Mono', path: '/home/u', relation: 'inside' }]);
    await click(tab('Add existing directory'));
    await click(button('Add project'));
    expect(dirErrors()).toEqual(['This directory is inside the project "Mono" (/home/u).']);
    expect(toasts).toEqual([]);
    expect(nav.hrefs).toEqual([]);
  });

  it('[entity:create-project-page] [ac:ac-gdy-wskazany-katalog-zawiera-wiecej-n] PROJECT_NESTED with five `contains` conflicts names exactly three of them, in the refusal order, and `and 2 more`', async () => {
    await render();
    await click(tab('Add existing directory'));
    postAnswer = nested(
      ['a', 'b', 'c', 'd', 'e'].map((id) => ({ projectId: id, name: id.toUpperCase(), path: `code/${id}`, relation: 'contains' })),
    );
    await click(button('Add project'));
    expect(dirErrors()).toEqual(['This directory contains 5 projects: "A" (code/a), "B" (code/b), "C" (code/c) and 2 more.']);
    expect(dirErrors()[0]).not.toContain('code/d');
    expect(dirErrors()[0]).not.toContain('code/e');
  });

  it('[entity:create-project-page] PROJECT_NESTED with both directions: the `inside` sentence comes first, then the `contains` one; no `conflicts` falls back to a generic text', async () => {
    await render();
    await click(tab('Add existing directory'));
    postAnswer = nested([
      { projectId: 'outer', name: 'Outer', path: 'code', relation: 'inside' },
      { projectId: 'api', name: 'API', path: 'code/app/api', relation: 'contains' },
      { projectId: 'web', name: 'Web', path: 'code/app/web', relation: 'contains' },
    ]);
    await click(button('Add project'));
    expect(dirErrors()).toEqual([
      'This directory is inside the project "Outer" (code). This directory contains 2 projects: "API" (code/app/api), "Web" (code/app/web).',
    ]);

    postAnswer = nested();
    await click(button('Add project'));
    expect(dirErrors()).toEqual(['This directory is inside another project or contains one.']);
  });

  it('[entity:create-project-page] [ac:ac-m31-rejestracja-poza-repo-podpowiedz] state `directory-error` (2.1.111): PROJECT_NOT_IN_REPO stands inline under the list with the hint `git init && git commit --allow-empty`, on both paths, and nothing navigates', async () => {
    await render();
    await click(card('Skill'));
    await enter('fresh');
    postAnswer = { status: 400, body: { error: { code: 'PROJECT_NOT_IN_REPO', message: 'server wording' } } };
    await click(button('Create project'));
    const expected = 'This directory is not in a git repository. Create one first: git init && git commit --allow-empty';
    expect(dirErrors()).toEqual([expected]);
    expect(card('Skill').getAttribute('aria-checked')).toBe('true');
    await click(tab('Add existing directory'));
    await click(button('Add project'));
    expect(dirErrors()).toEqual([expected]);
    expect(toasts).toEqual([]);
    expect(nav.hrefs).toEqual([]);
  });

  it('[entity:create-project-page] the page lists the type registry: the Codebase type (M61) shows up as a card right after Skill, and Create project sends its slug', async () => {
    typesAnswer = {
      status: 200,
      body: {
        // The page renders the types in the order GET /api/workspace/project-types gives them; this fixture
        // puts codebase last, after skill. (The host registry itself, since 2.1.150: spec 10, codebase 20,
        // skill 30, writing-style 40, workflow 50.)
        types: [
          TYPES[0],
          TYPES[2],
          TYPES[1],
          {
            slug: 'codebase',
            name: 'Codebase',
            description: 'Browse a code directory, let agents of other projects ask about it, and implement briefs in it.',
          },
        ],
      },
    };
    await render();
    const names = cards().map((c) => c.textContent ?? '');
    const at = names.findIndex((n) => n.includes('Codebase'));
    expect(at).toBe(names.findIndex((n) => n.includes('Skill')) + 1);
    expect(names[at]).toContain('Browse a code directory, let agents of other projects ask about it, and implement briefs in it.');
    await click(card('Codebase'));
    await enter('repo');
    await click(button('Create project'));
    expect(posts().at(-1)!.body).toEqual({ cwd: '/home/u/repo', projectType: 'codebase' });
  });

  it('[ac:ac-dodanie-z-modala-sciezki-nieistniejac-2] a refused path on /create-project leaves the workspace as it was: nothing navigates to a new project, no success toast, the page stays for a correction', async () => {
    await render();
    await click(tab('Add existing directory'));
    await enter('fresh');
    postAnswer = { status: 400, body: { error: { code: 'VALIDATION', message: 'directory does not exist: /home/u/fresh' } } };
    await click(button('Add project'));
    expect(posts()).toHaveLength(1);
    expect(nav.hrefs).toEqual([]);
    expect(toasts).toEqual([]);
    // Still on the page, the button usable again for a corrected choice.
    expect(button('Add project')!.disabled).toBe(false);
  });

  it('[entity:create-project-page] state `types-loading`: while the type list has not arrived, New project shows a loading state in place of the cards and `Create project` is disabled', async () => {
    let release!: (a: Answer) => void;
    typesAnswer = () => new Promise<Answer>((r) => (release = r));
    await render();
    expect(host.querySelector('[data-testid="types-loading"]')).not.toBeNull();
    expect(cards()).toEqual([]);
    expect(button('Create project')!.disabled).toBe(true);
    await act(async () => release({ status: 200, body: { types: TYPES } }));
    await flush();
    expect(host.querySelector('[data-testid="types-loading"]')).toBeNull();
    expect(cards()).toHaveLength(3);
  });

  it('[entity:create-project-page] state `types-error`: New project shows an error with a retry; a retry asks for the list again', async () => {
    typesAnswer = { status: 500, body: { error: { code: 'INTERNAL', message: 'boom' } } };
    await render();
    const error = host.querySelector('[data-testid="types-error"]')!;
    expect(error.textContent).toContain('Could not load project types.');
    expect(button('Create project')!.disabled).toBe(true);
    typesAnswer = { status: 200, body: { types: TYPES } };
    await click(button('Retry'));
    expect(requests.filter((r) => r.url === '/api/workspace/project-types')).toHaveLength(2);
    expect(cards()).toHaveLength(3);
  });

  it('[ac:m31-types-error-keeps-existing-path] when the type list cannot be fetched, Add existing directory on /create-project still registers the project', async () => {
    typesAnswer = { status: 500, body: { error: { code: 'INTERNAL', message: 'boom' } } };
    postAnswer = { status: 201, body: { projectId: 'repo' } };
    await render();
    expect(host.querySelector('[data-testid="types-error"]')).not.toBeNull();
    await click(tab('Add existing directory'));
    await enter('repo');
    expect(button('Add project')!.disabled).toBe(false);
    await click(button('Add project'));
    expect(posts()).toEqual([{ url: '/api/workspace/projects', method: 'POST', body: { cwd: '/home/u/repo' } }]);
    expect(nav.hrefs).toEqual(['/p/repo/']);
  });

  it('[ac:m31-wrong-path-offers-switch-keeping-directory] [entity:create-project-page] state `wrong-path`: after a refusal of a directory that does not fit the path, the page offers a switch to the other path, after which the chosen directory stays selected', async () => {
    await render();
    await click(card('Skill'));
    await enter('repo');
    postAnswer = { status: 400, body: { error: { code: 'PROJECT_PATH_ALREADY_INITIALIZED', message: 'has config.json' } } };
    await click(button('Create project'));
    const notice = host.querySelector('[data-testid="wrong-path"]')!;
    expect(notice.textContent).toContain('This directory is already a project. Add it as an existing directory.');
    expect(toasts).toEqual([]);
    const fsCalls = requests.filter((r) => r.url.startsWith('/api/workspace/fs')).length;

    await click(notice.querySelector('button'));
    expect(tab('Add existing directory').getAttribute('aria-selected')).toBe('true');
    // The directory is kept: same selection, no new listing from the start.
    expect(selectedDir()).toBe('/home/u/repo');
    expect(requests.filter((r) => r.url.startsWith('/api/workspace/fs')).length).toBe(fsCalls);
    expect(host.querySelector('[data-testid="wrong-path"]')).toBeNull();
    postAnswer = { status: 201, body: { projectId: 'repo' } };
    await click(button('Add project'));
    expect(posts().at(-1)!.body).toEqual({ cwd: '/home/u/repo' });

    // The other way round: Add existing directory over a directory without config.json.
    act(() => root.unmount());
    root = createRoot(host);
    requests = [];
    await render();
    await click(tab('Add existing directory'));
    await enter('fresh');
    postAnswer = { status: 400, body: { error: { code: 'PROJECT_PATH_NOT_INITIALIZED', message: 'no config.json' } } };
    await click(button('Add project'));
    const back = host.querySelector('[data-testid="wrong-path"]')!;
    expect(back.textContent).toContain('This directory is not a project yet. Create a new project in it.');
    await click(back.querySelector('button'));
    expect(tab('New project').getAttribute('aria-selected')).toBe('true');
    expect(selectedDir()).toBe('/home/u/fresh');
  });

  describe('type preselection (`?type=`, 2.1.129)', () => {
    const WORKFLOW = {
      slug: 'workflow',
      name: 'Workflow',
      description: 'One workflow description: its roles, steps and gates as a graph.',
    };
    const WITH_WORKFLOW = [TYPES[0], TYPES[2], TYPES[1], WORKFLOW];

    it('[ac:ac-create-project-type-workflow-otwiera] [entity:create-project-page] /create-project?type=workflow opens New project with Workflow chosen and without step 1; `Change type` brings the cards back with Workflow checked, and Create project sends `workflow`', async () => {
      typesAnswer = { status: 200, body: { types: WITH_WORKFLOW } };
      window.history.replaceState(null, '', '/create-project?type=workflow');
      await render();
      expect(tab('New project').getAttribute('aria-selected')).toBe('true');
      const pre = host.querySelector('[data-testid="project-type-preselected"]')!;
      expect(pre).not.toBeNull();
      expect(pre.querySelector('[data-slug="workflow"]')!.textContent).toBe('Workflow');
      expect(host.querySelector('[data-testid="project-type-step"]')).toBeNull();
      expect(cards()).toEqual([]);
      expect(host.querySelector('[data-testid="directory-step"]')).not.toBeNull();

      await click(button('Change type'));
      expect(host.querySelector('[data-testid="project-type-preselected"]')).toBeNull();
      expect(host.querySelector('[data-testid="project-type-step"]')).not.toBeNull();
      expect(cards().map((c) => c.getAttribute('data-slug'))).toEqual(['spec', 'writing-style', 'skill', 'workflow']);
      expect(cards().filter((c) => c.getAttribute('aria-checked') === 'true').map((c) => c.getAttribute('data-slug'))).toEqual([
        'workflow',
      ]);

      await enter('fresh');
      await click(button('Create project'));
      expect(posts()).toEqual([
        { url: '/api/workspace/projects', method: 'POST', body: { cwd: '/home/u/fresh', projectType: 'workflow' } },
      ]);
    });

    it('[ac:ac-create-project-type-workflow-otwiera] with the preselected type Create project sends its slug without opening the cards', async () => {
      typesAnswer = { status: 200, body: { types: WITH_WORKFLOW } };
      window.history.replaceState(null, '', '/create-project?type=workflow');
      await render();
      await enter('fresh');
      expect(button('Create project')!.disabled).toBe(false);
      await click(button('Create project'));
      expect(posts()[0]!.body).toEqual({ cwd: '/home/u/fresh', projectType: 'workflow' });
    });

    it('[ac:ac-create-project-type-ze-slugiem-spoza] [entity:create-project-page] a `type` slug outside the registry is ignored: the usual step 1 with no card checked', async () => {
      typesAnswer = { status: 200, body: { types: WITH_WORKFLOW } };
      window.history.replaceState(null, '', '/create-project?type=nope');
      await render();
      expect(host.querySelector('[data-testid="project-type-preselected"]')).toBeNull();
      expect(host.querySelector('[data-testid="project-type-step"]')).not.toBeNull();
      expect(cards()).toHaveLength(4);
      expect(cards().every((c) => c.getAttribute('aria-checked') === 'false')).toBe(true);
      await enter('fresh');
      expect(button('Create project')!.disabled).toBe(true);
    });

    it('[entity:create-project-page] state `types-loading` with `?type=workflow`: until the type list arrives the loading state holds, then the preselection appears', async () => {
      let release!: (a: Answer) => void;
      typesAnswer = () => new Promise<Answer>((r) => (release = r));
      window.history.replaceState(null, '', '/create-project?type=workflow');
      await render();
      expect(host.querySelector('[data-testid="types-loading"]')).not.toBeNull();
      expect(host.querySelector('[data-testid="project-type-preselected"]')).toBeNull();
      expect(button('Create project')!.disabled).toBe(true);
      await act(async () => release({ status: 200, body: { types: WITH_WORKFLOW } }));
      await flush();
      expect(host.querySelector('[data-testid="types-loading"]')).toBeNull();
      expect(host.querySelector('[data-testid="project-type-preselected"]')).not.toBeNull();
    });
  });

  it('[entity:create-project-page] state `submitting`: while the registration is in flight the submit button is disabled and shows progress, and the type and directory choice are locked', async () => {
    let release!: (a: Answer) => void;
    postAnswer = () => new Promise<Answer>((r) => (release = r));
    await render();
    await click(card('Specification'));
    await enter('fresh');
    await act(async () => {
      button('Create project')!.click();
    });
    await flush();
    const submit = button('Creating…')!;
    expect(submit).not.toBeNull();
    expect(submit.disabled).toBe(true);
    expect(cards().every((c) => c.disabled)).toBe(true);
    const dirButtons = Array.from(host.querySelectorAll<HTMLButtonElement>('[data-testid="directory-list"] button'));
    expect(dirButtons.length).toBeGreaterThan(0);
    expect(dirButtons.every((b) => b.disabled)).toBe(true);
    // The path switch does not move either.
    await click(tab('Add existing directory'));
    expect(tab('New project').getAttribute('aria-selected')).toBe('true');
    await act(async () => release({ status: 201, body: { projectId: 'fresh' } }));
    await flush();
    expect(nav.hrefs).toEqual(['/p/fresh/']);
  });
});

describe('directory-browse window (M26 `m26ui01`, 2.1.134): start, boundary and relative result', () => {
  const project = '/work/proj';
  const listed = (p: string) => ({
    path: p,
    boundary: project,
    parent: p === project ? null : p.slice(0, p.lastIndexOf('/')),
    entries: p === project ? [{ name: 'pages', path: `${project}/pages` }] : [],
  });

  async function renderList(props: Parameters<typeof DirectoryList>[0]) {
    await act(async () => {
      root.render(createElement(DirectoryList, props));
    });
    await flush();
  }

  it('[ac:m26-directory-browse-up-disabled-at-project] [section:m26ui01] the list of the window passes the project directory as `boundary` and going up is disabled in the project directory', async () => {
    fsAnswer = (url) => {
      const m = url.match(/\?path=([^&]*)/);
      return { status: 200, body: listed(m ? decodeURIComponent(m[1]!) : project) };
    };
    await renderList({ initialPath: startPathOf(project, 'pages'), boundary: project });
    expect(requests[0]!.url).toBe(
      `/api/workspace/fs?path=${encodeURIComponent(`${project}/pages`)}&boundary=${encodeURIComponent(project)}`,
    );
    expect(selectedDir()).toBe(`${project}/pages`);
    expect(upButton()!.disabled).toBe(false);
    await click(upButton());
    expect(selectedDir()).toBe(project);
    expect(upButton()!.disabled).toBe(true);
    expect(requests.every((r) => r.url.includes(`boundary=${encodeURIComponent(project)}`))).toBe(true);
  });

  it('[ac:m26-directory-browse-up-disabled-at-project] [section:m26ui01] a start directory that cannot be listed falls back to the project directory, the refusal kept under the list', async () => {
    fsAnswer = (url) => {
      const m = url.match(/\?path=([^&]*)/);
      const p = m ? decodeURIComponent(m[1]!) : project;
      return p === project
        ? { status: 200, body: listed(project) }
        : { status: 400, body: { error: { code: 'VALIDATION', message: `directory does not exist: ${p}` } } };
    };
    await renderList({ initialPath: `${project}/gone`, boundary: project });
    expect(selectedDir()).toBe(project);
    expect(dirErrors()).toEqual([`directory does not exist: ${project}/gone`]);
    expect(upButton()!.disabled).toBe(true);
  });

  it('[ac:m26-directory-browse-returns-relative-dir] [section:m26ui01] the window starts in the row\'s `dir` resolved against the project directory (the project directory for an empty one) and returns the choice relative to it, `.` for the project directory', () => {
    expect(startPathOf(project, '')).toBe(project);
    expect(startPathOf(project, '.')).toBe(project);
    expect(startPathOf(project, './pages/')).toBe(`${project}/pages`);
    expect(startPathOf(project, 'docs/specs')).toBe(`${project}/docs/specs`);

    expect(toProjectRelative(project, project)).toBe('.');
    expect(toProjectRelative(project, `${project}/pages`)).toBe('pages');
    expect(toProjectRelative(project, `${project}/docs/specs`)).toBe('docs/specs');
    expect(toProjectRelative(project, '/work/project-two')).toBeNull();
    expect(toProjectRelative(project, '/work')).toBeNull();
  });

  it('[section:m26ui01] a failed read of the project directory keeps the window closed with the error under the field, and the next Browse… asks again and opens it', async () => {
    fsAnswer = (url) => {
      const m = url.match(/\?path=([^&]*)/);
      return { status: 200, body: listed(m ? decodeURIComponent(m[1]!) : project) };
    };
    let metaCalls = 0;
    postAnswer = async () => {
      metaCalls += 1;
      return metaCalls === 1
        ? { status: 500, body: { error: { code: 'INTERNAL', message: 'boom' } } }
        : { status: 200, body: { cwd: project } };
    };
    await act(async () => {
      root.render(createElement(PathControl, { value: '', set: () => {}, disabled: false, label: 'Directory' }));
    });
    await flush();
    const metaRequests = () => requests.filter((r) => r.url.endsWith('/meta'));
    const useThisFolder = () =>
      Array.from(document.querySelectorAll('button')).find((b) => b.textContent?.trim() === 'Use this folder') ?? null;

    await click(button('Browse…'));
    expect(metaRequests()).toHaveLength(1);
    expect(host.querySelector('[role="alert"]')?.textContent).toBe('Could not determine the project directory — try again.');
    expect(useThisFolder()).toBeNull();

    await click(button('Browse…'));
    expect(metaRequests()).toHaveLength(2);
    expect(host.querySelector('[role="alert"]')).toBeNull();
    expect(useThisFolder()).not.toBeNull();
    expect(
      requests.some((r) => r.url.startsWith('/api/workspace/fs') && r.url.includes(`boundary=${encodeURIComponent(project)}`)),
    ).toBe(true);
  });
});
