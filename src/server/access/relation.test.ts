import { describe, it, expect } from 'vitest';
import { evaluateAccess, relationAdmits, type AccessDecision, type AccessSource } from './evaluate.js';
import { effectiveCellMode, type AccessConfig, type AccessEntry } from '../config.js';
import type { CellAction, CellMode } from '../../shared/project-types.js';

/**
 * 2.2.8 (M77 `9ck78djl`, `q7663nq1`, `v11xnvt3`, `m5rt1n64`; criterion 2.7-07) —
 * level 2 of the access evaluation: the effective mode per target is the type
 * mode changed by the `"*"` entry; the concrete target's entry wins over it
 * (its `allow` enables a `pick` cell, its `deny` disables an `open` cell).
 */

/** Type modes: pages open (writes pick), releases pick, sources none. */
const OTHERS: Readonly<Record<string, CellMode>> = {
  'pages:*': 'open',
  'pages:write': 'pick',
  'releases:read': 'pick',
  'patches:write': 'pick',
  'consultations:dispatch': 'open',
};

function source(access?: AccessConfig): AccessSource {
  return {
    id: 'src',
    capabilities: new Set(['sources', 'pages', 'releases', 'projects', 'host']),
    others: OTHERS,
    access,
  };
}

/** Evaluate a call toward `target` over the levels of the relation only (no turn: no levels 4, 5). */
function call(access: AccessConfig | undefined, target: string, subject: string, action: CellAction): AccessDecision {
  return evaluateAccess({
    source: source(access),
    toward: { kind: 'others', projectId: target },
    subject,
    action,
    row: null,
    modifiers: null,
    mode: 'call',
  });
}

function levelOf(d: AccessDecision): number | 'pass' {
  return d.pass ? 'pass' : d.level;
}

