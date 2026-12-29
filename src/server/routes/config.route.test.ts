import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import request from 'supertest';
import { configHash, configPath, loadOrCreateConfig, readConfig, type Config } from '../config.js';
import { resolveAgentPathScope } from '../services/agent-path-scope.js';
import { RootRegistry } from '../roots/registry.js';
import { configRouter } from './config.js';
import type { SkillRegistry } from '../services/skill-registry.js';
import { WorkspaceRegistry } from '../workspace/registry.js';
import { activateProjectDir } from '../workspace/bootstrap.js';
import { CODEBASE_PROJECT_TYPE, SKILL_PROJECT_TYPE, SPEC_PROJECT_TYPE } from '../project-types/entries.js';
import { typeItemsOf } from '../project-types/registry.js';
import { projectCapabilitySet, type ProjectCapabilities } from '../project-types/capabilities.js';
import { APP_CONFIG_RESPONSE_FIELDS, APP_CONFIG_RESPONSE_REQUIRED } from '../../shared/app-config.js';
import { accessEntryStatus } from '../access/entry-status.js';
import { DISABLED_PLUGINS_KEY } from '../core/plugin-host/disabled-plugins.js';

/** Every `probeToolGating` call the route makes, recorded and passed through to the real library. */
const probeCalls = vi.hoisted(() => [] as Array<[string, readonly string[], unknown]>);
vi.mock('@inharness-ai/agent-adapters', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@inharness-ai/agent-adapters')>();
  return {
    ...actual,
    probeToolGating: (...args: Parameters<typeof actual.probeToolGating>) => {
      probeCalls.push([args[0], args[1], args[2]]);
      return actual.probeToolGating(...args);
    },
  };
});

// 0.1.91 — the project `name` is display-only (folder identity is sha1(cwd), not the
// name), so the PATCH /config DTO accepts full Unicode and rejects only control chars.
describe('PATCH /config — name accepts full Unicode, rejects control chars (0.1.91)', () => {
  let dir: string;

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'c4s-cfg-route-'));
    const file = configPath(dir);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify({ $schemaVersion: 3, name: 'X' }));
  });
  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const app = () => {
    // A name-only PATCH never touches the writing-style registry, so an empty stub suffices.
    const router = configRouter({ cwd: dir, skillRegistry: {} as unknown as SkillRegistry });
    return express().use(express.json()).use(router);
  };

  it('0.2.112: GET /config reports agent.claudeUsePreset false when the field is absent', async () => {
    const res = await request(app()).get('/config');
    expect(res.status).toBe(200);
    expect(res.body.agent.claudeUsePreset).toBe(false);
  });

  it('[ac:ac-continue-z-agent-conversationallangua] 0.2.112: onboarding [Continue] PATCH { agent: { conversationalLanguage } } keeps an explicit true', async () => {
    await request(app()).patch('/config').send({ agent: { claudeUsePreset: true } });
    const res = await request(app()).patch('/config').send({ agent: { conversationalLanguage: 'Polski' } });
    expect(res.status).toBe(200);
    expect(res.body.agent.claudeUsePreset).toBe(true);
    expect(res.body.agent.conversationalLanguage).toBe('Polski');
  });

  it('accepts a Unicode name (diacritics, CJK, emoji) and persists it', async () => {
    const name = 'Zażółć 项目 🚀';
    const res = await request(app()).patch('/config').send({ name });
    expect(res.status).toBe(200);
    expect((res.body as Config).name).toBe(name);
  });

  it('rejects a name containing a control character with a 400', async () => {
    const res = await request(app()).patch('/config').send({ name: 'bad\nname' });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('VALIDATION');
  });

  it('rejects an over-long (>80) name with a 400', async () => {
    const res = await request(app()).patch('/config').send({ name: 'a'.repeat(81) });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('VALIDATION');
  });
});

// 2.1.167 (M05 `5xehv8t2`, dto `app-config-response`): the response carries no
// path-scope strength and no hard-sandbox requirement; the #agent badge reads the
// static architecture capability `agent.toolGating.pathScope` instead.
describe('GET/PATCH /config — agent posture (2.1.167)', () => {
  let dir: string;

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'c4s-cfg-route-strength-'));
    const file = configPath(dir);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify({ $schemaVersion: 4, name: 'X' }));
  });
  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const app = () => {
    const router = configRouter({ cwd: dir, skillRegistry: {} as unknown as SkillRegistry });
    return express().use(express.json()).use(router);
  };

  it('[ac:ac-odpowiedz-get-api-config-nie-zawiera] GET /config carries no agent.pathScopeStrength, with or without a configured scope', async () => {
    const before = await request(app()).get('/config');
    expect(before.status).toBe(200);
    expect('pathScopeStrength' in before.body.agent).toBe(false);
    const after = await request(app())
      .patch('/config')
      .send({ agent: { allowedPaths: ['/allowed/dir'], disallowedPaths: ['/deny/dir'] } });
    expect(after.status).toBe(200);
    expect('pathScopeStrength' in after.body.agent).toBe(false);
    const reread = await request(app()).get('/config');
    expect('pathScopeStrength' in reread.body.agent).toBe(false);
  });

  it('[ac:ac-odpowiedz-get-api-config-nie-zawiera-2] GET /config carries no agent.hardSandboxRequired (nor agent.hardSandbox), and PATCH does not write it', async () => {
    const res = await request(app()).get('/config');
    expect(res.status).toBe(200);
    expect('hardSandboxRequired' in res.body.agent).toBe(false);
    expect('hardSandbox' in res.body.agent).toBe(false);
    const patched = await request(app()).patch('/config').send({ agent: { hardSandboxRequired: true } });
    expect('hardSandboxRequired' in (patched.body.agent ?? {})).toBe(false);
  });

  it('2.1.167: agent.toolGating.pathScope is the static capability of the turn architecture (claude-code: true)', async () => {
    const res = await request(app()).get('/config');
    expect(res.status).toBe(200);
    expect(res.body.agent.toolGating.pathScope).toBe(true);
  });

  /**
   * 0.2.53 — the field, and the deep-merge that has to keep carrying it.
   *
   * The onboarding submit sends `agent: { conversationalLanguage }` and nothing
   * else; if that wiped the branch, every freshly-onboarded project would lose
   * the posture it was created with. This is the regression that guards it.
   */
  it('defaults disableDirectFilesystemAccess to true when the file omits it', async () => {
    const res = await request(app()).get('/config');
    expect(res.status).toBe(200);
    expect(res.body.agent.disableDirectFilesystemAccess).toBe(true);
  });

  it('round-trips disableDirectFilesystemAccess through PATCH', async () => {
    const res = await request(app())
      .patch('/config')
      .send({ agent: { disableDirectFilesystemAccess: false } });
    expect(res.status).toBe(200);
    expect(res.body.agent.disableDirectFilesystemAccess).toBe(false);
  });

  it('rejects a non-boolean disableDirectFilesystemAccess', async () => {
    const res = await request(app())
      .patch('/config')
      .send({ agent: { disableDirectFilesystemAccess: 'yes' } });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('VALIDATION');
  });

  /**
   * 0.2.53 — `strength` must not fall through to 'hard' on an empty report set.
   * `[].every(...)` is `true` and `[].some(...)` is `false`, so the reducer's
   * natural shape claims the strongest possible gate for a project with NO gate.
   */
  it("reports toolGating strength 'none' when the flag is off and nothing is gated", async () => {
    await request(app())
      .patch('/config')
      .send({ agent: { disableDirectFilesystemAccess: false } });
    const res = await request(app()).get('/config');
    expect(res.status).toBe(200);
    expect(res.body.agent.toolGating.strength).toBe('none');
    expect(res.body.agent.toolGating.escapeSurfaces).toEqual([]);
  });

  it('preserves disableDirectFilesystemAccess across the onboarding-shaped agent PATCH', async () => {
    await request(app())
      .patch('/config')
      .send({ agent: { disableDirectFilesystemAccess: false } });

    const res = await request(app())
      .patch('/config')
      .send({ agent: { conversationalLanguage: null } });
    expect(res.status).toBe(200);
    expect(res.body.agent.disableDirectFilesystemAccess).toBe(false);
  });

  /**
   * The badge's data source. It must never claim `hard`: the tools are removed
   * from the model's catalog, which is a model-behaviour gate, not a sandbox.
   */
  it('reports enforceable, soft tool-gating strength for the default posture', async () => {
    const res = await request(app()).get('/config');
    expect(res.body.agent.toolGating.enforceable).toBe(true);
    expect(res.body.agent.toolGating.strength).toBe('soft');
  });

  /**
   * 2.1.128 (M05 `25mntsy2`): the badge describes the project setting's three
   * groups and nothing else — its escape surfaces are exactly what the library
   * reports for `file-read`, `file-write` and `shell`. A turn's own probe (every
   * removed group, with `subagentsExclusive`) is covered by the adapter-stream
   * contract test.
   */
  it('reports the escape surfaces the library gives for the project setting\'s groups', async () => {
    const probe = await import('@inharness-ai/agent-adapters');
    const { CLAUDE_CODE_TASK_TRACKING_TOOLS } = await import('@inharness-ai/agent-adapters/claude-code');
    // 2.2.41 (M05 `bm9htlri`, brief 9.6): the three-argument probe — the soft
    // scope (the project's deny-list is never empty) and a row-less turn's
    // autoApproveTools (the task-tracking core).
    const scopedOptions = {
      pathScope: 'soft' as const,
      pathFields: ['disallowedPaths' as const],
      autoApproveTools: [...CLAUDE_CODE_TASK_TRACKING_TOOLS],
    };
    const expected = [
      ...new Set(
        probe.probeToolGating('claude-code', ['file-read', 'file-write', 'shell'], scopedOptions).flatMap((r) => r.escapeSurfaces),
      ),
    ];

    probeCalls.length = 0;
    const res = await request(app()).get('/config');
    expect(res.status).toBe(200);
    expect([...res.body.agent.toolGating.escapeSurfaces].sort()).toEqual([...expected].sort());
    // Never the two-argument shape: the badge's probe carries the scope and autoApproveTools.
    const badgeCalls = probeCalls.filter(([, groups]) => groups.includes('file-read'));
    expect(badgeCalls.length).toBeGreaterThan(0);
    for (const [, , options] of badgeCalls) {
      expect(options).toMatchObject({
        pathScope: 'soft',
        pathFields: expect.arrayContaining(['disallowedPaths']),
        autoApproveTools: expect.arrayContaining([...CLAUDE_CODE_TASK_TRACKING_TOOLS]),
      });
    }
  });
});

