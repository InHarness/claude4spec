/**
 * 2.1.103 — M65 (Brief Implementation) — the implementation file
 * `<id>.json` (code-snippet
 * `plik-implementacji-briefu`; M65 `spivppxm` the file, `qrtk4std` its two
 * layers): its shape and key order, parser refusals, the id rule, the place in
 * the `implementations` root (2.1.107, M65 `7hayx8ii`, `on2dufms`) and the
 * durable-layer projection.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  DEFAULT_IMPLEMENTATION_SETTINGS,
  IMPLEMENTATION_FILE_INVALID,
  IMPLEMENTATION_ID_INVALID,
  ImplementationFileError,
  ImplementationIdError,
  durableLayer,
  firstUncommittedUnit,
  implementationAbsPath,
  implementationBaseId,
  implementationRelPath,
  isDurableLayer,
  isValidImplementationId,
  listImplementationIds,
  nextImplementationId,
  parseImplementationFile,
  readImplementationFile,
  serializeImplementationFile,
  implementationsRoot,
  writeImplementationFile,
  type ImplementationsRoot,
} from './implementation-file.js';
import { IMPLEMENTATIONS_DIR, IMPLEMENTATIONS_KIND, type ImplementationFile } from '../../shared/implementations.js';
import { RootRegistry } from '../roots/registry.js';
import { FileWatchRuntime, type WatchSubscriber } from '../fs/watcher.js';
import { ReactionBinder } from '../fs/reactions.js';
import { registerCoreReactions, type CoreReactionContext } from '../workspace/core-reactions.js';
import { bindRegistryReactions, mountRegistryRoots } from '../workspace/root-registry-runtime.js';
import type { Root, WsEvent } from '../../shared/types.js';

const USER_ROOTS: Root[] = [{ id: 'pages', name: 'Pages', dir: 'pages', builtin: true }];

/** The registry of a Codebase project with `code-write` — the one that holds the `implementations` root. */
function codeWriteRegistry(): RootRegistry {
  return new RootRegistry(USER_ROOTS, { capabilities: new Set(['code-root', 'code-write']) });
}

/** code-snippet `plik-implementacji-briefu`, the record's `code` verbatim (placeholders included). */
const SNIPPET = `{
  "$schemaVersion": 1,
  "id": "2-1-99-to-2-1-100",
  "brief": {
    "projectId": "app-spec",
    "path": "2-1-99-to-2-1-100.md",
    "fromRelease": "2-1-99",
    "toRelease": "2-1-100"
  },
  "createdAt": "2026-11-25T10:00:00Z",
  "createdBy": "user",
  "baseSha": "<HEAD przed commitem planu>",
  "settings": {
    "gates": "none",
    "review": true,
    "maxRounds": 3,
    "checks": [ { "name": "tsc", "run": "npm run typecheck", "timeoutSeconds": 600 } ]
  },
  "done": false,
  "waves": [
    {
      "id": "w1",
      "title": "…",
      "units": [
        {
          "id": "u1",
          "title": "…",
          "goal": "…",
          "dependsOn": [],
          "read": [
            { "kind": "page", "path": "…", "sections": ["#…"] },
            { "kind": "entity", "type": "ac", "slugs": ["…"] }
          ],
          "portions": [ { "id": "p1", "scope": "…", "status": "pending|done" } ],
          "status": "pending|building|verifying|reviewing|committed",
          "round": 1,
          "baseSha": "<HEAD w chwili wejścia unitu w building>",
          "findings": [ { "from": "verifier|reviewer|user|check", "file": "…", "line": 0, "text": "…" } ],
          "deviations": [ { "projectId": "app-spec", "kind": "drift|missing|incorrect|clarification", "patchPath": "…" } ]
        }
      ]
    }
  ],
  "waiting": {
    "at": { "wave": "w1", "unit": "u1" },
    "since": "…",
    "reason": "gate|max-rounds|unclear-state|no-valid-result",
    "question": "…"
  },
  "decisions": [
    {
      "at": { "wave": "w1", "unit": "u1" },
      "reason": "gate",
      "question": "…",
      "answer": "…",
      "answeredAt": "…",
      "answeredBy": "user"
    }
  ]
}`;

