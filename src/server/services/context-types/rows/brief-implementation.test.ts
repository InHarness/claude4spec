import { describe, expect, it } from 'vitest';
import { TOOL_GROUPS } from '@inharness-ai/agent-adapters';
import {
  CONTEXT_TYPE_REGISTRY,
  CONTEXT_TYPE_ROWS,
  projectContextTypeRows,
  rowBuiltinGroups,
  rowOperationClasses,
  validateContextTypeRegistry,
} from '../registry.js';
import { contextTypeShellRowsFor, KNOWN_CONTEXT_TYPES } from '../../chat-context.js';
import { turnServerNames } from '../../turn-mcp-servers.js';
import { HOST_PROJECT_TYPE_ENTRIES } from '../../../project-types/entries.js';
import { MODULE_REQUIREMENTS } from '../../../project-types/module-requirements.js';
import { IMPLEMENTATION_ROLES } from '../../../../shared/implementations.js';
import { BRIEF_IMPLEMENTATION_COMPOSITION } from '../../system-prompt/compositions/brief-implementation.js';
import { BRIEF_IMPLEMENTATION_ROW } from './brief-implementation.js';
import { effectiveToolClass, gateServers } from '../../../operations/profile-gate.js';
import { buildImplementationToolsServer, IMPLEMENTATION_TOOLS_BY_ROLE } from '../../../mcp/implementation-tools.js';

/**
 * 2.1.103 — unit `role-context`: the `brief_implementation` row (M65 `pj3hrslu`)
 * and its places in the registry (M44 `k3gkrn09`, `3f5ej79s`), the role
 * postures (M65 `iwlvtnj7`) and the placement on the grid (M65 `hjyxv7m3`).
 * 2.1.106 (unit u9): one `Grupy wbudowane` value for every role — no row
 * branches on the pin's role, and no role gets a path scope of its own.
 */
