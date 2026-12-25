/**
 * The LOUD rejections Host API 2.0.0 owes a plugin author.
 *
 * Each corresponds to a failure that, left unchecked, surfaces at boot rather
 * than at load: a generated `CREATE TABLE` with a reserved word in it, a
 * collection whose rows nobody knows where to put, a branch the projection
 * silently drops. The value of testing them here is that the message names the
 * FIELD — an author who reads it knows what to change.
 */

import { describe, expect, it } from 'vitest';
import { validateDataDeclaration } from './data-schema-validation.js';
import type { DataDeclaration } from '../../../shared/plugin-host/data-schema.js';

type FieldNodeLike = Record<string, unknown>;
import { DEFAULT_BUDGET_CHARS } from '../../discovery/budget.js';
import type { SlugPattern } from '../../../shared/plugin-host/slug-pattern.js';
import {
  checkValidator,
  describeValidator,
  validatorMessage,
} from '../../../shared/plugin-host/named-validators.js';

const NAME_PATTERN: SlugPattern = [{ op: 'slugify', field: 'name' }];
const TITLE: DataDeclaration['schema'] = {
  title: { type: 'string', required: true, maxLength: 200 },
};
const OK: DataDeclaration = { schema: { ...TITLE, name: { type: 'string', required: true } } };

/**
 * Every fixture gets the reserved `title` unless it declares one itself.
 *
 * 0.2.22 made it required, so without this each of the ~50 cases below would
 * stop at the title rule and never reach the rule it is actually about. Merged
 * in the helper rather than written into every fixture so the fixtures keep
 * saying only what their own case is about — and the title rule gets its own
 * tests, further down, where it can be the subject.
 */
const withTitle = (data: DataDeclaration): DataDeclaration => {
  if (!data?.schema || !Object.keys(data.schema).length) return data;
  return 'title' in data.schema ? data : { ...data, schema: { ...TITLE, ...data.schema } };
};

const check = (data: DataDeclaration, pattern: SlugPattern = NAME_PATTERN, version = 1) => () =>
  validateDataDeclaration('widget', withTitle(data), pattern, version);

describe('data.schema — the required triple', () => {
  it('accepts a minimal well-formed declaration', () => {
    expect(check(OK)).not.toThrow();
  });

  it('rejects a missing schema', () => {
    expect(check(undefined as unknown as DataDeclaration)).toThrow(/`data.schema` slot is required/);
  });

  it('rejects a schema declaring no fields', () => {
    expect(check({ schema: {} })).toThrow(/declares no fields/);
  });

  it('rejects a missing or non-integer payloadVersion', () => {
    // Called directly rather than through `check`, whose default parameter would
    // substitute 1 for the `undefined` this case is about.
    expect(() => validateDataDeclaration('widget', OK, NAME_PATTERN, undefined)).toThrow(
      /payloadVersion/,
    );
    expect(check(OK, NAME_PATTERN, 0)).toThrow(/payloadVersion/);
    expect(check(OK, NAME_PATTERN, 1.5)).toThrow(/payloadVersion/);
  });
});

/**
 * 0.2.31 — the element-identity rules.
 *
 * They matter more than their size suggests. Every other rule here prevents a
 * LOUD failure later (a table that will not create, a branch the projection
 * drops). These prevent a QUIET one: the host generates the semantic delta from
 * `identity`, so a declaration naming a field the item does not have would not
 * crash — it would report every element as removed-and-added, forever, and the
 * output would look perfectly reasonable.
 */
describe('element identity — the four rejections', () => {
  const withIdentity = (collection: unknown): DataDeclaration =>
    ({
      schema: {
        name: { type: 'string', required: true },
        items: {
          type: 'collection',
          collection,
          item: {
            type: 'object',
            fields: {
              label: { type: 'string' },
              kind: { type: 'string' },
              body: { type: 'string', contentBearing: true },
              nested: { type: 'collection', collection: 'value', item: { type: 'string' } },
            },
          },
        },
      },
    }) as unknown as DataDeclaration;

  it('accepts the object form alongside the bare enum — the widening is additive', () => {
    expect(check(withIdentity('value'))).not.toThrow();
    expect(check(withIdentity({ kind: 'value' }))).not.toThrow();
    expect(check(withIdentity({ kind: 'value', identity: ['label'] }))).not.toThrow();
  });

  it('accepts no identity at all — matching by index is a decision, not an omission', () => {
    expect(check(withIdentity({ kind: 'value' }))).not.toThrow();
  });

  it('rejects an identity naming a field the item does not have', () => {
    expect(check(withIdentity({ kind: 'value', identity: ['nope'] }))).toThrow(
      /is not a field of\s+its item/,
    );
  });

  it('rejects an identity naming a nested collection — a structure is not comparable as a value', () => {
    expect(check(withIdentity({ kind: 'value', identity: ['nested'] }))).toThrow(
      /is a collection, not a scalar/,
    );
  });

  it('rejects an identity naming a contentBearing field — content comes back as bytes', () => {
    expect(check(withIdentity({ kind: 'value', identity: ['body'] }))).toThrow(
      /is `contentBearing`/,
    );
  });

  it('rejects a rekeyOn that is not a PROPER, non-empty prefix of the identity', () => {
    const cases = [
      { kind: 'value', identity: ['label'], rekeyOn: ['label'] }, // equal, not proper
      { kind: 'value', identity: ['label'], rekeyOn: [] }, // empty
      { kind: 'value', identity: ['label', 'kind'], rekeyOn: ['kind'] }, // not a PREFIX
    ];
    for (const collection of cases) {
      expect(check(withIdentity(collection)), JSON.stringify(collection)).toThrow(
        /not a\s+proper, non-empty prefix|prefix of nothing/,
      );
    }
  });

  it('rejects a rekeyOn declared without an identity — a prefix of nothing', () => {
    expect(check(withIdentity({ kind: 'value', rekeyOn: ['label'] }))).toThrow(/prefix of nothing/);
  });

  it('rejects an identity on a KEYED collection — its keyFields already are one', () => {
    const data = {
      schema: {
        name: { type: 'string', required: true },
        cells: {
          type: 'collection',
          collection: { kind: 'keyed', identity: ['r'] },
          keyFields: ['r', 'c'],
          axes: [
            { key: 'r', extent: 'nRows' },
            { key: 'c', extent: 'nCols' },
          ],
          item: {
            type: 'object',
            fields: { r: { type: 'number' }, c: { type: 'number' }, value: { type: 'string' } },
          },
        },
        nRows: { type: 'number' },
        nCols: { type: 'number' },
      },
    } as unknown as DataDeclaration;
    expect(check(data)).toThrow(/declares `identity`/);
  });
});

