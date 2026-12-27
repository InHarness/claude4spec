import { describe, it, expect, beforeEach, vi } from 'vitest';
import { validateSubagents } from '@inharness-ai/agent-adapters';
import { buildClaudeCodeToolPolicy } from '@inharness-ai/agent-adapters/claude-code';
import {
  resolvePluginSubagents,
  sanitizeSubagentDefinition,
  hostFrame,
  NON_DELEGABLE_TOOLS,
  RESERVED_SUBAGENT_NAMES,
  DEFAULT_SUBAGENT_TURNS,
  MAX_SUBAGENT_TURNS,
  __resetSubagentWarnings,
  type ToolCellLookup,
} from './plugin-subagents.js';
import { turnToolCell, type ToolCell } from '../operations/profile-gate.js';
import { TRANSAGENT_TOOL_FULL_NAME } from '../mcp/transagent-tools.js';
import type { PluginSubagentContribution } from '../../shared/plugin-host/manifest.js';

const contrib = (over: Partial<PluginSubagentContribution> = {}): PluginSubagentContribution => ({
  name: 'domain-explore',
  description: 'Explores the domain.',
  promptBody: 'Do the domain thing.',
  tools: ['mcp__reference-tools__get_page'],
  ...over,
});

/** Collect warnings instead of spamming the console, and assert on them. */
function sink() {
  const messages: string[] = [];
  return { warn: (m: string) => messages.push(m), messages };
}

const resolve = (
  contributions: PluginSubagentContribution[],
  over: Partial<Parameters<typeof resolvePluginSubagents>[0]> = {},
) => {
  const s = sink();
  const out = resolvePluginSubagents({
    contextType: 'chat',
    contributions,
    hasSkillSlug: () => true,
    taken: new Set(['spec-explore']),
    warn: s.warn,
    ...over,
  });
  return { out, messages: s.messages };
};

beforeEach(() => {
  __resetSubagentWarnings();
});

/**
 * 2.2.33 (M45 `hmz4m74c`, `fzhla3cc`; M44 `3f5ej79s`) — a turn's effective-cell lookup,
 * built the way `agent-turn.ts` builds it: each mounted tool's cell from `turnToolCell`,
 * keyed by its qualified name. `servers` maps a server to its layer (`host` | `base` |
 * `overlay`) and its tool declarations.
 */
function cellLookup(
  servers: Record<string, { layer: 'host' | 'base' | 'overlay'; tools: { name: string; operationClass?: 'read' | 'write' }[] }>,
): ToolCellLookup {
  const cells = new Map<string, ToolCell>();
  for (const [server, { layer, tools }] of Object.entries(servers)) {
    for (const tool of tools) {
      const cell = turnToolCell(tool, { server, plugin: layer !== 'host', overlay: layer === 'overlay' });
      if (cell) cells.set(`mcp__${server}__${tool.name}`, cell);
    }
  }
  return (qualified) => cells.get(qualified);
}