// 2.1.158 (M28, dto `app-config-response` / `patch-config-request`): `git` is
// no setting any more — neither GET nor PATCH answers it, and a `git` in a PATCH
// body is dropped without an error. The deprecated deep-merge and hot-apply
// tests of the `git` keys are gone with it.
describe('GET/PATCH /config — no git keys (M28, 2.1.158)', () => {
  let dir: string;

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'c4s-cfg-route-git-'));
    const file = configPath(dir);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify({ $schemaVersion: 4, name: 'test' }));
  });
  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const app = () => {
    const router = configRouter({ cwd: dir, skillRegistry: {} as unknown as SkillRegistry });
    return express().use(express.json()).use(router);
  };

  it('GET /config answers no git key (dto `app-config-response`)', async () => {
    const res = await request(app()).get('/config');
    expect(res.status).toBe(200);
    expect('git' in res.body).toBe(false);
  });

  it('GET /config of a file still carrying git.syncPushOnRelease answers 200 without a git key', async () => {
    fs.writeFileSync(configPath(dir), JSON.stringify({ $schemaVersion: 4, name: 'test', git: { syncPushOnRelease: true } }));
    const res = await request(app()).get('/config');
    expect(res.status).toBe(200);
    expect('git' in res.body).toBe(false);
  });

  it('PATCH /config drops a git body key without an error, whatever it carries (dto `patch-config-request`)', async () => {
    for (const git of [
      { syncPushOnRelease: true },
      { enabled: true },
      { commitTarget: { mode: 'bogus' } },
      { switchAfterRelease: 'yes' },
      'on',
    ]) {
      const res = await request(app()).patch('/config').send({ git, name: 'renamed' });
      expect(res.status, JSON.stringify(git)).toBe(200);
      expect('git' in res.body, JSON.stringify(git)).toBe(false);
      const onDisk = JSON.parse(fs.readFileSync(configPath(dir), 'utf8')) as Record<string, unknown>;
      expect('git' in onDisk, JSON.stringify(git)).toBe(false);
    }
  });

  it('2.1.111 (M28 `2qwi21mw`): a settings save never touches `.gitignore` — no file is created, an existing one is left byte for byte', async () => {
    const gitignore = path.join(dir, '.gitignore');
    const first = await request(app()).patch('/config').send({ name: 'renamed' });
    expect(first.status).toBe(200);
    expect(fs.existsSync(gitignore)).toBe(false);

    const before = 'node_modules/\n# user line\n';
    fs.writeFileSync(gitignore, before);
    const second = await request(app()).patch('/config').send({ description: 'x' });
    expect(second.status).toBe(200);
    expect(fs.readFileSync(gitignore, 'utf8')).toBe(before);
  });

});

// 2.1.8: the artifact directory keys (`plansDir`, `briefsDir`, `patchesDir`,
// `entitiesDir`, `releasesDir`) are gone from the API — the system roots live at
// fixed `.claude4spec/<kind>` dirs registered in code. `roots[]` entries carry
// exactly four fields.
describe('GET/PATCH /config — one root registry with kinds (2.1.8)', () => {
  let dir: string;
  const DIR_KEYS = ['plansDir', 'briefsDir', 'patchesDir', 'entitiesDir', 'releasesDir'];

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'c4s-cfg-kinds-'));
    const file = configPath(dir);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify({ $schemaVersion: 4, name: 'test' }));
  });
  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const app = () => {
    const router = configRouter({ cwd: dir, skillRegistry: {} as unknown as SkillRegistry });
    return express().use(express.json()).use(router);
  };

  it('GET /config has none of the 5 dir keys and roots entries carry exactly id, name, dir, kind and builtin', async () => {
    fs.writeFileSync(
      configPath(dir),
      JSON.stringify({
        $schemaVersion: 4,
        name: 'test',
        // Legacy keys and legacy per-root flags in the file are unknown fields.
        plansDir: '.claude4spec/plans',
        entitiesDir: '.claude4spec/entities',
        roots: [
          { id: 'pages', name: 'Pages', dir: 'pages', kind: 'pages', builtin: true, releasable: true, sidebar: 'accordion' },
          { id: 'docs', name: 'Docs', dir: 'docs', kind: 'pages', builtin: false, linkTargets: [] },
        ],
      }),
    );
    const res = await request(app()).get('/config');
    expect(res.status).toBe(200);
    for (const k of DIR_KEYS) expect(k in res.body).toBe(false);
    expect(res.body.roots).toEqual([
      { id: 'pages', name: 'Pages', dir: 'pages', kind: 'pages', builtin: true },
      { id: 'docs', name: 'Docs', dir: 'docs', kind: 'pages', builtin: false },
    ]);
    for (const r of res.body.roots) expect(Object.keys(r).sort()).toEqual(['builtin', 'dir', 'id', 'kind', 'name']);
  });

  it('PATCH with roots missing builtin on a pages entry → 400', async () => {
    const res = await request(app())
      .patch('/config')
      .send({ roots: [{ id: 'pages', name: 'Pages', dir: 'pages', kind: 'pages', builtin: true }, { id: 'docs', name: 'Docs', dir: 'docs', kind: 'pages' }] });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('VALIDATION');
    expect(res.body.error.message).toMatch(/builtin/);
  });

  it('PATCH roots with id plans → 400', async () => {
    const res = await request(app())
      .patch('/config')
      .send({ roots: [{ id: 'pages', name: 'Pages', dir: 'pages', kind: 'pages', builtin: true }, { id: 'plans', name: 'Plans', dir: 'my-plans', kind: 'pages', builtin: false }] });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('VALIDATION');
    expect(res.body.error.message).toMatch(/reserved for a system root/);
  });

  it('[ac:ac-zapis-konfiguracji-z-wpisem-roots-o-i] PATCH roots with id skills → 400 reserved identifier (M52: `skills` is the id of the code-source root of kind `skills`), config.json untouched', async () => {
    const before = fs.readFileSync(configPath(dir), 'utf8');
    const res = await request(app())
      .patch('/config')
      .send({ roots: [{ id: 'pages', name: 'Pages', dir: 'pages', kind: 'pages', builtin: true }, { id: 'skills', name: 'Skills', dir: 'my-skills', kind: 'pages', builtin: false }] });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('VALIDATION');
    expect(res.body.error.message).toMatch(/root id 'skills' is reserved for a system root/);
    expect(fs.readFileSync(configPath(dir), 'utf8')).toBe(before);
  });

  it('PATCH carrying a legacy dir key ignores it — 200, nothing persisted', async () => {
    const res = await request(app()).patch('/config').send({ plansDir: '.claude4spec/roadmap', entitiesDir: 'pages' });
    expect(res.status).toBe(200);
    for (const k of DIR_KEYS) expect(k in res.body).toBe(false);
    const onDisk = JSON.parse(fs.readFileSync(configPath(dir), 'utf8')) as Record<string, unknown>;
    for (const k of DIR_KEYS) expect(k in onDisk).toBe(false);
  });

  it('PATCH roots strips unknown per-root fields before persisting', async () => {
    const res = await request(app())
      .patch('/config')
      .send({ roots: [{ id: 'pages', name: 'Pages', dir: 'pages', kind: 'pages', builtin: true, releasable: false, foo: 1 }] });
    expect(res.status).toBe(200);
    const onDisk = JSON.parse(fs.readFileSync(configPath(dir), 'utf8')) as Config;
    expect(onDisk.roots).toEqual([{ id: 'pages', name: 'Pages', dir: 'pages', kind: 'pages', builtin: true }]);
  });

  it('[ac:ac-wczytanie-config-json-ktorego-wpis-ro] PATCH roots with an entry without kind → 400 on `roots`, never completed from a default nor from the stored entry; config.json untouched', async () => {
    fs.writeFileSync(
      configPath(dir),
      JSON.stringify({ $schemaVersion: 5, name: 'test', roots: [{ id: 'pages', name: 'Pages', dir: 'pages', kind: 'pages', builtin: true }] }),
    );
    const before = fs.readFileSync(configPath(dir), 'utf8');
    const res = await request(app())
      .patch('/config')
      .send({ roots: [{ id: 'pages', name: 'Pages', dir: 'docs', builtin: true }] });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('VALIDATION');
    expect(res.body.error.details).toEqual({ field: 'roots' });
    expect(res.body.error.message).toMatch(/root 'pages' \(roots\[0\]\) has no kind/);
    expect(fs.readFileSync(configPath(dir), 'utf8')).toBe(before);
  });
});

/**
 * 2.1.169 (M01 `m01rootsval` pts 3, 5, 8–11) — the `roots[]` rules bound to
 * `kind` and to the project's capabilities, through the HTTP path: the router
 * hands the context's capability set and the saved roots to the field's rule.
 */