/** The snippet with each `a|b|c` placeholder resolved to its first value — a valid file of the same shape. */
function snippetAsFile(): string {
  return SNIPPET.replace(/"([a-z-]+(?:\|[a-z-]+)+)"/g, (_m, alts: string) => JSON.stringify(alts.split('|')[0]));
}

/** Every object's keys in order, recursively; arrays element by element. */
function keyShape(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(keyShape);
  if (v !== null && typeof v === 'object') {
    return Object.entries(v as Record<string, unknown>).map(([k, x]) => [k, keyShape(x)]);
  }
  return typeof v;
}

function sample(over: Partial<ImplementationFile> = {}): ImplementationFile {
  return {
    $schemaVersion: 1,
    id: 'v1-to-v2',
    brief: { projectId: 'app-spec', path: 'v1-to-v2.md', fromRelease: 'v1', toRelease: 'v2' },
    createdAt: '2026-11-25T10:00:00Z',
    createdBy: 'user',
    baseSha: 'aaa111',
    settings: { gates: 'wave', review: false, maxRounds: 5 },
    done: false,
    waves: [
      {
        id: 'w1',
        title: 'Data',
        units: [
          {
            id: 'u1',
            title: 'Store',
            goal: 'g1',
            dependsOn: [],
            read: [{ kind: 'entity', type: 'database-table', slugs: ['chat-thread'] }],
            portions: [{ id: 'p1', scope: 'all', status: 'done' }],
            status: 'committed',
            round: 2,
            baseSha: 'bbb222',
            findings: [{ from: 'reviewer', file: 'src/a.ts', line: 3, text: 'nit' }],
            deviations: [{ projectId: 'app-spec', kind: 'drift', patchPath: 'dev-0001.md' }],
          },
          {
            id: 'u2',
            title: 'Loop',
            goal: 'g2',
            dependsOn: ['u1'],
            read: [{ kind: 'page', path: 'pages/m65.md', sections: ['#spivppxm'] }],
            portions: [
              { id: 'p1', scope: 'L1', status: 'done' },
              { id: 'p2', scope: 'L4', status: 'pending' },
            ],
            status: 'verifying',
            round: 1,
            baseSha: 'ccc333',
            findings: [{ from: 'verifier', file: 'src/b.ts', line: 10, text: 'uncovered' }],
            deviations: [{ projectId: 'app-spec', kind: 'missing', patchPath: 'dev-0002.md' }],
          },
        ],
      },
    ],
    waiting: { at: { wave: 'w1', unit: 'u2' }, since: '2026-11-25T11:00:00Z', reason: 'max-rounds', question: 'go on?' },
    decisions: [
      {
        at: { wave: 'w1' },
        reason: 'gate',
        question: 'wave 1 ok?',
        answer: 'yes',
        answeredAt: '2026-11-25T10:30:00Z',
        answeredBy: 'user',
      },
    ],
    ...over,
  };
}

