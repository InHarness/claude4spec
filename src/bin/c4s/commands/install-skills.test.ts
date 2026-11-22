import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from '../args.js';
import { CliError } from '../errors.js';
import { installSkillsCommand, runInstallSkills } from './install-skills.js';
import { WorkspaceRegistry } from '../../../server/workspace/registry.js';
import {
  buildExternalSkillContext,
  buildExternalSkillsBundle,
  SPEC_CAPABILITIES,
} from '../../../server/external-skills/external-skills-service.js';

/** Every path under `dir`, relative, sorted. */
function dirEntriesDeep(dir: string): string[] {
  return (fs.readdirSync(dir, { recursive: true }) as string[]).map(String).sort();
}

/** Captures `process.stdout.write` for one call. */
function captureStdout(): { text: () => string; restore: () => void } {
  const chunks: string[] = [];
  const spy = vi.spyOn(process.stdout, 'write').mockImplementation((chunk: string | Uint8Array) => {
    chunks.push(String(chunk));
    return true;
  });
  return { text: () => chunks.join(''), restore: () => spy.mockRestore() };
}

describe('runInstallSkills', () => {
  let registryDir: string;
  let projectDir: string;
  let projectId: string;
  let targetDir: string;
  let prevHome: string | undefined;

  beforeEach(() => {
    registryDir = fs.mkdtempSync(path.join(os.tmpdir(), 'c4s-install-skills-registry-'));
    projectDir = fs.mkdtempSync(path.join(os.tmpdir(), 'c4s-install-skills-project-'));
    targetDir = fs.mkdtempSync(path.join(os.tmpdir(), 'c4s-install-skills-target-'));
    prevHome = process.env.C4S_HOME;
    process.env.C4S_HOME = registryDir;

    const registry = new WorkspaceRegistry(registryDir);
    const ws = registry.selectOrCreate({ name: 'default' });
    projectId = registry.registerProject(ws, projectDir).id;
  });

  afterEach(() => {
    if (prevHome === undefined) delete process.env.C4S_HOME;
    else process.env.C4S_HOME = prevHome;
    fs.rmSync(registryDir, { recursive: true, force: true });
    fs.rmSync(projectDir, { recursive: true, force: true });
    fs.rmSync(targetDir, { recursive: true, force: true });
  });

  const projectName = () => projectId;

  it('writes all four skills by default', async () => {
    const args = parseArgs([
      'install-skills',
      '--project', projectName(),
      '--workspace', 'default',
      '--dir', targetDir,
    ]);
    await runInstallSkills(args);
    expect(fs.existsSync(path.join(targetDir, 'c4s-spec-reader', 'SKILL.md'))).toBe(true);
    expect(fs.existsSync(path.join(targetDir, 'c4s-brief-implementer', 'SKILL.md'))).toBe(true);
    expect(fs.existsSync(path.join(targetDir, 'c4s-refactor', 'SKILL.md'))).toBe(true);
    expect(fs.existsSync(path.join(targetDir, 'c4s-workflow-implementer', 'SKILL.md'))).toBe(true);
  });

  it('[entity:cli-command/install-skills] fs-scoped leaf with own flags --dir and --skills (value set spec-reader|brief-implementer|refactor|workflow-implementer), no catalog operation, CLI codes INVALID_ARGS and SKILLS_WRITE_FAILED; the payload is the written paths', async () => {
    expect(installSkillsCommand.name).toBe('install-skills');
    expect(installSkillsCommand.executionMode).toBe('fs-scoped');
    expect(installSkillsCommand.operation).toBeUndefined();
    expect([...installSkillsCommand.flags].sort()).toEqual(['dir', 'skills']);
    expect(installSkillsCommand.errorCodes).toEqual(expect.arrayContaining(['INVALID_ARGS', 'SKILLS_WRITE_FAILED']));
    // `--skills` accepts exactly the four short slugs; each one alone writes its package.
    for (const slug of ['spec-reader', 'brief-implementer', 'refactor', 'workflow-implementer']) {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'c4s-install-skills-one-'));
      try {
        await runInstallSkills(parseArgs(['install-skills', '--project', projectId, '--workspace', 'default', '--dir', dir, '--skills', slug]));
        expect(fs.readdirSync(dir), slug).toEqual([`c4s-${slug}`]);
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    }
    // A package name, or anything else outside the set, is INVALID_ARGS.
    for (const bad of ['c4s-workflow-implementer', 'bogus']) {
      await expect(
        runInstallSkills(parseArgs(['install-skills', '--project', projectId, '--dir', targetDir, '--skills', bad])),
      ).rejects.toMatchObject({ code: 'INVALID_ARGS' });
    }
    // `--server` without `--project` is INVALID_ARGS.
    await expect(
      runInstallSkills(parseArgs(['install-skills', '--server', 'https://c4s.example.test', '--dir', targetDir])),
    ).rejects.toMatchObject({ code: 'INVALID_ARGS' });
    // A write that fails (the target is a file) is SKILLS_WRITE_FAILED.
    const blocker = path.join(targetDir, 'blocker');
    fs.writeFileSync(blocker, 'x');
    await expect(
      runInstallSkills(parseArgs(['install-skills', '--project', projectId, '--dir', blocker])),
    ).rejects.toMatchObject({ code: 'SKILLS_WRITE_FAILED' });
    // The payload: `{ written: [absolute paths] }`.
    const out = captureStdout();
    try {
      await runInstallSkills(parseArgs(['install-skills', '--project', projectId, '--dir', targetDir, '--skills', 'refactor', '--format', 'json']));
    } finally {
      out.restore();
    }
    expect(JSON.parse(out.text())).toEqual({ written: [path.join(targetDir, 'c4s-refactor', 'SKILL.md')] });
  });

  it('[ac:ac-cli-c4s-install-skills-project-slug] writes the set\'s SKILL.md folders to <cwd>/.claude/skills (not .claude4spec/skills) from buildExternalSkillsBundle; --dir overrides, --skills narrows over the four slugs, overwrite is unconditional; without --server no server call and no db-slot', async () => {
    const cwdDir = fs.mkdtempSync(path.join(os.tmpdir(), 'c4s-install-skills-cwd-'));
    const prevCwd = process.cwd();
    const fetchSpy = vi.fn();
    vi.stubGlobal('fetch', fetchSpy);
    const projectBefore = dirEntriesDeep(projectDir);
    try {
      process.chdir(cwdDir);
      await runInstallSkills(parseArgs(['install-skills', '--project', projectId]));
      const target = path.join(fs.realpathSync(cwdDir), '.claude', 'skills');
      expect(fs.readdirSync(target).sort()).toEqual([
        'c4s-brief-implementer',
        'c4s-refactor',
        'c4s-spec-reader',
        'c4s-workflow-implementer',
      ]);
      expect(fs.existsSync(path.join(cwdDir, '.claude4spec', 'skills'))).toBe(false);
      // The files are exactly the builder's FileSet for this project.
      const ctx = buildExternalSkillContext({ id: projectId }, { name: 'default', defaultPort: 4500 }, undefined, SPEC_CAPABILITIES);
      for (const [rel, content] of buildExternalSkillsBundle(ctx)) {
        expect(fs.readFileSync(path.join(target, rel), 'utf8'), rel).toBe(content);
      }
      // Unconditional overwrite of a hand-edited managed file.
      const edited = path.join(target, 'c4s-workflow-implementer', 'SKILL.md');
      fs.writeFileSync(edited, 'hand edit');
      await runInstallSkills(parseArgs(['install-skills', '--project', projectId, '--skills', 'workflow-implementer,refactor']));
      expect(fs.readFileSync(edited, 'utf8')).not.toBe('hand edit');
      // --dir overrides the target; --skills narrows it.
      await runInstallSkills(parseArgs(['install-skills', '--project', projectId, '--dir', targetDir, '--skills', 'spec-reader,workflow-implementer']));
      expect(fs.readdirSync(targetDir).sort()).toEqual(['c4s-spec-reader', 'c4s-workflow-implementer']);
    } finally {
      process.chdir(prevCwd);
      vi.unstubAllGlobals();
      fs.rmSync(cwdDir, { recursive: true, force: true });
    }
    expect(fetchSpy).not.toHaveBeenCalled();
    // No db-slot: the spec project's directory is untouched.
    expect(dirEntriesDeep(projectDir)).toEqual(projectBefore);
  });

  // 0.1.104 regression: a comma/whitespace-only --skills value parsed to a
  // truthy-but-empty array, which silently fell through to "select all"
  // instead of erroring — a user explicitly narrowing the selection to
  // nothing valid should get INVALID_ARGS, not all three skills.
  it('rejects a comma/whitespace-only --skills value instead of silently installing everything', async () => {
    const args = parseArgs([
      'install-skills',
      '--project', projectName(),
      '--workspace', 'default',
      '--dir', targetDir,
      '--skills', ',,',
    ]);
    await expect(runInstallSkills(args)).rejects.toThrow(CliError);
    await expect(runInstallSkills(args)).rejects.toMatchObject({ code: 'INVALID_ARGS' });
    expect(fs.existsSync(path.join(targetDir, 'c4s-spec-reader'))).toBe(false);
  });

  it('rejects an unknown --skills slug', async () => {
    const args = parseArgs([
      'install-skills',
      '--project', projectName(),
      '--workspace', 'default',
      '--dir', targetDir,
      '--skills', 'bogus',
    ]);
    await expect(runInstallSkills(args)).rejects.toMatchObject({ code: 'INVALID_ARGS' });
  });

  it('offline mode bakes --server <publicUrl> --project <id> from the local registry, without a request', async () => {
    const fetchSpy = vi.fn();
    vi.stubGlobal('fetch', fetchSpy);
    try {
      await runInstallSkills(parseArgs(['install-skills', '--project', projectId, '--dir', targetDir]));
    } finally {
      vi.unstubAllGlobals();
    }
    expect(fetchSpy).not.toHaveBeenCalled();
    const body = fs.readFileSync(path.join(targetDir, 'c4s-spec-reader', 'SKILL.md'), 'utf8');
    expect(body).toContain(`--server 'http://localhost:4500' --project '${projectId}'`);
    expect(body).not.toContain(projectDir);
  });

  describe('--server <url> --project <id>', () => {
    afterEach(() => vi.unstubAllGlobals());

    const serverAnswers = (body: unknown, status = 200) =>
      vi.fn(async (_url: string) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } }));

    it('confirms the id with ONE read on that server, then writes skills addressed to it', async () => {
      const fetchSpy = serverAnswers({ name: 'team', projects: [{ id: 'remote-spec' }] });
      vi.stubGlobal('fetch', fetchSpy);
      await runInstallSkills(
        parseArgs(['install-skills', '--server', 'https://c4s.firma.dev/', '--project', 'remote-spec', '--dir', targetDir]),
      );
      expect(fetchSpy).toHaveBeenCalledTimes(1);
      expect(String(fetchSpy.mock.calls[0]![0])).toBe('https://c4s.firma.dev/api/workspace');
      const body = fs.readFileSync(path.join(targetDir, 'c4s-brief-implementer', 'SKILL.md'), 'utf8');
      expect(body).toContain(`--server 'https://c4s.firma.dev' --project 'remote-spec'`);
    });

    it('--server without --project → INVALID_ARGS before any request', async () => {
      const fetchSpy = vi.fn();
      vi.stubGlobal('fetch', fetchSpy);
      await expect(
        runInstallSkills(parseArgs(['install-skills', '--server', 'https://c4s.firma.dev', '--dir', targetDir])),
      ).rejects.toMatchObject({ code: 'INVALID_ARGS' });
      expect(fetchSpy).not.toHaveBeenCalled();
    });

    it('an id the server does not serve → PROJECT_NOT_IN_WORKSPACE, nothing written', async () => {
      vi.stubGlobal('fetch', serverAnswers({ name: 'team', projects: [{ id: 'other' }] }));
      await expect(
        runInstallSkills(parseArgs(['install-skills', '--server', 'https://c4s.firma.dev', '--project', 'nope', '--dir', targetDir])),
      ).rejects.toMatchObject({ code: 'PROJECT_NOT_IN_WORKSPACE' });
      expect(fs.existsSync(path.join(targetDir, 'c4s-spec-reader'))).toBe(false);
    });

    it('an unreachable server → SERVER_NOT_RUNNING', async () => {
      vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('fetch failed'); }));
      await expect(
        runInstallSkills(parseArgs(['install-skills', '--server', 'http://127.0.0.1:1', '--project', 'x', '--dir', targetDir])),
      ).rejects.toMatchObject({ code: 'SERVER_NOT_RUNNING' });
    });
  });

  it('[ac:ac-tozsamosc-projektu-externalskillcontex] c4s install-skills bakes the identity (`id`/`workspace`/`publicUrl`) derived per invocation — from the local registry via `--project <id>` or walk-up (no request), or from `--server <url> --project <id>` confirmed by ONE `list_projects` read of that server; not from a bootstrap side-effect', async () => {
    const localExpected = buildExternalSkillsBundle(
      buildExternalSkillContext({ id: projectId }, { name: 'default', defaultPort: 4500 }, undefined, SPEC_CAPABILITIES),
      ['spec-reader'],
    ).get('c4s-spec-reader/SKILL.md')!;
    expect(localExpected).toContain(`--server 'http://localhost:4500' --project '${projectId}'`);
    const readSkill = (dir: string) => fs.readFileSync(path.join(dir, 'c4s-spec-reader', 'SKILL.md'), 'utf8');

    // 1. Local registry, `--project <id>` — offline, no server call.
    const viaId = fs.mkdtempSync(path.join(os.tmpdir(), 'c4s-install-skills-id-'));
    const noFetch = vi.fn();
    vi.stubGlobal('fetch', noFetch);
    try {
      await runInstallSkills(parseArgs(['install-skills', '--project', projectId, '--dir', viaId, '--skills', 'spec-reader']));
      expect(readSkill(viaId)).toBe(localExpected);
    } finally {
      vi.unstubAllGlobals();
      fs.rmSync(viaId, { recursive: true, force: true });
    }

    // 2. Local registry, walk-up — no `--project`; the cwd lies inside the registered project.
    fs.mkdirSync(path.join(projectDir, '.claude4spec'), { recursive: true });
    fs.writeFileSync(path.join(projectDir, '.claude4spec', 'config.json'), '{}');
    const nested = path.join(projectDir, 'src', 'deep');
    fs.mkdirSync(nested, { recursive: true });
    const viaWalkUp = fs.mkdtempSync(path.join(os.tmpdir(), 'c4s-install-skills-walkup-'));
    const prevCwd = process.cwd();
    vi.stubGlobal('fetch', noFetch);
    try {
      process.chdir(nested);
      await runInstallSkills(parseArgs(['install-skills', '--dir', viaWalkUp, '--skills', 'spec-reader']));
      expect(readSkill(viaWalkUp)).toBe(localExpected);
    } finally {
      process.chdir(prevCwd);
      vi.unstubAllGlobals();
      fs.rmSync(viaWalkUp, { recursive: true, force: true });
    }
    expect(noFetch).not.toHaveBeenCalled();
    // No bootstrap side-effect: resolving the identity wrote no skill into the project.
    expect(fs.existsSync(path.join(projectDir, '.claude4spec', 'skills'))).toBe(false);

    // 3. `--server <url> --project <id>` — the arguments, confirmed by ONE read of that server.
    const viaServer = fs.mkdtempSync(path.join(os.tmpdir(), 'c4s-install-skills-server-'));
    const serverRead = vi.fn(
      async (_url: string) =>
        new Response(JSON.stringify({ name: 'team', projects: [{ id: 'remote-spec' }] }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        }),
    );
    vi.stubGlobal('fetch', serverRead);
    try {
      await runInstallSkills(
        parseArgs(['install-skills', '--server', 'https://c4s.firma.dev/', '--project', 'remote-spec', '--dir', viaServer, '--skills', 'spec-reader']),
      );
      expect(serverRead).toHaveBeenCalledTimes(1);
      expect(String(serverRead.mock.calls[0]![0])).toBe('https://c4s.firma.dev/api/workspace');
      const remote = readSkill(viaServer);
      expect(remote).toBe(
        buildExternalSkillsBundle(
          buildExternalSkillContext({ id: 'remote-spec' }, { name: 'team', defaultPort: 0 }, 'https://c4s.firma.dev/', SPEC_CAPABILITIES),
          ['spec-reader'],
        ).get('c4s-spec-reader/SKILL.md'),
      );
      expect(remote).toContain(`--server 'https://c4s.firma.dev' --project 'remote-spec'`);
      expect(remote).not.toContain(projectId);
      // An id the server's `list_projects` does not confirm is not baked in: nothing is written.
      const unconfirmed = path.join(viaServer, 'unconfirmed');
      await expect(
        runInstallSkills(parseArgs(['install-skills', '--server', 'https://c4s.firma.dev', '--project', 'ghost', '--dir', unconfirmed])),
      ).rejects.toMatchObject({ code: 'PROJECT_NOT_IN_WORKSPACE' });
      expect(fs.existsSync(unconfirmed)).toBe(false);
    } finally {
      vi.unstubAllGlobals();
      fs.rmSync(viaServer, { recursive: true, force: true });
    }
  });

  it('an unknown --project id → PROJECT_ID_NOT_FOUND listing the available ids', async () => {
    const err = await runInstallSkills(parseArgs(['install-skills', '--project', 'ghost', '--dir', targetDir])).catch(
      (e) => e,
    );
    expect(err).toBeInstanceOf(CliError);
    expect((err as CliError).code).toBe('PROJECT_ID_NOT_FOUND');
    expect((err as CliError).message).toContain(projectId);
  });
});
