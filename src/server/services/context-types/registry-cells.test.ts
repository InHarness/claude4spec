import { afterEach, describe, expect, it, vi } from 'vitest';
import { CATALOG } from '../../operations/catalog.js';
import { registerCoreOperations } from '../../operations/core-operations.js';
import { HOST_PROJECT_TYPE_ENTRIES } from '../../project-types/entries.js';
import {
  CONTEXT_TYPE_REGISTRY,
  CONTEXT_TYPE_ROWS,
  ContextTypeRegistryError,
  consultationRowOf,
  projectContextTypeRows,
  validateContextTypeRegistry,
} from './registry.js';
import { typeItemsOf } from '../../project-types/registry.js';
import { OPERATION_CELLS } from '../../operations/operation-cells.js';
import { turnOperationPresent } from '../turn-mcp-servers.js';
import type { Cell, ContextTypeRow, RowCells } from './row.js';

/**
 * 2.2.8 (brief §3.4, M44 `8rnqx0vu`, M77 `v7127atc`, L24 `3xqatxtd`) — the start-up
 * check of the rows' cells, `except` and `Wymaga`, and its two warnings.
 */
registerCoreOperations();
const operationNames = CATALOG.list().map((op) => op.name);

const TYPES = [{ slug: 'spec', capabilities: { subjects: ['pages'], switches: [] } }];
const chat = CONTEXT_TYPE_REGISTRY.chat;
const withCells = (cells: Partial<RowCells>, extra: Partial<ContextTypeRow> = {}): ContextTypeRow => ({
  ...chat,
  ...extra,
  cells: { ...chat.cells, ...cells },
});

const check = (row: ContextTypeRow, warn: (m: string) => void = () => {}) =>
  validateContextTypeRegistry(TYPES, [row], undefined, { operationNames, warn });

afterEach(() => {
  vi.restoreAllMocks();
});

