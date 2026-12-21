import { afterEach, describe, it, expect } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type Database from 'better-sqlite3';
import { createTestDb } from '../../../tests/helpers/test-db.js';
import { FileSerializer } from './file-serializer.js';
import { FileVersionService } from './file-version.js';
import { FileVersionCapture } from './file-version-capture.js';
import { RootRegistry } from '../roots/registry.js';
import { FileWatchRuntime } from '../fs/watcher.js';
import { NULL_WRITER } from '../fs/sources.js';
import { registerCoreReactions } from '../workspace/core-reactions.js';
import {
  AbsentArtifactRootError,
  artifactServiceSide,
  captureSerializersOf,
  mountRegistryRoots,
} from '../workspace/root-registry-runtime.js';
import type { Root } from '../../shared/types.js';
import {
  ARTIFACT_KIND_OF_ROOT_KIND,
  ARTIFACT_READ_FAMILY,
  ARTIFACT_ROOT_KIND,
  artifactHeaderContract,
  artifactKindOfThreadColumn,
  artifactKindsInProject,
  artifactRootId,
  bindingAddress,
  chatArtifact,
  chatArtifactDescriptors,
  type ArtifactKind,
} from './chat-artifacts.js';
import * as chatArtifacts from './chat-artifacts.js';
import {
  INTERNAL_ARTIFACT_READS_WITHOUT_PROJECT,
  OWNER_THREAD_ISOLATION,
  artifactAddressingShape,
} from '../operations/addressing.js';
import { hostOperationCells } from '../operations/profile-gate.js';
import {
  HOST_SUBJECT_DECLARATIONS,
  buildSubjectRegistry,
  capabilityModelOf,
  hostSubjectRegistry,
} from '../project-types/capabilities.js';
import { COMMANDS_SUBJECT, SOURCES_SUBJECT } from '../../shared/subjects.js';
import {
  CODE_ROOT_KINDS,
  KIND_DECLARATIONS,
  SYSTEM_ROOTS,
  SYSTEM_ROOT_KINDS,
  admittedUserRootKinds,
  codeRootsFor,
  headerContractOf,
  userRootKindSubject,
} from '../../shared/root-kinds.js';

/**
 * M02 `m02l13001` / M62 `fxwttx2v` — the root registry enumerates its kinds from
 * the declarations: `sources` is one of them. 2.1.169 (M02 `l13model0`): its
 * source is the configuration (like `pages`) — its roots are the
 * `config.roots[]` entries with `kind: sources`, admitted by the subject
 * `sources` (the declaration's `subject`) — so it is neither a code kind nor
 * a system kind, and no capability registers a `sources` root by itself.
 */
describe('root registry — the kind enumeration includes `sources`', () => {
  it('[section:m02l13001] every declared kind, `sources` included, is enumerated; code kinds are derived from `source` and exclude the configuration-source `sources`', () => {
    expect(Object.keys(KIND_DECLARATIONS)).toEqual([
      'pages',
      'plans',
      'briefs',
      'patches',
      'entities',
      'releases',
      'skills',
      'sources',
      // M66 `zqxu0hmm`. 2.1.115: M65's `implementations` kind is gone.
      'workflow-runs',
      // M70 `bl2pozns`: the subject-gated `workflow` kind.
      'workflow',
    ]);
    for (const [key, decl] of Object.entries(KIND_DECLARATIONS)) expect(decl.kind).toBe(key);

    expect([...CODE_ROOT_KINDS]).toEqual(['plans', 'briefs', 'patches', 'entities', 'releases', 'skills', 'workflow-runs', 'workflow']);
    expect([...CODE_ROOT_KINDS]).toEqual(
      Object.values(KIND_DECLARATIONS)
        .filter((d) => d.source === 'code')
        .map((d) => d.kind),
    );

    expect([...SYSTEM_ROOT_KINDS]).toEqual(['plans', 'briefs', 'patches', 'entities', 'releases', 'skills', 'workflow-runs']);
    expect(SYSTEM_ROOT_KINDS as readonly string[]).not.toContain('sources');
    expect(SYSTEM_ROOT_KINDS as readonly string[]).not.toContain('implementations');
    expect(SYSTEM_ROOTS.map((r) => r.kind)).toEqual([...SYSTEM_ROOT_KINDS]);
    for (const root of SYSTEM_ROOTS) {
      expect(root.id).toBe(root.kind);
      expect(root.dir).toBe(`.claude4spec/${root.kind}`);
      expect(root.builtin).toBe(false);
    }

    const sources = KIND_DECLARATIONS.sources;
    expect(sources.source).toBe('config');
    expect(sources.dir).toBeUndefined();
    expect(sources.name).toBeUndefined();
    expect(sources.onlyWithSubject).toBeUndefined();
    expect(sources.subject).toBe(SOURCES_SUBJECT);
    expect(userRootKindSubject('sources')).toBe(SOURCES_SUBJECT);
    expect(admittedUserRootKinds(new Set([SOURCES_SUBJECT]))).toContain('sources');
    expect(admittedUserRootKinds(new Set(['pages']))).not.toContain('sources');
    expect(sources.reactions).toEqual([]);
    expect(sources.flags).toEqual({ release: true, references: false, agentDirectFs: false, zapis: false });

    // 2.2.20 (M02 `l13model0`): without a project (no Capability Model) the
    // ungated system roots; with a model, only the `code` kinds whose subject
    // the model has — `sources`/`commands` bring no code root.
    expect(codeRootsFor(undefined)).toEqual([...SYSTEM_ROOTS]);
    expect(codeRootsFor(new Set())).toEqual([]);
    expect(codeRootsFor(new Set([SOURCES_SUBJECT]))).toEqual([]);
    expect(codeRootsFor(new Set([SOURCES_SUBJECT, COMMANDS_SUBJECT]))).toEqual([]);
  });
});

