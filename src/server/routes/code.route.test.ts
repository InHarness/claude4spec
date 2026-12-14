/**
 * 2.1.89 (M62 `o8822o99`, `ppy5esvs`) — `GET /api/code/files` (endpoint
 * `get-api-code-files`, DTO `code-file-response`), the `rest` rendering of
 * `get_code_file`, mounted by the real project context of a Codebase project
 * (`code-root` → 2.1.169: the bootstrap `roots[]` entry `{ id: code, dir: ., kind:
 * sources }`) — together with the two server reads the
 * Codebase sidebar stands on: the `Code` accordion and the code root's tree.
 */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { PluginTestApp } from '../../../tests/helpers/plugin-test-setup.js';
import type { CodeFileResponse } from '../../shared/code-files.js';
import type { PageNode } from '../../shared/types.js';

const DTO_FIELDS: Array<keyof CodeFileResponse> = [
  'rootId',
  'path',
  'ref',
  'content',
  'startLine',
  'endLine',
  'totalLines',
  'truncated',
  'hash',
  'language',
];

function git(cwd: string, ...args: string[]): void {
  execFileSync('git', args, { cwd, stdio: 'ignore' });
}

function seedCode(cwd: string): void {
  git(cwd, 'init', '-b', 'main');
  git(cwd, 'config', 'user.email', 'test@example.com');
  git(cwd, 'config', 'user.name', 'Test');
  fs.writeFileSync(path.join(cwd, '.gitignore'), '.claude4spec/\n');
  fs.mkdirSync(path.join(cwd, 'src'), { recursive: true });
  fs.writeFileSync(path.join(cwd, 'src', 'main.ts'), 'export const answer = 42;\nexport const two = 2;\n');
  fs.writeFileSync(path.join(cwd, 'src', 'blob.bin'), Buffer.from([0x00, 0x01, 0x02, 0xff, 0x00]));
  fs.mkdirSync(path.join(cwd, 'node_modules', 'dep'), { recursive: true });
  fs.writeFileSync(path.join(cwd, 'node_modules', 'dep', 'index.js'), 'module.exports = 1;\n');
  git(cwd, 'add', '.gitignore', 'src/main.ts', 'src/blob.bin');
  git(cwd, 'commit', '-m', 'seed');
  // A second branch whose tree differs: `main.ts` changed, `feature.ts` added.
  git(cwd, 'checkout', '-b', 'feature');
  fs.writeFileSync(path.join(cwd, 'src', 'main.ts'), 'export const answer = 43;\n');
  fs.writeFileSync(path.join(cwd, 'src', 'feature.ts'), 'export const feature = true;\n');
  git(cwd, 'add', 'src/main.ts', 'src/feature.ts');
  git(cwd, 'commit', '-m', 'feature');
  git(cwd, 'checkout', 'main');
}

function filePaths(nodes: PageNode[]): string[] {
  return nodes.flatMap((n) => (n.type === 'file' ? [n.path] : filePaths(n.children ?? [])));
}

