// @vitest-environment happy-dom
/**
 * 2.1.99 — the two Integrations cards of ui-view `settings-page` that replace
 * the old single "External Integrations" card: `#external-mcp` (M12
 * `9xlpfbip` / `5r1il5go`) and `#external-skills` (M22 `f9j5likb` /
 * `stegqpdx`). Each card is mounted through the real card frame (the one that
 * adds [Save] to file-backed cards), assembled through the real registry with a
 * project's capability set, and every action is exercised against a fetch stub.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ConfigResponse } from '../../lib/api.js';

// The project the page is opened in — `PROJECT_ID` is read at module load.
vi.hoisted(() => {
  (globalThis as { window?: { __C4S_PROJECT__?: { id: string } } }).window!.__C4S_PROJECT__ = { id: 'here' };
});

vi.mock('@tanstack/react-router', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@tanstack/react-router')>()),
  useRouter: () => ({}),
}));

import {
  AGENT_SKILLS_EMPTY_UNASSIGNED,
  AGENT_SKILLS_EMPTY_UNUSABLE,
  AGENT_SKILLS_HELPER,
  AGENT_SKILLS_SAVED,
  EXTERNAL_MCP_SETTINGS,
  EXTERNAL_SKILLS_SETTINGS,
} from './ExternalIntegrationsElements.js';
import { SettingsCardFrame } from '../settings/SettingsCardFrame.js';
import { assembleSettings, type AssembledCard } from '../settings/registry.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const SPEC_CAPS = ['pages', 'entities', 'briefs', 'multi-root', 'skill-exposure'];
const SPEC_CONFIG = { name: 'here', configHash: 'h', agent: {}, capabilities: SPEC_CAPS } as unknown as ConfigResponse;
const CODEBASE_CONFIG = {
  name: 'here',
  configHash: 'h',
  agent: {},
  capabilities: ['sources'],
  access: { 'app-spec': { allow: ['releases:read', 'patches:write'] } },
} as unknown as ConfigResponse;

const FOUR_SKILLS = [
  { slug: 'c4s-spec-reader', name: 'c4s-spec-reader', description: 'Read the spec' },
  { slug: 'c4s-brief-implementer', name: 'c4s-brief-implementer', description: 'Implement a brief' },
  { slug: 'c4s-refactor', name: 'c4s-refactor', description: 'Reconcile spec and code' },
  { slug: 'c4s-workflow-implementer', name: 'c4s-workflow-implementer', description: 'Implement a workflow brief' },
];

const SNIPPETS = {
  'http-project': '{\n  "mcpServers": { "c4s": { "url": "http://localhost:4100/api/projects/here/mcp?profile=chat" } }\n}',
  'http-workspace': '{ "b": "2 — ąę \\"quoted\\"" }',
  stdio: '{"c":3}\t',
};

let host: HTMLDivElement;
let root: Root;
let requests: Array<{ url: string; method: string; body?: string }>;
let skillsList: unknown;
let mcpVariants: Array<{ id: string; label: string; snippet: string }>;
let localSave: () => Response;

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

async function flush() {
  for (let i = 0; i < 6; i += 1) {
    await act(async () => {
      await new Promise((r) => setTimeout(r, 0));
    });
  }
}

beforeEach(() => {
  requests = [];
  skillsList = { skills: FOUR_SKILLS, sourceProject: { id: 'here', name: 'Here' } };
  mcpVariants = [
    { id: 'http-project', label: 'HTTP (project)', snippet: SNIPPETS['http-project'] },
    { id: 'http-workspace', label: 'HTTP (workspace)', snippet: SNIPPETS['http-workspace'] },
    { id: 'stdio', label: 'stdio', snippet: SNIPPETS.stdio },
  ];
  localSave = () => json({ skills: [] });
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      // `apiFetch` prefixes `/api/` with the project's base.
      const url = String(input).replace(/^\/api\/projects\/here\//, '/api/');
      const method = (init?.method ?? 'GET').toUpperCase();
      requests.push({ url, method, body: typeof init?.body === 'string' ? init.body : undefined });
      if (url === '/api/external-skills') return json(skillsList);
      if (url.startsWith('/api/external-skills/bundle')) return new Response(new Blob(['zip']), { status: 200 });
      if (url === '/api/external-skills/local' && method === 'POST') return localSave();
      if (url === '/api/_meta/mcp-config') return json({ variants: mcpVariants });
      return new Response('{}', { status: 404 });
    }),
  );
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: vi.fn(async () => {}) } });
  URL.createObjectURL = vi.fn(() => 'blob:zip');
  URL.revokeObjectURL = vi.fn();
  // The ZIP download clicks a detached <a download>; keep happy-dom from navigating.
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

/**
 * The Integrations cards of a project with `config`'s capability set, in page
 * order. As on `SettingsPage`, `capabilities` absent (an older server) filters nothing.
 */