describe('PATCH /config — roots[] kind rules over HTTP (2.1.169)', () => {
  let dir: string;

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'c4s-cfg-kind-rules-'));
  });
  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const writeFile = (cfg: Record<string, unknown>) => {
    const file = configPath(dir);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify(cfg));
  };
  const app = (capabilities?: ProjectCapabilities) => {
    const router = configRouter({
      cwd: dir,
      skillRegistry: { isSelectable: () => true, unselectableReason: () => '' } as unknown as SkillRegistry,
      ...(capabilities ? { capabilities } : {}),
    });
    return express().use(express.json()).use(router);
  };
  const pagesBase = { id: 'pages', name: 'Pages', dir: 'pages', kind: 'pages', builtin: true };
  const code = (id: string, d: string) => ({ id, name: id, dir: d, kind: 'sources' });
  const codebaseItems = typeItemsOf(CODEBASE_PROJECT_TYPE);
  const codebase = () => projectCapabilitySet(codebaseItems);
  /** A codebase set with `multi-root` — several code roots are admitted (M61). */
  const codebaseMulti = () => projectCapabilitySet([...codebaseItems, 'multi-root']);

  it('[ac:ac-zapis-roots-w-ktorym-wpis-o-juz-zapis] a PATCH changing the kind of a saved id → 400 on `roots`; config.json untouched', async () => {
    const caps = projectCapabilitySet(['pages', 'sources', 'multi-root']);
    writeFile({ $schemaVersion: 5, name: 'demo', roots: [pagesBase, { id: 'docs', name: 'Docs', dir: 'docs', kind: 'pages', builtin: false }] });
    const before = fs.readFileSync(configPath(dir), 'utf8');
    const res = await request(app(caps)).patch('/config').send({ roots: [pagesBase, code('docs', 'docs')] });
    expect(res.status).toBe(400);
    expect(res.body.error.details).toEqual({ field: 'roots' });
    expect(res.body.error.message).toMatch(/root 'docs' cannot change its kind from 'pages' to 'sources'/);
    expect(fs.readFileSync(configPath(dir), 'utf8')).toBe(before);
  });

  it('[ac:ac-zapis-konfiguracji-z-wpisem-roots-kin] a PATCH with a `kind: sources` entry carrying builtin → 400 on `roots`', async () => {
    writeFile({ $schemaVersion: 5, name: 'demo', projectType: 'codebase', roots: [code('code', '.')] });
    const res = await request(app(codebase())).patch('/config').send({ roots: [{ ...code('code', '.'), builtin: false }] });
    expect(res.status).toBe(400);
    expect(res.body.error.details).toEqual({ field: 'roots' });
    expect(res.body.error.message).toMatch(/must not carry builtin/);
  });

  it('[ac:ac-zapis-roots-bez-zadnego-wpisu-kind-so] in a codebase project a PATCH with `roots: []` → 400 on `roots`', async () => {
    writeFile({ $schemaVersion: 5, name: 'demo', projectType: 'codebase', roots: [code('code', '.')] });
    const res = await request(app(codebase())).patch('/config').send({ roots: [] });
    expect(res.status).toBe(400);
    expect(res.body.error.details).toEqual({ field: 'roots' });
    expect(res.body.error.message).toMatch(/at least one root of kind 'sources'/);
  });

  // 2.2.8 (M01 `m01rootsval` pt 5): the general form of rule 5 — every type
  // subject whose root kind has the source config keeps at least one root.
  it('rule 5: in a type with `pages` and `sources` a PATCH with only the builtin `pages` root → 400 naming the subject "sources"', async () => {
    const caps = projectCapabilitySet(['pages', 'sources']);
    writeFile({ $schemaVersion: 5, name: 'demo', roots: [pagesBase, code('code', 'src')] });
    const before = fs.readFileSync(configPath(dir), 'utf8');
    const res = await request(app(caps)).patch('/config').send({ roots: [pagesBase] });
    expect(res.status).toBe(400);
    expect(res.body.error.details).toEqual({ field: 'roots' });
    expect(res.body.error.message).toMatch(/a project with the subject "sources" needs at least one root of kind 'sources'/);
    expect(fs.readFileSync(configPath(dir), 'utf8')).toBe(before);
  });

  it('rule 5: in a type with `pages` and `sources` a PATCH with only a `sources` root → 400 for the missing base root', async () => {
    const caps = projectCapabilitySet(['pages', 'sources']);
    writeFile({ $schemaVersion: 5, name: 'demo', roots: [pagesBase, code('code', 'src')] });
    const before = fs.readFileSync(configPath(dir), 'utf8');
    const res = await request(app(caps)).patch('/config').send({ roots: [code('code', 'src')] });
    expect(res.status).toBe(400);
    expect(res.body.error.details).toEqual({ field: 'roots' });
    expect(res.body.error.message).toMatch(/exactly one root must have builtin: true \(found 0\)/);
    expect(fs.readFileSync(configPath(dir), 'utf8')).toBe(before);
  });

  it('[ac:ac-zapis-roots-z-korzeniami-kodu-api-dir] in a codebase project a PATCH with code roots `api` and `frontend` → 200, written without builtin', async () => {
    writeFile({ $schemaVersion: 5, name: 'demo', projectType: 'codebase', roots: [code('code', '.')] });
    const res = await request(app(codebaseMulti()))
      .patch('/config')
      .send({ roots: [code('api', 'api'), code('frontend', 'frontend')] });
    expect(res.status).toBe(200);
    expect(res.body.roots).toEqual([code('api', 'api'), code('frontend', 'frontend')]);
    const onDisk = JSON.parse(fs.readFileSync(configPath(dir), 'utf8')) as { roots: unknown[] };
    expect(onDisk.roots).toEqual([code('api', 'api'), code('frontend', 'frontend')]);
  });

  it('[ac:ac-zapis-roots-z-korzeniem-kodu-na-dir-i] in a codebase project a PATCH with code roots on `.` and `api` → 400 overlap on `roots`', async () => {
    writeFile({ $schemaVersion: 5, name: 'demo', projectType: 'codebase', roots: [code('code', '.')] });
    const before = fs.readFileSync(configPath(dir), 'utf8');
    const res = await request(app(codebaseMulti())).patch('/config').send({ roots: [code('code', '.'), code('api', 'api')] });
    expect(res.status).toBe(400);
    expect(res.body.error.details).toEqual({ field: 'roots' });
    expect(res.body.error.message).toMatch(/overlaps/);
    expect(fs.readFileSync(configPath(dir), 'utf8')).toBe(before);
  });

  it('[ac:ac-zapis-roots-z-drugim-wpisem-w-projekc] without multi-root a second entry of the same kind → 400 on `roots`', async () => {
    writeFile({ $schemaVersion: 5, name: 'demo', roots: [pagesBase] });
    const res = await request(app(projectCapabilitySet(['pages'])))
      .patch('/config')
      .send({ roots: [pagesBase, { id: 'docs', name: 'Docs', dir: 'docs', kind: 'pages', builtin: false }] });
    expect(res.status).toBe(400);
    expect(res.body.error.details).toEqual({ field: 'roots' });
    expect(res.body.error.message).toMatch(/at most one root of each kind/);
  });

  // 2.2.20 (M01 `m01rootsval` pt 6): the ids of EVERY `code` kind are reserved,
  // read from the enum — also `plans` in a codebase project, whose type has no
  // subject `plans` and so no `plans` root.
  it('rule 6: in a codebase project (no subject `plans`) a PATCH with a root id `plans` → 400 reserved, config.json untouched', async () => {
    expect(codebaseMulti().has('plans')).toBe(false);
    writeFile({ $schemaVersion: 5, name: 'demo', projectType: 'codebase', roots: [code('code', 'src')] });
    const before = fs.readFileSync(configPath(dir), 'utf8');
    const res = await request(app(codebaseMulti()))
      .patch('/config')
      .send({ roots: [code('code', 'src'), code('plans', 'my-plans')] });
    expect(res.status).toBe(400);
    expect(res.body.error.details).toEqual({ field: 'roots' });
    expect(res.body.error.message).toMatch(/root id 'plans' is reserved for a system root/);
    expect(res.body.error.message).toMatch(/\bplans\b.*\bworkflow\b/);
    expect(fs.readFileSync(configPath(dir), 'utf8')).toBe(before);
  });

  it('rule 6: a codebase config.json with a root id `plans` fails to load', () => {
    writeFile({ $schemaVersion: 5, name: 'demo', projectType: 'codebase', roots: [code('plans', 'src')] });
    expect(() => readConfig(dir)).toThrow(/root id 'plans' is reserved for a system root/);
  });

  // 2.2.20 (M01 `m01rootsval` pt 3, `dklcl4nf`): the collision set carries the
  // fixed dir of EVERY `code` kind, read from the enum — also `.claude4spec/plans`
  // in a codebase project, which has no subject `plans` and so no `plans` root.
  for (const d of ['.claude4spec/plans', '.claude4spec/plans/x']) {
    it(`rule 3: in a codebase project (no subject \`plans\`) a PATCH with a root on \`${d}\` → 400 overlaps write-target 'plans'`, async () => {
      expect(codebase().has('plans')).toBe(false);
      writeFile({ $schemaVersion: 5, name: 'demo', projectType: 'codebase', roots: [code('code', 'src')] });
      const before = fs.readFileSync(configPath(dir), 'utf8');
      const res = await request(app(codebase())).patch('/config').send({ roots: [code('code', d)] });
      expect(res.status).toBe(400);
      expect(res.body.error.details).toEqual({ field: 'roots' });
      expect(res.body.error.message).toBe("config.json: 'code' overlaps write-target 'plans'");
      expect(fs.readFileSync(configPath(dir), 'utf8')).toBe(before);
    });
  }

  // 2.2.20 (M01 `m01rootsval` pt 3 and 6, `dklcl4nf`): `workflow` is a `code`
  // kind of the enum too — its id is reserved and its fixed dir
  // `.claude4spec/workflow` is in the collision set also in a project without
  // the subject `workflow` (a codebase project has no `workflow` root).
  it('rule 6: in a codebase project (no subject `workflow`) a PATCH with a root id `workflow` → 400 reserved, config.json untouched', async () => {
    expect(codebaseMulti().has('workflow')).toBe(false);
    writeFile({ $schemaVersion: 5, name: 'demo', projectType: 'codebase', roots: [code('code', 'src')] });
    const before = fs.readFileSync(configPath(dir), 'utf8');
    const res = await request(app(codebaseMulti()))
      .patch('/config')
      .send({ roots: [code('code', 'src'), code('workflow', 'my-workflow')] });
    expect(res.status).toBe(400);
    expect(res.body.error.details).toEqual({ field: 'roots' });
    expect(res.body.error.message).toMatch(/root id 'workflow' is reserved for a system root/);
    expect(fs.readFileSync(configPath(dir), 'utf8')).toBe(before);
  });

  it('rule 6: a codebase config.json with a root id `workflow` fails to load', () => {
    writeFile({ $schemaVersion: 5, name: 'demo', projectType: 'codebase', roots: [code('workflow', 'src')] });
    expect(() => readConfig(dir)).toThrow(/root id 'workflow' is reserved for a system root/);
  });

  for (const d of ['.claude4spec/workflow', '.claude4spec/workflow/x']) {
    it(`rule 3: in a codebase project (no subject \`workflow\`) a PATCH with a root on \`${d}\` → 400 overlaps write-target 'workflow'`, async () => {
      expect(codebase().has('workflow')).toBe(false);
      writeFile({ $schemaVersion: 5, name: 'demo', projectType: 'codebase', roots: [code('code', 'src')] });
      const before = fs.readFileSync(configPath(dir), 'utf8');
      const res = await request(app(codebase())).patch('/config').send({ roots: [code('code', d)] });
      expect(res.status).toBe(400);
      expect(res.body.error.details).toEqual({ field: 'roots' });
      expect(res.body.error.message).toBe("config.json: 'code' overlaps write-target 'workflow'");
      expect(fs.readFileSync(configPath(dir), 'utf8')).toBe(before);
    });
  }

  it('rule 3: in a codebase project code roots on `.notes` and `docs` save — neither overlaps a write-target', async () => {
    writeFile({ $schemaVersion: 5, name: 'demo', projectType: 'codebase', roots: [code('code', 'src')] });
    const res = await request(app(codebaseMulti()))
      .patch('/config')
      .send({ roots: [code('code', '.notes'), code('docs', 'docs')] });
    expect(res.status).toBe(200);
  });

  it('rule 6: `sources` and `pages` reserve no identifier — a codebase root with id `sources` saves', async () => {
    writeFile({ $schemaVersion: 5, name: 'demo', projectType: 'codebase', roots: [code('code', 'src')] });
    const res = await request(app(codebase())).patch('/config').send({ roots: [code('sources', 'src')] });
    expect(res.status).toBe(200);
    expect(res.body.roots).toEqual([code('sources', 'src')]);
  });

  it('[ac:ac-get-api-config-w-projekcie-typu-codeb] GET /config in a codebase project whose file holds no roots answers no `kind: pages` entry', async () => {
    writeFile({ $schemaVersion: 5, name: 'demo', projectType: 'codebase' });
    const res = await request(app(codebase())).get('/config');
    expect(res.status).toBe(200);
    expect((res.body.roots as { kind: string }[]).some((r) => r.kind === 'pages')).toBe(false);
  });

  it('[ac:ac-get-api-config-w-projekcie-typu-codeb] GET /config in a codebase project answers its `kind: sources` entries, without builtin', async () => {
    writeFile({ $schemaVersion: 5, name: 'demo', projectType: 'codebase', roots: [code('code', '.')] });
    const res = await request(app(codebase())).get('/config');
    expect(res.status).toBe(200);
    expect(res.body.roots).toEqual([code('code', '.')]);
  });
});