/**
 * 2.2.8 (M36 `u2lce1e8`, `m36csch1`, brief §6) — no artifact registry: the
 * artifact behaviour is derived from the subjects with `artifact: yes`, and per
 * subject only the subject, its `chat_thread` column and its root kind remain.
 */
describe('M36 chat artifacts — derived from subjects with artifact: yes (2.2.8)', () => {
  it('[section:m36csch1] the per-subject artifact descriptor holds only subject, chat_thread column and root kind', () => {
    const descriptors = chatArtifactDescriptors();
    expect(descriptors.map((d) => d.subject)).toEqual(hostSubjectRegistry().artifacts());
    expect(descriptors).toEqual([
      { subject: 'plans', threadColumn: 'plan_path', rootKind: 'plans' },
      { subject: 'briefs', threadColumn: 'brief_path', rootKind: 'briefs' },
      { subject: 'patches', threadColumn: 'patch_path', rootKind: 'patches' },
    ]);
    for (const d of descriptors) {
      expect(Object.keys(d).sort(), d.subject).toEqual(['rootKind', 'subject', 'threadColumn']);
      // The root kind is the subject's root, and the kind points back to the subject.
      expect(hostSubjectRegistry().get(d.subject)?.root).toBe(d.rootKind);
      expect(KIND_DECLARATIONS[d.rootKind].subject).toBe(d.subject);
    }
  });

  it('[section:u2lce1e8] the retired registry is gone: no binding mode, context type, dangling policy or capability gate', () => {
    for (const removed of ['artifactRegistry', 'artifactEntry', 'artifactKindsFor', 'ARTIFACT_ENTRY_REQUIRES']) {
      expect(chatArtifacts, removed).not.toHaveProperty(removed);
    }
    for (const kind of ['brief', 'patch', 'plan'] as ArtifactKind[]) {
      const d = chatArtifact(kind) as unknown as Record<string, unknown>;
      for (const field of ['binding', 'mode', 'contextType', 'danglingPolicy']) {
        expect(d, `${kind}.${field}`).not.toHaveProperty(field);
      }
    }
  });

  it('[section:ff7ootuy] the artifact kinds of a project are the singulars of its subjects with artifact: yes', () => {
    expect(artifactKindsInProject(new Set(['pages', 'entities', 'plans', 'patches']))).toEqual(['plan', 'patch']);
    expect(artifactKindsInProject(new Set(['sources', 'briefs', 'commands']))).toEqual(['brief']);
    expect(artifactKindsInProject(new Set(['pages', 'plans', 'briefs', 'patches']))).toEqual(['plan', 'brief', 'patch']);
  });

  it('[section:ff7ootuy] a project without a subject has no artifact kind for it', () => {
    expect(artifactKindsInProject(new Set())).toEqual([]);
    // `pages` alone is no longer a gate: without the subject `patches` there is no `patch`.
    expect(artifactKindsInProject(new Set(['pages']))).toEqual([]);
    expect(artifactKindsInProject(new Set(['pages', 'patches']))).toEqual(['patch']);
    expect(artifactKindsInProject(new Set(['pages', 'plans']))).toEqual(['plan']);
    // A subject that is not an artifact subject brings no artifact kind.
    expect(artifactKindsInProject(new Set(['releases', 'skills', 'entities']))).toEqual([]);
  });

  it('[section:u2lce1e8] the set follows the subject registry: a subject without artifact: yes yields no descriptor and no kind', () => {
    const registry = buildSubjectRegistry(
      HOST_SUBJECT_DECLARATIONS.map((d) => (d.id === 'plans' ? { ...d, artifact: false } : d)),
    );
    expect(chatArtifactDescriptors(registry).map((d) => d.subject)).toEqual(['briefs', 'patches']);
    expect(artifactKindsInProject(new Set(['pages', 'plans', 'briefs', 'patches']), registry)).toEqual(['brief', 'patch']);
  });

  it('[section:m36csch1] cross-link: the vocabulary, the root id, the header contract and the read family resolve per kind', () => {
    for (const d of chatArtifactDescriptors()) {
      const kind = ARTIFACT_KIND_OF_ROOT_KIND[d.subject];
      expect(ARTIFACT_ROOT_KIND[kind]).toBe(d.subject);
      expect(artifactRootId(kind)).toBe(d.rootKind);
      expect(chatArtifact(kind)).toEqual(d);
      expect(artifactKindOfThreadColumn(d.threadColumn)).toBe(kind);
      const decl = KIND_DECLARATIONS[d.rootKind];
      expect(decl.source).toBe('code');
      expect(decl.sidebar).toBe('hidden');
      expect(decl.flags.release).toBe(false);
      expect(decl.reactions).not.toContain('m06-section-indexer');
      expect(artifactHeaderContract(kind)).toBe(headerContractOf(d.rootKind));
      expect(Object.keys(ARTIFACT_READ_FAMILY[kind]).sort()).toEqual([
        'getWithReadContract',
        'list',
        'responseBudget',
        'search',
        'threadIsolation',
      ]);
    }
    expect(() => artifactKindOfThreadColumn('nope_path')).toThrow();
  });

  it('[section:9p8nltkf] the read family covers exactly the subjects with artifact: yes; its internal reads take their cell from one of them', () => {
    const artifactSubjects = hostSubjectRegistry().artifacts();
    const kinds = chatArtifactDescriptors().map((d) => ARTIFACT_KIND_OF_ROOT_KIND[d.subject]);
    expect(Object.keys(ARTIFACT_READ_FAMILY).sort()).toEqual([...kinds].sort());
    // Releases are a snapshot, not an artifact: no read-family position for them.
    expect(artifactSubjects).not.toContain('releases');
    const cells = hostOperationCells();
    for (const op of INTERNAL_ARTIFACT_READS_WITHOUT_PROJECT) {
      expect(artifactSubjects, op).toContain(cells[op]?.przedmiot);
      expect(cells[op]?.dzialanie, op).toBe('read');
    }
    // Every artifact subject has a list and a get position in the internal channel.
    for (const subject of artifactSubjects) {
      const reads = [...INTERNAL_ARTIFACT_READS_WITHOUT_PROJECT].filter((op) => cells[op]?.przedmiot === subject);
      expect(reads.some((op) => op.startsWith('list_')), subject).toBe(true);
      expect(reads.some((op) => op.startsWith('get_')), subject).toBe(true);
    }
  });
});

