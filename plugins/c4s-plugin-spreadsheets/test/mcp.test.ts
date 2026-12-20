/**
 * `spreadsheet-tools` and the read logic behind it.
 *
 * Two layers, because they fail differently. The server's REGISTRATION is only
 * observable through the host — a factory that throws on construction, or one
 * registered under a name the system prompt does not mention, leaves no other
 * trace. The read SHAPES are pure functions and are pinned directly, since
 * "overview carries labels but never body cells" is the type's whole discipline
 * and is the sort of thing that erodes one convenience at a time.
 */

import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { createPluginTestApp, type PluginTestApp } from '@c4s-internal/plugin-test-setup';
import {
  requireSpreadsheetRecord,
  SPREADSHEET_OPERATION_RECORDS,
  SPREADSHEET_TOOLS_TAG,
} from './spec-operation-records.js';
import { manifest } from '../src/manifest.js';
import { buildOverview, cellLookup, densify, metaOf, toSparseCells } from '../src/entity/spreadsheet/overview.js';
import type { RawEntity } from '../src/host-kit/host-types.js';

describe('the server the host registers', () => {
  let t: PluginTestApp;
  beforeEach(async () => {
    t = await createPluginTestApp([manifest]);
  });
  afterEach(() => t.cleanup());

  it('registers under the name the system prompt tells agents to use', () => {
    const names = t.host.buildMcpServers().map((s) => s.name);
    // Derived by the adapter as `${type}-tools`; the system prompt hard-codes
    // the same string, so a rename on either side must break something.
    expect(names).toContain('spreadsheet-tools');
  });

  it('builds without a domain service, because the type has none', () => {
    // 2.0.0 tier K dropped the `mcpServer requires service` rule. The factory is
    // handed `undefined` and must not reach for it.
    const built = t.host.buildMcpServers().find((s) => s.name === 'spreadsheet-tools');
    expect(built?.server).toBeDefined();
  });
});

/**
 * 2.2.18 — the tool declaration held against its `spec-operation` record
 * (`test/spec-operation-records.ts`). The plugin declares only the class of a
 * tool (`mcpTool(..., operationClass)`); the record says the rest, so the two
 * must agree on what both carry: the name, the class (`dzialanie`) and the error
 * codes the tool can actually reach.
 */
interface BuiltTool {
  name: string;
  operationClass?: 'read' | 'write';
  inputSchema: unknown;
  handler: (args: Record<string, unknown>, extra?: unknown) => Promise<{ content: Array<{ text: string }>; isError?: boolean }> | { content: Array<{ text: string }>; isError?: boolean };
}

describe('[entity:get-overview] spreadsheet-tools · get_overview against its spec-operation record', () => {
  let t: PluginTestApp;
  beforeEach(async () => {
    t = await createPluginTestApp([manifest]);
  });
  afterEach(() => t.cleanup());

  const record = requireSpreadsheetRecord('get_overview');
  const tool = (): BuiltTool => {
    const built = t.host.buildMcpServers().find((s) => s.name === 'spreadsheet-tools');
    const tools = (built?.server as unknown as { tools?: readonly BuiltTool[] } | undefined)?.tools ?? [];
    const found = tools.find((x) => x.name === record.nazwa);
    if (!found) throw new Error(`spreadsheet-tools does not register ${record.nazwa}`);
    return found;
  };

  it('the record is the server\'s: owner tag srv-spreadsheet-tools, subject entities, direct internal/mcp/rest, no cli', () => {
    expect(record.tags).toEqual([SPREADSHEET_TOOLS_TAG]);
    expect(record.przedmiot).toBe('entities');
    expect([record.internal, record.mcp, record.rest, record.cli]).toEqual(['direct', 'direct', 'direct', 'n/a']);
    expect(record.restEndpoints).toEqual(['post-api-entities-type-tools-tool']);
    expect(record.narzedzia).toEqual({
      internal: ['spreadsheet-tools-get-overview'],
      mcp: ['spreadsheet-tools-get-overview'],
    });
  });

  it('the tool exists and declares the record\'s class', () => {
    expect(tool().operationClass).toBe(record.dzialanie);
    expect(record.dzialanie).toBe('read');
  });

  it('reaches exactly the record\'s codes: NOT_FOUND for an absent sheet, VALIDATION for a malformed slug', async () => {
    expect(record.kodyBledow).toEqual(['NOT_FOUND', 'VALIDATION']);
    const getOverview = tool();

    // NOT_FOUND — the slug names no sheet; the call is refused, not answered empty.
    const missing = await getOverview.handler({ slug: 'no-such-sheet' });
    expect(missing.isError).toBe(true);
    expect(missing.content[0]?.text).toContain('not found');

    // VALIDATION — the input schema the tool declares refuses a slug that is
    // not a string (or is absent) before the handler runs.
    const input = z.object(getOverview.inputSchema as z.ZodRawShape);
    expect(input.safeParse({ slug: 'sheet' }).success).toBe(true);
    expect(input.safeParse({}).success).toBe(false);
    expect(input.safeParse({ slug: 7 }).success).toBe(false);
  });
});

