import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import request from 'supertest';
import { WorkspaceRegistry } from '../workspace/registry.js';
import { workspaceFilePath } from '../workspace/home-workspace.js';
import type { WorkspaceRecord } from '../workspace/types.js';
import { writeConfig } from '../config.js';
import { hostProjectTypeRegistry } from '../project-types/registry.js';
import { codeSpecProjectsRouter } from './code-spec-projects.js';
import type {
  CodeSpecProjectsConfirmationResponse,
  CodeSpecProjectsResponse,
} from '../../shared/code-spec-projects.js';

/**
 * 2.1.95 — M64 Code Spec Projects: `PUT /api/code-spec-projects/confirmation`
 * (endpoint `put-api-code-spec-projects-confirmation`) and the `confirmed` flag
 * of `GET /api/code-spec-projects` (spec-operation `list-code-spec-projects`,
 * DTO `code-spec-project-row`), over a REAL M31 registry (`WorkspaceRegistry`
 * in a throwaway registry home) and a workspace with a home whose committed
 * `workspace.json` the tests rewrite to stand for a commit. The router is wired
 * the way the project context wires it. Never the developer's `~/.claude4spec`.
 */
describe('M64 — spec-project confirmations (2.1.95)', () => {
  let tmp: string;
  let registryHome: string;
  let home: string;
  let userHome: string;

  beforeEach(() => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'c4s-spec-consent-'));
    registryHome = path.join(tmp, 'registry');
    home = path.join(tmp, 'repo');
    userHome = path.join(tmp, 'me');
    fs.mkdirSync(path.join(home, '.claude4spec'), { recursive: true });
    fs.mkdirSync(userHome, { recursive: true });
  });
  afterEach(() => {
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  const registryFile = () => path.join(registryHome, 'workspaces.json');
  const projectDir = (rel: string) => {
    const dir = path.join(home, rel);
    fs.mkdirSync(dir, { recursive: true });
    writeConfig(dir, { name: path.basename(rel) });
    return dir;
  };
  const writeComposition = (projects: Array<{ id: string; path: string; projectType?: string }>) =>
    fs.writeFileSync(workspaceFilePath(home), JSON.stringify({ projects, plugins: [] }, null, 2));

  const DEFAULT_COMPOSITION = [
    { id: 'code', path: 'code/app', projectType: 'codebase' },
    { id: 'spec-a', path: 'specs/a' },
    { id: 'spec-b', path: 'specs/b' },
    { id: 'spec-c', path: 'specs/c' },
  ];

  /** The code project's router over a fresh registry instance (as after a restart). */
  function rig(specProjects: string[]) {
    const registry = new WorkspaceRegistry(registryHome);
    const ws: WorkspaceRecord = registry.openView('team');
    const types = hostProjectTypeRegistry();
    const config = { specProjects: [...specProjects] };
    const app = express().use(
      '/api/code-spec-projects',
      codeSpecProjectsRouter({
        currentProjectId: 'code',
        readSpecProjects: () => config.specProjects,
        workspaceProjects: () => registry.getWorkspace(ws.name)?.projects ?? [],
        states: () => new Map(),
        readyName: () => null,
        capabilitiesOfCopy: (copy) => types.capabilitiesOfCopy(copy),
        confirmedSpecProjects: () => registry.getProject(ws, 'code')?.confirmedSpecProjects ?? [],
        currentPath: (id) => registry.specProjectPath(ws, id),
        confirmSpecProjects: (keep, confirm) => {
          const result = registry.setSpecProjectsConfirmation(ws, 'code', keep, confirm);
          if (!result) throw new Error('gone');
          return { confirmed: result.confirmed, ignored: result.ignored };
        },
      }),
    );
    const put = (body: unknown) => request(app).put('/api/code-spec-projects/confirmation').send(body as object);
    const confirmedOf = async (): Promise<Record<string, boolean>> => {
      const res = await request(app).get('/api/code-spec-projects');
      expect(res.status).toBe(200);
      const data = (res.body as { data: CodeSpecProjectsResponse }).data;
      return Object.fromEntries(data.projects.map((p) => [p.id, p.confirmed]));
    };
    return { registry, ws, app, config, put, confirmedOf };
  }

  function seed(composition = DEFAULT_COMPOSITION) {
    for (const p of composition) projectDir(p.path);
    writeComposition(composition);
    new WorkspaceRegistry(registryHome).registerHome(home, { name: 'team', userHome });
  }

  it('[entity:put-api-code-spec-projects-confirmation] [entity:code-spec-projects-confirmation-request] [entity:code-spec-projects-confirmation-response] PUT /confirmation takes `{ keep, confirm }` and answers 200 with `{ data }` holding `confirmedSpecProjects` and `ignored` (string[] each); a body without both arrays is 400 INVALID_ARGUMENT', async () => {
    seed();
    const r = rig(['spec-a', 'spec-b']);
    const res = await r.put({ keep: [], confirm: ['spec-a'] });
    expect(res.status).toBe(200);
    const data = (res.body as { data: CodeSpecProjectsConfirmationResponse }).data;
    expect(data).toEqual({ confirmedSpecProjects: ['spec-a'], ignored: [] });
    expect(Object.keys(data).sort()).toEqual(['confirmedSpecProjects', 'ignored']);

    // keep confirms the stored one, confirm adds another.
    const second = await r.put({ keep: ['spec-a'], confirm: ['spec-b'] });
    expect(second.status).toBe(200);
    expect(second.body.data).toEqual({ confirmedSpecProjects: ['spec-a', 'spec-b'], ignored: [] });

    // A confirmed id in neither list loses its consent.
    const third = await r.put({ keep: ['spec-b'], confirm: [] });
    expect(third.body.data).toEqual({ confirmedSpecProjects: ['spec-b'], ignored: [] });

    for (const body of [{}, { keep: [] }, { confirm: [] }, { keep: 'spec-a', confirm: [] }, { keep: [], confirm: [1] }]) {
      const bad = await r.put(body);
      expect(bad.status, JSON.stringify(body)).toBe(400);
      expect(bad.body.error.code).toBe('INVALID_ARGUMENT');
    }
  });

  it('[ac:m64-confirm-ignores-undeclared] PUT /confirmation returns the ids outside `code.specProjects` in `ignored` and writes no consent for them', async () => {
    seed();
    const r = rig(['spec-a']);
    // spec-b and spec-c are workspace projects, but not on the code project's list.
    const res = await r.put({ keep: ['spec-c'], confirm: ['spec-a', 'spec-b'] });
    expect(res.status).toBe(200);
    expect(res.body.data).toEqual({ confirmedSpecProjects: ['spec-a'], ignored: ['spec-c', 'spec-b'] });
    const stored = JSON.parse(fs.readFileSync(registryFile(), 'utf8')).workspaces[0].projectTrust.code;
    expect(stored.confirmedSpecProjects).toEqual([{ id: 'spec-a', path: 'specs/a' }]);
  });

  it('[ac:m64-edge-confirm-keep-without-consent] PUT /confirmation returns an id of `keep` without a stored consent in `ignored`', async () => {
    seed();
    const r = rig(['spec-a', 'spec-b']);
    const res = await r.put({ keep: ['spec-b'], confirm: ['spec-a'] });
    expect(res.status).toBe(200);
    expect(res.body.data).toEqual({ confirmedSpecProjects: ['spec-a'], ignored: ['spec-b'] });
    expect(await r.confirmedOf()).toEqual({ 'spec-a': true, 'spec-b': false });
  });

  it('[ac:m64-edge-confirm-keep-path-changed] PUT /confirmation with an id in `keep` whose path changed since it was confirmed leaves the project unconfirmed', async () => {
    seed();
    await rig(['spec-a']).put({ keep: [], confirm: ['spec-a'] });

    // A commit moves spec-a onto another directory.
    projectDir('specs/a-moved');
    writeComposition(DEFAULT_COMPOSITION.map((p) => (p.id === 'spec-a' ? { ...p, path: 'specs/a-moved' } : p)));
    const r = rig(['spec-a']);
    expect(await r.confirmedOf()).toEqual({ 'spec-a': false });

    // A save from a stale card keeps it — the consent is not moved onto the new path.
    const res = await r.put({ keep: ['spec-a'], confirm: [] });
    expect(res.status).toBe(200);
    expect(res.body.data).toEqual({ confirmedSpecProjects: [], ignored: [] });
    expect(await r.confirmedOf()).toEqual({ 'spec-a': false });

    // Only an explicit confirm binds the new path.
    const again = await r.put({ keep: [], confirm: ['spec-a'] });
    expect(again.body.data).toEqual({ confirmedSpecProjects: ['spec-a'], ignored: [] });
    expect(await r.confirmedOf()).toEqual({ 'spec-a': true });
  });

  it('[ac:ac-zapis-potwierdzen-projektow-specyfika] PUT /confirmation with one id outside the project-id syntax answers 400 INVALID_ARGUMENT and leaves the registry unchanged — even when the id is not on the list', async () => {
    seed();
    const r = rig(['spec-a', 'spec-b']);
    await r.put({ keep: [], confirm: ['spec-a'] });
    const before = fs.readFileSync(registryFile(), 'utf8');
    for (const body of [
      { keep: ['spec-a'], confirm: ['spec-b', 'Spec_B'] },
      { keep: ['bad id'], confirm: ['spec-b'] },
    ]) {
      const res = await r.put(body);
      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe('INVALID_ARGUMENT');
      expect(fs.readFileSync(registryFile(), 'utf8')).toBe(before);
    }
  });

  it('[entity:code-spec-project-row] [entity:list-code-spec-projects] GET carries `confirmed` per row by the consent rule — on the list, in the workspace, with a pair whose path is the current one; an entry outside the workspace is unconfirmed; candidates carry no consent', async () => {
    seed();
    const r = rig(['spec-a', 'spec-b', 'ghost']);
    expect(await r.confirmedOf()).toEqual({ 'spec-a': false, 'spec-b': false, ghost: false });
    await r.put({ keep: [], confirm: ['spec-a', 'ghost'] });
    expect(await r.confirmedOf()).toEqual({ 'spec-a': true, 'spec-b': false, ghost: false });

    const res = await request(r.app).get('/api/code-spec-projects');
    const data = (res.body as { data: CodeSpecProjectsResponse }).data;
    for (const row of data.projects) {
      expect(Object.keys(row).sort()).toEqual(['confirmed', 'id', 'name', 'projectType', 'status']);
      expect(typeof row.confirmed).toBe('boolean');
    }
    expect(data.candidates.map((c) => c.id)).toEqual(['spec-c']);
    expect(data.candidates[0]).not.toHaveProperty('confirmed');
  });

  it('[ac:ac-po-zmianie-sciezki-projektu-kodu-jego] after a change of the code project\'s path, GET shows its specification projects unconfirmed', async () => {
    seed();
    await rig(['spec-a', 'spec-b']).put({ keep: [], confirm: ['spec-a', 'spec-b'] });
    expect(await rig(['spec-a', 'spec-b']).confirmedOf()).toEqual({ 'spec-a': true, 'spec-b': true });

    projectDir('code/moved');
    writeComposition(DEFAULT_COMPOSITION.map((p) => (p.id === 'code' ? { ...p, path: 'code/moved' } : p)));
    expect(await rig(['spec-a', 'spec-b']).confirmedOf()).toEqual({ 'spec-a': false, 'spec-b': false });
  });
});
