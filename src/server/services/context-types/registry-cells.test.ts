import { afterEach, describe, expect, it, vi } from 'vitest';
import { CATALOG } from '../../operations/catalog.js';
import { registerCoreOperations } from '../../operations/core-operations.js';
import { HOST_PROJECT_TYPE_ENTRIES } from '../../project-types/entries.js';
import {
  CONTEXT_TYPE_REGISTRY,
  CONTEXT_TYPE_ROWS,
  ContextTypeRegistryError,
  validateContextTypeRegistry,
} from './registry.js';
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

  it('[section:8rnqx0vu] the warnings go to the logger by default', () => {
    const spy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    validateContextTypeRegistry(TYPES, [withCells({ self: ['*:read', 'entities:write'] })], undefined, { operationNames });
    expect(spy).toHaveBeenCalledWith(expect.stringMatching(/\[context-types\] .*"entities:write" without "pages:write"/));
  });
});