describe('rule 1 — a collection must declare its kind', () => {
  it('rejects a collection with no `collection` flag', () => {
    const data = {
      schema: {
        name: { type: 'string', required: true },
        items: { type: 'collection', item: { type: 'string' } },
      },
    } as unknown as DataDeclaration;

    expect(check(data)).toThrow(/must declare `collection: 'value' \| 'keyed'`/);
  });

  it('rejects a value other than value|keyed rather than defaulting it', () => {
    const data = {
      schema: {
        name: { type: 'string', required: true },
        items: { type: 'collection', collection: 'big', item: { type: 'string' } },
      },
    } as unknown as DataDeclaration;

    expect(check(data)).toThrow(/Got "big"/);
  });

  it('requires a keyed collection to declare its key', () => {
    const data: DataDeclaration = {
      schema: {
        name: { type: 'string', required: true },
        cells: {
          type: 'collection',
          collection: 'keyed',
          item: { type: 'object', fields: { row: { type: 'number' } } },
        },
      },
    };

    expect(check(data)).toThrow(/must declare keyFields/);
  });

  it('rejects a keyField that is not a field of the item', () => {
    const data: DataDeclaration = {
      schema: {
        name: { type: 'string', required: true },
        cells: {
          type: 'collection',
          collection: 'keyed',
          keyFields: ['column'],
          item: { type: 'object', fields: { row: { type: 'number' } } },
        },
      },
    };

    expect(check(data)).toThrow(/keyField "column" is not a field of its item/);
  });
});

/**
 * Axes (tier C). Every one of these is a name pointing at something else, and a
 * name that does not resolve fails far from the declaration and unhelpfully —
 * an unresolvable extent makes `overview` report `undefined` dimensions for a
 * grid that has rows, and nobody sees it until someone opens the entity.
 */
