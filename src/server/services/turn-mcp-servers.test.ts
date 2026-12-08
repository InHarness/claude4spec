import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { createMcpServer, mcpTool } from '../plugin-runtime/index.js';
import type { McpServerFactory } from '../../shared/plugin-host/mcp.js';
import { CONTEXT_TYPE_REGISTRY } from './chat-context.js';
import {
  CONTEXT_TYPE_ROWS,
  ContextTypeRegistryError,
  defaultContextType,
  effectivePlanMode,
  projectContextTypeRows,
  rowKeptGroups,
  rowOperationClasses,
  turnOperationClasses,
  validateContextTypeRegistry,
} from './context-types/registry.js';
import type { ContextTypeRow } from './context-types/row.js';
import { HOST_PROJECT_TYPE_ENTRIES } from '../project-types/entries.js';
import { assembleTurnMcpServers, turnServerNames, type PoolSelector, type TurnServerEntry } from './turn-mcp-servers.js';
import { projectCapabilitySet } from '../project-types/capabilities.js';

/**
 * M44 `317cwhlj` / `3f5ej79s` — the three steps of the turn argument, on the pure
 * assembly the turn handler calls. The fixtures are real `createMcpServer`
 * handles whose tool names are real catalog rows (`list_tags` / `find_references`
 * read-class, `create_tag` write-class), so the profile gate classifies them the
 * way it classifies the production servers.
 */
function server(name: string, tools: string[]): McpServerFactory {
  return createMcpServer({
    name,
    tools: tools.map((t) =>
      mcpTool(t, `${t} fixture`, { x: z.string().optional() }, async () => ({
        content: [{ type: 'text' as const, text: t }],
      })),
    ),
  }) as unknown as McpServerFactory;
}

/** The host pool's factories, by name — each call builds a fresh server. */
const POOL_FACTORIES: ReadonlyArray<readonly [string, string[]]> = [
  ['entity-tools', ['find_references']],
  ['reference-tools', ['list_tags', 'create_tag']],
  ['release-tools', ['list_tags']],
];

/**
 * The host pool as `ProjectPluginHost.buildMcpServers({ include })` hands it
 * over: the selector is applied BEFORE a factory runs, exactly as the real host
 * does, and `built` records every factory that ran.
 */
function hostPool(extra: ReadonlyArray<readonly [string, string[]]> = []) {
  const built: string[] = [];
  const buildPool = (include: PoolSelector): TurnServerEntry[] =>
    [...POOL_FACTORIES, ...extra]
      .filter(([name]) => include(name))
      .map(([name, toolNames]) => {
        built.push(name);
        return { name, server: server(name, toolNames) };
      });
  return { built, buildPool };
}

type Ct = 'chat' | 'brief' | 'patch' | 'ask';

/** Every handler server the turn can build, each a real fixture (read-class tools). */
const HANDLER_NAMES = [
  'plan-tools', 'brief-tools', 'patch-tools', 'c4s-tools', 'transagent-tools',
  'spec-skill-tools', 'run-tools', 'workspace-tools', 'skill-tools',
];
function handlerServers(): Record<string, () => McpServerFactory> {
  return Object.fromEntries(HANDLER_NAMES.map((n) => [n, () => server(n, ['find_references'])]));
}

function assemble(
  row: ContextTypeRow,
  opts: {
    parent?: string | null;
    extra?: ReadonlyArray<readonly [string, string[]]>;
    plugin?: string[];
    capabilities?: ReadonlySet<string>;
    peerTurn?: boolean;
    handlers?: Record<string, () => McpServerFactory>;
  } = {},
) {
  const pool = hostPool(opts.extra);
  const out = assembleTurnMcpServers({
    row,
    turn: { parentThreadId: opts.parent ?? null, capabilities: opts.capabilities, peerTurn: opts.peerTurn },
    buildPool: pool.buildPool,
    handlerServers: { ...handlerServers(), ...opts.handlers },
    pluginServerNames: new Set(opts.plugin ?? []),
  });
  return { out, built: pool.built };
}
const mounted = (ct: Ct, opts: Parameters<typeof assemble>[1] = {}) => names(assemble(CONTEXT_TYPE_REGISTRY[ct], opts).out);

