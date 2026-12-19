import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { checkResumeConfigLock } from './resume-lock.js';
import {
  baseOnDenyList,
  normalizeResumePathScope,
  resolveAgentExecutionScope,
} from '../services/agent-execution-scope.js';
import { readConfig } from '../config.js';
import { captureLockedConfig } from '../services/session-config.js';

/**
 * The guard used to be two byte-identical copies, in `POST /api/chat` and in
 * `POST /api/threads/:id/ask`; only the second had any test. It is one helper now, so
 * these tests cover both routes' behaviour. The route-level wiring is exercised in
 * `threads.test.ts`.
 */
describe('checkResumeConfigLock', () => {
  let cwd: string;

  const writeConfig = (cfg: Record<string, unknown>) => {
    fs.mkdirSync(path.join(cwd, '.claude4spec'), { recursive: true });
    fs.writeFileSync(path.join(cwd, '.claude4spec', 'config.json'), JSON.stringify(cfg));
  };
  const check = (snapshot: Record<string, unknown> | null, overrides: Record<string, unknown> = {}) =>
    checkResumeConfigLock({ capabilities: undefined,
      snapshotJson: snapshot === null ? null : JSON.stringify(snapshot),
      lastSessionId: 'sess-1',
      model: 'opus-5',
      architectureConfig: {},
      cwd,
      roots: [],
      ...overrides,
    });

  beforeEach(() => {
    cwd = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'c4s-resume-lock-')));
  });
  afterEach(() => {
    fs.rmSync(cwd, { recursive: true, force: true });
  });

  it('returns null when the thread is not resuming', () => {
    expect(check({ model: 'haiku-4.5', architectureConfig: {} }, { lastSessionId: null })).toBeNull();
  });

  it('returns null when there is no snapshot (thread predates the snapshot column)', () => {
    expect(check(null)).toBeNull();
  });

  it('flags a model change', () => {
    const res = check({ model: 'haiku-4.5', architectureConfig: {} });
    expect(res?.error.code).toBe('RESUME_CONFIG_LOCKED');
    expect(res?.error.violations.map((v) => v.path)).toContain('model');
  });

  it('flags an FS scope change and names the field in violations, not in the message', () => {
    writeConfig({ agent: { allowedPaths: ['new'] } });
    const res = check({
      model: 'opus-5',
      architectureConfig: {},
      allowedPaths: [path.join(cwd, 'old')],
    });
    expect(res?.error.violations.map((v) => v.path)).toEqual(['allowedPaths']);
    // Every violation carries the library's reason text — the UI tooltip.
    expect(res?.error.violations[0].reason.length).toBeGreaterThan(0);
  });

  it('uses one static message for every violation — the per-field detail lives in violations[]', () => {
    const STATIC =
      'Model, reasoning and filesystem scope are locked for the lifetime of a session. Start a new conversation to use the new settings.';
    const modelChange = check({ model: 'haiku-4.5', architectureConfig: {} });
    expect(modelChange?.error.message).toBe(STATIC);

    writeConfig({ agent: { allowedPaths: ['new'] } });
    const scopeChange = check({
      model: 'opus-5',
      architectureConfig: {},
      allowedPaths: [path.join(cwd, 'old')],
    });
    // Two different violated fields, byte-identical message — a non-UI consumer can
    // match on it, and the field that diverged is still recoverable from violations[].
    expect(scopeChange?.error.message).toBe(STATIC);
    expect(scopeChange?.error.violations.map((v) => v.path)).not.toEqual(
      modelChange?.error.violations.map((v) => v.path),
    );
  });

  it('does not 409 when a Settings write merely reshuffled the order of the same paths', () => {
    // Regression: the library compares by JSON.stringify, so order matters, and a bare
    // Set serializes in insertion order (config → page roots → default deny set). Both
    // sides go through the same dedupe+sort, so a reordered — or duplicated — config
    // entry has to resolve to the same array and let the turn proceed.
    // Turn-1 stored the scope already deduped and sorted, as the column always does.
    const snapshot = {
      model: 'opus-5',
      architectureConfig: {},
      allowedPaths: [path.join(cwd, 'alpha'), path.join(cwd, 'beta'), path.join(cwd, 'gamma')],
    };

    writeConfig({ agent: { allowedPaths: ['alpha', 'beta', 'gamma'] } });
    expect(check(snapshot)).toBeNull(); // baseline: same order resumes cleanly

    // Same three directories, reordered and with one repeated — semantically identical.
    writeConfig({ agent: { allowedPaths: ['gamma', 'alpha', 'beta', 'alpha'] } });
    expect(check(snapshot)).toBeNull();
  });

  it('passes an unchanged scope through', () => {
    writeConfig({ agent: { allowedPaths: ['same'] } });
    expect(
      check({
        model: 'opus-5',
        architectureConfig: {},
        allowedPaths: [path.join(cwd, 'same')],
      }),
    ).toBeNull();
  });
});

/**
 * 0.2.113: a snapshot that records `lockedConfig` is compared on the DECLARED
 * resume-locked fields — not on the resolved path lists, which also move when
 * `roots[]` does.
 */
