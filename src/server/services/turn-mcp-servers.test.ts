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
  WORKFLOW_STEP_WITHHELD_CLASSES,
} from './context-types/registry.js';
import { POOL, type ContextTypeRow } from './context-types/row.js';
import { HOST_PROJECT_TYPE_ENTRIES } from '../project-types/entries.js';
import {
  PIN_MOUNTED_SERVERS,
  SERVER_MOUNT_CONDITIONS,
  assembleTurnMcpServers,
  turnServerNames,
  type PoolSelector,
  type TurnServerEntry,
} from './turn-mcp-servers.js';
import { projectCapabilitySet } from '../project-types/capabilities.js';
import { resolveHostToolRecord } from '../operations/host-tool-record.js';
import { WORKFLOW_TOOLS, WORKFLOW_TOOLS_SERVER } from '../mcp/workflow-tools.js';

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

type Ct = 'chat' | 'codebase_chat' | 'patch' | 'pages_reader';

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
    workflowStep?: boolean;
    handlers?: Record<string, () => McpServerFactory>;
  } = {},
) {
  const pool = hostPool(opts.extra);
  const out = assembleTurnMcpServers({
    row,
    turn: { parentThreadId: opts.parent ?? null, capabilities: opts.capabilities, peerTurn: opts.peerTurn, workflowStep: opts.workflowStep },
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

/**
 * 2.1.169 (M74 `t6h0l0p3`, M44 `3f5ej79s`, M66 `8icfbtzp`) — a workflow node working
 * in `codebase_chat`: the row names `workflow-tools`, mounted only in a thread with
 * `workflow_step_pin`; there the profile gate takes `transagent` and `runs` away
 * (2.1.198). `peer` stays where the row has it, so `c4s-tools` keeps `ask`.
 */
describe('codebase_chat as the value of a workflow node (M74 2.1.169)', () => {
  const row = CONTEXT_TYPE_REGISTRY.codebase_chat;
  const handlers = {
    'c4s-tools': () => server('c4s-tools', ['ask']),
    'workflow-tools': () => server('workflow-tools', ['get_my_step', 'validate_result', 'submit_result']),
    'brief-tools': () => server('brief-tools', ['get_brief', 'update_brief']),
  };
  const subThread = () => assemble(row, { parent: 'run-thread', workflowStep: true, handlers }).out;

  it('[ac:ac-podwatek-workflow-wartosci-codebase-c-3] a codebase_chat workflow sub-thread has the submit_result tool', () => {
    expect(row.servers).toContain('workflow-tools');
    expect(tools(subThread(), 'workflow-tools')).toEqual(expect.arrayContaining(['submit_result']));
    // Outside a workflow sub-thread (a conversation) the owner's condition keeps it off.
    expect(names(assemble(row, { handlers }).out)).not.toContain('workflow-tools');
  });

  it('[ac:ac-podwatek-workflow-wartosci-codebase-c-4] a codebase_chat workflow sub-thread has the ask tool', () => {
    const out = subThread();
    expect(tools(out, 'c4s-tools')).toEqual(['ask']);
    expect([...turnOperationClasses(row, { workflowStep: true })].sort()).toEqual(['brief', 'peer', 'read', 'write']);
    // The brief tools stay too.
    expect(tools(out, 'brief-tools')).toEqual(['get_brief', 'update_brief']);
  });

  it('[ac:ac-podwatek-workflow-wartosci-chat-ma-w] a chat workflow sub-thread has the ask tool', () => {
    const out = assemble(CONTEXT_TYPE_REGISTRY.chat, { parent: 'run-thread', workflowStep: true, handlers }).out;
    expect(tools(out, 'c4s-tools')).toEqual(['ask']);
  });

  it('[ac:ac-podwatek-workflow-w-wartosci-ktorej-w] a workflow sub-thread of a value whose row has no class peer has no peer-class tool', () => {
    // A row that names c4s-tools but whose `Klasy operacji` have no `peer`.
    const noPeer: ContextTypeRow = { ...CONTEXT_TYPE_REGISTRY.chat, operationClasses: ['read', 'write', 'plan'] };
    const out = assemble(noPeer, { parent: 'run-thread', workflowStep: true, handlers }).out;
    expect(names(out)).not.toContain('c4s-tools');
    expect(out.flatMap((e) => (e.server.tools ?? []).map((t) => t.name))).not.toContain('ask');
    // code_reader: no class peer and no c4s-tools in its row (M62 `m62ctxreg`).
    const codeReader = CONTEXT_TYPE_REGISTRY.code_reader;
    expect(turnOperationClasses(codeReader, { workflowStep: true }).has('peer')).toBe(false);
  });

  /**
   * 2.1.198 (M44 `3f5ej79s`) — a `chat` workflow sub-thread: the real tool names of
   * `transagent-tools` and `run-tools` as the fixtures, so the gate classifies them
   * by their catalog records (`spawn_child_turn` → `transagent`, `run_remote` →
   * `runs`). Checked twice: as the sub-thread really is (parent set — the owners'
   * strip also applies) and with the pin alone (no parent), where only the gate
   * can take the tool away.
   */
  const chatWorkflowHandlers = {
    ...handlers,
    'transagent-tools': () => server('transagent-tools', ['list_plans', 'runTransagent']),
    'run-tools': () => server('run-tools', ['run_remote', 'get_run', 'cancel_run']),
  };
  const allTools = (out: readonly TurnServerEntry[]) => out.flatMap((e) => (e.server.tools ?? []).map((t) => t.name));

  it('[ac:ac-m44-podwatek-workflow-chat-bez-klasy-transagent] a chat workflow sub-thread has no transagent-class tool (runTransagent) in its turn', () => {
    const chat = CONTEXT_TYPE_REGISTRY.chat;
    // Outside a workflow sub-thread the chat turn has it.
    expect(allTools(assemble(chat, { handlers: chatWorkflowHandlers }).out)).toContain('runTransagent');
    const sub = assemble(chat, { parent: 'run-thread', workflowStep: true, handlers: chatWorkflowHandlers }).out;
    expect(allTools(sub)).not.toContain('runTransagent');
    // The gate alone takes it away, without the parent strip of the server's owner.
    const pinOnly = assemble(chat, { workflowStep: true, handlers: chatWorkflowHandlers }).out;
    expect(allTools(pinOnly)).not.toContain('runTransagent');
    expect(turnOperationClasses(chat, { workflowStep: true }).has('transagent')).toBe(false);
  });

  it('[ac:ac-m44-podwatek-workflow-chat-bez-klasy-runs] a chat workflow sub-thread has no runs-class tool (run_remote) in its turn', () => {
    const chat = CONTEXT_TYPE_REGISTRY.chat;
    expect(allTools(assemble(chat, { handlers: chatWorkflowHandlers }).out)).toContain('run_remote');
    const sub = assemble(chat, { parent: 'run-thread', workflowStep: true, handlers: chatWorkflowHandlers }).out;
    expect(allTools(sub)).not.toContain('run_remote');
    const pinOnly = assemble(chat, { workflowStep: true, handlers: chatWorkflowHandlers }).out;
    expect(allTools(pinOnly)).not.toContain('run_remote');
    // Every tool of run-tools is of class `runs`, so the gate drops the server.
    expect(names(pinOnly)).not.toContain('run-tools');
    expect(turnOperationClasses(chat, { workflowStep: true }).has('runs')).toBe(false);
  });

  it('[section:3f5ej79s] [section:t6h0l0p3] a codebase_chat workflow sub-thread keeps c4s-tools.ask (peer is not withheld)', () => {
    expect(WORKFLOW_STEP_WITHHELD_CLASSES).not.toContain('peer');
    expect(row.servers).toContain('c4s-tools');
    expect(turnOperationClasses(row, { workflowStep: true }).has('peer')).toBe(true);
    expect(tools(subThread(), 'c4s-tools')).toEqual(['ask']);
  });

  it('[section:3f5ej79s] in a workflow sub-thread the gate takes only transagent and runs away, in every value', () => {
    expect([...WORKFLOW_STEP_WITHHELD_CLASSES].sort()).toEqual(['runs', 'transagent']);
    const chat = CONTEXT_TYPE_REGISTRY.chat;
    expect(turnOperationClasses(chat).has('transagent')).toBe(true);
    expect(turnOperationClasses(chat).has('runs')).toBe(true);
    const classes = turnOperationClasses(chat, { workflowStep: true });
    expect(classes.has('transagent')).toBe(false);
    expect(classes.has('runs')).toBe(false);
    expect(classes.has('peer')).toBe(true);
    expect([...classes].sort()).toEqual(['brief', 'peer', 'plan', 'read', 'write']);
    for (const row of CONTEXT_TYPE_ROWS) {
      const withPin = turnOperationClasses(row, { workflowStep: true });
      const without = new Set([...turnOperationClasses(row)].filter((c) => c !== 'transagent' && c !== 'runs'));
      expect([...withPin].sort(), row.value).toEqual([...without].sort());
    }
  });
});

/**
 * 2.1.176 (M66 `8icfbtzp`): `workflow-tools` comes from the pin, not from the row —
 * mounted in every value of the registry in a thread with `workflow_step_pin`, a
 * value whose row names no such server (`pages_reader`) included; its tools pass
 * the gate of a read-only row.
 */
describe('workflow-tools from the pin, in every value (M66 2.1.176)', () => {
  const engine = { 'workflow-tools': () => server('workflow-tools', ['get_my_step', 'validate_result', 'submit_result', 'get_run_input', 'get_run_overview', 'get_run_diff']) };

  it('[ac:ac-podwatek-workflow-wartosci-pages-read] a pages_reader workflow sub-thread has the submit_result tool', () => {
    const row = CONTEXT_TYPE_REGISTRY.pages_reader;
    expect(row.servers).not.toContain('workflow-tools');
    const out = assemble(row, { parent: 'run-thread', workflowStep: true, handlers: engine }).out;
    expect(tools(out, 'workflow-tools')).toEqual(['get_my_step', 'validate_result', 'submit_result', 'get_run_input', 'get_run_overview', 'get_run_diff']);
    // Without the pin (a consultation, a conversation) it is not mounted.
    expect(names(assemble(row, { handlers: engine }).out)).not.toContain('workflow-tools');
  });

  it('[section:8icfbtzp] every value of the registry mounts workflow-tools with the pin, and only with it', () => {
    for (const row of CONTEXT_TYPE_ROWS) {
      expect(turnServerNames(row, { parentThreadId: 'p', workflowStep: true }).has('workflow-tools'), row.value).toBe(true);
      expect(turnServerNames(row, { parentThreadId: null }).has('workflow-tools'), row.value).toBe(false);
    }
  });

  /**
   * 2.1.198 (M66 `vk0kul02`, `8icfbtzp`): `get_run_overview` and `get_run_diff`
   * resolve to their catalog rows of class `read`; every row admits `read` and
   * the sub-thread withholds only `transagent` and `runs`, so both tools stay —
   * also in the narrowest rows, `code_reader` and `brief_implementation`.
   */
  it('[ac:ac-m66-podwatek-workflow-ma-get-run-overview] a workflow sub-thread of every registry value has get_run_overview and get_run_diff of workflow-tools', () => {
    for (const tool of ['get_run_overview', 'get_run_diff']) {
      expect(resolveHostToolRecord(tool, { server: 'workflow-tools' })?.opClass, tool).toBe('read');
    }
    const values = CONTEXT_TYPE_ROWS.map((r) => r.value);
    expect(values).toEqual(expect.arrayContaining(['code_reader', 'brief_implementation']));
    for (const row of CONTEXT_TYPE_ROWS) {
      const out = assemble(row, { parent: 'run-thread', workflowStep: true, handlers: engine }).out;
      expect(tools(out, 'workflow-tools'), row.value).toEqual(expect.arrayContaining(['get_run_overview', 'get_run_diff']));
    }
  });

  /**
   * 2.2.10 (M43 `p3th8bt4`, M44 `7q3ny9bb`, M66 `8icfbtzp`): every host
   * `mcp-tool` record is pointed at by a `spec-operation` record, with no
   * exception — the engine's tools, mounted from the pin outside the cells,
   * included: a different mount condition changes the server, not the
   * existence of the operation record. Each tool of `workflow-tools` resolves,
   * in its `internal` channel, to the catalog row whose `internal` renderings
   * name `workflow-tools.<tool>`; all of class `read`, `submit_result` the one
   * write (cell `workflow-runs:write`). The record does not decide presence:
   * the whole set is still mounted in every value of the registry, also in
   * one whose row has no cell of workflow runs.
   */
  it('[ac:ac-kazdy-rekord-mcp-tool-hosta-jest-wska] every tool of workflow-tools resolves to a catalog row that renders it, and the pin still mounts the whole set in every value', () => {
    expect(WORKFLOW_TOOLS).toHaveLength(6);
    for (const tool of WORKFLOW_TOOLS) {
      const record = resolveHostToolRecord(tool, { server: WORKFLOW_TOOLS_SERVER, channel: 'internal' });
      expect(record, tool).toBeDefined();
      expect(record!.renderings?.internal, tool).toContain(`${WORKFLOW_TOOLS_SERVER}.${tool}`);
      expect(record!.opClass, tool).toBe(tool === 'submit_result' ? 'write' : 'read');
    }
    for (const row of CONTEXT_TYPE_ROWS) {
      const out = assemble(row, { parent: 'run-thread', workflowStep: true, handlers: engine }).out;
      expect(tools(out, WORKFLOW_TOOLS_SERVER), row.value).toEqual([...WORKFLOW_TOOLS]);
    }
  });

  /**
   * 2.2.10 (M44 `7q3ny9bb`, M66 `8icfbtzp`): the pin mounts `workflow-tools`
   * outside the row's cells — the exemption covers every tool of the server,
   * though `submit_result` has a record of class `write`. A value whose row
   * admits no write (`pages_reader`, `code_reader`) and the narrowest
   * (`brief_implementation`) get the whole set in a workflow sub-thread, and
   * so does every value of the registry; a write tool of another server is
   * still cut by the same gate.
   */
  it('[section:7q3ny9bb] the pin mounts the whole set outside the cells: pages_reader, code_reader, brief_implementation and every value have submit_result in a workflow sub-thread', () => {
    expect([...PIN_MOUNTED_SERVERS]).toEqual([WORKFLOW_TOOLS_SERVER]);
    const all = ['get_my_step', 'validate_result', 'submit_result', 'get_run_input', 'get_run_overview', 'get_run_diff'];
    for (const value of ['pages_reader', 'code_reader', 'brief_implementation'] as const) {
      const row = CONTEXT_TYPE_REGISTRY[value];
      const out = assemble(row, { parent: 'run-thread', workflowStep: true, handlers: engine }).out;
      expect(tools(out, 'workflow-tools'), value).toEqual(all);
    }
    for (const row of CONTEXT_TYPE_ROWS) {
      const out = assemble(row, { parent: 'run-thread', workflowStep: true, handlers: engine }).out;
      expect(tools(out, 'workflow-tools'), row.value).toEqual(expect.arrayContaining(['submit_result']));
    }
    // The exemption is the pin's, not the class's: `pages_reader` admits no `write`,
    // and a write tool of a gated server is still cut in the same sub-thread.
    const pagesReader = CONTEXT_TYPE_REGISTRY.pages_reader;
    expect(turnOperationClasses(pagesReader, { workflowStep: true }).has('write')).toBe(false);
    const out = assemble(pagesReader, {
      parent: 'run-thread',
      workflowStep: true,
      handlers: { ...engine, 'workspace-tools': () => server('workspace-tools', ['find_references', 'create_tag']) },
    }).out;
    expect(tools(out, 'workspace-tools')).toEqual(['find_references']);
    expect(tools(out, 'workflow-tools')).toEqual(all);
  });
});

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
    // chat (`wszystkie`) and pages_reader (`read`, `plan`) admit `plan`: the tool survives the peer gate.
    for (const ct of ['chat', 'pages_reader'] as const) {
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
    // pages_reader names neither c4s-tools, transagent-tools, run-tools nor spec-skill-tools.
    const ask = mounted('pages_reader');
    for (const n of ['c4s-tools', 'transagent-tools', 'run-tools', 'spec-skill-tools', 'brief-tools', 'patch-tools']) {
      expect(ask, n).not.toContain(n);
    }
    // patch names neither transagent-tools nor run-tools.
    expect(mounted('patch')).not.toContain('transagent-tools');
    expect(mounted('patch')).not.toContain('run-tools');
  });

  it('[ac:ac-watek-brief-nie-ma-serwera-release-to] [section:t6h0l0p3] a codebase_chat thread mounts exactly brief-tools, c4s-tools, code-tools, skill-tools, spec-skill-tools and workspace-tools — no release-tools, no transagent-tools', () => {
    const handlers = { 'code-tools': () => server('code-tools', ['spec_project_release_diff']) };
    const { out, built } = assemble(CONTEXT_TYPE_REGISTRY.codebase_chat, {
      extra: [['notes-tools', ['find_references']]],
      handlers,
      capabilities: new Set(['code-root', 'briefs']),
    });
    expect(names(out)).toEqual(['brief-tools', 'c4s-tools', 'code-tools', 'skill-tools', 'spec-skill-tools', 'workspace-tools']);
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

  it('[section:exchr4q9] [section:m62ctxreg] 2.1.151: transagent-tools needs no `pages` — chat mounts it top-level with any capability set, a child does not; the code_reader row (code-tools, workflow-tools) names no transagent-tools, top-level or child', () => {
    const codebase = projectCapabilitySet(['code-root', 'code-write', 'briefs']);
    const noPages = projectCapabilitySet([]);
    const withPages = projectCapabilitySet(['pages']);
    expect(mounted('chat', { capabilities: withPages })).toContain('transagent-tools');
    expect(mounted('chat', { capabilities: noPages })).toContain('transagent-tools');
    expect(mounted('chat', { capabilities: noPages, parent: 'p' })).not.toContain('transagent-tools');
    // The dispatcher's decision reads the same names (agent-turn: `turnServerNames(...).has(...)`).
    expect(turnServerNames(CONTEXT_TYPE_REGISTRY.chat, { parentThreadId: null, capabilities: noPages }).has('transagent-tools')).toBe(true);
    expect(turnServerNames(CONTEXT_TYPE_REGISTRY.chat, { parentThreadId: 'p', capabilities: noPages }).has('transagent-tools')).toBe(false);
    const codeReader = CONTEXT_TYPE_REGISTRY.code_reader;
    expect(names(assemble(codeReader, { capabilities: codebase }).out)).not.toContain('transagent-tools');
    expect(names(assemble(codeReader, { capabilities: codebase, parent: 'p' }).out)).not.toContain('transagent-tools');
    expect(turnServerNames(codeReader, { parentThreadId: null, capabilities: codebase }).has('transagent-tools')).toBe(false);
    expect(turnServerNames(codeReader, { parentThreadId: 'p', capabilities: codebase }).has('transagent-tools')).toBe(false);
  });

  it('[section:m62ctxreg] the code_reader row mounts no transagent-tools even with a handler for it, in its own turn or a peer turn', () => {
    const codebase = projectCapabilitySet(['code-root', 'code-write', 'briefs']);
    const handlers = { 'transagent-tools': () => server('transagent-tools', ['runTransagent', 'list_briefs']) };
    const codeReader = CONTEXT_TYPE_REGISTRY.code_reader;
    expect(names(assemble(codeReader, { capabilities: codebase, handlers }).out)).not.toContain('transagent-tools');
    expect(names(assemble(codeReader, { capabilities: codebase, handlers, peerTurn: true }).out)).not.toContain('transagent-tools');
  });

  it('[goal:plans-capability] M10 `xb00jvp3`: without `plans` no turn mounts plan-tools (chat, pages_reader); with it both do', () => {
    const noPages = projectCapabilitySet([]);
    const pagesOnly = projectCapabilitySet(['pages']);
    const withPlans = projectCapabilitySet(['pages', 'plans']);
    for (const ct of ['chat', 'pages_reader'] as const) {
      expect(mounted(ct, { capabilities: noPages }), ct).not.toContain('plan-tools');
      expect(mounted(ct, { capabilities: pagesOnly }), ct).not.toContain('plan-tools');
      expect(mounted(ct, { capabilities: withPlans }), ct).toContain('plan-tools');
      expect(turnServerNames(CONTEXT_TYPE_REGISTRY[ct], { parentThreadId: null, capabilities: noPages }).has('plan-tools')).toBe(false);
    }
    // Rigs without a capability set keep the server.
    expect(mounted('chat')).toContain('plan-tools');
  });

  it('[ac:ac-narzedzie-klasy-spoza-klasy-operacji] a tool whose class is outside the row\'s Klasy operacji is cut in a thread of that value', () => {
    const ask = assemble(CONTEXT_TYPE_REGISTRY.pages_reader, { extra: [['writes-only', ['create_tag']]] }).out;
    expect(tools(ask, 'reference-tools')).toEqual(['list_tags']);
    expect(names(ask)).not.toContain('writes-only');
    const chat = assemble(CONTEXT_TYPE_REGISTRY.chat).out;
    expect(tools(chat, 'reference-tools')).toEqual(['list_tags', 'create_tag']);
    // Any row: narrowing the column to `read` cuts the write.
    const readOnly: ContextTypeRow = { ...CONTEXT_TYPE_REGISTRY.chat, operationClasses: ['read'] };
    expect(tools(assemble(readOnly).out, 'reference-tools')).toEqual(['list_tags']);
  });

  it('[ac:ac-w-watku-context-type-pages-reader-nar-2] in a pages_reader thread a plugin server tool without an operationClass declaration is not available', () => {
    const out = assemble(CONTEXT_TYPE_REGISTRY.pages_reader, { extra: [['notes-tools', ['notes_list']]], plugin: ['notes-tools'] }).out;
    expect(names(out)).not.toContain('notes-tools');
    expect(names(assemble(CONTEXT_TYPE_REGISTRY.chat, { extra: [['notes-tools', ['notes_list']]], plugin: ['notes-tools'] }).out)).toContain('notes-tools');
  });

  it('[ac:ac-w-watku-context-type-pages-reader-nar-5] in a pages_reader thread a plugin server registered under a name other than ${type}-tools, without operationClass, is not available', () => {
    const out = assemble(CONTEXT_TYPE_REGISTRY.pages_reader, { extra: [['custom-surface', ['notes_list']]], plugin: ['custom-surface'] }).out;
    expect(names(out)).not.toContain('custom-surface');
  });

  it('[ac:ac-wywolanie-w-profilu-pages-reader-narz] in the pages_reader profile a spec-mutating tool is not mounted, so calling it is an unknown tool', () => {
    const out = assemble(CONTEXT_TYPE_REGISTRY.pages_reader).out;
    const all = out.flatMap((e) => (e.server.tools ?? []).map((t) => t.name));
    expect(all).not.toContain('create_tag');
    expect(all).toContain('list_tags');
  });
});

describe('context-type registry rows (M44 2.1.88)', () => {
  it('[ac:ac-wartosc-wymagajaca-mozliwosci-nieobec] a value requiring a capability the project lacks is not in that project\'s registry', () => {
    // 2.1.89: `chat` and `pages_reader` require `pages` (M05 `iatop5pj`, M02 `6exnmup9`), `code_reader` inherits M62's `code-root`.
    const without = projectContextTypeRows(new Set<string>()).map((r) => r.value);
    expect(without).toEqual([]);
    // 2.1.176: `patch` requires `entities` on top of M23's `pages` (see `rows/patch.ts`),
    // so a project with `pages` alone (skill, writing-style) has no `patch`.
    const withPages = projectContextTypeRows(new Set(['pages'])).map((r) => r.value);
    expect(withPages).toEqual(['chat', 'pages_reader']);
    const withEntities = projectContextTypeRows(new Set(['pages', 'entities'])).map((r) => r.value);
    expect(withEntities).toEqual(['chat', 'patch', 'pages_reader']);
    // 2.1.151 (M74 `b5gyjl4w`): `codebase_chat` (which replaces `brief`) requires `code-root` and `briefs`.
    const withBriefs = projectContextTypeRows(new Set(['pages', 'briefs'])).map((r) => r.value);
    expect(withBriefs).toEqual(['chat', 'pages_reader']);
    const codebaseWithBriefs = projectContextTypeRows(new Set(['code-root', 'briefs'])).map((r) => r.value);
    expect(codebaseWithBriefs).toEqual(['codebase_chat', 'code_reader']);
    expect(codebaseWithBriefs).not.toContain('brief');
    const withCodeRoot = projectContextTypeRows(new Set(['code-root'])).map((r) => r.value);
    expect(withCodeRoot).toEqual(['code_reader']);
    const extra: ContextTypeRow = { ...CONTEXT_TYPE_REGISTRY.chat, value: 'chat', entry: [], requiresCapabilities: ['multi-root'] };
    expect(projectContextTypeRows(new Set(['briefs']), [extra])).toEqual([]);
    expect(projectContextTypeRows(new Set(['multi-root']), [extra])).toEqual([extra]);
  });

  it('[ac:ac-watek-wartosci-z-przypieta-postura-tr] a value with a pinned plan-mode posture runs every turn with planMode true whatever the thread flag', () => {
    expect(effectivePlanMode(CONTEXT_TYPE_REGISTRY.pages_reader, false)).toBe(true);
    expect(effectivePlanMode(CONTEXT_TYPE_REGISTRY.pages_reader, true)).toBe(true);
    expect(effectivePlanMode(CONTEXT_TYPE_REGISTRY.chat, false)).toBe(false);
    expect(effectivePlanMode(CONTEXT_TYPE_REGISTRY.chat, true)).toBe(true);
    expect(effectivePlanMode({ ...CONTEXT_TYPE_REGISTRY.chat, posture: { kind: 'unavailable', reason: 'x' } }, true)).toBe(false);
    // 2.1.176: the posture column decides, not the value — any value whose row
    // pins plan mode runs with planMode true, whatever its name.
    const pinned = { ...CONTEXT_TYPE_REGISTRY.chat, posture: { kind: 'pinned', planMode: true, reason: 'x' } } as const;
    expect(effectivePlanMode(pinned, false)).toBe(true);
    expect(effectivePlanMode({ ...CONTEXT_TYPE_REGISTRY.patch, posture: pinned.posture }, false)).toBe(true);
  });

  it('[section:zvy49ysg] a thread opened without a type gets the value with Wejście: domyślny', () => {
    expect(defaultContextType()).toBe('chat');
    expect(defaultContextType(new Set(['pages']))).toBe('chat');
    // 2.1.151 (M74 `t6h0l0p3`): the default of a Codebase project is `codebase_chat`, not `code_reader`.
    expect(defaultContextType(new Set(['code-root', 'briefs']))).toBe('codebase_chat');
  });

  it('[section:3f5ej79s] Grupy wbudowane (2.1.128): the groups each row keeps', () => {
    expect(rowKeptGroups(CONTEXT_TYPE_REGISTRY.chat)).toEqual(['shell', 'file-read', 'file-write', 'web', 'delegation']);
    for (const ct of ['patch', 'pages_reader'] as const) {
      expect(rowKeptGroups(CONTEXT_TYPE_REGISTRY[ct]), ct).toEqual(['shell', 'file-read', 'file-write', 'delegation']);
    }
    expect(rowKeptGroups(CONTEXT_TYPE_REGISTRY.codebase_chat)).toEqual(['delegation']);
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
    // `code-root` too: the `codebase_chat` row exists only with it. It is used below without its
    // entries, so that `chat` and `ask` stay the one default and the one consultation value.
    const types = [{ slug: 't', capabilities: ['pages', 'briefs', 'code-root'] }];
    const rows = (...r: ContextTypeRow[]) => r;
    const chat = CONTEXT_TYPE_REGISTRY.chat;
    const ask = CONTEXT_TYPE_REGISTRY.pages_reader;
    expect(() => validateContextTypeRegistry(types, rows(ask))).toThrow(ContextTypeRegistryError); // no default
    expect(() => validateContextTypeRegistry(types, rows(chat, { ...chat, value: 'patch' }))).toThrow(/exactly one/);
    expect(() => validateContextTypeRegistry(types, rows(chat, ask, { ...ask, value: 'patch' }))).toThrow(/at most one/);
    // 2.1.96 — a consultation value whose `Klasy operacji` reach beyond {read, plan} is no longer refused:
    // the peer-turn gate narrows them at run time.
    expect(() => validateContextTypeRegistry(types, rows(chat, { ...ask, operationClasses: 'all' }))).not.toThrow();
    expect(() => validateContextTypeRegistry(types, rows(chat, { ...ask, operationClasses: ['read', 'write'] }))).not.toThrow();
    // 2.1.151 (M74 `t6h0l0p3`, M44 `3f5ej79s`) — a consultation value may name `c4s-tools` (as `codebase_chat` does):
    // its pinned/unavailable posture meets the condition, and the peer-turn gate stops the consultation chain.
    expect(() => validateContextTypeRegistry(types, rows(chat, { ...ask, servers: ['c4s-tools'] }))).not.toThrow();
    expect(() => validateContextTypeRegistry(types, rows(chat, { ...ask, servers: ['c4s-tools'], posture: { kind: 'unavailable', reason: 'test' } }))).not.toThrow();
    expect(() => validateContextTypeRegistry(types, rows(chat, { ...ask, posture: { kind: 'follow-thread' } }))).toThrow(/pinned or unavailable/);
    expect(() => validateContextTypeRegistry(types, rows(chat, ask, { ...CONTEXT_TYPE_REGISTRY.codebase_chat, entry: [], promptComposition: { own: [] } }))).toThrow(/no recipe/);
    // 2.1.128 — a row with a subagent keeps `delegation`; a row without one does not.
    const brief: ContextTypeRow = { ...CONTEXT_TYPE_REGISTRY.codebase_chat, entry: [] };
    expect(() => validateContextTypeRegistry(types, rows(chat, ask, { ...brief, builtinGroups: 'none' }))).toThrow(/must keep the delegation group/);
    expect(() => validateContextTypeRegistry(types, rows(chat, ask, { ...brief, builtinGroups: ['web'] }))).toThrow(/must keep the delegation group/);
    expect(() => validateContextTypeRegistry(types, rows(chat, ask, brief))).not.toThrow();
    expect(() => validateContextTypeRegistry(types, rows(chat, ask, { ...brief, subagent: null }))).toThrow(/must not keep the delegation group/);
    // A row without a subagent may keep only the core (as `code_reader` does).
    expect(() => validateContextTypeRegistry(types, rows(chat, ask, { ...brief, subagent: null, builtinGroups: 'none' }))).not.toThrow();
    // M45 `uomqh1pu` — `Subagenci pluginów: przyjmuje` only on a row that brings a subagent;
    // the column is a mandatory declaration.
    expect(() =>
      validateContextTypeRegistry(types, rows(chat, ask, { ...brief, subagent: null, builtinGroups: 'none', pluginSubagents: 'accepts' })),
    ).toThrow(/must reject plugin subagents/);
    expect(() => validateContextTypeRegistry(types, rows(chat, ask, { ...brief, pluginSubagents: 'accepts' }))).not.toThrow();
    expect(() =>
      validateContextTypeRegistry(types, rows(chat, ask, { ...brief, pluginSubagents: undefined as never })),
    ).toThrow(/Subagenci pluginów/);
    // 2.1.193 (M44 `8rnqx0vu`) — a consultation value rejects plugin subagents, even with a subagent of its own.
    expect(ask.subagent).not.toBeNull();
    expect(ask.pluginSubagents).toBe('rejects');
    expect(() => validateContextTypeRegistry(types, rows(chat, { ...ask, pluginSubagents: 'accepts' }))).toThrow(
      /consultation value "pages_reader" accepts plugin subagents/,
    );
    expect(CONTEXT_TYPE_REGISTRY.codebase_chat.pluginSubagents).toBe('rejects');
  });
});

describe('the code_reader row (M62 m62ctxreg, 2.1.89)', () => {
  it('[section:m62ctxreg] [section:7q3ny9bb] code_reader: inherits code-root, no entry, code-tools and workflow-tools as row positions (no pool), posture unavailable, no built-in group kept, class read only, no subagent, no background tasks (2.1.151)', () => {
    const row = CONTEXT_TYPE_REGISTRY.code_reader;
    expect(row.owner).toBe('M62');
    expect(row.requiresCapabilities).toEqual([]);
    expect(row.moduleRequires).toEqual(['code-root']);
    // 2.1.151 (M44 `3f5ej79s`, M74 `t6h0l0p3`): the default and consultation value of a Codebase project is `codebase_chat`.
    expect(row.entry).toEqual([]);
    // 2.1.151 (M62 `m62ctxreg`): `+ code-tools + workflow-tools` — the light value of workflow nodes;
    // `workflow-tools` is mounted only with a step pin. No consultation, skill-write, banka or brief server.
    expect(row.servers).toEqual(['code-tools', 'workflow-tools']);
    for (const server of ['c4s-tools', 'spec-skill-tools', 'transagent-tools', 'brief-tools']) expect(row.servers).not.toContain(server);
    expect(turnServerNames(row, { parentThreadId: null }).has('workflow-tools')).toBe(false);
    expect(turnServerNames(row, { parentThreadId: 'p', workflowStep: true }).has('workflow-tools')).toBe(true);
    expect(row.servers).not.toContain('implementation-tools');
    expect(row.servers).not.toContain('pool');
    expect(row.uiChrome).toBe('overlay');
    expect(row.posture.kind).toBe('unavailable');
    expect(effectivePlanMode(row, true)).toBe(false);
    expect(rowKeptGroups(row)).toEqual([]);
    // 2.1.151: `read` only — neither the peer gate nor the step-pin gate has anything to take away.
    expect(row.operationClasses).toEqual(['read']);
    expect([...turnOperationClasses(row, { peerTurn: true })]).toEqual(['read']);
    expect(row.subagent).toBeNull();
    expect(row.backgroundTasks).toBe('disabled');
    expect(row.threadArtifact).toBeNull();
    // A type pairing `pages` with `code-root` and `briefs` would have two `domyślny` values (`chat`, `codebase_chat`) — refused at start-up.
    expect(() => validateContextTypeRegistry([{ slug: 'both', capabilities: ['pages', 'code-root', 'briefs'] }])).toThrow(/exactly one/);
    // In a Codebase project the row stands next to `codebase_chat`, the one default and consultation value.
    expect(() =>
      validateContextTypeRegistry([{ slug: 'codebase', capabilities: ['code-root', 'briefs'] }], [CONTEXT_TYPE_REGISTRY.codebase_chat, row]),
    ).not.toThrow();
  });

  it('[ac:ac-podwatek-workflow-wartosci-code-reade-4] a workflow sub-thread of code_reader has no tool of a class other than read in its turn', () => {
    const row = CONTEXT_TYPE_REGISTRY.code_reader;
    // The step-pinned turn mounts the row's two servers, nothing that writes, consults or founds a banka.
    const names = turnServerNames(row, { parentThreadId: 'p', workflowStep: true });
    expect(names.has('code-tools')).toBe(true);
    expect(names.has('workflow-tools')).toBe(true);
    for (const server of ['c4s-tools', 'spec-skill-tools', 'transagent-tools', 'brief-tools', 'implementation-tools']) {
      expect(names.has(server), server).toBe(false);
    }
    // The profile gate admits `read` alone, in a plain turn and in a peer turn alike.
    expect([...turnOperationClasses(row)]).toEqual(['read']);
    expect([...turnOperationClasses(row, { peerTurn: true })]).toEqual(['read']);
    // And no built-in tool (no group kept), so nothing outside the catalog writes either.
    expect(rowKeptGroups(row)).toEqual([]);
  });
});

/**
 * 2.1.193 (M57 `rdztxzb8`, M43 `cvxpoeqm`) — a server whose owner conditions its
 * mount on a capability is not mounted in a turn of a project without it: not
 * from the row, not from the pool. The dispatching tools with `project` (M46
 * `cross-project-transagent`, M66 `workflow-dispatch`) ride on exactly this
 * gate — a tool exists only where its server is mounted.
 */
describe('capability-gated server mounts (M57 rdztxzb8, M43 cvxpoeqm)', () => {
  const allCapabilities = projectCapabilitySet([...new Set(HOST_PROJECT_TYPE_ENTRIES.flatMap((t) => [...t.capabilities]))]);
  const none = projectCapabilitySet([]);
  const turnWith = (capabilities: ReadonlySet<string>) => ({ parentThreadId: null, workflowStep: true, capabilities });
  /** The servers whose owner's condition holds with every capability and fails with none. */
  const gated = Object.entries(SERVER_MOUNT_CONDITIONS)
    .filter(([, condition]) => condition(turnWith(allCapabilities)) && !condition(turnWith(none)))
    .map(([name]) => name);

  it('[ac:ac-serwer-narzedzi-renderujacy-operacje] [ac:ac-w-kanale-internal-narzedzie-zlecajace] a capability-gated server is mounted only in a turn of a project with its capability — from the row and from the pool alike', () => {
    expect(gated.length).toBeGreaterThan(0);
    expect(gated).toContain('code-tools');
    const row: ContextTypeRow = { ...CONTEXT_TYPE_REGISTRY.chat, servers: [...gated] };
    for (const name of gated) {
      expect(turnServerNames(row, turnWith(allCapabilities)).has(name), name).toBe(true);
      expect(turnServerNames(row, turnWith(none)).has(name), name).toBe(false);
    }
    // The pool does not bring it back: a pool factory under a gated name is never built without the capability.
    const poolRow: ContextTypeRow = { ...CONTEXT_TYPE_REGISTRY.chat, servers: [POOL] };
    const extra = gated.map((name): [string, string[]] => [name, ['find_references']]);
    const { out, built } = assemble(poolRow, { capabilities: none, workflowStep: true, extra, handlers: {} });
    for (const name of gated) {
      expect(built, name).not.toContain(name);
      expect(names(out), name).not.toContain(name);
    }
    // Per host type: the server is mounted exactly where its owner's condition holds for that type's capabilities.
    for (const type of HOST_PROJECT_TYPE_ENTRIES) {
      const caps = projectCapabilitySet([...type.capabilities]);
      for (const name of gated) {
        expect(turnServerNames(row, turnWith(caps)).has(name), `${type.slug}/${name}`).toBe(
          SERVER_MOUNT_CONDITIONS[name]!(turnWith(caps)),
        );
      }
    }
  });
});
