/**
 * 2.1.89 — L19 `Moduł wymaga` (M02 `6h6zkenb`): every module that lists `pages`
 * reads the project's capability set and is not mounted without it. Proven on
 * a real project context of a type without `pages`, against a `spec` control.
 * No host type lacks `pages` in this window, so the host's entries are extended
 * through their module seam with one that does (empty set, `— brak` starter
 * content — the only shape the registry admits).
 */
import fs from 'node:fs';
import path from 'node:path';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { ProjectTypeEntry } from '../project-types/registry.js';
import type { PluginTestApp } from '../../../tests/helpers/plugin-test-setup.js';

const NO_PAGES: ProjectTypeEntry = {
  slug: 'no-pages-type',
  name: 'No Pages',
  description: 'd',
  position: 990,
  icon: 'Circle',
  railLabel: 'No Pages',
  promptDescription: 'p',
  capabilities: { subjects: [], switches: [], others: {} },
  onboarding: null,
  starterContent: null,
};

describe('a project context without `pages` mounts no module that requires it (2.1.89)', () => {
  let none: PluginTestApp;
  let spec: PluginTestApp;

  beforeAll(async () => {
    vi.resetModules();
    vi.doMock('../project-types/entries.js', async (importOriginal) => {
      const actual = await importOriginal<typeof import('../project-types/entries.js')>();
      return { ...actual, HOST_PROJECT_TYPE_ENTRIES: [...actual.HOST_PROJECT_TYPE_ENTRIES, NO_PAGES] };
    });
    const { createPluginTestApp } = await import('../../../tests/helpers/plugin-test-setup.js');
    none = await createPluginTestApp([], { projectType: 'no-pages-type' });
    spec = await createPluginTestApp([]);
  }, 120_000);

  afterAll(async () => {
    await none?.cleanup();
    await spec?.cleanup();
    vi.doUnmock('../project-types/entries.js');
    vi.resetModules();
  });

  it('[goal:pages-capability] M12: no `/_meta/mcp-config` and no `/mcp` mount without `pages`; both exist with it', async () => {
    expect((await request(none.app).get(`${none.baseUrl}/_meta/mcp-config`)).status).toBe(404);
    const cfg = await request(spec.app).get(`${spec.baseUrl}/_meta/mcp-config`);
    expect(cfg.status).toBe(200);
    expect(Array.isArray(cfg.body.variants)).toBe(true);

    const init = { jsonrpc: '2.0', id: 1, method: 'initialize', params: {} };
    const noMcp = await request(none.app).post(`${none.baseUrl}/mcp`).send(init);
    expect(noMcp.status).toBe(404);
    // Control: the protocol mount answers (whatever its handshake verdict), not "no route".
    const mcp = await request(spec.app)
      .post(`${spec.baseUrl}/mcp`)
      .set('Accept', 'application/json, text/event-stream')
      .send(init);
    expect(mcp.status).not.toBe(404);
  });

  it('[goal:pages-capability] M15: no `/writing-styles` route without `pages`; it lists styles with it', async () => {
    expect((await request(none.app).get(`${none.baseUrl}/writing-styles`)).status).toBe(404);
    const res = await request(spec.app).get(`${spec.baseUrl}/writing-styles`);
    expect(res.status).toBe(200);
    expect(res.body).toHaveProperty('available');
    // The settings module itself (no requirement) stays — and it is the no-`pages` type.
    const cfg = await request(none.app).get(`${none.baseUrl}/config`);
    expect(cfg.status).toBe(200);
    expect(cfg.body.projectType).toBe('no-pages-type');
  });

  it('[goal:pages-capability] the other requiring modules (M06, M08, M10, M14, M36, M56) have no route without `pages`', async () => {
    const paths = ['/sections', '/todos', '/plans', '/page-links', '/artifacts/plan', '/shadow-diff'];
    for (const p of paths) {
      expect((await request(none.app).get(`${none.baseUrl}${p}`)).status, p).toBe(404);
    }
    // 2.1.99 (M22 `me0mgrms` removed): M22 requires nothing — its list answers
    // without `pages`, with no source project and an empty set (`8tvwx2ry`).
    const skills = await request(none.app).get(`${none.baseUrl}/external-skills`);
    expect(skills.status).toBe(200);
    expect(skills.body).toEqual({ skills: [], sourceProject: null });
    // Control: in `spec` at least the list routes answer.
    expect((await request(spec.app).get(`${spec.baseUrl}/todos`)).status).toBe(200);
    expect((await request(spec.app).get(`${spec.baseUrl}/artifacts/plan`)).status).toBe(200);
  });

  it('[goal:pages-capability] M15: the `writingStyle` key is not the project\'s without `pages` — GET /config leaves it out, PATCH does not write it', async () => {
    const cfg = await request(none.app).get(`${none.baseUrl}/config`);
    expect(cfg.status).toBe(200);
    expect(cfg.body).not.toHaveProperty('writingStyle');
    expect(cfg.body).not.toHaveProperty('writingStyleUnavailable');
    const before = fs.readFileSync(path.join(none.cwd, '.claude4spec', 'config.json'), 'utf8');
    const patch = await request(none.app).patch(`${none.baseUrl}/config`).send({ writingStyle: 'no-such-style' });
    expect(patch.status).toBeLessThan(300);
    expect(patch.body).not.toHaveProperty('writingStyle');
    const after = JSON.parse(fs.readFileSync(path.join(none.cwd, '.claude4spec', 'config.json'), 'utf8'));
    expect(after).not.toHaveProperty('writingStyle');
    expect(after).toEqual(JSON.parse(before));
    // Control: with `pages` the key is answered, and an unselectable slug is refused by its rule.
    const specCfg = await request(spec.app).get(`${spec.baseUrl}/config`);
    expect(specCfg.body).toHaveProperty('writingStyle');
    expect((await request(spec.app).patch(`${spec.baseUrl}/config`).send({ writingStyle: 'no-such-style' })).status).toBe(400);
  });

  it('[goal:pages-capability] M02/M06 `page-tools` is not in the MCP pool without `pages`; it is with it', () => {
    const names = (t: PluginTestApp) => {
      const out: string[] = [];
      t.host.buildMcpServers({ include: (n) => (out.push(n), false) });
      return out;
    };
    expect(names(none)).not.toContain('page-tools');
    expect(names(none)).not.toContain('reference-tools');
    // 2.1.121 (M17 `tutwwt5x`): the release operations have no `pages` gate any more.
    expect(names(none)).toContain('release-tools');
    expect(names(spec)).toEqual(expect.arrayContaining(['page-tools', 'reference-tools', 'release-tools']));
  });

  it('[ac:ac-get-api-releases-jest-montowane-w-pro] 2.1.121 (M17 `tutwwt5x`): `GET /releases` is mounted without `pages` too', async () => {
    const res = await request(none.app).get(`${none.baseUrl}/releases`);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ releases: [] });
  });

  it('[goal:pages-capability] M08/M14: their file-change reactions are not bound without `pages` — a page with a TODO raises no `todos:changed`', async () => {
    const page = '<todo comment="x"/>\n\nSee @other.md.\n';
    for (const t of [none, spec]) {
      fs.mkdirSync(path.join(t.cwd, 'pages'), { recursive: true });
      fs.writeFileSync(path.join(t.cwd, 'pages', 'gated.md'), page);
      t.broadcasts.length = 0;
      await t.runWatchChain('pages:pages', 'gated.md', 'external');
    }
    const kinds = (t: PluginTestApp) => t.broadcasts.map((e) => (e as { kind: string }).kind);
    expect(kinds(none)).not.toContain('todos:changed');
    expect(kinds(spec)).toContain('todos:changed');
  });

  it('[goal:pages-capability] M15: a hand-edited `writingStyle` does not stop the start without `pages`; with it the start refuses the slug', async () => {
    const handEdit = (cwd: string) => {
      const file = path.join(cwd, '.claude4spec', 'config.json');
      fs.writeFileSync(file, JSON.stringify({ ...JSON.parse(fs.readFileSync(file, 'utf8')), writingStyle: 'no-such-style' }));
    };
    const { createPluginTestApp } = await import('../../../tests/helpers/plugin-test-setup.js');
    const edited = await createPluginTestApp([], { projectType: 'no-pages-type', beforeBuild: handEdit });
    try {
      const cfg = await request(edited.app).get(`${edited.baseUrl}/config`);
      expect(cfg.status).toBe(200);
      expect(cfg.body).not.toHaveProperty('writingStyle');
    } finally {
      await edited.cleanup();
    }
    await expect(createPluginTestApp([], { beforeBuild: handEdit })).rejects.toThrow(/no-such-style/);
  }, 120_000);
});
