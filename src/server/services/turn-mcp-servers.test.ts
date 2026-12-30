import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { createMcpServer, mcpTool } from '../plugin-runtime/index.js';
import type { McpServerFactory, McpToolOperationClass } from '../../shared/plugin-host/mcp.js';
import type { CellMode } from '../../shared/project-types.js';
import { CONTEXT_TYPE_REGISTRY } from './chat-context.js';
import {
  CONTEXT_TYPE_ROWS,
  ContextTypeRegistryError,
  defaultContextType,
  dispatchRowsOf,
  effectivePlanMode,
  projectContextTypeRows,
  rowKeptGroups,
  rowRestoredTools,
  validateContextTypeRegistry,
} from './context-types/registry.js';
import type { ContextTypeRow } from './context-types/row.js';
import { HOST_PROJECT_TYPE_ENTRIES } from '../project-types/entries.js';
import { projectCapabilitySet } from '../project-types/capabilities.js';
import {
  PIN_MOUNTED_SERVERS,
  assembleTurnMcpServers,
  turnDeclaresTargetParam,
  turnOperationPresent,
  turnProjectCells,
  turnSpecExploreProjectReads,
  type PoolSelector,
  type TurnMountContext,
  type TurnServerEntry,
} from './turn-mcp-servers.js';
import { hostOperationCells, pluginToolCell, turnToolCell } from '../operations/profile-gate.js';
import { CATALOG } from '../operations/catalog.js';
import { WORKFLOW_TOOLS, WORKFLOW_TOOLS_SERVER } from '../mcp/workflow-tools.js';
import { markBriefImplementedCommand } from '../../bin/c4s/commands/mark-brief-implemented.js';
import { buildDispatchToolsServer, DISPATCH_TOOLS_SERVER } from '../mcp/dispatch-tools.js';
import { buildTransagentToolsServer } from '../mcp/transagent-tools.js';
import type { TransagentDispatcher } from './transagent-dispatcher.js';
import { typeItemsOf } from '../project-types/registry.js';

/**
 * 2.2.8 (brief §3.2, M44 `317cwhlj` / `3f5ej79s` / `7q3ny9bb` / `sf7rtxwi`, M77
 * `n9aokqj2`) — the turn's tools in five steps, on the pure assembly the turn
 * handler calls. The fixtures are real `createMcpServer` handles whose tool
 * names are real catalog rows, so the cell filter finds their records the way
 * it finds the production servers' records.
 */
function server(name: string, tools: Array<string | [string, McpToolOperationClass]>): McpServerFactory {
  return createMcpServer({
    name,
    tools: tools.map((t) => {
      const [toolName, operationClass] = typeof t === 'string' ? [t, undefined] : t;
      return mcpTool(
        toolName,
        `${toolName} fixture`,
        { x: z.string().optional() },
        async () => ({ content: [{ type: 'text' as const, text: toolName }] }),
        undefined,
        operationClass,
      );
    }),
  }) as unknown as McpServerFactory;
}

/** The host pool's factories, by name — each call builds a fresh server. */
const POOL_FACTORIES: ReadonlyArray<readonly [string, string[]]> = [
  ['entity-tools', ['find_references', 'describe_entity_type']],
  ['reference-tools', ['list_tags', 'create_tag']],
  ['release-tools', ['release_list', 'release_create', 'release_update']],
];

/**
 * The host pool as `ProjectPluginHost.buildMcpServers({ include })` hands it
 * over: the selector is applied BEFORE a factory runs, and `built` records
 * every factory that ran.
 */