describe('M65 — the implementation file (2.1.103)', () => {
  it('[entity:plik-implementacji-briefu] the snippet parses as a file, and the serializer writes its fields in the snippet\'s order with its values', () => {
    const file = parseImplementationFile(snippetAsFile());
    expect(file.$schemaVersion).toBe(1);
    expect(file.id).toBe('2-1-99-to-2-1-100');
    expect(file.brief).toEqual({ projectId: 'app-spec', path: '2-1-99-to-2-1-100.md', fromRelease: '2-1-99', toRelease: '2-1-100' });
    expect(file.createdBy).toBe('user');
    expect(file.settings).toEqual({
      gates: 'none',
      review: true,
      maxRounds: 3,
      checks: [{ name: 'tsc', run: 'npm run typecheck', timeoutSeconds: 600 }],
    });
    expect(file.done).toBe(false);
    const unit = file.waves[0]!.units[0]!;
    expect(unit.read).toEqual([
      { kind: 'page', path: '…', sections: ['#…'] },
      { kind: 'entity', type: 'ac', slugs: ['…'] },
    ]);
    expect(unit.portions).toEqual([{ id: 'p1', scope: '…', status: 'pending' }]);
    expect(unit.status).toBe('pending');
    expect(unit.findings[0]).toEqual({ from: 'verifier', file: '…', line: 0, text: '…' });
    expect(unit.deviations[0]).toEqual({ projectId: 'app-spec', kind: 'drift', patchPath: '…' });
    expect(file.waiting).toEqual({ at: { wave: 'w1', unit: 'u1' }, since: '…', reason: 'gate', question: '…' });
    expect(file.decisions).toHaveLength(1);

    // Fields and their order, at every level, are the snippet's.
    const text = serializeImplementationFile(file);
    expect(keyShape(JSON.parse(text))).toEqual(keyShape(JSON.parse(SNIPPET)));
    expect(JSON.parse(text)).toEqual(JSON.parse(snippetAsFile()));
    // The canonical text: two-space JSON, one trailing newline; a re-serialization is byte-identical.
    expect(text.endsWith('}\n')).toBe(true);
    expect(text.split('\n')[1]).toBe('  "$schemaVersion": 1,');
    expect(serializeImplementationFile(parseImplementationFile(text))).toBe(text);
  });

  it('[entity:plik-implementacji-briefu] every value the snippet lists for an enumerated field is accepted; anything else is refused with IMPLEMENTATION_FILE_INVALID naming the field', () => {
    const base = JSON.parse(snippetAsFile());
    const enums: Array<[string, (f: any, v: string) => void, string[]]> = [
      ['waves[0].units[0].portions[0].status', (f, v) => (f.waves[0].units[0].portions[0].status = v), ['pending', 'done']],
      ['waves[0].units[0].status', (f, v) => (f.waves[0].units[0].status = v), ['pending', 'building', 'verifying', 'reviewing', 'committed']],
      ['waves[0].units[0].findings[0].from', (f, v) => (f.waves[0].units[0].findings[0].from = v), ['verifier', 'reviewer', 'user', 'check']],
      ['waves[0].units[0].deviations[0].kind', (f, v) => (f.waves[0].units[0].deviations[0].kind = v), ['drift', 'missing', 'incorrect', 'clarification']],
      ['waiting.reason', (f, v) => (f.waiting.reason = v), ['gate', 'max-rounds', 'unclear-state', 'no-valid-result']],
      ['settings.gates', (f, v) => (f.settings.gates = v), ['none', 'wave', 'unit']],
    ];
    for (const [field, set, values] of enums) {
      for (const v of values) {
        const f = structuredClone(base);
        set(f, v);
        expect(() => parseImplementationFile(JSON.stringify(f)), `${field}=${v}`).not.toThrow();
      }
      const bad = structuredClone(base);
      set(bad, 'bogus');
      let err: unknown;
      try {
        parseImplementationFile(JSON.stringify(bad));
      } catch (e) {
        err = e;
      }
      expect(err, field).toBeInstanceOf(ImplementationFileError);
      expect((err as ImplementationFileError).code).toBe(IMPLEMENTATION_FILE_INVALID);
      expect((err as ImplementationFileError).field).toBe(field);
    }
    // `$schemaVersion` other than 1, a missing brief field, `maxRounds` out of 1..10, broken JSON.
    for (const [mutate, field] of [
      [(f: any) => (f.$schemaVersion = 2), '$schemaVersion'],
      [(f: any) => delete f.brief.toRelease, 'brief.toRelease'],
      [(f: any) => (f.settings.maxRounds = 11), 'settings.maxRounds'],
      [(f: any) => (f.settings.maxRounds = 0), 'settings.maxRounds'],
    ] as Array<[(f: any) => void, string]>) {
      const f = structuredClone(base);
      mutate(f);
      expect(() => parseImplementationFile(JSON.stringify(f))).toThrow(new RegExp(`${IMPLEMENTATION_FILE_INVALID}: ${field.replace(/[.$[\]]/g, '\\$&')}`));
    }
    expect(() => parseImplementationFile('{')).toThrow(ImplementationFileError);
  });

  it('[entity:plik-implementacji-briefu] a file that is not waiting writes `waiting: null`; unknown keys are not written back', () => {
    const f = sample({ waiting: null });
    const parsed = JSON.parse(serializeImplementationFile(f));
    expect('waiting' in parsed).toBe(true);
    expect(parsed.waiting).toBeNull();
    const withExtra = { ...JSON.parse(serializeImplementationFile(sample())), threadId: 't-1', runs: [] };
    const back = JSON.parse(serializeImplementationFile(parseImplementationFile(JSON.stringify(withExtra))));
    // No thread ids, no run log in the file.
    expect(back).not.toHaveProperty('threadId');
    expect(back).not.toHaveProperty('runs');
  });

  it('[entity:plik-implementacji-briefu] `settings.checks` (2.1.109): absent in an older file reads as [] and is written back as []; a check breaking the rule is refused naming it', () => {
    const old = JSON.parse(snippetAsFile());
    delete old.settings.checks;
    const parsed = parseImplementationFile(JSON.stringify(old));
    expect(parsed.settings.checks).toEqual([]);
    expect(JSON.parse(serializeImplementationFile(parsed)).settings).toEqual({ gates: 'none', review: true, maxRounds: 3, checks: [] });
    for (const [checks, field] of [
      ['npm test', 'settings.checks'],
      [[{ name: 'a', run: 'x', timeoutSeconds: 0 }], 'settings.checks[0].timeoutSeconds'],
      [[{ name: 'a', run: '', timeoutSeconds: 5 }], 'settings.checks[0].run'],
      [
        [
          { name: 'a', run: 'x', timeoutSeconds: 5 },
          { name: 'a', run: 'y', timeoutSeconds: 5 },
        ],
        'settings.checks[1].name',
      ],
    ] as Array<[unknown, string]>) {
      const f = JSON.parse(snippetAsFile());
      f.settings.checks = checks;
      let err: unknown;
      try {
        parseImplementationFile(JSON.stringify(f));
      } catch (e) {
        err = e;
      }
      expect(err, field).toBeInstanceOf(ImplementationFileError);
      expect((err as ImplementationFileError).field, field).toBe(field);
    }
  });

  it('[entity:plik-implementacji-briefu] the settings defaults are those of `implementation.*`: gates none, review true, maxRounds 3', () => {
    expect(DEFAULT_IMPLEMENTATION_SETTINGS).toEqual({ gates: 'none', review: true, maxRounds: 3 });
  });
});