describe('[entity:get-range] spreadsheet-tools · get_range against its spec-operation record', () => {
  let t: PluginTestApp;
  beforeEach(async () => {
    t = await createPluginTestApp([manifest]);
  });
  afterEach(() => t.cleanup());

  const record = requireSpreadsheetRecord('get_range');
  const tool = (): BuiltTool => {
    const built = t.host.buildMcpServers().find((s) => s.name === 'spreadsheet-tools');
    const tools = (built?.server as unknown as { tools?: readonly BuiltTool[] } | undefined)?.tools ?? [];
    const found = tools.find((x) => x.name === record.nazwa);
    if (!found) throw new Error(`spreadsheet-tools does not register ${record.nazwa}`);
    return found;
  };

  it('the record is the server\'s: owner tag srv-spreadsheet-tools, subject entities, direct internal/mcp/rest, no cli', () => {
    expect(record.tags).toEqual([SPREADSHEET_TOOLS_TAG]);
    expect(record.przedmiot).toBe('entities');
    expect([record.internal, record.mcp, record.rest, record.cli]).toEqual(['direct', 'direct', 'direct', 'n/a']);
    expect(record.restEndpoints).toEqual(['post-api-entities-type-tools-tool']);
    expect(record.narzedzia).toEqual({
      internal: ['spreadsheet-tools-get-range'],
      mcp: ['spreadsheet-tools-get-range'],
    });
    expect(record.efekty).toEqual(['brak']);
    expect(record.idempotencja).toBe('tak');
  });

  it('the tool exists and declares the record\'s class', () => {
    expect(tool().operationClass).toBe(record.dzialanie);
    expect(record.dzialanie).toBe('read');
  });

  it('reaches exactly the record\'s codes: NOT_FOUND for an absent sheet, VALIDATION for a malformed or oversized window', async () => {
    expect(record.kodyBledow).toEqual(['NOT_FOUND', 'VALIDATION']);
    const getRange = tool();

    // NOT_FOUND — a well-formed window on a slug that names no sheet.
    const missing = await getRange.handler({ slug: 'no-such-sheet', r1: 1, c1: 1, r2: 2, c2: 2 });
    expect(missing.isError).toBe(true);
    expect(missing.content[0]?.text).toContain('not found');

    // VALIDATION — the declared input schema: 1-based integer coordinates, a string slug.
    const input = z.object(getRange.inputSchema as z.ZodRawShape);
    expect(input.safeParse({ slug: 'sheet', r1: 1, c1: 1, r2: 3, c2: 3 }).success).toBe(true);
    expect(input.safeParse({ slug: 'sheet', r1: 0, c1: 1, r2: 3, c2: 3 }).success).toBe(false);
    expect(input.safeParse({ slug: 'sheet', r1: 1.5, c1: 1, r2: 3, c2: 3 }).success).toBe(false);
    expect(input.safeParse({ r1: 1, c1: 1, r2: 3, c2: 3 }).success).toBe(false);

    // VALIDATION — an inverted window is refused, not answered empty.
    const inverted = await getRange.handler({ slug: 'no-such-sheet', r1: 3, c1: 1, r2: 1, c2: 1 });
    expect(inverted.isError).toBe(true);
    expect(inverted.content[0]?.text).not.toContain('not found');

    // VALIDATION — a window over 10000 cells is refused before any read.
    const oversized = await getRange.handler({ slug: 'no-such-sheet', r1: 1, c1: 1, r2: 10001, c2: 1 });
    expect(oversized.isError).toBe(true);
    expect(oversized.content[0]?.text).toContain('10000');
    const atCap = await getRange.handler({ slug: 'no-such-sheet', r1: 1, c1: 1, r2: 10000, c2: 1 });
    expect(atCap.content[0]?.text).toContain('not found');
  });
});

describe('[entity:set-cell] spreadsheet-tools · set_cell against its spec-operation record', () => {
  let t: PluginTestApp;
  beforeEach(async () => {
    t = await createPluginTestApp([manifest]);
    await t.crud.create('spreadsheet', { title: 'Q1 revenue', nRows: 4, nCols: 3, headerRow: true }, 'user');
    t.broadcasts.length = 0;
  });
  afterEach(() => t.cleanup());

  const record = requireSpreadsheetRecord('set_cell');
  const tool = (): BuiltTool => {
    const built = t.host.buildMcpServers().find((s) => s.name === 'spreadsheet-tools');
    const tools = (built?.server as unknown as { tools?: readonly BuiltTool[] } | undefined)?.tools ?? [];
    const found = tools.find((x) => x.name === record.nazwa);
    if (!found) throw new Error(`spreadsheet-tools does not register ${record.nazwa}`);
    return found;
  };
  const cells = () =>
    t.db.prepare('SELECT r, c, value FROM spreadsheet_cells ORDER BY r, c').all() as Array<{
      r: number;
      c: number;
      value: string;
    }>;
  const fileCells = () =>
    JSON.parse(fs.readFileSync(path.join(t.cwd, '.claude4spec/entities/spreadsheet/q1-revenue.json'), 'utf8'))
      .cells as unknown;

  it('the record is the server\'s: owner tag srv-spreadsheet-tools, subject entities, direct internal/mcp/rest, no cli', () => {
    expect(record.tags).toEqual([SPREADSHEET_TOOLS_TAG]);
    expect(record.przedmiot).toBe('entities');
    expect([record.internal, record.mcp, record.rest, record.cli]).toEqual(['direct', 'direct', 'direct', 'n/a']);
    expect(record.restEndpoints).toEqual(['post-api-entities-type-tools-tool']);
    expect(record.narzedzia).toEqual({
      internal: ['spreadsheet-tools-set-cell'],
      mcp: ['spreadsheet-tools-set-cell'],
    });
    expect(record.efekty).toEqual(['plik', 'db', 'ui-notify']);
    expect(record.idempotencja).toBe('tak');
  });

  it('the tool exists and declares the record\'s class (write)', () => {
    expect(record.dzialanie).toBe('write');
    expect(tool().operationClass).toBe(record.dzialanie);
  });

  it('has the record\'s effects: the cell lands in the db, in the entity file, and the UI is notified', async () => {
    const res = await tool().handler({ slug: 'q1-revenue', r: 2, c: 1, value: 'North' });
    expect(res.isError).toBeFalsy();
    // The answer is a confirmation, not the grid sent back.
    expect(JSON.parse(res.content[0]!.text)).toEqual({ slug: 'q1-revenue', r: 2, c: 1, value: 'North' });

    expect(cells()).toEqual([{ r: 2, c: 1, value: 'North' }]); // db
    expect(fileCells()).toEqual([{ r: 2, c: 1, value: 'North' }]); // plik
    expect(t.broadcasts).toContainEqual({
      kind: 'entity:changed',
      entityType: 'spreadsheet',
      slug: 'q1-revenue',
      action: 'update',
    }); // ui-notify
  });

  it('is idempotent: the same write twice leaves the same state as once', async () => {
    await tool().handler({ slug: 'q1-revenue', r: 1, c: 2, value: 'Q1' });
    const once = { db: cells(), file: fileCells() };
    const again = await tool().handler({ slug: 'q1-revenue', r: 1, c: 2, value: 'Q1' });
    expect(again.isError).toBeFalsy();
    expect({ db: cells(), file: fileCells() }).toEqual(once);
  });

  it('"" deletes the cell from the sparse index, so empty and absent are one state', async () => {
    await tool().handler({ slug: 'q1-revenue', r: 3, c: 3, value: 'x' });
    expect(cells()).toEqual([{ r: 3, c: 3, value: 'x' }]);
    const cleared = await tool().handler({ slug: 'q1-revenue', r: 3, c: 3, value: '' });
    expect(cleared.isError).toBeFalsy();
    expect(cells()).toEqual([]);
    expect(fileCells()).toEqual([]);
  });

  it('reaches exactly the record\'s codes: NOT_FOUND for an absent sheet, VALIDATION for a bad or out-of-extent coordinate', async () => {
    expect(record.kodyBledow).toEqual(['NOT_FOUND', 'VALIDATION']);
    const setCell = tool();

    // NOT_FOUND — the slug names no sheet.
    const missing = await setCell.handler({ slug: 'no-such-sheet', r: 1, c: 1, value: 'x' });
    expect(missing.isError).toBe(true);
    expect(missing.content[0]?.text).toContain('not found');

    // VALIDATION — a coordinate past the current extent is refused; the sheet does not grow.
    const past = await setCell.handler({ slug: 'q1-revenue', r: 99, c: 1, value: 'nope' });
    expect(past.isError).toBe(true);
    expect(past.content[0]?.text).not.toContain('not found');
    expect(cells()).toEqual([]);

    // VALIDATION — the declared input schema: 1-based integer coordinates, a string value.
    const input = z.object(setCell.inputSchema as z.ZodRawShape);
    expect(input.safeParse({ slug: 'sheet', r: 1, c: 1, value: '' }).success).toBe(true);
    expect(input.safeParse({ slug: 'sheet', r: 0, c: 1, value: 'x' }).success).toBe(false);
    expect(input.safeParse({ slug: 'sheet', r: 1, c: 1.5, value: 'x' }).success).toBe(false);
    expect(input.safeParse({ slug: 'sheet', r: 1, c: 1, value: 7 }).success).toBe(false);
  });
});

