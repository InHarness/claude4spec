import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { listProjects, withTurnCells } from './list-projects.js';
import type { WorkspaceRecord } from './types.js';

const dirs: string[] = [];

function projectDir(config: string | null): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'c4s-lp-'));
  dirs.push(dir);
  if (config !== null) {
    fs.mkdirSync(path.join(dir, '.claude4spec'), { recursive: true });
    fs.writeFileSync(path.join(dir, '.claude4spec', 'config.json'), config, 'utf8');
  }
  return dir;
}

function workspace(projects: Array<{ id: string; cwd: string }>): WorkspaceRecord {
  return {
    name: 'default',
    mode: 'dev',
    defaultPort: 3000,
    lastOpened: new Date().toISOString(),
    projects: projects.map((p) => ({ ...p, addedAt: new Date().toISOString() })),
  };
}

afterEach(() => {
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

describe('list_projects (M31)', () => {
  it('answers { workspace, projects: [{ id, name, description }] } — no directory, no slug', () => {
    const cwd = projectDir(JSON.stringify({ name: 'C4S - Marketing', description: 'Marketingowy przekaz.' }));
    const result = listProjects(workspace([{ id: 'marketing', cwd }]));
    expect(result).toEqual({
      workspace: 'default',
      projects: [{ id: 'marketing', name: 'C4S - Marketing', description: 'Marketingowy przekaz.' }],
    });
    expect(JSON.stringify(result)).not.toContain(cwd);
  });

  it('a MALFORMED config.json yields an entry without a name, not a failure', () => {
    // One broken project must not make the workspace unlistable — that would
    // take the only discovery path away exactly when something is wrong.
    const broken = projectDir('{ not json');
    const ok = projectDir(JSON.stringify({ name: 'Fine' }));
    const result = listProjects(
      workspace([
        { id: 'a', cwd: broken },
        { id: 'b', cwd: ok },
      ]),
    );
    expect(result.projects[0]!.name).toBeUndefined();
    // Still addressable: `id` comes from the registry, not the config.
    expect(result.projects[0]!.id).toBe('a');
    // And the broken one does not take its neighbour down with it.
    expect(result.projects[1]!.name).toBe('Fine');
  });

  it('an ABSENT config.json falls back to the directory basename', () => {
    // Distinct from malformed: `readConfig` defaults a missing file rather than
    // throwing, and a usable label beats a blank one. Same behaviour peer
    // discovery has always had for this field.
    const dir = projectDir(null);
    const result = listProjects(workspace([{ id: 'a', cwd: dir }]));
    expect(result.projects[0]!.name).toBe(path.basename(dir));
  });

  it('an empty workspace is an empty list, not an error', () => {
    expect(listProjects(workspace([])).projects).toEqual([]);
  });
});

describe('list_projects — the turn\'s cells (M31 `2y6f9py8`, brief §5.3)', () => {
  const ws = () => workspace([
    { id: 'me', cwd: projectDir(JSON.stringify({ name: 'Me' })) },
    { id: 'billing', cwd: projectDir(JSON.stringify({ name: 'Billing' })) },
    { id: 'legacy', cwd: projectDir(JSON.stringify({ name: 'Legacy' })) },
  ]);

  it('[section:2y6f9py8] the internal rendering returns the whole workspace, every project with `cells`; `[]` means no connection', () => {
    const cells: Record<string, string[]> = { me: ['pages:read'], billing: ['pages:read', 'consultations:dispatch'] };
    const result = withTurnCells(listProjects(ws()), (id) => cells[id] ?? []);
    expect(result.projects).toEqual([
      { id: 'me', name: 'Me', cells: ['pages:read'] },
      { id: 'billing', name: 'Billing', cells: ['pages:read', 'consultations:dispatch'] },
      { id: 'legacy', name: 'Legacy', cells: [] },
    ]);
  });

  it('[section:m31l4001] the rendering without a turn (REST, external MCP) carries no `cells` field', () => {
    for (const p of listProjects(ws()).projects) expect(p).not.toHaveProperty('cells');
  });
});