describe('M65 `spivppxm` — id and place of the file (2.1.103)', () => {
  let root: string;
  let impl: ImplementationsRoot;
  beforeEach(() => {
    root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'c4s-impl-file-')));
    impl = implementationsRoot(root, codeWriteRegistry())!;
  });
  afterEach(() => {
    fs.rmSync(root, { recursive: true, force: true });
  });

  it('`<id>` is the brief\'s file name without the extension; a new implementation of the same brief gets `-2`, `-3`', () => {
    expect(implementationBaseId('2-1-99-to-2-1-100.md')).toBe('2-1-99-to-2-1-100');
    expect(implementationBaseId('nested/v1-to-v2.md')).toBe('v1-to-v2');
    expect(nextImplementationId('v1-to-v2.md', [])).toBe('v1-to-v2');
    expect(nextImplementationId('v1-to-v2.md', ['v1-to-v2'])).toBe('v1-to-v2-2');
    expect(nextImplementationId('v1-to-v2.md', ['v1-to-v2', 'v1-to-v2-2'])).toBe('v1-to-v2-3');
    expect(nextImplementationId('v1-to-v2.md', ['other'])).toBe('v1-to-v2');
  });

  it('2.1.107: the file is `<id>.json` in the root of kind `implementations`, its directory from the registry entry; write, list and read round-trip it', () => {
    // Resolved by kind from the registry — the entry's dir, against the project directory.
    const entry = codeWriteRegistry().byKind(IMPLEMENTATIONS_KIND)[0]!;
    expect(impl).toEqual({ rootId: entry.id, dir: path.resolve(root, entry.dir) });
    expect(impl).toEqual({ rootId: 'implementations', dir: path.join(root, '.claude4spec', 'implementations') });
    expect(IMPLEMENTATIONS_DIR).toBe(entry.dir);
    // The path is relative to the root — the `(rootId, path)` key and the pin's `implementationPath`.
    expect(implementationRelPath('v1-to-v2')).toBe('v1-to-v2.json');
    expect(listImplementationIds(impl)).toEqual([]);
    expect(readImplementationFile(impl, 'v1-to-v2')).toBeNull();

    const abs = writeImplementationFile(impl, sample());
    expect(abs).toBe(implementationAbsPath(impl, 'v1-to-v2'));
    expect(abs).toBe(path.join(impl.dir, 'v1-to-v2.json'));
    expect(fs.readFileSync(abs, 'utf8')).toBe(serializeImplementationFile(sample()));
    // Nothing else is written: no `.c4s-impl/`, no temp file left behind.
    expect(fs.readdirSync(root)).toEqual(['.claude4spec']);
    expect(fs.readdirSync(path.dirname(abs))).toEqual(['v1-to-v2.json']);
    expect(listImplementationIds(impl)).toEqual(['v1-to-v2']);
    expect(readImplementationFile(impl, 'v1-to-v2')).toEqual(sample());
  });

  it('2.1.107: no assumption that the file lies in the code root — a root elsewhere is read and written where it is', () => {
    const elsewhere: ImplementationsRoot = { rootId: 'implementations', dir: path.join(root, 'outside', 'impl') };
    const abs = writeImplementationFile(elsewhere, sample());
    expect(abs).toBe(path.join(root, 'outside', 'impl', 'v1-to-v2.json'));
    expect(fs.existsSync(path.join(root, '.claude4spec'))).toBe(false);
    expect(listImplementationIds(elsewhere)).toEqual(['v1-to-v2']);
    expect(readImplementationFile(elsewhere, 'v1-to-v2')).toEqual(sample());
  });

  it('2.1.107: without `code-write` the registry holds no `implementations` root, so there is nothing to resolve', () => {
    expect(implementationsRoot(root, new RootRegistry(USER_ROOTS, { capabilities: new Set(['code-root']) }))).toBeNull();
    expect(implementationsRoot(root, new RootRegistry(USER_ROOTS))).toBeNull();
  });

  it('an id that is not a plain file name is refused by the path builder, so no read or write leaves the implementations root', () => {
    expect(isValidImplementationId('v1-to-v2')).toBe(true);
    expect(isValidImplementationId('2-1-99-to-2-1-100-2')).toBe(true);
    for (const bad of ['../../x', '..', 'a/b', 'a\\b', '', 'x..y', '/etc/passwd', 'a b']) {
      expect(isValidImplementationId(bad)).toBe(false);
      expect(() => implementationAbsPath(impl, bad)).toThrow(ImplementationIdError);
      expect(() => implementationRelPath(bad)).toThrow(ImplementationIdError);
      expect(() => readImplementationFile(impl, bad)).toThrow(IMPLEMENTATION_ID_INVALID);
      expect(() => writeImplementationFile(impl, { ...sample(), id: bad })).toThrow(IMPLEMENTATION_ID_INVALID);
    }
    // Nothing was written anywhere.
    expect(fs.readdirSync(root)).toEqual([]);
  });
});