describe('[entity:set-range] spreadsheet-tools · set_range against its spec-operation record', () => {
  let t: PluginTestApp;
  beforeEach(async () => {
    t = await createPluginTestApp([manifest]);
    await t.crud.create('spreadsheet', { title: 'Q1 revenue', nRows: 4, nCols: 3, headerRow: true }, 'user');
    t.broadcasts.length = 0;
  });
  afterEach(() => t.cleanup());

  const record = requireSpreadsheetRecord('set_range');
  const tool = (): BuiltTool => {
    const built = t.host.buildMcpServers().find((s) => s.name === 'spreadsheet-tools');
    const tools = (built?.server as unknown as { tools?: readonly BuiltTool[] } | undefined)?.tools ?? [];
    const found = tools.find((x) => x.name === record.nazwa);
    if (!found) throw new Error(`spreadsheet-tools does not register ${record.nazwa}`);
    return found;
  };
  const cells = () =>
    t.db.prepare('SELECT r, c, value FROM spreadsheet_cells ORDER BY r, c').all() as Array<{
      r: number;
      c: number;
      value: string;
    }>;
  const fileCells = () =>
    JSON.parse(fs.readFileSync(path.join(t.cwd, '.claude4spec/entities/spreadsheet/q1-revenue.json'), 'utf8'))
      .cells as unknown;

  it('the record is the server\'s: owner tag srv-spreadsheet-tools, subject entities, direct internal/mcp/rest, no cli', () => {
    expect(record.tags).toEqual([SPREADSHEET_TOOLS_TAG]);
    expect(record.przedmiot).toBe('entities');
    expect([record.internal, record.mcp, record.rest, record.cli]).toEqual(['direct', 'direct', 'direct', 'n/a']);
    expect(record.restEndpoints).toEqual(['post-api-entities-type-tools-tool']);
    expect(record.narzedzia).toEqual({
      internal: ['spreadsheet-tools-set-range'],
      mcp: ['spreadsheet-tools-set-range'],
    });
    expect(record.efekty).toEqual(['plik', 'db', 'ui-notify']);
    expect(record.idempotencja).toBe('tak');
    expect(record.krotnosc).toBe('jedno-celowa');
  });

  it('the tool exists and declares the record\'s class (write)', () => {
    expect(record.dzialanie).toBe('write');
    expect(tool().operationClass).toBe(record.dzialanie);
  });

  it('writes a block anchored at its corner, row-major, its size taken from the shape of the values', async () => {
    const res = await tool().handler({
      slug: 'q1-revenue',
      r1: 2,
      c1: 2,
      cells: [
        ['a', 'b'],
        ['c', 'd'],
      ],
    });
    expect(res.isError).toBeFalsy();
    // The answer is a confirmation, not the grid sent back.
    expect(JSON.parse(res.content[0]!.text)).toEqual({ slug: 'q1-revenue', r1: 2, c1: 2, rows: 2, cells: 4 });

    const expected = [
      { r: 2, c: 2, value: 'a' },
      { r: 2, c: 3, value: 'b' },
      { r: 3, c: 2, value: 'c' },
      { r: 3, c: 3, value: 'd' },
    ];
    expect(cells()).toEqual(expected); // db
    expect(fileCells()).toEqual(expected); // plik
    expect(t.broadcasts).toContainEqual({
      kind: 'entity:changed',
      entityType: 'spreadsheet',
      slug: 'q1-revenue',
      action: 'update',
    }); // ui-notify
  });

  it('is idempotent: the same block twice leaves the same state as once', async () => {
    const args = { slug: 'q1-revenue', r1: 1, c1: 1, cells: [['x', 'y', 'z']] };
    await tool().handler(args);
    const once = { db: cells(), file: fileCells() };
    const again = await tool().handler(args);
    expect(again.isError).toBeFalsy();
    expect({ db: cells(), file: fileCells() }).toEqual(once);
  });

  it('each "" clears its own cell', async () => {
    await tool().handler({ slug: 'q1-revenue', r1: 1, c1: 1, cells: [['p', 'q']] });
    const cleared = await tool().handler({ slug: 'q1-revenue', r1: 1, c1: 1, cells: [['', 'q2']] });
    expect(cleared.isError).toBeFalsy();
    expect(cells()).toEqual([{ r: 1, c: 2, value: 'q2' }]);
  });

  it('refuses the whole block when one coordinate is past the extent — no partial write', async () => {
    await tool().handler({ slug: 'q1-revenue', r1: 1, c1: 1, cells: [['kept']] });
    const before = { db: cells(), file: fileCells() };
    expect(before.db).toEqual([{ r: 1, c: 1, value: 'kept' }]);
    const res = await tool().handler({
      slug: 'q1-revenue',
      r1: 3,
      c1: 2,
      cells: [
        ['in', 'in'],
        ['in', 'in'],
        ['out', 'out'], // row 5 > nRows 4
      ],
    });
    expect(res.isError).toBe(true);
    expect(res.content[0]?.text).not.toContain('not found');
    expect({ db: cells(), file: fileCells() }).toEqual(before);
  });

  it('reaches exactly the record\'s codes: NOT_FOUND for an absent sheet, VALIDATION for bad input', async () => {
    expect(record.kodyBledow).toEqual(['NOT_FOUND', 'VALIDATION']);
    const setRange = tool();

    // NOT_FOUND — the slug names no sheet.
    const missing = await setRange.handler({ slug: 'no-such-sheet', r1: 1, c1: 1, cells: [['x']] });
    expect(missing.isError).toBe(true);
    expect(missing.content[0]?.text).toContain('not found');

    // VALIDATION — the declared input schema: a 1-based integer corner, a block of strings.
    const input = z.object(setRange.inputSchema as z.ZodRawShape);
    expect(input.safeParse({ slug: 'sheet', r1: 1, c1: 1, cells: [['a', '']] }).success).toBe(true);
    expect(input.safeParse({ slug: 'sheet', r1: 0, c1: 1, cells: [['a']] }).success).toBe(false);
    expect(input.safeParse({ slug: 'sheet', r1: 1, c1: 1.5, cells: [['a']] }).success).toBe(false);
    expect(input.safeParse({ slug: 'sheet', r1: 1, c1: 1, cells: [[7]] }).success).toBe(false);
    expect(input.safeParse({ slug: 'sheet', r1: 1, c1: 1, cells: ['a'] }).success).toBe(false);
  });
});