/**
 * 2.1.8 (u11) — the wire shapes of `GET`/`PATCH /config` and the onboarding /
 * settings criteria that live on them.
 */
describe('GET/PATCH /config — wire shapes and the onboarding/settings criteria', () => {
  let dir: string;
  let rebuilds: number;
  let welcomes: string[];

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'c4s-cfg-wire-'));
    rebuilds = 0;
    welcomes = [];
  });
  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const writeFile = (cfg: Record<string, unknown>) => {
    const file = configPath(dir);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify(cfg));
  };
  const onDisk = () => JSON.parse(fs.readFileSync(configPath(dir), 'utf8')) as Record<string, unknown>;
  const app = () => {
    const router = configRouter({
      cwd: dir,
      // `writingStyle: null` never consults the registry; a slug would.
      skillRegistry: { isSelectable: () => true, unselectableReason: () => '' } as unknown as SkillRegistry,
      onContextConfigChanged: () => {
        rebuilds++;
      },
      onOnboardingCompleted: (pagesDir) => {
        welcomes.push(pagesDir);
      },
    });
    return express().use(express.json()).use(router);
  };
  const base = { id: 'pages', name: 'Pages', dir: 'pages', kind: 'pages' as const, builtin: true };
  const adr = { id: 'adr', name: 'ADRs', dir: 'docs/adr', kind: 'pages' as const, builtin: false };

  it('[entity:app-config-response] GET /config carries the AppConfigResponse fields — and no system-root keys, no consistency, no per-plugin settings', async () => {
    writeFile({
      // 2.1.158 (M28): `git` is no key of the response — a legacy one in the
      // file reads as an unknown key.
      git: { syncPushOnRelease: true, syncPushOnPush: true },
      $schemaVersion: 4,
      name: 'demo',
      description: 'pitch',
      roots: [base, adr],
      entities: ['endpoint'],
      elementsMenu: [{ type: 'endpoint' }, { group: 'Data', icon: 'database', types: ['dto'] }, { type: 'ac', hidden: true }],
      consistency: { requireAcCoverage: 'warn' },
      // A legacy per-plugin namespace in the file is an unknown key: never echoed.
      plugins: { 'c4s-plugin-x': { flag: true } },
    });
    const res = await request(app()).get('/config');
    expect(res.status).toBe(200);
    const body = res.body as Record<string, unknown>;
    expect(body.name).toBe('demo');
    expect(body.description).toBe('pitch');
    expect(body.roots).toEqual([base, adr]);
    expect(body.configHash).toMatch(/^[0-9a-f]{64}$/);
    expect(body.writingStyle).toBeNull();
    expect(body.writingStyleUnavailable).toBeNull();
    expect(body.language).toBeNull();
    // 2.2.26: `entities` left the file — a leftover one is never echoed.
    expect('entities' in body).toBe(false);
    // 2.1.50: the optional ELEMENTS menu layout, as the file holds it.
    expect(body.elementsMenu).toEqual([
      { type: 'endpoint' },
      { group: 'Data', icon: 'database', types: ['dto'] },
      { type: 'ac', hidden: true },
    ]);
    expect(body.agent).toMatchObject({
      claudeUsePreset: false,
      conversationalLanguage: null,
      allowedPaths: [],
      disallowedPaths: [],
      disableDirectFilesystemAccess: true,
    });
    expect('pathScopeStrength' in body.agent).toBe(false);
    expect('hardSandboxRequired' in body.agent).toBe(false);
    expect(body.onboarding).toEqual({ completed: true });
    // 2.1.117: a v4 file with nothing left to move (`implementation.checks`) reads as v5;
    // 2.2.8: with nothing to move into `access` either, as v6 — and `access` is `{}`.
    expect(body.$schemaVersion).toBe(6);
    expect(body.access).toEqual({});
    // 2.1.55: `remoteProjectId` left the response with M25 (release push removed).
    // 2.1.142 (M24): so did `remoteApiUrl` — the remote address is not a project key.
    for (const k of ['plansDir', 'briefsDir', 'patchesDir', 'entitiesDir', 'releasesDir', 'consistency', 'plugins', 'remoteProjectId', 'remoteApiUrl', 'git']) {
      expect(k in body, k).toBe(false);
    }
  });

  it('[entity:patch-config-request] PATCH /config takes the PatchConfigRequest fields; system-root keys, response-only fields and per-plugin settings are dropped silently', async () => {
    writeFile({ $schemaVersion: 4, name: 'demo', roots: [base] });
    const res = await request(app())
      .patch('/config')
      .send({
        name: 'Renamed',
        description: 'short pitch',
        roots: [base, adr],
        [DISABLED_PLUGINS_KEY]: ['@c4s/plugin-x'],
        elementsMenu: [{ group: 'API', icon: 'globe', types: ['endpoint', 'dto'] }, { type: 'ac', hidden: true }],
        writingStyle: null,
        language: 'English',
        agent: { claudeUsePreset: true, conversationalLanguage: 'Polski', allowedPaths: ['/opt/x'], disallowedPaths: ['/opt/y'], disableDirectFilesystemAccess: false },
        // 2.2.26: the removed type whitelist is no field any more — dropped silently.
        entities: ['endpoint'],
        // 2.1.158 (M28): `git` is no field any more — dropped silently.
        git: { enabled: true, syncPushOnRelease: true, syncPushOnPush: true },
        onboardingCompleted: true,
        // Not writable here: fixed system roots, response-only fields, the removed per-plugin namespace,
        // and (2.1.55) the release-push `remoteProjectId` that left with M25.
        remoteProjectId: '11111111-2222-3333-4444-555555555555',
        plugins: { 'c4s-plugin-x': { flag: true } },
        plansDir: 'docs/plans',
        releasesDir: 'rel',
        configHash: 'x',
        writingStyleUnavailable: { reason: 'x' },
      });
    expect(res.status).toBe(200);
    const file = onDisk();
    expect(file).toMatchObject({
      name: 'Renamed',
      description: 'short pitch',
      roots: [base, adr],
      [DISABLED_PLUGINS_KEY]: ['@c4s/plugin-x'],
      elementsMenu: [{ group: 'API', icon: 'globe', types: ['endpoint', 'dto'] }, { type: 'ac', hidden: true }],
      writingStyle: null,
      language: 'English',
      agent: { claudeUsePreset: true, conversationalLanguage: 'Polski', allowedPaths: ['/opt/x'], disallowedPaths: ['/opt/y'], disableDirectFilesystemAccess: false },
      onboardingCompleted: true,
    });
    expect('git' in file).toBe(false);
    expect('git' in res.body).toBe(false);
    expect(res.body.elementsMenu).toEqual(file.elementsMenu);
    for (const k of ['plansDir', 'releasesDir', 'configHash', 'writingStyleUnavailable', 'plugins', 'remoteProjectId', 'entities']) expect(k in file, k).toBe(false);
    expect('plugins' in res.body).toBe(false);
    expect('remoteProjectId' in res.body).toBe(false);
    // A roots[] entry missing one of its fields (here `kind` and `builtin`) is refused.
    const partial = await request(app()).patch('/config').send({ roots: [{ id: 'pages', name: 'Pages', dir: 'pages' }] });
    expect(partial.status).toBe(400);
  });

  it('[section:m26plset] no plugin settings channel: a per-plugin value sent to PATCH is neither validated, written nor a context rebuild, and GET never carries one', async () => {
    writeFile({ $schemaVersion: 4, name: 'demo', roots: [base] });
    const res = await request(app())
      .patch('/config')
      .send({ plugins: { 'c4s-plugin-x': { flag: 'not-a-boolean', apiBase: 'https://x' } } });
    expect(res.status).toBe(200);
    expect(onDisk()).not.toHaveProperty('plugins');
    expect(rebuilds).toBe(0);
    const get = await request(app()).get('/config');
    expect('plugins' in get.body).toBe(false);
  });

  it('[ac:ac-odczyt-konfiguracji-po-swiezym-bootst] a read after a fresh bootstrap returns onboarding.completed === false', async () => {
    loadOrCreateConfig(dir);
    const res = await request(app()).get('/config');
    expect(res.status).toBe(200);
    expect(res.body.onboarding).toEqual({ completed: false });
  });

  it('[ac:ac-po-domknieciu-onboardingu-odczyt-konf] after onboarding closes, a read returns onboarding.completed === true', async () => {
    loadOrCreateConfig(dir);
    await request(app()).patch('/config').send({ onboardingCompleted: true }).expect(200);
    const res = await request(app()).get('/config');
    expect(res.body.onboarding).toEqual({ completed: true });
  });

  it('[ac:ac-projekt-sprzed-m16-ktorego-config-nie] a config file without onboardingCompleted reads as completed — no redirect to onboarding', async () => {
    writeFile({ $schemaVersion: 4, name: 'old', roots: [base] });
    const res = await request(app()).get('/config');
    expect(res.body.onboarding).toEqual({ completed: true });
    // The key is not written back by the read.
    expect('onboardingCompleted' in onDisk()).toBe(false);
  });

  it('[ac:ac-continue-z-waznym-formularzem-wysyla] the [Continue] body persists name, writingStyle, language, agent.conversationalLanguage, roots and onboardingCompleted in one write', async () => {
    loadOrCreateConfig(dir);
    const res = await request(app())
      .patch('/config')
      .send({
        name: 'My spec',
        writingStyle: null,
        language: 'English',
        agent: { conversationalLanguage: 'Polski' },
        roots: [{ ...base, dir: 'spec' }],
        onboardingCompleted: true,
      });
    expect(res.status).toBe(200);
    expect(onDisk()).toMatchObject({
      name: 'My spec',
      writingStyle: null,
      language: 'English',
      agent: { conversationalLanguage: 'Polski' },
      roots: [{ ...base, dir: 'spec' }],
      onboardingCompleted: true,
    });
    // The welcome step runs on the effective, post-write base root dir.
    expect(welcomes).toEqual(['spec']);
  });

  it('[ac:ac-continue-ze-zmienionym-dir-builtin-ro] a roots[] with only the builtin entry\'s dir swapped is persisted and rebuilds the ProjectContext; a body without roots does not', async () => {
    writeFile({ $schemaVersion: 4, name: 'demo', roots: [base, adr], onboardingCompleted: false });
    await request(app())
      .patch('/config')
      .send({ roots: [{ ...base, dir: 'spec' }, adr], onboardingCompleted: true })
      .expect(200);
    expect(onDisk().roots).toEqual([{ ...base, dir: 'spec' }, adr]);
    expect(rebuilds).toBe(1);

    await request(app()).patch('/config').send({ name: 'n', onboardingCompleted: true }).expect(200);
    expect(rebuilds).toBe(1);
  });

  it('[ac:ac-zmiana-pol-per-projekt-rebuildujacych-ko] PATCH of the plugin blacklist is written atomically and invalidates the ProjectContext — no process restart; a leftover `entities` stays in the file', async () => {
    writeFile({ $schemaVersion: 4, name: 'demo', entities: ['endpoint', 'dto'], onboardingCompleted: true });
    const res = await request(app()).patch('/config').send({ [DISABLED_PLUGINS_KEY]: ['@c4s/plugin-api-contracts'] });
    expect(res.status).toBe(200);
    // The whole file was rewritten in one piece: valid JSON, the other keys kept
    // (the leftover `entities` too, untouched), and no temp file left beside it.
    expect(onDisk()).toMatchObject({ name: 'demo', entities: ['endpoint', 'dto'], [DISABLED_PLUGINS_KEY]: ['@c4s/plugin-api-contracts'] });
    expect(fs.readdirSync(path.dirname(configPath(dir))).filter((f) => f.startsWith('config.json') && f !== 'config.json')).toEqual([]);
    // The plugin blacklist is a context-rebuild field: the context is invalidated,
    // rebuilt on the next request.
    expect(rebuilds).toBe(1);
    await request(app()).patch('/config').send({ [DISABLED_PLUGINS_KEY]: [] }).expect(200);
    expect(onDisk()[DISABLED_PLUGINS_KEY]).toEqual([]);
    expect(rebuilds).toBe(2);
  });

  it('[ac:ac-skip-nie-wysyla-roots-dir-builtin-roo] the [Skip] body leaves the base root at its bootstrap dir and identifier, with no rename recorded', async () => {
    loadOrCreateConfig(dir);
    await request(app()).patch('/config').send({ onboardingCompleted: true }).expect(200);
    expect(onDisk().roots).toEqual([base]);
    expect(fs.existsSync(path.join(dir, '.claude4spec', 'root-renames.json'))).toBe(false);
    expect(rebuilds).toBe(0);
  });

  it('[ac:ac-skip-otwiera-confirmmodal-a-po-potwie] the [Skip] body ({ onboardingCompleted: true } alone) leaves both languages null', async () => {
    loadOrCreateConfig(dir);
    const res = await request(app()).patch('/config').send({ onboardingCompleted: true });
    expect(res.status).toBe(200);
    expect(res.body.language).toBeNull();
    expect(res.body.agent.conversationalLanguage).toBeNull();
    expect(res.body.onboarding).toEqual({ completed: true });
  });

  it('[ac:ac-m26-sekcja-agent-settings-zawiera-d] PATCH { agent: { conversationalLanguage } } deep-merges — the other agent fields survive — and a language off the list is a 400 on that field', async () => {
    writeFile({
      $schemaVersion: 4,
      name: 'demo',
      roots: [base],
      agent: { claudeUsePreset: true, allowedPaths: ['/opt/a'], disallowedPaths: ['/opt/b'], disableDirectFilesystemAccess: false },
    });
    const res = await request(app()).patch('/config').send({ agent: { conversationalLanguage: 'Deutsch' } });
    expect(res.status).toBe(200);
    expect(onDisk().agent).toEqual({
      claudeUsePreset: true,
      allowedPaths: ['/opt/a'],
      disallowedPaths: ['/opt/b'],
      disableDirectFilesystemAccess: false,
      conversationalLanguage: 'Deutsch',
    });

    const bad = await request(app()).patch('/config').send({ agent: { conversationalLanguage: 'Klingon' } });
    expect(bad.status).toBe(400);
    expect(bad.body.error.code).toBe('VALIDATION');
    expect(bad.body.error.details.field).toMatch(/conversationalLanguage/);
    expect((onDisk().agent as Record<string, unknown>).conversationalLanguage).toBe('Deutsch');
  });

  it('[ac:ac-m26-sekcja-project-settings-zawiera-2] PATCH { language } persists a listed language or null; one off the list is a 400 on `language`', async () => {
    writeFile({ $schemaVersion: 4, name: 'demo', roots: [base] });
    await request(app()).patch('/config').send({ language: 'Français' }).expect(200);
    expect(onDisk().language).toBe('Français');
    await request(app()).patch('/config').send({ language: null }).expect(200);
    expect(onDisk().language).toBeNull();
    const bad = await request(app()).patch('/config').send({ language: 'Klingon' });
    expect(bad.status).toBe(400);
    expect(bad.body.error.details.field).toBe('language');
    expect(onDisk().language).toBeNull();
  });

  it('[ac:ac-textarea-allowed-disallowed-paths-sekcj] saving the parsed path list deep-merges onto agent: the array replaces, the other fields stay', async () => {
    writeFile({
      $schemaVersion: 4,
      name: 'demo',
      roots: [base],
      agent: { allowedPaths: ['/old'], disallowedPaths: ['/keep'], disableDirectFilesystemAccess: false },
    });
    const res = await request(app()).patch('/config').send({ agent: { allowedPaths: ['/a', '/b'] } });
    expect(res.status).toBe(200);
    expect(res.body.agent.allowedPaths).toEqual(['/a', '/b']);
    expect(res.body.agent.disallowedPaths).toEqual(['/keep']);
    expect(res.body.agent.disableDirectFilesystemAccess).toBe(false);
  });

  it('[ac:ac-pola-agent-allowedpaths-agent-disallowed] the path lists are additive — absent reads as [], no $schemaVersion bump, and [] keeps the agent in the implicit base', async () => {
    writeFile({ $schemaVersion: 4, name: 'demo', roots: [base] });
    const res = await request(app()).get('/config');
    expect(res.body.agent.allowedPaths).toEqual([]);
    expect(res.body.agent.disallowedPaths).toEqual([]);

    await request(app()).patch('/config').send({ agent: { allowedPaths: ['/opt/x'] } }).expect(200);
    // The path lists bump nothing: the write stamps the version the file reads at —
    // 5 since 2.1.117, a v4 file without `implementation.checks` being v5-shaped;
    // 6 since 2.2.8, nothing to move into `access` either.
    expect(onDisk().$schemaVersion).toBe(6);

    // Empty lists: nothing beyond the implicit base (cwd + page roots, none outside cwd here),
    // and nothing denied but the always-excluded system roots.
    const scope = resolveAgentPathScope({ cwd: dir, roots: new RootRegistry([base]).list(), allowedPaths: [], disallowedPaths: [] });
    expect(scope.allowedPaths).toEqual([]);
    expect(scope.disallowedPaths.every((p) => p.startsWith(path.join(dir, '.claude4spec')))).toBe(true);
  });
});

