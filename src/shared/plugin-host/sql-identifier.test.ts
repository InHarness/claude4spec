/**
 * The identifier rule (M29 "Identyfikatory tabel i kolumn") — one function,
 * `sqlIdentifierOf`, deriving every SQLite identifier the projection generator
 * creates from a logical-schema name.
 *
 * Each case below pins one of the rule's six steps, in the order the rule
 * applies them, so a regression names the step that broke.
 */

import { describe, expect, it } from 'vitest';
import {
  columnOf,
  derivedTableNameOf,
  quoteIdent,
  snakeCase,
  sqlIdentifierOf,
} from './data-schema.js';
import { resolveComposition, typeTablePrefix } from './composition.js';

describe('sqlIdentifierOf — the six steps', () => {
  it('the brief examples: opisTresci → opis_tresci, zasięg → zasieg', () => {
    expect(sqlIdentifierOf('opisTresci')).toBe('opis_tresci');
    expect(sqlIdentifierOf('zasięg')).toBe('zasieg');
  });

  it('step 1 — a camelCase boundary becomes `_`, acronym runs included', () => {
    expect(sqlIdentifierOf('designSystemSlug')).toBe('design_system_slug');
    expect(sqlIdentifierOf('createdAt')).toBe('created_at');
    expect(sqlIdentifierOf('nRows')).toBe('n_rows');
    expect(sqlIdentifierOf('HTTPStatus')).toBe('http_status');
    expect(sqlIdentifierOf('row2Col')).toBe('row2_col');
  });

  it('step 1 sees a boundary at a non-ASCII capital too', () => {
    expect(sqlIdentifierOf('opisŚcieżki')).toBe('opis_sciezki');
  });

  it('step 2 — every Polish letter transliterates, lower and upper case', () => {
    expect(sqlIdentifierOf('ąćęłńóśźż')).toBe('acelnoszz');
    expect(sqlIdentifierOf('ĄĆĘŁŃÓŚŹŻ')).toBe('acelnoszz');
    expect(sqlIdentifierOf('gęśla jaźń')).toBe('gesla_jazn');
    expect(sqlIdentifierOf('ZAŻÓŁĆ')).toBe('zazolc');
  });

  it('step 2 — other diacritics drop, undecomposable letters map explicitly', () => {
    expect(sqlIdentifierOf('café')).toBe('cafe');
    expect(sqlIdentifierOf('naïve')).toBe('naive');
    expect(sqlIdentifierOf('straße')).toBe('strasse');
    expect(sqlIdentifierOf('Øre')).toBe('ore');
  });

  it('step 3 — lowercase', () => {
    expect(sqlIdentifierOf('TITLE')).toBe('title');
  });

  it('step 4 — anything outside [a-z0-9_] becomes `_`', () => {
    expect(sqlIdentifierOf('a-b')).toBe('a_b');
    expect(sqlIdentifierOf('a b.c')).toBe('a_b_c');
    expect(sqlIdentifierOf('price€')).toBe('price');
    expect(sqlIdentifierOf('a"b')).toBe('a_b');
  });

  it('step 5 — runs of `_` collapse and the ends are trimmed', () => {
    expect(sqlIdentifierOf('__a--b__')).toBe('a_b');
    expect(sqlIdentifierOf('a___b')).toBe('a_b');
  });

  it('step 6 — an empty or digit-leading result gets `f_`', () => {
    expect(sqlIdentifierOf('9lives')).toBe('f_9lives');
    expect(sqlIdentifierOf('2D')).toBe('f_2_d'); // step 1 splits `2|D` before step 6 runs
    expect(sqlIdentifierOf('')).toBe('f_');
    expect(sqlIdentifierOf('!!!')).toBe('f_');
  });

  it('leaves a reserved SQL word alone — it is quoted, not renamed', () => {
    expect(sqlIdentifierOf('order')).toBe('order');
    expect(sqlIdentifierOf('group')).toBe('group');
    expect(sqlIdentifierOf('index')).toBe('index');
  });

  it('always yields a snake_case identifier', () => {
    const names = ['opisTresci', 'zasięg', 'HTTPStatus', '9lives', '', '__x__', 'ŻółwŁódź', 'a-b c'];
    for (const name of names) {
      expect(sqlIdentifierOf(name)).toMatch(/^[a-z_][a-z0-9_]*$/);
    }
  });

  it('is a fixpoint on an identifier it produced from a real name', () => {
    for (const name of ['opisTresci', 'zasięg', 'HTTPStatus', '9lives', 'ŻółwŁódź', 'a-b c']) {
      const id = sqlIdentifierOf(name);
      expect(sqlIdentifierOf(id)).toBe(id);
    }
  });

  it('is deterministic — the same name gives the same identifier', () => {
    expect(sqlIdentifierOf('zasięgOpisu')).toBe(sqlIdentifierOf('zasięgOpisu'));
    expect(sqlIdentifierOf('zasięgOpisu')).toBe('zasieg_opisu');
  });
});

describe('the rule at its use sites', () => {
  it('snakeCase IS the rule', () => {
    for (const name of ['opisTresci', 'zasięg', 'designSystemSlug', '9x']) {
      expect(snakeCase(name)).toBe(sqlIdentifierOf(name));
    }
  });

  it('a column is the rule applied to the field name, unless declared explicitly', () => {
    expect(columnOf('opisTresci', { type: 'string' })).toBe('opis_tresci');
    expect(columnOf('zasięg', { type: 'string' })).toBe('zasieg');
    expect(columnOf('order', { type: 'number', column: 'sort_order' })).toBe('sort_order');
  });

  it('the main table is the type slug with `-` as `_`', () => {
    expect(typeTablePrefix('ui-kit-component')).toBe('ui_kit_component');
  });

  it('a derived table is the main table joined to the field identifier', () => {
    expect(derivedTableNameOf('spreadsheet', 'komórki')).toBe('spreadsheet_komorki');
    expect(derivedTableNameOf('ui_view', 'paramsList')).toBe('ui_view_params_list');
  });

  it('a derived table that would start with `sqlite_` gets `f_`', () => {
    expect(derivedTableNameOf('sqlite', 'stat')).toBe('f_sqlite_stat');
    expect(derivedTableNameOf('sqlite_x', 'rows')).toBe('f_sqlite_x_rows');
  });

  it('the composition descriptor names derived tables by the same rule', () => {
    const composition = resolveComposition({
      type: 'arkusz',
      data: {
        schema: {
          title: { type: 'string', required: true },
          komórkiTabeli: {
            type: 'collection',
            collection: 'keyed',
            keyFields: ['r'],
            item: { type: 'object', fields: { r: { type: 'number' }, v: { type: 'string' } } },
          },
        },
      },
    });
    expect(composition.derivedTables.map((d) => d.table)).toEqual(['arkusz_komorki_tabeli']);
  });
});

describe('quoteIdent', () => {
  it('wraps in double quotes and doubles an embedded quote', () => {
    expect(quoteIdent('order')).toBe('"order"');
    expect(quoteIdent('a"b')).toBe('"a""b"');
  });
});