describe('rule 1b — a keyed collection declares two resolvable axes', () => {
  const keyed = (
    overrides: Record<string, unknown> = {},
    parent: Record<string, unknown> = {},
  ): DataDeclaration =>
    ({
      schema: {
        name: { type: 'string', required: true },
        nRows: { type: 'number' },
        nCols: { type: 'number' },
        ...parent,
        cells: {
          type: 'collection',
          collection: 'keyed',
          keyFields: ['r', 'c'],
          axes: [
            { key: 'r', extent: 'nRows' },
            { key: 'c', extent: 'nCols' },
          ],
          item: {
            type: 'object',
            fields: {
              r: { type: 'number' },
              c: { type: 'number' },
              value: { type: 'string' },
            },
          },
          ...overrides,
        },
      },
    }) as unknown as DataDeclaration;

  it('accepts a well-formed pair', () => {
    expect(check(keyed())).not.toThrow();
  });

  it('rejects a keyed collection with no axes', () => {
    expect(check(keyed({ axes: undefined }))).toThrow(/must declare exactly two axes/);
  });

  it('rejects one axis — a window is a rectangle, not a line', () => {
    expect(check(keyed({ axes: [{ key: 'r', extent: 'nRows' }] }))).toThrow(
      /must declare exactly two axes/,
    );
  });

  it('rejects an axis key that is not part of the address', () => {
    expect(
      check(
        keyed({
          axes: [
            { key: 'value', extent: 'nRows' },
            { key: 'c', extent: 'nCols' },
          ],
        }),
      ),
    ).toThrow(/axis key "value", which is not one of its keyFields/);
  });

  it('rejects a non-numeric coordinate — a window is a numeric range over it', () => {
    expect(
      check(
        keyed({
          keyFields: ['r', 'value'],
          axes: [
            { key: 'r', extent: 'nRows' },
            { key: 'value', extent: 'nCols' },
          ],
        }),
      ),
    ).toThrow(/axis key "value" is declared as 'string'/);
  });

  it('rejects an extent that is not a field of the parent', () => {
    expect(
      check(
        keyed({
          axes: [
            { key: 'r', extent: 'height' },
            { key: 'c', extent: 'nCols' },
          ],
        }),
      ),
    ).toThrow(/axis extent "height", which is not a field of widget/);
  });

  it('rejects a non-numeric extent — a dimension is a count', () => {
    expect(
      check(
        keyed({
          axes: [
            { key: 'r', extent: 'name' },
            { key: 'c', extent: 'nCols' },
          ],
        }),
      ),
    ).toThrow(/axis extent "name" is declared as 'string'/);
  });

  it('rejects an extent that does not live on the parent row', () => {
    // `overview` reads it off that row, so a collection-valued extent has
    // nowhere to be read from.
    expect(
      check(
        keyed(
          {
            axes: [
              { key: 'r', extent: 'sizes' },
              { key: 'c', extent: 'nCols' },
            ],
          },
          { sizes: { type: 'collection', collection: 'keyed', item: { type: 'number' } } },
        ),
      ),
    ).toThrow(/does not live on the widget row|must declare keyFields/);
  });

  it('rejects one field used as both axes', () => {
    expect(
      check(
        keyed({
          axes: [
            { key: 'r', extent: 'nRows' },
            { key: 'r', extent: 'nCols' },
          ],
        }),
      ),
    ).toThrow(/names "r" as both of its axes/);
  });
});

describe('rule 2 — the integrity vocabulary is closed', () => {
  it('accepts check, unique and fk', () => {
    const data: DataDeclaration = {
      ...OK,
      integrity: [
        { kind: 'check', expr: 'length(name) > 0' },
        { kind: 'unique', fields: ['name'] },
      ],
    };

    expect(check(data)).not.toThrow();
  });

  it('rejects a constraint kind outside the vocabulary', () => {
    const data = {
      ...OK,
      integrity: [{ kind: 'trigger', expr: 'DROP TABLE tag' }],
    } as unknown as DataDeclaration;

    expect(check(data)).toThrow(/outside the closed vocabulary/);
  });

  it('rejects UNIQUE over a field the type does not declare', () => {
    const data: DataDeclaration = { ...OK, integrity: [{ kind: 'unique', fields: ['nope'] }] };

    expect(check(data)).toThrow(/not a domain field of this type/);
  });

  /**
   * A CHECK expression reaches a MULTI-STATEMENT `db.exec` through generated
   * DDL. Accepting "any non-empty string" reopened, wider, the raw-SQL surface
   * this release deleted `countStat.sqlQuery` to close: the first case below
   * drops a host table at boot — one the entity rebuild cannot regenerate, since
   * plans are not entity files.
   */
  it.each([
    ['statement terminator', "1); DROP TABLE plan; --"],
    ['line comment', "length(name) > 0 -- "],
    ['block comment', 'length(name) > 0 /* x */'],
    ['unbalanced parens', '(1)) '],
    ['semicolon alone', 'length(name) > 0;'],
  ])('rejects a CHECK expression carrying %s', (_label, expr) => {
    expect(check({ ...OK, integrity: [{ kind: 'check', expr }] })).toThrow(
      /allowed set|unbalanced parentheses/,
    );
  });

  it('accepts the ordinary comparison and boolean expressions CHECK is for', () => {
    for (const expr of [
      'length(name) > 0',
      "kind IN ('a', 'b')",
      'a = 1 AND (b <> 2 OR c >= 3)',
      "status != ''",
    ]) {
      expect(check({ ...OK, integrity: [{ kind: 'check', expr }] }), expr).not.toThrow();
    }
  });
});

describe('rule 3 — depth is rejected, never truncated', () => {
  it('rejects a schema nested past the projection limit', () => {
    // Five levels of nested objects — one past MAX_PROJECTION_DEPTH.
    let node = { type: 'string' } as Record<string, unknown>;
    for (let i = 0; i < 5; i += 1) node = { type: 'object', fields: { deeper: node } };
    const data = {
      schema: { name: { type: 'string', required: true }, nest: node },
    } as unknown as DataDeclaration;

    expect(check(data)).toThrow(/past the projection limit/);
  });

  it('accepts the deepest real built-in shape (design-system tokens)', () => {
    const data: DataDeclaration = {
      schema: {
        name: { type: 'string', required: true },
        groups: {
          type: 'collection',
          collection: 'value',
          item: {
            type: 'object',
            fields: {
              tokens: {
                type: 'collection',
                collection: 'value',
                item: {
                  type: 'object',
                  fields: {
                    value: { type: 'record', key: { type: 'string' }, value: { type: 'string' } },
                  },
                },
              },
            },
          },
        },
      },
    };

    expect(check(data)).not.toThrow();
  });
});

