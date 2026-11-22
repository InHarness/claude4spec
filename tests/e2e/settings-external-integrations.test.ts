import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright';

/**
 * E2E: Settings "External MCP" card (0.2.93; 2.1.99 — the old "External
 * Integrations" card split into `#external-mcp` (M12) and `#external-skills` (M22)).
 *
 * Runs against a LIVE app pointed at by `C4S_E2E_BASE_URL` (normally an
 * env-runner environment built from the branch under test); skips otherwise.
 *
 * What a route test cannot see: that the MCP block shows ONE snippet at a time
 * and a pill swaps it rather than stacking another, and that Copy puts the
 * server's snippet on the clipboard byte for byte.
 */
const BASE = process.env.C4S_E2E_BASE_URL?.replace(/\/$/, '');

interface WorkspaceProject {
  id: string;
}

interface McpConfigResponse {
  variants: Array<{ id: string; label: string; snippet: string }>;
}

describe.skipIf(!BASE)('settings — External MCP and External Skills (0.2.93, 2.1.99)', () => {
  let browser: Browser;
  let context: BrowserContext;
  let page: Page;
  let projectId: string;
  let config: McpConfigResponse;
  const consoleErrors: string[] = [];
  const failedResponses: string[] = [];

  beforeAll(async () => {
    const ws = (await (await fetch(`${BASE}/api/workspace`)).json()) as { projects: WorkspaceProject[] };
    const project = ws.projects[0];
    if (!project) throw new Error('no project registered in the environment');
    projectId = project.id;
    await fetch(`${BASE}/api/projects/${projectId}/config`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ onboardingCompleted: true }),
    });
    const res = await fetch(`${BASE}/api/projects/${projectId}/_meta/mcp-config`);
    expect(res.status).toBe(200);
    config = (await res.json()) as McpConfigResponse;

    browser = await chromium.launch();
    context = await browser.newContext({
      viewport: { width: 1280, height: 900 },
      permissions: ['clipboard-read', 'clipboard-write'],
    });
    page = await context.newPage();
    page.on('console', (msg) => {
      if (msg.type() === 'error') consoleErrors.push(msg.text());
    });
    page.on('response', (r) => {
      if (r.status() >= 400) failedResponses.push(`${r.status()} ${r.url()}`);
    });
    await page.goto(`${BASE}/p/${projectId}/settings#external-mcp`, { waitUntil: 'networkidle' });
  }, 60_000);

  afterAll(async () => {
    await browser?.close();
  });

  it('the route answers three server-rendered variants in presentation order', () => {
    expect(config.variants.map((v) => v.id)).toEqual(['http-project', 'http-workspace', 'stdio']);
    for (const v of config.variants) {
      // The workspace-bound entry carries no project: each call names its own.
      if (v.id === 'http-workspace') {
        expect(v.snippet).toContain('/api/workspace/mcp?profile=');
        expect(v.snippet).not.toContain('project=');
      } else {
        expect(v.snippet).toContain(projectId);
      }
    }
  });

  it('2.1.99: two cards, External MCP then External Skills, between Entities and Agent — the old External Integrations card is gone', async () => {
    const card = page.locator('#external-mcp');
    const skills = page.locator('#external-skills');
    await expect.poll(() => card.count()).toBe(1);
    await expect.poll(() => skills.count()).toBe(1);
    expect(await page.locator('#external-integrations').count()).toBe(0);
    await expect.poll(() => card.getByRole('heading', { name: 'External MCP' }).count()).toBe(1);
    await expect.poll(() => skills.getByRole('heading', { name: 'External Skills' }).count()).toBe(1);
    const order = await page.evaluate(() =>
      [...document.querySelectorAll('section[id]')].map((s) => s.id),
    );
    const at = (id: string) => order.indexOf(id);
    expect(at('entities')).toBeLessThan(at('external-mcp'));
    expect(at('external-mcp')).toBeLessThan(at('external-skills'));
    expect(at('external-skills')).toBeLessThan(at('agent'));
    // 2.1.58: the Plugin pool card stands on the workspace settings page.
    expect(at('plugin-pool')).toBe(-1);
    expect(at('about')).toBeLessThan(at('index-status'));
    expect(at('index-status')).toBeLessThan(at('danger-zone'));
    // No Save in either card; the MCP card has no download.
    expect(await card.getByRole('button', { name: /save/i }).count()).toBe(0);
    expect(await card.getByRole('button', { name: /download/i }).count()).toBe(0);
    expect(await skills.getByRole('button', { name: 'Save', exact: true }).count()).toBe(0);
  });

  it('one snippet at a time — a pill swaps it, Copy copies it verbatim', async () => {
    const card = page.locator('#external-mcp');
    const snippet = card.locator('[data-testid="mcp-config-snippet"]');
    await expect.poll(() => snippet.count()).toBe(1);
    expect(await snippet.textContent()).toBe(config.variants[0]!.snippet);

    for (const variant of config.variants) {
      await card.locator(`[data-testid="mcp-config-pill-${variant.id}"]`).click();
      expect(await snippet.count()).toBe(1);
      await expect.poll(() => snippet.textContent()).toBe(variant.snippet);
    }

    const last = config.variants[config.variants.length - 1]!;
    await card.getByRole('button', { name: 'Copy', exact: true }).click();
    await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe(last.snippet);
  });

  it('no console errors and no failed responses', () => {
    expect(consoleErrors).toEqual([]);
    expect(failedResponses).toEqual([]);
  });
});
