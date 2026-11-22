/**
 * 2.1.99 — M22 no longer requires `pages` (`me0mgrms` removed). `c4s
 * install-skills` does not resolve a source project (cli-command `logic` 1): the
 * `--project` it is given is the specification, and one without `pages` is no
 * specification (`8tvwx2ry`: no source → empty set). So it writes no skill and
 * every `--skills` slug is unknown. The type's set is mocked through the
 * service seam the command reads it from.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { dirEntries } from '../../../../tests/helpers/dir-snapshot.js';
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

describe('runInstallSkills — a project without `pages` has an empty set (2.1.99)', () => {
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

  it('[goal:pages-capability] without `pages` the set is empty — nothing is written and a `--skills` slug is unknown (INVALID_ARGS), with no refusal naming `pages`; with it the skills are written', async () => {
    caps.pages = false;
    await run();
    expect(dirEntries(targetDir)).toEqual([]);
    const err = await runInstallSkills(
      parseArgs(['install-skills', '--project', projectId, '--workspace', 'default', '--dir', targetDir, '--skills', 'spec-reader']),
    ).then(() => null, (e: unknown) => e);
    expect(err).toBeInstanceOf(CliError);
    expect((err as InstanceType<typeof CliError>).code).toBe('INVALID_ARGS');
    expect((err as Error).message).toContain("unknown slug 'spec-reader'");
    expect(dirEntries(targetDir)).toEqual([]);

    caps.pages = true;
    await run();
    expect(fs.existsSync(path.join(targetDir, 'c4s-spec-reader', 'SKILL.md'))).toBe(true);
  });
});