function names(entries: readonly TurnServerEntry[]): string[] {
  return entries.map((e) => e.name).sort();
}

function tools(entries: readonly TurnServerEntry[], name: string): string[] | undefined {
  return entries.find((e) => e.name === name)?.server.tools?.map((t) => t.name);
}

describe('assembleTurnMcpServers — base set ∪ the row\'s Serwery, owner conditions, profile gate (M44 2.1.88)', () => {
  it('[ac:ac-serwer-skill-tools-jest-zamontowany-w] skill-tools is mounted in every value of the registry', () => {
    for (const row of CONTEXT_TYPE_ROWS) {
      expect(names(assemble(row).out), row.value).toContain('skill-tools');
      expect(names(assemble(row, { parent: 'p' }).out), `${row.value} child`).toContain('skill-tools');
    }
  });

  it('[ac:ac-serwer-spec-skill-tools-jest-zamontow] spec-skill-tools is mounted in a thread of a value whose row names it, and in no other — outside a peer turn', () => {
    // The real server's only tool, `update_skill_file`, is a write-class catalog row.
    const handlers = { 'spec-skill-tools': () => server('spec-skill-tools', ['update_skill_file']) };
    for (const row of CONTEXT_TYPE_ROWS) {
      expect(names(assemble(row, { handlers }).out).includes('spec-skill-tools'), row.value).toBe(row.servers.includes('spec-skill-tools'));
    }
    expect(mounted('chat', { handlers })).toContain('spec-skill-tools');
    expect(mounted('patch', { handlers })).toContain('spec-skill-tools');
    // A fresh value whose row names it gets it (when its classes admit the write); without the name it does not.
    const fresh: ContextTypeRow = { ...CONTEXT_TYPE_REGISTRY.chat, servers: ['spec-skill-tools'] };
    expect(names(assemble(fresh, { handlers }).out)).toContain('spec-skill-tools');
    // In a peer turn the same rows do not mount it: the gate leaves it no tool and drops it.
    for (const ct of ['chat', 'patch'] as const) {
      expect(mounted(ct, { handlers, peerTurn: true }), `${ct} peer`).not.toContain('spec-skill-tools');
    }
    expect(names(assemble(fresh, { handlers, peerTurn: true }).out)).not.toContain('spec-skill-tools');
  });

  it('[ac:ac-w-turze-peera-narzedzie-klasy-write-j] in a peer turn a write-class tool is cut, although the row admits that class', () => {
    const chat = CONTEXT_TYPE_REGISTRY.chat;
    expect(rowOperationClasses(chat).has('write')).toBe(true);
    // Outside a peer turn the row's `wszystkie` lets the write through …
    expect(tools(assemble(chat).out, 'reference-tools')).toEqual(['list_tags', 'create_tag']);
    // … in a peer turn of the same value it is cut, the read stays.
    const peer = assemble(chat, { peerTurn: true, extra: [['writes-only', ['create_tag']]] }).out;
    expect(tools(peer, 'reference-tools')).toEqual(['list_tags']);
    expect(names(peer)).not.toContain('writes-only');
    expect(peer.flatMap((e) => (e.server.tools ?? []).map((t) => t.name))).not.toContain('create_tag');
    // The same for a plugin tool without an `operationClass` declaration (class `write`).
    const plugin = assemble(chat, { peerTurn: true, extra: [['notes-tools', ['notes_list']]], plugin: ['notes-tools'] }).out;
    expect(names(plugin)).not.toContain('notes-tools');
    // The effective classes themselves: the intersection with {read, plan}.
    expect([...turnOperationClasses(chat, { peerTurn: true })].sort()).toEqual(['plan', 'read']);
    expect(turnOperationClasses(chat, { peerTurn: false })).toEqual(rowOperationClasses(chat));
  });

  it('[ac:ac-w-turze-peera-narzedzie-klasy-plan-je] in a peer turn a plan-class tool is available when the row admits that class — and the narrowing adds nothing', () => {
    const handlers = { 'plan-tools': () => server('plan-tools', ['list_tags', 'update_plan']) };
    // chat (`wszystkie`) and ask (`read`, `plan`) admit `plan`: the tool survives the peer gate.
    for (const ct of ['chat', 'ask'] as const) {
      const out = assemble(CONTEXT_TYPE_REGISTRY[ct], { handlers, peerTurn: true }).out;
      expect(tools(out, 'plan-tools'), ct).toEqual(expect.arrayContaining(['update_plan']));
    }
    // A row without `plan` does not get it in a peer turn: the server keeps only its read tool.
    const readOnly: ContextTypeRow = { ...CONTEXT_TYPE_REGISTRY.chat, operationClasses: ['read'] };
    expect(tools(assemble(readOnly, { handlers, peerTurn: true }).out, 'plan-tools')).toEqual(['list_tags']);
    expect([...turnOperationClasses(readOnly, { peerTurn: true })]).toEqual(['read']);
  });

  it('[ac:ac-serwer-spoza-zestawu-bazowego-ktorego] a server outside the base set that the row does not name is not mounted — a new value gets the base set only', () => {
    const bare: ContextTypeRow = { ...CONTEXT_TYPE_REGISTRY.chat, servers: [] };
    const { out, built } = assemble(bare);
    expect(names(out)).toEqual(['skill-tools', 'workspace-tools']);
    expect(built).toEqual([]); // no pool factory ran
    // ask names neither c4s-tools, transagent-tools, run-tools nor spec-skill-tools.
    const ask = mounted('ask');
    for (const n of ['c4s-tools', 'transagent-tools', 'run-tools', 'spec-skill-tools', 'brief-tools', 'patch-tools']) {
      expect(ask, n).not.toContain(n);
    }
    // patch names neither transagent-tools nor run-tools.
    expect(mounted('patch')).not.toContain('transagent-tools');
    expect(mounted('patch')).not.toContain('run-tools');
  });

  it('[ac:ac-watek-context-type-brief-ma-zamontowa] [ac:ac-watek-brief-nie-ma-serwera-release-to] a brief thread mounts exactly brief-tools, code-tools, skill-tools and workspace-tools — no release-tools', () => {
    const handlers = { 'code-tools': () => server('code-tools', ['spec_project_release_diff']) };
    const { out, built } = assemble(CONTEXT_TYPE_REGISTRY.brief, {
      extra: [['notes-tools', ['find_references']]],
      handlers,
      capabilities: new Set(['code-root', 'briefs']),
    });
    expect(names(out)).toEqual(['brief-tools', 'code-tools', 'skill-tools', 'workspace-tools']);
    expect(built).toEqual([]); // 2.1.121: the row names no pool server, so no pool factory ran
  });

  it('[section:7q3ny9bb] pula takes the whole pool, and a row-named or base-set server wins a name collision — its pool factory is never built', () => {
    const { out, built } = assemble(CONTEXT_TYPE_REGISTRY.chat, { extra: [['plan-tools', ['list_tags']]] });
    expect(names(out)).toEqual(expect.arrayContaining(['entity-tools', 'reference-tools', 'release-tools']));
    expect(out.filter((e) => e.name === 'plan-tools')).toHaveLength(1);
    expect(tools(out, 'plan-tools')).toEqual(['find_references']);
    expect(built).not.toContain('plan-tools');
  });

  it('[section:exchr4q9] transagent-tools and run-tools follow their owners\' condition: top-level only, even where the row names them', () => {
    expect(mounted('chat')).toEqual(expect.arrayContaining(['transagent-tools', 'run-tools']));
    const child = mounted('chat', { parent: 'parent-1' });
    expect(child).not.toContain('transagent-tools');
    expect(child).not.toContain('run-tools');
    // A pool entry under the name does not slip past the condition either.
    expect(mounted('chat', { parent: 'p', extra: [['run-tools', ['find_references']]] })).not.toContain('run-tools');
  });

  it('[section:exchr4q9] 2.1.121 (M46 `tu1lzvra` removed): transagent-tools needs no `pages` — a top-level code_reader turn of a Codebase project mounts it, a child does not', () => {
    const codebase = projectCapabilitySet(['code-root', 'code-write', 'briefs']);
    const withPages = projectCapabilitySet(['pages']);
    const codeReader = CONTEXT_TYPE_REGISTRY.code_reader;
    expect(names(assemble(codeReader, { capabilities: codebase }).out)).toContain('transagent-tools');
    expect(names(assemble(codeReader, { capabilities: codebase, parent: 'p' }).out)).not.toContain('transagent-tools');
    expect(mounted('chat', { capabilities: withPages })).toContain('transagent-tools');
    // The dispatcher's decision reads the same names (agent-turn: `turnServerNames(...).has(...)`).
    expect(turnServerNames(codeReader, { parentThreadId: null, capabilities: codebase }).has('transagent-tools')).toBe(true);
    expect(turnServerNames(codeReader, { parentThreadId: 'p', capabilities: codebase }).has('transagent-tools')).toBe(false);
  });

  it('[section:m62ctxreg] in a peer turn of code_reader the profile gate cuts runTransagent (class `turn`): a consultation founds no banka', () => {
    const codebase = projectCapabilitySet(['code-root', 'code-write', 'briefs']);
    const handlers = { 'transagent-tools': () => server('transagent-tools', ['runTransagent', 'list_briefs']) };
    const codeReader = CONTEXT_TYPE_REGISTRY.code_reader;
    const own = assemble(codeReader, { capabilities: codebase, handlers }).out;
    expect(tools(own, 'transagent-tools')).toEqual(['runTransagent', 'list_briefs']);
    const peer = assemble(codeReader, { capabilities: codebase, handlers, peerTurn: true }).out;
    expect(tools(peer, 'transagent-tools') ?? []).not.toContain('runTransagent');
  });

  it('[goal:pages-capability] M10 `xb00jvp3`: without `pages` no turn mounts plan-tools (chat, ask); with it both do', () => {
    const noPages = projectCapabilitySet([]);
    const withPages = projectCapabilitySet(['pages']);
    for (const ct of ['chat', 'ask'] as const) {
      expect(mounted(ct, { capabilities: noPages }), ct).not.toContain('plan-tools');
      expect(mounted(ct, { capabilities: withPages }), ct).toContain('plan-tools');
      expect(turnServerNames(CONTEXT_TYPE_REGISTRY[ct], { parentThreadId: null, capabilities: noPages }).has('plan-tools')).toBe(false);
    }
    // Rigs without a capability set keep the server.
    expect(mounted('chat')).toContain('plan-tools');
  });

  it('[ac:ac-narzedzie-klasy-spoza-klasy-operacji] a tool whose class is outside the row\'s Klasy operacji is cut in a thread of that value', () => {
    const ask = assemble(CONTEXT_TYPE_REGISTRY.ask, { extra: [['writes-only', ['create_tag']]] }).out;
    expect(tools(ask, 'reference-tools')).toEqual(['list_tags']);
    expect(names(ask)).not.toContain('writes-only');
    const chat = assemble(CONTEXT_TYPE_REGISTRY.chat).out;
    expect(tools(chat, 'reference-tools')).toEqual(['list_tags', 'create_tag']);
    // Any row: narrowing the column to `read` cuts the write.
    const readOnly: ContextTypeRow = { ...CONTEXT_TYPE_REGISTRY.chat, operationClasses: ['read'] };
    expect(tools(assemble(readOnly).out, 'reference-tools')).toEqual(['list_tags']);
  });

  it('[ac:ac-w-watku-context-type-ask-narzedzie-se-2] in an ask thread a plugin server tool without an operationClass declaration is not available', () => {
    const out = assemble(CONTEXT_TYPE_REGISTRY.ask, { extra: [['notes-tools', ['notes_list']]], plugin: ['notes-tools'] }).out;
    expect(names(out)).not.toContain('notes-tools');
    expect(names(assemble(CONTEXT_TYPE_REGISTRY.chat, { extra: [['notes-tools', ['notes_list']]], plugin: ['notes-tools'] }).out)).toContain('notes-tools');
  });

  it('[ac:ac-w-watku-context-type-ask-narzedzie-se-5] in an ask thread a plugin server registered under a name other than ${type}-tools, without operationClass, is not available', () => {
    const out = assemble(CONTEXT_TYPE_REGISTRY.ask, { extra: [['custom-surface', ['notes_list']]], plugin: ['custom-surface'] }).out;
    expect(names(out)).not.toContain('custom-surface');
  });

  it('[ac:ac-wywolanie-w-profilu-ask-narzedzia-mut] in the ask profile a spec-mutating tool is not mounted, so calling it is an unknown tool', () => {
    const out = assemble(CONTEXT_TYPE_REGISTRY.ask).out;
    const all = out.flatMap((e) => (e.server.tools ?? []).map((t) => t.name));
    expect(all).not.toContain('create_tag');
    expect(all).toContain('list_tags');
  });
});

