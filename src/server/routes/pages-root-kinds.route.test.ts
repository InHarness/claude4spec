import { afterEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import express from 'express';
import request from 'supertest';
import { FileWatchRuntime } from '../fs/watcher.js';
import { RootRegistry } from '../roots/registry.js';
import { KIND_DECLARATIONS } from '../../shared/root-kinds.js';
import { capabilityModelOf } from '../project-types/capabilities.js';
import type { PageNode, Root } from '../../shared/types.js';
import type { DiscoveryCore } from '../discovery/types.js';
import { registerCoreReactions } from '../workspace/core-reactions.js';
import { mountRegistryRoots, type MountedRegistry } from '../workspace/root-registry-runtime.js';
import { createPage, deletePage, movePage, updatePage } from '../services/page-write.js';
import { DomainError } from '../services/tags.js';
import { pagesRouter, type PageRootRuntime } from './pages.js';

/**
 * 2.1.89 — the root kinds of the window (M02 `m02l13001`, `l13model0`,
 * `m02multidir`, `e16qvg1n`; M62 `fxwttx2v`): the `zapis` flag and the
 * `sources` kind, whose root (2.1.169: a `roots[]` entry with `kind: sources`,
 * admitted by the subject `sources`) has a READ-ONLY facade, and whose `text` entries are tree nodes with
 * `fileType: 'code'`.
 *
 * The rig is the real L13 build hook over a registry built with the subject
 * `sources`, and the page router resolving through its facades exactly as
 * `project-context.ts` does.
 */

registerCoreReactions();

/** 2.1.169 (M02 `l13model0`): the code root is a `config.roots[]` entry with `kind: sources` — here id `code` at `.`. */
const USER_ROOTS: Root[] = [
  { id: 'pages', name: 'Pages', dir: 'pages', kind: 'pages', builtin: true },
  { id: 'code', name: 'Code', dir: '.', kind: 'sources' },
];
/** The Capability Model (type + `inEveryType`), so the system roots (`skills`, …) are present. */
const CODE_ROOT = capabilityModelOf(['sources']);

const tmpDirs: string[] = [];
const runtimes: FileWatchRuntime[] = [];

afterEach(async () => {
  for (const r of runtimes.splice(0)) await r.close();
  for (const d of tmpDirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

const sha = (s: string): string => crypto.createHash('sha256').update(s).digest('hex');

interface Rig {
  cwd: string;
  app: express.Express;
  mounted: MountedRegistry;
  target: (rootId: string) => PageRootRuntime;
}

async function rig(): Promise<Rig> {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'c4s-root-kinds-'));
  tmpDirs.push(cwd);
  const runtime = new FileWatchRuntime({ fsEvents: false });
  runtimes.push(runtime);
  const w = runtime.scoped('context:root-kinds#1');
  const registry = new RootRegistry(USER_ROOTS, { capabilities: CODE_ROOT });
  const mounted = await mountRegistryRoots({ cwd, registry, userRoots: USER_ROOTS, w });
  const rootById = new Map(mounted.rootRuntimes.map((rt) => [rt.root.id, rt]));
  const resolveRoot = (rootId: string): PageRootRuntime | undefined => {
    const rt = rootById.get(rootId);
    return rt ? { root: rt.root, pages: rt.pages, writer: rt.writer, versions: null } : undefined;
  };
  const app = express();
  app.use(express.json());
  app.use('/api/pages/:rootId', pagesRouter(resolveRoot, null, {} as DiscoveryCore, () => [...rootById.keys()]));
  return { cwd, app, mounted, target: (rootId) => resolveRoot(rootId)! };
}

function put(file: string, content: string): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content);
}

/** Every file under `dir` (dot entries included) → its bytes. */
function snapshot(dir: string): Record<string, string> {
  const out: Record<string, string> = {};
  const walk = (d: string, rel: string): void => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const r = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) walk(path.join(d, e.name), r);
      else out[r] = fs.readFileSync(path.join(d, e.name), 'utf8');
    }
  };
  walk(dir, '');
  return out;
}