describe('checkResumeConfigLock — declared locked fields (0.2.113)', () => {
  let cwd: string;
  const writeConfig = (cfg: Record<string, unknown>) => {
    fs.mkdirSync(path.join(cwd, '.claude4spec'), { recursive: true });
    fs.writeFileSync(path.join(cwd, '.claude4spec', 'config.json'), JSON.stringify({ $schemaVersion: 4, ...cfg }));
  };
  const locked = {
    'agent.allowedPaths': [],
    'agent.disallowedPaths': [],
    'agent.disableDirectFilesystemAccess': true,
  };
  const check = (lockedConfig: Record<string, unknown> = locked) =>
    checkResumeConfigLock({ capabilities: undefined,
      snapshotJson: JSON.stringify({
        model: 'opus-5',
        architectureConfig: {},
        allowedPaths: ['/whatever-was-resolved'],
        // 2.1.169: the deny-list is compared (M05 `5wuoa060`) — recorded as turn 1 resolved it.
        disallowedPaths: normalizeResumePathScope(
          resolveAgentExecutionScope({ cwd, roots: [], capabilities: undefined }).disallowedPaths,
        ),
        lockedConfig,
      }),
      lastSessionId: 'sess-1',
      model: 'opus-5',
      architectureConfig: {},
      cwd,
      roots: [],
    });

  beforeEach(() => {
    cwd = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'c4s-resume-lock-declared-')));
  });
  afterEach(() => {
    fs.rmSync(cwd, { recursive: true, force: true });
  });

  it('passes when nothing locked has changed, whatever the resolved lists were', () => {
    writeConfig({});
    expect(check()).toBeNull();
  });

  it('refuses a resume after agent.allowedPaths changed', () => {
    writeConfig({ agent: { allowedPaths: ['/new'] } });
    expect(check()?.error.violations.map((v) => v.path)).toEqual(['agent.allowedPaths']);
    expect(check()?.error.code).toBe('RESUME_CONFIG_LOCKED');
  });

  // 2.1.8: the `*Dir` fields no longer exist, so they are not resume-locked —
  // not even for a snapshot taken before 2.1.8 that still recorded them.
  it('does not refuse a resume after a legacy artifact *Dir key changed', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      writeConfig({ plansDir: 'plans-elsewhere', entitiesDir: 'ents' });
      expect(check()).toBeNull();
      expect(
        check({
          ...locked,
          plansDir: '.claude4spec/plans',
          briefsDir: '.claude4spec/briefs',
          patchesDir: '.claude4spec/patches',
          entitiesDir: '.claude4spec/entities',
          releasesDir: '.claude4spec/releases',
        }),
      ).toBeNull();
    } finally {
      warn.mockRestore();
    }
  });

  it('does not refuse a reorder of the same paths', () => {
    writeConfig({ agent: { allowedPaths: ['/b', '/a'] } });
    expect(check({ ...locked, 'agent.allowedPaths': ['/a', '/b'] })).toBeNull();
  });

  it('does not refuse a resume after the writing style changed — the thread keeps its own', () => {
    writeConfig({ writingStyle: 'some-other-style' });
    expect(check()).toBeNull();
  });

  it('does not refuse a resume after roots[] changed — roots are not a locked field', () => {
    writeConfig({});
    // A root outside cwd widens the resolved scope; before 0.2.113 that alone was a 409.
    const res = checkResumeConfigLock({ capabilities: undefined,
      snapshotJson: JSON.stringify({ model: 'opus-5', architectureConfig: {}, allowedPaths: [], lockedConfig: locked }),
      lastSessionId: 'sess-1',
      model: 'opus-5',
      architectureConfig: {},
      cwd,
      roots: [{ id: 'far', name: 'Far', dir: '../far-away' } as never],
    });
    expect(res).toBeNull();
  });
});

/**
 * 2.1.169 (M05 `5wuoa060`, `nn4361ab`, `m05l13rt`): every code root of `roots[]`
 * (kind `sources`, `agentDirectFs: nie`) puts its own dir on the turn's deny-list, so
 * adding one after turn 1 changes the deny-set the session opened with — a resume is
 * refused with `409 RESUME_CONFIG_LOCKED`, also for a snapshot with `lockedConfig`.
 */