describe('context-type registry rows (M44 2.1.88)', () => {
  it('[ac:ac-wartosc-wymagajaca-mozliwosci-nieobec] a value requiring a capability the project lacks is not in that project\'s registry', () => {
    // 2.1.89: `chat` and `ask` require `pages` (M05 `iatop5pj`, M11 `6exnmup9`), `code_reader` inherits M62's `code-root`.
    const without = projectContextTypeRows(new Set<string>()).map((r) => r.value);
    expect(without).toEqual([]);
    // 2.1.121 (M23 `jbcb06l2`): `patch` requires `pages` only.
    const withPages = projectContextTypeRows(new Set(['pages'])).map((r) => r.value);
    expect(withPages).toEqual(['chat', 'patch', 'ask']);
    // 2.1.121 (M21 `m21ctxreg`): `brief` adds `code-root` to M21's `briefs` — it lives in the code project.
    const withBriefs = projectContextTypeRows(new Set(['pages', 'briefs'])).map((r) => r.value);
    expect(withBriefs).toEqual(['chat', 'patch', 'ask']);
    const codebaseWithBriefs = projectContextTypeRows(new Set(['code-root', 'briefs'])).map((r) => r.value);
    expect(codebaseWithBriefs).toEqual(['brief', 'code_reader']);
    const withCodeRoot = projectContextTypeRows(new Set(['code-root'])).map((r) => r.value);
    expect(withCodeRoot).toEqual(['code_reader']);
    const extra: ContextTypeRow = { ...CONTEXT_TYPE_REGISTRY.chat, value: 'chat', entry: [], requiresCapabilities: ['multi-root'] };
    expect(projectContextTypeRows(new Set(['briefs']), [extra])).toEqual([]);
    expect(projectContextTypeRows(new Set(['multi-root']), [extra])).toEqual([extra]);
  });

  it('[ac:ac-watek-context-type-ask-wykonuje-kazda] a value with a pinned plan-mode posture runs every turn with planMode true whatever the thread flag', () => {
    expect(effectivePlanMode(CONTEXT_TYPE_REGISTRY.ask, false)).toBe(true);
    expect(effectivePlanMode(CONTEXT_TYPE_REGISTRY.ask, true)).toBe(true);
    expect(effectivePlanMode(CONTEXT_TYPE_REGISTRY.chat, false)).toBe(false);
    expect(effectivePlanMode(CONTEXT_TYPE_REGISTRY.chat, true)).toBe(true);
    expect(effectivePlanMode({ ...CONTEXT_TYPE_REGISTRY.chat, posture: { kind: 'unavailable', reason: 'x' } }, true)).toBe(false);
  });

  it('[section:zvy49ysg] a thread opened without a type gets the value with Wejście: domyślny', () => {
    expect(defaultContextType()).toBe('chat');
    expect(defaultContextType(new Set(['pages']))).toBe('chat');
    expect(defaultContextType(new Set(['code-root']))).toBe('code_reader');
  });

  it('[section:3f5ej79s] Grupy wbudowane (2.1.128): the groups each row keeps', () => {
    expect(rowKeptGroups(CONTEXT_TYPE_REGISTRY.chat)).toEqual(['shell', 'file-read', 'file-write', 'web', 'delegation']);
    for (const ct of ['patch', 'ask'] as const) {
      expect(rowKeptGroups(CONTEXT_TYPE_REGISTRY[ct]), ct).toEqual(['shell', 'file-read', 'file-write', 'delegation']);
    }
    expect(rowKeptGroups(CONTEXT_TYPE_REGISTRY.brief)).toEqual(['delegation']);
    // M62 `m62ctxreg`, M65 `pj3hrslu`: the core only.
    expect(rowKeptGroups(CONTEXT_TYPE_REGISTRY.code_reader)).toEqual([]);
    expect(rowKeptGroups(CONTEXT_TYPE_REGISTRY.brief_implementation)).toEqual([]);
  });

  it('[section:3f5ej79s] a row keeps delegation exactly when it brings a subagent (2.1.92: brief lost Agent/Task and could not reach diff-explore)', () => {
    for (const row of Object.values(CONTEXT_TYPE_REGISTRY)) {
      expect(rowKeptGroups(row).includes('delegation'), row.value).toBe(row.subagent !== null);
    }
  });

  it('[section:8rnqx0vu] start-up validation passes for the host project types and refuses each broken invariant', () => {
    expect(() => validateContextTypeRegistry(HOST_PROJECT_TYPE_ENTRIES)).not.toThrow();
    // `code-root` too: the `brief` row exists only with it (2.1.121).
    const types = [{ slug: 't', capabilities: ['pages', 'briefs', 'code-root'] }];
    const rows = (...r: ContextTypeRow[]) => r;
    const chat = CONTEXT_TYPE_REGISTRY.chat;
    const ask = CONTEXT_TYPE_REGISTRY.ask;
    expect(() => validateContextTypeRegistry(types, rows(ask))).toThrow(ContextTypeRegistryError); // no default
    expect(() => validateContextTypeRegistry(types, rows(chat, { ...chat, value: 'patch' }))).toThrow(/exactly one/);
    expect(() => validateContextTypeRegistry(types, rows(chat, ask, { ...ask, value: 'patch' }))).toThrow(/at most one/);
    // 2.1.96 — a consultation value whose `Klasy operacji` reach beyond {read, plan} is no longer refused:
    // the peer-turn gate narrows them at run time.
    expect(() => validateContextTypeRegistry(types, rows(chat, { ...ask, operationClasses: 'all' }))).not.toThrow();
    expect(() => validateContextTypeRegistry(types, rows(chat, { ...ask, operationClasses: ['read', 'write'] }))).not.toThrow();
    expect(() => validateContextTypeRegistry(types, rows(chat, { ...ask, servers: ['c4s-tools'] }))).toThrow(/consultation server/);
    expect(() => validateContextTypeRegistry(types, rows(chat, { ...ask, posture: { kind: 'follow-thread' } }))).toThrow(/pinned or unavailable/);
    expect(() => validateContextTypeRegistry(types, rows(chat, ask, { ...CONTEXT_TYPE_REGISTRY.brief, promptComposition: { own: [] } }))).toThrow(/no recipe/);
    // 2.1.128 — a row with a subagent keeps `delegation`; a row without one does not.
    const brief = CONTEXT_TYPE_REGISTRY.brief;
    expect(() => validateContextTypeRegistry(types, rows(chat, ask, { ...brief, builtinGroups: 'none' }))).toThrow(/must keep the delegation group/);
    expect(() => validateContextTypeRegistry(types, rows(chat, ask, { ...brief, builtinGroups: ['web'] }))).toThrow(/must keep the delegation group/);
    expect(() => validateContextTypeRegistry(types, rows(chat, ask, brief))).not.toThrow();
    expect(() => validateContextTypeRegistry(types, rows(chat, ask, { ...brief, subagent: null }))).toThrow(/must not keep the delegation group/);
    // A row without a subagent may keep only the core (as `code_reader` does).
    expect(() => validateContextTypeRegistry(types, rows(chat, ask, { ...brief, subagent: null, builtinGroups: 'none' }))).not.toThrow();
  });
});

