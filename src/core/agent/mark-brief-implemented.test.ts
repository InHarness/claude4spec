import { describe, expect, it, beforeEach, afterEach, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { markBriefImplemented } from './mark-brief-implemented.js';
import { AgentError } from './run-agent.js';
import { WorkspaceRegistry } from '../../server/workspace/registry.js';
import { markBriefImplementedCommand } from '../../bin/c4s/commands/mark-brief-implemented.js';

const VALID_CONFIG = {
  name: 'peer',
  roots: [
    {
      id: 'pages',
      name: 'Pages',
      dir: 'pages',
      kind: 'pages',
      builtin: true,
    },
  ],
  entitiesDir: 'entities',
  writingStyle: null,
  onboarding: {},
  $schemaVersion: 4,
  configHash: 'sha256:test',
};

/** Routes /config then /frontmatter by URL, recording each request's method + body. */
function stubFlow(frontmatterResponse: { status: number; ok: boolean; body: unknown }): {
  calls: Array<{ url: string; method?: string; body: unknown }>;
} {
  const calls: Array<{ url: string; method?: string; body: unknown }> = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: { method?: string; body?: string }) => {
      const body = init?.body ? JSON.parse(init.body) : undefined;
      calls.push({ url, method: init?.method, body });
      if (url.endsWith('/config')) {
        return { status: 200, ok: true, json: async () => VALID_CONFIG };
      }
      return {
        status: frontmatterResponse.status,
        ok: frontmatterResponse.ok,
        json: async () => frontmatterResponse.body,
      };
    }),
  );
  return { calls };
}

