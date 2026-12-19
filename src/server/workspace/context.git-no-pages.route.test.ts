/**
 * 2.1.89 (L19 q0ez9vkq) — on a real project context of a type without
 * `pages`, `GET /git/status` detects the repository. 2.1.111 (M28): the
 * `git.enabled` switch is gone — a `spec` project (with `pages`) in a detected
 * repository is detected the same way. 2.1.131 (M28 dj6r1sam): no branch list
 * and no checkout route any more. No host type lacks `pages` in this window,
 * so the host's entries are extended through their module seam (as in
 * `context.pages-capability.route.test.ts`).
 *
 * The type carries the subject `sources`: without `pages` the project has no user root
 * (M61 `9uti5l4s`), so the repository is detected through the `sources` root
 * (dir `.`, M28 `mm4bidri`), as in a Codebase project.
 *
 * 2.1.158 (M28 `3buwjux7`, `qdgstq7n`): the git routes are mounted once per
 * process under `/api/git`, not under the project prefix. The suite mounts
 * `gitRouter` over the context's git service, as `index.ts` does over the
 * workspace's built projects, and checks the per-project mount is gone.
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import express from 'express';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { ProjectTypeEntry } from '../project-types/registry.js';
import type { PluginTestApp } from '../../../tests/helpers/plugin-test-setup.js';
import { gitRouter } from '../routes/git.js';
import { errorHandler } from '../routes/errors.js';

const NO_PAGES: ProjectTypeEntry = {
  slug: 'no-pages-git-type',
  name: 'No Pages',
  description: 'd',
  position: 991,
  icon: 'Circle',
  railLabel: 'No Pages',
  promptDescription: 'p',
  capabilities: { subjects: ['sources'], switches: [], others: {} },
  onboarding: null,
  starterContent: null,
};

function initRepo(cwd: string): void {
  const git = (...args: string[]) => execFileSync('git', args, { cwd, stdio: 'ignore' });
  git('init', '-b', 'main');
  git('config', 'user.email', 'test@example.com');
  git('config', 'user.name', 'Test');
  fs.writeFileSync(path.join(cwd, '.gitignore'), '.claude4spec/\n');
  fs.writeFileSync(path.join(cwd, 'main.ts'), 'export {};\n');
  git('add', '.gitignore', 'main.ts');
  git('commit', '-m', 'seed');
  git('branch', 'feature');
}

describe('git status on a project context without `pages` (2.1.89)', () => {
  let none: PluginTestApp;
  let spec: PluginTestApp;

  beforeAll(async () => {
    vi.resetModules();
    vi.doMock('../project-types/entries.js', async (importOriginal) => {
      const actual = await importOriginal<typeof import('../project-types/entries.js')>();
      return { ...actual, HOST_PROJECT_TYPE_ENTRIES: [...actual.HOST_PROJECT_TYPE_ENTRIES, NO_PAGES] };
    });
    const { createPluginTestApp } = await import('../../../tests/helpers/plugin-test-setup.js');
    none = await createPluginTestApp([], { projectType: 'no-pages-git-type', beforeBuild: initRepo });
    spec = await createPluginTestApp([], { beforeBuild: initRepo });
  }, 120_000);

  afterAll(async () => {
    await none?.cleanup();
    await spec?.cleanup();
    vi.doUnmock('../project-types/entries.js');
    vi.resetModules();
  });

  /** The process-level git router over the harness context's git service; the workspace repository is the project's. */
  function processApp(t: PluginTestApp): express.Express {
    const app = express();
    app.use(express.json());
    app.use(
      '/api/git',
      gitRouter({
        services: () => (t.gitService ? [t.gitService] : []),
        workspaceRepoRoot: async () => (await t.gitService?.probeRepo())?.rootPath ?? null,
      }),
    );
    app.use('/api', errorHandler);
    return app;
  }

  it('[goal:git-core] with or without `pages`: GET /api/git/status detects the repository on the current branch — a detected repository is the whole gate', async () => {
    const status = await request(processApp(none)).get('/api/git/status');
    expect(status.body.detected).toBe(true);
    expect(status.body.branch).toBe('main');

    // Named by `repoRoot` — the same repository.
    const named = await request(processApp(none)).get('/api/git/status').query({ repoRoot: status.body.rootPath });
    expect(named.body.detected).toBe(true);
    expect(named.body.branch).toBe('main');

    // The `spec` type (with `pages`): no switch to turn on.
    const specStatus = await request(processApp(spec)).get('/api/git/status');
    expect(specStatus.body.detected).toBe(true);
    expect(specStatus.body.branch).toBe('main');
  });

  it('[goal:git-core] no per-project git mount: GET <project prefix>/git/status answers 404', async () => {
    const res = await request(none.app).get(`${none.baseUrl}/git/status`);
    expect(res.status).toBe(404);
  });
});