describe('sanitizeSubagentDefinition — mutating means no `read` in the effective cell (2.2.33)', () => {
  const sanitize = (tools: string[], toolCell: ToolCellLookup) => {
    const s = sink();
    let out!: ReturnType<typeof sanitizeSubagentDefinition>;
    expect(() => {
      out = sanitizeSubagentDefinition({ name: 'x', description: 'd', prompt: 'p', tools }, s.warn, undefined, toolCell);
    }).not.toThrow();
    return { tools: out.tools, messages: s.messages };
  };

  it('a plugin tool without operationClass is removed', () => {
    const lookup = cellLookup({ 'widget-tools': { layer: 'base', tools: [{ name: 'get_widget' }] } });
    const { tools, messages } = sanitize(['mcp__widget-tools__get_widget', 'Read'], lookup);
    expect(tools).toEqual(['Read']);
    expect(messages.some((m) => m.includes('mcp__widget-tools__get_widget') && m.includes('entities:write'))).toBe(true);
  });

  it('a base-layer tool declaring read passes, whatever write verb its name carries (link_x)', () => {
    const lookup = cellLookup({ 'widget-tools': { layer: 'base', tools: [{ name: 'link_x', operationClass: 'read' }] } });
    const { tools, messages } = sanitize(['mcp__widget-tools__link_x'], lookup);
    expect(tools).toEqual(['mcp__widget-tools__link_x']);
    expect(messages).toEqual([]);
  });

  it('a project-local overlay tool declaring read is removed', () => {
    const lookup = cellLookup({ 'local-tools': { layer: 'overlay', tools: [{ name: 'get_foo', operationClass: 'read' }] } });
    const { tools, messages } = sanitize(['mcp__local-tools__get_foo'], lookup);
    expect(tools).toEqual([]);
    expect(messages).toHaveLength(1);
  });

  it('a host tool without a record has no cell: removed with a warning, never an error', () => {
    const lookup = cellLookup({ 'reference-tools': { layer: 'host', tools: [{ name: 'get_page' }, { name: 'no_such_record_tool' }] } });
    // The fixture itself: the record-less host tool really resolves to no cell.
    expect(lookup('mcp__reference-tools__no_such_record_tool')).toBeUndefined();
    const { tools, messages } = sanitize(
      ['mcp__reference-tools__get_page', 'mcp__reference-tools__no_such_record_tool'],
      lookup,
    );
    expect(tools).toEqual(['mcp__reference-tools__get_page']);
    expect(messages.some((m) => m.includes('no_such_record_tool') && m.includes('no effective cell'))).toBe(true);
  });

  it('a host write tool is removed by its record cell, and a throwing lookup costs only the tool', () => {
    const lookup = cellLookup({ 'entity-tools': { layer: 'host', tools: [{ name: 'create_entities' }, { name: 'get_entities' }] } });
    expect(sanitize(['mcp__entity-tools__create_entities', 'mcp__entity-tools__get_entities'], lookup).tools).toEqual([
      'mcp__entity-tools__get_entities',
    ]);
    const throwing: ToolCellLookup = () => {
      throw new Error('boom');
    };
    expect(sanitize(['mcp__entity-tools__get_entities', 'Read'], throwing).tools).toEqual(['Read']);
  });

  it('the name is not an input: the same name passes or goes by its cell alone', () => {
    const read = cellLookup({ srv: { layer: 'base', tools: [{ name: 'delete_rows', operationClass: 'read' }] } });
    const write = cellLookup({ srv: { layer: 'base', tools: [{ name: 'delete_rows', operationClass: 'write' }] } });
    expect(sanitize(['mcp__srv__delete_rows'], read).tools).toEqual(['mcp__srv__delete_rows']);
    expect(sanitize(['mcp__srv__delete_rows'], write).tools).toEqual([]);
  });

  it('the non-delegable list is unchanged and checked first, cell or no cell', () => {
    const lookup: ToolCellLookup = () => ({ przedmiot: 'entities', dzialanie: 'read' }) as ToolCell;
    const { tools, messages } = sanitize([...NON_DELEGABLE_TOOLS, 'Read'], lookup);
    expect(tools).toEqual(['Read']);
    expect(messages.every((m) => m.includes('non-delegable'))).toBe(true);
    expect(NON_DELEGABLE_TOOLS).toEqual(expect.arrayContaining(['Agent', 'Task', 'Skill', TRANSAGENT_TOOL_FULL_NAME]));
  });

  it('the lookup rides the run surface into resolvePluginSubagents', () => {
    const toolCell = cellLookup({
      'reference-tools': { layer: 'host', tools: [{ name: 'get_page' }] },
      'widget-tools': { layer: 'base', tools: [{ name: 'list_widgets' }] },
    });
    const { out } = resolve(
      [contrib({ tools: ['mcp__reference-tools__get_page', 'mcp__widget-tools__list_widgets'] })],
      { surface: { mcpServers: new Set(['reference-tools', 'widget-tools']), builtins: new Set(), toolCell } },
    );
    expect(out[0]!.tools).toEqual(['mcp__reference-tools__get_page']);
  });

  it('without a lookup the cell step is not applied — it never falls back to the name', () => {
    const out = sanitizeSubagentDefinition(
      { name: 'x', description: 'd', prompt: 'p', tools: ['mcp__entity-tools__create_entities'] },
      () => {},
    );
    expect(out.tools).toEqual(['mcp__entity-tools__create_entities']);
  });
});

