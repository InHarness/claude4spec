import { describe, expect, it } from 'vitest';
import { CONTEXT_TYPE_REGISTRY, CONTEXT_TYPE_ROWS } from './registry.js';
import { BASE_CELLS, rowCells, rowRequires } from './row.js';

/**
 * 2.2.8 (brief §3.1, M44 `7q3ny9bb` / `3f5ej79s`, M77 `z276dp6r`) — the row values:
 * `requires` and the cells `{ self, others, except }` of each context-type value,
 * and the base cells the registry merges in.
 */
const exceptOps = (value: keyof typeof CONTEXT_TYPE_REGISTRY) => CONTEXT_TYPE_REGISTRY[value].cells.except.map((e) => e.operation);

describe('context-type row values (brief §3.1, 2.2.8)', () => {
  it('[section:7q3ny9bb] base cells: skills:read in self and others, projects:read and host:read in self', () => {
    expect([...BASE_CELLS.self].sort()).toEqual(['host:read', 'projects:read', 'skills:read']);
    expect(BASE_CELLS.others).toEqual(['skills:read']);
    for (const row of CONTEXT_TYPE_ROWS) {
      const cells = rowCells(row);
      for (const c of BASE_CELLS.self) expect(cells.self, row.value).toContain(c);
      for (const c of BASE_CELLS.others) expect(cells.others, row.value).toContain(c);
      expect(new Set(cells.self).size, row.value).toBe(cells.self.length);
      expect(cells.except).toBe(row.cells.except);
    }
    // The narrowest row still gets the base cells and nothing else towards others.
    expect(rowCells(CONTEXT_TYPE_REGISTRY.workflow_editor).others).toEqual(['skills:read']);
  });

  it('[section:3f5ej79s] [section:iatop5pj] chat — others with workflow-runs:dispatch and workflow:dispatch (2.2.18)', () => {
    const row = CONTEXT_TYPE_REGISTRY.chat;
    expect(row.cells.self).toEqual(['*:read', '*:write', 'threads:dispatch']);
    expect(row.cells.others).toEqual(['*:read', 'threads:dispatch', 'consultations:dispatch', 'workflow-runs:dispatch', 'workflow:dispatch']);
    // 2.2.47 (P-CT1): `mark_patch_rejected` works only on the patch pinned to a `patch` thread.
    expect(exceptOps('chat')).toEqual(['get_patch', 'mark_patch_applied', 'mark_patch_rejected']);
  });

  it('[section:3f5ej79s] patch requires patches', () => {
    const row = CONTEXT_TYPE_REGISTRY.patch;
    expect(row.requires).toEqual(['patches']);
    expect(rowRequires(row)).toEqual(['pages', 'patches']);
    expect(row.cells.self).toEqual(['*:read', '*:write']);
    expect(row.cells.others).toEqual(['consultations:dispatch']);
    expect(row.cells.except).toEqual([]);
  });

  it('[section:3f5ej79s] [section:6exnmup9] pages_reader requires pages; self is *:read only (2.2.18)', () => {
    const row = CONTEXT_TYPE_REGISTRY.pages_reader;
    expect(row.requires).toEqual(['pages']);
    // 2.2.18 (M02 `6exnmup9`): `plans:write` is gone from the row.
    expect(row.cells.self).toEqual(['*:read']);
    expect(row.cells.others).toEqual(['*:read']);
    // The patch writes (`mark_patch_applied`, `mark_patch_rejected`) are `patches:write`,
    // which `*:read` never admits, so the row excepts only the patch read.
    expect(exceptOps('pages_reader')).toEqual(['get_patch']);
  });

  it('[section:3f5ej79s] code_reader: no write cell, no consultation', () => {
    const row = CONTEXT_TYPE_REGISTRY.code_reader;
    expect(row.requires).toEqual([]);
    expect(row.cells.self).toEqual(['sources:read']);
    expect(row.cells.others).toEqual(['releases:read']);
    expect(exceptOps('code_reader')).toEqual(['get_dependencies']);
  });

  it('[section:3f5ej79s] codebase_chat: no threads:dispatch', () => {
    const row = CONTEXT_TYPE_REGISTRY.codebase_chat;
    expect(row.requires).toEqual([]);
    expect(rowRequires(row)).toEqual(['sources', 'briefs']);
    expect(row.cells.self).toEqual(['*:read', 'briefs:write', 'releases:write', 'skills:write']);
    expect(row.cells.others).toEqual(['consultations:dispatch', 'releases:read']);
    expect(exceptOps('codebase_chat')).toEqual(['list_commands', 'mark_brief_implemented', 'get_dependencies']);
    expect([...row.cells.self, ...row.cells.others]).not.toContain('threads:dispatch');
  });

  it('[section:3f5ej79s] brief_implementation', () => {
    const row = CONTEXT_TYPE_REGISTRY.brief_implementation;
    expect(row.requires).toEqual([]);
    expect(row.cells.self).toEqual(['sources:read', 'sources:write', 'commands:read', 'commands:dispatch', 'briefs:write']);
    expect(row.cells.others).toEqual(['releases:read', 'patches:write']);
    expect(exceptOps('brief_implementation')).toEqual(['update_brief']);
  });

  it('[section:3f5ej79s] workflow_editor', () => {
    const row = CONTEXT_TYPE_REGISTRY.workflow_editor;
    expect(row.requires).toEqual([]);
    expect(row.cells.self).toEqual(['*:read', 'workflow:write', 'releases:write']);
    expect(row.cells.others).toEqual([]);
    expect(row.cells.except).toEqual([]);
  });

  it('[section:3f5ej79s] every except names an operation with a reason; no row has remote-runs:dispatch; workflow-runs:dispatch only in chat\'s others (2.2.18)', () => {
    for (const row of CONTEXT_TYPE_ROWS) {
      for (const e of row.cells.except) {
        expect(e.operation, row.value).toMatch(/^[a-z][a-z0-9_]*$/);
        expect(e.reason.length, row.value).toBeGreaterThan(0);
      }
      const all = [...row.cells.self, ...row.cells.others];
      expect(all, row.value).not.toContain('remote-runs:dispatch');
      expect(row.cells.self, row.value).not.toContain('workflow-runs:dispatch');
      if (row.value !== 'chat') expect(row.cells.others, row.value).not.toContain('workflow-runs:dispatch');
      expect(all.some((c) => c.endsWith(':*')), row.value).toBe(false);
    }
  });
});