describe('2.7-07 — the "*" entry, per-target deny and concrete allow (M77 q7663nq1)', () => {
  it('[section:q7663nq1] a "*" entry with an open cell in deny fails the operation toward a project with no entry of its own', () => {
    const access: AccessConfig = { '*': { deny: ['pages:read'] } };
    const d = call(access, 'p2', 'pages', 'read');
    expect(levelOf(d)).toBe(2);
    if (!d.pass) expect(d.refusal.details).toMatchObject({ level: 2, cell: 'pages:read', target: 'p2' });
    // Without the "*" entry the open cell passes.
    expect(levelOf(call(undefined, 'p2', 'pages', 'read'))).toBe('pass');
    // A wildcard in the "*" deny covers the cell too.
    expect(levelOf(call({ '*': { deny: ['pages:*'] } }, 'p2', 'pages', 'read'))).toBe(2);
    expect(levelOf(call({ '*': { deny: ['*:*'] } }, 'p2', 'consultations', 'dispatch'))).toBe(2);
    // A concrete entry that does not allow the cell does not restore it.
    expect(levelOf(call({ ...access, p2: { allow: ['releases:read'] } }, 'p2', 'pages', 'read'))).toBe(2);
  });

  it('[section:q7663nq1] a deny for one target removes the cell only for that target', () => {
    const access: AccessConfig = { p2: { deny: ['pages:read'] } };
    expect(levelOf(call(access, 'p2', 'pages', 'read'))).toBe(2);
    expect(levelOf(call(access, 'p3', 'pages', 'read'))).toBe('pass');
    // Other cells toward the same target are untouched.
    expect(levelOf(call(access, 'p2', 'consultations', 'dispatch'))).toBe('pass');
  });

  it('[section:q7663nq1] a concrete target\'s allow restores a cell that "*" turned into pick', () => {
    const star = { '*': { deny: ['pages:read'] } };
    const forms: AccessEntry['allow'][] = [['pages:read'], ['pages:*'], '*', { 'pages:read': ['chat'] }, { 'pages:read': '*' }];
    for (const allow of forms) {
      const access: AccessConfig = { ...star, p3: { allow } };
      expect(levelOf(call(access, 'p3', 'pages', 'read'))).toBe('pass');
      expect(levelOf(call(access, 'p2', 'pages', 'read'))).toBe(2);
    }
  });

  it('[section:q7663nq1] a "*" allow turns pick into open; a concrete deny then disables it for that target only', () => {
    const access: AccessConfig = { '*': { allow: ['releases:read'] }, p3: { deny: ['releases:read'] } };
    expect(effectiveCellMode(OTHERS, 'releases', 'read', access['*'])).toBe('open');
    expect(levelOf(call(access, 'p2', 'releases', 'read'))).toBe('pass');
    expect(levelOf(call(access, 'p3', 'releases', 'read'))).toBe(2);
    // The map form of the "*" allow works the same way (keys are cells).
    expect(levelOf(call({ '*': { allow: { 'releases:read': ['chat'] } } }, 'p2', 'releases', 'read'))).toBe('pass');
  });

  it('[section:m5rt1n64] a deny of a non-open cell changes nothing', () => {
    // "*" deny of a pick cell leaves it pick: a concrete allow still enables it, no entry still refuses.
    const star: AccessConfig = { '*': { deny: ['releases:read'] }, p2: { allow: ['releases:read'] } };
    expect(effectiveCellMode(OTHERS, 'releases', 'read', star['*'])).toBe('pick');
    expect(levelOf(call(star, 'p2', 'releases', 'read'))).toBe('pass');
    expect(levelOf(call(star, 'p3', 'releases', 'read'))).toBe(2);
    // A concrete deny of a pick cell does not take back its allow.
    const both: AccessConfig = { p2: { allow: ['releases:read'], deny: ['releases:read'] } };
    expect(levelOf(call(both, 'p2', 'releases', 'read'))).toBe('pass');
    // A deny of a cell that "*" already turned into pick does not touch the concrete allow.
    const restored: AccessConfig = { '*': { deny: ['pages:read'] }, p2: { allow: ['pages:read'], deny: ['pages:read'] } };
    expect(levelOf(call(restored, 'p2', 'pages', 'read'))).toBe('pass');
    // A deny of a none cell keeps it none.
    expect(effectiveCellMode(OTHERS, 'sources', 'read', { deny: ['sources:read'] })).toBe('none');
  });

  it('[section:9ck78djl] a none cell is never enabled — neither by "*" nor by a concrete allow', () => {
    const forms: AccessEntry['allow'][] = [['sources:read'], '*', { 'sources:read': '*' }, ['*:*']];
    for (const allow of forms) {
      const entry: AccessEntry = { allow };
      expect(effectiveCellMode(OTHERS, 'sources', 'read', entry)).toBe('none');
      const access: AccessConfig = { '*': entry, p2: entry };
      expect(relationAdmits(source(access), 'p2', 'sources', 'read')).toBe(false);
      expect(relationAdmits(source(access), 'p3', 'sources', 'read')).toBe(false);
      // The call stops already at level 1: the type mode is none.
      expect(levelOf(call(access, 'p2', 'sources', 'read'))).toBe(1);
    }
  });

  it('[section:9ck78djl] the most specific type mode is the starting point (pages:write is pick under pages:* open)', () => {
    // pages:write starts as pick: no entry refuses, a concrete allow enables, a "*" deny of pages:* does nothing to it.
    expect(levelOf(call(undefined, 'p2', 'pages', 'write'))).toBe(2);
    expect(levelOf(call({ p2: { allow: ['pages:write'] } }, 'p2', 'pages', 'write'))).toBe('pass');
    expect(effectiveCellMode(OTHERS, 'pages', 'write', { deny: ['pages:*'] })).toBe('pick');
    expect(effectiveCellMode(OTHERS, 'pages', 'read', { deny: ['pages:*'] })).toBe('pick');
  });
});
