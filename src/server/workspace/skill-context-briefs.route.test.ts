import fs from 'node:fs';
import path from 'node:path';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createPluginTestApp, type PluginTestApp } from '../../../tests/helpers/plugin-test-setup.js';
import { contextTypeRegistryFor } from '../services/chat-context.js';
import { SKILL_PROJECT_TYPE, SPEC_PROJECT_TYPE } from '../project-types/entries.js';
import { typeItemsOf } from '../project-types/registry.js';

/**
 * 2.1.77 (M21 `dcagtfpe`/`msujcqhu`, M36 `ff7ootuy`, M44 `1j39ajh8`) — the
 * context of a project without `briefs` has no brief module.
 *
 * 2.1.121: `briefs` moved from Specification (M58) to Codebase (M61), so neither
 * a `skill` nor a `spec` project has briefs. Patches follow `pages` now (M23
 * `iifnvhtu`, M36 `ff7ootuy`): both types have the `patch` artifact kind and the
 * `/patches` route. 2.2.8 (brief §1.4, §3.1): the `patch` context type requires
 * the subject `patches`, which both types have, so both registries carry it.
 * Proven on real project contexts.
 */
describe('context of a project without `briefs` — no brief module (2.1.121)', () => {
  let skill: PluginTestApp;
  let spec: PluginTestApp;

  beforeAll(async () => {
    skill = await createPluginTestApp([], { projectType: 'skill' });
    spec = await createPluginTestApp([]);
  }, 120_000);

  afterAll(async () => {
    await skill?.cleanup();
    await spec?.cleanup();
  });

  it('[ac:ac-rejestr-typow-kontekstu-projektu-spec] the context-type registry of a `spec` project is `chat`, `patch` and `pages_reader`; a `skill` project has `chat`, `patch` and `pages_reader` — no `brief` without `briefs`', () => {
    expect([...spec.contextTypes]).toEqual(['chat', 'patch', 'pages_reader']);
    expect(Object.keys(contextTypeRegistryFor(new Set(typeItemsOf(SPEC_PROJECT_TYPE))))).toEqual(['chat', 'patch', 'pages_reader']);
    expect([...skill.contextTypes]).toEqual(['chat', 'patch', 'pages_reader']);
    const skillRegistry = contextTypeRegistryFor(new Set(typeItemsOf(SKILL_PROJECT_TYPE)));
    expect(Object.keys(skillRegistry)).toEqual(['chat', 'patch', 'pages_reader']);
    expect(skillRegistry.brief).toBeUndefined();
  });

  it('[section:ff7ootuy] GET /api/artifacts/brief answers 404 UNKNOWN_ARTIFACT_KIND without `briefs`; `patch` and `plan` answer with `pages`', async () => {
    for (const app of [skill, spec]) {
      const res = await request(app.app).get(`${app.baseUrl}/artifacts/brief`);
      expect(res.status).toBe(404);
      expect(res.body.error.code).toBe('UNKNOWN_ARTIFACT_KIND');
      expect((await request(app.app).get(`${app.baseUrl}/artifacts/patch`)).status).toBe(200);
      expect((await request(app.app).get(`${app.baseUrl}/artifacts/plan`)).status).toBe(200);
    }
  });

  it('M21 `dcagtfpe`: the `/api/briefs` route is not mounted without `briefs`', async () => {
    expect((await request(skill.app).post(`${skill.baseUrl}/briefs`).send({})).status).toBe(404);
    expect((await request(spec.app).post(`${spec.baseUrl}/briefs`).send({})).status).toBe(404);
  });
});

/**
 * 2.2.20 (M36 `ff7ootuy`, `b1uo4ad4`) — the `:kind` set of `/api/artifacts/:kind/...`
 * follows the project's subjects (`artifactKindsInProject(capabilities)`), never
 * the disk: a leftover `.claude4spec/briefs` with a file, laid down before the
 * context is built, gives a `spec` project (no `briefs`) no brief kind.
 */
describe('artifact family of a project without `briefs` with a leftover .claude4spec/briefs (2.2.20)', () => {
  const LEFTOVER = '---\ntitle: Leftover\n---\n\n# Leftover\n';
  let spec: PluginTestApp;
  let leftover = '';

  beforeAll(async () => {
    spec = await createPluginTestApp([], {
      beforeBuild: (cwd) => {
        const dir = path.join(cwd, '.claude4spec', 'briefs');
        fs.mkdirSync(dir, { recursive: true });
        leftover = path.join(dir, 'leftover.md');
        fs.writeFileSync(leftover, LEFTOVER);
      },
    });
  }, 120_000);

  afterAll(async () => {
    await spec?.cleanup();
  });

  it('[ac:ac-zadanie-artefaktu-rodziny-api-artifac] GET/PUT /api/artifacts/briefs/… and /api/artifacts/brief/… answer 404 UNKNOWN_ARTIFACT_KIND although .claude4spec/briefs holds a file', async () => {
    for (const kind of ['briefs', 'brief']) {
      for (const suffix of ['', '/leftover.md', '/leftover.md/versions', '/leftover.md/threads']) {
        const res = await request(spec.app).get(`${spec.baseUrl}/artifacts/${kind}${suffix}`);
        expect(res.status, `${kind}${suffix}`).toBe(404);
        expect(res.body.error?.code, `${kind}${suffix}`).toBe('UNKNOWN_ARTIFACT_KIND');
      }
      const put = await request(spec.app)
        .put(`${spec.baseUrl}/artifacts/${kind}/leftover.md/content`)
        .send({ content: '# Changed\n', expectedHash: 'x' });
      expect(put.status, `PUT ${kind}`).toBe(404);
      expect(put.body.error?.code, `PUT ${kind}`).toBe('UNKNOWN_ARTIFACT_KIND');
    }
    // The leftover file stays untouched.
    expect(fs.readFileSync(leftover, 'utf8')).toBe(LEFTOVER);
  });
});
