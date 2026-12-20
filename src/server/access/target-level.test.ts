import { describe, it, expect } from 'vitest';
import { evaluateAccess, TOWARD_OTHERS, type AccessDecision, type AccessSource, type EvaluateAccessInput } from './evaluate.js';
import { judgeTarget, targetLevelCheck, type AccessTargetView } from './target-level.js';
import { turnCellFilter, type TurnModifierFacts } from './turn-modifiers.js';
import { OPERATION_CELLS } from '../operations/operation-cells.js';
import { capabilityModelOf, buildSubjectRegistry, HOST_SUBJECT_DECLARATIONS, SubjectRegistryError } from '../project-types/capabilities.js';
import { rowCells, type RowCells } from '../services/context-types/row.js';

/**
 * 2.2.8 (M77 `v11xnvt3` level 3, `3wkpfj2n`; M44 `tug9fzdn`, `py5ia7r4`;
 * criterion 2.7-08) — the target level: the target has the subject, the switch
 * a read from outside needs, and for a dispatch a value that accepts it.
 */

const NO_MODIFIERS: TurnModifierFacts = {
  effectivePlanMode: false,
  consultationTurn: false,
  workflowSubThread: false,
  workflowSubThreadNoTransagent: false,
  delegatedThread: false,
};

const SOURCE: AccessSource = {
  id: 'code-1',
  capabilities: capabilityModelOf(['sources', 'commands', 'briefs']),
  others: {
    'pages:read': 'open',
    'skills:read': 'pick',
    'consultations:dispatch': 'open',
    'threads:dispatch': 'open',
  },
  access: { spec: { allow: ['skills:read'] }, exposed: { allow: ['skills:read'] } },
};

const ROW: RowCells = rowCells({
  cells: { self: ['*:read'], others: ['*:read', 'consultations:dispatch', 'threads:dispatch'], except: [] },
});

/** Targets by id: a specification, an exposed specification, a code project, a project with only the every-type subjects. */
const TARGETS: Record<string, AccessTargetView> = {
  spec: { capabilities: capabilityModelOf(['pages', 'entities', 'plans', 'patches']) },
  exposed: { capabilities: capabilityModelOf(['pages', 'skill-exposure']) },
  code: { capabilities: capabilityModelOf(['sources', 'commands', 'briefs']) },
  bare: { capabilities: capabilityModelOf([]) },
};
const check = targetLevelCheck((id) => TARGETS[id] ?? null);

function call(over: Partial<EvaluateAccessInput>): AccessDecision {
  return evaluateAccess({
    source: SOURCE,
    toward: { kind: 'others', projectId: 'spec' },
    subject: 'pages',
    action: 'read',
    row: ROW,
    modifiers: turnCellFilter(NO_MODIFIERS, (name) => OPERATION_CELLS[name]),
    mode: 'call',
    targetCheck: check,
    ...over,
  });
}

function denied(d: AccessDecision) {
  if (d.pass) throw new Error('expected a refusal');
  return d;
}

describe('access level 3 — the target (M77 v11xnvt3)', () => {
  it('[section:v11xnvt3] [section:3wkpfj2n] 2.7-08: an enabled relation toward a target without the subject → ACCESS_DENIED level 3', () => {
    expect(call({}).pass).toBe(true);
    const d = denied(call({ toward: { kind: 'others', projectId: 'code' } }));
    expect(d.level).toBe(3);
    expect(d.refusal.code).toBe('ACCESS_DENIED');
    expect(d.refusal.details).toMatchObject({ level: 3, cell: 'pages:read', target: 'code' });
    expect(d.refusal.details.hint).toContain('pages');
    expect(d.refusal.details.hint).toContain('code');
  });

  it('[section:5vfx9tqw] skills:read toward a target without skill-exposure → level 3; with it the call passes', () => {
    const d = denied(call({ subject: 'skills', action: 'read' }));
    expect(d.level).toBe(3);
    expect(d.refusal.details).toMatchObject({ cell: 'skills:read', target: 'spec' });
    expect(d.refusal.details.hint).toContain('skill-exposure');
    expect(call({ subject: 'skills', action: 'read', toward: { kind: 'others', projectId: 'exposed' } }).pass).toBe(true);
  });

  it('[section:py5ia7r4] [section:tug9fzdn] consultations:dispatch toward a target with a consultation value passes; without one → level 3', () => {
    expect(call({ subject: 'consultations', action: 'dispatch' }).pass).toBe(true);
    const d = denied(call({ subject: 'consultations', action: 'dispatch', toward: { kind: 'others', projectId: 'bare' } }));
    expect(d.level).toBe(3);
    expect(d.refusal.details.hint).toContain('consultation');
  });

  it('[section:py5ia7r4] threads:dispatch needs a value of the delegation set at the target', () => {
    expect(call({ subject: 'threads', action: 'dispatch' }).pass).toBe(true);
    expect(
      judgeTarget(TARGETS.spec!, { target: 'spec', subject: 'threads', action: 'dispatch' }, { rows: [] }),
    ).toMatchObject({ pass: false });
  });

  it('[section:v11xnvt3] level 3 runs only in call mode, only toward another project; an unknown target is not a level', () => {
    expect(call({ toward: TOWARD_OTHERS, mode: 'presence' }).pass).toBe(true);
    expect(call({ toward: { kind: 'others', projectId: 'code-1' }, subject: 'sources' }).pass).toBe(true);
    expect(call({ toward: { kind: 'others', projectId: 'nowhere' } }).pass).toBe(true);
  });

  it('[section:v7127atc] an external-read requirement naming nothing declared stops the subject registry', () => {
    const broken = HOST_SUBJECT_DECLARATIONS.map((d) => (d.id === 'skills' ? { ...d, externalReadRequires: ['no-such-switch'] } : d));
    expect(() => buildSubjectRegistry(broken)).toThrow(SubjectRegistryError);
  });
});