function expectNotWritable(res: request.Response): void {
  expect(res.status).toBe(403);
  expect(res.body.error.code).toBe('ROOT_NOT_WRITABLE');
  expect(res.body.error.message).toContain("'code'");
}

describe('2.1.89 — `zapis = nie`: the read-only facade (L13 `zapis`, M02 m02multidir)', () => {
  it('the premise: `sources` is the one kind with `zapis = nie`; its root has a facade although its map has no markdown entry, and that facade is read-only — every other facade is writable', async () => {
    expect(KIND_DECLARATIONS.sources.flags.zapis).toBe(false);
    for (const decl of Object.values(KIND_DECLARATIONS)) if (decl.kind !== 'sources') expect(decl.flags.zapis, decl.kind).toBe(true);
    const { mounted } = await rig();
    const byId = new Map(mounted.rootRuntimes.map((rt) => [rt.root.id, rt]));
    expect(byId.get('code')!.kind).toBe('sources');
    expect(byId.get('code')!.pages.readOnly).toBe(true);
    expect(byId.has('sources')).toBe(false);
    expect(byId.get('pages')!.pages.readOnly).toBe(false);
    expect(byId.get('skills')!.pages.readOnly).toBe(false);
  });

  it('[ac:ac-zapis-do-korzenia-rodzaju-z-flaga-zap] REST: create, replace, diff-edit, delete and move in the `sources` root answer 403 ROOT_NOT_WRITABLE, and no file of the project changes', async () => {
    const { app, cwd } = await rig();
    const text = 'export const a = 1;\n';
    put(path.join(cwd, 'src', 'a.ts'), text);
    put(path.join(cwd, 'README.md'), '# Readme\n');
    const before = snapshot(cwd);

    expectNotWritable(await request(app).post('/api/pages/code').send({ path: 'src/new.ts', content: 'x' }));
    expectNotWritable(await request(app).post('/api/pages/code').send({ path: 'NEW.md', content: 'x' }));
    expectNotWritable(
      await request(app).put('/api/pages/code/src/a.ts').send({ body: 'changed', expectedHash: sha(text) }),
    );
    expectNotWritable(
      await request(app).put('/api/pages/code/README.md').send({ body: '# Changed\n', expectedHash: sha('# Readme\n') }),
    );
    expectNotWritable(
      await request(app)
        .patch('/api/pages/code/src/a.ts')
        .send({ textEdits: [{ find: '1', replaceWith: '2' }], expectedHash: sha(text) }),
    );
    expectNotWritable(await request(app).delete(`/api/pages/code/src/a.ts?expectedHash=${sha(text)}`));
    expectNotWritable(
      await request(app).post('/api/pages/code/move').send({ from: 'src/a.ts', to: 'src/b.ts', expectedHash: sha(text) }),
    );

    // The file stays unchanged — byte for byte, and nothing was created or removed.
    expect(snapshot(cwd)).toEqual(before);
  });

  it('[ac:ac-zapis-do-korzenia-rodzaju-z-flaga-zap] the four operations refuse ROOT_NOT_WRITABLE in the operation itself (every channel), before the file is touched', async () => {
    const { cwd, target } = await rig();
    put(path.join(cwd, 'notes.md'), '# Notes\n');
    const before = snapshot(cwd);
    const sources = target('code');
    const refusals = [
      createPage(sources, { path: 'notes2.md', content: '# N\n' }, 'agent'),
      updatePage(sources, { path: 'notes.md', body: '# Changed\n', expectedHash: sha('# Notes\n') }, 'agent'),
      deletePage(sources, { path: 'notes.md' }, 'agent'),
      movePage(sources, 'code', { from: 'notes.md', to: 'moved.md', expectedHash: sha('# Notes\n') }, 'agent'),
    ];
    for (const refusal of refusals) {
      const err = await refusal.then(
        () => null,
        (e: unknown) => e,
      );
      expect(err).toBeInstanceOf(DomainError);
      expect((err as DomainError).code).toBe('ROOT_NOT_WRITABLE');
    }
    expect(snapshot(cwd)).toEqual(before);
  });

  it('a root of a kind with `zapis = tak` keeps accepting the same write (the gate is the flag, not the operation)', async () => {
    const { app, cwd } = await rig();
    const res = await request(app).post('/api/pages/pages').send({ path: 'a.md', content: '# A\n' });
    expect(res.status).toBe(201);
    expect(fs.readFileSync(path.join(cwd, 'pages', 'a.md'), 'utf8')).toContain('# A');
  });
});