describe('sanitizeSubagentDefinition', () => {
  it('subtracts every non-delegable primitive, warning rather than throwing', () => {
    const s = sink();
    const out = sanitizeSubagentDefinition(
      {
        name: 'x',
        description: 'd',
        prompt: 'p',
        tools: ['Read', 'Agent', 'Task', 'Skill', TRANSAGENT_TOOL_FULL_NAME],
      },
      s.warn,
    );
    expect(out.tools).toEqual(['Read']);
    expect(s.messages).toHaveLength(4);
  });

  it('is applied to the built-ins too — the ban is enforced by code, not review', () => {
    const s = sink();
    const out = sanitizeSubagentDefinition(
      { name: 'spec-explore', description: 'd', prompt: 'p', tools: ['Skill', 'Read'] },
      s.warn,
    );
    expect(out.tools).not.toContain('Skill');
  });

  it('leaves a definition with no toolset alone (omitted ≠ empty)', () => {
    const def = { name: 'x', description: 'd', prompt: 'p' };
    expect(sanitizeSubagentDefinition(def)).toBe(def);
  });

  it('drops the whole delegation group, not just Agent/Task (agent-adapters 0.9.12)', () => {
    const s = sink();
    const out = sanitizeSubagentDefinition(
      {
        name: 'nester',
        description: 'd',
        prompt: 'p',
        tools: ['Read', 'Workflow', 'SendMessage', 'ListAgents', 'RemoteTrigger', 'Agent'],
      },
      s.warn,
    );
    expect(out.tools).toEqual(['Read']);
    for (const t of ['Agent', 'Task', 'SendMessage', 'ListAgents', 'ListPeers', 'Workflow', 'RemoteTrigger']) {
      expect(NON_DELEGABLE_TOOLS).toContain(t);
    }
  });

  it('keeps the floor Agent/Task/Skill/Bash banned on a library whose catalog derivation is empty', async () => {
    vi.resetModules();
    vi.doMock('@inharness-ai/agent-adapters/claude-code', async (orig) => ({
      ...(await orig<typeof import('@inharness-ai/agent-adapters/claude-code')>()),
      buildClaudeCodeToolPolicy: () => ({ deny: [undefined] }),
    }));
    try {
      const mod = await import('./plugin-subagents.js');
      expect(mod.NON_DELEGABLE_TOOLS).toEqual(
        expect.arrayContaining(['Agent', 'Task', 'Skill', 'Bash', TRANSAGENT_TOOL_FULL_NAME]),
      );
      expect(mod.NON_DELEGABLE_TOOLS.every((t) => typeof t === 'string')).toBe(true);
      const out = mod.sanitizeSubagentDefinition(
        { name: 'x', description: 'd', prompt: 'p', tools: ['Read', 'Agent', 'Task', 'Skill', 'Bash'] },
        () => {},
      );
      expect(out.tools).toEqual(['Read']);
    } finally {
      vi.doUnmock('@inharness-ai/agent-adapters/claude-code');
      vi.resetModules();
    }
  });

  it('drift guard: the hardcoded literal still matches the real tool name', () => {
    expect(NON_DELEGABLE_TOOLS).toContain(TRANSAGENT_TOOL_FULL_NAME);
  });

  /**
   * 2.1.128 (M45 `hmz4m74c`): the non-delegable set takes the members of BOTH the
   * `delegation` and the `orchestration` group from the adapter's catalog, each asked
   * for on its own.
   */
  it('carries every member of the delegation, orchestration, shell and skills catalogs, and strips them', () => {
    for (const group of ['delegation', 'orchestration', 'shell', 'skills'] as const) {
      const members = (buildClaudeCodeToolPolicy([group])?.deny ?? []).filter(
        (t): t is string => typeof t === 'string',
      );
      expect(members.length, group).toBeGreaterThan(0);
      for (const t of members) expect(NON_DELEGABLE_TOOLS, `${group}: ${t}`).toContain(t);

      const s = sink();
      const out = sanitizeSubagentDefinition(
        { name: 'nester', description: 'd', prompt: 'p', tools: ['Read', ...members] },
        s.warn,
      );
      expect(out.tools, group).toEqual(['Read']);
      expect(s.messages, group).toHaveLength(members.length);
    }
  });

  it('asks the catalog for orchestration separately — the delegation catalog alone would leave its tools in', async () => {
    vi.resetModules();
    vi.doMock('@inharness-ai/agent-adapters/claude-code', async (orig) => ({
      ...(await orig<typeof import('@inharness-ai/agent-adapters/claude-code')>()),
      buildClaudeCodeToolPolicy: (groups: string[]) =>
        groups.length === 1 && groups[0] === 'delegation'
          ? { allow: [], deny: ['Agent', 'SendMessage'] }
          : groups.length === 1 && groups[0] === 'orchestration'
            ? { allow: [], deny: ['Workflow', 'RemoteTrigger'] }
            : undefined,
    }));
    try {
      const mod = await import('./plugin-subagents.js');
      // `shell` and `skills` derive nothing here: the floor still bans Bash and Skill.
      expect(mod.NON_DELEGABLE_TOOLS).toEqual(
        expect.arrayContaining(['Agent', 'Task', 'SendMessage', 'Workflow', 'RemoteTrigger', 'Skill', 'Bash']),
      );
      const out = mod.sanitizeSubagentDefinition(
        { name: 'x', description: 'd', prompt: 'p', tools: ['Read', 'Workflow', 'RemoteTrigger'] },
        () => {},
      );
      expect(out.tools).toEqual(['Read']);
    } finally {
      vi.doUnmock('@inharness-ai/agent-adapters/claude-code');
      vi.resetModules();
    }
  });

  /**
   * 2.2.41 (M45 `w3ygu2or`): the shell members are non-delegable — a row's restoration is a
   * decision about the main turn, not about delegation.
   */
  it('carries Bash and Skill — the shell and skills members — next to the floor', () => {
    expect(NON_DELEGABLE_TOOLS).toEqual(
      expect.arrayContaining(['Agent', 'Task', 'Skill', 'Bash', TRANSAGENT_TOOL_FULL_NAME]),
    );
    const shell = (buildClaudeCodeToolPolicy(['shell'])?.deny ?? []).filter((t): t is string => typeof t === 'string');
    expect(shell).toContain('Bash');
    const skills = (buildClaudeCodeToolPolicy(['skills'])?.deny ?? []).filter((t): t is string => typeof t === 'string');
    for (const t of [...shell, ...skills]) expect(NON_DELEGABLE_TOOLS, t).toContain(t);
  });

  it('[ac:ac-subagent-pluginu-w-turze-chat-nie-ma] a plugin subagent listing Bash in a chat turn (restored Bash in the surface) loses it with a warning, not an error', () => {
    // The chat row with access unlocked and plan off: the surface holds the restored Bash.
    const surface = { mcpServers: new Set(['reference-tools']), builtins: new Set(['Read', 'Grep', 'Glob', 'Bash']) };
    let result!: ReturnType<typeof resolve>;
    expect(() => {
      result = resolve([contrib({ tools: ['Bash', 'mcp__reference-tools__get_page'] })], { surface });
    }).not.toThrow();
    expect(result.out).toHaveLength(1);
    expect(result.out[0]!.tools).toEqual(['mcp__reference-tools__get_page']);
    expect(result.messages.some((m) => m.includes('"Bash"') && m.includes('non-delegable'))).toBe(true);
  });

  it('[ac:ac-pod-plan-mode-narzedzie-skill-jest-ni-4] no definition keeps Skill — built-in or contributed, with or without a run surface', () => {
    const surface = { mcpServers: new Set(['reference-tools']), builtins: new Set(['Read', 'Skill']) };
    for (const name of ['spec-explore', 'diff-explore', 'domain-explore']) {
      for (const sfc of [undefined, surface]) {
        const out = sanitizeSubagentDefinition(
          { name, description: 'd', prompt: 'p', tools: ['Skill', 'Read', 'mcp__reference-tools__get_page'] },
          () => {},
          sfc,
        );
        expect(out.tools, name).not.toContain('Skill');
        expect(out.tools, name).toEqual(['Read', 'mcp__reference-tools__get_page']);
      }
    }
    const { out } = resolve([contrib({ tools: ['Skill', 'mcp__reference-tools__get_page'] })], { surface });
    expect(out).toHaveLength(1);
    expect(out[0]!.tools).toEqual(['mcp__reference-tools__get_page']);
  });
});