describe('markBriefImplemented', () => {
  let dir: string;
  let prevHome: string | undefined;
  let projectDir: string;
  let projectId: string;

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'c4s-mbi-'));
    prevHome = process.env.C4S_HOME;
    process.env.C4S_HOME = dir;
    projectDir = path.join(dir, 'spec-project');
    fs.mkdirSync(projectDir, { recursive: true });
    const registry = new WorkspaceRegistry(dir);
    const ws = registry.selectOrCreate({ name: 'default', port: 4531 });
    projectId = registry.registerProject(ws, projectDir).id;
  });

  afterEach(() => {
    if (prevHome === undefined) delete process.env.C4S_HOME;
    else process.env.C4S_HOME = prevHome;
    fs.rmSync(dir, { recursive: true, force: true });
    vi.unstubAllGlobals();
  });

  it('PATCHes the artifacts/brief frontmatter endpoint with { frontmatter: { implemented: true } } and returns the DTO', async () => {
    const { calls } = stubFlow({
      status: 200,
      ok: true,
      body: { data: { path: 'v0-1-16-to-v0-1-17.md', frontmatter: { implemented: true } } },
    });

    const result = await markBriefImplemented({
      briefPath: 'v0-1-16-to-v0-1-17.md',
      project: projectId,
      workspace: 'default',
    });

    expect(result).toEqual({ path: 'v0-1-16-to-v0-1-17.md', frontmatter: { implemented: true } });
    const patch = calls.find((c) => c.url.endsWith('/frontmatter'));
    expect(patch?.method).toBe('PATCH');
    expect(patch?.url).toContain('/artifacts/brief/v0-1-16-to-v0-1-17.md/frontmatter');
    expect(patch?.body).toEqual({ frontmatter: { implemented: true } });
  });

  it('URL-encodes each path segment of a nested brief path', async () => {
    const { calls } = stubFlow({ status: 200, ok: true, body: { data: {} } });

    await markBriefImplemented({ briefPath: 'sub dir/brief one.md', project: projectId, workspace: 'default' });

    const patch = calls.find((c) => c.url.endsWith('/frontmatter'));
    expect(patch?.url).toContain('/artifacts/brief/sub%20dir/brief%20one.md/frontmatter');
  });

  it('surfaces SERVER_NOT_RUNNING when the health-check fails to connect', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw new Error('ECONNREFUSED');
      }),
    );

    const err = await markBriefImplemented({ briefPath: 'x.md', project: projectId, workspace: 'default' }).catch(
      (e) => e,
    );
    expect(err).toBeInstanceOf(AgentError);
    expect((err as AgentError).code).toBe('SERVER_NOT_RUNNING');
  });

  it('does NOT report SERVER_NOT_RUNNING for a PATCH client-side timeout — the health-check already confirmed the server is up', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        if (url.endsWith('/config')) {
          return { status: 200, ok: true, json: async () => VALID_CONFIG };
        }
        const err = new Error('fetch failed');
        (err as unknown as { cause: { code: string } }).cause = { code: 'UND_ERR_HEADERS_TIMEOUT' };
        throw err;
      }),
    );

    const err = await markBriefImplemented({ briefPath: 'x.md', project: projectId, workspace: 'default' }).catch(
      (e) => e,
    );
    expect(err).not.toBeInstanceOf(AgentError);
    expect((err as Error).message).toBe('fetch failed');
  });

  it('translates a 404 (generic NOT_FOUND envelope) into BRIEF_NOT_FOUND', async () => {
    stubFlow({
      status: 404,
      ok: false,
      body: { error: { code: 'NOT_FOUND', message: 'brief not found: missing.md' } },
    });

    const err = await markBriefImplemented({
      briefPath: 'missing.md',
      project: projectId,
      workspace: 'default',
    }).catch((e) => e);
    expect(err).toBeInstanceOf(AgentError);
    expect((err as AgentError).code).toBe('BRIEF_NOT_FOUND');
    expect((err as AgentError).message).toBe('brief not found: missing.md');
  });

  it('passes through IMMUTABLE_FIELD unchanged', async () => {
    stubFlow({
      status: 400,
      ok: false,
      body: {
        error: {
          code: 'IMMUTABLE_FIELD',
          message: "cannot mutate immutable frontmatter keys: source (mutable: implemented)",
        },
      },
    });

    const err = await markBriefImplemented({ briefPath: 'x.md', project: projectId, workspace: 'default' }).catch(
      (e) => e,
    );
    expect(err).toBeInstanceOf(AgentError);
    expect((err as AgentError).code).toBe('IMMUTABLE_FIELD');
  });

  it('[ac:ac-c4s-mark-brief-implemented-brief-path] wraps PATCH frontmatter of the brief with { implemented: true }, server-delegating behind the same /config health-check under /api/projects/:id; BRIEF_NOT_FOUND for an unknown path, IMMUTABLE_FIELD passed through, resolver codes reused', async () => {
    // Server-delegating, declared as such, with the shared resolver codes.
    expect(markBriefImplementedCommand.executionMode).toBe('server-delegating');
    expect(markBriefImplementedCommand.errorCodes).toEqual(
      expect.arrayContaining(['BRIEF_NOT_FOUND', 'IMMUTABLE_FIELD', 'SERVER_NOT_RUNNING']),
    );

    // Health-check first, then ONE PATCH — both under the project prefix.
    const ok = stubFlow({ status: 200, ok: true, body: { data: { path: 'b.md', frontmatter: { implemented: true } } } });
    await markBriefImplemented({ briefPath: 'b.md', project: projectId, workspace: 'default' });
    const prefix = `/api/projects/${encodeURIComponent(projectId)}`;
    expect(ok.calls.map((c) => [c.method ?? 'GET', new URL(c.url).pathname])).toEqual([
      ['GET', `${prefix}/config`],
      ['PATCH', `${prefix}/artifacts/brief/b.md/frontmatter`],
    ]);
    expect(ok.calls[1]!.body).toEqual({ frontmatter: { implemented: true } });
    vi.unstubAllGlobals();

    // An unknown brief path: the route's 404 BRIEF_NOT_FOUND reaches the caller as BRIEF_NOT_FOUND.
    stubFlow({ status: 404, ok: false, body: { error: { code: 'BRIEF_NOT_FOUND', message: "brief 'nope.md' not found" } } });
    const missing = await markBriefImplemented({ briefPath: 'nope.md', project: projectId, workspace: 'default' }).catch((e) => e);
    expect((missing as AgentError).code).toBe('BRIEF_NOT_FOUND');
    vi.unstubAllGlobals();

    // The route's 400 IMMUTABLE_FIELD (the artifact family's shared code) passes through unchanged.
    stubFlow({ status: 400, ok: false, body: { error: { code: 'IMMUTABLE_FIELD', message: 'cannot mutate immutable frontmatter keys: x' } } });
    const immutable = await markBriefImplemented({ briefPath: 'b.md', project: projectId, workspace: 'default' }).catch((e) => e);
    expect((immutable as AgentError).code).toBe('IMMUTABLE_FIELD');
    vi.unstubAllGlobals();

    // Address resolution reuses the resolver's codes — an unknown project id never reaches a server.
    const fetchSpy = vi.fn();
    vi.stubGlobal('fetch', fetchSpy);
    const unknown = await markBriefImplemented({ briefPath: 'b.md', project: 'no-such-project', workspace: 'default' }).catch((e) => e);
    expect(unknown).toBeInstanceOf(AgentError);
    expect((unknown as AgentError).code).toBe('PROJECT_ID_NOT_FOUND');
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});
