import { describe, expect, it } from 'vitest';
import { buildSystemPrompt, type SystemPromptInput } from '../../chat-context.js';
import { composeSystemPrompt } from '../compose.js';
import type { ProjectPluginHost } from '../../../core/plugin-host/types.js';
import type { BriefService } from '../../brief.js';
import type { PatchService } from '../../patch.js';
import type { PlanService } from '../../plan.js';
import type { CapturedMcpServer } from '../../../plugin-runtime/index.js';
import type { RunRemoteDeps } from '../../../runs/run-remote.js';
import type { RunReadDeps } from '../../../runs/run-read.js';
import type { TransagentDispatcher } from '../../../mcp/transagent-tools.js';
import { buildBriefToolsServer } from '../../../mcp/brief-tools.js';
import { buildC4sToolsServer } from '../../../mcp/c4s-tools.js';
import { buildRunToolsServer } from '../../../mcp/run-tools.js';
import { buildTransagentToolsServer } from '../../../mcp/transagent-tools.js';
import { CATALOG } from '../../../operations/catalog.js';
import { effectiveToolClass } from '../../../operations/profile-gate.js';
import { resolveHostToolRecord } from '../../../operations/host-tool-record.js';

/*
 * 2.1.82 (M48) — the "Do not call" line of `<claude4spec_plan_mode>` names only
 * the tools whose call would change something plan mode does not allow:
 *
 * - a host tool with a catalog record: class not `read` / `plan` / `peer` AND
 *   effects not `['none']` (2.1.198: `get_run` declares `db`, so it is listed);
 * - a host tool with no record: never;
 * - a plugin tool: effective class (`effectiveToolClass`) not `read` — an
 *   overlay envelope gives `write` whatever it declares.
 *
 * The inventory is built from the servers the host actually mounts, and each
 * case first pins the catalog facts it rests on, so a drift in the catalog data
 * (a class, an effect) fails here rather than silently moving the list.
 */

const emptyHost = { listEntities: () => [] } as unknown as ProjectPluginHost;

type Inventory = NonNullable<SystemPromptInput['mcpInventory']>;
const mounted = (name: string, server: CapturedMcpServer): Inventory[number] => ({
  name,
  tools: server.tools.map((t) => t.name),
});

function build(contextType: SystemPromptInput['contextType'], mcpInventory: Inventory): string {
  const input: SystemPromptInput = {
    host: emptyHost,
    projectName: 'My Spec',
    cwd: '/tmp/my-spec',
    roots: [{ id: 'pages', name: 'pages', dir: 'pages', kind: 'pages', builtin: true }],
    currentPagePath: null,
    currentPageBody: null,
    contextType,
    planMode: true,
    mcpInventory,
  };
  return buildSystemPrompt(input);
}

/**
 * 2.1.83 (M48) — the `<claude4spec_plan_mode>` block builder alone, handed the
 * turn's inventory directly. The `get_brief` / `update_brief` criteria live at
 * this level: the brief composition carries no plan-mode block (a brief turn has
 * no plan operation the block tells it to end with), so a brief-turn test would
 * have nothing to check.
 */
function buildBlock(mcpInventory: Inventory): string {
  return composeSystemPrompt([{ block: 'claude4spec_plan_mode' }], {
    host: emptyHost,
    projectName: 'My Spec',
    cwd: '/tmp/my-spec',
    roots: [{ id: 'pages', name: 'pages', dir: 'pages', kind: 'pages', builtin: true }],
    currentPagePath: null,
    currentPageBody: null,
    contextType: 'chat',
    planMode: true,
    mcpInventory,
  });
}

/** The tool names of the "Do not call:" line (empty for `(none mounted this turn)`). */
function doNotCall(prompt: string): string[] {
  const line = /^ {2}- Do not call: (.*)$/m.exec(prompt)?.[1];
  expect(line, 'the plan-mode block carries a "Do not call:" line').toBeDefined();
  if (line === '(none mounted this turn)') return [];
  return line!.split(',').map((t) => t.trim());
}

/** The catalog row a host tool is rendered from, by name. */
function row(name: string) {
  const op = CATALOG.get(name);
  expect(op, `${name} has a host catalog row`).toBeDefined();
  return op!;
}