describe('resolvePluginSubagents — context-type selector', () => {
  it('omitting contextTypes means chat only, never "everywhere"', () => {
    const c = [contrib()];
    expect(resolve(c, { contextType: 'chat' }).out).toHaveLength(1);
    for (const ct of ['codebase_chat', 'patch', 'pages_reader'] as const) {
      expect(resolve(c, { contextType: ct }).out).toHaveLength(0);
    }
  });

  it('an explicit list is honoured exactly', () => {
    const c = [contrib({ contextTypes: ['codebase_chat', 'code_reader'] })];
    expect(resolve(c, { contextType: 'codebase_chat' }).out).toHaveLength(1);
    expect(resolve(c, { contextType: 'code_reader' }).out).toHaveLength(1);
    expect(resolve(c, { contextType: 'chat' }).out).toHaveLength(0);
    expect(resolve(c, { contextType: 'patch' }).out).toHaveLength(0);
  });

  it('a filtered-out contribution is silent — the selector is not an error', () => {
    expect(resolve([contrib()], { contextType: 'codebase_chat' }).messages).toEqual([]);
  });
});

describe('resolvePluginSubagents — `contextTypes: []` means nowhere (M13 `irsmg4jn`)', () => {
  it('[ac:ac-wklad-subagentowy-pluginu-z-contextty] an empty list enters no value, silently', () => {
    const c = [contrib({ contextTypes: [] })];
    for (const ct of ['chat', 'patch', 'pages_reader', 'codebase_chat', 'code_reader'] as const) {
      const { out, messages } = resolve(c, { contextType: ct });
      expect(out, ct).toEqual([]);
      expect(messages, ct).toEqual([]);
    }
  });
});