function integrationCards(config: ConfigResponse): AssembledCard[] {
  const capabilities = config.capabilities ? new Set(config.capabilities) : undefined;
  return assembleSettings([EXTERNAL_MCP_SETTINGS, EXTERNAL_SKILLS_SETTINGS], 'project', capabilities);
}

/** Mounts every assembled card through the real frame, the way the page does. */
async function mountCards(config: ConfigResponse, only?: string) {
  const cards = integrationCards(config).filter((c) => !only || c.decl.anchor === only);
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  await act(async () => {
    root.render(
      createElement(
        QueryClientProvider,
        { client: qc },
        ...cards.map((card) => createElement(SettingsCardFrame, { key: card.decl.anchor, card, config })),
      ),
    );
  });
  await flush();
  return cards;
}

const buttonLabels = (el: ParentNode) => Array.from(el.querySelectorAll('button')).map((b) => b.textContent?.trim());
const byText = (el: ParentNode, text: string) =>
  Array.from(el.querySelectorAll('button')).find((b) => b.textContent?.trim() === text) as HTMLButtonElement | undefined;

describe('External MCP card (M12 `#external-mcp`)', () => {
  it('[ac:ac-karta-external-integrations-nie-ma-pr] the External MCP card has no [Save], and no action of its element mutates config.json', async () => {
    await mountCards(SPEC_CONFIG, 'external-mcp');
    const card = host.querySelector<HTMLElement>('#external-mcp')!;
    expect(card).not.toBeNull();
    expect(card.querySelector('h2')!.textContent).toContain('External MCP');
    // The element is the MCP block alone — no skills, no download.
    expect(card.querySelector('[data-testid="external-integrations-mcp"]')).not.toBeNull();
    expect(card.querySelector('[data-testid="external-skills-agent-skills"]')).toBeNull();
    expect(buttonLabels(card).some((l) => /download/i.test(l ?? ''))).toBe(false);

    expect(host.querySelector('[data-testid="settings-save-external-mcp"]')).toBeNull();
    expect(buttonLabels(card)).not.toContain('Save');

    // Every action of the element: every pill, then Copy.
    for (const btn of Array.from(card.querySelectorAll('button'))) {
      await act(async () => {
        btn.click();
      });
      await flush();
    }
    expect(card.querySelectorAll('[role="tab"]')).toHaveLength(3);
    expect(requests.every((r) => r.method === 'GET')).toBe(true);
    expect(requests.some((r) => r.url.startsWith('/api/config'))).toBe(false);
    expect(buttonLabels(card)).not.toContain('Save');
  });

  it('[ac:ac-karta-external-integrations-pokazuje] the External MCP card shows exactly one MCP variant at a time — a pill swaps the visible snippet instead of adding a second block', async () => {
    await mountCards(SPEC_CONFIG, 'external-mcp');
    const card = host.querySelector<HTMLElement>('#external-mcp')!;
    const snippets = () => card.querySelectorAll('[data-testid="mcp-config-snippet"]');
    expect(snippets()).toHaveLength(1);
    expect(snippets()[0]!.textContent).toBe(SNIPPETS['http-project']);
    for (const v of [...mcpVariants].reverse()) {
      await act(async () => {
        card.querySelector<HTMLButtonElement>(`[data-testid="mcp-config-pill-${v.id}"]`)!.click();
      });
      expect(snippets()).toHaveLength(1);
      expect(snippets()[0]!.textContent).toBe(v.snippet);
      expect(card.querySelector(`[data-testid="mcp-config-pill-${v.id}"]`)!.getAttribute('aria-selected')).toBe('true');
    }
  });

  it('[ac:ac-przycisk-kopiowania-w-bloku-mcp-karty] Copy in the MCP block of the External MCP card puts the snippet of the variant active right now on the clipboard, character for character as the server sent it', async () => {
    await mountCards(SPEC_CONFIG, 'external-mcp');
    const card = host.querySelector<HTMLElement>('#external-mcp')!;
    const writeText = navigator.clipboard.writeText as ReturnType<typeof vi.fn>;

    await act(async () => {
      byText(card, 'Copy')!.click();
    });
    expect(writeText).toHaveBeenLastCalledWith(SNIPPETS['http-project']);

    await act(async () => {
      card.querySelector<HTMLButtonElement>('[data-testid="mcp-config-pill-http-workspace"]')!.click();
    });
    await act(async () => {
      byText(card, 'Copy')!.click();
    });
    expect(writeText).toHaveBeenLastCalledWith(SNIPPETS['http-workspace']);

    await act(async () => {
      card.querySelector<HTMLButtonElement>('[data-testid="mcp-config-pill-stdio"]')!.click();
    });
    await act(async () => {
      byText(card, 'Copy')!.click();
    });
    // Byte for byte — the trailing tab included.
    expect(writeText).toHaveBeenLastCalledWith(SNIPPETS.stdio);
    expect(writeText).toHaveBeenCalledTimes(3);
  });

  it('[ac:ac-po-przeniesieniu-repo-specki-najblizsza] after the spec repo moves or publicUrl/port changes, the snippet on the External MCP card is current at the first opening of the card — no user action, no refresh step, no re-activation', async () => {
    // Before the move: the card shows what the server renders now.
    await mountCards(SPEC_CONFIG, 'external-mcp');
    expect(host.querySelector('[data-testid="mcp-config-snippet"]')!.textContent).toBe(SNIPPETS['http-project']);
    act(() => root.unmount());

    // The workspace's publicUrl / port changed (the server renders on demand).
    const moved = '{ "mcpServers": { "c4s": { "url": "https://spec.example.org:5200/api/projects/here/mcp?profile=chat" } } }';
    mcpVariants = [{ ...mcpVariants[0]!, snippet: moved }, ...mcpVariants.slice(1)];
    requests = [];
    root = createRoot(host);

    // The first opening of the card — the same project config, nothing clicked.
    await mountCards(SPEC_CONFIG, 'external-mcp');
    expect(host.querySelector('[data-testid="mcp-config-snippet"]')!.textContent).toBe(moved);
    // It came from the server on opening; no write, no activation, no refresh request.
    expect(requests.filter((r) => r.url === '/api/_meta/mcp-config')).toHaveLength(1);
    expect(requests.every((r) => r.method === 'GET')).toBe(true);
    expect(buttonLabels(host).some((l) => /refresh|reload|activate/i.test(l ?? ''))).toBe(false);
  });
});