describe('[entity:insert-row] spreadsheet-tools · insert_row against its spec-operation record', () => {
  let t: PluginTestApp;
  beforeEach(async () => {
    t = await createPluginTestApp([manifest]);
    await t.crud.create('spreadsheet', { title: 'Q1 revenue', nRows: 4, nCols: 3, headerRow: true }, 'user');
    t.broadcasts.length = 0;
  });
  afterEach(() => t.cleanup());

  const record = requireSpreadsheetRecord('insert_row');
  const tool = (): BuiltTool => {
    const built = t.host.buildMcpServers().find((s) => s.name === 'spreadsheet-tools');
    const tools = (built?.server as unknown as { tools?: readonly BuiltTool[] } | undefined)?.tools ?? [];
    const found = tools.find((x) => x.name === record.nazwa);
    if (!found) throw new Error(`spreadsheet-tools does not register ${record.nazwa}`);
    return found;
  };
  const cells = () =>
    t.db.prepare('SELECT r, c, value FROM spreadsheet_cells ORDER BY r, c').all() as Array<{
      r: number;
      c: number;
      value: string;
    }>;
  const nRows = () =>
    (t.db.prepare('SELECT n_rows FROM spreadsheet WHERE slug = ?').get('q1-revenue') as { n_rows: number }).n_rows;
  const fileCells = () =>
    JSON.parse(fs.readFileSync(path.join(t.cwd, '.claude4spec/entities/spreadsheet/q1-revenue.json'), 'utf8'))
      .cells as unknown;
  const seed = () =>
    t.crud.writeCollectionWindow(
      'spreadsheet',
      'q1-revenue',
      'cells',
      [
        { r: 1, c: 1, value: 'header' },
        { r: 3, c: 1, value: 'third' },
      ],
      'user',
    );

  it('the record is the server\'s: owner tag srv-spreadsheet-tools, subject entities, direct internal/mcp/rest, no cli', () => {
    expect(record.tags).toEqual([SPREADSHEET_TOOLS_TAG]);
    expect(record.przedmiot).toBe('entities');
    expect([record.internal, record.mcp, record.rest, record.cli]).toEqual(['direct', 'direct', 'direct', 'n/a']);
    expect(record.restEndpoints).toEqual(['post-api-entities-type-tools-tool']);
    expect(record.narzedzia).toEqual({
      internal: ['spreadsheet-tools-insert-row'],
      mcp: ['spreadsheet-tools-insert-row'],
    });
    expect(record.efekty).toEqual(['plik', 'db', 'ui-notify']);
    expect(record.idempotencja).toBe('nie');
    expect(record.krotnosc).toBe('jedno-celowa');
  });

  it('the tool exists and declares the record\'s class (write)', () => {
    expect(record.dzialanie).toBe('write');
    expect(tool().operationClass).toBe(record.dzialanie);
  });

  it('has the record\'s effects: rows past `at` shift down in the db and the file, nRows grows, the UI is notified; the answer carries the new row count', async () => {
    await seed();
    t.broadcasts.length = 0;
    const res = await tool().handler({ slug: 'q1-revenue', at: 2 });
    expect(res.isError).toBeFalsy();
    // The answer carries the new number of rows, not the grid sent back.
    expect(JSON.parse(res.content[0]!.text)).toEqual({ slug: 'q1-revenue', at: 2, extent: 5 });

    expect(nRows()).toBe(5);
    // The inserted row materialises no cell; the cell past it moved down.
    const expected = [
      { r: 1, c: 1, value: 'header' },
      { r: 4, c: 1, value: 'third' },
    ];
    expect(cells()).toEqual(expected); // db
    expect(fileCells()).toEqual(expected); // plik
    expect(t.broadcasts).toContainEqual({
      kind: 'entity:changed',
      entityType: 'spreadsheet',
      slug: 'q1-revenue',
      action: 'update',
    }); // ui-notify
  });

  it('is NOT idempotent: the same call twice leaves a different state than once', async () => {
    await seed();
    await tool().handler({ slug: 'q1-revenue', at: 2 });
    const once = { rows: nRows(), db: cells(), file: fileCells() };
    const again = await tool().handler({ slug: 'q1-revenue', at: 2 });
    expect(again.isError).toBeFalsy();
    expect(JSON.parse(again.content[0]!.text)).toEqual({ slug: 'q1-revenue', at: 2, extent: 6 });
    const twice = { rows: nRows(), db: cells(), file: fileCells() };
    expect(twice).not.toEqual(once);
    expect(twice.rows).toBe(6);
    expect(twice.db).toEqual([
      { r: 1, c: 1, value: 'header' },
      { r: 5, c: 1, value: 'third' },
    ]);
  });

  it('reaches exactly the record\'s codes: NOT_FOUND for an absent sheet, VALIDATION for a bad position', async () => {
    expect(record.kodyBledow).toEqual(['NOT_FOUND', 'VALIDATION']);
    const insertRow = tool();

    // NOT_FOUND — the slug names no sheet.
    const missing = await insertRow.handler({ slug: 'no-such-sheet', at: 1 });
    expect(missing.isError).toBe(true);
    expect(missing.content[0]?.text).toContain('not found');

    // VALIDATION — a position past nRows + 1 is refused; the sheet does not change.
    const past = await insertRow.handler({ slug: 'q1-revenue', at: 99 });
    expect(past.isError).toBe(true);
    expect(past.content[0]?.text).not.toContain('not found');
    expect(nRows()).toBe(4);

    // VALIDATION — the declared input schema: a 1-based integer position.
    const input = z.object(insertRow.inputSchema as z.ZodRawShape);
    expect(input.safeParse({ slug: 'sheet', at: 1 }).success).toBe(true);
    expect(input.safeParse({ slug: 'sheet', at: 0 }).success).toBe(false);
    expect(input.safeParse({ slug: 'sheet', at: 1.5 }).success).toBe(false);
    expect(input.safeParse({ slug: 'sheet' }).success).toBe(false);
  });
});