describe('resolvePluginSubagents — a row that rejects plugin subagents (M45 `uomqh1pu`)', () => {
  it('[ac:ac-wklad-subagentowy-pluginu-ktorego-con] skips a contribution whose contextTypes names the value', () => {
    const c = [contrib({ contextTypes: ['patch', 'chat'] })];
    expect(resolve(c, { contextType: 'patch', rowRejectsPluginSubagents: true }).out).toEqual([]);
    // The same contribution enters normally where the row has one.
    expect(resolve(c, { contextType: 'chat' }).out.map((d) => d.name)).toEqual(['domain-explore']);
    expect(resolve(c, { contextType: 'patch', rowRejectsPluginSubagents: false }).out).toHaveLength(1);
  });

  it('[ac:ac-pominiecie-wkladu-subagentowego-plugi] warns, naming the skipped contribution and the value', () => {
    const { messages } = resolve([contrib({ contextTypes: ['patch'] })], { contextType: 'patch', rowRejectsPluginSubagents: true });
    expect(messages).toHaveLength(1);
    expect(messages[0]).toContain('"domain-explore"');
    expect(messages[0]).toContain('"patch"');
    expect(messages[0]).toContain('does not accept plugin subagents');
  });

  it('stays silent for a contribution that does not name the value at all', () => {
    expect(resolve([contrib()], { contextType: 'patch', rowRejectsPluginSubagents: true }).messages).toEqual([]);
  });

  it('says it once per process through the default warn channel', () => {
    const spy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const args = {
        contextType: 'patch' as const,
        contributions: [contrib({ contextTypes: ['patch'] })],
        hasSkillSlug: () => true,
        taken: new Set<string>(),
        rowRejectsPluginSubagents: true,
      };
      resolvePluginSubagents(args);
      resolvePluginSubagents(args);
      expect(spy).toHaveBeenCalledTimes(1);
    } finally {
      spy.mockRestore();
    }
  });
});

describe('resolvePluginSubagents — names', () => {
  it('reserves the host built-in names against any contribution', () => {
    for (const name of RESERVED_SUBAGENT_NAMES) {
      const { out, messages } = resolve([contrib({ name })]);
      expect(out).toHaveLength(0);
      expect(messages[0]!).toMatch(/collides with a built-in/);
    }
  });

  it('[ac:ac-dwa-pluginy-wnoszace-subagenta-o-tej] keeps the first by discovery order on a duplicate name, and the turn still starts', () => {
    let result!: ReturnType<typeof resolve>;
    expect(() => {
      result = resolve([
        contrib({ name: 'dup', promptBody: 'FIRST' }),
        contrib({ name: 'dup', promptBody: 'SECOND' }),
      ]);
    }).not.toThrow();
    const { out, messages } = result;
    expect(out).toHaveLength(1);
    expect(out[0]!.prompt).toContain('FIRST');
    expect(out[0]!.prompt).not.toContain('SECOND');
    expect(messages.some((m) => /contributed more than once/.test(m))).toBe(true);
    // Deduplicated BEFORE dispatch: the library's pre-run gate accepts the set.
    expect(() => validateSubagents(out)).not.toThrow();
  });

  it('skips a malformed contribution without taking its siblings down', () => {
    const { out } = resolve([
      contrib({ name: '' }),
      { ...contrib({ name: 'ok' }), tools: undefined as unknown as string[] },
      contrib({ name: 'good' }),
    ]);
    expect(out.map((s) => s.name)).toEqual(['good']);
  });
});

