/**
 * 2.1.96 (M01 `7yzu5k8u`, M15 `m15edg001`, M26 `hozcm4w5`; dependency
 * `m01-requires-m26`) — in a project without the `pages` capability (the
 * Codebase type) the `writingStyle` key of `config.json` is not the project's:
 * the start does not check it, so an unresolvable slug does not stop the
 * build; `GET /config` does not return it; `PATCH /config` carrying it
 * succeeds and leaves the file's value untouched.
 *
 * Proven on a real Codebase project context built by `buildProjectContext`
 * (through the plugin-test harness), its `config.json` hand-edited before the
 * build. Control: the same hand edit stops the start of a Specification project.
 */
import fs from 'node:fs';
import path from 'node:path';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { PluginTestApp } from '../../../tests/helpers/plugin-test-setup.js';

const SLUG = 'no-such-style';

const configFile = (cwd: string) => path.join(cwd, '.claude4spec', 'config.json');
const readFile = (cwd: string) => JSON.parse(fs.readFileSync(configFile(cwd), 'utf8')) as Record<string, unknown>;
const handEdit = (cwd: string) => {
  fs.writeFileSync(configFile(cwd), JSON.stringify({ ...readFile(cwd), writingStyle: SLUG }, null, 2) + '\n');
};

describe('a Codebase project with an unresolvable `writingStyle` in config.json (2.1.96)', () => {
  let app: PluginTestApp;

  beforeAll(async () => {
    const { createPluginTestApp } = await import('../../../tests/helpers/plugin-test-setup.js');
    app = await createPluginTestApp([], { projectType: 'codebase', beforeBuild: handEdit });
  }, 120_000);

  afterAll(async () => {
    await app?.cleanup();
  });

  it('[ac:ac-projekt-typu-codebase-z-nierozwiazywa] a Codebase project with an unresolvable slug in `writingStyle` in config.json starts', async () => {
    // The project is a Codebase one, and its file does carry the unresolvable slug.
    // 2.1.103: plus the loop-only `brief_implementation` (the type carries `code-write`).
    expect(app.contextTypes).toEqual(['code_reader', 'brief_implementation']);
    expect(readFile(app.cwd).writingStyle).toBe(SLUG);
    // It started: the context was built and answers its routes (no 500 PROJECT_BUILD_FAILED).
    const cfg = await request(app.app).get(`${app.baseUrl}/config`);
    expect(cfg.status).toBe(200);
    expect(cfg.body.projectType).toBe('codebase');

    // Control: the same hand edit stops the start of a project with `pages`.
    const { createPluginTestApp } = await import('../../../tests/helpers/plugin-test-setup.js');
    await expect(createPluginTestApp([], { beforeBuild: handEdit })).rejects.toThrow(new RegExp(SLUG));
  }, 120_000);

  it('[ac:ac-get-api-config-w-projekcie-typu-codeb-2] GET /api/config in a Codebase project with `writingStyle` in config.json does not return the `writingStyle` key', async () => {
    expect(readFile(app.cwd).writingStyle).toBe(SLUG);
    const res = await request(app.app).get(`${app.baseUrl}/config`);
    expect(res.status).toBe(200);
    expect(res.body.projectType).toBe('codebase');
    expect(res.body).not.toHaveProperty('writingStyle');
    // Nor the diagnostic that rides with it.
    expect(res.body).not.toHaveProperty('writingStyleUnavailable');
    // The answer is otherwise the project's configuration.
    expect(res.body.name).toBe(readFile(app.cwd).name);
  });

  it('[ac:ac-patch-api-config-z-kluczem-writingsty] PATCH /api/config with the `writingStyle` key in a Codebase project succeeds', async () => {
    // A slug that the key's rule would refuse with 400 where the key is active.
    const res = await request(app.app).patch(`${app.baseUrl}/config`).send({ writingStyle: 'another-unknown-style' });
    expect(res.status).toBe(200);
    expect(res.body.error).toBeUndefined();
    expect(res.body).not.toHaveProperty('writingStyle');
    // Also with `null` and next to an active key, which is written.
    const mixed = await request(app.app).patch(`${app.baseUrl}/config`).send({ writingStyle: null, name: 'renamed-codebase' });
    expect(mixed.status).toBe(200);
    expect(mixed.body.name).toBe('renamed-codebase');
  });

  it('[ac:ac-patch-api-config-z-kluczem-writingsty-2] PATCH /api/config with the `writingStyle` key in a Codebase project does not change that key\'s value in config.json', async () => {
    const before = readFile(app.cwd);
    expect(before.writingStyle).toBe(SLUG);
    for (const writingStyle of ['another-unknown-style', null]) {
      const res = await request(app.app).patch(`${app.baseUrl}/config`).send({ writingStyle });
      expect(res.status).toBe(200);
      const after = readFile(app.cwd);
      expect(after.writingStyle, String(writingStyle)).toBe(SLUG);
      expect(after).toEqual(before);
    }
  });
});