describe('[entity:insert-column] spreadsheet-tools · insert_column against its spec-operation record', () => {
  let t: PluginTestApp;
  beforeEach(async () => {
    t = await createPluginTestApp([manifest]);
    await t.crud.create('spreadsheet', { title: 'Q1 revenue', nRows: 3, nCols: 4, headerCol: true }, 'user');
    t.broadcasts.length = 0;
  });
  afterEach(() => t.cleanup());

  const record = requireSpreadsheetRecord('insert_column');
  const tool = (): BuiltTool => {
    const built = t.host.buildMcpServers().find((s) => s.name === 'spreadsheet-tools');
    const tools = (built?.server as unknown as { tools?: readonly BuiltTool[] } | undefined)?.tools ?? [];
    const found = tools.find((x) => x.name === record.nazwa);
    if (!found) throw new Error(`spreadsheet-tools does not register ${record.nazwa}`);
    return found;
  };
  const cells = () =>
    t.db.prepare('SELECT r, c, value FROM spreadsheet_cells ORDER BY r, c').all() as Array<{
      r: number;
      c: number;
      value: string;
    }>;
  const nCols = () =>
    (t.db.prepare('SELECT n_cols FROM spreadsheet WHERE slug = ?').get('q1-revenue') as { n_cols: number }).n_cols;
  const fileCells = () =>
    JSON.parse(fs.readFileSync(path.join(t.cwd, '.claude4spec/entities/spreadsheet/q1-revenue.json'), 'utf8'))
      .cells as unknown;
  const seed = () =>
    t.crud.writeCollectionWindow(
      'spreadsheet',
      'q1-revenue',
      'cells',
      [
        { r: 1, c: 1, value: 'label' },
        { r: 1, c: 3, value: 'third' },
      ],
      'user',
    );

  it('the record is the server\'s: owner tag srv-spreadsheet-tools, subject entities, direct internal/mcp/rest, no cli', () => {
    expect(record.tags).toEqual([SPREADSHEET_TOOLS_TAG]);
    expect(record.przedmiot).toBe('entities');
    expect([record.internal, record.mcp, record.rest, record.cli]).toEqual(['direct', 'direct', 'direct', 'n/a']);
    expect(record.restEndpoints).toEqual(['post-api-entities-type-tools-tool']);
    expect(record.narzedzia).toEqual({
      internal: ['spreadsheet-tools-insert-column'],
      mcp: ['spreadsheet-tools-insert-column'],
    });
    expect(record.efekty).toEqual(['plik', 'db', 'ui-notify']);
    expect(record.idempotencja).toBe('nie');
    expect(record.krotnosc).toBe('jedno-celowa');
  });

  it('the tool exists and declares the record\'s class (write)', () => {
    expect(record.dzialanie).toBe('write');
    expect(tool().operationClass).toBe(record.dzialanie);
  });

  it('has the record\'s effects: columns past `at` shift right in the db and the file, nCols grows, the UI is notified; the answer carries the new column count', async () => {
    await seed();
    t.broadcasts.length = 0;
    const res = await tool().handler({ slug: 'q1-revenue', at: 2 });
    expect(res.isError).toBeFalsy();
    // The answer carries the new number of columns, not the grid sent back.
    expect(JSON.parse(res.content[0]!.text)).toEqual({ slug: 'q1-revenue', at: 2, extent: 5 });

    expect(nCols()).toBe(5);
    // The inserted column materialises no cell; the cell past it moved right.
    const expected = [
      { r: 1, c: 1, value: 'label' },
      { r: 1, c: 4, value: 'third' },
    ];
    expect(cells()).toEqual(expected); // db
    expect(fileCells()).toEqual(expected); // plik
    expect(t.broadcasts).toContainEqual({
      kind: 'entity:changed',
      entityType: 'spreadsheet',
      slug: 'q1-revenue',
      action: 'update',
    }); // ui-notify
  });

  it('a column inserted before the first shifts the header column\'s labels without reporting it', async () => {
    await seed();
    const res = await tool().handler({ slug: 'q1-revenue', at: 1 });
    expect(res.isError).toBeFalsy();
    expect(JSON.parse(res.content[0]!.text)).toEqual({ slug: 'q1-revenue', at: 1, extent: 5 });
    // The label that stood in the header column now sits in column 2; column 1 is empty.
    expect(cells()).toEqual([
      { r: 1, c: 2, value: 'label' },
      { r: 1, c: 4, value: 'third' },
    ]);
  });

  it('is NOT idempotent: the same call twice leaves a different state than once', async () => {
    await seed();
    await tool().handler({ slug: 'q1-revenue', at: 2 });
    const once = { cols: nCols(), db: cells(), file: fileCells() };
    const again = await tool().handler({ slug: 'q1-revenue', at: 2 });
    expect(again.isError).toBeFalsy();
    expect(JSON.parse(again.content[0]!.text)).toEqual({ slug: 'q1-revenue', at: 2, extent: 6 });
    const twice = { cols: nCols(), db: cells(), file: fileCells() };
    expect(twice).not.toEqual(once);
    expect(twice.cols).toBe(6);
    expect(twice.db).toEqual([
      { r: 1, c: 1, value: 'label' },
      { r: 1, c: 5, value: 'third' },
    ]);
  });

  it('reaches exactly the record\'s codes: NOT_FOUND for an absent sheet, VALIDATION for a bad position', async () => {
    expect(record.kodyBledow).toEqual(['NOT_FOUND', 'VALIDATION']);
    const insertColumn = tool();

    // NOT_FOUND — the slug names no sheet.
    const missing = await insertColumn.handler({ slug: 'no-such-sheet', at: 1 });
    expect(missing.isError).toBe(true);
    expect(missing.content[0]?.text).toContain('not found');

    // VALIDATION — a position past nCols + 1 is refused; the sheet does not change.
    const past = await insertColumn.handler({ slug: 'q1-revenue', at: 99 });
    expect(past.isError).toBe(true);
    expect(past.content[0]?.text).not.toContain('not found');
    expect(nCols()).toBe(4);

    // VALIDATION — the declared input schema: a 1-based integer position.
    const input = z.object(insertColumn.inputSchema as z.ZodRawShape);
    expect(input.safeParse({ slug: 'sheet', at: 1 }).success).toBe(true);
    expect(input.safeParse({ slug: 'sheet', at: 0 }).success).toBe(false);
    expect(input.safeParse({ slug: 'sheet', at: 1.5 }).success).toBe(false);
    expect(input.safeParse({ slug: 'sheet' }).success).toBe(false);
  });
});