describe('resolvePluginSubagents — host prompt frame', () => {
  it('prepends the frame and keeps the plugin body last', () => {
    const { out } = resolve([contrib({ promptBody: 'BODY-MARKER' })]);
    const prompt = out[0]!.prompt;
    expect(prompt.startsWith('You are a read-only explorer subagent')).toBe(true);
    expect(prompt.endsWith('BODY-MARKER')).toBe(true);
  });

  it('carries the four invariants a plugin cannot override', () => {
    const prompt = resolve([contrib()]).out[0]!.prompt;
    expect(prompt).toContain('NEVER mutate anything');
    expect(prompt).toContain('Report POINTERS, not dumps');
    expect(prompt).toContain('mcp__skill-tools__load_skill_file');
    expect(prompt).toMatch(/may not spawn another agent/);
  });

  /**
   * 0.2.57 — reacting to `truncated: true` is a property of the READ CHANNEL, not of
   * anyone's writing style, so the host states it once per definition instead of leaving
   * every plugin author to rediscover it. A contributed explorer holding `get_sections`
   * used to get no budget guidance at all.
   */
  it('carries the truncation protocol, so a plugin need not reimplement it', () => {
    const prompt = resolve([contrib({ promptBody: 'BODY-MARKER' })]).out[0]!.prompt;
    expect(prompt).toContain('truncated: true');
    expect(prompt).toContain('edges');
    expect(prompt).toMatch(/Do NOT repeat the same call/);
    // The body still comes last: the frame grew, it did not swallow the assignment.
    expect(prompt.indexOf('truncated: true')).toBeLessThan(prompt.indexOf('BODY-MARKER'));
  });

  it('renders every context type with no unexpanded template expression', () => {
    for (const ct of ['chat', 'codebase_chat', 'patch', 'pages_reader'] as const) {
      expect(hostFrame(ct, DEFAULT_SUBAGENT_TURNS)).not.toMatch(/\$\{/);
      expect(hostFrame(ct, DEFAULT_SUBAGENT_TURNS)).toContain(ct);
    }
  });

  /**
   * The frame states the EFFECTIVE budget — what the loader settled on — not the number the
   * envelope proposed. A prompt obliging a subagent to report "before the budget runs out"
   * while naming a budget it does not have is worse than naming none.
   */
  it('states the effective turn budget, not the declared one', () => {
    expect(resolve([contrib({ maxTurns: 999 })]).out[0]!.prompt).toContain(
      `${MAX_SUBAGENT_TURNS} round-trips`,
    );
    expect(resolve([contrib()]).out[0]!.prompt).toContain(`${DEFAULT_SUBAGENT_TURNS} round-trips`);
    expect(resolve([contrib({ maxTurns: 999 })]).out[0]!.prompt).not.toContain('999');
  });

  /** One string composed once at dispatch — there is no channel to decrement it mid-run. */
  it('says the number is a constant for the run, not a countdown', () => {
    const prompt = resolve([contrib()]).out[0]!.prompt;
    expect(prompt).toMatch(/CONSTANT, not a countdown/);
  });
});

/**
 * The three non-failure guarantees. Each asserts BOTH that nothing threw AND that the
 * library's own pre-dispatch gate accepts the result — `validateSubagents` throws BEFORE
 * a run starts, so anything that trips it kills the entire turn rather than one
 * contribution. A warning alone is not evidence the turn survives.
 */
describe('resolvePluginSubagents — the turn must still START', () => {
  it('a duplicate name does not blow up the turn', () => {
    let out!: ReturnType<typeof resolvePluginSubagents>;
    expect(() => {
      out = resolve([contrib({ name: 'dup' }), contrib({ name: 'dup' })]).out;
    }).not.toThrow();
    expect(() => validateSubagents(out)).not.toThrow();
  });

  it('[section:jc7a48zm] a mutating MCP tool is subtracted and the turn still starts', () => {
    const toolCell = cellLookup({
      'entity-tools': { layer: 'host', tools: [{ name: 'create_entities' }] },
      'reference-tools': { layer: 'host', tools: [{ name: 'get_page' }] },
    });
    const { out, messages } = resolve(
      [contrib({ tools: ['mcp__entity-tools__create_entities', 'mcp__reference-tools__get_page'] })],
      { surface: { mcpServers: new Set(['entity-tools', 'reference-tools']), builtins: new Set(), toolCell } },
    );
    expect(out[0]!.tools).toEqual(['mcp__reference-tools__get_page']);
    expect(messages.some((m) => /mutating MCP tool/.test(m))).toBe(true);
    expect(() => validateSubagents(out)).not.toThrow();
  });

  it('[ac:ac-wklad-pluginowy-enumerujacy-agent-ski] [section:jc7a48zm] Agent / Skill / runTransagent are subtracted and the turn still starts', () => {
    const { out } = resolve([
      contrib({ tools: ['Agent', 'Skill', TRANSAGENT_TOOL_FULL_NAME, 'Read'] }),
    ]);
    expect(out[0]!.tools).toEqual(['Read']);
    expect(() => validateSubagents(out)).not.toThrow();
    // "lub" — each of the three, enumerated alone, is subtracted on its own and the turn
    // still starts. runTransagent is mounted only in top-level `chat`, never in a subagent.
    for (const banned of ['Agent', 'Skill', TRANSAGENT_TOOL_FULL_NAME]) {
      const single = resolve([contrib({ tools: [banned, 'Read'] })]).out;
      expect(single).toHaveLength(1);
      expect(single[0]!.tools).toEqual(['Read']);
      expect(() => validateSubagents(single)).not.toThrow();
    }
  });

  it('[ac:ac-plugin-proponujacy-maxturns-powyzej-s] maxTurns above the ceiling is clamped to 120, never an error', () => {
    expect(MAX_SUBAGENT_TURNS).toBe(120);
    let out!: ReturnType<typeof resolvePluginSubagents>;
    expect(() => {
      out = resolve([contrib({ maxTurns: 999 })]).out;
    }).not.toThrow();
    expect(out).toHaveLength(1);
    expect(out[0]!.maxTurns).toBe(120);
    expect(() => validateSubagents(out)).not.toThrow();
    expect(resolve([contrib({ maxTurns: 121 })]).out[0]!.maxTurns).toBe(120);
    expect(resolve([contrib({ maxTurns: 5 })]).out[0]!.maxTurns).toBe(5);
  });

  /** The ceiling is a clamp, not a rejection band: the boundary value is a legal budget. */
  it('[ac:ac-plugin-deklarujacy-maxturns-rowne-suf] maxTurns EQUAL to the ceiling passes through untouched', () => {
    expect(MAX_SUBAGENT_TURNS).toBe(120);
    const { out, messages } = resolve([contrib({ maxTurns: 120 })]);
    expect(out[0]!.maxTurns).toBe(120);
    expect(messages).toEqual([]);
  });

  /**
   * Omission is a legal declaration — "no opinion" — not a packaging defect, which is why
   * this asserts the silence as hard as it asserts the number. A warning here would train
   * plugin authors to write a value they have no basis for.
   */
  it('[ac:ac-wklad-subagentowy-pomijajacy-maxturns] a contribution omitting maxTurns takes the host default, silently', () => {
    const { out, messages } = resolve([contrib()]);
    expect(DEFAULT_SUBAGENT_TURNS).toBe(40);
    expect(out[0]!.maxTurns).toBe(40);
    expect(messages).toEqual([]);
  });

  /**
   * The other half of the same rule, and the reason the two cases are separate tests: a field
   * that is PRESENT but unusable is not an author declining to have an opinion, it is an
   * author who meant something and shipped it broken. The envelope crosses the boundary as
   * plain JSON, so `"40"` and `10.5` both arrive intact and both fail the guard. Silence here
   * would hide a packaging defect behind a plausible-looking 40-turn run.
   */
  it('a present but unusable maxTurns takes the default AND warns', () => {
    for (const bad of [-1, 0, NaN, 10.5, '40' as unknown as number]) {
      const { out, messages } = resolve([contrib({ maxTurns: bad })]);
      expect(out[0]!.maxTurns).toBe(DEFAULT_SUBAGENT_TURNS);
      expect(messages.join('\n')).toMatch(/unusable maxTurns/);
    }
  });
});

describe('resolvePluginSubagents — fan-out validation', () => {
  it('[ac:ac-wklad-subagentowy-z-model-spoza-zamkn] rejects the whole entry when model is outside the closed enum, before the turn starts', () => {
    const { out, messages } = resolve([
      contrib({ name: 'bad', model: 'opus' as unknown as 'sonnet' }),
      contrib({ name: 'sibling' }),
    ]);
    // The sibling from the same package still registers — rejection is per entry.
    expect(out.map((s) => s.name)).toEqual(['sibling']);
    expect(messages.some((m) => /outside the allowed set/.test(m))).toBe(true);
    // Rejected at fan-out: what reaches the SDK passes its pre-dispatch gate,
    // so the turn starts instead of failing mid-run on an unknown model.
    expect(out.some((s) => (s as { model?: unknown }).model === 'opus')).toBe(false);
    expect(() => validateSubagents(out)).not.toThrow();
  });

  it('accepts the two allowed models and passes effort through', () => {
    const { out } = resolve([contrib({ model: 'haiku', effort: 'low' })]);
    expect(out[0]!.model).toBe('haiku');
    expect(out[0]!.effort).toBe('low');
  });

  it('rejects the whole entry when effort is outside the closed enum', () => {
    const { out, messages } = resolve([
      contrib({ name: 'bad', effort: 'ultra' as unknown as 'low' }),
      contrib({ name: 'sibling' }),
    ]);
    expect(out.map((s) => s.name)).toEqual(['sibling']);
    expect(messages.some((m) => /effort "ultra"/.test(m))).toBe(true);
  });

  /* The manifest is plain JSON: none of these shapes is stopped by a type at the plugin
   * boundary, and each of them used to throw out of the resolver and take the turn down. */
  it('never throws on malformed field shapes, and keeps the siblings', () => {
    const { out } = resolve([
      contrib({ name: 'bad-tools', tools: [null, 123, 'mcp__reference-tools__get_page'] as unknown as string[] }),
      contrib({ name: 'bad-ctx', contextTypes: 'chat' as unknown as ('chat')[] }),
      contrib({ name: 'bad-skills', attachInternalSkills: 'x' as unknown as string[] }),
      contrib({ name: 'sibling' }),
    ]);
    expect(out.map((s) => s.name)).toEqual(['bad-tools', 'bad-skills', 'sibling']);
    expect(out[0]!.tools).toEqual(['mcp__reference-tools__get_page']);
    expect(out[1]!.skills).toBeUndefined();
  });

  it('drops an unknown skill slug but KEEPS the entry', () => {
    const { out, messages } = resolve([contrib({ attachInternalSkills: ['real', 'ghost'] })], {
      hasSkillSlug: (slug) => slug === 'real',
    });
    expect(out).toHaveLength(1);
    expect(out[0]!.skills).toEqual(['real']);
    expect(messages.some((m) => /unknown internal skill "ghost"/.test(m))).toBe(true);
  });

  it('omits skills entirely when every slug was unknown', () => {
    const { out } = resolve([contrib({ attachInternalSkills: ['ghost'] })], {
      hasSkillSlug: () => false,
    });
    expect(out[0]!.skills).toBeUndefined();
  });
});

describe('warn-once', () => {
  it('does not re-emit the same message on every turn', () => {
    const spy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const args = {
        contextType: 'chat' as const,
        contributions: [contrib({ tools: ['Agent'] })],
        hasSkillSlug: () => true,
        taken: new Set<string>(),
      };
      resolvePluginSubagents(args);
      resolvePluginSubagents(args);
      resolvePluginSubagents(args);
      expect(spy).toHaveBeenCalledTimes(1);
    } finally {
      spy.mockRestore();
    }
  });
});

