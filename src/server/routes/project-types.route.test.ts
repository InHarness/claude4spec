import { describe, expect, it } from 'vitest';
import express from 'express';
import request from 'supertest';
import { projectTypesRouter } from '../workspace/routes.js';
import { buildProjectTypeRegistry, hostProjectTypeRegistry } from '../project-types/registry.js';
import { HOST_PROJECT_TYPE_ENTRIES } from '../project-types/entries.js';
import { hostCapabilityRegistry } from '../project-types/capabilities.js';
import { buildFieldRegistry } from '../settings/registry.js';

/**
 * 2.1.77 (M57 L4, endpoint `get-api-workspace-project-types`, DTO
 * `project-type-list-response`): the type list for the create-project page,
 * mounted outside the project prefix as `startServer` mounts it. The app here
 * has no project, no project context and no `/api/projects/:id` dispatch.
 */
const appWithoutProject = () => {
  const app = express();
  app.use('/api/workspace/project-types', projectTypesRouter({ types: hostProjectTypeRegistry() }));
  return app;
};

describe('GET /api/workspace/project-types (2.1.77)', () => {
  it('[ac:ac-get-api-workspace-project-types-zwrac] returns slug, name and user description of every registry type, with no project open', async () => {
    const res = await request(appWithoutProject()).get('/api/workspace/project-types');
    expect(res.status).toBe(200);
    const expected = hostProjectTypeRegistry()
      .list()
      .map((e) => ({ slug: e.slug, name: e.name, description: e.description, icon: e.icon, railLabel: e.railLabel }));
    expect(res.body).toEqual({ types: expected });
    expect(res.body.types.map((t: { slug: string }) => t.slug)).toEqual(['spec', 'codebase', 'skill', 'writing-style', 'workflow', 'agent']);
  });

  it('[ac:ac-get-api-workspace-project-types-zwrac-3] returns the icon of every registry type (2.1.150)', async () => {
    const res = await request(appWithoutProject()).get('/api/workspace/project-types');
    expect(res.status).toBe(200);
    expect(res.body.types.map((t: { slug: string; icon: string }) => [t.slug, t.icon])).toEqual(
      hostProjectTypeRegistry()
        .list()
        .map((e) => [e.slug, e.icon]),
    );
    expect(res.body.types.map((t: { icon: string }) => t.icon)).toEqual(['BookOpen', 'Code', 'Sparkles', 'PenLine', 'Workflow', 'Bot']);
  });

  it('[ac:ac-get-api-workspace-project-types-zwrac-4] returns the rail label of every registry type (2.1.150)', async () => {
    const res = await request(appWithoutProject()).get('/api/workspace/project-types');
    expect(res.status).toBe(200);
    expect(res.body.types.map((t: { slug: string; railLabel: string }) => [t.slug, t.railLabel])).toEqual(
      hostProjectTypeRegistry()
        .list()
        .map((e) => [e.slug, e.railLabel]),
    );
    expect(res.body.types.map((t: { railLabel: string }) => t.railLabel)).toEqual(['Specs', 'Code', 'Skills', 'Styles', 'Workflows', 'Agents']);
  });

  it('[endpoint:get-api-workspace-project-types] answers 200 with exactly the ProjectTypeListResponse fields, in registry order', async () => {
    const res = await request(appWithoutProject()).get('/api/workspace/project-types');
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toMatch(/application\/json/);
    // DTO `project-type-list-response`: `types` (required) and nothing else …
    expect(Object.keys(res.body)).toEqual(['types']);
    expect(Array.isArray(res.body.types)).toBe(true);
    expect(res.body.types.length).toBe(6);
    // … and each card carries exactly slug, name, description, icon and
    // (2.1.150) rail label — all strings; no prompt description, no capability set.
    for (const card of res.body.types as Array<Record<string, unknown>>) {
      expect(Object.keys(card).sort()).toEqual(['description', 'icon', 'name', 'railLabel', 'slug']);
      expect(typeof card.icon).toBe('string');
      expect(card.icon).not.toBe('');
      expect(typeof card.railLabel).toBe('string');
      expect((card.railLabel as string).length).toBeGreaterThan(0);
      expect((card.railLabel as string).length).toBeLessThanOrEqual(10);
      expect(typeof card.slug).toBe('string');
      expect(card.slug).toMatch(/^[a-z0-9]+(?:-[a-z0-9]+)*$/);
      expect(typeof card.name).toBe('string');
      expect(typeof card.description).toBe('string');
    }
    expect(res.body.types.map((t: { name: string }) => t.name)).toEqual(['Specification', 'Codebase', 'Skill', 'Writing Style', 'Workflow', 'Agent']);
  });

  it('takes no parameters: a query string changes nothing', async () => {
    const plain = await request(appWithoutProject()).get('/api/workspace/project-types');
    const withQuery = await request(appWithoutProject()).get('/api/workspace/project-types?project=x&type=skill');
    expect(withQuery.status).toBe(200);
    expect(withQuery.body).toEqual(plain.body);
  });

  it('[ac:ac-get-api-workspace-project-types-zwrac-2] returns the types ascending by position, whatever their registration order, and never the position itself (2.1.86)', async () => {
    const reversed = buildProjectTypeRegistry([...HOST_PROJECT_TYPE_ENTRIES].reverse(), {
      capabilities: hostCapabilityRegistry(),
      fields: buildFieldRegistry(),
    });
    const app = express();
    app.use('/api/workspace/project-types', projectTypesRouter({ types: reversed }));
    const res = await request(app).get('/api/workspace/project-types');
    expect(res.status).toBe(200);
    expect(res.body.types.map((t: { slug: string }) => t.slug)).toEqual(['spec', 'codebase', 'skill', 'writing-style', 'workflow', 'agent']);
    const plain = await request(appWithoutProject()).get('/api/workspace/project-types');
    expect(res.body).toEqual(plain.body);
    for (const card of res.body.types as Array<Record<string, unknown>>) expect(card).not.toHaveProperty('position');
  });
});