// The real host servers; their handlers are never called here.
const BRIEF_TOOLS = buildBriefToolsServer({
  threadId: 't-brief',
  briefPath: 'briefs/b.md',
  briefService: {} as BriefService,
});
const RUN_TOOLS = buildRunToolsServer({
  deps: {} as RunRemoteDeps,
  readDeps: {} as RunReadDeps,
  threadId: 't-chat',
});
const TRANSAGENT_TOOLS = buildTransagentToolsServer({
  parentThreadId: 't-chat',
  dispatcher: {} as TransagentDispatcher,
  // With the services, the server carries its reads too (`list_patches`, `list_plans`).
  patches: {} as Pick<PatchService, 'listPatches'>,
  plans: {} as Pick<PlanService, 'listPlans'>,
});
const C4S_TOOLS = buildC4sToolsServer();

const BRIEF_INVENTORY: Inventory = [mounted('brief-tools', BRIEF_TOOLS)];
const TOP_CHAT_INVENTORY: Inventory = [
  mounted('run-tools', RUN_TOOLS),
  mounted('transagent-tools', TRANSAGENT_TOOLS),
  mounted('c4s-tools', C4S_TOOLS),
];

describe('M48 — <claude4spec_plan_mode> "Do not call" by class and effects (2.1.82)', () => {
  it('[ac:ac-m48-do-not-call-ask-poza-lista] `ask` of `c4s-tools` (class `peer`) is not on the list', () => {
    expect(C4S_TOOLS.tools.map((t) => t.name)).toContain('ask');
    expect(row('ask').opClass).toBe('peer');
    // `ask` is off by its class, not by its effects: it does declare some.
    expect(row('ask').sideEffects).not.toEqual(['none']);
    expect(doNotCall(build('chat', [mounted('c4s-tools', C4S_TOOLS)]))).not.toContain('ask');
  });

  it('[ac:ac-m48-do-not-call-get-brief-poza-lista] the block builder, handed an inventory with `get_brief` (class `brief`, effects `none`), does not list it', () => {
    expect(BRIEF_TOOLS.tools.map((t) => t.name)).toContain('get_brief');
    expect(row('get_brief').opClass).toBe('brief');
    expect(row('get_brief').sideEffects).toEqual(['none']);
    const prompt = buildBlock(BRIEF_INVENTORY);
    expect(prompt).toContain('<claude4spec_plan_mode>');
    expect(doNotCall(prompt)).not.toContain('get_brief');
  });

  it('[ac:ac-m48-do-not-call-update-brief-na-liscie] the block builder, handed an inventory with `update_brief` (class `brief`, effects other than `none`), lists it', () => {
    expect(BRIEF_TOOLS.tools.map((t) => t.name)).toContain('update_brief');
    expect(row('update_brief').opClass).toBe('brief');
    expect(row('update_brief').sideEffects).not.toContain('none');
    const prompt = buildBlock(BRIEF_INVENTORY);
    expect(prompt).toContain('<claude4spec_plan_mode>');
    expect(doNotCall(prompt)).toContain('update_brief');
  });

  // 2.1.198: `get_run` declares `db` (it writes a derived index in the workspace database),
  // so the retired `ac-m48-do-not-call-get-run-poza-lista` is replaced by its opposite.
  it('[ac:ac-m48-do-not-call-get-run-na-liscie] a plan-mode turn with `run-tools` mounted: `get_run` (class `runs`, effects `db`) is on the "Do not call" list of <claude4spec_plan_mode>', () => {
    expect(RUN_TOOLS.tools.map((t) => t.name)).toContain('get_run');
    expect(row('get_run').opClass).toBe('runs');
    expect(row('get_run').sideEffects).toEqual(['db']);
    expect(effectiveToolClass('get_run', { server: 'run-tools', channel: 'internal' })).toBe('runs');
    const prompt = build('chat', TOP_CHAT_INVENTORY);
    expect(prompt).toContain('<claude4spec_plan_mode>');
    expect(doNotCall(prompt)).toContain('get_run');
    // The same with only `run-tools` mounted.
    expect(doNotCall(build('chat', [mounted('run-tools', RUN_TOOLS)]))).toContain('get_run');
  });

  it('`list_briefs` of `brief-tools` (effects `none`) is not on the list (2.1.151: no longer on transagent-tools)', () => {
    expect(TRANSAGENT_TOOLS.tools.map((t) => t.name)).not.toContain('list_briefs');
    expect(BRIEF_TOOLS.tools.map((t) => t.name)).toContain('list_briefs');
    expect(row('list_briefs').sideEffects).toEqual(['none']);
    expect(doNotCall(buildBlock(BRIEF_INVENTORY))).not.toContain('list_briefs');
  });

  it('[ac:ac-m48-do-not-call-list-briefs-poza-lista] a `codebase_chat` turn in plan mode: `list_briefs` of `brief-tools` (effects `none`) is not on the "Do not call" list — neither in the turn nor in the block handed that inventory', () => {
    expect(row('list_briefs').sideEffects).toEqual(['none']);
    const inventory: Inventory = [{ name: 'brief-tools', tools: BRIEF_TOOLS.tools.map((t) => t.name) }];
    // 2.1.151 (M48 `n7gxj8yo`): the `codebase_chat` recipe has no plan-mode block (posture `niedostępna`).
    const turn = build('codebase_chat', inventory);
    expect(turn).not.toContain('<claude4spec_plan_mode>');
    expect(turn).not.toMatch(/Do not call:[^\n]*\blist_briefs\b/);
    expect(doNotCall(buildBlock(inventory))).not.toContain('list_briefs');
  });

  it('[ac:ac-m48-do-not-call-run-remote-na-liscie] a plan-mode turn with `run-tools` mounted: `run_remote` (class `runs`, effects `db`) is on the "Do not call" list of <claude4spec_plan_mode>', () => {
    expect(RUN_TOOLS.tools.map((t) => t.name)).toContain('run_remote');
    expect(row('run_remote').opClass).toBe('runs');
    expect(row('run_remote').sideEffects).toEqual(['db']);
    // `runs` is not one of the exempt classes (`read`, `plan`, `peer`), and the effects are not `none`.
    expect(effectiveToolClass('run_remote', { server: 'run-tools', channel: 'internal' })).toBe('runs');
    const prompt = build('chat', TOP_CHAT_INVENTORY);
    expect(prompt).toContain('<claude4spec_plan_mode>');
    expect(doNotCall(prompt)).toContain('run_remote');
    // The same with only `run-tools` mounted.
    expect(doNotCall(build('chat', [mounted('run-tools', RUN_TOOLS)]))).toContain('run_remote');
  });

  /*
   * 2.1.199 (M48 `cza7dl76`) — `spawn_child_turn` cites `plan-mode-delegation`, so
   * `runTransagent` stands on the "Call only with planMode: true" line instead;
   * the criterion `ac-m48-do-not-call-runtransagent-na-liscie` is retired.
   */
  it('top-level chat thread: `runTransagent`, resolved to the `spawn_child_turn` record its declared renderings point at (class `transagent`, effects `file`·`db`·`ui-notify`), is off the list and on the "Call only with planMode: true" line', () => {
    expect(TRANSAGENT_TOOLS.tools.map((t) => t.name)).toContain('runTransagent');
    // 2.1.83 — the record comes from the ONE definition the gate uses too.
    const record = resolveHostToolRecord('runTransagent', { server: 'transagent-tools', channel: 'internal' });
    expect(record?.name).toBe('spawn_child_turn');
    expect(record?.opClass).toBe('transagent');
    expect(record?.sideEffects).toEqual(['file', 'db', 'ui-notify']);
    expect(effectiveToolClass('runTransagent', { server: 'transagent-tools' })).toBe('transagent');
    // `runTransagent` has no row of its own name: it is the declared `internal`
    // rendering of `spawn_child_turn`, and that row carries its class and effects.
    expect(CATALOG.has('runTransagent')).toBe(false);
    const spawn = CATALOG.list().filter((op) => op.renderings?.internal?.includes('transagent-tools.runTransagent'));
    expect(spawn.map((op) => op.name)).toEqual(['spawn_child_turn']);
    expect(spawn[0]!.opClass).toBe('transagent');
    expect(spawn[0]!.sideEffects).not.toContain('none');
    expect(spawn[0]!.rules?.some((r) => r.id === 'plan-mode-delegation' && r.exclusion === undefined)).toBe(true);
    const prompt = build('chat', TOP_CHAT_INVENTORY);
    const list = doNotCall(prompt);
    expect(list).not.toContain('runTransagent');
    // The whole top-level chat list: the remote delegation, the cancel and the
    // Run read that writes the registry index (2.1.198: `get_run` effect `db`).
    expect(list).toEqual(['cancel_run', 'get_run', 'run_remote']);
    expect(/^ {2}- Call only with planMode: true: (.+?)\. /m.exec(prompt)?.[1]).toBe('runTransagent');
  });

  it('[ac:ac-m48-do-not-call-plugin-read-baza-poza-lista] a plugin tool from a base-layer envelope declaring `operationClass: \'read\'` is not on the list', () => {
    expect(effectiveToolClass({ name: 'grid_read', operationClass: 'read' }, { plugin: true })).toBe('read');
    const prompt = build('chat', [
      { name: 'sheet-tools', tools: ['grid_read', 'grid_write'], plugin: true, operationClasses: { grid_read: 'read' } },
    ]);
    const list = doNotCall(prompt);
    expect(list).not.toContain('grid_read');
    // Negative control: the undeclared tool of the same server gets `write` and is listed.
    expect(list).toEqual(['grid_write']);
  });

  it('[ac:ac-m48-do-not-call-plugin-read-nakladka-na-liscie] a plugin tool from a project-local overlay envelope declaring `operationClass: \'read\'` is on the list (the overlay gives `write`)', () => {
    expect(effectiveToolClass({ name: 'grid_read', operationClass: 'read' }, { plugin: true, overlay: true })).toBe('write');
    const prompt = build('chat', [
      {
        name: 'sheet-tools',
        tools: ['grid_read'],
        plugin: true,
        overlay: true,
        operationClasses: { grid_read: 'read' },
      },
    ]);
    expect(doNotCall(prompt)).toContain('grid_read');
  });
});

