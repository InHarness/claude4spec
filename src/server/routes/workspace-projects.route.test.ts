import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import request from 'supertest';
import { afterEach, describe, expect, it } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { buildWorkspaceToolsServer } from '../mcp/workspace-tools.js';
import { listProjects } from '../workspace/list-projects.js';
import type { WorkspaceRecord } from '../workspace/types.js';
import { workspaceProjectsRouter } from './workspace-projects.js';

/**
 * 2.2.18 (M31 L4 `m31l4001`, endpoint `get-api-workspace-projects`, DTO
 * `list-projects-response`): `GET /api/workspace/projects` — the `rest` channel
 * of `list_projects`, outside the project prefix, on the core the `mcp`
 * channel renders.
 */
const dirs: string[] = [];

afterEach(() => {
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

function projectDir(config: string | null): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'c4s-wsp-'));
  dirs.push(dir);
  if (config !== null) {
    fs.mkdirSync(path.join(dir, '.claude4spec'), { recursive: true });
    fs.writeFileSync(path.join(dir, '.claude4spec', 'config.json'), config, 'utf8');
  }
  return dir;
}

function workspace(projects: Array<{ id: string; cwd: string; projectType?: string }>): WorkspaceRecord {
  return {
    name: 'default',
    mode: 'dev',
    defaultPort: 3000,
    lastOpened: new Date().toISOString(),
    projects: projects.map((p) => ({ ...p, addedAt: new Date().toISOString() })),
  };
}

const appFor = (ws: () => WorkspaceRecord) =>
  express().use(express.json()).use('/api/workspace/projects', workspaceProjectsRouter({ workspace: ws }));

/** Every path under `dir`, recursively, with its size — a snapshot of what a request could have written. */
function treeOf(dir: string): string[] {
  const out: string[] = [];
  const walk = (d: string) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p);
      else out.push(`${path.relative(dir, p)}:${fs.statSync(p).size}`);
    }
  };
  walk(dir);
  return out.sort();
}

async function mcpListProjects(ws: WorkspaceRecord): Promise<unknown> {
  const { server } = buildWorkspaceToolsServer(() => listProjects(ws));
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: 'test-client', version: '0.0.0' });
  await server.connect(serverTransport);
  await client.connect(clientTransport);
  const res = await client.callTool({ name: 'list_projects', arguments: {} });
  const text = (res.content as Array<{ type: string; text?: string }>)[0]?.text ?? '{}';
  return JSON.parse(text);
}

describe('GET /api/workspace/projects (M31, list_projects rest)', () => {
  it('[entity:list-projects] [endpoint:get-api-workspace-projects] [dto:list-projects-response] answers 200 { data: { workspace, projects: [{ id, name?, description? }] } } — no directory, no type, no cells, no pagination', async () => {
    const appSpec = projectDir(JSON.stringify({ name: 'C4S - App Spec' }));
    const marketing = projectDir(JSON.stringify({ name: 'C4S - Marketing', description: 'Marketingowy przekaz projektu C4S.' }));
    const ws = workspace([
      { id: 'app-spec', cwd: appSpec, projectType: 'spec' },
      { id: 'marketing', cwd: marketing, projectType: 'agent' },
    ]);

    const res = await request(appFor(() => ws)).get('/api/workspace/projects');

    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      data: {
        workspace: 'default',
        projects: [
          { id: 'app-spec', name: 'C4S - App Spec' },
          { id: 'marketing', name: 'C4S - Marketing', description: 'Marketingowy przekaz projektu C4S.' },
        ],
      },
    });
    const text = JSON.stringify(res.body);
    expect(text).not.toContain(appSpec);
    expect(text).not.toContain(marketing);
    expect(text).not.toContain('projectType');
    expect(text).not.toContain('cells');
  });

  it('[entity:list-projects] [endpoint:get-api-workspace-projects] a project with an unreadable config.json is an entry without name and description, not an error of the call', async () => {
    const broken = projectDir('{ not json');
    const fine = projectDir(JSON.stringify({ name: 'Fine', description: 'Works.' }));
    const ws = workspace([
      { id: 'broken', cwd: broken },
      { id: 'fine', cwd: fine },
    ]);

    const res = await request(appFor(() => ws)).get('/api/workspace/projects');

    expect(res.status).toBe(200);
    expect(res.body.data.projects).toEqual([{ id: 'broken' }, { id: 'fine', name: 'Fine', description: 'Works.' }]);
  });

  it('[entity:list-projects] [endpoint:get-api-workspace-projects] activates no project: nothing is written to a listed project, the registry is only read', async () => {
    const bare = projectDir(null);
    const configured = projectDir(JSON.stringify({ name: 'Configured' }));
    const before = { bare: treeOf(bare), configured: treeOf(configured) };
    let reads = 0;
    const ws = workspace([
      { id: 'bare', cwd: bare },
      { id: 'configured', cwd: configured },
    ]);

    const res = await request(appFor(() => {
      reads += 1;
      return ws;
    })).get('/api/workspace/projects');

    expect(res.status).toBe(200);
    expect(reads).toBe(1);
    // No activation step ran: no `.claude4spec/` created, no file written in either project.
    expect(fs.existsSync(path.join(bare, '.claude4spec'))).toBe(false);
    expect({ bare: treeOf(bare), configured: treeOf(configured) }).toEqual(before);
  });

  it('[entity:list-projects] [endpoint:get-api-workspace-projects] re-reads the registry per request: a project added meanwhile is listed', async () => {
    const one = projectDir(JSON.stringify({ name: 'One' }));
    const two = projectDir(JSON.stringify({ name: 'Two' }));
    let current = workspace([{ id: 'one', cwd: one }]);
    const app = appFor(() => current);

    const first = await request(app).get('/api/workspace/projects');
    current = workspace([{ id: 'one', cwd: one }, { id: 'two', cwd: two }]);
    const second = await request(app).get('/api/workspace/projects');

    expect(first.body.data.projects.map((p: { id: string }) => p.id)).toEqual(['one']);
    expect(second.body.data.projects.map((p: { id: string }) => p.id)).toEqual(['one', 'two']);
  });

  it('[entity:list-projects] [endpoint:get-api-workspace-projects] the payload equals the answer of workspace-tools · list_projects for the same registry', async () => {
    const ws = workspace([
      { id: 'marketing', cwd: projectDir(JSON.stringify({ name: 'C4S - Marketing', description: 'Opis.' })) },
      { id: 'broken', cwd: projectDir('{ not json') },
      { id: 'plain', cwd: projectDir(JSON.stringify({ name: 'Plain' })) },
    ]);

    const res = await request(appFor(() => ws)).get('/api/workspace/projects');
    const mcp = await mcpListProjects(ws);

    expect(res.status).toBe(200);
    expect(res.body.data).toEqual(mcp);
  });

  it('[endpoint:get-api-workspace-projects] an empty workspace is an empty list', async () => {
    const res = await request(appFor(() => workspace([]))).get('/api/workspace/projects');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ data: { workspace: 'default', projects: [] } });
  });
});