/**
 * D4 (2.1.8): overlap is computed on NAMESPACES of each user root vs the other
 * user roots, the 5 system roots and `.claude4spec/plugins`. Only a PATCH that
 * carries `roots` can introduce an overlap, so only such a PATCH is judged.
 */
describe('PATCH /config — D4 root namespace overlap (2.1.8)', () => {
  let dir: string;

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'c4s-cfg-d4-'));
    const file = configPath(dir);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify({ $schemaVersion: 4, name: 'test' }));
  });
  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const app = () => {
    const router = configRouter({ cwd: dir, skillRegistry: {} as unknown as SkillRegistry });
    return express().use(express.json()).use(router);
  };
  const base = { id: 'pages', name: 'Pages', dir: 'pages', kind: 'pages' as const, builtin: true };

  it('rejects a root moved onto a system root dir', async () => {
    const res = await request(app())
      .patch('/config')
      .send({ roots: [base, { id: 'rel', name: 'Rel', dir: '.claude4spec/releases', kind: 'pages', builtin: false }] });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('VALIDATION');
    expect(res.body.error.message).toBe("config.json: 'rel' overlaps write-target 'releases'");
  });

  it('rejects a root under a system root dir', async () => {
    const res = await request(app())
      .patch('/config')
      .send({ roots: [base, { id: 'x', name: 'X', dir: '.claude4spec/plans/x', kind: 'pages', builtin: false }] });
    expect(res.status).toBe(400);
    expect(res.body.error.message).toMatch(/overlaps write-target 'plans'/);
  });

  it('rejects a root moved onto the reserved .claude4spec/plugins target', async () => {
    const res = await request(app())
      .patch('/config')
      .send({ roots: [base, { id: 'gen', name: 'Gen', dir: '.claude4spec/plugins', kind: 'pages', builtin: false }] });
    expect(res.status).toBe(400);
    expect(res.body.error.message).toMatch(/overlaps write-target/);
  });

  it('rejects two user roots on overlapping dirs', async () => {
    const res = await request(app())
      .patch('/config')
      .send({ roots: [base, { id: 'sub', name: 'Sub', dir: 'pages/sub', kind: 'pages', builtin: false }] });
    expect(res.status).toBe(400);
    expect(res.body.error.message).toMatch(/overlaps write-target/);
  });

  it('accepts a base root at "."', async () => {
    const res = await request(app()).patch('/config').send({ roots: [{ ...base, dir: '.' }] });
    expect(res.status).toBe(200);
    expect((res.body as Config).roots[0]!.dir).toBe('.');
  });

  it('leaves an unrelated PATCH alone even when the stored config already overlaps', async () => {
    fs.writeFileSync(
      configPath(dir),
      JSON.stringify({
        $schemaVersion: 4,
        name: 'test',
        roots: [base, { id: 'ent', name: 'Ent', dir: '.claude4spec/entities', kind: 'pages', builtin: false }],
      }),
    );
    // An already-broken project must stay repairable: only a PATCH that carries
    // roots is judged, so closing the onboarding wizard still works.
    const res = await request(app()).patch('/config').send({ onboardingCompleted: true });
    expect(res.status).toBe(200);
  });
});


