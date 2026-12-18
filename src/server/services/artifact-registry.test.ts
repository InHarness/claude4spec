import { describe, it, expect } from 'vitest';
import {
  ARTIFACT_ENTRY_REQUIRES,
  ARTIFACT_KIND_OF_ROOT_KIND,
  ARTIFACT_READ_FAMILY,
  artifactKindsFor,
  ARTIFACT_ROOT_KIND,
  artifactEntry,
  artifactHeaderContract,
  artifactRegistry,
  artifactRootId,
  bindingAddress,
  type ArtifactKind,
  type ArtifactRootKind,
} from './artifact-registry.js';
import { OWNER_THREAD_ISOLATION, artifactAddressingShape } from '../operations/addressing.js';
import {
  CODE_ROOT_CAPABILITY_NAME,
  CODE_ROOT_KINDS,
  CODE_WRITE_CAPABILITY_NAME,
  KIND_DECLARATIONS,
  SYSTEM_ROOTS,
  SYSTEM_ROOT_KINDS,
  USER_ROOT_KIND_CAPABILITY,
  admittedUserRootKinds,
  codeRootsFor,
  headerContractOf,
} from '../../shared/root-kinds.js';

/**
 * 2.1.8 — M36 `artifactRegistry` (m36reg01, m36bind01, m36csch1). The registry
 * is keyed by ROOT KIND and carries only what the root layer does not ask
 * about: the thread binding and the dangling policy. Directory, header
 * contract, flags and reactions live in the kind's declaration (L13).
 */

const ROOT_KINDS: ArtifactRootKind[] = ['briefs', 'patches', 'plans'];

/** The removed entry fields — none may come back on any entry. */
const REMOVED_FIELDS = [
  'kind',
  'dirConfigKey',
  'rootId',
  'frontmatterType',
  'frontmatterContract',
  'gitPolicy',
  'anchorInjection',
  'sectionIndexed',
];