/*
 * 2.2.10 (M44 `7q3ny9bb`, M66 `8icfbtzp`, spec-operation `submit-result`) — the
 * servers of the step pin are mounted outside the row's cells: a node in plan
 * mode hands its result with `submit_result` (class `write`, effect `file`), so
 * no tool of `workflow-tools` is on the "Do not call" line; a write tool of
 * another host server still is.
 */
describe('M48 — the tools of the step pin are not on the "Do not call" list (2.2.10)', () => {
  it('[section:7q3ny9bb] `submit_result` of `workflow-tools` (class `write`, effect `file`) is not listed in a plan-mode turn', () => {
    expect(row('submit_result').opClass).toBe('write');
    expect(row('submit_result').sideEffects).toEqual(['file']);
    expect(resolveHostToolRecord('submit_result', { server: 'workflow-tools', channel: 'internal' })?.name).toBe('submit_result');
    const inventory: Inventory = [
      { name: 'workflow-tools', tools: ['get_my_step', 'validate_result', 'submit_result', 'get_run_input', 'get_run_overview', 'get_run_diff'] },
      mounted('brief-tools', BRIEF_TOOLS),
    ];
    const list = doNotCall(buildBlock(inventory));
    expect(list).not.toContain('submit_result');
    expect(list).toContain('update_brief');
  });
});

describe('the catalog — effects of operations that hand work on (2.1.82)', () => {
  it('`none` never combines with another effect, and no operation of class `transagent` or `runs` that delegates (spawn_child_turn, run_turn, run_remote) or `ask` declares `none`', () => {
    for (const op of CATALOG.list()) {
      if (op.sideEffects.includes('none')) expect(op.sideEffects, op.name).toEqual(['none']);
    }
    for (const name of ['spawn_child_turn', 'run_turn', 'run_remote', 'ask']) {
      expect(row(name).sideEffects, name).not.toContain('none');
    }
  });
});