/**
 * 2.1.13 — the pin supplies the address; the shape of the addressing parameter
 * belongs to M43 `explicit-addressing`.
 */
describe('M36 pin supplies the address, M43 shapes the parameter (2.1.13)', () => {
  const KINDS: ArtifactKind[] = ['brief', 'patch', 'plan'];
  const thread = { briefPath: 'b.md', patchPath: 'p.md', planPath: 'plan.md' };

  it('[section:m36bind01] the internal rendering takes each kind\'s address from its subject\'s chat_thread column; nothing pinned → no address', () => {
    expect(bindingAddress('brief', thread)).toBe('b.md');
    expect(bindingAddress('patch', thread)).toBe('p.md');
    expect(bindingAddress('plan', thread)).toBe('plan.md');
    const empty = { briefPath: null, patchPath: null, planPath: null };
    for (const kind of KINDS) expect(bindingAddress(kind, empty), kind).toBeNull();
    expect(bindingAddress('plan', { ...empty, planPath: '' })).toBeNull();
  });

  it('[section:m36bind01] the parameter shape follows the owner\'s isolation declaration, not the pin', () => {
    expect(Object.keys(OWNER_THREAD_ISOLATION).sort()).toEqual(['brief', 'patch', 'plan']);
    for (const kind of KINDS) {
      expect(artifactAddressingShape(kind, 'internal'), kind).toBe('absent');
      expect(artifactAddressingShape(kind, 'internal', {}), kind).toBe('optional');
      expect(artifactAddressingShape(kind, 'rest'), kind).toBe('required');
    }
  });

  it('[section:jg79a7q4] one source of the address for all three kinds: each kind reads its own column of the same thread, never another kind\'s', () => {
    const columns = KINDS.map((kind) => chatArtifact(kind).threadColumn);
    expect(new Set(columns).size).toBe(KINDS.length);
    const both = { briefPath: 'b.md', patchPath: null, planPath: 'plan.md' };
    expect(bindingAddress('brief', both)).toBe('b.md');
    expect(bindingAddress('plan', both)).toBe('plan.md');
    expect(bindingAddress('patch', both)).toBeNull();
  });
});