/**
 * 2.1.50 (M13 `o4ju2d7m`) — `elementsMenu` on SAVE: the shape rule (1) and the
 * save rules (2–5) reject the whole PATCH with a 400 pinned to `elementsMenu`,
 * and nothing is written; a slug outside the pool is saved (rule 6); a save
 * replaces the list wholesale and does not rebuild the project context.
 */
describe('PATCH /config — elementsMenu save rules (2.1.50)', () => {
  let dir: string;
  let rebuilds: number;

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'c4s-cfg-menu-'));
    rebuilds = 0;
    const file = configPath(dir);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify({ $schemaVersion: 4, name: 'X' }));
  });
  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const app = () => {
    const router = configRouter({
      cwd: dir,
      skillRegistry: {} as unknown as SkillRegistry,
      onContextConfigChanged: () => {
        rebuilds++;
      },
    });
    return express().use(express.json()).use(router);
  };
  const onDisk = () => JSON.parse(fs.readFileSync(configPath(dir), 'utf8')) as Record<string, unknown>;
  const save = (elementsMenu: unknown) => request(app()).patch('/config').send({ name: 'Y', elementsMenu });
  /** A rejected save: 400 VALIDATION pinned to `elementsMenu`, and nothing of the body persisted. */
  const expectRejected = (res: Awaited<ReturnType<typeof save>>, message: RegExp) => {
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('VALIDATION');
    expect(res.body.error.details).toEqual({ field: 'elementsMenu' });
    expect(res.body.error.message).toMatch(message);
    expect(onDisk()).toEqual({ $schemaVersion: 4, name: 'X' });
  };

  it('[ac:ac-blad-odrzucenia-zapisu-elementsmenu-j] a rejected elementsMenu save carries an error pinned to the elementsMenu field', async () => {
    const res = await save([{ group: 'API', types: [] }]);
    expect(res.status).toBe(400);
    expect(res.body.error).toMatchObject({ code: 'VALIDATION', details: { field: 'elementsMenu' } });
    expect(res.body.error.message).toMatch(/^elementsMenu/);
    // Every other refusal of the key is pinned the same way — the shape rule included.
    for (const bad of ['endpoint', [{ icon: 'folder' }], [{ group: ' ', types: ['ac'] }], [{ type: 'ac' }, { type: 'ac' }]]) {
      const r = await save(bad);
      expect(r.status, JSON.stringify(bad)).toBe(400);
      expect(r.body.error.details, JSON.stringify(bad)).toEqual({ field: 'elementsMenu' });
    }
    expect(onDisk()).toEqual({ $schemaVersion: 4, name: 'X' });
  });

  it('[ac:ac-zapis-dwoch-grup-menu-elements-o-tej] a save with two ELEMENTS groups of the same label is rejected — case-insensitively', async () => {
    expectRejected(
      await save([{ group: 'API', types: ['endpoint'] }, { group: 'API', types: ['dto'] }]),
      /group label "API" is already used/,
    );
    expectRejected(
      await save([{ group: 'Data', types: ['endpoint'] }, { group: ' data ', types: ['dto'] }]),
      /group label "data" is already used/,
    );
  });

  it('[ac:ac-zapis-elementsmenu-z-typem-obecnym-w] a save with a type present twice in the menu is rejected — type entries, hidden ones and group members counted together', async () => {
    expectRejected(await save([{ type: 'endpoint' }, { type: 'endpoint' }]), /type "endpoint" appears more than once/);
    expectRejected(
      await save([{ type: 'dto', hidden: true }, { group: 'API', types: ['endpoint', 'dto'] }]),
      /type "dto" appears more than once/,
    );
    expectRejected(
      await save([{ group: 'A', types: ['ac'] }, { group: 'B', types: ['ac'] }]),
      /type "ac" appears more than once/,
    );
    expectRejected(await save([{ group: 'A', types: ['ac', 'ac'] }]), /type "ac" appears more than once/);
  });

  it('[ac:ac-zapis-grupy-menu-elements-bez-typow-j] a save of an ELEMENTS group without types is rejected', async () => {
    expectRejected(await save([{ group: 'Empty', types: [] }]), /group "Empty" must contain at least one type/);
  });

  it('[ac:ac-zapis-grupy-menu-elements-z-pusta-ety] a save of an ELEMENTS group with an empty label is rejected — blank after trimming included', async () => {
    expectRejected(await save([{ group: '', types: ['endpoint'] }]), /a group label must not be empty/);
    expectRejected(await save([{ group: '   ', types: ['endpoint'] }]), /a group label must not be empty/);
  });

  it('[ac:ac-zapis-wpisu-grupy-menu-elements-z-pol] a save of an ELEMENTS group entry carrying a hidden field is rejected', async () => {
    expectRejected(
      await save([{ group: 'API', types: ['endpoint'], hidden: true }]),
      /elementsMenu\[0\]\.hidden is allowed only on a type entry/,
    );
  });

  it('[section:o4ju2d7m] a valid layout is saved whole — unknown slugs included — replaces the previous list and rebuilds nothing', async () => {
    const first = [{ group: 'API', icon: 'globe', types: ['endpoint', 'not-installed'] }, { type: 'ac', hidden: true }];
    const res = await save(first);
    expect(res.status).toBe(200);
    expect(res.body.elementsMenu).toEqual(first);
    expect(onDisk().elementsMenu).toEqual(first);
    // Last save wins: the list is replaced, not merged.
    const second = [{ type: 'dto' }];
    const res2 = await save(second);
    expect(res2.status).toBe(200);
    expect(onDisk().elementsMenu).toEqual(second);
    expect((await request(app()).get('/config')).body.elementsMenu).toEqual(second);
    expect(rebuilds).toBe(0);
  });

  it('[ac:ac-reset-to-default-order-usuwa-klucz-el] the #sidebar-menu card\'s save after Reset to default order (elementsMenu: null) removes the elementsMenu key from the file', async () => {
    const layout = [{ group: 'API', icon: 'globe', types: ['endpoint'] }, { type: 'ac', hidden: true }];
    expect((await request(app()).patch('/config').send({ elementsMenu: layout })).status).toBe(200);
    expect(onDisk().elementsMenu).toEqual(layout);

    // The card sends the reset as `null` — no type check, no save rule, the key goes.
    const res = await request(app()).patch('/config').send({ elementsMenu: null });
    expect(res.status).toBe(200);
    expect('elementsMenu' in res.body).toBe(false);
    expect('elementsMenu' in onDisk()).toBe(false);
    // Only the key goes — the rest of the file stays (the write stamps v6, 2.2.8).
    expect(onDisk()).toMatchObject({ $schemaVersion: 6, name: 'X' });
    expect('elementsMenu' in (await request(app()).get('/config')).body).toBe(false);
    expect(rebuilds).toBe(0);
  });

  it('[ac:ac-przy-dwoch-zapisach-karty-entities-pl] after two saves of the #sidebar-menu card the file carries the elementsMenu layout of the last one', async () => {
    // Two editors (two tabs) each save the whole menu, as the card does; the
    // second was opened before the first saved and knows nothing of its group.
    const fromTabA = [{ group: 'API', types: ['endpoint', 'dto'] }, { type: 'ac' }];
    const fromTabB = [{ type: 'ac' }, { type: 'dto', hidden: true }, { type: 'endpoint' }];
    expect((await request(app()).patch('/config').send({ elementsMenu: fromTabA })).status).toBe(200);
    expect((await request(app()).patch('/config').send({ elementsMenu: fromTabB })).status).toBe(200);
    // The last save wins whole — nothing of the first is merged in.
    expect(onDisk().elementsMenu).toEqual(fromTabB);
    expect((await request(app()).get('/config')).body.elementsMenu).toEqual(fromTabB);
  });
});