describe('External Skills card (M22 `#external-skills`)', () => {
  it('[ac:ac-projekt-codebase-nie-ma-karty-externa] a Codebase project has no `#external-mcp` card', async () => {
    const cards = await mountCards(CODEBASE_CONFIG);
    expect(cards.map((c) => c.decl.anchor)).toEqual(['external-skills']);
    expect(host.querySelector('#external-mcp')).toBeNull();
    expect(host.querySelector('[data-testid="external-integrations-mcp"]')).toBeNull();
    expect(requests.some((r) => r.url.includes('mcp-config'))).toBe(false);
    // Control: a project with `pages` has it.
    expect(integrationCards(SPEC_CONFIG).map((c) => c.decl.anchor)).toEqual(['external-mcp', 'external-skills']);
  });

  it('[ac:ac-projekt-codebase-ma-karte-external-sk] a Codebase project has the `#external-skills` card', async () => {
    await mountCards(CODEBASE_CONFIG);
    const card = host.querySelector<HTMLElement>('#external-skills')!;
    expect(card).not.toBeNull();
    expect(card.querySelector('h2')!.textContent).toContain('External Skills');
    expect(card.querySelector('[data-testid="external-skills-agent-skills"]')).not.toBeNull();
  });

  it('[ac:ac-karta-external-skills-nie-ma-przycisk] the External Skills card has no [Save]', async () => {
    for (const config of [SPEC_CONFIG, CODEBASE_CONFIG]) {
      await mountCards(config, 'external-skills');
      const card = host.querySelector<HTMLElement>('#external-skills')!;
      expect(host.querySelector('[data-testid="settings-save-external-skills"]')).toBeNull();
      expect(buttonLabels(card)).not.toContain('Save');
      // Using its actions does not grow one either.
      for (const btn of Array.from(card.querySelectorAll('button'))) {
        await act(async () => {
          btn.click();
        });
        await flush();
      }
      expect(host.querySelector('[data-testid="settings-save-external-skills"]')).toBeNull();
      expect(buttonLabels(card)).not.toContain('Save');
      expect(requests.some((r) => r.url.startsWith('/api/config'))).toBe(false);
    }
  });

  it('[ac:ac-karta-external-skills-w-projekcie-cod] the External Skills card in a Codebase project shows `Rendered for <source project name>`', async () => {
    skillsList = { skills: FOUR_SKILLS, sourceProject: { id: 'app-spec', name: 'App Spec' } };
    await mountCards(CODEBASE_CONFIG, 'external-skills');
    const note = host.querySelector('#external-skills [data-testid="external-skills-source-note"]');
    expect(note?.textContent).toBe('Rendered for App Spec');
    // The CLI note names the source project's id.
    expect(host.querySelector('[data-testid="skills-cli-hint"]')!.textContent).toContain(
      'c4s install-skills --project app-spec',
    );
  });

  it('a specification project rendering for itself shows no `Rendered for` note', async () => {
    await mountCards(SPEC_CONFIG, 'external-skills');
    expect(host.querySelector('#external-skills [data-testid="external-skills-agent-skills"]')).not.toBeNull();
    expect(host.querySelector('[data-testid="external-skills-source-note"]')).toBeNull();
  });

  it('[ac:ac-save-as-local-skills-nie-otwiera-okna] `Save as local skills` opens no confirmation window', async () => {
    const confirm = vi.fn(() => true);
    const alert = vi.fn();
    const prompt = vi.fn(() => '');
    vi.stubGlobal('confirm', confirm);
    vi.stubGlobal('alert', alert);
    vi.stubGlobal('prompt', prompt);
    await mountCards(SPEC_CONFIG, 'external-skills');
    const card = host.querySelector<HTMLElement>('#external-skills')!;

    await act(async () => {
      byText(card, 'Save as local skills')!.click();
    });
    await flush();

    // No window of any kind: no browser confirm/alert/prompt, no dialog in the DOM.
    expect(confirm).not.toHaveBeenCalled();
    expect(alert).not.toHaveBeenCalled();
    expect(prompt).not.toHaveBeenCalled();
    expect(document.querySelector('dialog, [role="dialog"], [role="alertdialog"]')).toBeNull();
    // The one click sent the save straight away, with the checked skills.
    const posts = requests.filter((r) => r.method === 'POST');
    expect(posts).toHaveLength(1);
    expect(posts[0]!.url).toBe('/api/external-skills/local');
    expect(JSON.parse(posts[0]!.body!)).toEqual({ skills: FOUR_SKILLS.map((s) => s.slug) });
    expect(card.querySelector('[data-testid="external-skills-save-done"]')!.textContent).toBe(AGENT_SKILLS_SAVED);
  });

  it('a refused local save shows `Couldn\'t save skills: <reason>` and keeps the selection', async () => {
    localSave = () => json({ error: { code: 'SKILL_READ_ONLY', message: 'c4s-refactor is read-only' } }, 409);
    await mountCards(SPEC_CONFIG, 'external-skills');
    const card = host.querySelector<HTMLElement>('#external-skills')!;
    // Uncheck one skill, then save the rest.
    await act(async () => {
      card.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')[1]!.click();
    });
    await act(async () => {
      byText(card, 'Save as local skills')!.click();
    });
    await flush();
    expect(card.querySelector('[data-testid="external-skills-save-error"]')!.textContent).toBe(
      "Couldn't save skills: c4s-refactor is read-only",
    );
    const checked = Array.from(card.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')).map((b) => b.checked);
    expect(checked).toEqual([true, false, true, true]);
    expect(JSON.parse(requests.find((r) => r.method === 'POST')!.body!)).toEqual({
      skills: ['c4s-spec-reader', 'c4s-refactor', 'c4s-workflow-implementer'],
    });
  });

  it('[section:stegqpdx] [section:8tvwx2ry] without the subject `sources` an empty set shows no empty state', async () => {
    skillsList = { skills: [], sourceProject: null };
    await mountCards(SPEC_CONFIG, 'external-skills');
    expect(host.querySelector('[data-testid="external-skills-agent-skills"]')).not.toBeNull();
    expect(host.querySelector('[data-testid="external-skills-empty"]')).toBeNull();
  });

  it('[section:stegqpdx] [section:8tvwx2ry] `capabilities` absent (an older server) = no subject `sources`: an empty set shows no empty state', async () => {
    skillsList = { skills: [], sourceProject: null };
    const { capabilities: _omitted, ...noCaps } = CODEBASE_CONFIG as unknown as Record<string, unknown>;
    await mountCards(noCaps as unknown as ConfigResponse, 'external-skills');
    expect(host.querySelector('[data-testid="external-skills-agent-skills"]')).not.toBeNull();
    expect(host.querySelector('[data-testid="external-skills-empty"]')).toBeNull();
  });

  it('the empty state (only with the subject `sources`) names what is missing and points to `#spec-projects`', async () => {
    skillsList = { skills: [], sourceProject: null };
    await mountCards({ ...CODEBASE_CONFIG, access: {} } as unknown as ConfigResponse, 'external-skills');
    let empty = host.querySelector('[data-testid="external-skills-empty"]')!;
    expect(empty.textContent).toBe(AGENT_SKILLS_EMPTY_UNASSIGNED);
    expect(empty.querySelector('a')!.getAttribute('href')).toBe('#spec-projects');
    act(() => root.unmount());
    root = createRoot(host);

    await mountCards(CODEBASE_CONFIG, 'external-skills');
    empty = host.querySelector('[data-testid="external-skills-empty"]')!;
    expect(empty.textContent).toBe(AGENT_SKILLS_EMPTY_UNUSABLE);
    expect(empty.querySelector('a')!.getAttribute('href')).toBe('#spec-projects');
  });

  it('[section:stegqpdx] [section:8tvwx2ry] the empty state reads the `access` entries carrying `releases:read`, not the whole `#spec-projects` package', async () => {
    skillsList = { skills: [], sourceProject: null };
    const cases: Array<[unknown, string]> = [
      // `releases:read` alone is an entry that may designate the source.
      [{ 'app-spec': { allow: ['releases:read'] } }, AGENT_SKILLS_EMPTY_UNUSABLE],
      // Without `releases:read` (or with it denied) there is no such entry.
      [{ 'app-spec': { allow: ['patches:write'] } }, AGENT_SKILLS_EMPTY_UNASSIGNED],
      [{ 'app-spec': { allow: ['releases:read'], deny: ['releases:read'] } }, AGENT_SKILLS_EMPTY_UNASSIGNED],
      // The `"*"` entry gives access but never designates a source.
      [{ '*': { allow: ['releases:read', 'patches:write'] } }, AGENT_SKILLS_EMPTY_UNASSIGNED],
      // An entry keyed by the current project never designates a source (the server ignores it too).
      [{ here: { allow: ['releases:read'] } }, AGENT_SKILLS_EMPTY_UNASSIGNED],
    ];
    for (const [access, expected] of cases) {
      await mountCards({ ...CODEBASE_CONFIG, access } as unknown as ConfigResponse, 'external-skills');
      expect(host.querySelector('[data-testid="external-skills-empty"]')!.textContent, JSON.stringify(access)).toBe(expected);
      act(() => root.unmount());
      root = createRoot(host);
    }
  });

  it('[ac:ac-sekcja-settings-external-skills-m22-w] the "Agent skills" element on its own "External Skills" card (`#external-skills`) renders the set\'s skills from GET /api/external-skills, a checkbox per skill, Download ZIP fetching GET /api/external-skills/bundle, and the `c4s install-skills` CLI route', async () => {
    const [card] = await mountCards(SPEC_CONFIG, 'external-skills');
    expect(card!.decl).toMatchObject({ anchor: 'external-skills', title: 'External Skills', group: 'Integrations', weight: 20 });
    expect(card!.elements.map((e) => [e.id, e.weight, e.kind])).toEqual([['agent-skills', 10, 'custom']]);

    const el = host.querySelector<HTMLElement>('#external-skills [data-testid="external-skills-agent-skills"]')!;
    expect(el).not.toBeNull();
    expect(requests.some((r) => r.url === '/api/external-skills' && r.method === 'GET')).toBe(true);
    for (const s of FOUR_SKILLS) {
      expect(el.textContent).toContain(s.name);
      expect(el.textContent).toContain(s.description);
    }
    const boxes = Array.from(el.querySelectorAll<HTMLInputElement>('input[type="checkbox"]'));
    expect(boxes).toHaveLength(FOUR_SKILLS.length);
    expect(boxes.every((b) => b.checked)).toBe(true);
    expect(el.textContent).toContain(AGENT_SKILLS_HELPER);

    // Full selection → "Download ZIP"; a partial one → "Download selected".
    expect(byText(el, 'Download ZIP')).toBeDefined();
    await act(async () => {
      byText(el, 'Download ZIP')!.click();
    });
    await flush();
    const bundle = requests.find((r) => r.url.startsWith('/api/external-skills/bundle'));
    expect(bundle?.method).toBe('GET');
    expect(bundle!.url).toBe(`/api/external-skills/bundle?skills=${FOUR_SKILLS.map((s) => s.slug).join(',')}`);
    await act(async () => {
      boxes[0]!.click();
    });
    expect(byText(el, 'Download selected')).toBeDefined();

    expect(el.querySelector('[data-testid="skills-cli-hint"]')!.textContent).toContain('c4s install-skills --project here');
  });
});