describe('the brief_implementation row (M65 pj3hrslu)', () => {
  it('[section:pj3hrslu] the row: M65 its sole owner; inherits code-write; entry —; + implementation-tools + code-tools + workflow-tools; overlay; posture unavailable; built-in groups all; read, brief; no subagent; background tasks off; own composition; Wątek —', () => {
    const row = CONTEXT_TYPE_REGISTRY.brief_implementation;
    expect(row).toBe(BRIEF_IMPLEMENTATION_ROW);
    expect(row.owner).toBe('M65');
    // `Wymaga możliwości` empty: the row inherits the module's requirement.
    expect(row.requiresCapabilities).toEqual([]);
    expect(row.moduleRequires).toEqual(MODULE_REQUIREMENTS.M65);
    expect(row.moduleRequires).toEqual(['code-write']);
    // `Wejście: —` — founded only as a role sub-thread of a workflow run.
    expect(row.entry).toEqual([]);
    // Row positions, not the pool.
    expect(row.servers).toEqual(['implementation-tools', 'code-tools', 'workflow-tools']);
    expect(row.uiChrome).toBe('overlay');
    expect(row.posture.kind).toBe('unavailable');
    // 2.1.121 (M65 `pj3hrslu`): `brief` admits create_patch and mark_brief_implemented.
    expect([...rowOperationClasses(row)]).toEqual(['read', 'brief']);
    expect(row.subagent).toBeNull();
    expect(row.backgroundTasks).toBe('disabled');
    expect(row.builtinGroups).toBe('all');
    expect(row.promptComposition).toEqual({ own: BRIEF_IMPLEMENTATION_COMPOSITION });
    // 2.1.115: the step pin belongs to the engine, not to an artifact.
    expect(row.threadArtifact).toBeNull();
  });

  it('[section:pj3hrslu] [section:hjyxv7m3] the value exists only with code-write, and the implementation-tools mount only with code-write', () => {
    expect(projectContextTypeRows(new Set(['code-root'])).map((r) => r.value)).not.toContain('brief_implementation');
    expect(projectContextTypeRows(new Set(['code-root', 'code-write'])).map((r) => r.value)).toContain('brief_implementation');
    const row = BRIEF_IMPLEMENTATION_ROW;
    expect([...turnServerNames(row, { parentThreadId: null, capabilities: new Set(['code-root', 'code-write']) })]).toEqual(
      expect.arrayContaining(['skill-tools', 'workspace-tools', 'implementation-tools', 'code-tools']),
    );
    expect(turnServerNames(row, { parentThreadId: null, capabilities: new Set(['code-root']) }).has('implementation-tools')).toBe(false);
    // `workflow-tools` mounts only on a sub-thread with a step pin (M66 `8icfbtzp`).
    expect(turnServerNames(row, { parentThreadId: null, capabilities: new Set(['code-root', 'code-write']) }).has('workflow-tools')).toBe(false);
    expect(
      turnServerNames(row, { parentThreadId: 'wf', capabilities: new Set(['code-root', 'code-write']), workflowStep: true }).has('workflow-tools'),
    ).toBe(true);
  });

  it('[section:pj3hrslu] the profile gate (`Klasy operacji: read, brief`) keeps every implementation-tools tool of every role', () => {
    // `get_brief` shares its name with M21's catalog row (class `brief`); it is not that row's tool.
    expect(effectiveToolClass('get_brief', { server: 'brief-tools' })).toBe('brief');
    expect(effectiveToolClass('get_brief', { server: 'implementation-tools' })).toBeUndefined();
    for (const role of IMPLEMENTATION_ROLES) {
      const server = buildImplementationToolsServer({
        threadId: 't1',
        pin: { runPath: 'a.json', role, ...(role === 'planner' || role === 'auditor' ? {} : { stepId: 'u1' }) },
        codeRoot: '/w',
        projectDir: '/w',
        roots: { byKind: () => [], list: () => [] } as never,
        projectId: 'p1',
        sources: { readBrief: async () => ({ body: '', origin: null }) },
      });
      const [gated] = gateServers(rowOperationClasses(BRIEF_IMPLEMENTATION_ROW), [{ name: 'implementation-tools', server }]);
      expect(gated?.server.tools?.map((t) => t.name), role).toEqual([...IMPLEMENTATION_TOOLS_BY_ROLE[role]]);
    }
  });

  it('[section:pj3hrslu] [section:iwlvtnj7] `Grupy wbudowane: wszystkie` — one value for every role: the row withholds every built-in group, so no role thread has file tools or a shell', () => {
    expect(new Set(rowBuiltinGroups(BRIEF_IMPLEMENTATION_ROW))).toEqual(new Set(TOOL_GROUPS));
    for (const g of ['file-read', 'file-write', 'shell'] as const) expect(rowBuiltinGroups(BRIEF_IMPLEMENTATION_ROW)).toContain(g);
  });

  it('[section:pj3hrslu] `Klasy operacji: read, brief` does not cut the builder\'s code-write tools: they have no operation record', () => {
    for (const name of ['write_code_file', 'smart_replace', 'move_code_file', 'delete_code_file']) {
      expect(effectiveToolClass(name, { server: 'implementation-tools' }), name).toBeUndefined();
    }
  });

  it('[section:k3gkrn09] the code map has the entry, and every row has one value of `Grupy wbudowane`: none branches on anything else', () => {
    expect(KNOWN_CONTEXT_TYPES).toContain('brief_implementation');
    for (const r of CONTEXT_TYPE_ROWS) {
      const g = r.builtinGroups;
      expect(g === 'none' || g === 'all' || Array.isArray(g), r.value).toBe(true);
    }
  });

  it('[section:3f5ej79s] the index has the value; the start-up invariants hold for every host type; the shell reads its Wątek column', () => {
    expect(CONTEXT_TYPE_ROWS.map((r) => r.value)).toContain('brief_implementation');
    expect(() => validateContextTypeRegistry(HOST_PROJECT_TYPE_ENTRIES)).not.toThrow();
    const shell = contextTypeShellRowsFor(new Set(['code-root', 'code-write'])).find((r) => r.value === 'brief_implementation');
    expect(shell).toEqual({ value: 'brief_implementation', thread: null, shell: 'overlay' });
  });
});