/**
 * M02 `m02l13001` / M62 `fxwttx2v` — the root registry enumerates its kinds from
 * the declarations: `sources` is one of them. 2.1.169 (M02 `l13model0`): its
 * source is the configuration (like `pages`) — its roots are the
 * `config.roots[]` entries with `kind: sources`, admitted by the `code-root`
 * capability (`USER_ROOT_KIND_CAPABILITY`) — so it is neither a code kind nor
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
    ]);
    for (const [key, decl] of Object.entries(KIND_DECLARATIONS)) expect(decl.kind).toBe(key);

    // Code kinds: every declaration with source `code`, in declaration order.
    expect([...CODE_ROOT_KINDS]).toEqual([
      'plans',
      'briefs',
      'patches',
      'entities',
      'releases',
      'skills',
      'workflow-runs',
    ]);
    expect([...CODE_ROOT_KINDS]).toEqual(
      Object.values(KIND_DECLARATIONS)
        .filter((d) => d.source === 'code')
        .map((d) => d.kind),
    );

    // System kinds: the code kinds without a capability — not `sources` (a configuration kind).
    expect([...SYSTEM_ROOT_KINDS]).toEqual([
      'plans',
      'briefs',
      'patches',
      'entities',
      'releases',
      'skills',
      'workflow-runs',
    ]);
    expect(SYSTEM_ROOT_KINDS as readonly string[]).not.toContain('sources');
    expect(SYSTEM_ROOT_KINDS as readonly string[]).not.toContain('implementations');
    expect(SYSTEM_ROOTS.map((r) => r.kind)).toEqual([...SYSTEM_ROOT_KINDS]);
    for (const root of SYSTEM_ROOTS) {
      expect(root.id).toBe(root.kind);
      expect(root.dir).toBe(`.claude4spec/${root.kind}`);
      expect(root.builtin).toBe(false);
    }

    // `sources` (M62, 2.1.169): source „konfiguracja” — no fixed dir, no name, no gating
    // capability on the declaration; `code-root` admits the kind in `roots[]` instead.
    const sources = KIND_DECLARATIONS.sources;
    expect(sources.source).toBe('config');
    expect(sources.dir).toBeUndefined();
    expect(sources.name).toBeUndefined();
    expect(sources.capability).toBeUndefined();
    expect(USER_ROOT_KIND_CAPABILITY.sources).toBe(CODE_ROOT_CAPABILITY_NAME);
    expect(admittedUserRootKinds(new Set([CODE_ROOT_CAPABILITY_NAME]))).toContain('sources');
    expect(admittedUserRootKinds(new Set(['pages']))).not.toContain('sources');
    expect(sources.reactions).toEqual([]);
    // 2.1.121 (M62 fxwttx2v): the code root is release content (`release` tak).
    expect(sources.flags).toEqual({ release: true, references: false, agentDirectFs: false, zapis: false });

    // No capability registers a code-source root of kind `sources`: the code-source roots
    // are the system roots with or without `code-root` (a code root comes from `roots[]`).
    expect(codeRootsFor(undefined)).toEqual([...SYSTEM_ROOTS]);
    expect(codeRootsFor(new Set())).toEqual([...SYSTEM_ROOTS]);
    expect(codeRootsFor(new Set([CODE_ROOT_CAPABILITY_NAME]))).toEqual([...SYSTEM_ROOTS]);
    // 2.1.115 — `code-write` (M65) brings no root either.
    expect(codeRootsFor(new Set([CODE_ROOT_CAPABILITY_NAME, CODE_WRITE_CAPABILITY_NAME]))).toEqual([...SYSTEM_ROOTS]);
  });
});

describe('M36 artifactRegistry — keyed by root kind (2.1.8)', () => {
  it('[ac:ac-m36-trzyma-artifactregistry-jeden-wp] one entry per root kind (plans / briefs / patches), each carrying only `binding` (mode + contextType + chat_thread column) and `danglingPolicy`', () => {
    // One entry per root kind — and the keys ARE root kinds, not artifact kinds.
    expect(Object.keys(artifactRegistry).sort()).toEqual(['briefs', 'patches', 'plans']);
    for (const key of Object.keys(artifactRegistry)) {
      expect(SYSTEM_ROOT_KINDS as readonly string[]).toContain(key);
    }

    for (const rootKind of ROOT_KINDS) {
      const entry = artifactRegistry[rootKind] as unknown as Record<string, unknown>;
      // Only `binding` and `danglingPolicy`.
      expect(Object.keys(entry).sort(), rootKind).toEqual(['binding', 'danglingPolicy']);
      for (const removed of REMOVED_FIELDS) expect(entry, `${rootKind}.${removed}`).not.toHaveProperty(removed);
      // `binding` = mode + contextType (optional) + threadColumn, nothing else.
      const binding = entry.binding as Record<string, unknown>;
      for (const k of Object.keys(binding)) expect(['mode', 'contextType', 'threadColumn']).toContain(k);
    }

    // The binding matrix (m36bind01).
    expect(artifactRegistry.briefs).toEqual({
      // 2.1.151 (`m36bind01`, M74 `t6h0l0p3`): briefs bind `attach` to `codebase_chat` threads
      // (brief_path nullable) and degrade gracefully when the file is gone.
      binding: { mode: 'attach', contextType: 'codebase_chat', threadColumn: 'brief_path' },
      danglingPolicy: 'graceful-degrade',
    });
    expect(artifactRegistry.patches).toEqual({
      binding: { mode: 'anchor', contextType: 'patch', threadColumn: 'patch_path' },
      danglingPolicy: 'invariant-banner',
    });
    expect(artifactRegistry.plans).toEqual({
      binding: { mode: 'attach', threadColumn: 'plan_path' },
      danglingPolicy: 'graceful-degrade',
    });
    expect(artifactRegistry.plans.binding).not.toHaveProperty('contextType');
  });

  it('[ac:ac-m36-fiksuje-scheme-sekcji-konsumenta] the consumer section schema is root kind + `binding` + `danglingPolicy` + cross-link; directory, header contract, flags and reactions come from the root kind declaration, which each consumer fills', () => {
    for (const rootKind of ROOT_KINDS) {
      // Field "rodzaj korzenia": the key names a root kind with its own L13
      // declaration — a system root in code, hidden, with a markdown file-map
      // entry that carries the header contract.
      const decl = KIND_DECLARATIONS[rootKind];
      expect(decl.kind).toBe(rootKind);
      expect(decl.source).toBe('code');
      expect(decl.sidebar).toBe('hidden');
      const contract = headerContractOf(rootKind);
      expect(contract, rootKind).toBeDefined();
      // Artifacts are out of the release and never section-indexed — the kind says so.
      expect(decl.flags.release).toBe(false);
      expect(decl.reactions).not.toContain('m06-section-indexer');

      // Fields `binding` + `danglingPolicy`: exactly what the entry carries.
      expect(Object.keys(artifactRegistry[rootKind]).sort()).toEqual(['binding', 'danglingPolicy']);

      // Cross-link: the generic REST/read family `/api/artifacts/:kind` resolves
      // the same entry and reads the header contract from the root kind.
      const kind = ARTIFACT_KIND_OF_ROOT_KIND[rootKind];
      expect(ARTIFACT_ROOT_KIND[kind]).toBe(rootKind);
      expect(artifactRootId(kind)).toBe(rootKind);
      expect(artifactEntry(kind)).toBe(artifactRegistry[rootKind]);
      expect(artifactHeaderContract(kind)).toBe(contract);
      expect(Object.keys(ARTIFACT_READ_FAMILY[kind]).sort()).toEqual([
        'getWithReadContract',
        'list',
        'responseBudget',
        'search',
        'threadIsolation',
      ]);
    }

    // M10 fills it with its kind: `plans` — contract with `title` and `applied`
    // mutable, `type`/`created_at`/`created_by` immutable, no `id`.
    const plan = headerContractOf('plans')!;
    expect(plan.type).toBe('plan');
    expect([...plan.mutable].sort()).toEqual(['applied', 'title']);
    expect([...plan.immutable]).toEqual(expect.arrayContaining(['type', 'created_at', 'created_by']));
    expect(plan.immutable).not.toContain('id');
  });
});

/**
 * 2.1.121 — M36 exists in every type (`z89ez33c`); each registry entry is gated
 * by the capability it really uses (`ff7ootuy`).
 */