describe('[entity:delete-row] spreadsheet-tools · delete_row against its spec-operation record', () => {
  let t: PluginTestApp;
  beforeEach(async () => {
    t = await createPluginTestApp([manifest]);
    await t.crud.create('spreadsheet', { title: 'Q1 revenue', nRows: 4, nCols: 3, headerRow: true }, 'user');
    t.broadcasts.length = 0;
  });
  afterEach(() => t.cleanup());

  const record = requireSpreadsheetRecord('delete_row');
  const tool = (): BuiltTool => {
    const built = t.host.buildMcpServers().find((s) => s.name === 'spreadsheet-tools');
    const tools = (built?.server as unknown as { tools?: readonly BuiltTool[] } | undefined)?.tools ?? [];
    const found = tools.find((x) => x.name === record.nazwa);
    if (!found) throw new Error(`spreadsheet-tools does not register ${record.nazwa}`);
    return found;
  };
  const cells = () =>
    t.db.prepare('SELECT r, c, value FROM spreadsheet_cells ORDER BY r, c').all() as Array<{
      r: number;
      c: number;
      value: string;
    }>;
  const nRows = () =>
    (t.db.prepare('SELECT n_rows FROM spreadsheet WHERE slug = ?').get('q1-revenue') as { n_rows: number }).n_rows;
  const fileCells = () =>
    JSON.parse(fs.readFileSync(path.join(t.cwd, '.claude4spec/entities/spreadsheet/q1-revenue.json'), 'utf8'))
      .cells as unknown;
  const seed = () =>
    t.crud.writeCollectionWindow(
      'spreadsheet',
      'q1-revenue',
      'cells',
      [
        { r: 1, c: 1, value: 'header' },
        { r: 2, c: 1, value: 'second' },
        { r: 2, c: 2, value: 'second-b' },
        { r: 3, c: 1, value: 'third' },
        { r: 4, c: 1, value: 'fourth' },
      ],
      'user',
    );

  it('the record is the server\'s: owner tag srv-spreadsheet-tools, subject entities, direct internal/mcp/rest, no cli', () => {
    expect(record.tags).toEqual([SPREADSHEET_TOOLS_TAG]);
    expect(record.przedmiot).toBe('entities');
    expect([record.internal, record.mcp, record.rest, record.cli]).toEqual(['direct', 'direct', 'direct', 'n/a']);
    expect(record.restEndpoints).toEqual(['post-api-entities-type-tools-tool']);
    expect(record.narzedzia).toEqual({
      internal: ['spreadsheet-tools-delete-row'],
      mcp: ['spreadsheet-tools-delete-row'],
    });
    expect(record.efekty).toEqual(['plik', 'db', 'ui-notify']);
    expect(record.idempotencja).toBe('nie');
    expect(record.krotnosc).toBe('jedno-celowa');
  });

  it('the tool exists and declares the record\'s class (write)', () => {
    expect(record.dzialanie).toBe('write');
    expect(tool().operationClass).toBe(record.dzialanie);
  });

  it('has the record\'s effects: the row\'s cells are gone, rows past `at` shift up in the db and the file, nRows shrinks, the UI is notified; the answer carries the new row count and no deleted content', async () => {
    await seed();
    t.broadcasts.length = 0;
    const res = await tool().handler({ slug: 'q1-revenue', at: 2 });
    expect(res.isError).toBeFalsy();
    // The answer carries the new number of rows — not the grid, and not the destroyed content.
    expect(JSON.parse(res.content[0]!.text)).toEqual({ slug: 'q1-revenue', at: 2, extent: 3 });
    expect(res.content[0]!.text).not.toContain('second');

    expect(nRows()).toBe(3);
    const expected = [
      { r: 1, c: 1, value: 'header' },
      { r: 2, c: 1, value: 'third' },
      { r: 3, c: 1, value: 'fourth' },
    ];
    expect(cells()).toEqual(expected); // db
    expect(fileCells()).toEqual(expected); // plik
    expect(t.broadcasts).toContainEqual({
      kind: 'entity:changed',
      entityType: 'spreadsheet',
      slug: 'q1-revenue',
      action: 'update',
    }); // ui-notify
  });

  it('is NOT idempotent: the same call twice leaves a different state than once', async () => {
    await seed();
    await tool().handler({ slug: 'q1-revenue', at: 2 });
    const once = { rows: nRows(), db: cells(), file: fileCells() };
    const again = await tool().handler({ slug: 'q1-revenue', at: 2 });
    expect(again.isError).toBeFalsy();
    expect(JSON.parse(again.content[0]!.text)).toEqual({ slug: 'q1-revenue', at: 2, extent: 2 });
    const twice = { rows: nRows(), db: cells(), file: fileCells() };
    expect(twice).not.toEqual(once);
    expect(twice.rows).toBe(2);
    expect(twice.db).toEqual([
      { r: 1, c: 1, value: 'header' },
      { r: 2, c: 1, value: 'fourth' },
    ]);
  });

  it('reaches exactly the record\'s codes: NOT_FOUND for an absent sheet, VALIDATION for a bad position', async () => {
    expect(record.kodyBledow).toEqual(['NOT_FOUND', 'VALIDATION']);
    const deleteRow = tool();

    // NOT_FOUND — the slug names no sheet.
    const missing = await deleteRow.handler({ slug: 'no-such-sheet', at: 1 });
    expect(missing.isError).toBe(true);
    expect(missing.content[0]?.text).toContain('not found');

    // VALIDATION — a position past nRows is refused; the sheet does not change.
    await seed();
    const before = { rows: nRows(), db: cells() };
    const past = await deleteRow.handler({ slug: 'q1-revenue', at: 99 });
    expect(past.isError).toBe(true);
    expect(past.content[0]?.text).not.toContain('not found');
    expect({ rows: nRows(), db: cells() }).toEqual(before);

    // VALIDATION — the declared input schema: a 1-based integer position.
    const input = z.object(deleteRow.inputSchema as z.ZodRawShape);
    expect(input.safeParse({ slug: 'sheet', at: 1 }).success).toBe(true);
    expect(input.safeParse({ slug: 'sheet', at: 0 }).success).toBe(false);
    expect(input.safeParse({ slug: 'sheet', at: 1.5 }).success).toBe(false);
    expect(input.safeParse({ slug: 'sheet' }).success).toBe(false);
  });
});

