import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createPluginTestApp, type PluginTestApp } from '../../../tests/helpers/plugin-test-setup.js';
import { contextTypeRegistryFor } from '../services/chat-context.js';
import { SKILL_PROJECT_TYPE, SPEC_PROJECT_TYPE } from '../project-types/entries.js';

/**
 * 2.1.77 (M21 `dcagtfpe`/`msujcqhu`, M36 `ff7ootuy`, M44 `1j39ajh8`) — the
 * context of a project without `briefs` has no brief module.
 *
 * 2.1.121: `briefs` moved from Specification (M58) to Codebase (M61), so neither
 * a `skill` nor a `spec` project has briefs. Patches follow `pages` now (M23
 * `iifnvhtu`, M36 `ff7ootuy`): both types have the `patch` artifact kind, the
 * `/patches` route and the `patch` context type. Proven on real project contexts.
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

  it('[ac:ac-rejestr-typow-kontekstu-projektu-spec] the context-type registry of a `spec` project is `chat`, `patch` and `ask`; a `skill` project has the same rows — no `brief` without `briefs`', () => {
    expect([...spec.contextTypes]).toEqual(['chat', 'patch', 'ask']);
    expect(Object.keys(contextTypeRegistryFor(new Set(SPEC_PROJECT_TYPE.capabilities)))).toEqual(['chat', 'patch', 'ask']);
    expect([...skill.contextTypes]).toEqual(['chat', 'patch', 'ask']);
    const skillRegistry = contextTypeRegistryFor(new Set(SKILL_PROJECT_TYPE.capabilities));
    expect(Object.keys(skillRegistry)).toEqual(['chat', 'patch', 'ask']);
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