describe('M36 artifactRegistry — entries gated per capability (2.1.121)', () => {
  it('[section:ff7ootuy] `plans` requires `plans` (2.1.176), `patches` requires `pages`, `briefs` requires `briefs`', () => {
    expect(ARTIFACT_ENTRY_REQUIRES).toEqual({ plans: 'plans', patches: 'pages', briefs: 'briefs' });
  });

  it('[ac:ac-m36-trzyma-artifactregistry-jeden-wp] [section:ff7ootuy] a specification project (pages, plans, no briefs) has the `plans` and `patches` entries and no `briefs` entry', () => {
    expect(artifactKindsFor(new Set(['pages', 'entities', 'multi-root', 'plans'])).sort()).toEqual(['patch', 'plan']);
  });

  it('[ac:ac-m36-trzyma-artifactregistry-jeden-wp] [section:ff7ootuy] `pages` without `plans` brings `patches` and no `plans` entry; `plans` alone brings only `plans`', () => {
    expect(artifactKindsFor(new Set(['pages']))).toEqual(['patch']);
    expect(artifactKindsFor(new Set(['plans']))).toEqual(['plan']);
  });

  it('[ac:ac-m36-trzyma-artifactregistry-jeden-wp] [section:ff7ootuy] a Codebase project (briefs, no pages) has exactly the `briefs` entry', () => {
    expect(artifactKindsFor(new Set(['code-root', 'code-write', 'briefs']))).toEqual(['brief']);
  });

  it('[section:z89ez33c] a project with no capability has no entry; one with all three has all three', () => {
    expect(artifactKindsFor(new Set())).toEqual([]);
    expect(artifactKindsFor(new Set(['pages', 'briefs', 'plans'])).sort()).toEqual(['brief', 'patch', 'plan']);
  });
});