describe('the code_reader row (M62 m62ctxreg, 2.1.89)', () => {
  it('[section:m62ctxreg] [section:7q3ny9bb] code_reader: inherits code-root, default + consultation, code-tools, spec-skill-tools and transagent-tools as row positions (no pool), posture unavailable, no built-in group kept, classes read + write + turn, no subagent, no background tasks', () => {
    const row = CONTEXT_TYPE_REGISTRY.code_reader;
    expect(row.owner).toBe('M62');
    expect(row.requiresCapabilities).toEqual([]);
    expect(row.moduleRequires).toEqual(['code-root']);
    expect(row.entry).toEqual(['default', 'consultation']);
    // 2.1.96 (M62 `m62ctxreg`): `+ code-tools + spec-skill-tools`; 2.1.121: `+ transagent-tools`.
    // 2.1.122 (M65 `1zgve19j`): `+ workflow-tools`, for the reading nodes of a workflow — mounted only with a step pin.
    expect(row.servers).toEqual(['code-tools', 'spec-skill-tools', 'transagent-tools', 'workflow-tools']);
    expect(turnServerNames(row, { parentThreadId: null }).has('workflow-tools')).toBe(false);
    expect(turnServerNames(row, { parentThreadId: 'p', workflowStep: true }).has('workflow-tools')).toBe(true);
    expect(row.servers).not.toContain('implementation-tools');
    expect(row.servers).not.toContain('pool');
    expect(row.uiChrome).toBe('overlay');
    expect(row.posture.kind).toBe('unavailable');
    expect(effectivePlanMode(row, true)).toBe(false);
    expect(rowKeptGroups(row)).toEqual([]);
    // 2.1.96: `read, write` — the write is the skill package; 2.1.121: `turn` — the
    // brief banka. A peer turn narrows both away.
    expect(row.operationClasses).toEqual(['read', 'write', 'turn']);
    expect([...turnOperationClasses(row, { peerTurn: true })]).toEqual(['read']);
    expect(row.subagent).toBeNull();
    expect(row.backgroundTasks).toBe('disabled');
    expect(row.threadArtifact).toBeNull();
    // A type pairing `pages` with `code-root` would have two `domyślny` values — refused at start-up.
    expect(() => validateContextTypeRegistry([{ slug: 'both', capabilities: ['pages', 'code-root'] }])).toThrow(/exactly one/);
    // The row alone meets the consultation conditions (no c4s-tools, posture unavailable; 2.1.96: classes not checked).
    // ASSUMPTION:dev-0900 — `ask` (M11) carries no requirement yet, so the full code map is not checked here.
    expect(() => validateContextTypeRegistry([{ slug: 'codebase', capabilities: ['code-root'] }], [row])).not.toThrow();
  });
});