/**
 * 0.2.57 — `GET /writing-styles`, which had no test at all until the style it
 * serves moved out of the host.
 *
 * The whole point of the route here is the `source` field: it is the only place
 * a user can see WHERE a style comes from, and after this release the reference
 * style comes from an envelope rather than from the in-package root. Driven through
 * the real loader against the real `plugins/` tree — a stubbed registry would
 * assert that the route copies a field, which was never in doubt.
 */
describe('GET /writing-styles — where a style comes from (0.2.57)', () => {
  const STYLE = 'layered-vertical-slices';
  let dir: string;
  let skillRegistry: SkillRegistry;

  beforeEach(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'c4s-writing-styles-'));
    const file = configPath(dir);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify({ $schemaVersion: 3, writingStyle: STYLE }));

    const { PluginRegistryImpl } = await import('../core/plugin-host/registry.js');
    const { loadBuiltinEnvelopes } = await import('../core/plugin-host/loader.js');
    const { SkillRegistry } = await import('../services/skill-registry.js');
    const plugins = new PluginRegistryImpl();
    await loadBuiltinEnvelopes(plugins);
    skillRegistry = SkillRegistry.load();
    for (const skill of plugins.listSkills()) skillRegistry.addPluginSkill(skill);
  });
  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const app = () => express().use(express.json()).use(configRouter({ cwd: dir, skillRegistry }));

  it('[ac:ac-styl-layered-vertical-slices-wraca-z] reports the reference style as source "plugin"', async () => {
    const res = await request(app()).get('/writing-styles');
    expect(res.status).toBe(200);
    const entry = (res.body.available as Array<{ slug: string; source: string }>).find(
      (s) => s.slug === STYLE,
    );
    expect(entry, `${STYLE} is not selectable at all`).toBeDefined();
    expect(entry!.source).toBe('plugin');
  });

  /**
   * 0.2.57 emptied the in-package root of styles and this assertion said so; 0.2.66
   * deleted the root and the `'bundled'` class outright, so the claim is no longer
   * "nothing lives there" but "there are two sources a style can have". Asserted as
   * a CLOSED SET rather than as the absence of one literal: what the DTO promises
   * its consumers is that `source` is one of exactly two values, and a third
   * appearing is the regression, whatever it is called.
   */
  it('serves every style with a source from the registry\'s set — the bundled class is gone', async () => {
    // 2.1.9: the set is the registry's `SkillSource` (project-rooted and
    // project-exposed joined it); 2.2.43: `user` left it with the `.claude/skills`
    // roots. The all-sources rig is writing-styles.route.test.ts.
    const { SKILL_SOURCES } = await import('../../shared/writing-styles.js');
    expect([...SKILL_SOURCES].sort()).toEqual(['host', 'plugin', 'project-exposed', 'project-rooted']);
    const res = await request(app()).get('/writing-styles');
    const sources = (res.body.available as Array<{ source: string }>).map((s) => s.source);
    expect(sources.length).toBeGreaterThan(0);
    expect([...new Set(sources)].filter((x) => !(SKILL_SOURCES as readonly string[]).includes(x))).toEqual([]);
    expect(sources).not.toContain('bundled');
    expect(sources).not.toContain('user');
    expect(res.body.active).toBe(STYLE);
  });
});

/**
 * 2.1.90 — M26 `ournm78e`, dto `app-config-response`: a key whose declarant requires
 * no capability, the server-computed `configHash` and the file version `$schemaVersion`
 * are in the GET/PATCH /config answer in EVERY project type; the capability-dependent
 * keys (`writingStyle`, `language` — both `pages`) are optional and absent
 * where the project lacks the capability. 2.1.169 (M01 `kt5gesnm`): `roots` needs
 * no capability — it is answered in every type, with only the kinds the type
 * admits (a codebase: no `kind: pages` entry).
 */
describe('GET/PATCH /config — the identity fields in every project type (2.1.90, M26 ournm78e)', () => {
  let dir: string;
  let cwd: string;
  let codebaseCaps: ProjectCapabilities;
  const base = { id: 'pages', name: 'Pages', dir: 'pages', kind: 'pages' as const, builtin: true };
  const PAGES_GATED = ['writingStyle', 'writingStyleUnavailable', 'language'] as const;

  const appFor = (capabilities: ProjectCapabilities) =>
    express()
      .use(express.json())
      .use(
        configRouter({
          cwd,
          skillRegistry: { isSelectable: () => true, unselectableReason: () => '' } as unknown as SkillRegistry,
          capabilities,
        }),
      );

  beforeEach(() => {
    dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'c4s-cfg-identity-')));
    cwd = path.join(dir, 'shop-backend');
    fs.mkdirSync(path.join(cwd, 'src'), { recursive: true });
    // A real Codebase activation: the file the server reads is the one it bootstrapped.
    const registry = new WorkspaceRegistry(dir);
    const ws = registry.selectOrCreate({ name: 'default' });
    const result = activateProjectDir(registry, ws, cwd, { inputType: 'codebase' });
    expect(result.type.entry.slug).toBe(CODEBASE_PROJECT_TYPE.slug);
    codebaseCaps = result.type.capabilities;
  });
  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('[ac:ac-get-api-config-w-projekcie-typu-codeb] GET /config in a Codebase project returns `name`, `$schemaVersion` and `configHash`', async () => {
    expect(codebaseCaps.has('pages')).toBe(false);
    const res = await request(appFor(codebaseCaps)).get('/config');
    expect(res.status).toBe(200);
    const raw = JSON.parse(fs.readFileSync(configPath(cwd), 'utf8')) as { name: string; $schemaVersion: number };
    expect(res.body.name).toBe(raw.name);
    expect(typeof res.body.name).toBe('string');
    expect(res.body.$schemaVersion).toBe(6);
    // 2.2.8 (dto `app-config-response`): `access` is answered in a Codebase project too.
    expect(res.body.access).toEqual({});
    expect(res.body.configHash).toMatch(/^[0-9a-f]{64}$/);
    expect(res.body.configHash).toBe(configHash(cwd));
    // 2.1.169: `roots` is answered, and never with the loader's default base root.
    expect(Array.isArray(res.body.roots)).toBe(true);
    expect((res.body.roots as { kind: string }[]).some((r) => r.kind === 'pages')).toBe(false);
  });

  it('[entity:get-api-config] [entity:app-config-response] GET /config answers 200 with the required AppConfigResponse fields in every project type; the `pages`-gated ones only with `pages`', async () => {
    const codebase = await request(appFor(codebaseCaps)).get('/config');
    expect(codebase.status).toBe(200);
    for (const k of APP_CONFIG_RESPONSE_REQUIRED) expect(k in codebase.body, k).toBe(true);
    expect(codebase.body.onboarding).toEqual({ completed: expect.any(Boolean) });
    for (const k of PAGES_GATED) expect(k in codebase.body, k).toBe(false);
    expect((codebase.body.roots as { kind: string }[]).every((r) => r.kind === 'sources')).toBe(true);

    // The same router over a Spec project (`pages` present) answers the gated keys too.
    fs.writeFileSync(
      configPath(cwd),
      JSON.stringify(
        // `elementsMenu` is answered as the file holds it — absent ⇒ omitted — so the file carries it.
        { $schemaVersion: 4, name: 'demo', roots: [base], elementsMenu: [{ type: 'endpoint' }] },
        null,
        2,
      ) + '\n',
    );
    const spec = await request(appFor(projectCapabilitySet(typeItemsOf(SPEC_PROJECT_TYPE)))).get('/config');
    expect(spec.status).toBe(200);
    for (const k of APP_CONFIG_RESPONSE_REQUIRED) expect(k in spec.body, k).toBe(true);
    for (const k of PAGES_GATED) expect(k in spec.body, k).toBe(true);
    expect(spec.body.roots).toEqual([base]);
    // Every DTO field is answered in a Spec project, which has every capability they need.
    for (const k of APP_CONFIG_RESPONSE_FIELDS) expect(k in spec.body, k).toBe(true);
  });

  it('[section:o4ju2d7m] [entity:app-config-response] GET /config answers the plugin blacklist in every project type — absent in the file ⇒ [] — and a PATCH of it is read back', async () => {
    // Codebase project, key absent in the bootstrapped file.
    const codebase = await request(appFor(codebaseCaps)).get('/config');
    expect(codebase.status).toBe(200);
    expect(codebase.body[DISABLED_PLUGINS_KEY]).toEqual([]);

    // A `skill`-type project, key absent too.
    const skillCaps = projectCapabilitySet(typeItemsOf(SKILL_PROJECT_TYPE));
    const skill = await request(appFor(skillCaps)).get('/config');
    expect(skill.status).toBe(200);
    expect(skill.body[DISABLED_PLUGINS_KEY]).toEqual([]);

    // The PATCH answer and the next GET carry the saved list as saved.
    const saved = ['@c4s/plugin-api-contracts', 'not-in-the-pool'];
    const patched = await request(appFor(skillCaps)).patch('/config').send({ [DISABLED_PLUGINS_KEY]: saved });
    expect(patched.status).toBe(200);
    expect(patched.body[DISABLED_PLUGINS_KEY]).toEqual(saved);
    const again = await request(appFor(skillCaps)).get('/config');
    expect(again.body[DISABLED_PLUGINS_KEY]).toEqual(saved);
    const fromCodebase = await request(appFor(codebaseCaps)).get('/config');
    expect(fromCodebase.body[DISABLED_PLUGINS_KEY]).toEqual(saved);
  });

  it('[entity:patch-api-config] [entity:app-config-response] PATCH /config in a Codebase project answers 200 with the required fields and without the `pages`-gated ones', async () => {
    // The bootstrapped Codebase file may already carry `language` (as `null`): what the
    // write must leave is the file's own value, not an absent key (M26 `ournm78e`).
    const before = JSON.parse(fs.readFileSync(configPath(cwd), 'utf8')) as Record<string, unknown>;
    const res = await request(appFor(codebaseCaps)).patch('/config').send({ name: 'renamed', language: 'English' });
    expect(res.status).toBe(200);
    for (const k of APP_CONFIG_RESPONSE_REQUIRED) expect(k in res.body, k).toBe(true);
    expect(res.body.name).toBe('renamed');
    expect(res.body.$schemaVersion).toBe(6);
    // The token is the post-write file's hash.
    expect(res.body.configHash).toBe(configHash(cwd));
    // `language` is not an active key here: skipped on write without an error, its
    // value in the file untouched, and absent in the answer.
    for (const k of PAGES_GATED) expect(k in res.body, k).toBe(false);
    const onDisk = JSON.parse(fs.readFileSync(configPath(cwd), 'utf8')) as Record<string, unknown>;
    expect(onDisk.name).toBe('renamed');
    expect('language' in onDisk).toBe('language' in before);
    expect(onDisk.language).toEqual(before.language);
    expect(onDisk.language).not.toBe('English');
  });
});