function hostPool(extra: ReadonlyArray<readonly [string, Array<string | [string, McpToolOperationClass]>]> = []) {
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

/** The handler's host servers, each with real tool names of its catalog rows. */
const HANDLERS: Record<string, string[]> = {
  'plan-tools': ['get_plan', 'update_plan'],
  'brief-tools': ['list_briefs', 'get_brief', 'update_brief', 'list_brief_versions', 'get_brief_version'],
  'patch-tools': ['get_patch', 'mark_patch_applied', 'mark_patch_rejected'],
  'c4s-tools': ['ask'],
  'transagent-tools': ['runTransagent', 'list_plans', 'list_patches'],
  'spec-skill-tools': ['update_skill_file'],
  'run-tools': ['run_remote', 'get_run', 'cancel_run'],
  'code-tools': ['get_code_file', 'spec_project_release_diff'],
  'workspace-tools': ['list_projects'],
  'skill-tools': ['list_skills', 'load_skill_file'],
  [WORKFLOW_TOOLS_SERVER]: [...WORKFLOW_TOOLS],
};
function handlerServers(): Record<string, () => McpServerFactory> {
  return Object.fromEntries(Object.entries(HANDLERS).map(([n, tools]) => [n, () => server(n, tools)]));
}

/** A Specification project: pages, entities, plans, patches (the every-type subjects are added by the assembly). */
const SPEC_CAPS = projectCapabilitySet(['pages', 'entities', 'plans', 'patches']);
/** A Codebase project. */
const CODE_CAPS = projectCapabilitySet(['sources', 'briefs', 'commands']);
/** The type's modes toward others (as the host entries give them). */
const OTHERS: Readonly<Record<string, CellMode>> = {
  'consultations:dispatch': 'open',
  'threads:dispatch': 'open',
  'pages:read': 'open',
  'entities:read': 'open',
  'releases:read': 'pick',
  'patches:write': 'pick',
  'skills:read': 'pick',
};

type TurnOpts = Partial<TurnMountContext> & {
  extra?: ReadonlyArray<readonly [string, Array<string | [string, McpToolOperationClass]>]>;
  plugin?: string[];
  overlay?: string[];
  /** Handler servers replacing those of {@link HANDLERS}, by name; `null` = the builder mounts nothing. */
  handlers?: Record<string, string[] | null>;
};

function assemble(row: ContextTypeRow, opts: TurnOpts = {}) {
  const { extra, plugin, overlay, handlers, ...turn } = opts;
  const pool = hostPool(extra);
  const out = assembleTurnMcpServers({
    row,
    turn: { parentThreadId: null, capabilities: SPEC_CAPS, others: OTHERS, projectId: 'p1', ...turn },
    buildPool: pool.buildPool,
    handlerServers: {
      ...handlerServers(),
      ...Object.fromEntries(Object.entries(handlers ?? {}).map(([n, t]) => [n, () => (t ? server(n, t) : null)])),
    },
    pluginServerNames: new Set([...(plugin ?? []), ...(overlay ?? [])]),
    overlayServerNames: new Set(overlay ?? []),
  });
  return { out, built: pool.built };
}

const names = (entries: readonly TurnServerEntry[]) => entries.map((e) => e.name).sort();
const tools = (entries: readonly TurnServerEntry[], name: string) =>
  entries.find((e) => e.name === name)?.server.tools?.map((t) => t.name);
const allTools = (entries: readonly TurnServerEntry[]) => entries.flatMap((e) => (e.server.tools ?? []).map((t) => t.name));
const rowSelfHas = (row: ContextTypeRow, cell: string) => (row.cells.self as readonly string[]).includes(cell);

const chat = CONTEXT_TYPE_REGISTRY.chat;
const pagesReader = CONTEXT_TYPE_REGISTRY.pages_reader;
const codebaseChat = CONTEXT_TYPE_REGISTRY.codebase_chat;
const codeReader = CONTEXT_TYPE_REGISTRY.code_reader;

describe('step 1 — a tool is in the turn when its cell passes presence (brief §3.2)', () => {
  it('[section:3f5ej79s] a host tool with a record whose cell the row passes is present', () => {
    const out = assemble(chat).out;
    expect(tools(out, 'reference-tools')).toEqual(['list_tags', 'create_tag']);
    expect(tools(out, 'entity-tools')).toEqual(['find_references', 'describe_entity_type']);
  });

  it('[section:3f5ej79s] a host tool without a catalog record has no cell and is not let through (fail closed)', () => {
    expect(CATALOG.get('zz_unrecorded_probe')).toBeUndefined();
    const out = assemble(chat, { extra: [['scratch-tools', ['zz_unrecorded_probe']], ['mixed-tools', ['list_tags', 'zz_unrecorded_probe']]] }).out;
    expect(names(out)).not.toContain('scratch-tools');
    expect(tools(out, 'mixed-tools')).toEqual(['list_tags']);
  });

  it('[section:3f5ej79s] a host row missing przedmiot or dzialanie has no cell record', () => {
    const cells = hostOperationCells();
    for (const op of CATALOG.list()) {
      if (op.contributedBy === 'plugin') continue;
      expect(cells[op.name] !== undefined, op.name).toBe(op.przedmiot !== undefined && op.dzialanie !== undefined);
    }
  });

  it('[ac:ac-m44-bramka-describe-entity-type-klasa-read] 3.6-01: describe_entity_type of entity-tools takes entities:read from the describe_types record and is in a pages_reader turn', () => {
    // No row of its own name: the record is the one whose `internal` renderings name it.
    expect(CATALOG.get('describe_entity_type')).toBeUndefined();
    const record = CATALOG.get('describe_types');
    expect([record?.przedmiot, record?.dzialanie]).toEqual(['entities', 'read']);
    expect(record?.renderings?.internal).toContain('entity-tools.describe_entity_type');
    expect(turnToolCell({ name: 'describe_entity_type' }, { server: 'entity-tools' })).toMatchObject({
      przedmiot: 'entities',
      dzialanie: 'read',
    });
    // pages_reader passes entities:read and no entities:write: the read stays, no class or overlay rule involved.
    const out = assemble(pagesReader).out;
    expect(tools(out, 'entity-tools')).toEqual(['find_references', 'describe_entity_type']);
    // The rendering speaks only for its own server: the same name elsewhere has no record and no cell.
    const elsewhere = assemble(pagesReader, { extra: [['entity-tools-x', ['describe_entity_type']]] }).out;
    expect(names(elsewhere)).not.toContain('entity-tools-x');
  });

  it('3.6-01 / 3.6-03: describe_types takes entities:read, list_plans takes plans:read', () => {
    const cells = hostOperationCells();
    expect(cells.describe_types).toMatchObject({ przedmiot: 'entities', dzialanie: 'read' });
    expect(cells.list_plans).toMatchObject({ przedmiot: 'plans', dzialanie: 'read' });
  });

  it('[section:m10mcp00] 3.6-03: list_plans of transagent-tools takes plans:read from its record — its own cell decides, beside the dispatch it serves', () => {
    // No row of its own server: the record `list_plans` names the rendering in `internal`.
    const record = CATALOG.get('list_plans');
    expect([record?.przedmiot, record?.dzialanie]).toEqual(['plans', 'read']);
    expect(record?.renderings?.internal).toContain('transagent-tools.list_plans');
    expect(turnToolCell({ name: 'list_plans' }, { server: 'transagent-tools' })).toMatchObject({
      przedmiot: 'plans',
      dzialanie: 'read',
    });
    // The orchestrator's chat turn passes plans:read: the list is there with runTransagent.
    expect(tools(assemble(chat).out, 'transagent-tools')).toEqual(expect.arrayContaining(['runTransagent', 'list_plans']));
    // Level 1: a project without `plans` — plans:read fails, runTransagent stays alone.
    const noPlans = assemble(chat, { capabilities: projectCapabilitySet(['pages', 'entities', 'patches']) }).out;
    expect(tools(noPlans, 'transagent-tools')).toEqual(['runTransagent', 'list_patches']);
    // Level 4: a row whose self passes threads:dispatch but not plans:read — the list goes, the dispatch stays.
    const withoutPlansRead: ContextTypeRow = {
      ...chat,
      cells: { ...chat.cells, self: ['pages:read', 'patches:read', 'entities:read', 'threads:dispatch'] },
    };
    expect(tools(assemble(withoutPlansRead).out, 'transagent-tools')).toEqual(['runTransagent', 'list_patches']);
    // Companion of spawn_child_turn (record list-plans, brief §5.4): without threads:dispatch the list does not
    // reach the turn — not in a delegated chat thread, not in pages_reader, though both pass plans:read.
    const delegated = assemble(chat, { parentThreadId: null, delegatedBy: 'ws/p0/t1' }).out;
    expect(allTools(delegated)).not.toContain('list_plans');
    expect(names(delegated)).not.toContain('transagent-tools');
    const reader = assemble(pagesReader).out;
    expect(tools(reader, 'transagent-tools')).toBeUndefined();
  });

  it('[section:exchr4q9] [section:sf7rtxwi] [section:mt47zj15] 3.6-02: in a top-level, undelegated chat thread runTransagent takes threads:dispatch from spawn_child_turn', () => {
    // The cell comes from the record its rendering points at: runTransagent has no row of its own name.
    expect(CATALOG.get('runTransagent')).toBeUndefined();
    expect(CATALOG.get('spawn_child_turn')?.renderings?.internal).toContain('transagent-tools.runTransagent');
    expect(turnToolCell({ name: 'runTransagent' }, { server: 'transagent-tools' })).toMatchObject({
      przedmiot: 'threads',
      dzialanie: 'dispatch',
    });
    // chat's self passes threads:dispatch.
    expect(chat.cells.self).toContain('threads:dispatch');

    // parent_thread_id IS NULL and delegated_by IS NULL: present, through the assembly alone.
    const top = assemble(chat, { parentThreadId: null, delegatedBy: null }).out;
    expect(tools(top, 'transagent-tools')).toEqual(expect.arrayContaining(['runTransagent']));
    expect(turnOperationPresent(chat, { parentThreadId: null, capabilities: SPEC_CAPS }, 'spawn_child_turn')).toBe(true);

    // Delegated thread (the depth guard): the modifier subtracts threads:dispatch.
    const delegated = assemble(chat, { parentThreadId: null, delegatedBy: 'ws/p0/t1' }).out;
    expect(allTools(delegated)).not.toContain('runTransagent');
    expect(names(delegated)).not.toContain('transagent-tools');
    // 2.2.18 (M72 `0n2vkgtm`): a workflow sub-thread loses it only for a node with enableTransagent: false.
    const subThread = assemble(chat, { parentThreadId: 'run', workflowStep: true, workflowStepNoTransagent: true }).out;
    expect(allTools(subThread)).not.toContain('runTransagent');
    expect(names(subThread)).not.toContain('transagent-tools');

    // codebase_chat has no threads:dispatch cell: no runTransagent, no transagent-tools (brief §3.1).
    expect(codebaseChat.cells.self).not.toContain('threads:dispatch');
    const codebase = assemble(codebaseChat, { capabilities: CODE_CAPS }).out;
    expect(allTools(codebase)).not.toContain('runTransagent');
    expect(names(codebase)).not.toContain('transagent-tools');
    expect(turnOperationPresent(codebaseChat, { parentThreadId: null, capabilities: CODE_CAPS }, 'spawn_child_turn')).toBe(false);
  });

  it('[section:t6h0l0p3] [section:aaico1m4] 2.2.38: codebase_chat passes releases:write — release-tools carries release_create and release_update outside plan mode; runTransagent stays absent', () => {
    // The row's self, exactly (M74 `t6h0l0p3`, 2.2.38): nothing but `releases:write` was added.
    expect(codebaseChat.cells.self).toEqual(['*:read', 'briefs:write', 'releases:write', 'skills:write']);
    expect(codebaseChat.cells.others).toEqual(['consultations:dispatch', 'releases:read']);
    for (const op of ['release_create', 'release_update']) {
      expect(hostOperationCells()[op], op).toMatchObject({ przedmiot: 'releases', dzialanie: 'write' });
    }
    const codebase = assemble(codebaseChat, { capabilities: CODE_CAPS }).out;
    expect(tools(codebase, 'release-tools')).toEqual(['release_list', 'release_create', 'release_update']);
    expect(turnOperationPresent(codebaseChat, { parentThreadId: null, capabilities: CODE_CAPS }, 'release_create')).toBe(true);
    expect(turnOperationPresent(codebaseChat, { parentThreadId: null, capabilities: CODE_CAPS }, 'release_update')).toBe(true);
    expect(allTools(codebase)).not.toContain('runTransagent');
    // code_reader has no releases:write: no release write in its turn.
    expect(allTools(assemble(codeReader, { capabilities: CODE_CAPS }).out)).not.toContain('release_create');
  });

  it('[section:01ytpznn] [section:m21ctxreg] 3.6-04: a host tool with a briefs:write record is in a value whose self passes briefs:write', () => {
    const BRIEF_TOOLS = ['list_briefs', 'get_brief', 'update_brief', 'list_brief_versions', 'get_brief_version'];
    // The write tool takes briefs:write from the record its `internal` rendering names.
    const record = CATALOG.get('update_brief');
    expect([record?.przedmiot, record?.dzialanie]).toEqual(['briefs', 'write']);
    expect(record?.renderings?.internal).toContain('brief-tools.update_brief');
    expect(turnToolCell({ name: 'update_brief' }, { server: 'brief-tools' })).toMatchObject({
      przedmiot: 'briefs',
      dzialanie: 'write',
    });

    // codebase_chat of a Codebase project passes briefs:write: brief-tools carries its five tools, the write one included.
    expect(codebaseChat.cells.self).toContain('briefs:write');
    const codebase = assemble(codebaseChat, { capabilities: CODE_CAPS }).out;
    expect(tools(codebase, 'brief-tools')).toEqual(BRIEF_TOOLS);
    expect(turnOperationPresent(codebaseChat, { parentThreadId: null, capabilities: CODE_CAPS }, 'update_brief')).toBe(true);
    // mark_brief_implemented (briefs:write too) is not a brief-tools position: codebase_chat's except leaves it out.
    const withImpl = assemble(codebaseChat, {
      capabilities: CODE_CAPS,
      extra: [['implementation-tools', ['mark_brief_implemented']]],
    }).out;
    expect(allTools(withImpl)).not.toContain('mark_brief_implemented');

    // code_reader passes no briefs:write (nor briefs:read): no brief tool, no brief-tools server.
    expect(rowSelfHas(codeReader, 'briefs:write')).toBe(false);
    const reader = assemble(codeReader, { capabilities: CODE_CAPS }).out;
    expect(names(reader)).not.toContain('brief-tools');
    for (const t of BRIEF_TOOLS) expect(allTools(reader)).not.toContain(t);
    expect(turnOperationPresent(codeReader, { parentThreadId: null, capabilities: CODE_CAPS }, 'update_brief')).toBe(false);

    // brief_implementation passes briefs:write: mark_brief_implemented of implementation-tools is in its turn.
    const impl = CONTEXT_TYPE_REGISTRY.brief_implementation;
    expect(impl.cells.self).toContain('briefs:write');
    const implOut = assemble(impl, {
      capabilities: CODE_CAPS,
      parentThreadId: 'run',
      workflowStep: true,
      extra: [['implementation-tools', ['mark_brief_implemented']]],
    }).out;
    expect(tools(implOut, 'implementation-tools')).toEqual(['mark_brief_implemented']);

    // 2.2.18 (M44 `sf7rtxwi`): the consultation-turn modifier keeps only *:read, so briefs:write goes —
    // a consultation of a Codebase project runs in code_reader (no brief cell at all), and even a
    // codebase_chat row in a consultation turn would keep only the brief reads.
    const consultation = assemble(codeReader, { capabilities: CODE_CAPS, peerTurn: true }).out;
    expect(names(consultation)).not.toContain('brief-tools');
    expect(turnOperationPresent(codeReader, { parentThreadId: null, capabilities: CODE_CAPS, peerTurn: true }, 'update_brief')).toBe(false);
    const peer = assemble(codebaseChat, { capabilities: CODE_CAPS, peerTurn: true }).out;
    expect(allTools(peer)).not.toContain('update_brief');
    expect(turnOperationPresent(codebaseChat, { parentThreadId: null, capabilities: CODE_CAPS, peerTurn: true }, 'update_brief')).toBe(false);

    // A Codebase project without `briefs` (level 1): the cell fails presence, brief-tools is not mounted.
    const noBriefs = assemble(codebaseChat, { capabilities: projectCapabilitySet(['sources', 'commands']) }).out;
    expect(names(noBriefs)).not.toContain('brief-tools');
  });

  it('[ac:ac-narzedzie-hosta-ktorego-komorka-nie-p-2] [section:n9aokqj2] [section:v11xnvt3] 3.6-06 level 1: a host tool whose cell fails presence in the project is not in the turn', () => {
    // The same row (chat passes plans:read / plans:write under `*:read` / `*:write`) in a project with and without `plans`.
    expect(rowSelfHas(chat, '*:write')).toBe(true);
    expect(tools(assemble(chat).out, 'plan-tools')).toEqual(['get_plan', 'update_plan']);
    const noPlans = assemble(chat, { capabilities: projectCapabilitySet(['pages', 'entities', 'patches']) }).out;
    expect(names(noPlans)).not.toContain('plan-tools');
    expect(allTools(noPlans)).not.toContain('get_plan');
    expect(allTools(noPlans)).not.toContain('update_plan');
    // A Codebase project has no `pages`/`plans`, so plan-tools has nothing left.
    expect(names(assemble(codebaseChat, { capabilities: CODE_CAPS }).out)).not.toContain('plan-tools');
  });

  it('[ac:ac-narzedzie-hosta-ktorego-komorka-nie-p-3] [section:n9aokqj2] [section:v11xnvt3] 3.6-06 level 4: a host tool whose cell fails the row of the thread\'s context type is not in the turn', () => {
    // The same project (SPEC_CAPS has `entities`): chat passes entities:write (`*:write`), pages_reader does not.
    expect(rowSelfHas(chat, '*:write')).toBe(true);
    expect(rowSelfHas(pagesReader, 'entities:write') || rowSelfHas(pagesReader, '*:write')).toBe(false);
    expect(tools(assemble(chat).out, 'reference-tools')).toEqual(['list_tags', 'create_tag']);
    const reader = assemble(pagesReader).out;
    expect(tools(reader, 'reference-tools')).toEqual(['list_tags']);
    expect(allTools(reader)).not.toContain('create_tag');
    expect(turnOperationPresent(pagesReader, { parentThreadId: null, capabilities: SPEC_CAPS }, 'create_tag')).toBe(false);
  });

  it('[section:n9aokqj2] [section:v11xnvt3] 3.6-06 level 1: plan tools are absent in a project without plans', () => {
    const cells = hostOperationCells();
    expect(cells.get_plan).toMatchObject({ przedmiot: 'plans', dzialanie: 'read' });
    expect(cells.update_plan).toMatchObject({ przedmiot: 'plans', dzialanie: 'write' });
    // The same chat row passes plans:read and plans:write: with `plans` the server carries both tools.
    expect(tools(assemble(chat).out, 'plan-tools')).toEqual(['get_plan', 'update_plan']);
    expect(turnOperationPresent(chat, { parentThreadId: null, capabilities: SPEC_CAPS }, 'update_plan')).toBe(true);
    // A Specification project without `plans`: the project lacks the subject, no plan tool, no plan-tools server.
    const noPlansCaps = projectCapabilitySet(['pages', 'entities', 'patches']);
    const out = assemble(chat, { capabilities: noPlansCaps }).out;
    expect(names(out)).not.toContain('plan-tools');
    for (const t of ['get_plan', 'update_plan', 'list_plans']) expect(allTools(out), t).not.toContain(t);
    for (const op of ['get_plan', 'update_plan']) {
      expect(turnOperationPresent(chat, { parentThreadId: null, capabilities: noPlansCaps }, op), op).toBe(false);
    }
    // The rest of the turn is untouched: the level-1 cut is per subject.
    expect(tools(out, 'reference-tools')).toEqual(['list_tags', 'create_tag']);
  });

  it('[section:n9aokqj2] [section:v11xnvt3] 3.6-06 level 1: sources tools are absent in a project without sources', () => {
    expect(hostOperationCells().get_code_file).toMatchObject({ przedmiot: 'sources', dzialanie: 'read' });
    // code_reader passes sources:read: with `sources` the code read is in the turn.
    expect(tools(assemble(codeReader, { capabilities: CODE_CAPS }).out, 'code-tools')).toContain('get_code_file');
    expect(turnOperationPresent(codeReader, { parentThreadId: null, capabilities: CODE_CAPS }, 'get_code_file')).toBe(true);
    // The same row in a project without `sources`: the subject is missing, the sources tool is not in the turn.
    const noSourcesCaps = projectCapabilitySet(['briefs', 'commands']);
    const out = assemble(codeReader, { capabilities: noSourcesCaps }).out;
    expect(allTools(out)).not.toContain('get_code_file');
    expect(turnOperationPresent(codeReader, { parentThreadId: null, capabilities: noSourcesCaps }, 'get_code_file')).toBe(false);
    // A Specification project has no `sources` either: no sources tool in its chat turn.
    expect(allTools(assemble(chat).out)).not.toContain('get_code_file');
    expect(turnOperationPresent(chat, { parentThreadId: null, capabilities: SPEC_CAPS }, 'get_code_file')).toBe(false);
  });

  it('[section:n9aokqj2] [section:v11xnvt3] 3.6-06 level 4: a write tool is absent in code_reader though the project has its subject', () => {
    // Every subject the write tools need is in the project: only the row decides.
    const allCaps = projectCapabilitySet(['pages', 'entities', 'plans', 'patches', 'sources', 'briefs', 'commands']);
    const WRITES = ['update_brief', 'update_plan', 'update_skill_file', 'create_tag'] as const;
    const cells = hostOperationCells();
    for (const op of WRITES) expect(cells[op]?.dzialanie, op).toBe('write');
    // codebase_chat passes briefs:write and skills:write in the same project: those writes are there.
    const codebase = allTools(assemble(codebaseChat, { capabilities: allCaps }).out);
    expect(codebase).toEqual(expect.arrayContaining(['update_brief', 'update_skill_file']));
    // code_reader's self is only sources:read: no write tool passes the row.
    expect(codeReader.cells.self.some((c) => c.endsWith(':write'))).toBe(false);
    const out = assemble(codeReader, { capabilities: allCaps }).out;
    for (const op of WRITES) {
      expect(allTools(out), op).not.toContain(op);
      expect(turnOperationPresent(codeReader, { parentThreadId: null, capabilities: allCaps }, op), op).toBe(false);
    }
    expect(names(out)).not.toContain('brief-tools');
    expect(names(out)).not.toContain('plan-tools');
    expect(names(out)).not.toContain('spec-skill-tools');
    // Whatever stays is a read.
    for (const entry of out) {
      for (const t of entry.server.tools ?? []) expect(cells[t.name]?.dzialanie, `${entry.name}.${t.name}`).toBe('read');
    }
  });

  it('3.6-07: a server left with no tool after the filter is not mounted', () => {
    const out = assemble(pagesReader, { extra: [['writes-only', ['create_tag']]] }).out;
    expect(names(out)).not.toContain('writes-only');
    expect(names(out)).not.toContain('spec-skill-tools');
  });

  it('[ac:ac-serwer-spec-skill-tools-jest-zamontow] [section:xrpcvap9] [section:hdkx97wq] [section:sf7rtxwi] 3.6-08: spec-skill-tools is mounted where skills:write passes the row and the turn modifiers', () => {
    // The package write takes skills:write from its record (M52 hdkx97wq): the cell alone decides the mount.
    expect(hostOperationCells().update_skill_file).toMatchObject({ przedmiot: 'skills', dzialanie: 'write' });

    // chat passes skills:write through *:write: the server is mounted with its write tool.
    expect(chat.cells.self).toContain('*:write');
    expect(tools(assemble(chat).out, 'spec-skill-tools')).toEqual(['update_skill_file']);
    expect(turnOperationPresent(chat, { parentThreadId: null, capabilities: SPEC_CAPS }, 'update_skill_file')).toBe(true);

    // codebase_chat names skills:write explicitly: mounted in a Codebase project too.
    expect(codebaseChat.cells.self).toContain('skills:write');
    expect(tools(assemble(codebaseChat, { capabilities: CODE_CAPS }).out, 'spec-skill-tools')).toEqual(['update_skill_file']);
    expect(turnOperationPresent(codebaseChat, { parentThreadId: null, capabilities: CODE_CAPS }, 'update_skill_file')).toBe(true);

    // pages_reader passes no skills:write: the server is left with no tool and is not mounted.
    expect(rowSelfHas(pagesReader, 'skills:write') || rowSelfHas(pagesReader, '*:write')).toBe(false);
    expect(names(assemble(pagesReader).out)).not.toContain('spec-skill-tools');

    // 2.2.18: the consultation-turn modifier keeps only *:read (M44 sf7rtxwi): skills:write goes,
    // whatever the row passes — in chat (via *:write), and plans:write with it.
    const chatPeer = assemble(chat, { peerTurn: true }).out;
    expect(names(chatPeer)).not.toContain('spec-skill-tools');
    expect(allTools(chatPeer)).not.toContain('update_skill_file');
    expect(tools(chatPeer, 'plan-tools')).toEqual(['get_plan']);
    expect(turnOperationPresent(chat, { parentThreadId: null, capabilities: SPEC_CAPS, peerTurn: true }, 'update_skill_file')).toBe(false);
    // A consultation of a Codebase project runs in code_reader: no skills:write in the row, nor in the turn.
    const codebasePeer = assemble(codeReader, { capabilities: CODE_CAPS, peerTurn: true }).out;
    expect(names(codebasePeer)).not.toContain('spec-skill-tools');
    expect(allTools(codebasePeer)).not.toContain('update_brief');
    expect(turnOperationPresent(codeReader, { parentThreadId: null, capabilities: CODE_CAPS, peerTurn: true }, 'update_skill_file')).toBe(false);
    // The same cut holds for the codebase_chat row in a consultation turn: the modifier, not the row, decides.
    expect(turnOperationPresent(codebaseChat, { parentThreadId: null, capabilities: CODE_CAPS, peerTurn: true }, 'update_skill_file')).toBe(false);

    // The skill read (skills:read, a base cell) stays in a peer turn: only the write is cut.
    expect(names(chatPeer)).toContain('skill-tools');
    expect(names(codebasePeer)).toContain('skill-tools');
  });

  it('[section:7q3ny9bb] the base cells: skill-tools and workspace-tools are in every value', () => {
    for (const row of CONTEXT_TYPE_ROWS) {
      const out = assemble(row, { capabilities: undefined }).out;
      expect(names(out), row.value).toEqual(expect.arrayContaining(['skill-tools', 'workspace-tools']));
    }
  });

  it('[section:7q3ny9bb] code-tools mounts through sources:read, or releases:read toward others, only with sources', () => {
    expect(tools(assemble(codeReader, { capabilities: CODE_CAPS }).out, 'code-tools')).toEqual([
      'get_code_file',
      'spec_project_release_diff',
    ]);
    // Without `sources` no sources:read tool passes (the factory itself exists only with `sources`).
    expect(tools(assemble(chat).out, 'code-tools') ?? []).not.toContain('get_code_file');
  });

  it('[section:7q3ny9bb] the host server wins a name collision: its pool factory is never built', () => {
    const { out, built } = assemble(chat, { extra: [['plan-tools', ['list_tags']]] });
    expect(out.filter((e) => e.name === 'plan-tools')).toHaveLength(1);
    expect(tools(out, 'plan-tools')).toEqual(['get_plan', 'update_plan']);
    expect(built).not.toContain('plan-tools');
  });

  it('[section:3f5ej79s] no row has remote-runs:dispatch: no turn has run_remote, nor its companion get_run', () => {
    for (const row of CONTEXT_TYPE_ROWS) {
      const all = allTools(assemble(row, { capabilities: undefined }).out);
      expect(all, row.value).not.toContain('run_remote');
      expect(all, row.value).not.toContain('get_run');
    }
  });
});

describe('3.6-07 — a server left with no tool after the cell filter is not mounted (M44 7q3ny9bb, M43 p3th8bt4)', () => {
  /** Every tool the catalog renders on `srv` in the `internal` channel: the server's real tool set. */
  const renderedOn = (srv: string): string[] => [
    ...new Set(
      CATALOG.list().flatMap((op) =>
        (op.renderings?.internal ?? []).filter((r) => r.startsWith(`${srv}.`)).map((r) => r.slice(srv.length + 1)),
      ),
    ),
  ];
  const RUN_TOOLS = renderedOn('run-tools');
  const DISPATCH_TOOLS = renderedOn('dispatch-tools');
  const CODE_TOOLS = renderedOn('code-tools');

  /** The turn shapes a shipped value runs in: top-level, plan mode, peer, delegated, workflow sub-thread. */
  const TURNS: ReadonlyArray<readonly [string, Partial<TurnMountContext>]> = [
    ['top-level', {}],
    ['plan mode', { planMode: true }],
    ['peer turn', { peerTurn: true }],
    ['delegated', { delegatedBy: 'ws/p0/t1' }],
    ['workflow sub-thread', { parentThreadId: 'run', workflowStep: true }],
  ];

  it('[section:7q3ny9bb] [section:p3th8bt4] the fixtures carry the servers\' real tool sets', () => {
    expect([...RUN_TOOLS].sort()).toEqual(['cancel_run', 'get_run', 'run_remote']);
    expect([...DISPATCH_TOOLS].sort()).toEqual(['get_run_overview', 'run_workflow', 'stop_workflow']);
    expect(CODE_TOOLS).toEqual(expect.arrayContaining(['get_code_file', 'spec_project_release_diff']));
  });

  it('[section:7q3ny9bb] run-tools and dispatch-tools are mounted in no shipped value, in no turn shape, of a type whose mode of workflow-runs:dispatch toward others is none', () => {
    // The fixture's modes are those of a type without `workflow-runs:dispatch` toward others
    // (level 1); the Agent type, which has it, is covered by its own block below.
    expect(OTHERS['workflow-runs:dispatch']).toBeUndefined();
    for (const row of CONTEXT_TYPE_ROWS) {
      for (const [shape, turn] of TURNS) {
        const out = assemble(row, {
          capabilities: undefined,
          ...turn,
          handlers: { 'run-tools': RUN_TOOLS },
          extra: [['dispatch-tools', DISPATCH_TOOLS]],
        }).out;
        expect(names(out), `${row.value} / ${shape}`).not.toContain('run-tools');
        expect(names(out), `${row.value} / ${shape}`).not.toContain('dispatch-tools');
        for (const t of [...RUN_TOOLS, 'run_workflow', 'stop_workflow']) {
          expect(allTools(out), `${row.value} / ${shape}: ${t}`).not.toContain(t);
        }
      }
    }
  });

  it('[section:7q3ny9bb] code-tools is not mounted in a project without sources, in any shipped value', () => {
    const SOURCES_READS = CODE_TOOLS.filter((t) => hostOperationCells()[t]?.przedmiot === 'sources');
    expect(SOURCES_READS).toContain('get_code_file');
    const withoutSources = [
      SPEC_CAPS,
      projectCapabilitySet(['pages', 'entities', 'plans', 'patches', 'briefs', 'commands']),
    ];
    for (const capabilities of withoutSources) {
      expect(capabilities.has('sources')).toBe(false);
      for (const row of CONTEXT_TYPE_ROWS) {
        for (const [shape, turn] of TURNS) {
          // As the project wires it: without `sources` the code-tools builder returns null (M62 `hi30kf0r`).
          const out = assemble(row, { capabilities, ...turn, handlers: { 'code-tools': null } }).out;
          expect(names(out), `${row.value} / ${shape}`).not.toContain('code-tools');
          // And a built server keeps none of its sources reads there: the cell fails level 1.
          const built = assemble(row, { capabilities, ...turn, handlers: { 'code-tools': SOURCES_READS } }).out;
          expect(names(built), `${row.value} / ${shape}: sources reads only`).not.toContain('code-tools');
        }
      }
    }
    // The contrast: with `sources` the same server mounts in code_reader.
    const reader = assemble(codeReader, { capabilities: CODE_CAPS, handlers: { 'code-tools': CODE_TOOLS } }).out;
    expect(names(reader)).toContain('code-tools');
  });

  it('[section:7q3ny9bb] a plugin server with only write tools is not mounted in pages_reader', () => {
    const extra: TurnOpts['extra'] = [['notes-tools', [['notes_create', 'write'], 'notes_update']]];
    for (const [shape, turn] of TURNS) {
      const out = assemble(pagesReader, { ...turn, extra, plugin: ['notes-tools'] }).out;
      expect(names(out), shape).not.toContain('notes-tools');
      expect(allTools(out), shape).not.toContain('notes_create');
    }
    // The contrast: a value passing entities:write mounts it whole.
    expect(tools(assemble(chat, { extra, plugin: ['notes-tools'] }).out, 'notes-tools')).toEqual(['notes_create', 'notes_update']);
  });

  it('[section:p3th8bt4] a server emptied by the filter leaves no entry: the prompt inventory reads the same result', () => {
    // `<tooling>` is built from the entries the assembly returns: an emptied server has no entry, so no line.
    const out = assemble(pagesReader, { extra: [['notes-tools', ['notes_update']], ['writes-only', ['create_tag']]], plugin: ['notes-tools'] }).out;
    for (const entry of out) expect((entry.server.tools ?? []).length, entry.name).toBeGreaterThan(0);
    expect(names(out)).not.toContain('notes-tools');
    expect(names(out)).not.toContain('writes-only');
  });
});

describe('plugin tools — the cell entities:<action> from mcpTool operationClass (brief §3.2)', () => {
  /** One plugin tool built by the facade's `mcpTool`, as a plugin registers it. */
  const pluginTool = (name: string, annotations?: { readOnlyHint?: boolean }, operationClass?: McpToolOperationClass) =>
    createMcpServer({
      name: 'notes-tools',
      tools: [
        mcpTool(name, `${name} fixture`, {}, async () => ({ content: [{ type: 'text' as const, text: name }] }), annotations, operationClass),
      ],
    }).tools[0]!;

  it('[section:sxzegart] an undeclared plugin tool is entities:write', () => {
    expect(turnToolCell(pluginTool('notes_list'), { server: 'notes-tools', plugin: true })).toEqual({
      przedmiot: 'entities',
      dzialanie: 'write',
    });
  });

  it('[section:sxzegart] a base-envelope declaration \'read\' is entities:read', () => {
    expect(turnToolCell(pluginTool('notes_list', undefined, 'read'), { server: 'notes-tools', plugin: true })).toEqual({
      przedmiot: 'entities',
      dzialanie: 'read',
    });
    expect(pluginToolCell({ operationClass: 'write' })).toEqual({ przedmiot: 'entities', dzialanie: 'write' });
  });

  it('[section:h5dn8blq] an overlay envelope\'s declaration \'read\' is entities:write (consent does not make it honoured)', () => {
    expect(
      turnToolCell(pluginTool('notes_list', undefined, 'read'), { server: 'notes-tools', plugin: true, overlay: true }),
    ).toEqual({ przedmiot: 'entities', dzialanie: 'write' });
  });

  it('[section:yyq2ywp9] readOnlyHint alone is not gate input: entities:write', () => {
    const tool = pluginTool('notes_list', { readOnlyHint: true });
    expect(tool.annotations?.readOnlyHint).toBe(true);
    expect(turnToolCell(tool, { server: 'notes-tools', plugin: true })).toEqual({ przedmiot: 'entities', dzialanie: 'write' });
    // … and the turn does not get it where entities:write does not pass.
    const out = assembleTurnMcpServers({
      row: pagesReader,
      turn: { parentThreadId: null, capabilities: SPEC_CAPS, others: OTHERS, projectId: 'p1' },
      buildPool: (include) =>
        include('notes-tools')
          ? [{ name: 'notes-tools', server: createMcpServer({ name: 'notes-tools', tools: [
              mcpTool('notes_list', 'fixture', {}, async () => ({ content: [] }), { readOnlyHint: true }),
            ] }) as unknown as McpServerFactory }]
          : [],
      handlerServers: {},
      pluginServerNames: new Set(['notes-tools']),
      overlayServerNames: new Set(),
    });
    expect(names(out)).not.toContain('notes-tools');
  });

  it('[section:yyq2ywp9] the derived readOnlyHint of a \'read\' tool is not gate input: the cell is the one the declaration gives', () => {
    const base = pluginTool('notes_list', undefined, 'read');
    // The derived hint is on the declaration the external mount lists…
    expect(base.annotations).toEqual({ readOnlyHint: true });
    // …and the cell is still the declaration's, exactly as without the hint.
    expect(turnToolCell(base, { server: 'notes-tools', plugin: true })).toEqual({ przedmiot: 'entities', dzialanie: 'read' });
    expect(turnToolCell({ name: 'notes_list', operationClass: 'read' }, { server: 'notes-tools', plugin: true })).toEqual({
      przedmiot: 'entities',
      dzialanie: 'read',
    });
    // An overlay envelope keeps entities:write, the derived hint notwithstanding.
    expect(turnToolCell(base, { server: 'notes-tools', plugin: true, overlay: true })).toEqual({
      przedmiot: 'entities',
      dzialanie: 'write',
    });
  });

  it('[section:sxzegart] a plugin never declares dispatch: mcpTool refuses it, and any other value gives entities:write', () => {
    expect(() => pluginTool('notes_run', undefined, 'dispatch' as unknown as McpToolOperationClass)).toThrow(TypeError);
    expect(pluginToolCell({ operationClass: 'dispatch' })).toEqual({ przedmiot: 'entities', dzialanie: 'write' });
  });

  it('[section:7q3ny9bb] the globally registered reference-tools and release-tools are host tools: cells from their records', () => {
    const cells = hostOperationCells();
    expect(turnToolCell({ name: 'create_tag' }, { server: 'reference-tools' })).toEqual({
      przedmiot: cells.create_tag!.przedmiot,
      dzialanie: cells.create_tag!.dzialanie,
    });
    expect(turnToolCell({ name: 'release_list' }, { server: 'release-tools' })).toEqual({
      przedmiot: cells.release_list!.przedmiot,
      dzialanie: cells.release_list!.dzialanie,
    });
    expect(cells.release_list!.przedmiot).not.toBe('entities');
  });

  it('3.6-11: pages_reader — a plugin tool without operationClass, an overlay read declaration, a non-${type}-tools server without one are unavailable', () => {
    const out = assemble(pagesReader, {
      extra: [
        ['notes-tools', ['notes_list']],
        ['overlay-tools', [['notes_peek', 'read']]],
        ['custom-surface', ['notes_list']],
      ],
      plugin: ['notes-tools', 'custom-surface'],
      overlay: ['overlay-tools'],
    }).out;
    expect(names(out)).not.toContain('notes-tools');
    expect(names(out)).not.toContain('overlay-tools');
    expect(names(out)).not.toContain('custom-surface');
  });

  it('3.6-11: a base-envelope plugin tool declaring read is available (entities:read)', () => {
    const out = assemble(pagesReader, { extra: [['notes-tools', [['notes_list', 'read'], 'notes_write']]], plugin: ['notes-tools'] }).out;
    expect(tools(out, 'notes-tools')).toEqual(['notes_list']);
    expect(tools(assemble(chat, { extra: [['notes-tools', ['notes_write']]], plugin: ['notes-tools'] }).out, 'notes-tools')).toEqual([
      'notes_write',
    ]);
  });
});

describe('step 2 — the row\'s except', () => {
  it('3.6-05: a tool whose operation is in the row\'s except is not in the turn, though its cell fits self', () => {
    // chat passes *:read and *:write, yet leaves get_patch / mark_patch_applied / mark_patch_rejected out.
    expect(names(assemble(chat).out)).not.toContain('patch-tools');
    expect(names(assemble(CONTEXT_TYPE_REGISTRY.patch).out)).toContain('patch-tools');
    // brief_implementation passes briefs:write, yet leaves update_brief out.
    expect(turnOperationPresent(CONTEXT_TYPE_REGISTRY.brief_implementation, { parentThreadId: null, capabilities: CODE_CAPS }, 'update_brief')).toBe(false);
    expect(turnOperationPresent(CONTEXT_TYPE_REGISTRY.brief_implementation, { parentThreadId: null, capabilities: CODE_CAPS }, 'mark_brief_implemented')).toBe(true);
  });

  /**
   * The shipped excepts (M44 `3f5ej79s`: the row lets a tool through when its
   * cell fits `self` / `others` AND its operation is not in `except`). Each case
   * names the row, the turn it runs in, the excepted operations with the server
   * that renders them; the server's other tools of the same turn must stay.
   */
  const IMPL_TOOLS = ['list_commands', 'mark_brief_implemented', 'get_dependencies'] as const;
  const EXCEPT_CASES: ReadonlyArray<{
    row: ContextTypeRow;
    opts: TurnOpts;
    excepted: readonly string[];
    server: string;
  }> = [
    { row: chat, opts: {}, excepted: ['get_patch', 'mark_patch_applied', 'mark_patch_rejected'], server: 'patch-tools' },
    { row: pagesReader, opts: {}, excepted: ['get_patch'], server: 'patch-tools' },
    {
      row: codebaseChat,
      opts: { capabilities: CODE_CAPS, extra: [['implementation-tools', [...IMPL_TOOLS]]] },
      excepted: ['list_commands', 'mark_brief_implemented', 'get_dependencies'],
      server: 'implementation-tools',
    },
    {
      row: CONTEXT_TYPE_REGISTRY.brief_implementation,
      opts: { capabilities: CODE_CAPS, parentThreadId: 'run', workflowStep: true },
      excepted: ['update_brief'],
      server: 'brief-tools',
    },
    {
      row: codeReader,
      opts: { capabilities: CODE_CAPS, parentThreadId: 'run', workflowStep: true, extra: [['implementation-tools', [...IMPL_TOOLS]]] },
      excepted: ['get_dependencies'],
      server: 'implementation-tools',
    },
  ];

  for (const c of EXCEPT_CASES) {
    it(`[section:3f5ej79s] 3.6-05: ${c.row.value} leaves ${c.excepted.join(' / ')} out by except, though the cell fits`, () => {
      // The row ships exactly these operations in its except, each with a reason.
      const exceptOps = c.row.cells.except.map((e) => e.operation);
      expect([...exceptOps].sort(), c.row.value).toEqual([...c.excepted].sort());
      for (const e of c.row.cells.except) expect(e.reason.trim(), e.operation).not.toBe('');

      // The turn as `assemble` builds it (the fixture's `extra` is no context field and is ignored).
      const turn: TurnMountContext = { parentThreadId: null, capabilities: SPEC_CAPS, others: OTHERS, projectId: 'p1', ...c.opts };
      // The same row without its except: every excepted tool passes presence — its cell fits.
      const noExcept: ContextTypeRow = { ...c.row, cells: { ...c.row.cells, except: [] } };
      const open = assemble(noExcept, c.opts).out;
      for (const op of c.excepted) {
        expect(hostOperationCells()[op], op).toBeDefined();
        expect(turnOperationPresent(noExcept, turn, op), `${c.row.value} without except: ${op}`).toBe(true);
        expect(tools(open, c.server), `${c.row.value} without except: ${op}`).toContain(op);
      }

      // The shipped row: the excepted tools are not in the turn, the rest of the server is.
      const kept = (tools(open, c.server) ?? []).filter((t) => !c.excepted.includes(t));
      const out = assemble(c.row, c.opts).out;
      for (const op of c.excepted) {
        expect(turnOperationPresent(c.row, turn, op), `${c.row.value}: ${op}`).toBe(false);
        expect(allTools(out), `${c.row.value}: ${op}`).not.toContain(op);
      }
      if (kept.length === 0) expect(names(out), c.row.value).not.toContain(c.server);
      else expect(tools(out, c.server), c.row.value).toEqual(kept);
    });
  }
});

describe('step 3 — the turn modifiers (M44 sf7rtxwi)', () => {
  it('plan mode keeps *:read, plans:write, consultations:dispatch, threads:dispatch', () => {
    const out = assemble(chat, { planMode: true }).out;
    expect(tools(out, 'reference-tools')).toEqual(['list_tags']);
    expect(tools(out, 'plan-tools')).toEqual(['get_plan', 'update_plan']);
    expect(tools(out, 'c4s-tools')).toEqual(['ask']);
    expect(allTools(out)).toContain('runTransagent');
    expect(names(out)).not.toContain('spec-skill-tools');
  });

  it('[ac:ac-w-turze-peera-narzedzie-klasy-plan-je] [section:sf7rtxwi] [section:zny60twi] [section:c9fiknse] [section:t6h0l0p3] 3.6-10: a consultation turn keeps only *:read — ask, pages:write, plans:write and briefs:write go', () => {
    const cells = hostOperationCells();
    expect(cells.ask).toMatchObject({ przedmiot: 'consultations', dzialanie: 'dispatch' });
    expect(cells.update_plan).toMatchObject({ przedmiot: 'plans', dzialanie: 'write' });
    expect(cells.update_brief).toMatchObject({ przedmiot: 'briefs', dzialanie: 'write' });

    // The control: outside a peer turn the rows pass consultations:dispatch toward others, so ask is in the turn.
    expect(chat.cells.others).toContain('consultations:dispatch');
    expect(codebaseChat.cells.others).toContain('consultations:dispatch');
    expect(tools(assemble(chat).out, 'c4s-tools')).toEqual(['ask']);
    expect(tools(assemble(codebaseChat, { capabilities: CODE_CAPS }).out, 'c4s-tools')).toEqual(['ask']);

    // In a peer turn the consultation-turn modifier cuts ask although the row has the cell —
    // the only stop of consultation chaining (M11 zny60twi); c4s-tools keeps no tool and is not mounted.
    const out = assemble(chat, { peerTurn: true }).out;
    expect(allTools(out)).not.toContain('ask');
    expect(names(out)).not.toContain('c4s-tools');
    expect(turnOperationPresent(chat, { parentThreadId: null, capabilities: SPEC_CAPS, peerTurn: true }, 'ask')).toBe(false);

    // plans:write passes the row (chat: *:write) but not the modifier (2.2.18): only the plan read stays.
    expect(turnOperationPresent(chat, { parentThreadId: null, capabilities: SPEC_CAPS }, 'update_plan')).toBe(true);
    expect(tools(out, 'plan-tools')).toEqual(['get_plan']);
    expect(turnOperationPresent(chat, { parentThreadId: null, capabilities: SPEC_CAPS, peerTurn: true }, 'update_plan')).toBe(false);

    // A pages:write tool is in chat outside a peer turn and cut in it.
    const pagesWrites = Object.entries(cells)
      .filter(([, c]) => c?.przedmiot === 'pages' && c?.dzialanie === 'write')
      .map(([op]) => op)
      .filter((op) => turnOperationPresent(chat, { parentThreadId: null, capabilities: SPEC_CAPS }, op));
    expect(pagesWrites.length).toBeGreaterThan(0);
    for (const op of pagesWrites) {
      expect(turnOperationPresent(chat, { parentThreadId: null, capabilities: SPEC_CAPS, peerTurn: true }, op), op).toBe(false);
    }
    // Other writes go with it (entities:write here).
    expect(allTools(out)).not.toContain('create_tag');

    // A consultation of a Codebase project runs in code_reader: no ask, no brief write, no runTransagent,
    // no update_skill_file — the code reads stay.
    const codebase = assemble(codeReader, { capabilities: CODE_CAPS, peerTurn: true }).out;
    for (const op of ['ask', 'update_brief', 'runTransagent', 'update_skill_file']) expect(allTools(codebase), op).not.toContain(op);
    expect(turnOperationPresent(codeReader, { parentThreadId: null, capabilities: CODE_CAPS, peerTurn: true }, 'update_brief')).toBe(false);
    expect(names(codebase)).not.toContain('c4s-tools');
    expect(names(codebase)).not.toContain('brief-tools');
    expect(tools(codebase, 'code-tools')).toContain('get_code_file');
    // codebase_chat — the human's conversation — keeps ask and update_skill_file.
    const human = assemble(codebaseChat, { capabilities: CODE_CAPS }).out;
    expect(tools(human, 'c4s-tools')).toEqual(['ask']);
    expect(tools(human, 'spec-skill-tools')).toEqual(['update_skill_file']);
  });

  it('[ac:ac-m72-podwatek-bez-enabletransagent-ma-runtransagent] [section:0n2vkgtm] [section:sf7rtxwi] a workflow sub-thread of a node without enableTransagent, in a value whose row passes threads:dispatch, has runTransagent', () => {
    expect(chat.cells.self).toContain('threads:dispatch');
    const sub = assemble(chat, { parentThreadId: 'run', workflowStep: true }).out;
    expect(tools(sub, 'transagent-tools')).toEqual(expect.arrayContaining(['runTransagent', 'list_plans']));
    expect(turnOperationPresent(chat, { parentThreadId: 'run', capabilities: SPEC_CAPS, workflowStep: true }, 'spawn_child_turn')).toBe(true);
    // A row without threads:dispatch gives none, whatever the node says.
    const codebase = assemble(codebaseChat, { capabilities: CODE_CAPS, parentThreadId: 'run', workflowStep: true }).out;
    expect(allTools(codebase)).not.toContain('runTransagent');
  });

  it('[ac:ac-m72-podwatek-enabletransagent-false-bez-runtransagent] [ac:ac-m44-podwatek-workflow-chat-bez-klasy-transagent] [section:0n2vkgtm] [section:sf7rtxwi] a workflow sub-thread of chat from a node with enableTransagent: false has no runTransagent, though the chat row passes threads:dispatch', () => {
    expect(chat.cells.self).toContain('threads:dispatch');
    const sub = assemble(chat, { parentThreadId: 'run', workflowStep: true, workflowStepNoTransagent: true }).out;
    expect(allTools(sub)).not.toContain('runTransagent');
    expect(names(sub)).not.toContain('transagent-tools');
    expect(
      turnOperationPresent(chat, { parentThreadId: 'run', capabilities: SPEC_CAPS, workflowStep: true, workflowStepNoTransagent: true }, 'spawn_child_turn'),
    ).toBe(false);
    // The engine tools of the pin and the consultation stay.
    expect(tools(sub, WORKFLOW_TOOLS_SERVER)).toEqual([...WORKFLOW_TOOLS]);
    expect(tools(sub, 'c4s-tools')).toEqual(['ask']);
  });

  it('3.6-09: a workflow sub-thread — ask only where the row passes consultations:dispatch, code_reader only reads', () => {
    const sub = assemble(chat, { parentThreadId: 'run', workflowStep: true }).out;
    expect(tools(sub, 'c4s-tools')).toEqual(['ask']);
    const codebase = assemble(codebaseChat, { capabilities: CODE_CAPS, parentThreadId: 'run', workflowStep: true }).out;
    expect(tools(codebase, 'c4s-tools')).toEqual(['ask']);
    const reader = assemble(codeReader, { capabilities: CODE_CAPS, parentThreadId: 'run', workflowStep: true }).out;
    expect(allTools(reader)).not.toContain('ask');
    const cells = hostOperationCells();
    for (const entry of reader) {
      if (entry.name === WORKFLOW_TOOLS_SERVER) continue;
      for (const t of entry.server.tools ?? []) expect(cells[t.name]?.dzialanie, `${entry.name}.${t.name}`).toBe('read');
    }
    // The engine tools of the pin stay mounted, whole, in each of these sub-threads.
    for (const out of [sub, codebase, reader]) expect(tools(out, WORKFLOW_TOOLS_SERVER)).toEqual([...WORKFLOW_TOOLS]);
  });

  it('[section:sf7rtxwi] [section:7bo43wak] 3.6-09: a workflow sub-thread of a value passing remote-runs:dispatch has no run_remote (synthetic row)', () => {
    // No shipped row has remote-runs:dispatch (M55 7bo43wak): a synthetic one stands in for it.
    const remote: ContextTypeRow = {
      ...chat,
      value: 'remote_fixture',
      cells: { ...chat.cells, self: [...chat.cells.self, 'remote-runs:dispatch'] } as ContextTypeRow['cells'],
    };
    // The control: at top level the row's cell passes — run_remote, cancel_run and the companion get_run are in the turn.
    const top = assemble(remote, { capabilities: undefined }).out;
    expect(tools(top, 'run-tools')).toEqual(['run_remote', 'get_run', 'cancel_run']);
    // The workflow sub-thread modifier subtracts remote-runs:dispatch; the companion goes with it, and run-tools is not mounted.
    const sub = assemble(remote, { capabilities: undefined, parentThreadId: 'run', workflowStep: true }).out;
    expect(allTools(sub)).not.toContain('run_remote');
    expect(allTools(sub)).not.toContain('cancel_run');
    expect(allTools(sub)).not.toContain('get_run');
    expect(names(sub)).not.toContain('run-tools');
    // The engine tools of the pin stay.
    expect(tools(sub, WORKFLOW_TOOLS_SERVER)).toEqual([...WORKFLOW_TOOLS]);
  });

  it('a delegated thread subtracts the dispatch cells in every turn', () => {
    expect(allTools(assemble(chat, { delegatedBy: 'ws/p0/t1' }).out)).not.toContain('runTransagent');
    expect(turnOperationPresent(chat, { parentThreadId: null, capabilities: SPEC_CAPS, delegatedBy: 'ws/p0/t1' }, 'spawn_child_turn')).toBe(false);
  });
});

/**
 * 2.2.38 (M74 `t6h0l0p3` / `aaico1m4`, M05 `ihs99qec` / `snotvxlk`, M44 `sf7rtxwi`) —
 * release_create in a delegated turn: the delegated-thread modifier subtracts only the
 * dispatch cells, so `releases:write` survives it; the plan-mode modifier does not keep
 * `releases:write`. The assembly takes the turn's EFFECTIVE plan mode (M05 `snotvxlk`):
 * the counter-example feeds `planMode: true` straight to it.
 */
describe('release_create in a delegated turn — the matrix (2.2.38)', () => {
  const DELEGATED = 'ws/p0/t1';
  type Pair = {
    ac: string;
    label: string;
    capabilities: ReturnType<typeof projectCapabilitySet>;
    others: Readonly<Record<string, CellMode>>;
    row: ContextTypeRow;
  };
  /**
   * One pair project type / context type, read from the host project-type registry:
   * the type's capabilities and modes toward others, and the row. Without `value` the
   * row is the type's default delegation value — the row with `Wejście: domyślny` of
   * its project registry (a delegated thread opened without a type, M05 `ihs99qec`,
   * M44 `zvy49ysg`), never a value written here.
   */
  const pair = (ac: string, slug: string, value?: string): Pair => {
    const entry = HOST_PROJECT_TYPE_ENTRIES.find((e) => e.slug === slug);
    if (!entry) throw new Error(`no host project type ${slug}`);
    const capabilities = projectCapabilitySet(entry.capabilities.subjects);
    const rows = projectContextTypeRows(capabilities);
    const row = value === undefined ? rows.find((r) => r.value === defaultContextType(capabilities)) : rows.find((r) => r.value === value);
    if (!row) throw new Error(`no value ${value ?? '(default)'} in the registry of ${slug}`);
    return { ac, label: `${entry.name} / ${row.value}`, capabilities, others: entry.capabilities.others, row };
  };
  /** One row per pair project type / context type (M05 `ihs99qec`, M44 `sf7rtxwi`). */
  const MATRIX: readonly Pair[] = [
    pair('ac-w-turze-zleconej-bez-trybu-planu-w-ty', 'spec', 'chat'),
    pair('ac-w-turze-zleconej-bez-trybu-planu-w-ty-2', 'skill'),
    pair('ac-w-turze-zleconej-bez-trybu-planu-w-ty-3', 'writing-style'),
    pair('ac-w-turze-zleconej-bez-trybu-planu-w-ty-4', 'agent'),
    pair('ac-w-turze-zleconej-bez-trybu-planu-w-ty-5', 'workflow', 'workflow_editor'),
    pair('ac-w-turze-zleconej-bez-trybu-planu-w-ty-6', 'codebase', 'codebase_chat'),
  ];

  it('the matrix covers every host project type once, each with a value its registry can delegate to', () => {
    expect(MATRIX.map((p) => p.label.split(' / ')[0]).sort()).toEqual(HOST_PROJECT_TYPE_ENTRIES.map((e) => e.name).sort());
    for (const p of MATRIX) {
      expect(dispatchRowsOf(projectContextTypeRows(p.capabilities)).map((r) => r.value), p.label).toContain(p.row.value);
    }
  });

  for (const { ac, label, capabilities, others, row } of MATRIX) {
    it(`[ac:${ac}] ${label}: a delegated thread outside plan mode has release_create in its turn tool set`, () => {
      const turn = { parentThreadId: null, capabilities, others, delegatedBy: DELEGATED, planMode: false } as const;
      const out = assemble(row, turn).out;
      expect(tools(out, 'release-tools')).toEqual(expect.arrayContaining(['release_create']));
      expect(turnOperationPresent(row, turn, 'release_create')).toBe(true);
      // The delegated-thread modifier still takes the dispatch away.
      expect(allTools(out)).not.toContain('runTransagent');
      for (const op of ['spawn_child_turn', 'run_remote']) {
        expect(turnOperationPresent(row, turn, op), op).toBe(false);
      }
    });

    it(`[section:sf7rtxwi] ${label}: the same delegated turn in plan mode has no release_create`, () => {
      const turn = { parentThreadId: null, capabilities, others, delegatedBy: DELEGATED, planMode: true } as const;
      const out = assemble(row, turn).out;
      expect(allTools(out)).not.toContain('release_create');
      expect(turnOperationPresent(row, turn, 'release_create')).toBe(false);
      // The release reads stay.
      expect(tools(out, 'release-tools')).toEqual(['release_list']);
    });
  }

  it('[section:snotvxlk] codebase_chat has the posture `niedostępna`: its effective plan mode is false whatever the thread flag', () => {
    expect(effectivePlanMode(codebaseChat, true)).toBe(false);
    expect(effectivePlanMode(codebaseChat, false)).toBe(false);
  });
});

describe('step 4 — companion operations follow their dispatch', () => {
  it('list_plans / list_patches stay with runTransagent in plan mode, and go with it in a delegated thread', () => {
    expect(tools(assemble(chat, { planMode: true }).out, 'transagent-tools')).toEqual(['runTransagent', 'list_plans', 'list_patches']);
    expect(names(assemble(chat, { delegatedBy: 'ws/p0/t1' }).out)).not.toContain('transagent-tools');
    // A row without threads:dispatch has no companion either.
    expect(names(assemble(pagesReader).out)).not.toContain('transagent-tools');
  });
});

describe('step 5 — the engine tools of the pin (M44 7q3ny9bb, M66 8icfbtzp)', () => {
  it('[section:7q3ny9bb] workflow-tools is mounted with the pin in every value, whole, outside the cells', () => {
    expect([...PIN_MOUNTED_SERVERS]).toEqual([WORKFLOW_TOOLS_SERVER]);
    for (const row of CONTEXT_TYPE_ROWS) {
      const out = assemble(row, { capabilities: undefined, parentThreadId: 'run', workflowStep: true }).out;
      expect(tools(out, WORKFLOW_TOOLS_SERVER), row.value).toEqual([...WORKFLOW_TOOLS]);
    }
  });

  it('[section:7q3ny9bb] [section:3f5ej79s] no exception for an engine tool without a record: every tool of workflow-tools has its operation record and cell', () => {
    for (const name of WORKFLOW_TOOLS) {
      const cell = turnToolCell({ name }, { server: WORKFLOW_TOOLS_SERVER });
      expect(cell, name).toBeDefined();
    }
    // A host tool without a record does not pass on any other server, and the pin
    // mounting workflow-tools outside the cells does not turn it into an exception.
    const out = assemble(chat, { parentThreadId: 'run', workflowStep: true, extra: [['scratch-tools', ['zz_unrecorded_probe']]] }).out;
    expect(names(out)).not.toContain('scratch-tools');
  });

  it('[section:7q3ny9bb] without the pin it is not mounted, not even from the pool', () => {
    for (const row of CONTEXT_TYPE_ROWS) {
      const { out, built } = assemble(row, { capabilities: undefined, extra: [[WORKFLOW_TOOLS_SERVER, ['get_my_step']]] });
      expect(names(out), row.value).not.toContain(WORKFLOW_TOOLS_SERVER);
      expect(built, row.value).not.toContain(WORKFLOW_TOOLS_SERVER);
    }
  });
});

/**
 * 2.2.8 (M36 `0p52z5yk`, brief §6) — the agent channel of an execution flag
 * follows the row's cells, not the subject: the flag is a write of the
 * artifact's subject, so its tool is in a turn whose row passes that write
 * cell and does not except the operation. Checked for every shipped value in
 * every host project type whose registry carries it.
 */
describe('execution-flag tools placed per row cells (M36 0p52z5yk)', () => {
  /** Every (value, project type) pair the host can run a turn of. */
  const pairs = HOST_PROJECT_TYPE_ENTRIES.flatMap((entry) => {
    const caps = projectCapabilitySet(entry.capabilities.subjects);
    return projectContextTypeRows(caps).map((row) => ({ row, entry, caps }));
  });
  const turnFor = (p: (typeof pairs)[number], over: Partial<TurnMountContext> = {}): TurnMountContext => ({
    parentThreadId: null,
    capabilities: p.caps,
    others: p.entry.capabilities.others,
    projectId: 'p1',
    ...over,
  });
  // 2.2.18 (M02 `6exnmup9`): the pages_reader row has only `*:read`, so
  // create_plan, update_plan and mark_plan_applied are absent from its turn,
  // in and out of plan mode.
  const VALUES_WITH_PLANS_WRITE = ['chat', 'patch'];

  it('the sweep covers every shipped value', () => {
    expect([...new Set(pairs.map((p) => p.row.value))].sort()).toEqual(CONTEXT_TYPE_ROWS.map((r) => r.value).sort());
  });

  it('[section:m10opappl] [section:0p52z5yk] mark_plan_applied is in every value with plans:write, in and out of plan mode; no row excepts it', () => {
    expect(hostOperationCells().mark_plan_applied).toMatchObject({ przedmiot: 'plans', dzialanie: 'write' });
    for (const row of CONTEXT_TYPE_ROWS) {
      expect(row.cells.except.map((e) => e.operation), row.value).not.toContain('mark_plan_applied');
    }
    for (const p of pairs) {
      const expected = p.caps.has('plans') && VALUES_WITH_PLANS_WRITE.includes(p.row.value);
      const label = `${p.row.value}/${p.entry.slug}`;
      expect(turnOperationPresent(p.row, turnFor(p), 'mark_plan_applied'), label).toBe(expected);
      expect(turnOperationPresent(p.row, turnFor(p, { planMode: true }), 'mark_plan_applied'), `${label} plan mode`).toBe(expected);
      // The presence follows the write cell of the subject, not a per-subject switch.
      expect(turnOperationPresent(p.row, turnFor(p), 'update_plan'), label).toBe(expected);
    }
    // The plan-tools server of a chat turn carries the flag beside the other plan tools.
    const out = assemble(chat, { handlers: { 'plan-tools': ['get_plan', 'update_plan', 'mark_plan_applied'] } }).out;
    expect(tools(out, 'plan-tools')).toEqual(['get_plan', 'update_plan', 'mark_plan_applied']);
  });

  it('[section:m23mcp01] [section:jbcb06l2] [section:0p52z5yk] mark_patch_applied is only in patch; every other value with patches:write excepts it', () => {
    expect(hostOperationCells().mark_patch_applied).toMatchObject({ przedmiot: 'patches', dzialanie: 'write' });
    for (const p of pairs) {
      const label = `${p.row.value}/${p.entry.slug}`;
      expect(turnOperationPresent(p.row, turnFor(p), 'mark_patch_applied'), label).toBe(p.row.value === 'patch');
      // A value whose self passes patches:write without the except would have it: the except is what keeps it out.
      if (p.row.value !== 'patch' && p.caps.has('patches')) {
        const open: ContextTypeRow = { ...p.row, cells: { ...p.row.cells, except: [] } };
        if (turnOperationPresent(open, turnFor(p), 'mark_patch_applied')) {
          expect(p.row.cells.except.map((e) => e.operation), label).toContain('mark_patch_applied');
        }
      }
    }
    expect(tools(assemble(CONTEXT_TYPE_REGISTRY.patch).out, 'patch-tools')).toEqual(['get_patch', 'mark_patch_applied', 'mark_patch_rejected']);
  });

  it('[ac:ac-watek-chat-nie-ma-narzedzia-mark-patc] [section:jbcb06l2] [section:3f5ej79s] P-CT1: a chat thread has no mark_patch_rejected; it is only in patch, and every other value whose cells would pass it excepts it', () => {
    expect(hostOperationCells().mark_patch_rejected).toMatchObject({ przedmiot: 'patches', dzialanie: 'write' });
    // chat passes patches:write through *:write: only its except keeps the tool out.
    expect(chat.cells.except.map((e) => e.operation)).toContain('mark_patch_rejected');
    const chatTurn: TurnMountContext = { parentThreadId: null, capabilities: SPEC_CAPS, others: OTHERS, projectId: 'p1' };
    expect(turnOperationPresent(chat, chatTurn, 'mark_patch_rejected')).toBe(false);
    const chatOpen: ContextTypeRow = { ...chat, cells: { ...chat.cells, except: chat.cells.except.filter((e) => e.operation !== 'mark_patch_rejected') } };
    expect(turnOperationPresent(chatOpen, chatTurn, 'mark_patch_rejected')).toBe(true);
    expect(names(assemble(chat).out)).not.toContain('patch-tools');
    for (const p of pairs) {
      const label = `${p.row.value}/${p.entry.slug}`;
      expect(turnOperationPresent(p.row, turnFor(p), 'mark_patch_rejected'), label).toBe(p.row.value === 'patch');
      if (p.row.value !== 'patch' && p.caps.has('patches')) {
        const open: ContextTypeRow = { ...p.row, cells: { ...p.row.cells, except: [] } };
        if (turnOperationPresent(open, turnFor(p), 'mark_patch_rejected')) {
          expect(p.row.cells.except.map((e) => e.operation), label).toContain('mark_patch_rejected');
        }
      }
    }
  });

  it('[section:01ytpznn] [section:m21ctxreg] [section:0p52z5yk] mark_brief_implemented is in brief_implementation and the CLI; codebase_chat excepts it', () => {
    expect(hostOperationCells().mark_brief_implemented).toMatchObject({ przedmiot: 'briefs', dzialanie: 'write' });
    for (const p of pairs) {
      const label = `${p.row.value}/${p.entry.slug}`;
      const expected = p.row.value === 'brief_implementation';
      expect(turnOperationPresent(p.row, turnFor(p), 'mark_brief_implemented'), label).toBe(expected);
      expect(
        turnOperationPresent(p.row, turnFor(p, { parentThreadId: 'run', workflowStep: true }), 'mark_brief_implemented'),
        `${label} workflow sub-thread`,
      ).toBe(expected);
    }
    // codebase_chat passes briefs:write: only its except keeps the flag out.
    expect(codebaseChat.cells.self).toContain('briefs:write');
    expect(codebaseChat.cells.except.map((e) => e.operation)).toContain('mark_brief_implemented');
    // The CLI renders the same operation.
    expect(markBriefImplementedCommand).toMatchObject({ operation: 'mark_brief_implemented' });
    expect(CATALOG.require('mark_brief_implemented').renderings?.internal).toEqual(['implementation-tools.mark_brief_implemented']);
  });
});

describe('context-type registry rows (M44)', () => {
  it('3.6-13: a value requiring a subject the project lacks is not in that project\'s registry', () => {
    expect(projectContextTypeRows(new Set<string>()).map((r) => r.value)).toEqual([]);
    expect(projectContextTypeRows(new Set(['pages'])).map((r) => r.value)).toEqual(['chat', 'pages_reader']);
    expect(projectContextTypeRows(new Set(['pages', 'patches'])).map((r) => r.value)).toEqual(['chat', 'patch', 'pages_reader']);
    expect(projectContextTypeRows(new Set(['sources', 'briefs'])).map((r) => r.value)).toEqual(['codebase_chat', 'code_reader']);
    expect(projectContextTypeRows(new Set(['sources'])).map((r) => r.value)).toEqual(['code_reader']);
  });

  it('[ac:ac-watek-wartosci-z-przypieta-postura-tr] a value with a pinned plan-mode posture runs every turn with planMode true whatever the thread flag', () => {
    expect(effectivePlanMode(pagesReader, false)).toBe(true);
    expect(effectivePlanMode(chat, false)).toBe(false);
    expect(effectivePlanMode(chat, true)).toBe(true);
    expect(effectivePlanMode({ ...chat, posture: { kind: 'unavailable', reason: 'x' } }, true)).toBe(false);
  });

  it('[section:zvy49ysg] a thread opened without a type gets the value with Wejście: domyślny', () => {
    expect(defaultContextType()).toBe('chat');
    expect(defaultContextType(new Set(['sources', 'briefs']))).toBe('codebase_chat');
  });

  it('[section:3f5ej79s] a row keeps delegation exactly when it brings a subagent', () => {
    for (const row of Object.values(CONTEXT_TYPE_REGISTRY)) {
      expect(rowKeptGroups(row).includes('delegation'), row.value).toBe(row.subagent !== null);
    }
  });

  it('[section:8rnqx0vu] start-up validation passes for the host project types and refuses a second default', () => {
    expect(() => validateContextTypeRegistry(HOST_PROJECT_TYPE_ENTRIES)).not.toThrow();
    const types = [{ slug: 't', capabilities: { subjects: ['pages', 'briefs', 'sources'], switches: [] } }];
    expect(() => validateContextTypeRegistry(types, [pagesReader])).toThrow(ContextTypeRegistryError);
    expect(() => validateContextTypeRegistry(types, [chat, { ...chat, value: 'patch' }])).toThrow(/exactly one/);
    // 2.2.41 (M44 `8rnqx0vu`): a row keeping the hidden `shell` without a restoration stops the host.
    expect(() =>
      validateContextTypeRegistry(types, [{ ...chat, builtinGroups: ['shell', 'file-read', 'file-write', 'web', 'delegation'] }]),
    ).toThrow(/which the file scope hides/);
  });

  it('[section:3f5ej79s] 2.2.41: chat keeps shell restoring Bash; patch and pages_reader keep no shell', () => {
    expect(rowKeptGroups(chat)).toContain('shell');
    expect(rowRestoredTools(chat)).toEqual(['Bash']);
    expect(rowKeptGroups(pagesReader)).not.toContain('shell');
    expect(rowKeptGroups(CONTEXT_TYPE_REGISTRY.patch)).not.toContain('shell');
  });
});

/**
 * 2.2.8 (brief §10.1, M55 `7bo43wak`, M44 `sf7rtxwi`, M43 `1bym2p10`, M77
 * `n9aokqj2`) — `run-tools` by the cell `remote-runs:dispatch` and the turn
 * modifiers alone. No row has the cell today, so a test row carries it: the
 * `chat` row with `remote-runs:dispatch` added to `self`.
 */
describe('run-tools: run_remote and cancel_run by remote-runs:dispatch and the turn modifiers, get_run as companion', () => {
  const withRuns = {
    ...chat,
    cells: { ...chat.cells, self: [...(chat.cells.self as readonly string[]), 'remote-runs:dispatch'] },
  } as unknown as ContextTypeRow;
  const RUN_TOOLS = ['run_remote', 'get_run', 'cancel_run'];

  it('[section:7bo43wak] 10.1-03: a top-level non-delegated turn outside plan mode whose row has the cell has run_remote, get_run and cancel_run; run-tools is mounted', () => {
    const out = assemble(withRuns).out;
    expect(names(out)).toContain('run-tools');
    expect(tools(out, 'run-tools')).toEqual(RUN_TOOLS);
    for (const op of RUN_TOOLS) {
      expect(turnOperationPresent(withRuns, { parentThreadId: null, capabilities: SPEC_CAPS, others: OTHERS, projectId: 'p1' }, op), op).toBe(true);
    }
  });

  it('[section:7bo43wak] [section:sf7rtxwi] 10.1-01 / 10.1-02: a plan-mode turn has no run_remote nor cancel_run, and — its row having the cell — keeps get_run as the companion', () => {
    const out = assemble(withRuns, { planMode: true }).out;
    expect(tools(out, 'run-tools')).toEqual(['get_run']);
    expect(allTools(out)).not.toContain('run_remote');
    expect(allTools(out)).not.toContain('cancel_run');
    // Plan mode on a row without the cell: nothing of run-tools, the server is not mounted.
    const bare = assemble(chat, { planMode: true }).out;
    expect(names(bare)).not.toContain('run-tools');
  });

  it('[section:7bo43wak] 10.1-04: a delegated thread has no run_remote (nor cancel_run, nor its companion get_run), even when its row has the cell', () => {
    const out = assemble(withRuns, { delegatedBy: 'ws/p0/t1' }).out;
    for (const op of RUN_TOOLS) expect(allTools(out), op).not.toContain(op);
    expect(names(out)).not.toContain('run-tools');
  });

  it('[section:7bo43wak] the consultation turn and the workflow sub-thread subtract run_remote and cancel_run too', () => {
    for (const turn of [{ peerTurn: true }, { workflowStep: true }] as const) {
      const out = assemble(withRuns, turn).out;
      expect(allTools(out), JSON.stringify(turn)).not.toContain('run_remote');
      expect(allTools(out), JSON.stringify(turn)).not.toContain('cancel_run');
    }
  });

  it('[section:7bo43wak] 10.1-05: a top-level chat thread of a Spec project has no run_remote — its row has no remote-runs:dispatch, and run-tools is not mounted', () => {
    expect(rowSelfHas(chat, 'remote-runs:dispatch')).toBe(false);
    const out = assemble(chat).out;
    for (const op of RUN_TOOLS) expect(allTools(out), op).not.toContain(op);
    expect(names(out)).not.toContain('run-tools');
  });

  it('[section:7bo43wak] no row of the registry has remote-runs:dispatch, so no value has run_remote or cancel_run (the module names no value)', () => {
    for (const row of Object.values(CONTEXT_TYPE_REGISTRY)) {
      for (const caps of [SPEC_CAPS, CODE_CAPS]) {
        const turn = { parentThreadId: null, capabilities: caps, others: OTHERS, projectId: 'p1' };
        expect(turnOperationPresent(row, turn, 'run_remote'), row.value).toBe(false);
        expect(turnOperationPresent(row, turn, 'cancel_run'), row.value).toBe(false);
      }
    }
  });
});

/**
 * 2.2.18 (M05 `iatop5pj`, M77 `v11xnvt3` / `n9aokqj2`, M46 `exchr4q9`, M31
 * `bblc0pf2`) — the `chat` row carries `workflow-runs:dispatch` and
 * `workflow:dispatch` in `others`; what a `chat` turn gets is decided by level 1,
 * the project type's mode of the cell toward others, never by a non-empty
 * relation. The turn is built from the host type entries (subjects, switches and
 * modes toward others), the servers are the real `dispatch-tools` and
 * `transagent-tools`, the latter declaring `project` exactly as the turn handler
 * decides it (`turnDeclaresTargetParam`).
 */
describe('chat in an Agent project and in a spec project: level 1 decides (2.2.18)', () => {
  const entryOf = (slug: string) => HOST_PROJECT_TYPE_ENTRIES.find((t) => t.slug === slug)!;
  const typeTurn = (slug: string): TurnMountContext => {
    const entry = entryOf(slug);
    return {
      parentThreadId: null,
      delegatedBy: null,
      capabilities: new Set(typeItemsOf(entry)),
      others: entry.capabilities.others,
      projectId: `${slug}-1`,
    };
  };
  const dispatchServer = () =>
    buildDispatchToolsServer({
      projectId: 'p',
      threadId: 't',
      ownRuns: null,
      dispatchIn: async () => {
        throw new Error('not called');
      },
    }) as unknown as McpServerFactory;
  const transagentServer = (turn: TurnMountContext) =>
    buildTransagentToolsServer({
      parentThreadId: 't',
      dispatcher: {} as unknown as TransagentDispatcher,
      crossProjectTransagent: turnDeclaresTargetParam(chat, turn, 'spawn_child_turn', 'project'),
    }) as unknown as McpServerFactory;
  const assembleTyped = (slug: string) => {
    const turn = typeTurn(slug);
    return assembleTurnMcpServers({
      row: chat,
      turn,
      buildPool: () => [],
      handlerServers: { [DISPATCH_TOOLS_SERVER]: dispatchServer, 'transagent-tools': () => transagentServer(turn) },
    });
  };
  /** The parameters a mounted tool declares. */
  const paramsOf = (entries: readonly TurnServerEntry[], tool: string): string[] | undefined => {
    const declared = entries.flatMap((e) => e.server.tools ?? []).find((t) => t.name === tool);
    if (!declared) return undefined;
    const schema = declared.inputSchema as unknown;
    // A loose object schema (`run_workflow`) carries its parameters in `shape`; a raw shape is them.
    const shape = schema instanceof z.ZodObject ? schema.shape : ((schema as { shape?: object }).shape ?? (schema as object));
    return Object.keys(shape).sort();
  };

  it('[ac:ac-w-turze-chat-projektu-typu-agent-dekl] [section:iatop5pj] [section:n9aokqj2] in a chat turn of an Agent project run_workflow is present and declares `project`', () => {
    expect(chat.cells.others).toEqual(expect.arrayContaining(['workflow-runs:dispatch', 'workflow:dispatch']));
    const out = assembleTyped('agent');
    expect(names(out)).toContain(DISPATCH_TOOLS_SERVER);
    expect(paramsOf(out, 'run_workflow')).toContain('project');
    expect(turnDeclaresTargetParam(chat, typeTurn('agent'), 'run_workflow', 'project')).toBe(true);
    // `stop_workflow` comes with it, `get_run_overview` as the companion.
    expect(tools(out, DISPATCH_TOOLS_SERVER)).toEqual(['run_workflow', 'stop_workflow', 'get_run_overview']);
  });

  it('[ac:ac-w-turze-chat-projektu-typu-agent-dekl-2] [section:iatop5pj] [section:n9aokqj2] in a chat turn of an Agent project run_workflow declares `workflowProject`', () => {
    const out = assembleTyped('agent');
    expect(paramsOf(out, 'run_workflow')).toContain('workflowProject');
    expect(turnDeclaresTargetParam(chat, typeTurn('agent'), 'run_workflow', 'workflowProject')).toBe(true);
  });

  it('[ac:ac-w-turze-chat-projektu-typu-agent-z-pu] [section:exchr4q9] [section:n9aokqj2] in a chat turn of an Agent project with an empty relation runTransagent declares `project`', () => {
    const turn = typeTurn('agent');
    // The relation is empty: no `pick` cell is turned on toward any project…
    expect(turnProjectCells(chat, turn, {})('other')).not.toContain('threads:dispatch');
    expect(turnProjectCells(chat, turn, undefined)('other')).not.toContain('threads:dispatch');
    // …yet the declaration does not read the relation: level 1 (`pick`) passes.
    expect(turnDeclaresTargetParam(chat, turn, 'spawn_child_turn', 'project')).toBe(true);
    expect(paramsOf(assembleTyped('agent'), 'runTransagent')).toContain('project');
  });

  it('[ac:ac-w-turze-chat-projektu-typu-spec-dekla] [section:exchr4q9] [section:v11xnvt3] in a chat turn of a spec project runTransagent does not declare `project`', () => {
    const turn = typeTurn('spec');
    expect(turnDeclaresTargetParam(chat, turn, 'spawn_child_turn', 'project')).toBe(false);
    const declared = paramsOf(assembleTyped('spec'), 'runTransagent');
    expect(declared).toBeDefined();
    expect(declared).not.toContain('project');
  });

  it('[ac:ac-w-turze-chat-projektu-typu-spec-nie-m] [section:iatop5pj] [section:v11xnvt3] a chat turn of a spec project has no run_workflow: the type\'s mode of workflow-runs:dispatch toward others is none', () => {
    const out = assembleTyped('spec');
    expect(allTools(out)).not.toContain('run_workflow');
    expect(allTools(out)).not.toContain('stop_workflow');
    expect(names(out)).not.toContain(DISPATCH_TOOLS_SERVER);
    expect(turnOperationPresent(chat, typeTurn('spec'), 'run_workflow')).toBe(false);
    // Level 1 decides, not the row: the same row and subjects with the Agent's modes toward others have it.
    const withAgentModes = { ...typeTurn('spec'), others: entryOf('agent').capabilities.others };
    expect(turnOperationPresent(chat, withAgentModes, 'run_workflow')).toBe(true);
  });

  it('[section:bblc0pf2] [section:n9aokqj2] the page and entity reads declare `project` where pages:read / entities:read toward others passes presence: in Agent, not in spec', () => {
    expect(turnSpecExploreProjectReads(chat, typeTurn('agent'))).toEqual({ pages: true, entities: true });
    expect(turnSpecExploreProjectReads(chat, typeTurn('spec'))).toEqual({ pages: false, entities: false });
  });

  it('[section:v11xnvt3] the other host types with pages give chat no run_workflow and no runTransagent `project`', () => {
    for (const slug of ['skill', 'writing-style']) {
      const turn = typeTurn(slug);
      expect(turnOperationPresent(chat, turn, 'run_workflow'), slug).toBe(false);
      expect(turnDeclaresTargetParam(chat, turn, 'spawn_child_turn', 'project'), slug).toBe(false);
    }
  });
});