describe('[entity:delete-column] spreadsheet-tools · delete_column against its spec-operation record', () => {
  let t: PluginTestApp;
  beforeEach(async () => {
    t = await createPluginTestApp([manifest]);
    await t.crud.create('spreadsheet', { title: 'Q1 revenue', nRows: 3, nCols: 4, headerCol: true }, 'user');
    t.broadcasts.length = 0;
  });
  afterEach(() => t.cleanup());

  const record = requireSpreadsheetRecord('delete_column');
  const tool = (): BuiltTool => {
    const built = t.host.buildMcpServers().find((s) => s.name === 'spreadsheet-tools');
    const tools = (built?.server as unknown as { tools?: readonly BuiltTool[] } | undefined)?.tools ?? [];
    const found = tools.find((x) => x.name === record.nazwa);
    if (!found) throw new Error(`spreadsheet-tools does not register ${record.nazwa}`);
    return found;
  };
  const cells = () =>
    t.db.prepare('SELECT r, c, value FROM spreadsheet_cells ORDER BY r, c').all() as Array<{
      r: number;
      c: number;
      value: string;
    }>;
  const nCols = () =>
    (t.db.prepare('SELECT n_cols FROM spreadsheet WHERE slug = ?').get('q1-revenue') as { n_cols: number }).n_cols;
  const headerCol = () =>
    (t.db.prepare('SELECT header_col FROM spreadsheet WHERE slug = ?').get('q1-revenue') as { header_col: number })
      .header_col;
  const fileCells = () =>
    JSON.parse(fs.readFileSync(path.join(t.cwd, '.claude4spec/entities/spreadsheet/q1-revenue.json'), 'utf8'))
      .cells as unknown;
  const seed = () =>
    t.crud.writeCollectionWindow(
      'spreadsheet',
      'q1-revenue',
      'cells',
      [
        { r: 1, c: 1, value: 'label' },
        { r: 1, c: 2, value: 'second' },
        { r: 2, c: 2, value: 'second-b' },
        { r: 1, c: 3, value: 'third' },
        { r: 1, c: 4, value: 'fourth' },
      ],
      'user',
    );

  it('the record is the server\'s: owner tag srv-spreadsheet-tools, subject entities, direct internal/mcp/rest, no cli', () => {
    expect(record.tags).toEqual([SPREADSHEET_TOOLS_TAG]);
    expect(record.przedmiot).toBe('entities');
    expect([record.internal, record.mcp, record.rest, record.cli]).toEqual(['direct', 'direct', 'direct', 'n/a']);
    expect(record.restEndpoints).toEqual(['post-api-entities-type-tools-tool']);
    expect(record.narzedzia).toEqual({
      internal: ['spreadsheet-tools-delete-column'],
      mcp: ['spreadsheet-tools-delete-column'],
    });
    expect(record.efekty).toEqual(['plik', 'db', 'ui-notify']);
    expect(record.idempotencja).toBe('nie');
    expect(record.krotnosc).toBe('jedno-celowa');
  });

  it('the tool exists and declares the record\'s class (write)', () => {
    expect(record.dzialanie).toBe('write');
    expect(tool().operationClass).toBe(record.dzialanie);
  });

  it('has the record\'s effects: the column\'s cells are gone, columns past `at` shift left in the db and the file, nCols shrinks, the UI is notified; the answer carries the new column count and no deleted content', async () => {
    await seed();
    t.broadcasts.length = 0;
    const res = await tool().handler({ slug: 'q1-revenue', at: 2 });
    expect(res.isError).toBeFalsy();
    // The answer carries the new number of columns — not the grid, and not the destroyed content.
    expect(JSON.parse(res.content[0]!.text)).toEqual({ slug: 'q1-revenue', at: 2, extent: 3 });
    expect(res.content[0]!.text).not.toContain('second');

    expect(nCols()).toBe(3);
    const expected = [
      { r: 1, c: 1, value: 'label' },
      { r: 1, c: 2, value: 'third' },
      { r: 1, c: 3, value: 'fourth' },
    ];
    expect(cells()).toEqual(expected); // db
    expect(fileCells()).toEqual(expected); // plik
    expect(t.broadcasts).toContainEqual({
      kind: 'entity:changed',
      entityType: 'spreadsheet',
      slug: 'q1-revenue',
      action: 'update',
    }); // ui-notify
  });

  it('deleting the first column under a header column erases the perimeter labels and leaves the flag on', async () => {
    await seed();
    const res = await tool().handler({ slug: 'q1-revenue', at: 1 });
    expect(res.isError).toBeFalsy();
    expect(JSON.parse(res.content[0]!.text)).toEqual({ slug: 'q1-revenue', at: 1, extent: 3 });
    expect(cells()).toEqual([
      { r: 1, c: 1, value: 'second' },
      { r: 1, c: 2, value: 'third' },
      { r: 1, c: 3, value: 'fourth' },
      { r: 2, c: 1, value: 'second-b' },
    ]);
    expect(cells().some((x) => x.value === 'label')).toBe(false);
    expect(headerCol()).toBe(1);
  });

  it('is NOT idempotent: the same call twice leaves a different state than once', async () => {
    await seed();
    await tool().handler({ slug: 'q1-revenue', at: 2 });
    const once = { cols: nCols(), db: cells(), file: fileCells() };
    const again = await tool().handler({ slug: 'q1-revenue', at: 2 });
    expect(again.isError).toBeFalsy();
    expect(JSON.parse(again.content[0]!.text)).toEqual({ slug: 'q1-revenue', at: 2, extent: 2 });
    const twice = { cols: nCols(), db: cells(), file: fileCells() };
    expect(twice).not.toEqual(once);
    expect(twice.cols).toBe(2);
    expect(twice.db).toEqual([
      { r: 1, c: 1, value: 'label' },
      { r: 1, c: 2, value: 'fourth' },
    ]);
  });

  it('reaches exactly the record\'s codes: NOT_FOUND for an absent sheet, VALIDATION for a bad position', async () => {
    expect(record.kodyBledow).toEqual(['NOT_FOUND', 'VALIDATION']);
    const deleteColumn = tool();

    // NOT_FOUND — the slug names no sheet.
    const missing = await deleteColumn.handler({ slug: 'no-such-sheet', at: 1 });
    expect(missing.isError).toBe(true);
    expect(missing.content[0]?.text).toContain('not found');

    // VALIDATION — a position past nCols is refused; the sheet does not change.
    await seed();
    const before = { cols: nCols(), db: cells() };
    const past = await deleteColumn.handler({ slug: 'q1-revenue', at: 99 });
    expect(past.isError).toBe(true);
    expect(past.content[0]?.text).not.toContain('not found');
    expect({ cols: nCols(), db: cells() }).toEqual(before);

    // VALIDATION — the declared input schema: a 1-based integer position.
    const input = z.object(deleteColumn.inputSchema as z.ZodRawShape);
    expect(input.safeParse({ slug: 'sheet', at: 1 }).success).toBe(true);
    expect(input.safeParse({ slug: 'sheet', at: 0 }).success).toBe(false);
    expect(input.safeParse({ slug: 'sheet', at: 1.5 }).success).toBe(false);
    expect(input.safeParse({ slug: 'sheet' }).success).toBe(false);
  });
});