describe('rule 4 — generated identifiers are lowercase ASCII; reserved words are quoted, not refused', () => {
  it('accepts a field projecting to a reserved SQL word — the generator quotes it', () => {
    const data: DataDeclaration = {
      schema: {
        name: { type: 'string', required: true },
        order: { type: 'number' },
        group: { type: 'string' },
        index: { type: 'number' },
      },
    };

    expect(check(data)).not.toThrow();
  });

  it('accepts a non-ASCII field name — the rule transliterates it', () => {
    const data: DataDeclaration = {
      schema: { name: { type: 'string', required: true }, zasięg: { type: 'string' } },
    };

    expect(check(data)).not.toThrow();
  });

  it('accepts a reserved-word field that declares an explicit column', () => {
    const data: DataDeclaration = {
      schema: {
        name: { type: 'string', required: true },
        order: { type: 'number', column: 'sort_order' },
      },
    };

    expect(check(data)).not.toThrow();
  });

  it('rejects a column name that is not a bare identifier', () => {
    const data: DataDeclaration = {
      schema: { name: { type: 'string', required: true }, bad: { type: 'string', column: 'a-b' } },
    };

    expect(check(data)).toThrow(/not a valid SQL identifier/);
  });

  it('rejects a field claiming a column the host owns', () => {
    const data: DataDeclaration = {
      schema: { name: { type: 'string', required: true }, slug: { type: 'string' } },
    };

    expect(check(data)).toThrow(/the host's own column "slug"/);
  });

  it('derives a lowercase identifier from a camelCase name rather than rejecting', () => {
    const data: DataDeclaration = {
      schema: { name: { type: 'string', required: true }, designSystemSlug: { type: 'string' } },
    };

    expect(check(data)).not.toThrow();
  });

  /**
   * A table-backed collection's ITEM fields become columns too, and their
   * natural names include `default`, `in`, `order` and `type`. Quoted, every one
   * of them is a legal column.
   */
  it('accepts a reserved word in a table-backed collection item field', () => {
    const data: DataDeclaration = {
      schema: {
        name: { type: 'string', required: true },
        params: {
          type: 'collection',
          collection: 'value',
          keyFields: ['in'],
          item: {
            type: 'object',
            fields: { in: { type: 'string', required: true } },
          },
        },
      },
    };

    expect(check(data)).not.toThrow();
  });

  it('leaves an EMBEDDED collection\'s item fields alone — they never become columns', () => {
    // No keyFields ⇒ embedded JSON, so `in` is a JSON key, not an identifier.
    const data: DataDeclaration = {
      schema: {
        name: { type: 'string', required: true },
        params: {
          type: 'collection',
          collection: 'value',
          item: { type: 'object', fields: { in: { type: 'string' } } },
        },
      },
    };

    expect(check(data)).not.toThrow();
  });
});

describe('identifier uniqueness — a collision after normalisation rejects, never suffixes', () => {
  const keyed = (fields: Record<string, FieldNodeLike>) => ({
    type: 'collection',
    collection: 'value',
    keyFields: ['row'],
    item: { type: 'object', fields: { row: { type: 'number', required: true }, ...fields } },
  });

  it('rejects two main-table fields deriving one column (opisTresci / opis_tresci)', () => {
    const data = {
      schema: {
        name: { type: 'string', required: true },
        opisTresci: { type: 'string' },
        opis_tresci: { type: 'string' },
      },
    } as unknown as DataDeclaration;

    expect(check(data)).toThrow(/field "opis_tresci" and field "opisTresci" both derive .*"opis_tresci".*"widget"/);
  });

  it('rejects a transliterated collision (zasięg / zasieg)', () => {
    const data = {
      schema: {
        name: { type: 'string', required: true },
        zasięg: { type: 'string' },
        zasieg: { type: 'string' },
      },
    } as unknown as DataDeclaration;

    expect(check(data)).toThrow(/"zasieg"/);
  });

  it('rejects a field colliding with a generator column — slug and the surrogate id', () => {
    const slug = {
      schema: { name: { type: 'string', required: true }, Slug: { type: 'string' } },
    } as unknown as DataDeclaration;
    const id = {
      schema: { name: { type: 'string', required: true }, ID: { type: 'string' } },
    } as unknown as DataDeclaration;

    expect(check(slug)).toThrow(/the host's own column "slug"/);
    expect(check(id)).toThrow(/the host's own column "id"/);
  });

  it('rejects a domain field colliding with an audit column', () => {
    const data = {
      schema: {
        name: { type: 'string', required: true },
        createdAt: { type: 'string', systemManaged: true, computedDefault: 'now' },
        created_at: { type: 'string' },
      },
    } as unknown as DataDeclaration;

    expect(check(data)).toThrow(/"created_at"/);
  });

  it('rejects an explicit column colliding with a derived one', () => {
    const data = {
      schema: {
        name: { type: 'string', required: true },
        opisTresci: { type: 'string' },
        other: { type: 'string', column: 'opis_tresci' },
      },
    } as unknown as DataDeclaration;

    expect(check(data)).toThrow(/both derive/);
  });

  it('rejects two item fields deriving one column in a derived table', () => {
    const data = {
      schema: {
        name: { type: 'string', required: true },
        cells: keyed({ wąrtość: { type: 'string' }, wartosc: { type: 'string' } }),
      },
    } as unknown as DataDeclaration;

    expect(check(data)).toThrow(/item field "cells\[\]\.wartosc" and item field "cells\[\]\.wąrtość".*"widget_cells"/);
  });

  it('rejects an item field colliding with the parent key of its derived table', () => {
    const data = {
      schema: {
        name: { type: 'string', required: true },
        cells: keyed({ widgetSlug: { type: 'string' } }),
      },
    } as unknown as DataDeclaration;

    expect(check(data)).toThrow(/the parent key "widget_slug"/);
  });

  it('rejects two collections deriving one table name', () => {
    const data = {
      schema: {
        name: { type: 'string', required: true },
        komórki: keyed({}),
        komorki: keyed({}),
      },
    } as unknown as DataDeclaration;

    expect(check(data)).toThrow(/derive the table name "widget_komorki"/);
  });

  it('does not compare columns across tables — a main column and an item column may share a name', () => {
    const data = {
      schema: {
        name: { type: 'string', required: true },
        row: { type: 'number' },
        cells: keyed({ name: { type: 'string' } }),
      },
    } as unknown as DataDeclaration;

    expect(check(data)).not.toThrow();
  });

  it('ignores an embedded collection\'s item fields — JSON keys are data, not identifiers', () => {
    const data = {
      schema: {
        name: { type: 'string', required: true },
        params: {
          type: 'collection',
          collection: 'value',
          item: { type: 'object', fields: { aB: { type: 'string' }, a_b: { type: 'string' } } },
        },
      },
    } as unknown as DataDeclaration;

    expect(check(data)).not.toThrow();
  });
});

describe('systemPrompt.defaultPredicate', () => {
  const withPredicate = (predicate: unknown, data: DataDeclaration = OK) => () =>
    validateDataDeclaration('widget', withTitle(data), NAME_PATTERN, 1, predicate as never);

  it('accepts a predicate over a projected field', () => {
    expect(withPredicate({ field: 'name', in: ['x'] })).not.toThrow();
  });

  it('rejects a field the schema does not declare', () => {
    expect(withPredicate({ field: 'nope', eq: 'x' })).toThrow(/not in the schema/);
  });

  /**
   * The case that 500s every chat turn rather than merely miscounting: the field
   * IS in the schema, so the runtime's absent-field guard does not fire, but it
   * projects to no column and the count throws `no such column`.
   */
  it('rejects a field that projects to no column', () => {
    const data: DataDeclaration = {
      schema: {
        name: { type: 'string', required: true },
        caption: { type: 'string', transientInput: true },
      },
    };
    expect(withPredicate({ field: 'caption', eq: 'x' }, data)).toThrow(/projects to no column/);
  });

  it('rejects a predicate with neither eq nor a non-empty in', () => {
    expect(withPredicate({ field: 'name' })).toThrow(/neither/);
    expect(withPredicate({ field: 'name', in: [] })).toThrow(/neither/);
  });
});

describe('slugPattern', () => {
  it('rejects a pattern reading a field the schema does not declare', () => {
    expect(check(OK, [{ op: 'slugify', field: 'caption' }])).toThrow(/not in the schema/);
  });

  it('rejects a pattern that reads only optional fields', () => {
    const data: DataDeclaration = { schema: { caption: { type: 'string' } } };

    expect(check(data, [{ op: 'slugify', field: 'caption' }])).toThrow(
      /reads only optional fields/,
    );
  });

  it('accepts an optional-only pattern carrying a literal prefix', () => {
    const data: DataDeclaration = { schema: { caption: { type: 'string' } } };

    expect(
      check(data, [{ op: 'literal', value: 'x-' }, { op: 'slugify', field: 'caption' }]),
    ).not.toThrow();
  });

  it('rejects a non-positive truncate length', () => {
    expect(check(OK, [{ op: 'slugify', field: 'name' }, { op: 'truncate', n: 0 }])).toThrow(
      /truncate\(0\)/,
    );
  });

  /**
   * 0.2.22 — `nanoid(n)` left the grammar, so an optional-only pattern has ONE
   * escape rather than two: a literal prefix. The alternative it used to have —
   * ending the chain in a random suffix — is not part of the grammar, which is
   * what turns a repeated title into a visible `SLUG_CONFLICT` instead of two
   * entities nobody knows were meant to be one.
   */
  it('no longer accepts a random suffix as the escape from an optional-only pattern', () => {
    const data: DataDeclaration = { schema: { caption: { type: 'string' } } };
    expect(
      check(data, [
        [{ op: 'slugify', field: 'caption' }],
        [{ op: 'literal', value: 'sketch-' }],
      ]),
    ).not.toThrow();
  });
});

/**
 * The string constraints are screened exactly as the numeric ones are: rejected
 * where they cannot apply rather than ignored, because a constraint the author
 * believes is enforced is worse than no constraint.
 */
describe('string constraints — the named validator', () => {
  const withName = (node: Record<string, unknown>) =>
    ({ schema: { name: { type: 'string', required: true }, f: node } }) as unknown as DataDeclaration;

  it('accepts a registered validator on a string leaf', () => {
    expect(check(withName({ type: 'string', kind: 'sql-identifier' }))).not.toThrow();
  });

  /**
   * The validator's shape: an ASCII letter or `_`, then ASCII letters, digits or
   * `_`. Case-insensitive on purpose; non-ASCII refused; reserved words are a
   * separate arm with their own message.
   */
  it('sql-identifier accepts uppercase ASCII and refuses non-ASCII', () => {
    expect(checkValidator('sql-identifier', 'UserAccount')).toBeNull();
    expect(checkValidator('sql-identifier', 'user_account')).toBeNull();
    expect(checkValidator('sql-identifier', '_X9')).toBeNull();
    expect(checkValidator('sql-identifier', 'zasięg')).toBe('shape');
    expect(checkValidator('sql-identifier', '9lives')).toBe('shape');
    expect(checkValidator('sql-identifier', 'user-account')).toBe('shape');
  });

  it('sql-identifier checks reserved words separately from the shape', () => {
    expect(checkValidator('sql-identifier', 'select')).toBe('reserved');
    expect(checkValidator('sql-identifier', 'SELECT')).toBe('reserved');
    expect(validatorMessage('sql-identifier', 'reserved', 'select')).toContain('reserved SQL word');
    expect(validatorMessage('sql-identifier', 'shape', 'zasięg')).not.toMatch(/snake_case/);
    expect(describeValidator('sql-identifier')).toMatch(/ASCII/);
  });

  /**
   * M13 `tf658c10` — the two shape-only validators. Each refuses with the `shape`
   * arm only; neither has a reserved-word list.
   */
  it('[section:tf658c10] accepts kebab-slug and pascal-case at registration', () => {
    expect(check(withName({ type: 'string', kind: 'kebab-slug' }))).not.toThrow();
    expect(check(withName({ type: 'string', kind: 'pascal-case' }))).not.toThrow();
  });

  it('[section:tf658c10] kebab-slug: lowercase ASCII and digits in segments joined by a single hyphen', () => {
    expect(checkValidator('kebab-slug', 'typ-2')).toBeNull();
    expect(checkValidator('kebab-slug', 'moj-typ')).toBeNull();
    expect(checkValidator('kebab-slug', 'moj-typ-')).toBe('shape');
    expect(checkValidator('kebab-slug', '-moj-typ')).toBe('shape');
    expect(checkValidator('kebab-slug', 'moj--typ')).toBe('shape');
    expect(checkValidator('kebab-slug', 'MojTyp')).toBe('shape');
    expect(checkValidator('kebab-slug', '')).toBe('shape');
    expect(describeValidator('kebab-slug')).toMatch(/single hyphen/);
  });

  it('[section:tf658c10] pascal-case: an uppercase ASCII letter, then ASCII letters and digits', () => {
    expect(checkValidator('pascal-case', 'FileText2')).toBeNull();
    expect(checkValidator('pascal-case', 'X')).toBeNull();
    expect(checkValidator('pascal-case', 'fileText')).toBe('shape');
    expect(checkValidator('pascal-case', 'File-Text')).toBe('shape');
    expect(checkValidator('pascal-case', '2File')).toBe('shape');
    expect(checkValidator('pascal-case', '')).toBe('shape');
    expect(describeValidator('pascal-case')).toMatch(/uppercase ASCII letter/);
  });

  for (const leaf of ['number', 'boolean'] as const) {
    it(`rejects kind on a ${leaf} leaf`, () => {
      expect(check(withName({ type: leaf, kind: 'sql-identifier' }))).toThrow(/carries `kind`/);
    });
  }

  /**
   * Resolved at registration so the type name is in the message. A validator name
   * that resolves to nothing is worse than a typo in a regex: the value would pass
   * every write untouched while the declaration claims it is screened.
   */
  it('rejects a validator name the registry does not know', () => {
    expect(check(withName({ type: 'string', kind: 'postcode' }))).toThrow(
      /not a registered validator/,
    );
  });

  it('names the registered validators in that message', () => {
    expect(check(withName({ type: 'string', kind: 'postcode' }))).toThrow(/sql-identifier/);
    expect(check(withName({ type: 'string', kind: 'postcode' }))).toThrow(/kebab-slug/);
    expect(check(withName({ type: 'string', kind: 'postcode' }))).toThrow(/pascal-case/);
  });

  /**
   * The registry stays CLOSED after it grew: a near miss of a new name is as
   * unknown as any other.
   */
  it('still rejects an unregistered name beside the new entries', () => {
    for (const kind of ['camel-case', 'kebab_slug', 'PascalCase', 'snake-case']) {
      expect(check(withName({ type: 'string', kind })), kind).toThrow(/not a registered validator/);
    }
  });

  it('reaches a leaf nested inside a collection item', () => {
    const data = {
      schema: {
        name: { type: 'string', required: true },
        rows: {
          type: 'collection',
          collection: 'value',
          item: { type: 'object', fields: { n: { type: 'number', kind: 'sql-identifier' } } },
        },
      },
    } as unknown as DataDeclaration;
    expect(check(data)).toThrow(/carries `kind`/);
  });
});

/**
 * The three rejections 0.2.22 adds, each stated where the author will read it.
 */
describe('Host API 2.0.0 — the reserved title', () => {
  it('[ac:m13-title-required] rejects a schema without `title`, on the missing-schema path', () => {
    const data: DataDeclaration = { schema: { name: { type: 'string', required: true } } };
    expect(() => validateDataDeclaration('widget', data, NAME_PATTERN, 1)).toThrow(
      /reserved `title` field is required/,
    );
  });

  it('rejects a `title` that drops what the host fixed', () => {
    for (const title of [
      { type: 'string' } as const,
      { type: 'string', required: false, maxLength: 200 } as const,
      { type: 'number', required: true } as const,
    ]) {
      const data = { schema: { title, name: { type: 'string' } } } as unknown as DataDeclaration;
      expect(() => validateDataDeclaration('widget', data, NAME_PATTERN, 1)).toThrow(
        /must declare at least/,
      );
    }
  });

  /**
   * 0.2.51 — `maxLength` is the host's DEFAULT, and the axis runs both ways.
   *
   * 0.2.27 made the host declaration a floor a type could only add to; the
   * length itself stayed a constant every type had to spell back. `ac` broke
   * that: with `text` and `description` collapsed into `title`, the criterion's
   * own words are the instance's name, and 200 characters is a label bound
   * applied to content. So the number moves too — in either direction.
   */
  it('accepts a `title` that widens OR narrows the host default', () => {
    const titlePattern = [{ op: 'slugify', field: 'title' }] as unknown as typeof NAME_PATTERN;
    for (const maxLength of [500, 80, undefined]) {
      const data = {
        schema: {
          title: { type: 'string', required: true, ...(maxLength === undefined ? {} : { maxLength }) },
          name: { type: 'string' },
        },
      } as unknown as DataDeclaration;
      expect(() => validateDataDeclaration('widget', data, titlePattern, 1)).not.toThrow();
    }
  });

  /**
   * The condition the widening freedom is bought with.
   *
   * "A title never needs shortening at read time" used to follow for free from
   * the host's 200. Now it is a theorem with a hypothesis, discharged once at
   * registration: the declared bound must sit below the read budget.
   */
  it('rejects a `title` bound that reaches the read budget', () => {
    const titlePattern = [{ op: 'slugify', field: 'title' }] as unknown as typeof NAME_PATTERN;
    const data = {
      schema: {
        title: { type: 'string', required: true, maxLength: DEFAULT_BUDGET_CHARS },
        name: { type: 'string' },
      },
    } as unknown as DataDeclaration;
    expect(() => validateDataDeclaration('widget', data, titlePattern, 1)).toThrow(
      /not below the read budget/,
    );
  });

  it('refuses to let the label itself be content-bearing', () => {
    const data = {
      schema: { title: { type: 'string', required: true, maxLength: 200, contentBearing: true } },
    } as unknown as DataDeclaration;
    expect(() => validateDataDeclaration('widget', data, NAME_PATTERN, 1)).toThrow(
      /may not be contentBearing/,
    );
  });
});

describe('computedDefault as a derivation', () => {
  const derived = (steps: unknown): DataDeclaration =>
    ({
      schema: {
        title: { type: 'string', required: true, maxLength: 200, computedDefault: steps },
        text: { type: 'string', required: true },
      },
    }) as unknown as DataDeclaration;

  const TITLE_PATTERN: SlugPattern = [{ op: 'slugify', field: 'title' }];

  it('accepts a derivation reading a declared field', () => {
    expect(
      check(derived([{ op: 'raw', field: 'text' }, { op: 'truncate', n: 200 }]), TITLE_PATTERN),
    ).not.toThrow();
  });

  it('rejects a derivation reading a field that does not exist', () => {
    expect(check(derived([{ op: 'raw', field: 'nope' }]), TITLE_PATTERN)).toThrow(
      /is not in the schema/,
    );
  });

  it('rejects a derivation reading itself', () => {
    expect(check(derived([{ op: 'raw', field: 'title' }]), TITLE_PATTERN)).toThrow(/reading itself/);
  });

  /**
   * Chaining is refused rather than ordered. Derivation is a single pass at
   * create, so a default reading another computed field would depend on which
   * order the host happened to resolve them in — a fact no reader of the
   * declaration can see.
   */
  it('rejects a derivation reading another computed field', () => {
    const data = {
      schema: {
        title: { type: 'string', required: true, maxLength: 200, computedDefault: [{ op: 'raw', field: 'label' }] },
        label: { type: 'string', computedDefault: [{ op: 'raw', field: 'text' }] },
        text: { type: 'string', required: true },
      },
    } as unknown as DataDeclaration;
    expect(check(data, TITLE_PATTERN)).toThrow(/itself computed/);
  });
});

describe('contentBearing must be reachable', () => {
  const withContent = (extra: Record<string, unknown>): DataDeclaration =>
    ({
      schema: {
        title: { type: 'string', required: true, maxLength: 200 },
        body: { type: 'string', contentBearing: true, ...extra },
      },
    }) as unknown as DataDeclaration;

  it('accepts the flag with no operation named — the host generates one', () => {
    expect(check(withContent({}), [{ op: 'slugify', field: 'title' }])).not.toThrow();
  });

  it('rejects a contentOperation that resolves to nothing', () => {
    expect(check(withContent({ contentOperation: 'read_the_body' }), [{ op: 'slugify', field: 'title' }])).toThrow(
      /resolves to no operation/,
    );
  });

  it('rejects a transient field claiming to carry content', () => {
    expect(
      check(withContent({ transientInput: true }), [{ op: 'slugify', field: 'title' }]),
    ).toThrow(/no stored content to issue/);
  });
});

describe('value constraints', () => {
  it('rejects maxLength on a non-string leaf', () => {
    const data = {
      schema: {
        title: { type: 'string', required: true, maxLength: 200 },
        count: { type: 'number', maxLength: 5 },
      },
    } as unknown as DataDeclaration;
    expect(check(data)).toThrow(/STRING constraint/);
  });

  it('rejects a non-positive maxLength', () => {
    const data = {
      schema: {
        title: { type: 'string', required: true, maxLength: 200 },
        note: { type: 'string', maxLength: 0 },
      },
    } as unknown as DataDeclaration;
    expect(check(data)).toThrow(/must be a positive integer/);
  });
});

describe('normalize — the one COERCING declaration', () => {
  const withLang = (normalize: unknown, extra: Record<string, unknown> = {}) =>
    ({
      schema: {
        name: { type: 'string', required: true },
        language: { type: 'string', maxLength: 30, ...extra, normalize },
      },
    }) as unknown as DataDeclaration;

  it('accepts a well-formed declaration', () => {
    expect(check(withLang({ case: 'lower', aliases: { ts: 'typescript' } }))).not.toThrow();
  });

  it('accepts case-folding alone, with no alias table', () => {
    expect(check(withLang({ case: 'lower' }))).not.toThrow();
  });

  it('rejects normalize on a non-string leaf', () => {
    const data = {
      schema: {
        name: { type: 'string', required: true },
        count: { type: 'number', normalize: { case: 'lower' } },
      },
    } as unknown as DataDeclaration;
    expect(check(data)).toThrow(/STRING constraint/);
  });

  it('rejects an empty declaration — it canonicalizes nothing', () => {
    expect(check(withLang({}))).toThrow(/canonicalizes nothing/);
  });

  it('rejects an alias key that is not already folded — the lookup would never reach it', () => {
    expect(check(withLang({ case: 'lower', aliases: { TS: 'typescript' } }))).toThrow(
      /unreachable/,
    );
  });

  it('rejects a key that is also a target — normalization would not be idempotent', () => {
    expect(
      check(withLang({ case: 'lower', aliases: { ts: 'typescript', typescript: 'ts' } })),
    ).toThrow(/not be idempotent/);
  });

  it('rejects an alias target longer than the field’s own maxLength', () => {
    // The gate with teeth: zod runs in the router BEFORE normalization, so this
    // value would otherwise reach the row having been screened by nothing.
    expect(check(withLang({ case: 'lower', aliases: { x: 'y'.repeat(31) } }))).toThrow(
      /longer than its own maxLength/,
    );
  });

  it('rejects an alias target failing the field’s own named validator', () => {
    expect(
      check(withLang({ case: 'lower', aliases: { tbl: 'not a sql identifier' } }, { kind: 'sql-identifier' })),
    ).toThrow(/fails its own/);
  });

  /*
   * Idempotence needs the TARGET canonical, not just the key reachable. With
   * `{ ts: 'TypeScript' }` every other gate passes, and yet `ts` stores
   * `TypeScript` while re-sending the STORED value stores `typescript` — one
   * logical value landing as two different rows, which is precisely the
   * assumption the update path makes when it normalizes the merge.
   */
  it('rejects an alias target that is not itself folded', () => {
    expect(check(withLang({ case: 'lower', aliases: { ts: 'TypeScript' } }))).toThrow(
      /not itself lower case/,
    );
  });

  it('rejects an alias table that is present but empty', () => {
    expect(check(withLang({ aliases: {} }))).toThrow(/canonicalizes nothing/);
  });

  // Plugins are plain JS at load time, so the union is not enforced for us.
  it('rejects a case folding it does not implement', () => {
    expect(check(withLang({ case: 'upper' }))).toThrow(/only supported folding/);
  });

  /*
   * `normalizePayload` walks TOP-LEVEL keys only. A nested declaration would
   * register cleanly and then canonicalize nothing — a constraint its author
   * believes is enforced, silently doing nothing.
   */
  it('rejects normalize below the top level', () => {
    const data = {
      schema: {
        name: { type: 'string', required: true },
        params: {
          type: 'object',
          fields: { lang: { type: 'string', normalize: { case: 'lower' } } },
        },
      },
    } as unknown as DataDeclaration;
    expect(check(data)).toThrow(/below the top level/);
  });
});
