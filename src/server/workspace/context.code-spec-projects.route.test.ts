/**
 * 2.1.93 — M64 Code Spec Projects on a real project context (built by
 * `buildProjectContext` through the plugin-test harness):
 *
 *  - L19 `mj4u0rz8`: the module exists only with the subject `sources` — its route
 *    `/api/code-spec-projects` is mounted in a Codebase project and not in a
 *    Specification project;
 *  - 2.2.8 (M64 `88s95dfu`, M77 `m5rt1n64`): the list reads the `access`
 *    relation — the targets of the entries holding the whole `#spec-projects`
 *    package, in append order; an entry keyed by the current project's id is
 *    refused on write (`400`) and the list stays as it was.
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

  // 2.2.8 (M64 `88s95dfu`, M77 `m5rt1n64`, file v6): the key is gone — a spec
  // project is an `access` entry holding the whole `#spec-projects` package.
  it('[section:88s95dfu] `code.specProjects` is no field of the registry any more', () => {
    expect(STATIC_FIELD_REGISTRY.get('code.specProjects')).toBeUndefined();
  });

  it('[section:mj4u0rz8] [entity:get-api-code-spec-projects] the route is mounted in a Codebase project (the subject `sources`) and answers 200 with an empty list by default; a Specification project has no such route', async () => {
    const res = await request(code.app).get(`${code.baseUrl}/code-spec-projects`);
    expect(res.status).toBe(200);
    const data = res.body.data as CodeSpecProjectsResponse;
    expect(data.projects).toEqual([]);
    expect(Array.isArray(data.candidates)).toBe(true);
    expect(data.candidates.some((c) => c.id === code.projectId)).toBe(false);

    expect((await request(spec.app).get(`${spec.baseUrl}/code-spec-projects`)).status).toBe(404);
  });

  it('[section:88s95dfu] PATCH /config writes `access` entries with the #spec-projects package — a target outside the workspace is kept — GET derives `code.specProjects` from them, and the next read of the list uses it', async () => {
    const pkg = { allow: ['releases:read', 'patches:write'] };
    const patch = await request(code.app)
      .patch(`${code.baseUrl}/config`)
      .send({ access: { ghost: pkg, 'other-ghost': pkg, partial: { allow: ['releases:read'] } } });
    expect(patch.status).toBe(200);
    const file = JSON.parse(fs.readFileSync(configPath(code.cwd), 'utf8')) as { code?: unknown; access?: Record<string, unknown> };
    expect(Object.keys(file.access ?? {})).toEqual(['ghost', 'other-ghost', 'partial']);
    expect(file).not.toHaveProperty('code');

    const cfg = await request(code.app).get(`${code.baseUrl}/config`);
    expect(cfg.status).toBe(200);
    // The thin adapter: only an entry with the whole package connects.
    expect(cfg.body.code).toEqual({ specProjects: ['ghost', 'other-ghost'] });

    const list = await request(code.app).get(`${code.baseUrl}/code-spec-projects`);
    expect(list.status).toBe(200);
    expect((list.body.data as CodeSpecProjectsResponse).projects).toEqual([
      { id: 'ghost', name: null, projectType: null, status: 'not-in-workspace' },
      { id: 'other-ghost', name: null, projectType: null, status: 'not-in-workspace' },
    ]);

    // A wrong wire type is the type check's refusal.
    expect((await request(code.app).patch(`${code.baseUrl}/config`).send({ access: { ghost: 'x' } })).status).toBe(400);
    // The legacy key is no field: a PATCH of it writes nothing.
    await request(code.app).patch(`${code.baseUrl}/config`).send({ code: { specProjects: ['ghost'] } });
    expect(JSON.parse(fs.readFileSync(configPath(code.cwd), 'utf8'))).not.toHaveProperty('code');
  });

  it('[entity:code-spec-project-row] 7.3-05: an entry PATCHed later goes to the end of the list; the earlier ones keep their places', async () => {
    const pkg = { allow: ['releases:read', 'patches:write'] };
    const patch = await request(code.app).patch(`${code.baseUrl}/config`).send({ access: { late: pkg } });
    expect(patch.status).toBe(200);
    const list = await request(code.app).get(`${code.baseUrl}/code-spec-projects`);
    expect(list.status).toBe(200);
    expect((list.body.data as CodeSpecProjectsResponse).projects.map((p) => p.id)).toEqual(['ghost', 'other-ghost', 'late']);
  });

  it('[entity:code-spec-project-row] 7.3-04: PATCH /config with an `access` entry for the current project\'s id is refused and the list does not change', async () => {
    const before = (await request(code.app).get(`${code.baseUrl}/code-spec-projects`)).body.data as CodeSpecProjectsResponse;
    const fileBefore = fs.readFileSync(configPath(code.cwd), 'utf8');
    const patch = await request(code.app)
      .patch(`${code.baseUrl}/config`)
      .send({ access: { [code.projectId]: { allow: ['releases:read', 'patches:write'] } } });
    expect(patch.status).toBe(400);
    expect(fs.readFileSync(configPath(code.cwd), 'utf8')).toBe(fileBefore);
    const after = (await request(code.app).get(`${code.baseUrl}/code-spec-projects`)).body.data as CodeSpecProjectsResponse;
    expect(after).toEqual(before);
    expect(after.projects.some((p) => p.id === code.projectId)).toBe(false);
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

  it('[section:55smxc9f] a project without the subject `sources` does not have the key: GET /config does not return it', async () => {
    const cfg = await request(spec.app).get(`${spec.baseUrl}/config`);
    expect(cfg.status).toBe(200);
    expect(cfg.body).not.toHaveProperty('code');
  });
});