/**
 * 2.1.107 — the loop's write of the file is announced by the base `file:changed`
 * the L13 implementor binds on every registry root, with the id of the
 * `implementations` root. Deterministic watcher mode (`fsEvents: false`).
 */
describe('M65 `on2dufms` — a change of the implementation file emits file:changed (2.1.107)', () => {
  const NOOP: WatchSubscriber = { onChange: () => {}, onUnlink: () => {} };
  let cwd: string;
  let rt: FileWatchRuntime;
  beforeEach(() => {
    cwd = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'c4s-impl-changed-')));
    rt = new FileWatchRuntime({ fsEvents: false });
  });
  afterEach(async () => {
    await rt.close();
    fs.rmSync(cwd, { recursive: true, force: true });
  });

  it('[ac:ac-zmiana-pliku-implementacji-emituje-fi] the loop\'s write of `<id>.json` emits file:changed with `rootId` `implementations` and the root-relative path', async () => {
    registerCoreReactions();
    const events: WsEvent[] = [];
    const ctx: CoreReactionContext = {
      ws: { broadcast: (e: WsEvent) => void events.push(e) } as unknown as CoreReactionContext['ws'],
      frontmatterIndexer: NOOP,
      anchorInjectionFor: () => NOOP,
      sectionIndexer: NOOP,
      todosIndexer: NOOP,
      linkIndexer: NOOP,
      versionCapture: NOOP,
      entityIndexer: NOOP,
      releaseIndexer: NOOP,
      sidebarReducer: NOOP,
    };
    const registry = codeWriteRegistry();
    const w = rt.scoped('context:impl-file-changed');
    const mounted = await mountRegistryRoots({ cwd, registry, userRoots: USER_ROOTS, w });
    bindRegistryReactions(registry, mounted.sourceByRootId, new ReactionBinder(w, ctx));

    const impl = implementationsRoot(cwd, registry)!;
    writeImplementationFile(impl, sample());
    const source = mounted.sourceByRootId.get(impl.rootId)!;
    expect(source).toBeDefined();
    await w.flush(source, implementationRelPath('v1-to-v2'));

    const changed = events.filter((e) => e.kind === 'file:changed') as Array<Extract<WsEvent, { kind: 'file:changed' }>>;
    expect(changed.map((e) => [e.rootId, e.path])).toContainEqual(['implementations', 'v1-to-v2.json']);
    // Never announced as a file of the code root: the dot rule keeps `.claude4spec/` out of `sources`.
    expect(changed.some((e) => e.rootId === 'sources')).toBe(false);
  });
});