describe('GET /api/code/files in a Codebase project (2.1.89, M62)', () => {
  let app: PluginTestApp;

  beforeAll(async () => {
    const { createPluginTestApp } = await import('../../../tests/helpers/plugin-test-setup.js');
    app = await createPluginTestApp([], { projectType: 'codebase', beforeBuild: seedCode });
  }, 120_000);

  afterAll(async () => {
    await app?.cleanup();
  });

  it('[entity:get-api-code-files] GET /api/code/files?rootId&path answers 200 with the file window of the working tree', async () => {
    const res = await request(app.app).get(`${app.baseUrl}/code/files`).query({ rootId: 'code', path: 'src/main.ts' });
    expect(res.status).toBe(200);
    expect(res.body.rootId).toBe('code');
    expect(res.body.path).toBe('src/main.ts');
    expect(res.body.ref).toBeNull();
    expect(res.body.content).toBe('export const answer = 42;\nexport const two = 2;');
    expect(res.body.startLine).toBe(1);
    expect(res.body.endLine).toBe(2);
    expect(res.body.totalLines).toBe(2);
    expect(res.body.truncated).toBe(false);
  });

  it('[entity:get-api-code-files] the optional `ref`, `startLine`, `endLine` narrow the window and read another branch without touching the working tree', async () => {
    const ref = await request(app.app)
      .get(`${app.baseUrl}/code/files`)
      .query({ rootId: 'code', path: 'src/main.ts', ref: 'feature' });
    expect(ref.status).toBe(200);
    expect(ref.body.ref).toBe('feature');
    expect(ref.body.content).toBe('export const answer = 43;');
    // The working tree still holds `main`'s file.
    expect(fs.readFileSync(path.join(app.cwd, 'src', 'main.ts'), 'utf8')).toContain('42');

    const win = await request(app.app)
      .get(`${app.baseUrl}/code/files`)
      .query({ rootId: 'code', path: 'src/main.ts', startLine: '2', endLine: '2' });
    expect(win.status).toBe(200);
    expect(win.body).toMatchObject({ startLine: 2, endLine: 2, totalLines: 2, content: 'export const two = 2;', truncated: false });
  });

  it('[entity:get-api-code-files] refusals: binary → 415 CODE_FILE_BINARY, excluded → 403 CODE_PATH_EXCLUDED, missing → 404 CODE_PATH_NOT_FOUND, malformed query → 400', async () => {
    const get = (query: Record<string, string>) => request(app.app).get(`${app.baseUrl}/code/files`).query(query);
    const binary = await get({ rootId: 'code', path: 'src/blob.bin' });
    expect(binary.status).toBe(415);
    expect(binary.body.error.code).toBe('CODE_FILE_BINARY');
    expect(binary.body.content).toBeUndefined();

    const excluded = await get({ rootId: 'code', path: 'node_modules/dep/index.js' });
    expect(excluded.status).toBe(403);
    expect(excluded.body.error.code).toBe('CODE_PATH_EXCLUDED');

    const missing = await get({ rootId: 'code', path: 'src/nope.ts' });
    expect(missing.status).toBe(404);
    expect(missing.body.error.code).toBe('CODE_PATH_NOT_FOUND');

    const outside = await get({ rootId: 'code', path: '../etc/passwd' });
    expect(outside.status).toBe(404);
    expect(outside.body.error.code).toBe('CODE_PATH_NOT_FOUND');

    for (const bad of [{ rootId: 'code' }, { path: 'src/main.ts' }, { rootId: 'code', path: 'src/main.ts', startLine: '0' }]) {
      const res = await get(bad);
      expect(res.status, JSON.stringify(bad)).toBe(400);
      expect(res.body.error.code).toBe('INVALID_ARGUMENT');
    }
  });

  it('[entity:get-api-code-files] [ac:ac-get-code-file-z-rootid-korzenia-stron] 2.1.169: a `rootId` outside the roots of kind `sources` — a pages root or an unknown one — answers 404 ROOT_NOT_FOUND', async () => {
    for (const rootId of ['pages', 'nope']) {
      const res = await request(app.app).get(`${app.baseUrl}/code/files`).query({ rootId, path: 'src/main.ts' });
      expect(res.status, rootId).toBe(404);
      expect(res.body.error.code, rootId).toBe('ROOT_NOT_FOUND');
      expect(res.body.content, rootId).toBeUndefined();
    }
  });

  it('[entity:code-file-response] the 200 body has exactly the DTO fields — every required one present, `language` inferred from the file name', async () => {
    const res = await request(app.app).get(`${app.baseUrl}/code/files`).query({ rootId: 'code', path: 'src/main.ts' });
    expect(Object.keys(res.body).sort()).toEqual([...DTO_FIELDS].sort());
    expect(typeof res.body.rootId).toBe('string');
    expect(typeof res.body.path).toBe('string');
    expect(typeof res.body.content).toBe('string');
    for (const n of ['startLine', 'endLine', 'totalLines'] as const) expect(typeof res.body[n]).toBe('number');
    expect(typeof res.body.truncated).toBe('boolean');
    // 2.1.106: `hash` — sha256 of the raw bytes of the whole file.
    expect(res.body.hash).toBe(createHash('sha256').update(fs.readFileSync(path.join(app.cwd, 'src', 'main.ts'))).digest('hex'));
    expect(res.body.language).toBe('typescript');
  });

  it('[goal:codebase-ui] the server side of the Code accordion: the accordion array has one `Code` accordion over the code root (kind `sources`), and that root\'s tree is the code directory (code nodes, exclusions left out)', async () => {
    const acc = await request(app.app).get(`${app.baseUrl}/sidebar-accordions`);
    expect(acc.status).toBe(200);
    // M61 `9uti5l4s`: no pages, so no `pages` root and no PAGES accordion — the Code accordion alone.
    expect(acc.body.data).toEqual([{ rootId: 'code', key: 'code', label: 'Code', path: '' }]);
    const tree = await request(app.app).get(`${app.baseUrl}/pages/code`);
    expect(tree.status).toBe(200);
    const files = filePaths(tree.body.tree as PageNode[]);
    expect(files).toContain('src/main.ts');
    expect(files.some((p) => p.startsWith('node_modules/'))).toBe(false);
    const main = (tree.body.tree as PageNode[]).find((n) => n.path === 'src')?.children?.find((n) => n.path === 'src/main.ts');
    expect(main?.fileType).toBe('code');
  });

  it('[goal:codebase-ui] the server side of a branch switch: after `git checkout` outside C4S the code root\'s tree and the file window answer the target branch at once (no cache to rebuild)', async () => {
    git(app.cwd, 'checkout', 'feature');
    try {
      const tree = await request(app.app).get(`${app.baseUrl}/pages/code`);
      expect(filePaths(tree.body.tree as PageNode[])).toContain('src/feature.ts');
      const file = await request(app.app).get(`${app.baseUrl}/code/files`).query({ rootId: 'code', path: 'src/main.ts' });
      expect(file.body.content).toBe('export const answer = 43;');
    } finally {
      git(app.cwd, 'checkout', 'main');
    }
  });
});
