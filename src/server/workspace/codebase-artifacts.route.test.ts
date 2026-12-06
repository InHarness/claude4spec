/**
 * 2.1.121 (M36 `z89ez33c`, `ff7ootuy`) — the chat-artifact family in a Codebase
 * project. M36 exists in every type and each registry entry is gated by its own
 * capability: a Codebase project (`code-root`, `code-write`, `briefs`, no
 * `pages`) has exactly the `briefs` entry. Proven on a real project context.
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createPluginTestApp, type PluginTestApp } from '../../../tests/helpers/plugin-test-setup.js';

function git(cwd: string, ...args: string[]): void {
  execFileSync('git', args, { cwd, stdio: 'ignore' });
}

function seedCode(cwd: string): void {
  git(cwd, 'init', '-b', 'main');
  git(cwd, 'config', 'user.email', 'test@example.com');
  git(cwd, 'config', 'user.name', 'Test');
  fs.writeFileSync(path.join(cwd, '.gitignore'), '.claude4spec/\n');
  fs.mkdirSync(path.join(cwd, 'src'), { recursive: true });
  fs.writeFileSync(path.join(cwd, 'src', 'main.ts'), 'export const answer = 42;\n');
  git(cwd, 'add', '.gitignore', 'src/main.ts');
  git(cwd, 'commit', '-m', 'seed');
}

describe('M36 artifact family in a Codebase project (2.1.121)', () => {
  let app: PluginTestApp;

  beforeAll(async () => {
    app = await createPluginTestApp([], { projectType: 'codebase', beforeBuild: seedCode });
  }, 120_000);

  afterAll(async () => {
    await app?.cleanup();
  });

  it('[ac:ac-w-projekcie-codebase-zadanie-get-api] GET /api/artifacts/brief answers the list of this project\'s briefs', async () => {
    const res = await request(app.app).get(`${app.baseUrl}/artifacts/brief`);
    expect(res.status).toBe(200);
    expect(Array.isArray(res.body.data?.items ?? res.body.data)).toBe(true);
  });

  it('[ac:ac-w-projekcie-codebase-zadanie-get-api-2] GET /api/artifacts/plan answers 404 UNKNOWN_ARTIFACT_KIND; so does `patch`', async () => {
    for (const kind of ['plan', 'patch']) {
      const res = await request(app.app).get(`${app.baseUrl}/artifacts/${kind}`);
      expect(res.status, kind).toBe(404);
      expect(res.body.error.code, kind).toBe('UNKNOWN_ARTIFACT_KIND');
    }
  });

  it('[section:7t2i8glz] M06 exists with `briefs`, but the page-side section reads go with `pages`: no `/sections` route', async () => {
    expect((await request(app.app).get(`${app.baseUrl}/sections`)).status).toBe(404);
  });
});