describe('checkResumeConfigLock — the deny-set of the code roots (2.1.169)', () => {
  let cwd: string;
  const caps = new Set(['sources', 'multi-root']);
  const writeRoots = (roots: Array<Record<string, unknown>>) => {
    fs.mkdirSync(path.join(cwd, '.claude4spec'), { recursive: true });
    fs.writeFileSync(
      path.join(cwd, '.claude4spec', 'config.json'),
      JSON.stringify({ projectType: 'codebase', roots }),
    );
  };
  const turn1Snapshot = () => {
    const cfg = readConfig(cwd);
    const scope = resolveAgentExecutionScope({ cwd, roots: [], capabilities: caps });
    return JSON.stringify({
      model: 'opus-5',
      architectureConfig: {},
      allowedPaths: normalizeResumePathScope(scope.allowedPaths),
      disallowedPaths: normalizeResumePathScope(scope.disallowedPaths),
      disableDirectFilesystemAccess: cfg.agent.disableDirectFilesystemAccess,
      lockedConfig: captureLockedConfig(cfg),
      pageRootDirs: scope.pageRootDirs,
    });
  };
  const check = (snapshotJson: string) =>
    checkResumeConfigLock({
      snapshotJson,
      lastSessionId: 'sess-1',
      model: 'opus-5',
      architectureConfig: {},
      cwd,
      roots: [],
      capabilities: caps,
    });

  beforeEach(() => {
    cwd = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'c4s-resume-lock-code-roots-')));
    writeRoots([{ id: 'api', name: 'API', dir: 'api', kind: 'sources' }]);
  });
  afterEach(() => {
    fs.rmSync(cwd, { recursive: true, force: true });
  });

  it('[ac:ac-lista-odmow-tury-w-projekcie-z-korzen] [ac:ac-lista-odmow-tury-w-projekcie-z-korzen-2] the turn deny-list of a project with code roots `api` and `frontend` holds both dirs and not `cwd`', () => {
    writeRoots([
      { id: 'api', name: 'API', dir: 'api', kind: 'sources' },
      { id: 'frontend', name: 'Frontend', dir: 'frontend', kind: 'sources' },
    ]);
    const scope = resolveAgentExecutionScope({ cwd, roots: [], capabilities: caps });
    expect(scope.disallowedPaths).toContain(path.join(cwd, 'api'));
    expect(scope.disallowedPaths).toContain(path.join(cwd, 'frontend'));
    expect(scope.disallowedPaths).not.toContain(cwd);
    expect(baseOnDenyList(scope.disallowedPaths, cwd)).toBe(false);
  });

  it('an unchanged set of code roots resumes', () => {
    expect(check(turn1Snapshot())).toBeNull();
  });

  it('[ac:ac-dodanie-korzenia-kodu-do-roots-po-tur] adding a code root to roots[] after turn 1 ends the next turn with 409 RESUME_CONFIG_LOCKED', () => {
    const snapshot = turn1Snapshot();
    writeRoots([
      { id: 'api', name: 'API', dir: 'api', kind: 'sources' },
      { id: 'frontend', name: 'Frontend', dir: 'frontend', kind: 'sources' },
    ]);
    const res = check(snapshot);
    expect(res?.error.code).toBe('RESUME_CONFIG_LOCKED');
    expect(res?.error.violations.map((v) => v.path)).toEqual(['disallowedPaths']);
  });

  it('re-pointing the dir of a code root after turn 1 is refused as well', () => {
    const snapshot = turn1Snapshot();
    writeRoots([{ id: 'api', name: 'API', dir: 'backend', kind: 'sources' }]);
    expect(check(snapshot)?.error.code).toBe('RESUME_CONFIG_LOCKED');
  });
});

/**
 * 2.1.89 (rev-0001, round 3; M62 `m62ctxreg`): the shared guard of the three resume
 * entry points (`POST /api/chat`, `POST /api/threads/:id/ask`, the transagent
 * continuation) recomputes a legacy snapshot's scope with the given capability set.
 */
describe('checkResumeConfigLock — the project capability set (2.1.89)', () => {
  let cwd: string;
  beforeEach(() => {
    cwd = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'c4s-resume-lock-caps-')));
    // 2.1.169 (M02 `l13model0`): the code root is a `config.roots[]` entry with `kind: sources`.
    fs.mkdirSync(path.join(cwd, '.claude4spec'), { recursive: true });
    fs.writeFileSync(
      path.join(cwd, '.claude4spec', 'config.json'),
      JSON.stringify({ projectType: 'codebase', roots: [{ id: 'code', name: 'Code', dir: '.', kind: 'sources' }] }),
    );
  });
  afterEach(() => {
    fs.rmSync(cwd, { recursive: true, force: true });
  });

  it('[goal:codebase-type] a Codebase legacy snapshot (sources root on the deny-list) passes only with the subject `sources` in the set', () => {
    const codebase = new Set(['sources']);
    const recorded = resolveAgentExecutionScope({ cwd, roots: [], capabilities: codebase });
    expect(recorded.disallowedPaths).toContain(cwd);
    const input = {
      snapshotJson: JSON.stringify({
        model: 'opus-5',
        architectureConfig: {},
        allowedPaths: normalizeResumePathScope(recorded.allowedPaths),
        disallowedPaths: normalizeResumePathScope(recorded.disallowedPaths),
      }),
      lastSessionId: 'sess-1',
      model: 'opus-5',
      architectureConfig: {},
      cwd,
      roots: [],
    };
    expect(checkResumeConfigLock({ ...input, capabilities: codebase })).toBeNull();
    const without = checkResumeConfigLock({ ...input, capabilities: undefined });
    expect(without?.error.violations.map((v) => v.path)).toContain('disallowedPaths');
  });
});
