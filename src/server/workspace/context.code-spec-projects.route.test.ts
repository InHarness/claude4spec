/**
 * 2.1.93 — M64 Code Spec Projects on a real project context (built by
 * `buildProjectContext` through the plugin-test harness):
 *
 *  - L19 `mj4u0rz8`: the module exists only with `code-root` — its route
 *    `/api/code-spec-projects` is mounted in a Codebase project and not in a
 *    Specification project;
 *  - L17 `55smxc9f`: `code.specProjects` — `string[]`, default `[]`, written
 *    through the API (an entry outside the workspace, duplicated or equal to the
 *    current project's id is no validation error), read per operation, and
 *    absent from a project without `code-root`.
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { PluginTestApp } from '../../../tests/helpers/plugin-test-setup.js';
import { configPath } from '../config.js';
import { STATIC_FIELD_REGISTRY } from '../settings/registry.js';
import type { CodeSpecProjectsResponse } from '../../shared/code-spec-projects.js';

function seedCode(cwd: string): void {
  const git = (...args: string[]) => execFileSync('git', args, { cwd, stdio: 'pipe' });
  git('init', '-q', '-b', 'main');
  git('config', 'user.email', 't@example.com');
  git('config', 'user.name', 'T');
  fs.mkdirSync(path.join(cwd, 'src'), { recursive: true });
  fs.writeFileSync(path.join(cwd, 'src', 'main.ts'), 'export const answer = 42;\n');
  git('add', 'src/main.ts');
  git('commit', '-q', '-m', 'seed');
}

describe('M64 on a real project context (2.1.93)', () => {
  let code: PluginTestApp;
  let spec: PluginTestApp;

  beforeAll(async () => {
    const { createPluginTestApp } = await import('../../../tests/helpers/plugin-test-setup.js');
    code = await createPluginTestApp([], { projectType: 'codebase', beforeBuild: seedCode });
    spec = await createPluginTestApp([]);
  }, 120_000);

  afterAll(async () => {
    await code?.cleanup();
    await spec?.cleanup();
  });

  it('[section:55smxc9f] `code.specProjects` is declared once: string[], default [], effect per-operation, no resume lock, API-writable, requires `code-root`', () => {
    const decl = STATIC_FIELD_REGISTRY.get('code.specProjects');
    expect(decl).toBeDefined();
    expect(decl!.type).toBe('string[]');
    expect(decl!.default).toEqual([]);
    expect(decl!.effect).toBe('per-operation');
    expect(decl!.resumeLock).toBe(false);
    expect(decl!.apiWritable).toBe(true);
    expect(decl!.requires).toEqual(['code-root']);
    expect(decl!.validate).toBeUndefined();
  });

  it('[section:mj4u0rz8] [entity:get-api-code-spec-projects] the route is mounted in a Codebase project (`code-root`) and answers 200 with an empty list by default; a Specification project has no such route', async () => {
    const res = await request(code.app).get(`${code.baseUrl}/code-spec-projects`);
    expect(res.status).toBe(200);
    const data = res.body.data as CodeSpecProjectsResponse;
    expect(data.projects).toEqual([]);
    expect(Array.isArray(data.candidates)).toBe(true);
    expect(data.candidates.some((c) => c.id === code.projectId)).toBe(false);

    expect((await request(spec.app).get(`${spec.baseUrl}/code-spec-projects`)).status).toBe(404);
  });

  it('[section:55smxc9f] PATCH /config writes `code.specProjects` as sent — an entry outside the workspace, a duplicate and the current id are no validation error — GET returns it, and the next read of the list uses it', async () => {
    const sent = ['ghost', 'ghost', code.projectId, 'other-ghost'];
    const patch = await request(code.app).patch(`${code.baseUrl}/config`).send({ code: { specProjects: sent } });
    expect(patch.status).toBe(200);
    const file = JSON.parse(fs.readFileSync(configPath(code.cwd), 'utf8')) as { code?: { specProjects?: string[] } };
    expect(file.code?.specProjects).toEqual(sent);

    const cfg = await request(code.app).get(`${code.baseUrl}/config`);
    expect(cfg.status).toBe(200);
    expect(cfg.body.code).toEqual({ specProjects: sent });

    const list = await request(code.app).get(`${code.baseUrl}/code-spec-projects`);
    expect(list.status).toBe(200);
    expect((list.body.data as CodeSpecProjectsResponse).projects).toEqual([
      { id: 'ghost', name: null, projectType: null, status: 'not-in-workspace' },
      { id: 'other-ghost', name: null, projectType: null, status: 'not-in-workspace' },
    ]);

    // A wrong wire type is the type check's refusal.
    expect((await request(code.app).patch(`${code.baseUrl}/config`).send({ code: { specProjects: 'ghost' } })).status).toBe(400);
  });

  it('[entity:code-spec-project-row] 2.1.116: the spec projects need no confirmation — there is no `PUT /code-spec-projects/confirmation` and no row carries `confirmed`', async () => {
    const put = await request(code.app)
      .put(`${code.baseUrl}/code-spec-projects/confirmation`)
      .send({ keep: [], confirm: ['ghost'] });
    expect(put.status).toBe(404);

    const list = await request(code.app).get(`${code.baseUrl}/code-spec-projects`);
    expect(list.status).toBe(200);
    for (const row of (list.body.data as CodeSpecProjectsResponse).projects) {
      expect(row).not.toHaveProperty('confirmed');
    }
  });

  it('[section:55smxc9f] a project without `code-root` does not have the key: GET /config does not return it', async () => {
    const cfg = await request(spec.app).get(`${spec.baseUrl}/config`);
    expect(cfg.status).toBe(200);
    expect(cfg.body).not.toHaveProperty('code');
  });
});