describe('context-type registry: cells, except and requires (brief §3.4)', () => {
  it('[section:8rnqx0vu] the shipped rows pass with no error and no warning', () => {
    const warnings: string[] = [];
    expect(() =>
      validateContextTypeRegistry(HOST_PROJECT_TYPE_ENTRIES, CONTEXT_TYPE_ROWS, undefined, {
        operationNames,
        warn: (m) => warnings.push(m),
      }),
    ).not.toThrow();
    expect(warnings).toEqual([]);
  });

  it('[section:8rnqx0vu] a cell must name a declared subject (or *) and read|write|dispatch (or *)', () => {
    expect(() => check(withCells({ self: ['*:read', 'banana:read' as Cell] }))).toThrow(ContextTypeRegistryError);
    expect(() => check(withCells({ self: ['banana:read' as Cell] }))).toThrow(/"banana" is not a declared subject/);
    expect(() => check(withCells({ others: ['pages:delete' as Cell] }))).toThrow(/action "delete" is not read, write or dispatch/);
    expect(() => check(withCells({ others: ['pages' as Cell] }))).toThrow(/not "subject:action"/);
    expect(() => check(withCells({ self: ['*:read', 'pages:*', '*:*', 'threads:dispatch'] }))).not.toThrow();
  });

  it('[section:8rnqx0vu] an except entry names a catalog operation and has a reason', () => {
    expect(() => check(withCells({ except: [{ operation: 'no_such_operation', reason: 'x' }] }))).toThrow(
      /"no_such_operation", which is not an operation of the catalog/,
    );
    expect(() => check(withCells({ except: [{ operation: 'get_patch', reason: '  ' }] }))).toThrow(/"get_patch" without a reason/);
    expect(() => check(withCells({ except: [{ operation: '', reason: 'x' }] }))).toThrow(/without an operation/);
    expect(() => check(withCells({ except: [{ operation: 'get_patch', reason: 'pinned patch only' }] }))).not.toThrow();
  });

  it('[section:8rnqx0vu] requires names only subjects or switches, never a subject in every type', () => {
    expect(() => check({ ...chat, requires: ['pages', 'skills'] })).toThrow(/requires "skills", a subject in every type/);
    expect(() => check({ ...chat, requires: ['pages', 'pages:read'] })).toThrow(/neither a declared subject nor a switch/);
    expect(() => check({ ...chat, requires: ['pages', 'no-such-thing'] })).toThrow(/neither a declared subject nor a switch/);
    // A switch is a legal requirement (the row is then absent from a type without it).
    expect(() =>
      validateContextTypeRegistry(
        [{ slug: 'spec', capabilities: { subjects: ['pages'], switches: ['multi-root'] } }],
        [{ ...chat, requires: ['pages', 'multi-root'] }],
        undefined,
        { operationNames, warn: () => {} },
      ),
    ).not.toThrow();
  });

  it('[section:8rnqx0vu] the errors stop the host as CONTEXT_TYPE_REGISTRY_INVALID', () => {
    let error: unknown;
    try {
      check(withCells({ self: ['banana:read' as Cell] }));
    } catch (e) {
      error = e;
    }
    expect(error).toBeInstanceOf(ContextTypeRegistryError);
    expect((error as ContextTypeRegistryError).code).toBe('CONTEXT_TYPE_REGISTRY_INVALID');
    expect((error as Error).message).toMatch(/^CONTEXT_TYPE_REGISTRY_INVALID: value "chat"/);
  });

  it('[section:8rnqx0vu] warning: self passes no cell of a subject the value requires', () => {
    const warnings: string[] = [];
    expect(() => check(withCells({ self: ['threads:dispatch'] }), (m) => warnings.push(m))).not.toThrow();
    expect(warnings).toEqual([expect.stringMatching(/value "chat" requires the subject "pages" but its "self" passes no cell of it/)]);
  });

  it('[section:8rnqx0vu] warning: a row passes entities:write without pages:write', () => {
    const warnings: string[] = [];
    expect(() => check(withCells({ self: ['*:read', 'entities:write'] }), (m) => warnings.push(m))).not.toThrow();
    expect(warnings).toEqual([expect.stringMatching(/"entities:write" without "pages:write" in "self"/)]);
    warnings.length = 0;
    check(withCells({ self: ['*:read', 'entities:write', 'pages:write'] }), (m) => warnings.push(m));
    expect(warnings).toEqual([]);
  });

  it('[ac:ac-tura-peera-nie-moze-powolac-zadania-w] [section:8rnqx0vu] [section:haoz3kd0] a value with `Wejście: konsultacja` has `Zadania w tle: wyłączone` — otherwise the host does not start', () => {
    const consultationRows = CONTEXT_TYPE_ROWS.filter((r) => r.entry.includes('consultation'));
    expect(consultationRows.length).toBeGreaterThan(0);
    for (const row of consultationRows) expect(row.backgroundTasks, row.value).toBe('disabled');
    const reader = CONTEXT_TYPE_REGISTRY.pages_reader;
    const validate = (row: ContextTypeRow) =>
      validateContextTypeRegistry(TYPES, [chat, row], undefined, { operationNames, warn: () => {} });
    expect(() => validate(reader)).not.toThrow();
    expect(() => validate({ ...reader, backgroundTasks: 'allowed' })).toThrow(ContextTypeRegistryError);
    expect(() => validate({ ...reader, backgroundTasks: 'allowed' })).toThrow(
      /consultation value "pages_reader" allows background tasks; a consultation value must have them disabled/,
    );
    // The same row without the consultation entry may allow them.
    expect(() => validate({ ...reader, entry: ['new-thread'], backgroundTasks: 'allowed' })).not.toThrow();
  });

  it('[ac:ac-konsultacja-projektu-codebase-biegnie] [section:m62ctxreg] [section:t6h0l0p3] the consultation value of a Codebase project is `code_reader`; `codebase_chat` has `Wejście: domyślny` only', () => {
    const codebase = HOST_PROJECT_TYPE_ENTRIES.find((t) => t.slug === 'codebase')!;
    expect(consultationRowOf(projectContextTypeRows(new Set(typeItemsOf(codebase))))?.value).toBe('code_reader');
    expect(CONTEXT_TYPE_REGISTRY.codebase_chat.entry).toEqual(['default']);
    expect(CONTEXT_TYPE_REGISTRY.codebase_chat.posture).toEqual({
      kind: 'unavailable',
      reason: 'the agent changes no code; a brief comes as an artifact-proposal, not through plan mode',
    });
    expect(CONTEXT_TYPE_REGISTRY.codebase_chat.pluginSubagents).toBe('rejects');
    expect(CONTEXT_TYPE_REGISTRY.codebase_chat.backgroundTasks).toBe('allowed');
    expect(CONTEXT_TYPE_REGISTRY.code_reader.entry).toEqual(['consultation']);
    expect(CONTEXT_TYPE_REGISTRY.code_reader.posture.kind).toBe('unavailable');
    expect(CONTEXT_TYPE_REGISTRY.code_reader.pluginSubagents).toBe('rejects');
    expect(CONTEXT_TYPE_REGISTRY.code_reader.backgroundTasks).toBe('disabled');
  });

  it('[ac:ac-tura-konsultacji-w-projekcie-codebase] [ac:ac-w-turze-peera-projektu-codebase-narze] [ac:ac-w-turze-peera-narzedzie-klasy-plan-je] a consultation turn of `code_reader` has no runTransagent, no update_skill_file and no plans:write tool', () => {
    const consultation = { parentThreadId: null, peerTurn: true };
    const row = CONTEXT_TYPE_REGISTRY.code_reader;
    expect(turnOperationPresent(row, consultation, 'spawn_child_turn')).toBe(false);
    expect(turnOperationPresent(row, consultation, 'update_skill_file')).toBe(false);
    expect(turnOperationPresent(row, consultation, 'ask')).toBe(false);
    for (const [name, cell] of Object.entries(OPERATION_CELLS)) {
      if (cell.przedmiot === 'plans' && cell.dzialanie === 'write') {
        expect(turnOperationPresent(row, consultation, name), name).toBe(false);
      }
    }
    // The code reads stay.
    expect(turnOperationPresent(row, consultation, 'get_code_file')).toBe(true);
  });

  it('[ac:ac-serwer-spec-skill-tools-jest-zamontow] update_skill_file is in a turn only where `skills:write` passes the row and the turn modifiers', () => {
    const human = { parentThreadId: null, peerTurn: false };
    const consultation = { parentThreadId: null, peerTurn: true };
    // `codebase_chat` (the human's conversation): the row passes it, no modifier cuts it.
    expect(turnOperationPresent(CONTEXT_TYPE_REGISTRY.codebase_chat, human, 'update_skill_file')).toBe(true);
    expect(turnOperationPresent(CONTEXT_TYPE_REGISTRY.codebase_chat, human, 'ask')).toBe(true);
    // The consultation-turn modifier keeps only `*:read`: the same row loses it.
    expect(turnOperationPresent(CONTEXT_TYPE_REGISTRY.codebase_chat, consultation, 'update_skill_file')).toBe(false);
    // `code_reader`: the row has no `skills:write`, in or out of a consultation.
    expect(turnOperationPresent(CONTEXT_TYPE_REGISTRY.code_reader, human, 'update_skill_file')).toBe(false);
  });

  it('[section:8rnqx0vu] the warnings go to the logger by default', () => {
    const spy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    validateContextTypeRegistry(TYPES, [withCells({ self: ['*:read', 'entities:write'] })], undefined, { operationNames });
    expect(spy).toHaveBeenCalledWith(expect.stringMatching(/\[context-types\] .*"entities:write" without "pages:write"/));
  });
});
