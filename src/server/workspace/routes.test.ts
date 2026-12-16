import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import express from 'express';
import request from 'supertest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { WorkspaceRegistry } from './registry.js';
import { bootstrapProject } from './bootstrap.js';
import { workspaceFilePath } from './home-workspace.js';
import { readPeerConfigSummary } from './peer-config.js';
import { workspaceRouter } from './routes.js';
import { errorHandler } from '../routes/errors.js';
import type { ProjectContextCache } from './context-cache.js';
import type { WorkspaceRecord } from './types.js';

/**
 * 2.1.199 (M31 `xrgmq6y3`, `xukg6b31`) — the commit and push of
 * `workspace.json` after a composition change from the interface (add, detach,
 * purge) in a workspace whose home lies in a git repository: the verbatim
 * subject and the `C4s-Workspace` trailer, `workspace.json` alone in the
 * commit, best-effort (never a rollback, never a recovery window), `null`
 * outside a workspace repository, and no commit from anything but these
 * routes (manual edit, start, the registration core).
 */
describe('M31 workspace routes — composition commit of workspace.json (2.1.199)', () => {
  let tmp: string;
  let registryHome: string;
  let home: string;
  let registry: WorkspaceRegistry;

  const git = (args: string[], cwd = tmp) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
  const headSha = () => git(['rev-parse', 'HEAD']);
  const commitCount = () => Number(git(['rev-list', '--count', 'HEAD']));
  const lastSubject = () => git(['log', '-1', '--format=%s']);
  const lastMessage = () => git(['log', '-1', '--format=%B']);
  const lastFiles = () => git(['show', '--name-only', '--format=', 'HEAD']).split('\n').filter(Boolean);
  const WORKSPACE_JSON = 'repo/.claude4spec/workspace.json';
  /** The served name of the seeded project `api`, as the route reads it. */
  const apiName = () => readPeerConfigSummary(path.join(home, 'services', 'api')).name ?? 'api';

  const registryFile = () => path.join(registryHome, 'workspaces.json');
  const readWorkspaceJson = () =>
    JSON.parse(fs.readFileSync(workspaceFilePath(home), 'utf8')) as { projects: Array<{ id: string; path: string }> };
  const dirOf = (...segments: string[]) => {
    const dir = path.join(...segments);
    fs.mkdirSync(dir, { recursive: true });
    return dir;
  };
  const initRepo = () => {
    git(['init', '-q', '-b', 'main']);
    git(['config', 'user.name', 'Test']);
    git(['config', 'user.email', 'test@example.com']);
    git(['config', 'commit.gpgsign', 'false']);
  };
  const commitAll = () => {
    git(['add', '-A']);
    git(['commit', '-q', '--no-verify', '-m', 'init']);
  };

  beforeEach(() => {
    tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'c4s-ws-compose-')));
    initRepo();
    registryHome = dirOf(tmp, 'registry');
    home = dirOf(tmp, 'repo');
    dirOf(home, '.claude4spec');
    dirOf(home, 'services', 'api');
    fs.writeFileSync(path.join(home, 'services', 'api', '.keep'), '');
    fs.writeFileSync(
      workspaceFilePath(home),
      JSON.stringify({ projects: [{ id: 'api', path: 'services/api' }], plugins: [] }, null, 2),
    );
    fs.writeFileSync(
      registryFile(),
      JSON.stringify({
        $schemaVersion: 3,
        workspaces: [
          { name: 'team', mode: 'prod', defaultPort: 4601, home },
          { name: 'solo', mode: 'prod', defaultPort: 4602, projects: [] },
        ],
      }),
    );
    commitAll();
    registry = new WorkspaceRegistry(registryHome);
  });
  afterEach(() => {
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  const idleCache = {
    readStates: () => new Map(),
    enqueue: () => {},
    getLive: () => null,
    retire: async () => {},
    remove: () => {},
  } as unknown as ProjectContextCache;

  const appFor = (name: string, cache: ProjectContextCache = idleCache): { app: express.Express; view: WorkspaceRecord } => {
    const view = registry.openView(name);
    const app = express()
      .use(express.json())
      .use(
        '/api',
        workspaceRouter({
          registry,
          workspace: view,
          cache,
          mode: 'prod',
          activateProject: async (cwd, projectType) => bootstrapProject(registry, view, cwd, undefined, projectType).project,
        }),
      )
      .use('/api', errorHandler);
    return { app, view };
  };

  const addWeb = async (app: express.Express) => {
    const cwd = dirOf(home, 'services', 'web');
    const res = await request(app).post('/api/workspace/projects').send({ cwd, projectType: 'spec' });
    return { res, cwd };
  };

  it('[entity:post-api-workspace-projects] [entity:add-project-response] [ac:ac-dodanie-projektu-z-ui-w-workspace-ie] adding a project from the UI commits workspace.json alone with the verbatim subject and trailer, and pushes it to the upstream', async () => {
    const remote = path.join(tmp, '..', `${path.basename(tmp)}-remote.git`);
    execFileSync('git', ['init', '-q', '--bare', remote]);
    try {
      git(['remote', 'add', 'origin', remote]);
      git(['push', '-q', '-u', 'origin', 'main']);
      const before = commitCount();

      const { res, cwd } = await addWeb(appFor('team').app);

      expect(res.status).toBe(201);
      const id = res.body.projectId as string;
      const name = readPeerConfigSummary(cwd).name ?? id;
      expect(commitCount()).toBe(before + 1);
      expect(lastSubject()).toBe(`Workspace: dodano projekt ${name} (${id})`);
      expect(lastMessage()).toMatch(/^C4s-Workspace: add$/m);
      // workspace.json alone — the project's own files written by the activation stay out.
      expect(lastFiles()).toEqual([WORKSPACE_JSON]);
      expect(git(['show', `HEAD:${WORKSPACE_JSON}`])).toContain('services/web');
      expect(res.body.gitSync).toMatchObject({ status: 'committed', sha: headSha(), branch: 'main' });
      expect(res.body.gitPush).toMatchObject({ status: 'pushed' });
      expect(git(['rev-parse', 'main'], remote)).toBe(headSha());
    } finally {
      fs.rmSync(remote, { recursive: true, force: true });
    }
  });

  it('[entity:delete-api-workspace-projects-id] [entity:remove-project-response] [ac:ac-detach-projektu-z-ui-w-workspace-ie-z] detaching a project from the UI commits workspace.json with the `detach` trailer', async () => {
    const before = commitCount();

    const res = await request(appFor('team').app).delete('/api/workspace/projects/api');

    expect(res.status).toBe(200);
    expect(commitCount()).toBe(before + 1);
    expect(lastSubject()).toBe(`Workspace: odłączono projekt ${apiName()} (api)`);
    expect(lastMessage()).toMatch(/^C4s-Workspace: detach$/m);
    expect(lastFiles()).toEqual([WORKSPACE_JSON]);
    expect(res.body.gitSync).toMatchObject({ status: 'committed', sha: headSha() });
    expect(res.body.projects).toEqual([]);
    expect(res.body).toHaveProperty('redirectProjectId', null);
  });

  it('[entity:delete-api-workspace-projects-id] [entity:remove-project-response] [ac:ac-purge-projektu-z-ui-w-workspace-ie-z] purging a project from the UI commits workspace.json with the `purge` trailer', async () => {
    const before = commitCount();

    const res = await request(appFor('team').app).delete('/api/workspace/projects/api').query({ purgeData: 'true' });

    expect(res.status).toBe(200);
    expect(commitCount()).toBe(before + 1);
    expect(lastSubject()).toBe(`Workspace: usunięto projekt ${apiName()} (api)`);
    expect(lastMessage()).toMatch(/^C4s-Workspace: purge$/m);
    expect(lastFiles()).toEqual([WORKSPACE_JSON]);
    expect(res.body.gitSync).toMatchObject({ status: 'committed' });
  });

  it('[entity:post-api-workspace-projects] [ac:ac-blad-pushu-po-dodaniu-projektu-nie-co] a failed push after the add keeps the commit and the project entry in workspace.json', async () => {
    git(['remote', 'add', 'origin', path.join(tmp, 'no-such-remote.git')]);
    git(['config', 'branch.main.remote', 'origin']);
    git(['config', 'branch.main.merge', 'refs/heads/main']);
    const before = commitCount();

    const { res } = await addWeb(appFor('team').app);

    expect(res.status).toBe(201);
    expect(res.body.gitSync).toMatchObject({ status: 'committed' });
    expect(res.body.gitPush.status).toBe('error');
    expect(res.body.gitPush).not.toHaveProperty('recovery');
    expect(commitCount()).toBe(before + 1);
    expect(readWorkspaceJson().projects.map((p) => p.path)).toContain('services/web');
    expect(registry.openView('team').projects.some((p) => p.id === res.body.projectId)).toBe(true);
  });

  it('[ac:ac-reczna-edycja-workspace-json-nie-powo] a manual edit of workspace.json makes no commit — reading the workspace leaves it uncommitted', async () => {
    const head = headSha();
    dirOf(home, 'services', 'manual');
    fs.writeFileSync(
      workspaceFilePath(home),
      JSON.stringify(
        { projects: [{ id: 'api', path: 'services/api' }, { id: 'manual', path: 'services/manual' }], plugins: [] },
        null,
        2,
      ),
    );

    const { app } = appFor('team');
    const res = await request(app).get('/api/workspace');

    expect(res.status).toBe(200);
    expect(headSha()).toBe(head);
    expect(git(['status', '--porcelain', '--', WORKSPACE_JSON])).toMatch(/^ M /);
  });

  it('[ac:ac-zalozenie-workspace-u-przy-starcie-ni] founding a workspace at the start makes no commit; neither does the registration core outside the routes', () => {
    const head = headSha();
    const freshHome = dirOf(tmp, 'fresh');

    const entry = registry.selectOrCreateEntry({ cwd: freshHome, userHome: path.join(tmp, 'user-home') });
    const view = registry.openView(entry.name);
    expect(fs.existsSync(workspaceFilePath(freshHome))).toBe(true);
    expect(headSha()).toBe(head);

    // The registration core (the CLI's path) writes workspace.json but commits nothing.
    registry.registerProject(view, dirOf(freshHome, 'svc'));
    expect(headSha()).toBe(head);
  });

  it('[entity:post-api-workspace-projects] [ac:ac-dodanie-projektu-w-workspace-ie-rejes] adding a project in a registry workspace makes no commit and answers gitSync/gitPush null', async () => {
    const head = headSha();
    const cwd = dirOf(tmp, 'solo-project');

    const res = await request(appFor('solo').app).post('/api/workspace/projects').send({ cwd, projectType: 'spec' });

    expect(res.status).toBe(201);
    expect(res.body).toHaveProperty('gitSync', null);
    expect(res.body).toHaveProperty('gitPush', null);
    expect(headSha()).toBe(head);
  });

  it('[entity:post-api-workspace-projects] [ac:ac-dodanie-projektu-w-trakcie-tury-agent] adding a project while another project of the repository has an agent turn in flight still commits the composition change', async () => {
    const busy = {
      ...(idleCache as unknown as Record<string, unknown>),
      getLive: (id: string) => (id === 'api' ? { hasInFlightTurn: () => true } : null),
    } as unknown as ProjectContextCache;
    const before = commitCount();

    const { res } = await addWeb(appFor('team', busy).app);

    expect(res.status).toBe(201);
    expect(res.body.gitSync).toMatchObject({ status: 'committed' });
    expect(commitCount()).toBe(before + 1);
    expect(lastMessage()).toMatch(/^C4s-Workspace: add$/m);
  });

  it('[entity:post-api-workspace-projects] [ac:ac-blad-gita-po-dodaniu-projektu-nie-otw] a git failure after the add answers gitSync `error` without a recovery and keeps the project', async () => {
    const head = headSha();
    // A held ref lock makes the commit's ref update fail.
    fs.writeFileSync(path.join(tmp, '.git', 'refs', 'heads', 'main.lock'), '');

    const { res } = await addWeb(appFor('team').app);

    expect(res.status).toBe(201);
    expect(res.body.gitSync.status).toBe('error');
    expect(typeof res.body.gitSync.message).toBe('string');
    expect(res.body.gitSync).not.toHaveProperty('recovery');
    expect(res.body).not.toHaveProperty('recovery');
    expect(res.body.gitPush).toBeNull();
    expect(headSha()).toBe(head);
    expect(readWorkspaceJson().projects.map((p) => p.path)).toContain('services/web');
  });

  it('[entity:post-api-workspace-projects] [ac:ac-galaz-bez-upstreamu-po-commicie-zmian] a branch without an upstream answers gitPush `no-upstream` after the commit', async () => {
    const before = commitCount();

    const { res } = await addWeb(appFor('team').app);

    expect(res.status).toBe(201);
    expect(res.body.gitSync).toMatchObject({ status: 'committed' });
    expect(res.body.gitPush).toMatchObject({ status: 'no-upstream' });
    expect(commitCount()).toBe(before + 1);
  });

  it('[entity:post-api-workspace-projects] [ac:ac-dodanie-projektu-w-repozytorium-bez-c] adding a project in a repository without commits makes no commit', async () => {
    fs.rmSync(path.join(tmp, '.git'), { recursive: true, force: true });
    initRepo();

    const { res } = await addWeb(appFor('team').app);

    expect(res.status).toBe(201);
    expect(res.body.gitSync).toMatchObject({ status: 'skipped' });
    expect(res.body.gitPush).toBeNull();
    expect(() => git(['rev-parse', '--verify', '--quiet', 'HEAD'])).toThrow();
    expect(readWorkspaceJson().projects.map((p) => p.path)).toContain('services/web');
  });
});
