import { describe, it, expect } from 'vitest';
import {
  connectionProfile,
  connectionProfileOf,
  connectionSkillProjects,
  connectionTargetParamDeclared,
  connectionToolPresent,
  evaluateConnectionCall,
  type ConnectionAccessContext,
} from './connection.js';
import { BASE_CELLS, rowCells } from '../services/context-types/row.js';
import { CHAT_ROW } from '../services/context-types/rows/chat.js';
import { PAGES_READER_ROW } from '../services/context-types/rows/pages-reader.js';

/**
 * 2.2.8 (M77 `nwxg2305`, brief §2.6) — the connection form of the access
 * evaluation: the profile replaces levels 4 and 5, other projects are not
 * evaluated.
 */

const EVERY_TYPE = ['skills', 'workflow-runs', 'threads', 'consultations', 'projects', 'remote-runs', 'shadows', 'host'];

/** A code project: no `pages`; toward others every cell `none`. */
const CODE_SOURCE: ConnectionAccessContext['source'] = {
  id: 'code-1',
  capabilities: new Set(['sources', 'commands', 'briefs', 'releases', ...EVERY_TYPE]),
  others: {},
};

/** A spec project with pages. */
const SPEC_SOURCE: ConnectionAccessContext['source'] = {
  id: 'spec-1',
  capabilities: new Set(['pages', 'entities', ...EVERY_TYPE]),
  others: {},
};

describe('connection profile', () => {
  it.each([
    ['chat', CHAT_ROW],
    ['pages_reader', PAGES_READER_ROW],
  ] as const)('the profile of %s is its self cells plus the base cells', (value, row) => {
    const profile = connectionProfileOf(value);
    expect(profile).toBeDefined();
    const expected = [...new Set([...BASE_CELLS.self, ...row.cells.self])];
    expect([...profile!.self].sort()).toEqual([...expected].sort());
    expect(profile!.self).toEqual(rowCells(row).self);
    for (const c of BASE_CELLS.self) expect(profile!.self).toContain(c);
    expect(profile!.others).toEqual([]);
    expect(profile!.except).toEqual(row.cells.except);
  });

  it('a value outside the registry has no profile', () => {
    expect(connectionProfileOf('no-such-value')).toBeUndefined();
  });
});

describe('connection call', () => {
  const readOnly = connectionProfile({ cells: { self: ['pages:read', 'entities:read'], others: [], except: [] } });

  it('a parameter pointing at another project passes unevaluated (no relation, type mode none)', () => {
    const ctx: ConnectionAccessContext = { source: CODE_SOURCE, profile: readOnly };
    expect(evaluateConnectionCall('get_page', { project: 'spec-9', path: 'a.md' }, ctx)).toEqual({ pass: true });
    expect(connectionTargetParamDeclared()).toBe(true);
  });

  it('never refuses toward another project even when the profile lacks the target cell', () => {
    const narrow = connectionProfile({ cells: { self: [], others: [], except: [] } });
    const ctx: ConnectionAccessContext = { source: CODE_SOURCE, profile: narrow };
    expect(evaluateConnectionCall('get_page', { project: 'spec-9' }, ctx).pass).toBe(true);
  });

  it('the own cell is still evaluated: level 1 without the subject, level 4 outside the profile', () => {
    const code: ConnectionAccessContext = { source: CODE_SOURCE, profile: readOnly };
    const noTarget = evaluateConnectionCall('get_page', {}, code);
    expect(noTarget.pass).toBe(false);
    if (!noTarget.pass) {
      expect(noTarget.level).toBe(1);
      expect(noTarget.refusal.details.target).toBeNull();
    }

    const spec: ConnectionAccessContext = { source: SPEC_SOURCE, profile: readOnly };
    expect(evaluateConnectionCall('get_page', { project: 'spec-1' }, spec).pass).toBe(true);
    const write = evaluateConnectionCall('update_page', {}, spec);
    expect(write.pass).toBe(false);
    if (!write.pass) expect(write.level).toBe(4);
  });

  it('the row except is part of the profile', () => {
    const profile = connectionProfile({
      cells: { self: ['pages:read'], others: [], except: [{ operation: 'list_todos', reason: 'not here' }] },
    });
    const decision = evaluateConnectionCall('list_todos', {}, { source: SPEC_SOURCE, profile });
    expect(decision.pass).toBe(false);
    if (!decision.pass) expect(decision.level).toBe(4);
  });

  it('no turn modifier applies (writes and dispatches pass on the profile alone)', () => {
    const profile = connectionProfile({ cells: { self: ['threads:write', 'threads:dispatch'], others: [], except: [] } });
    const ctx: ConnectionAccessContext = { source: SPEC_SOURCE, profile };
    expect(evaluateConnectionCall('create_thread', {}, ctx).pass).toBe(true);
    expect(evaluateConnectionCall('run_turn', {}, ctx).pass).toBe(true);
  });

  it('an operation without a record fails closed', () => {
    expect(() => evaluateConnectionCall('no_such_op', {}, { source: SPEC_SOURCE, profile: readOnly })).toThrow();
  });
});

describe('connection presence', () => {
  it('a tool acting at home is exposed when its own cell is in the profile', () => {
    const profile = connectionProfile({ cells: { self: ['pages:read'], others: [], except: [] } });
    const ctx: ConnectionAccessContext = { source: SPEC_SOURCE, profile };
    expect(connectionToolPresent('get_page', ctx)).toBe(true);
    expect(connectionToolPresent('update_page', ctx)).toBe(false);
    expect(connectionToolPresent('no_such_op', ctx)).toBe(false);
  });

  it('a target-only tool is exposed when the profile holds its target cell, without type mode or relation', () => {
    const ctx: ConnectionAccessContext = {
      source: CODE_SOURCE,
      profile: connectionProfile({ cells: { self: ['*:read'], others: [], except: [] } }),
    };
    expect(connectionToolPresent('get_page', ctx)).toBe(true);
    const narrow: ConnectionAccessContext = {
      source: CODE_SOURCE,
      profile: connectionProfile({ cells: { self: ['sources:read'], others: [], except: [] } }),
    };
    expect(connectionToolPresent('get_page', narrow)).toBe(false);
  });
});

describe('connection skills', () => {
  it('takes the targets whose entry enables skills:read, never "*"', () => {
    expect(
      connectionSkillProjects({
        '*': { allow: ['skills:read'] },
        a: { allow: ['skills:read'] },
        b: { allow: ['pages:read'] },
        c: { allow: '*', deny: ['skills:read'] },
        d: { allow: ['skills:*'] },
      }),
    ).toEqual(['a', 'd']);
    expect(connectionSkillProjects(undefined)).toEqual([]);
  });
});