/**
 * 0.2.87 (M45) — sanitizer step (1): a contribution is intersected with what the run
 * actually has. A tool from an unmounted server, or a built-in name the runtime does not
 * know, is dropped with a warning and the entry still registers — never a run error.
 */
describe('resolvePluginSubagents — intersection with the run surface (0.2.87)', () => {
  const surface = {
    mcpServers: new Set(['reference-tools', 'skill-tools']),
    builtins: new Set(['Read', 'Grep', 'Glob']),
  };

  it('drops tools of servers not mounted in this run, keeping the rest', () => {
    const { out, messages } = resolve(
      [
        contrib({
          tools: ['mcp__reference-tools__get_page', 'mcp__release-tools__release_diff', 'Read'],
        }),
      ],
      { surface },
    );

    expect(out).toHaveLength(1);
    expect(out[0]!.tools).toEqual(['mcp__reference-tools__get_page', 'Read']);
    expect(messages.some((m) => m.includes('release-tools') && m.includes('not mounted'))).toBe(true);
  });

  it('drops an unknown built-in name with a warning instead of forwarding it', () => {
    const { out, messages } = resolve([contrib({ tools: ['Raed', 'mcp__reference-tools__get_page'] })], { surface });

    expect(out[0]!.tools).toEqual(['mcp__reference-tools__get_page']);
    expect(messages.some((m) => m.includes('unknown tool "Raed"'))).toBe(true);
  });

  it('without a surface the intersection is not applied (legacy callers)', () => {
    const { out } = resolve([contrib({ tools: ['mcp__release-tools__release_diff'] })]);
    expect(out[0]!.tools).toEqual(['mcp__release-tools__release_diff']);
  });
});
