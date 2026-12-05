import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import request from 'supertest';
import { configHash, configPath, loadOrCreateConfig, type Config } from '../config.js';
import { resolveAgentPathScope } from '../services/agent-path-scope.js';
import { RootRegistry } from '../roots/registry.js';
import { configRouter } from './config.js';
import type { SkillRegistry } from '../services/skill-registry.js';
import { WorkspaceRegistry } from '../workspace/registry.js';
import { activateProjectDir } from '../workspace/bootstrap.js';
import { CODEBASE_PROJECT_TYPE, SPEC_PROJECT_TYPE } from '../project-types/entries.js';
import { projectCapabilitySet, type ProjectCapabilities } from '../project-types/capabilities.js';
import { APP_CONFIG_RESPONSE_FIELDS, APP_CONFIG_RESPONSE_REQUIRED } from '../../shared/app-config.js';

// 0.1.103: deterministic stand-in for probePathScope so agent.pathScopeStrength
// assertions don't depend on whether the CI/dev host actually has an OS sandbox
// (sandbox-exec/bwrap) available.
const hoisted = vi.hoisted(() => ({ strength: 'soft' as 'hard' | 'soft' | 'none' }));
vi.mock('@inharness-ai/agent-adapters', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@inharness-ai/agent-adapters')>();
  return {
    ...actual,
    probePathScope: (...args: Parameters<typeof actual.probePathScope>) => ({
      ...actual.probePathScope(...args),
      strength: hoisted.strength,
    }),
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

// 0.1.103 — `agent.pathScopeStrength` mirrors agent-turn.ts's exact
// pathScopeRequested gate (empty ⇒ 'none'), then reflects the real probed
// runtime strength. probePathScope itself is mocked so the assertions don't
// depend on whether the test host actually has an OS sandbox (sandbox-exec/
// bwrap) available — that logic is agent-adapters' own, already covered there.
describe('GET/PATCH /config — agent.pathScopeStrength (0.1.103)', () => {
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

  it("returns 'none' when no paths are configured, regardless of host sandbox support", async () => {
    const res = await request(app()).get('/config');
    expect(res.status).toBe(200);
    expect(res.body.agent.pathScopeStrength).toBe('none');
  });

  it("returns 'hard' once a scope is configured when the mocked probe reports hard", async () => {
    hoisted.strength = 'hard';
    const res = await request(app())
      .patch('/config')
      .send({ agent: { allowedPaths: ['/allowed/dir'] } });
    expect(res.status).toBe(200);
    expect(res.body.agent.pathScopeStrength).toBe('hard');
  });

  it("returns 'soft' once a scope is configured when the mocked probe reports soft", async () => {
    hoisted.strength = 'soft';
    const res = await request(app())
      .patch('/config')
      .send({ agent: { disallowedPaths: ['/deny/dir'] } });
    expect(res.status).toBe(200);
    expect(res.body.agent.pathScopeStrength).toBe('soft');
  });

  it('recomputes pathScopeStrength on an unrelated agent PATCH while preserving previously-set paths', async () => {
    hoisted.strength = 'hard';
    await request(app())
      .patch('/config')
      .send({ agent: { allowedPaths: ['/allowed/dir'] } });

    const res = await request(app())
      .patch('/config')
      .send({ agent: { claudeUsePreset: false } });
    expect(res.status).toBe(200);
    expect(res.body.agent.allowedPaths).toEqual(['/allowed/dir']);
    expect(res.body.agent.pathScopeStrength).toBe('hard');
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
  it('reports soft tool-gating strength with a named escape surface', async () => {
    const res = await request(app()).get('/config');
    expect(res.body.agent.toolGating.enforceable).toBe(true);
    expect(res.body.agent.toolGating.strength).not.toBe('hard');
    expect(res.body.agent.toolGating.escapeSurfaces.length).toBeGreaterThan(0);
  });

  /**
   * 2.1.118 (M37): `Skill` is suppressed together with the `shell` group, and a
   * subagent the SDK spawns natively does not inherit that deny. The probe
   * reports that residual reach as the shell group's escape surface, and the
   * config response carries it.
   */
  it('[ac:ac-pod-plan-mode-narzedzie-skill-jest-ni-5] the tool-gating probe reports Skill reachability in a native subagent as an escapeSurface', async () => {
    const { probeToolGating } = await import('@inharness-ai/agent-adapters');
    const { buildClaudeCodeToolPolicy } = await import('@inharness-ai/agent-adapters/claude-code');
    // `shell` is the group whose deny takes `Skill` out of the catalog…
    expect(buildClaudeCodeToolPolicy(['shell'])?.allow).not.toContain('Skill');
    // …and its report names the native subagent as the bypass of that deny.
    const [shell] = probeToolGating('claude-code', ['shell']);
    expect(shell?.group).toBe('shell');
    expect(shell?.strength).toBe('soft');
    const subagentSurface = shell?.escapeSurfaces.find((s: string) => /subagent/i.test(s));
    expect(subagentSurface).toBeDefined();

    // The project posture (default: shell denied) surfaces it in GET /config.
    const res = await request(app()).get('/config');
    expect(res.status).toBe(200);
    expect(res.body.agent.toolGating.strength).toBe('soft');
    expect(res.body.agent.toolGating.escapeSurfaces).toContain(subagentSurface);
  });
});

// 0.1.125 — commit-target validation. `commitTarget`/`switchAfterRelease`
// default to `{mode:'current', branch:null, template:null, base:null}`/
// `false`; PATCH deep-merges `commitTarget` one level deeper (precedent:
// the agent/git deep-merge) and rejects semantically-invalid `named`/`new` bodies.
describe('PATCH /config — git.commitTarget (0.1.125)', () => {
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

  it('GET /config defaults commitTarget to mode "current" and switchAfterRelease to false', async () => {
    const res = await request(app()).get('/config');
    expect(res.status).toBe(200);
    expect(res.body.git.commitTarget).toEqual({ mode: 'current', branch: null, template: null, base: null });
    expect(res.body.git.switchAfterRelease).toBe(false);
  });

  it('rejects an unknown commitTarget.mode with 400', async () => {
    const res = await request(app())
      .patch('/config')
      .send({ git: { commitTarget: { mode: 'bogus' } } });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('VALIDATION');
  });

  it('rejects mode "named" with no branch', async () => {
    const res = await request(app())
      .patch('/config')
      .send({ git: { commitTarget: { mode: 'named' } } });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('VALIDATION');
  });

  it('rejects mode "named" with an empty-string branch', async () => {
    const res = await request(app())
      .patch('/config')
      .send({ git: { commitTarget: { mode: 'named', branch: '' } } });
    expect(res.status).toBe(400);
  });

  it('accepts mode "named" with a branch', async () => {
    const res = await request(app())
      .patch('/config')
      .send({ git: { commitTarget: { mode: 'named', branch: 'release' } } });
    expect(res.status).toBe(200);
    expect(res.body.git.commitTarget).toEqual({ mode: 'named', branch: 'release', template: null, base: null });
  });

  it('rejects mode "new" with no template', async () => {
    const res = await request(app())
      .patch('/config')
      .send({ git: { commitTarget: { mode: 'new' } } });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('VALIDATION');
  });

  it('rejects mode "new" whose rendered template is not a valid git ref name', async () => {
    const res = await request(app())
      .patch('/config')
      .send({ git: { commitTarget: { mode: 'new', template: 'bad ref name' } } });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('VALIDATION');
  });

  it('accepts mode "new" with a valid placeholder template and optional base', async () => {
    const res = await request(app())
      .patch('/config')
      .send({ git: { commitTarget: { mode: 'new', template: 'release/{release_slug}', base: 'main' } } });
    expect(res.status).toBe(200);
    expect(res.body.git.commitTarget).toEqual({
      mode: 'new',
      branch: null,
      template: 'release/{release_slug}',
      base: 'main',
    });
  });

  it('deep-merges commitTarget — patching only branch preserves a previously-set mode', async () => {
    await request(app())
      .patch('/config')
      .send({ git: { commitTarget: { mode: 'named', branch: 'release' } } });

    const res = await request(app())
      .patch('/config')
      .send({ git: { commitTarget: { branch: 'release-v2' } } });
    expect(res.status).toBe(200);
    expect(res.body.git.commitTarget).toEqual({
      mode: 'named',
      branch: 'release-v2',
      template: null,
      base: null,
    });
  });

  it('[ac:ac-patch-pojedynczego-pola-git-w-tym-zagni] PATCH of a single git field — the nested commitTarget too — deep-merges onto the git object: syncPushOnRelease and switchAfterRelease survive', async () => {
    const seeded = await request(app())
      .patch('/config')
      .send({ git: { syncPushOnRelease: true, switchAfterRelease: true } });
    expect(seeded.status).toBe(200);

    // One nested field alone.
    const nested = await request(app())
      .patch('/config')
      .send({ git: { commitTarget: { mode: 'named', branch: 'release' } } });
    expect(nested.status).toBe(200);
    // 2.1.111 (M28): the response carries no `enabled` — the switch is gone.
    expect(nested.body.git).toEqual({
      syncPushOnRelease: true,
      commitTarget: { mode: 'named', branch: 'release', template: null, base: null },
      switchAfterRelease: true,
    });

    // One top-level git field alone — the rest, the nested target included, stays.
    const single = await request(app()).patch('/config').send({ git: { syncPushOnRelease: false } });
    expect(single.status).toBe(200);
    expect(single.body.git).toEqual({
      syncPushOnRelease: false,
      commitTarget: { mode: 'named', branch: 'release', template: null, base: null },
      switchAfterRelease: true,
    });
    const onDisk = JSON.parse(fs.readFileSync(configPath(dir), 'utf8')) as { git: Record<string, unknown> };
    expect(onDisk.git).toMatchObject({ syncPushOnRelease: false, switchAfterRelease: true });
    expect('enabled' in onDisk.git).toBe(false);
  });

  it('2.1.111 (M28 `vlxf9jw8`): `git.enabled` is no field — PATCH drops it without an error, writes nothing for it, and neither GET nor PATCH answers it', async () => {
    const res = await request(app())
      .patch('/config')
      .send({ git: { enabled: true, syncPushOnRelease: true } });
    expect(res.status).toBe(200);
    expect('enabled' in res.body.git).toBe(false);
    expect(res.body.git.syncPushOnRelease).toBe(true);
    const onDisk = JSON.parse(fs.readFileSync(configPath(dir), 'utf8')) as { git: Record<string, unknown> };
    expect('enabled' in onDisk.git).toBe(false);

    // An `enabled`-only body carries no field at all: 200, the file's git keys untouched.
    const only = await request(app()).patch('/config').send({ git: { enabled: false } });
    expect(only.status).toBe(200);
    expect(only.body.git.syncPushOnRelease).toBe(true);

    const get = await request(app()).get('/config');
    expect('enabled' in get.body.git).toBe(false);
  });

  it('[ac:ac-toggle-git-w-sekcji-git-aplikuje-si-hot] a save of git keys applies at once, without a restart or a context rebuild — the next read sees it', async () => {
    let rebuilds = 0;
    const hot = () =>
      express()
        .use(express.json())
        .use(
          configRouter({
            cwd: dir,
            skillRegistry: {} as unknown as SkillRegistry,
            onContextConfigChanged: () => {
              rebuilds++;
            },
          }),
        );
    const res = await request(hot())
      .patch('/config')
      .send({ git: { syncPushOnRelease: true, switchAfterRelease: true, commitTarget: { mode: 'named', branch: 'release' } } });
    expect(res.status).toBe(200);
    expect(rebuilds).toBe(0);
    // Same router instance not required: GET reads the file per request.
    const get = await request(hot()).get('/config');
    expect(get.body.git).toEqual({
      syncPushOnRelease: true,
      commitTarget: { mode: 'named', branch: 'release', template: null, base: null },
      switchAfterRelease: true,
    });
  });

  it('2.1.111 (M28 `2qwi21mw`): a settings save never touches `.gitignore` — no file is created, an existing one is left byte for byte', async () => {
    const gitignore = path.join(dir, '.gitignore');
    const first = await request(app()).patch('/config').send({ git: { syncPushOnRelease: true }, name: 'renamed' });
    expect(first.status).toBe(200);
    expect(fs.existsSync(gitignore)).toBe(false);

    const before = 'node_modules/\n# user line\n';
    fs.writeFileSync(gitignore, before);
    const second = await request(app())
      .patch('/config')
      .send({ git: { syncPushOnRelease: false, commitTarget: { mode: 'named', branch: 'release' } }, description: 'x' });
    expect(second.status).toBe(200);
    expect(fs.readFileSync(gitignore, 'utf8')).toBe(before);
  });

  it('accepts switchAfterRelease and rejects a non-boolean value', async () => {
    const ok = await request(app()).patch('/config').send({ git: { switchAfterRelease: true } });
    expect(ok.status).toBe(200);
    expect(ok.body.git.switchAfterRelease).toBe(true);

    const bad = await request(app()).patch('/config').send({ git: { switchAfterRelease: 'yes' } });
    expect(bad.status).toBe(400);
    expect(bad.body.error.code).toBe('VALIDATION');
  });

  it('rejects a partial PATCH that would null out `branch` while a saved mode:"named" survives (code review regression)', async () => {
    const first = await request(app())
      .patch('/config')
      .send({ git: { commitTarget: { mode: 'named', branch: 'release' } } });
    expect(first.status).toBe(200);

    // `mode` omitted — validated against the EFFECTIVE (merged) commitTarget,
    // not just this request's body, so this must still be rejected: the
    // persisted mode stays 'named', which requires a non-empty branch.
    const res = await request(app())
      .patch('/config')
      .send({ git: { commitTarget: { branch: null } } });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('VALIDATION');

    // And the original setting must be untouched by the rejected request.
    const after = await request(app()).get('/config');
    expect(after.body.git.commitTarget).toEqual({ mode: 'named', branch: 'release', template: null, base: null });
  });

  it('accepts a mode "new" template using the documented {release_name} placeholder (code review regression)', async () => {
    const res = await request(app())
      .patch('/config')
      .send({ git: { commitTarget: { mode: 'new', template: 'release-{release_name}' } } });
    expect(res.status).toBe(200);
    expect(res.body.git.commitTarget.template).toBe('release-{release_name}');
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

  it('GET /config has none of the 5 dir keys and roots entries have exactly 4 fields', async () => {
    fs.writeFileSync(
      configPath(dir),
      JSON.stringify({
        $schemaVersion: 4,
        name: 'test',
        // Legacy keys and legacy per-root flags in the file are unknown fields.
        plansDir: '.claude4spec/plans',
        entitiesDir: '.claude4spec/entities',
        roots: [
          { id: 'pages', name: 'Pages', dir: 'pages', builtin: true, releasable: true, sidebar: 'accordion' },
          { id: 'docs', name: 'Docs', dir: 'docs', builtin: false, linkTargets: [] },
        ],
      }),
    );
    const res = await request(app()).get('/config');
    expect(res.status).toBe(200);
    for (const k of DIR_KEYS) expect(k in res.body).toBe(false);
    expect(res.body.roots).toEqual([
      { id: 'pages', name: 'Pages', dir: 'pages', builtin: true },
      { id: 'docs', name: 'Docs', dir: 'docs', builtin: false },
    ]);
    for (const r of res.body.roots) expect(Object.keys(r).sort()).toEqual(['builtin', 'dir', 'id', 'name']);
  });

  it('PATCH with roots missing builtin on an entry → 400', async () => {
    const res = await request(app())
      .patch('/config')
      .send({ roots: [{ id: 'pages', name: 'Pages', dir: 'pages', builtin: true }, { id: 'docs', name: 'Docs', dir: 'docs' }] });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('VALIDATION');
    expect(res.body.error.message).toMatch(/builtin/);
  });

  it('PATCH roots with id plans → 400', async () => {
    const res = await request(app())
      .patch('/config')
      .send({ roots: [{ id: 'pages', name: 'Pages', dir: 'pages', builtin: true }, { id: 'plans', name: 'Plans', dir: 'my-plans', builtin: false }] });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('VALIDATION');
    expect(res.body.error.message).toMatch(/reserved for a system root/);
  });

  it('[ac:ac-zapis-konfiguracji-z-wpisem-roots-o-i] PATCH roots with id skills → 400 reserved identifier (M52: `skills` is the id of the code-source root of kind `skills`), config.json untouched', async () => {
    const before = fs.readFileSync(configPath(dir), 'utf8');
    const res = await request(app())
      .patch('/config')
      .send({ roots: [{ id: 'pages', name: 'Pages', dir: 'pages', builtin: true }, { id: 'skills', name: 'Skills', dir: 'my-skills', builtin: false }] });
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
      .send({ roots: [{ id: 'pages', name: 'Pages', dir: 'pages', builtin: true, releasable: false, foo: 1 }] });
    expect(res.status).toBe(200);
    const onDisk = JSON.parse(fs.readFileSync(configPath(dir), 'utf8')) as Config;
    expect(onDisk.roots).toEqual([{ id: 'pages', name: 'Pages', dir: 'pages', builtin: true }]);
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
  const base = { id: 'pages', name: 'Pages', dir: 'pages', builtin: true };
  const adr = { id: 'adr', name: 'ADRs', dir: 'docs/adr', builtin: false };

  it('[entity:app-config-response] GET /config carries the AppConfigResponse fields — and no system-root keys, no consistency, no per-plugin settings', async () => {
    writeFile({
      // 2.1.55: the push toggle is `git.syncPushOnRelease`; a legacy
      // `syncPushOnPush` is NOT migrated — it reads as an unknown key.
      git: { syncPushOnPush: true },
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
    expect(body.entities).toEqual(['endpoint']);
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
      pathScopeStrength: 'none',
    });
    expect(body.remoteApiUrl).toBeNull();
    expect(body.git).toEqual({
      syncPushOnRelease: false,
      commitTarget: { mode: 'current', branch: null, template: null, base: null },
      switchAfterRelease: false,
    });
    expect('syncPushOnPush' in (body.git as Record<string, unknown>)).toBe(false);
    expect(body.onboarding).toEqual({ completed: true });
    // 2.1.117: a v4 file with nothing left to move (`implementation.checks`) reads as v5.
    expect(body.$schemaVersion).toBe(5);
    // 2.1.55: `remoteProjectId` left the response with M25 (release push removed).
    for (const k of ['plansDir', 'briefsDir', 'patchesDir', 'entitiesDir', 'releasesDir', 'consistency', 'plugins', 'remoteProjectId']) {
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
        entities: ['endpoint'],
        elementsMenu: [{ group: 'API', icon: 'globe', types: ['endpoint', 'dto'] }, { type: 'ac', hidden: true }],
        writingStyle: null,
        language: 'English',
        agent: { claudeUsePreset: true, conversationalLanguage: 'Polski', allowedPaths: ['/opt/x'], disallowedPaths: ['/opt/y'], disableDirectFilesystemAccess: false },
        // 2.1.55: the renamed push toggle is writable; the old name is not a field any more.
        // 2.1.111 (M28): neither is the retired `enabled` switch.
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
      entities: ['endpoint'],
      elementsMenu: [{ group: 'API', icon: 'globe', types: ['endpoint', 'dto'] }, { type: 'ac', hidden: true }],
      writingStyle: null,
      language: 'English',
      agent: { claudeUsePreset: true, conversationalLanguage: 'Polski', allowedPaths: ['/opt/x'], disallowedPaths: ['/opt/y'], disableDirectFilesystemAccess: false },
      git: { syncPushOnRelease: true },
      onboardingCompleted: true,
    });
    expect('syncPushOnPush' in (file.git as Record<string, unknown>)).toBe(false);
    expect('enabled' in (file.git as Record<string, unknown>)).toBe(false);
    expect('enabled' in res.body.git).toBe(false);
    expect(res.body.git.syncPushOnRelease).toBe(true);
    expect('syncPushOnPush' in res.body.git).toBe(false);
    expect(res.body.elementsMenu).toEqual(file.elementsMenu);
    for (const k of ['plansDir', 'releasesDir', 'configHash', 'writingStyleUnavailable', 'plugins', 'remoteProjectId']) expect(k in file, k).toBe(false);
    expect('plugins' in res.body).toBe(false);
    expect('remoteProjectId' in res.body).toBe(false);
    // A roots[] entry missing one of its four fields is refused.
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

  it('[ac:ac-multi-select-entities-w-m26-sekcja-ent] PATCH { entities: [] } is written as an empty whitelist and invalidates the ProjectContext — no process restart', async () => {
    writeFile({ $schemaVersion: 4, name: 'demo', entities: ['endpoint', 'dto'], onboardingCompleted: true });
    const res = await request(app()).patch('/config').send({ entities: [] });
    expect(res.status).toBe(200);
    expect(res.body.entities).toEqual([]);
    // The whole file was rewritten in one piece: valid JSON, the other keys kept,
    // and no temp file left beside it.
    expect(onDisk()).toMatchObject({ name: 'demo', entities: [] });
    expect(fs.readdirSync(path.dirname(configPath(dir))).filter((f) => f.startsWith('config.json') && f !== 'config.json')).toEqual([]);
    // `entities` is a context-rebuild field: the context is invalidated, rebuilt
    // on the next request (the sidebar half lives in SidebarElements.render.test.ts).
    expect(rebuilds).toBe(1);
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
    expect(res.body.agent.pathScopeStrength).toBe('none');

    await request(app()).patch('/config').send({ agent: { allowedPaths: ['/opt/x'] } }).expect(200);
    // The path lists bump nothing: the write stamps the version the file reads at —
    // 5 since 2.1.117, a v4 file without `implementation.checks` being v5-shaped.
    expect(onDisk().$schemaVersion).toBe(5);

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
  const base = { id: 'pages', name: 'Pages', dir: 'pages', builtin: true };

  it('rejects a root moved onto a system root dir', async () => {
    const res = await request(app())
      .patch('/config')
      .send({ roots: [base, { id: 'rel', name: 'Rel', dir: '.claude4spec/releases', builtin: false }] });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('VALIDATION');
    expect(res.body.error.message).toBe("config.json: 'rel' overlaps write-target 'releases'");
  });

  it('rejects a root under a system root dir', async () => {
    const res = await request(app())
      .patch('/config')
      .send({ roots: [base, { id: 'x', name: 'X', dir: '.claude4spec/plans/x', builtin: false }] });
    expect(res.status).toBe(400);
    expect(res.body.error.message).toMatch(/overlaps write-target 'plans'/);
  });

  it('rejects a root moved onto the reserved .claude4spec/plugins target', async () => {
    const res = await request(app())
      .patch('/config')
      .send({ roots: [base, { id: 'gen', name: 'Gen', dir: '.claude4spec/plugins', builtin: false }] });
    expect(res.status).toBe(400);
    expect(res.body.error.message).toMatch(/overlaps write-target/);
  });

  it('rejects two user roots on overlapping dirs', async () => {
    const res = await request(app())
      .patch('/config')
      .send({ roots: [base, { id: 'sub', name: 'Sub', dir: 'pages/sub', builtin: false }] });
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
        roots: [base, { id: 'ent', name: 'Ent', dir: '.claude4spec/entities', builtin: false }],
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
      knownEntityTypes: () => ['endpoint', 'dto', 'ac'],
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

  it('[ac:ac-reset-to-default-order-usuwa-klucz-el] the #entities card\'s save after Reset to default order (elementsMenu: null) removes the elementsMenu key from the file', async () => {
    const layout = [{ group: 'API', icon: 'globe', types: ['endpoint'] }, { type: 'ac', hidden: true }];
    expect((await request(app()).patch('/config').send({ elementsMenu: layout })).status).toBe(200);
    expect(onDisk().elementsMenu).toEqual(layout);

    // The card sends the reset as `null` — no type check, no save rule, the key goes.
    const res = await request(app()).patch('/config').send({ elementsMenu: null });
    expect(res.status).toBe(200);
    expect('elementsMenu' in res.body).toBe(false);
    expect('elementsMenu' in onDisk()).toBe(false);
    // Only the key goes — the rest of the file stays (the write stamps v5, 2.1.117).
    expect(onDisk()).toMatchObject({ $schemaVersion: 5, name: 'X' });
    expect('elementsMenu' in (await request(app()).get('/config')).body).toBe(false);
    expect(rebuilds).toBe(0);
  });

  it('[ac:ac-przy-dwoch-zapisach-karty-entities-pl] after two saves of the #entities card the file carries the elementsMenu layout of the last one', async () => {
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
    const { SkillRegistry, findSkillsRoots } = await import('../services/skill-registry.js');
    const plugins = new PluginRegistryImpl();
    await loadBuiltinEnvelopes(plugins);
    skillRegistry = SkillRegistry.load(findSkillsRoots(dir));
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
    // project-exposed joined it); the all-sources rig is writing-styles.route.test.ts.
    const { SKILL_SOURCES } = await import('../../shared/writing-styles.js');
    const res = await request(app()).get('/writing-styles');
    const sources = (res.body.available as Array<{ source: string }>).map((s) => s.source);
    expect(sources.length).toBeGreaterThan(0);
    expect([...new Set(sources)].filter((x) => !(SKILL_SOURCES as readonly string[]).includes(x))).toEqual([]);
    expect(sources).not.toContain('bundled');
    expect(res.body.active).toBe(STYLE);
  });
});

/**
 * 2.1.90 — M26 `ournm78e`, dto `app-config-response`: a key whose declarant requires
 * no capability, the server-computed `configHash` and the file version `$schemaVersion`
 * are in the GET/PATCH /config answer in EVERY project type; the capability-dependent
 * keys (`roots`, `writingStyle`, `language` — all `pages`) are optional and absent
 * where the project lacks the capability.
 */
describe('GET/PATCH /config — the identity fields in every project type (2.1.90, M26 ournm78e)', () => {
  let dir: string;
  let cwd: string;
  let codebaseCaps: ProjectCapabilities;
  const base = { id: 'pages', name: 'Pages', dir: 'pages', builtin: true };
  const PAGES_GATED = ['roots', 'writingStyle', 'writingStyleUnavailable', 'language'] as const;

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
    expect(res.body.$schemaVersion).toBe(5);
    expect(res.body.configHash).toMatch(/^[0-9a-f]{64}$/);
    expect(res.body.configHash).toBe(configHash(cwd));
  });

  it('[entity:get-api-config] [entity:app-config-response] GET /config answers 200 with the required AppConfigResponse fields in every project type; the `pages`-gated ones only with `pages`', async () => {
    const codebase = await request(appFor(codebaseCaps)).get('/config');
    expect(codebase.status).toBe(200);
    for (const k of APP_CONFIG_RESPONSE_REQUIRED) expect(k in codebase.body, k).toBe(true);
    expect(codebase.body.onboarding).toEqual({ completed: expect.any(Boolean) });
    for (const k of PAGES_GATED) expect(k in codebase.body, k).toBe(false);

    // The same router over a Spec project (`pages` present) answers the gated keys too.
    fs.writeFileSync(
      configPath(cwd),
      JSON.stringify(
        // `entities` and `elementsMenu` are answered as the file holds them — absent ⇒ omitted — so the file carries both.
        { $schemaVersion: 4, name: 'demo', roots: [base], entities: ['endpoint'], elementsMenu: [{ type: 'endpoint' }] },
        null,
        2,
      ) + '\n',
    );
    const spec = await request(appFor(projectCapabilitySet(SPEC_PROJECT_TYPE.capabilities))).get('/config');
    expect(spec.status).toBe(200);
    for (const k of APP_CONFIG_RESPONSE_REQUIRED) expect(k in spec.body, k).toBe(true);
    for (const k of PAGES_GATED) expect(k in spec.body, k).toBe(true);
    expect(spec.body.roots).toEqual([base]);
    // Every DTO field is answered in a Spec project, which has every capability they need.
    for (const k of APP_CONFIG_RESPONSE_FIELDS) expect(k in spec.body, k).toBe(true);
  });

  it('[entity:patch-api-config] [entity:app-config-response] PATCH /config in a Codebase project answers 200 with the required fields and without the `pages`-gated ones', async () => {
    // The bootstrapped Codebase file may already carry `language` (as `null`): what the
    // write must leave is the file's own value, not an absent key (M26 `ournm78e`).
    const before = JSON.parse(fs.readFileSync(configPath(cwd), 'utf8')) as Record<string, unknown>;
    const res = await request(appFor(codebaseCaps)).patch('/config').send({ name: 'renamed', language: 'English' });
    expect(res.status).toBe(200);
    for (const k of APP_CONFIG_RESPONSE_REQUIRED) expect(k in res.body, k).toBe(true);
    expect(res.body.name).toBe('renamed');
    expect(res.body.$schemaVersion).toBe(5);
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