/**
 * 2.2.20 (M02 `m02multidir`, `gnxw0ua1`, `m02pv0001`; M36 `m36wire01`; brief
 * §1.7) — a `MarkdownFileStore` without a facade exists only for the artifact
 * roots PRESENT in the registry; the shared `FileVersionService` is fed by the
 * `pages` roots and only the present `plans` / `briefs` / `patches` roots;
 * `assignToRelease()` still filters by the roots of kind `pages`. The project
 * is mounted the way the context mounts it (`mountRegistryRoots`), and capture
 * is wired from the same `captureSerializersOf` the context uses.
 */
describe('2.2.20 — artifact stores and file_version only for the present plans/briefs/patches roots', () => {
  registerCoreReactions();
  const SPEC_MODEL = capabilityModelOf(['pages', 'entities', 'plans', 'patches']);
  const CODEBASE_MODEL = capabilityModelOf(['sources', 'briefs', 'commands']);
  const PAGES_ROOT: Root[] = [{ id: 'pages', name: 'Pages', dir: 'pages', kind: 'pages', builtin: true }];

  const tmpDirs: string[] = [];
  const runtimes: FileWatchRuntime[] = [];
  const dbs: Database.Database[] = [];
  afterEach(async () => {
    for (const r of runtimes.splice(0)) await r.close();
    for (const db of dbs.splice(0)) db.close();
    for (const d of tmpDirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
  });

  async function mountProject(userRoots: Root[], capabilities: ReadonlySet<string>) {
    const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'c4s-present-roots-'));
    tmpDirs.push(cwd);
    const registry = new RootRegistry(userRoots, { capabilities });
    const runtime = new FileWatchRuntime({ fsEvents: false });
    runtimes.push(runtime);
    const w = runtime.scoped(`context:present-roots#${tmpDirs.length}`);
    const mounted = await mountRegistryRoots({ cwd, registry, userRoots, w });
    const db = createTestDb();
    dbs.push(db);
    const versions = new FileVersionService(db, new FileSerializer(null), undefined, (rootId, relPath) =>
      registry.fileMapEntry(rootId, relPath),
    );
    const captureSerializers = captureSerializersOf(registry, mounted.serializerByRootId);
    const capture = new FileVersionCapture(versions, captureSerializers, () => undefined);
    /** A file written on disk and handed to `m17-capture` the way the watcher hands it. */
    const writeAndCapture = async (rootId: string, dir: string, relPath: string, content: string) => {
      fs.mkdirSync(path.join(cwd, dir), { recursive: true });
      fs.writeFileSync(path.join(cwd, dir, relPath), content, 'utf-8');
      const source = mounted.sourceByRootId.get(rootId) ?? `artifacts:${rootId}`;
      await capture.onChange('process', source, relPath, 'external', { rootId });
    };
    const rows = () =>
      db.prepare('SELECT rootId, path, release_id AS releaseId FROM file_version ORDER BY id').all() as Array<{
        rootId: string;
        path: string;
        releaseId: number | null;
      }>;
    return { cwd, registry, mounted, db, versions, captureSerializers, writeAndCapture, rows };
  }

  it('[section:m02multidir] [section:m36wire01] a Codebase project: a store, capture and file_version for briefs only — none for plans and patches', async () => {
    const p = await mountProject([], CODEBASE_MODEL);
    expect([...p.mounted.artifactMounts.keys()]).toEqual(['brief']);
    expect(p.mounted.storeByRootId.has('briefs')).toBe(true);
    for (const absent of ['plans', 'patches']) {
      expect(p.registry.get(absent), absent).toBeUndefined();
      expect(p.mounted.storeByRootId.has(absent), absent).toBe(false);
      expect(p.captureSerializers.has(absent), absent).toBe(false);
    }
    expect(p.captureSerializers.has('briefs')).toBe(true);

    // The services' file side of an absent kind is detached: in nothing, no dir, no version port.
    for (const kind of ['plan', 'patch'] as const) {
      const side = artifactServiceSide(p.cwd, kind, p.mounted.artifactMounts, p.versions);
      expect(side.present, kind).toBe(false);
      expect(side.pageVersions, kind).not.toBe(p.versions);
      expect(side.mount.store.records, kind).toBeNull();
      expect(side.mount.writer, kind).toBe(NULL_WRITER);
      expect(side.mount.source, kind).toBe('');
      expect(() => side.pageVersions.recordVersion('x.md', 'create', 'agent'), kind).toThrow(AbsentArtifactRootError);
      expect(() => side.pageVersions.listVersions('x.md', side.mount.rootId), kind).toThrow(AbsentArtifactRootError);
      expect(fs.existsSync(side.mount.store.root), kind).toBe(false);
    }
    const briefs = artifactServiceSide(p.cwd, 'brief', p.mounted.artifactMounts, p.versions);
    expect(briefs.present).toBe(true);
    expect(briefs.mount).toBe(p.mounted.artifactMounts.get('brief'));
    expect(briefs.pageVersions).toBe(p.versions);

    // Files dropped into the absent kinds' fixed dirs get no version; a brief does.
    await p.writeAndCapture('plans', '.claude4spec/plans', 'p.md', '---\ntype: plan\n---\n# P\n');
    await p.writeAndCapture('patches', '.claude4spec/patches', 'x.md', '---\ntype: patch\n---\n# X\n');
    await p.writeAndCapture('briefs', '.claude4spec/briefs', 'b.md', '---\ntype: brief\n---\n# B\n');
    expect(p.rows().map((r) => `${r.rootId}:${r.path}`)).toEqual(['briefs:b.md']);
  });

  it('[section:m02multidir] [section:m02pv0001] a specification: stores and file_version for pages, plans and patches — none for briefs; assignToRelease takes the pages roots only', async () => {
    const p = await mountProject(PAGES_ROOT, SPEC_MODEL);
    expect([...p.mounted.artifactMounts.keys()].sort()).toEqual(['patch', 'plan']);
    expect(p.registry.get('briefs')).toBeUndefined();
    expect(p.mounted.storeByRootId.has('briefs')).toBe(false);
    expect([...p.captureSerializers.keys()].sort()).toEqual(['pages', 'patches', 'plans']);
    const briefs = artifactServiceSide(p.cwd, 'brief', p.mounted.artifactMounts, p.versions);
    expect(briefs.present).toBe(false);
    expect(() => briefs.pageVersions.hasAny('b.md', 'briefs')).toThrow(AbsentArtifactRootError);
    expect(fs.existsSync(path.join(p.cwd, '.claude4spec/briefs'))).toBe(false);

    await p.writeAndCapture('pages', 'pages', 'a.md', '# A\n');
    await p.writeAndCapture('plans', '.claude4spec/plans', 'p.md', '---\ntype: plan\n---\n# P\n');
    await p.writeAndCapture('briefs', '.claude4spec/briefs', 'b.md', '---\ntype: brief\n---\n# B\n');
    expect(p.rows().map((r) => `${r.rootId}:${r.path}`)).toEqual(['pages:a.md', 'plans:p.md']);

    // M17: the release assignment filters by the roots of kind `pages` — the plan row stays unreleased.
    const rel = p.db
      .prepare(`INSERT INTO spec_release (name, slug, description, created_by, created_at) VALUES ('r1', 'r1', 'd', 'user', datetime('now'))`)
      .run();
    const releaseId = Number(rel.lastInsertRowid);
    const pagesKindRootIds = p.registry.pages().map((r) => r.id);
    expect(pagesKindRootIds).toEqual(['pages']);
    expect(p.versions.assignToRelease(releaseId, pagesKindRootIds)).toBe(1);
    expect(p.rows()).toEqual([
      { rootId: 'pages', path: 'a.md', releaseId },
      { rootId: 'plans', path: 'p.md', releaseId: null },
    ]);
  });
});