/**
 * 2.1.13 — M36 keeps the binding matrix but loses its own parameter-shape rule.
 * The matrix supplies the address (which artifact is pinned to the thread); the
 * shape of the addressing parameter belongs to M43 `explicit-addressing`.
 */
describe('M36 binding matrix supplies the address, M43 shapes the parameter (2.1.13)', () => {
  const KINDS: ArtifactKind[] = ['brief', 'patch', 'plan'];
  const thread = { briefPath: 'b.md', patchPath: 'p.md', planPath: 'plan.md' };

  it('[section:m36bind01] the internal rendering takes each kind\'s address from its chat_thread column; nothing pinned → no address', () => {
    expect(bindingAddress('brief', thread)).toBe('b.md');
    expect(bindingAddress('patch', thread)).toBe('p.md');
    expect(bindingAddress('plan', thread)).toBe('plan.md');
    const empty = { briefPath: null, patchPath: null, planPath: null };
    for (const kind of KINDS) expect(bindingAddress(kind, empty), kind).toBeNull();
    expect(bindingAddress('plan', { ...empty, planPath: '' })).toBeNull();
  });

  it('[section:m36bind01] the matrix carries no parameter-shape rule: entries hold only binding (mode, contextType, threadColumn) and danglingPolicy, and the shape comes from explicit-addressing', () => {
    for (const rootKind of ROOT_KINDS) {
      const entry = artifactRegistry[rootKind] as unknown as Record<string, unknown>;
      expect(Object.keys(entry).sort(), rootKind).toEqual(['binding', 'danglingPolicy']);
      for (const k of Object.keys(entry.binding as object)) {
        expect(['mode', 'contextType', 'threadColumn'], `${rootKind}.binding.${k}`).toContain(k);
      }
    }
    // The shape follows the OWNER's declaration, not the matrix's anchor /
    // attach mode: all three are absent only because their owners — M10, M21
    // (2.1.14) and M23 (2.1.193) — declare isolation; without a declaration the
    // shape falls back to the optional default whatever the binding mode.
    expect(Object.keys(OWNER_THREAD_ISOLATION).sort()).toEqual(['brief', 'patch', 'plan']);
    expect(artifactAddressingShape('brief', 'internal')).toBe('absent');
    expect(artifactAddressingShape('brief', 'internal', {})).toBe('optional');
    expect(artifactAddressingShape('patch', 'internal')).toBe('absent');
    expect(artifactAddressingShape('patch', 'internal', {})).toBe('optional');
    expect(artifactAddressingShape('plan', 'internal')).toBe('absent');
    expect(artifactAddressingShape('plan', 'internal', {})).toBe('optional');
    for (const kind of KINDS) {
      expect(artifactAddressingShape(kind, 'rest'), kind).toBe('required');
    }
  });

  it('[section:jg79a7q4] one source of the address for all three kinds: each kind reads its own column of the same thread, never another kind\'s', () => {
    const columns = KINDS.map((kind) => artifactEntry(kind).binding.threadColumn);
    expect(new Set(columns).size).toBe(KINDS.length);
    // A thread pinned to a brief and a plan at once (per-kind columns coexist):
    const both = { briefPath: 'b.md', patchPath: null, planPath: 'plan.md' };
    expect(bindingAddress('brief', both)).toBe('b.md');
    expect(bindingAddress('plan', both)).toBe('plan.md');
    expect(bindingAddress('patch', both)).toBeNull();
  });
});
