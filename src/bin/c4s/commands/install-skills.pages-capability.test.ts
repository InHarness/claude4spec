/**
 * 2.1.89 — M22 (`me0mgrms`) requires `pages` (L19 `Moduł wymaga`): `c4s
 * install-skills` reads the project type's capability set and, without `pages`,
 * writes no skill. No host type lacks `pages` in this window, so the type's set
 * is mocked through the service seam the command reads it from.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { projectCapabilitySet } from '../../../server/project-types/capabilities.js';

const caps = vi.hoisted(() => ({ pages: true }));
vi.mock('../../../server/external-skills/external-skills-service.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../server/external-skills/external-skills-service.js')>();
  return {
    ...actual,
    capabilitiesOfProjectType: (t: string | undefined) =>
      caps.pages ? actual.capabilitiesOfProjectType(t) : projectCapabilitySet([]),
  };
});

const { parseArgs } = await import('../args.js');
const { CliError } = await import('../errors.js');
const { runInstallSkills } = await import('./install-skills.js');
const { WorkspaceRegistry } = await import('../../../server/workspace/registry.js');

describe('runInstallSkills — M22 needs `pages` (2.1.89)', () => {
  let registryDir: string;
  let projectDir: string;
  let targetDir: string;
  let projectId: string;
  let prevHome: string | undefined;

  beforeEach(() => {
    registryDir = fs.mkdtempSync(path.join(os.tmpdir(), 'c4s-install-pages-registry-'));
    projectDir = fs.mkdtempSync(path.join(os.tmpdir(), 'c4s-install-pages-project-'));
    targetDir = fs.mkdtempSync(path.join(os.tmpdir(), 'c4s-install-pages-target-'));
    prevHome = process.env.C4S_HOME;
    process.env.C4S_HOME = registryDir;
    const registry = new WorkspaceRegistry(registryDir);
    const ws = registry.selectOrCreate({ name: 'default' });
    projectId = registry.registerProject(ws, projectDir).id;
  });

  afterEach(() => {
    caps.pages = true;
    if (prevHome === undefined) delete process.env.C4S_HOME;
    else process.env.C4S_HOME = prevHome;
    for (const d of [registryDir, projectDir, targetDir]) fs.rmSync(d, { recursive: true, force: true });
  });

  const run = () =>
    runInstallSkills(parseArgs(['install-skills', '--project', projectId, '--workspace', 'default', '--dir', targetDir]));

  it('[goal:pages-capability] without `pages` the command refuses (INVALID_ARGS) and writes no skill; with it the skills are written', async () => {
    caps.pages = false;
    const err = await run().then(() => null, (e: unknown) => e);
    expect(err).toBeInstanceOf(CliError);
    expect((err as InstanceType<typeof CliError>).code).toBe('INVALID_ARGS');
    expect((err as Error).message).toContain("'pages'");
    for (const s of ['c4s-spec-reader', 'c4s-brief-implementer', 'c4s-refactor']) expect(fs.existsSync(path.join(targetDir, s)), s).toBe(false);

    caps.pages = true;
    await run();
    expect(fs.existsSync(path.join(targetDir, 'c4s-spec-reader', 'SKILL.md'))).toBe(true);
  });
});