// 2.2.8 (M77 `m5rt1n64`, brief §2.2): `access` through PATCH /config — the
// rule refuses with 400, a no-op entry saves with a warning.
describe('PATCH /config — the `access` key (2.2.8, M77)', () => {
  let dir: string;

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'c4s-cfg-access-'));
    const file = configPath(dir);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify({ $schemaVersion: 5, name: 'X', projectType: 'spec' }));
  });
  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const app = () =>
    express()
      .use(express.json())
      .use(
        configRouter({
          cwd: dir,
          skillRegistry: { isSelectable: () => true, unselectableReason: () => '' } as unknown as SkillRegistry,
          capabilities: projectCapabilitySet(typeItemsOf(SPEC_PROJECT_TYPE)),
          projectId: 'me',
        }),
      );
  const onDisk = () => JSON.parse(fs.readFileSync(configPath(dir), 'utf8')) as Record<string, unknown>;

  it.each([
    ['an entry keyed by the own id', { me: { allow: ['skills:read'] } }, /own id/],
    ['a `none` cell in allow', { peer: { allow: ['pages:write'] } }, /none/],
    ['an unknown subject', { peer: { allow: ['gizmos:read'] } }, /unknown subject/],
    ['an unknown action', { peer: { allow: ['skills:fetch'] } }, /unknown action/],
    ['a host subject cell', { peer: { deny: ['host:read'] } }, /host subject/],
    ['an unknown context type in the attachment map', { peer: { allow: { 'skills:read': ['nope'] } } }, /unknown context type/],
  ])('[ac:2.7-03] %s gives 400 and writes nothing', async (_label, access, message) => {
    const before = fs.readFileSync(configPath(dir), 'utf8');
    const res = await request(app()).patch('/config').send({ access });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('VALIDATION');
    expect(res.body.error.details.field).toBe('access');
    expect(res.body.error.message).toMatch(message);
    expect(fs.readFileSync(configPath(dir), 'utf8')).toBe(before);
  });

  it('[ac:2.7-04] `allow` of an effectively open cell saves with a warning, and access is unchanged', async () => {
    const res = await request(app())
      .patch('/config')
      .send({ access: { peer: { allow: ['consultations:dispatch', 'skills:read'] } } });
    expect(res.status).toBe(200);
    expect(res.body.warnings).toEqual([expect.stringMatching(/access\.peer\.allow: "consultations:dispatch"/)]);
    expect(onDisk().access).toEqual({ peer: { allow: ['consultations:dispatch', 'skills:read'] } });
  });

  it('[ac:2.7-04] `deny` of an effectively pick cell saves with a warning; a `"*"` deny makes an open cell pick', async () => {
    const noop = await request(app()).patch('/config').send({ access: { peer: { deny: ['skills:read'] } } });
    expect(noop.status).toBe(200);
    expect(noop.body.warnings).toEqual([expect.stringMatching(/access\.peer\.deny: "skills:read"/)]);
    const star = await request(app())
      .patch('/config')
      // `deny: []` — the entry merges deeply, so the stored no-op `deny` is replaced whole.
      .send({ access: { '*': { deny: ['consultations:dispatch'] }, peer: { allow: ['consultations:dispatch'], deny: [] } } });
    expect(star.status).toBe(200);
    expect(star.body.warnings).toBeUndefined();
  });

  // 2.2.8 (M26 `hozcm4w5`, DTO `patch-config-request`): `access` is a merge patch.
  it('[ac:2.7-01] a new target goes last; changing an existing one does not move it', async () => {
    await request(app()).patch('/config').send({ access: { b: { allow: ['skills:read'] }, a: { allow: ['skills:read'] } } });
    const res = await request(app()).patch('/config').send({ access: { c: { allow: ['skills:read'] } } });
    expect(res.status).toBe(200);
    expect(Object.keys(onDisk().access as object)).toEqual(['b', 'a', 'c']);
    await request(app()).patch('/config').send({ access: { b: { deny: ['consultations:dispatch'] } } });
    expect(Object.keys(onDisk().access as object)).toEqual(['b', 'a', 'c']);
    // The entry merges deeply: `allow` stays beside the new `deny`.
    expect((onDisk().access as Record<string, unknown>).b).toEqual({
      allow: ['skills:read'],
      deny: ['consultations:dispatch'],
    });
  });

  it('[ac:2.7-02] null deletes one target; an entry for one target leaves the others unchanged', async () => {
    await request(app())
      .patch('/config')
      .send({
        access: {
          a: { allow: ['skills:read'] },
          b: { allow: ['skills:read'], deny: ['consultations:dispatch'] },
          c: { deny: ['workflow:dispatch'] },
        },
      });
    const del = await request(app()).patch('/config').send({ access: { b: null } });
    expect(del.status).toBe(200);
    expect(onDisk().access).toEqual({ a: { allow: ['skills:read'] }, c: { deny: ['workflow:dispatch'] } });
    // `allow` is replaced whole; the other targets are untouched.
    const one = await request(app()).patch('/config').send({ access: { a: { allow: [] } } });
    expect(one.status).toBe(200);
    expect(onDisk().access).toEqual({ a: { allow: [] }, c: { deny: ['workflow:dispatch'] } });
    expect(Object.keys(onDisk().access as object)).toEqual(['a', 'c']);
  });

  it('a null for an absent target and a null under the own id change nothing and are no error', async () => {
    await request(app()).patch('/config').send({ access: { a: { allow: ['skills:read'] } } });
    const res = await request(app()).patch('/config').send({ access: { ghost: null, me: null } });
    expect(res.status).toBe(200);
    expect(onDisk().access).toEqual({ a: { allow: ['skills:read'] } });
  });

  it('nullable keys keep null beside an access write', async () => {
    const res = await request(app())
      .patch('/config')
      .send({ writingStyle: null, language: null, access: { a: { allow: ['skills:read'] } } });
    expect(res.status).toBe(200);
    const file = onDisk();
    expect(file).toHaveProperty('writingStyle', null);
    expect(file).toHaveProperty('language', null);
    expect(file.access).toEqual({ a: { allow: ['skills:read'] } });
  });

  it('wildcards, an attachment map over the registry and a target outside the workspace are accepted and kept in order', async () => {
    const get = await request(app()).get('/config');
    const contextType = (get.body.contextTypes as string[])[0]!;
    const access = {
      'not-in-workspace': { allow: { 'skills:read': [contextType] } },
      other: { allow: { 'skills:*': '*' } },
      third: { deny: ['*:dispatch'] },
    };
    const res = await request(app()).patch('/config').send({ access });
    expect(res.status).toBe(200);
    expect(Object.keys(onDisk().access as object)).toEqual(['not-in-workspace', 'other', 'third']);
    expect(onDisk().access).toEqual(access);
  });

  // 2.2.8 (dto `app-config-response`): `access` is answered in every read — `{}`
  // when the file has none, else as the file holds it, in append order.
  it('[entity:app-config-response] GET and PATCH /config answer `access` — `{}` by default, then in append order', async () => {
    const empty = await request(app()).get('/config');
    expect(empty.status).toBe(200);
    expect(empty.body.access).toEqual({});
    const patched = await request(app())
      .patch('/config')
      .send({ access: { b: { allow: ['skills:read'] }, a: { deny: ['consultations:dispatch'] } } });
    expect(patched.status).toBe(200);
    expect(Object.keys(patched.body.access as object)).toEqual(['b', 'a']);
    const read = await request(app()).get('/config');
    expect(read.body.access).toEqual({ b: { allow: ['skills:read'] }, a: { deny: ['consultations:dispatch'] } });
    expect(Object.keys(read.body.access as object)).toEqual(['b', 'a']);
  });

  it('[ac:2.7-05] an entry for an id outside the workspace stays in the file after the save, GET answers it, and its status reads `not-in-workspace`', async () => {
    // 2.2.41: a cell the stored `spec` type admits toward others (`skills:read` is `pick`);
    // `releases:read` / `patches:write` are `none` outside a codebase type and the rule
    // refuses them with 400 (`[ac:2.7-03]`), which is not what this criterion checks.
    const entry = { allow: ['skills:read'] };
    const res = await request(app()).patch('/config').send({ access: { 'gone-project': entry } });
    expect(res.status).toBe(200);
    expect(onDisk().access).toEqual({ 'gone-project': entry });
    // Another save leaves the dangling entry where it is.
    await request(app()).patch('/config').send({ name: 'Y' });
    expect(onDisk().access).toEqual({ 'gone-project': entry });
    const get = await request(app()).get('/config');
    expect(get.status).toBe(200);
    expect(get.body.access).toEqual({ 'gone-project': entry });
    // The status is computed on read, first in the M64 chain.
    const status = accessEntryStatus('gone-project', {
      workspaceProjects: [{ id: 'me', projectType: 'spec' }],
      states: new Map([['me', 'ready' as const]]),
      capabilitiesOfCopy: () => projectCapabilitySet(typeItemsOf(SPEC_PROJECT_TYPE)),
      subject: 'pages',
    });
    expect(status).toBe('not-in-workspace');
  });
});
