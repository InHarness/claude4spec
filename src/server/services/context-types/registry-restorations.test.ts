import { describe, expect, it } from 'vitest';
import { HOST_PROJECT_TYPE_ENTRIES } from '../../project-types/entries.js';
import {
  CONTEXT_TYPE_REGISTRY,
  CONTEXT_TYPE_ROWS,
  ContextTypeRegistryError,
  rowKeptGroups,
  rowRestoredTools,
  validateContextTypeRegistry,
} from './registry.js';
import { libraryGroupCatalog, type BuiltinGroupCatalog } from './group-catalog.js';
import type { BuiltinGroupsPosture, ContextTypeRow } from './row.js';

/**
 * 2.2.41 (L15 `6jkqb2h4`, M44 `8rnqx0vu`, external `xkyowcpq`) — restorations in
 * `Grupy wbudowane` and their start-up check against the library's group catalog.
 */

const TYPES = [{ slug: 'spec', capabilities: { subjects: ['pages'], switches: [] } }];
const chat = CONTEXT_TYPE_REGISTRY.chat;
const withGroups = (builtinGroups: BuiltinGroupsPosture): ContextTypeRow => ({ ...chat, builtinGroups });
const check = (row: ContextTypeRow, groupCatalog?: BuiltinGroupCatalog) =>
  validateContextTypeRegistry(TYPES, [row], undefined, groupCatalog ? { groupCatalog, warn: () => {} } : { warn: () => {} });

/** A synthetic catalog: only `web` is hidden, with the members `WebFetch` and `WebSearch`. */
const SYNTHETIC: BuiltinGroupCatalog = {
  hiddenByFileScope: (group) => group === 'web',
  membersOf: (group) => (group === 'web' ? ['WebFetch', 'WebSearch'] : group === 'shell' ? ['Bash'] : []),
};

describe('context-type registry: restorations (2.2.41)', () => {
  it('the library catalog: the file scope hides shell, Bash belongs to it, file-read is not hidden', () => {
    const catalog = libraryGroupCatalog();
    expect(catalog.hiddenByFileScope('shell')).toBe(true);
    expect(catalog.hiddenByFileScope('file-read')).toBe(false);
    expect(catalog.hiddenByFileScope('delegation')).toBe(false);
    expect(catalog.membersOf('shell')).toContain('Bash');
    expect(catalog.membersOf('file-read')).not.toContain('Bash');
  });

  it('the real registry passes', () => {
    expect(() => validateContextTypeRegistry(HOST_PROJECT_TYPE_ENTRIES, CONTEXT_TYPE_ROWS, undefined, { warn: () => {} })).not.toThrow();
  });

  it('rows: chat restores Bash next to shell; patch and pages_reader do not keep shell', () => {
    expect(rowRestoredTools(CONTEXT_TYPE_REGISTRY.chat)).toEqual(['Bash']);
    expect(rowKeptGroups(CONTEXT_TYPE_REGISTRY.chat)).toEqual(['shell', 'file-read', 'file-write', 'web', 'delegation']);
    expect(rowKeptGroups(CONTEXT_TYPE_REGISTRY.patch)).toEqual(['file-read', 'file-write', 'delegation']);
    expect(rowKeptGroups(CONTEXT_TYPE_REGISTRY.pages_reader)).toEqual(['file-read', 'file-write', 'delegation']);
    expect(rowRestoredTools(CONTEXT_TYPE_REGISTRY.patch)).toEqual([]);
    expect(rowRestoredTools(CONTEXT_TYPE_REGISTRY.pages_reader)).toEqual([]);
    const chatShell = (CONTEXT_TYPE_REGISTRY.chat.builtinGroups as Exclude<BuiltinGroupsPosture, 'none'>).find(
      (e) => typeof e !== 'string' && e.group === 'shell',
    );
    expect(typeof chatShell === 'object' && chatShell.reason.trim().length > 0).toBe(true);
  });

  it('rowRestoredTools: [] for — and for plain groups, deduplicated otherwise', () => {
    expect(rowRestoredTools(withGroups('none'))).toEqual([]);
    expect(rowRestoredTools(withGroups(['file-read', 'delegation']))).toEqual([]);
    expect(
      rowRestoredTools(
        withGroups([
          { group: 'shell', restores: ['Bash', 'Bash'], reason: 'r' },
          { group: 'shell', restores: ['Bash'], reason: 'r' },
          'delegation',
        ]),
      ),
    ).toEqual(['Bash']);
  });

  it('[ac:ac-rejestracja-wiersza-ktory-zachowuje-g] a row that keeps a group hidden by the file scope without restored identifiers ends with a registration error', () => {
    expect(() => check(withGroups(['shell', 'file-read', 'file-write', 'web', 'delegation']))).toThrow(ContextTypeRegistryError);
    expect(() => check(withGroups(['shell', 'file-read', 'file-write', 'web', 'delegation']))).toThrow(
      /keeps the built-in group "shell", which the file scope hides, without naming a restored identifier/,
    );
    expect(() => check(withGroups([{ group: 'shell', restores: [], reason: 'r' }, 'delegation']))).toThrow(
      /without naming a restored identifier/,
    );
    // Injected catalog: the hidden group is whatever the catalog says, not a name in the validator.
    expect(() => check(withGroups(['web', 'delegation']), SYNTHETIC)).toThrow(/"web", which the file scope hides/);
    expect(() => check(withGroups(['shell', 'delegation']), SYNTHETIC)).not.toThrow();
  });

  it('[ac:ac-rejestracja-wiersza-ktorego-przywroco] a row whose restored identifier does not belong, by the library catalog, to the group it stands next to ends with a registration error', () => {
    expect(() => check(withGroups([{ group: 'shell', restores: ['Read'], reason: 'r' }, 'delegation']))).toThrow(ContextTypeRegistryError);
    expect(() => check(withGroups([{ group: 'shell', restores: ['Bash', 'Read'], reason: 'r' }, 'delegation']))).toThrow(
      /restores "Read" next to the built-in group "shell", but the library's group catalog does not place it in that group/,
    );
    // A restoration next to a group the scope does not hide is refused, even when the identifier belongs to it.
    expect(() => check(withGroups([{ group: 'file-read', restores: ['Read'], reason: 'r' }, 'delegation']))).toThrow(
      /which the file scope does not hide/,
    );
    expect(() => check(withGroups([{ group: 'web', restores: ['WebFetch'], reason: 'r' }, 'delegation']), SYNTHETIC)).not.toThrow();
    expect(() => check(withGroups([{ group: 'web', restores: ['Bash'], reason: 'r' }, 'delegation']), SYNTHETIC)).toThrow(
      /does not place it in that group/,
    );
  });

  it('a restoration without a reason is refused', () => {
    expect(() => check(withGroups([{ group: 'shell', restores: ['Bash'], reason: '  ' }, 'delegation']))).toThrow(/without a reason/);
    expect(() => check(withGroups([{ group: 'shell', restores: ['Bash'], reason: 'repository work' }, 'delegation']))).not.toThrow();
  });
});