describe('2.1.89 — the `text` format in the tree (M02 e16qvg1n, DTO page-node)', () => {
  function flatten(nodes: PageNode[]): PageNode[] {
    return nodes.flatMap((n) => [n, ...(n.children ? flatten(n.children) : [])]);
  }

  it('[ac:ac-wezel-drzewa-dla-wpisu-mapy-w-formaci] a tree node of a `text` map entry has fileType: code — the `sources` root: code files and markdown alike are `text`, images are raw', async () => {
    const { app, cwd } = await rig();
    put(path.join(cwd, 'src', 'main.ts'), 'export {};\n');
    put(path.join(cwd, 'README.md'), '# Readme\n');
    put(path.join(cwd, 'Makefile'), 'all:\n');
    put(path.join(cwd, 'assets', 'logo.png'), 'png');
    const res = await request(app).get('/api/pages/code');
    expect(res.status).toBe(200);
    const files = Object.fromEntries(
      flatten(res.body.tree as PageNode[])
        .filter((n) => n.type === 'file')
        .map((n) => [n.path, n.fileType]),
    );
    expect(files['src/main.ts']).toBe('code');
    expect(files['README.md']).toBe('code');
    expect(files['Makefile']).toBe('code');
    // The first matching pattern wins: an image is a raw entry, the raw preview.
    expect(files['assets/logo.png']).toBe('html');
  });

  it('[entity:page-node] GET /api/pages/:rootId — every node carries exactly the page-node fields: path, name, type (file | folder), fileType only on a file (markdown | html | code), children only on a folder', async () => {
    const { app, cwd } = await rig();
    put(path.join(cwd, 'pages', 'guide.md'), '---\ntitle: G\n---\n# G\n');
    put(path.join(cwd, 'pages', 'view.html'), '<p>raw</p>');
    put(path.join(cwd, 'src', 'lib', 'x.ts'), 'export {};\n');
    const nodes = [
      ...flatten((await request(app).get('/api/pages/pages')).body.tree as PageNode[]),
      ...flatten((await request(app).get('/api/pages/code')).body.tree as PageNode[]),
    ];
    const types = new Set<string>();
    for (const node of nodes) {
      expect(typeof node.path).toBe('string');
      expect(typeof node.name).toBe('string');
      expect(['file', 'folder']).toContain(node.type);
      if (node.type === 'file') {
        expect(Object.keys(node).sort()).toEqual(['fileType', 'name', 'path', 'type']);
        expect(['markdown', 'html', 'code']).toContain(node.fileType);
        types.add(node.fileType!);
      } else {
        expect(Object.keys(node).sort()).toEqual(['children', 'name', 'path', 'type']);
        expect(Array.isArray(node.children)).toBe(true);
      }
    }
    // Each discriminator value occurs: markdown (pages entry), html (raw), code (text).
    expect([...types].sort()).toEqual(['code', 'html', 'markdown']);
    expect(nodes.find((n) => n.path === 'guide.md')?.fileType).toBe('markdown');
    expect(nodes.find((n) => n.path === 'view.html')?.fileType).toBe('html');
    expect(nodes.find((n) => n.path === 'src/lib/x.ts')?.fileType).toBe('code');
  });
});
