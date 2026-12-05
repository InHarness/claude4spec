import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { assertKnownFlags, parseArgs } from '../args.js';
import { CliError } from '../errors.js';
import { runTrustExport, trustExportCommand } from './trust-export.js';
import { runTrustImport, trustImportCommand } from './trust-import.js';
import { WorkspaceRegistry } from '../../../server/workspace/registry.js';

/**
 * 2.1.116 — M31 `c4s trust-export` (mode `registry-read`) and
 * `c4s trust-import` (mode `registry-write`): the plugin trust of the projects
 * of one workspace home, moved between machines server-free. Every case runs
 * against a throwaway `C4S_HOME` and throwaway homes.
 */
describe('c4s trust-export / trust-import', () => {
  let tmp: string;
  let registryHome: string;
  let registryFile: string;
  let prevHome: string | undefined;
  let stdout: string;
  let write: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'c4s-trust-transfer-')));
    registryHome = path.join(tmp, 'registry');
    registryFile = path.join(registryHome, 'workspaces.json');
    prevHome = process.env.C4S_HOME;
    process.env.C4S_HOME = registryHome;
    stdout = '';
    write = vi.spyOn(process.stdout, 'write').mockImplementation((chunk: unknown) => {
      stdout += String(chunk);
      return true;
    });
  });

  afterEach(() => {
    write.mockRestore();
    vi.unstubAllGlobals();
    if (prevHome === undefined) delete process.env.C4S_HOME;
    else process.env.C4S_HOME = prevHome;
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  /** A home with its committed description. */
  function makeHome(dir: string, projects: Array<{ id: string; path: string }>): string {
    const home = path.join(tmp, dir);
    for (const p of projects) fs.mkdirSync(path.join(home, p.path), { recursive: true });
    fs.mkdirSync(path.join(home, '.claude4spec'), { recursive: true });
    fs.writeFileSync(path.join(home, '.claude4spec', 'workspace.json'), JSON.stringify({ projects, plugins: [] }, null, 2));
    return home;
  }

  function writeRegistry(workspaces: unknown[], version = 3): void {
    fs.mkdirSync(registryHome, { recursive: true });
    fs.writeFileSync(registryFile, JSON.stringify({ $schemaVersion: version, workspaces }));
  }

  const registryEntry = (name: string): Record<string, unknown> =>
    (JSON.parse(fs.readFileSync(registryFile, 'utf8')) as { workspaces: Array<Record<string, unknown>> }).workspaces.find(
      (w) => w.name === name,
    )!;

  async function run(handler: (a: ReturnType<typeof parseArgs>) => Promise<void>, argv: string[]): Promise<unknown> {
    stdout = '';
    await handler(parseArgs(argv));
    return JSON.parse(stdout);
  }

  async function refusal(handler: (a: ReturnType<typeof parseArgs>) => Promise<void>, argv: string[]): Promise<CliError> {
    const err = await handler(parseArgs(argv)).then(
      () => null,
      (e: unknown) => e,
    );
    expect(err).toBeInstanceOf(CliError);
    return err as CliError;
  }

  it('[entity:trust-export] [entity:trust-import] modes, flags and codes of the two contributions; neither renders a catalog operation', () => {
    expect(trustExportCommand.executionMode).toBe('registry-read');
    expect(trustExportCommand.flags).toEqual(['cwd']);
    expect(trustExportCommand.errorCodes).toEqual(['INVALID_ARGS', 'REGISTRY_READ_FAILED']);
    expect(trustExportCommand.operation).toBeUndefined();
    expect(trustImportCommand.executionMode).toBe('registry-write');
    expect(trustImportCommand.flags).toEqual(['cwd']);
    expect(trustImportCommand.errorCodes).toEqual(['INVALID_ARGS', 'REGISTRY_MIGRATION_PENDING', 'WORKSPACE_FILE_INVALID']);
    expect(trustImportCommand.operation).toBeUndefined();
    expect(() => assertKnownFlags(parseArgs(['trust-import', 'f.json', '--cwd', tmp, '--port', '1']), trustImportCommand)).toThrow(
      expect.objectContaining({ code: 'INVALID_ARGS' }),
    );
  });

  it('[entity:trust-export] prints { version, projects } — only the pairs with trustProjectPlugins: true, canonical path; none → []', async () => {
    const home = makeHome('team', [
      { id: 'app', path: 'specs/app' },
      { id: 'docs', path: 'docs' },
    ]);
    writeRegistry([{ name: 'team', mode: 'prod', defaultPort: 4700, home }]);
    expect(await run(runTrustExport, ['trust-export', '--cwd', home])).toEqual({ version: 1, projects: [] });

    writeRegistry([
      {
        name: 'team',
        mode: 'prod',
        defaultPort: 4700,
        home,
        projectTrust: {
          docs: { path: 'docs/', trustProjectPlugins: true },
          app: { path: 'specs/app', trustProjectPlugins: true },
          off: { path: 'off', trustProjectPlugins: false },
        },
      },
    ]);
    expect(await run(runTrustExport, ['trust-export', '--cwd', home])).toEqual({
      version: 1,
      projects: [
        { projectId: 'app', path: 'specs/app' },
        { projectId: 'docs', path: 'docs' },
      ],
    });

    // INVALID_ARGS: no --cwd, a positional, a directory that is no registered home.
    expect((await refusal(runTrustExport, ['trust-export'])).code).toBe('INVALID_ARGS');
    expect((await refusal(runTrustExport, ['trust-export', 'x', '--cwd', home])).code).toBe('INVALID_ARGS');
    expect((await refusal(runTrustExport, ['trust-export', '--cwd', path.join(tmp, 'nowhere')])).code).toBe('INVALID_ARGS');

    // REGISTRY_READ_FAILED: a damaged registry, no partial result.
    fs.writeFileSync(registryFile, '{ not json');
    stdout = '';
    expect((await refusal(runTrustExport, ['trust-export', '--cwd', home])).code).toBe('REGISTRY_READ_FAILED');
    expect(stdout).toBe('');
  });

  it('[ac:ac-c4s-trust-import-przyjmuje-bez-zmian] trust-import accepts unchanged the file printed by trust-export; the import is the consent the trust prompt gives', async () => {
    const projects = [
      { id: 'app', path: 'specs/app' },
      { id: 'docs', path: 'docs' },
    ];
    // Machine A: exports.
    const homeA = makeHome('a', projects);
    writeRegistry([
      {
        name: 'a',
        mode: 'prod',
        defaultPort: 4700,
        home: homeA,
        projectTrust: { app: { path: 'specs/app', trustProjectPlugins: true }, docs: { path: 'docs', trustProjectPlugins: true } },
      },
    ]);
    await run(runTrustExport, ['trust-export', '--cwd', homeA]);
    const file = path.join(tmp, 'trust.json');
    fs.writeFileSync(file, stdout);

    // Machine B: the same repository checked out elsewhere, registered, no trust yet.
    const homeB = makeHome('b', projects);
    writeRegistry([{ name: 'b', mode: 'prod', defaultPort: 4800, home: homeB }]);
    const out = await run(runTrustImport, ['trust-import', file, '--cwd', homeB]);
    expect(out).toEqual({
      home: homeB,
      imported: [
        { projectId: 'app', path: 'specs/app' },
        { projectId: 'docs', path: 'docs' },
      ],
      skipped: [],
    });
    expect(registryEntry('b').projectTrust).toEqual({
      app: { path: 'specs/app', trustProjectPlugins: true },
      docs: { path: 'docs', trustProjectPlugins: true },
    });
    const registry = new WorkspaceRegistry(registryHome);
    const ws = registry.getWorkspace('b')!;
    expect(registry.getProjectTrust(ws, 'app')).toBe(true);
    expect(registry.getProjectTrust(ws, 'docs')).toBe(true);
    // Nothing written into the home: workspace.json stays as committed.
    expect(JSON.parse(fs.readFileSync(path.join(homeB, '.claude4spec', 'workspace.json'), 'utf8'))).toEqual({ projects, plugins: [] });
  });

  it('[ac:ac-c4s-trust-import-cwd-home-pomija-z-os] trust-import --cwd <home> skips with a warning a pair whose path differs from the project path in workspace.json', async () => {
    const home = makeHome('team', [
      { id: 'app', path: 'specs/app' },
      { id: 'docs', path: 'docs' },
    ]);
    writeRegistry([{ name: 'team', mode: 'prod', defaultPort: 4700, home }]);
    const file = path.join(tmp, 'trust.json');
    fs.writeFileSync(
      file,
      JSON.stringify({
        version: 1,
        projects: [
          { projectId: 'app', path: 'old/app' },
          { projectId: 'docs', path: 'docs' },
          { projectId: 'ghost', path: 'ghost' },
        ],
      }),
    );
    const out = (await run(runTrustImport, ['trust-import', file, '--cwd', home])) as {
      imported: unknown[];
      skipped: Array<{ projectId: string; path: string; warning: string }>;
    };
    expect(out.imported).toEqual([{ projectId: 'docs', path: 'docs' }]);
    expect(out.skipped.map((s) => [s.projectId, s.path])).toEqual([
      ['app', 'old/app'],
      ['ghost', 'ghost'],
    ]);
    expect(out.skipped[0]!.warning).toContain('specs/app');
    expect(out.skipped.every((s) => s.warning.length > 0)).toBe(true);
    expect(registryEntry('team').projectTrust).toEqual({ docs: { path: 'docs', trustProjectPlugins: true } });
    const registry = new WorkspaceRegistry(registryHome);
    expect(registry.getProjectTrust(registry.getWorkspace('team')!, 'app')).toBeUndefined();
  });

  it('[ac:ac-powtorzony-c4s-trust-import-z-tym-sam] a repeated trust-import with the same file does not change the registry', async () => {
    const home = makeHome('team', [{ id: 'app', path: 'specs/app' }]);
    writeRegistry([{ name: 'team', mode: 'prod', defaultPort: 4700, home }]);
    const file = path.join(tmp, 'trust.json');
    fs.writeFileSync(file, JSON.stringify({ version: 1, projects: [{ projectId: 'app', path: 'specs/app' }] }));

    await run(runTrustImport, ['trust-import', file, '--cwd', home]);
    const after = fs.readFileSync(registryFile, 'utf8');
    const mtime = fs.statSync(registryFile).mtimeMs;
    const second = await run(runTrustImport, ['trust-import', file, '--cwd', home]);
    expect(second).toMatchObject({ imported: [{ projectId: 'app', path: 'specs/app' }], skipped: [] });
    expect(fs.readFileSync(registryFile, 'utf8')).toBe(after);
    expect(fs.statSync(registryFile).mtimeMs).toBe(mtime);
  });

  it('[entity:trust-import] refusals before any mutation: INVALID_ARGS (no --cwd, no file, a bad file, no registered home), WORKSPACE_FILE_INVALID, REGISTRY_MIGRATION_PENDING', async () => {
    const home = makeHome('team', [{ id: 'app', path: 'specs/app' }]);
    writeRegistry([{ name: 'team', mode: 'prod', defaultPort: 4700, home }]);
    const before = fs.readFileSync(registryFile, 'utf8');
    const good = path.join(tmp, 'trust.json');
    fs.writeFileSync(good, JSON.stringify({ version: 1, projects: [{ projectId: 'app', path: 'specs/app' }] }));
    const bad = path.join(tmp, 'bad.json');

    expect((await refusal(runTrustImport, ['trust-import', good])).code).toBe('INVALID_ARGS');
    expect((await refusal(runTrustImport, ['trust-import', '--cwd', home])).code).toBe('INVALID_ARGS');
    expect((await refusal(runTrustImport, ['trust-import', path.join(tmp, 'missing.json'), '--cwd', home])).code).toBe('INVALID_ARGS');
    for (const content of ['{ nope', '[]', '{"version":2,"projects":[]}', '{"version":1}', '{"version":1,"projects":[{"projectId":"app"}]}']) {
      fs.writeFileSync(bad, content);
      expect((await refusal(runTrustImport, ['trust-import', bad, '--cwd', home])).code).toBe('INVALID_ARGS');
    }
    expect((await refusal(runTrustImport, ['trust-import', good, '--cwd', path.join(tmp, 'nowhere')])).code).toBe('INVALID_ARGS');

    fs.writeFileSync(path.join(home, '.claude4spec', 'workspace.json'), '{ broken');
    expect((await refusal(runTrustImport, ['trust-import', good, '--cwd', home])).code).toBe('WORKSPACE_FILE_INVALID');
    expect(fs.readFileSync(registryFile, 'utf8')).toBe(before);

    // A registry still carrying pre-2.1.0 hash ids: the CLI does not migrate it.
    writeRegistry(
      [
        { name: 'team', mode: 'prod', defaultPort: 4700, home },
        { name: 'old', mode: 'prod', defaultPort: 4701, projects: [{ id: 'a1b2c3d4e5f6a7b8', cwd: path.join(tmp, 'legacy') }] },
      ],
      2,
    );
    const pending = fs.readFileSync(registryFile, 'utf8');
    expect((await refusal(runTrustImport, ['trust-import', good, '--cwd', home])).code).toBe('REGISTRY_MIGRATION_PENDING');
    expect(fs.readFileSync(registryFile, 'utf8')).toBe(pending);
  });
});