describe('M65 `qrtk4std` — the two layers of the file (2.1.103)', () => {
  it('[entity:plik-implementacji-briefu] the durable layer keeps the skeleton, committed units, decisions, a gate wait and `done`; every other unit is back to pending from scratch', () => {
    const working = sample();
    expect(isDurableLayer(working)).toBe(false);
    const durable = durableLayer(working);
    // Pure.
    expect(working.waves[0]!.units[1]!.status).toBe('verifying');

    const [committed, inProgress] = durable.waves[0]!.units;
    expect(committed).toEqual(working.waves[0]!.units[0]);
    expect(inProgress).toEqual({
      ...working.waves[0]!.units[1]!,
      status: 'pending',
      round: 0,
      baseSha: null,
      findings: [],
      deviations: [],
      portions: [
        { id: 'p1', scope: 'L1', status: 'pending' },
        { id: 'p2', scope: 'L4', status: 'pending' },
      ],
    });
    // Skeleton unchanged: ids, titles, goals, dependencies, reads, portion ids.
    expect(durable.waves.map((w) => [w.id, w.units.map((u) => [u.id, u.dependsOn, u.read, u.portions.map((p) => p.id)])])).toEqual(
      working.waves.map((w) => [w.id, w.units.map((u) => [u.id, u.dependsOn, u.read, u.portions.map((p) => p.id)])]),
    );
    expect(durable.decisions).toEqual(working.decisions);
    expect(durable.settings).toEqual(working.settings);
    expect(durable.baseSha).toBe(working.baseSha);
    // `waiting` of a reason other than `gate` is working-layer state.
    expect(durable.waiting).toBeNull();
    const gate = durableLayer(sample({ waiting: { ...sample().waiting!, reason: 'gate' } }));
    expect(gate.waiting?.reason).toBe('gate');
    expect(isDurableLayer(durable)).toBe(true);
    // A resume elsewhere starts from the first unit that is not committed.
    expect(firstUncommittedUnit(durable)).toEqual({ wave: 'w1', unit: 'u2' });
    const all = sample();
    for (const u of all.waves[0]!.units) u.status = 'committed';
    expect(firstUncommittedUnit(all)).toBeNull();
  });
});
