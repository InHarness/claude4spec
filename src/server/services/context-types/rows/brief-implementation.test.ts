import { describe, expect, it } from 'vitest';
import {
  CONTEXT_TYPE_REGISTRY,
  CONTEXT_TYPE_ROWS,
  projectContextTypeRows,
  rowKeptGroups,
  validateContextTypeRegistry,
} from '../registry.js';
import { contextTypeShellRowsFor, KNOWN_CONTEXT_TYPES } from '../../chat-context.js';
import { turnOperationPresent } from '../../turn-mcp-servers.js';
import { registerCoreOperations } from '../../../operations/core-operations.js';
import { HOST_PROJECT_TYPE_ENTRIES } from '../../../project-types/entries.js';
import { MODULE_REQUIREMENTS } from '../../../project-types/module-requirements.js';
import { BRIEF_IMPLEMENTATION_COMPOSITION } from '../../system-prompt/compositions/brief-implementation.js';
import { BRIEF_IMPLEMENTATION_ROW } from './brief-implementation.js';
import { effectiveToolClass } from '../../../operations/profile-gate.js';
import { IMPLEMENTATION_TOOLS } from '../../../mcp/implementation-tools.js';

/**
 * 2.1.103 — unit `role-context`: the `brief_implementation` row (M65 `pj3hrslu`)
 * and its places in the registry (M44 `k3gkrn09`, `3f5ej79s`), the role
 * postures (M65 `iwlvtnj7`) and the placement on the grid (M65 `hjyxv7m3`).
 * 2.1.106 (unit u9): one `Grupy wbudowane` value for every role — no row
 * branches on the pin's role, and no role gets a path scope of its own.
 */
describe('the brief_implementation row (M65 pj3hrslu)', () => {
  it('[section:pj3hrslu] the row: M65 its sole owner; inherits sources + commands + briefs; entry —; its cells (2.2.8: no servers, no classes); overlay; posture unavailable; built-in groups — (core only); no subagent; background tasks off; own composition; Wątek —', () => {
    const row = CONTEXT_TYPE_REGISTRY.brief_implementation;
    expect(row).toBe(BRIEF_IMPLEMENTATION_ROW);
    expect(row.owner).toBe('M65');
    // `Wymaga` empty: the row inherits the module's requirement.
    expect(row.requires).toEqual([]);
    expect(row.moduleRequires).toEqual(MODULE_REQUIREMENTS.M65);
    expect(row.moduleRequires).toEqual(['sources', 'commands', 'briefs']);
    // `Wejście: —` — founded only as a role sub-thread of a workflow run.
    expect(row.entry).toEqual([]);
    // 2.2.8 (brief §3.1): the row names no servers; its cells decide its tools.
    expect(row).not.toHaveProperty('servers');
    expect(row).not.toHaveProperty('operationClasses');
    expect(row.cells.self).toEqual(['sources:read', 'sources:write', 'commands:read', 'commands:dispatch', 'briefs:write']);
    expect(row.uiChrome).toBe('overlay');
    expect(row.posture.kind).toBe('unavailable');
    expect(row.subagent).toBeNull();
    expect(row.backgroundTasks).toBe('disabled');
    expect(row.builtinGroups).toBe('none');
    expect(row.promptComposition).toEqual({ own: BRIEF_IMPLEMENTATION_COMPOSITION });
    // 2.1.115: the step pin belongs to the engine, not to an artifact.
    expect(row.threadArtifact).toBeNull();
  });

  it('[section:pj3hrslu] [section:hjyxv7m3] the value exists only with sources + commands + briefs, and its tools follow its cells (2.2.8)', () => {
    expect(projectContextTypeRows(new Set(['sources'])).map((r) => r.value)).not.toContain('brief_implementation');
    expect(projectContextTypeRows(new Set(['sources', 'briefs'])).map((r) => r.value)).not.toContain('brief_implementation');
    expect(projectContextTypeRows(new Set(['sources', 'commands', 'briefs'])).map((r) => r.value)).toContain('brief_implementation');
    registerCoreOperations();
    const row = BRIEF_IMPLEMENTATION_ROW;
    const full = { parentThreadId: 'wf', workflowStep: true, capabilities: new Set(['sources', 'commands', 'briefs']) };
    for (const op of ['write_code_file', 'get_code_file', 'run_command']) {
      expect(turnOperationPresent(row, full, op), op).toBe(true);
    }
    // Without `commands` the Capability Model refuses the command tools' cells.
    expect(turnOperationPresent(row, { ...full, capabilities: new Set(['sources']) }, 'run_command')).toBe(false);
    // `except`: the node hands the brief back through the implemented flag.
    expect(turnOperationPresent(row, full, 'update_brief')).toBe(false);
    // 2.1.122: one set for every node (M65 `1zgve19j`); `get_brief` is gone from this server.
    expect(IMPLEMENTATION_TOOLS as readonly string[]).not.toContain('get_brief');
  });

  it('[section:pj3hrslu] [section:iwlvtnj7] `Grupy wbudowane: —` — one value for every role: the row keeps no built-in group, so no role thread has file tools or a shell', () => {
    expect(rowKeptGroups(BRIEF_IMPLEMENTATION_ROW)).toEqual([]);
  });

  it('[section:pj3hrslu] [section:g6kq8zug] [section:3f5ej79s] `Klasy operacji: read, write, brief`: the code-write tools pass with the class `write` of their records, create_patch and mark_brief_implemented with `brief`; 2.2.10: list_commands and get_dependencies with `read`, run_command with `write`', () => {
    for (const name of ['write_code_file', 'smart_replace', 'move_code_file', 'delete_code_file']) {
      expect(effectiveToolClass(name, { server: 'implementation-tools' }), name).toBe('write');
    }
    // 2.2.8 (brief §4.2): `mark_brief_implemented` is `briefs:write` (class `brief`);
    // `create_patch` is `patches:write`, which the temporary class adapter reads as `write`.
    expect(effectiveToolClass('mark_brief_implemented', { server: 'implementation-tools' })).toBe('brief');
    expect(effectiveToolClass('create_patch', { server: 'implementation-tools' })).toBe('write');
    for (const name of ['list_commands', 'get_dependencies']) {
      expect(effectiveToolClass(name, { server: 'implementation-tools' }), name).toBe('read');
    }
    expect(effectiveToolClass('run_command', { server: 'implementation-tools' })).toBe('write');
  });

  it('[section:k3gkrn09] the code map has the entry, and every row has one value of `Grupy wbudowane`: none branches on anything else', () => {
    expect(KNOWN_CONTEXT_TYPES).toContain('brief_implementation');
    for (const r of CONTEXT_TYPE_ROWS) {
      const g = r.builtinGroups;
      expect(g === 'none' || Array.isArray(g), r.value).toBe(true);
    }
  });

  it('[section:3f5ej79s] the index has the value; the start-up invariants hold for every host type; the shell reads its Wątek column', () => {
    expect(CONTEXT_TYPE_ROWS.map((r) => r.value)).toContain('brief_implementation');
    expect(() => validateContextTypeRegistry(HOST_PROJECT_TYPE_ENTRIES)).not.toThrow();
    const shell = contextTypeShellRowsFor(new Set(['sources', 'commands', 'briefs'])).find((r) => r.value === 'brief_implementation');
    expect(shell).toEqual({ value: 'brief_implementation', thread: null, shell: 'overlay' });
  });
});
