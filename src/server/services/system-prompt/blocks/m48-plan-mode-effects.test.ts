import { describe, expect, it } from 'vitest';
import { operationClassOf } from '../../../operations/profiles.js';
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
import { resolveHostToolRecord } from '../../../operations/host-tool-record.js';

/*
 * 2.2.8 (M48 `n7gxj8yo`, `cza7dl76`, brief §9) — `<claude4spec_plan_mode>` lists
 * no MCP tool the model must not call: plan mode is a hard modifier of the turn
 * for MCP tools (M44 `sf7rtxwi`), so the turn's tools are already narrowed. The
 * one MCP line left is "Call only with planMode: true", naming the mounted host
 * tools whose record cites `plan-mode-delegation`. The "Do not call" tests of
 * 2.1.80–2.2.10 (this file and `m48-plan-mode-classes.test.ts`) are retired with
 * the line they checked.
 */

const emptyHost = { listEntities: () => [] } as unknown as ProjectPluginHost;

type Inventory = NonNullable<SystemPromptInput['mcpInventory']>;
const mounted = (name: string, server: CapturedMcpServer): Inventory[number] => ({
  name,
  tools: server.tools.map((t) => t.name),
});

const BASE = {
  host: emptyHost,
  projectName: 'My Spec',
  cwd: '/tmp/my-spec',
  roots: [{ id: 'pages', name: 'pages', dir: 'pages', kind: 'pages' as const, builtin: true }],
  currentPagePath: null,
  currentPageBody: null,
  restoredTools: [],
};

function build(mcpInventory: Inventory, planMode = true): string {
  return buildSystemPrompt({ ...BASE, contextType: 'chat', planMode, mcpInventory });
}

/** The `<claude4spec_plan_mode>` block builder alone, handed the turn's inventory directly. */
function buildBlock(mcpInventory: Inventory): string {
  return composeSystemPrompt([{ block: 'claude4spec_plan_mode' }], {
    ...BASE,
    contextType: 'chat',
    planMode: true,
    mcpInventory,
  });
}

/** The tool names of the "Call only with planMode: true" line, or `null` for `(none mounted this turn)`. */
function planModeOnly(prompt: string): string[] | null {
  const line = /^ {2}- Call only with planMode: true: (.+?)\. The delegated turn/m.exec(prompt)?.[1];
  expect(line, 'the plan-mode block carries a "Call only with planMode: true" line').toBeDefined();
  if (line === '(none mounted this turn)') return null;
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
  patches: {} as Pick<PatchService, 'listPatches'>,
  plans: {} as Pick<PlanService, 'listPlans'>,
});
const C4S_TOOLS = buildC4sToolsServer();

const TOP_CHAT_INVENTORY: Inventory = [
  mounted('run-tools', RUN_TOOLS),
  mounted('transagent-tools', TRANSAGENT_TOOLS),
  mounted('c4s-tools', C4S_TOOLS),
  mounted('brief-tools', BRIEF_TOOLS),
  { name: 'entity-tools', tools: ['get_entities', 'update_entities'] },
  { name: 'sheet-tools', tools: ['grid_write'], plugin: true },
];

describe('M48 — <claude4spec_plan_mode> without a "Do not call" list (2.2.8)', () => {
  it('[section:da1d88do] with planMode = true the prompt has no "Do not call" line and no sentence that plan mode does not gate MCP tools', () => {
    const prompt = build(TOP_CHAT_INVENTORY);
    expect(prompt).toContain('<claude4spec_plan_mode>');
    expect(prompt).not.toMatch(/Do not call/);
    expect(prompt).not.toMatch(/does not gate/i);
    expect(prompt).not.toContain('plan-tools are the exception');
    expect(prompt).toContain(
      'The MCP tools of this turn are already narrowed to what plan mode allows. One kind carries a condition:',
    );
  });

  it('[section:n7gxj8yo] of the MCP tools, the block lists only the "Call only with planMode: true" line', () => {
    const block = /<claude4spec_plan_mode>\n([\s\S]*?)<\/claude4spec_plan_mode>/.exec(build(TOP_CHAT_INVENTORY))?.[1] ?? '';
    const mcpPart = block.split('One kind carries a condition:\n')[1]!.split('\n\n')[0]!;
    expect(mcpPart.split('\n')).toHaveLength(1);
    expect(mcpPart).toMatch(/^ {2}- Call only with planMode: true: /);
  });

  it('[section:cza7dl76] top-level chat thread: `runTransagent`, resolved to the `spawn_child_turn` record that cites `plan-mode-delegation`, is the one tool on the "Call only with planMode: true" line', () => {
    expect(TRANSAGENT_TOOLS.tools.map((t) => t.name)).toContain('runTransagent');
    const record = resolveHostToolRecord('runTransagent', { server: 'transagent-tools', channel: 'internal' });
    expect(record?.name).toBe('spawn_child_turn');
    expect(CATALOG.has('runTransagent')).toBe(false);
    expect(record?.rules?.some((r) => r.id === 'plan-mode-delegation' && r.exclusion === undefined)).toBe(true);
    expect(planModeOnly(build(TOP_CHAT_INVENTORY))).toEqual(['runTransagent']);
  });

  it('[section:cza7dl76] without a tool citing `plan-mode-delegation` the line says "(none mounted this turn)"', () => {
    expect(planModeOnly(buildBlock([mounted('run-tools', RUN_TOOLS), mounted('brief-tools', BRIEF_TOOLS)]))).toBeNull();
    expect(planModeOnly(buildBlock([]))).toBeNull();
    // `run_workflow` / `run_remote` cite no such rule: they are not on the line.
    expect(row('run_remote').rules?.some((r) => r.id === 'plan-mode-delegation') ?? false).toBe(false);
  });

  it('[section:n7gxj8yo] a value whose plan-mode posture is `niedostępna` (`codebase_chat`) gets no block', () => {
    const turn = buildSystemPrompt({
      ...BASE,
      contextType: 'codebase_chat',
      planMode: true,
      mcpInventory: [mounted('brief-tools', BRIEF_TOOLS)],
    });
    expect(turn).not.toContain('<claude4spec_plan_mode>');
    expect(build(TOP_CHAT_INVENTORY, false)).not.toContain('<claude4spec_plan_mode>');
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
    expect(operationClassOf(row('spawn_child_turn'))).toBe('transagent');
  });
});