describe('spreadsheet-tools · the package\'s records and the server\'s tools are the same eight operations', () => {
  let t: PluginTestApp;
  beforeEach(async () => {
    t = await createPluginTestApp([manifest]);
  });
  afterEach(() => t.cleanup());

  const EIGHT = [
    'get_overview',
    'get_range',
    'set_cell',
    'set_range',
    'insert_row',
    'delete_row',
    'insert_column',
    'delete_column',
  ];

  it('the set of record names equals the set of registered tool names, eight of each', () => {
    const built = t.host.buildMcpServers().find((s) => s.name === 'spreadsheet-tools');
    const tools = (built?.server as unknown as { tools?: readonly BuiltTool[] } | undefined)?.tools ?? [];
    const toolNames = tools.map((x) => x.name).sort();
    const recordNames = SPREADSHEET_OPERATION_RECORDS.map((r) => r.nazwa).sort();
    expect(recordNames).toEqual([...EIGHT].sort());
    expect(toolNames).toEqual(recordNames);
    expect(new Set(recordNames).size).toBe(SPREADSHEET_OPERATION_RECORDS.length);
  });

  it('every record carries exactly one owner tag, srv-spreadsheet-tools', () => {
    for (const record of SPREADSHEET_OPERATION_RECORDS) {
      expect(record.tags.filter((tag) => tag.startsWith('srv-'))).toEqual([SPREADSHEET_TOOLS_TAG]);
      expect(record.tags).toEqual([SPREADSHEET_TOOLS_TAG]);
    }
  });

  it('each record\'s tool class equals its dzialanie', () => {
    const built = t.host.buildMcpServers().find((s) => s.name === 'spreadsheet-tools');
    const tools = (built?.server as unknown as { tools?: readonly BuiltTool[] } | undefined)?.tools ?? [];
    for (const record of SPREADSHEET_OPERATION_RECORDS) {
      expect(tools.find((x) => x.name === record.nazwa)?.operationClass).toBe(record.dzialanie);
    }
  });
});

const row = (data: Record<string, unknown>): RawEntity => ({
  type: 'spreadsheet',
  slug: 'sheet',
  data,
  tags: [],
});

describe('metaOf — reading the row the generic reader actually hands over', () => {
  it('takes COLUMN names and SQLite integer booleans', () => {
    /**
     * The row arrives with `n_rows` and `0`/`1`, not the `nRows`/`true` the
     * declaration is written in. Reading it as the declaration spells it yields
     * a 0×0 sheet with both header flags false — which renders as an empty grid
     * rather than as an error.
     */
    expect(metaOf(row({ title: 'S', n_rows: 4, n_cols: 3, header_row: 1, header_col: 0 }))).toEqual({
      slug: 'sheet',
      title: 'S',
      nRows: 4,
      nCols: 3,
      headerRow: true,
      headerCol: false,
    });
  });

  it('accepts the declaration spelling too, for a caller holding a snapshot', () => {
    expect(metaOf(row({ title: 'S', nRows: 2, nCols: 2, headerRow: true }))).toMatchObject({
      nRows: 2,
      nCols: 2,
      headerRow: true,
    });
  });

  it('degrades a missing field rather than throwing', () => {
    expect(metaOf(row({}))).toEqual({
      slug: 'sheet',
      title: '',
      nRows: 0,
      nCols: 0,
      headerRow: false,
      headerCol: false,
    });
  });
});

describe('buildOverview — shape plus labels, never body', () => {
  const cells = toSparseCells([
    { r: 1, c: 1, value: 'corner' },
    { r: 1, c: 2, value: 'Q1' },
    { r: 2, c: 1, value: 'North' },
    { r: 2, c: 2, value: 'BODY — must not appear' },
  ]);
  const at = cellLookup(cells);

  it('carries row-1 labels when headerRow, and no body cell with them', () => {
    const out = buildOverview(
      { slug: 's', name: 'S', nRows: 2, nCols: 2, headerRow: true, headerCol: false },
      at,
    );
    expect(out.headerRowLabels).toEqual(['corner', 'Q1']);
    expect(out.headerColLabels).toBeUndefined();
    expect(JSON.stringify(out)).not.toContain('BODY');
  });

  it('carries column-1 labels when headerCol', () => {
    const out = buildOverview(
      { slug: 's', name: 'S', nRows: 2, nCols: 2, headerRow: false, headerCol: true },
      at,
    );
    expect(out.headerColLabels).toEqual(['corner', 'North']);
  });

  it('repeats the corner in both lists when both flags are set', () => {
    // (1,1) is the label of row 1 AND of column 1. Not a duplicate to dedupe.
    const out = buildOverview({ slug: 's', name: 'S', nRows: 2, nCols: 2, headerRow: true, headerCol: true }, at);
    expect(out.headerRowLabels?.[0]).toBe('corner');
    expect(out.headerColLabels?.[0]).toBe('corner');
  });

  it('pads labels to the DECLARED extent, not to what was written', () => {
    // A sheet declared 4 columns with two labels written has two blank labels,
    // not a two-column sheet.
    const out = buildOverview({ slug: 's', name: 'S', nRows: 2, nCols: 4, headerRow: true, headerCol: false }, at);
    expect(out.headerRowLabels).toEqual(['corner', 'Q1', '', '']);
  });

  it('adds no label lists at all when neither flag is set', () => {
    const out = buildOverview({ slug: 's', name: 'S', nRows: 2, nCols: 2, headerRow: false, headerCol: false }, at);
    expect(out.headerRowLabels).toBeUndefined();
    expect(out.headerColLabels).toBeUndefined();
  });
});

describe('densify — the rectangle get_range answers with', () => {
  const at = cellLookup(toSparseCells([{ r: 2, c: 2, value: 'x' }]));

  it('fills unwritten coordinates with "" so the caller can index by offset', () => {
    expect(densify(at, 1, 1, 3, 3)).toEqual([
      ['', '', ''],
      ['', 'x', ''],
      ['', '', ''],
    ]);
  });

  it('is 1-based and inclusive on both ends', () => {
    expect(densify(at, 2, 2, 2, 2)).toEqual([['x']]);
  });

  it('answers a window past the end with blanks rather than a short array', () => {
    expect(densify(at, 5, 5, 6, 6)).toEqual([
      ['', ''],
      ['', ''],
    ]);
  });
});

describe('toSparseCells — coercing what the reader hands back', () => {
  it('drops rows with an unusable coordinate instead of failing the read', () => {
    expect(
      toSparseCells([
        { r: 1, c: 1, value: 'ok' },
        { r: 0, c: 1, value: 'zero is not a coordinate' },
        { r: 'x', c: 1, value: 'nor is a word' },
        null,
        'nope',
      ]),
    ).toEqual([{ r: 1, c: 1, value: 'ok' }]);
  });

  it('reads a missing value as empty rather than undefined', () => {
    expect(toSparseCells([{ r: 1, c: 1 }])).toEqual([{ r: 1, c: 1, value: '' }]);
  });
});
