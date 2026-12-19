import { describe, it, expect } from 'vitest';
import {
  activeTurnModifiers,
  turnCellFilter,
  turnModifierFacts,
  turnModifiersAdmitCell,
  turnModifierCuttingOperation,
  type ConcreteCell,
  type TurnModifierFacts,
} from './turn-modifiers.js';
import { OPERATION_CELLS } from '../operations/operation-cells.js';

/**
 * 2.2.8 (M44 `sf7rtxwi`, M77 `v11xnvt3`, brief §3.3) — the turn modifiers
 * narrow the turn's cells; a companion follows its dispatch through the
 * workflow sub-thread and the delegated thread, not through plan mode.
 */
const NONE: TurnModifierFacts = {
  effectivePlanMode: false,
  consultationTurn: false,
  workflowSubThread: false,
  delegatedThread: false,
};
const c = (cell: string): ConcreteCell => {
  const [przedmiot, dzialanie] = cell.split(':') as [string, ConcreteCell['dzialanie']];
  return { przedmiot, dzialanie };
};
const lookup = (name: string): ConcreteCell | undefined => OPERATION_CELLS[name];
const op = (name: string) => OPERATION_CELLS[name]!;

describe('turn modifiers (M44 sf7rtxwi)', () => {
  it('[section:sf7rtxwi] [section:317cwhlj] reads the facts from the turn data', () => {
    expect(turnModifierFacts({ effectivePlanMode: false })).toEqual(NONE);
    expect(
      turnModifierFacts({
        effectivePlanMode: true,
        entry: 'consultation',
        workflowStepPin: { runPath: 'r.json', node: 'n', path: 'n' },
        delegatedBy: 'ws/p/t1',
      }),
    ).toEqual({ effectivePlanMode: true, consultationTurn: true, workflowSubThread: true, delegatedThread: true });
    expect(turnModifierFacts({ effectivePlanMode: false, entry: 'dispatch', workflowStepPin: null, delegatedBy: null })).toEqual(NONE);
  });

  it('[section:v11xnvt3] with no modifier active nothing is narrowed', () => {
    expect(activeTurnModifiers(NONE)).toEqual([]);
    for (const cell of ['pages:write', 'threads:dispatch', 'remote-runs:dispatch', 'consultations:dispatch']) {
      expect(turnModifiersAdmitCell(NONE, c(cell)), cell).toBe(true);
    }
  });

  it('[section:sf7rtxwi] [section:f06qvcw2] plan mode keeps only *:read, plans:write, consultations:dispatch, threads:dispatch', () => {
    const f = { ...NONE, effectivePlanMode: true };
    expect(activeTurnModifiers(f)).toEqual(['plan-mode']);
    for (const cell of ['pages:read', 'remote-runs:read', 'plans:write', 'consultations:dispatch', 'threads:dispatch']) {
      expect(turnModifiersAdmitCell(f, c(cell)), cell).toBe(true);
    }
    for (const cell of ['pages:write', 'briefs:write', 'threads:write', 'remote-runs:dispatch', 'workflow:dispatch', 'commands:dispatch']) {
      expect(turnModifiersAdmitCell(f, c(cell)), cell).toBe(false);
    }
  });

  it('[section:sf7rtxwi] the consultation turn keeps *:read, plans:write, briefs:write and cuts consultations:dispatch', () => {
    const f = { ...NONE, consultationTurn: true };
    for (const cell of ['entities:read', 'plans:write', 'briefs:write']) {
      expect(turnModifiersAdmitCell(f, c(cell)), cell).toBe(true);
    }
    for (const cell of ['consultations:dispatch', 'threads:dispatch', 'pages:write']) {
      expect(turnModifiersAdmitCell(f, c(cell)), cell).toBe(false);
    }
    expect(turnModifierCuttingOperation(f, op('ask'), lookup)).toBe('consultation-turn');
  });

  it.each([['workflowSubThread', 'workflow-sub-thread'], ['delegatedThread', 'delegated-thread']] as const)(
    '[section:sf7rtxwi] the %s modifier subtracts the dispatch cells and keeps consultations:dispatch',
    (fact, id) => {
      const f = { ...NONE, [fact]: true };
      expect(activeTurnModifiers(f)).toEqual([id]);
      for (const cell of ['threads:dispatch', 'workflow:dispatch', 'workflow-runs:dispatch', 'remote-runs:dispatch']) {
        expect(turnModifiersAdmitCell(f, c(cell)), cell).toBe(false);
      }
      for (const cell of ['consultations:dispatch', 'commands:dispatch', 'pages:write', 'pages:read']) {
        expect(turnModifiersAdmitCell(f, c(cell)), cell).toBe(true);
      }
      expect(turnModifierCuttingOperation(f, op('ask'), lookup)).toBeNull();
      expect(turnModifierCuttingOperation(f, op('run_remote'), lookup)).toBe(id);
    },
  );

  it('[section:sf7rtxwi] modifiers compose and only narrow: a delegated thread in plan mode keeps the intersection', () => {
    const f = { ...NONE, effectivePlanMode: true, delegatedThread: true };
    expect(activeTurnModifiers(f)).toEqual(['plan-mode', 'delegated-thread']);
    expect(turnModifiersAdmitCell(f, c('threads:dispatch'))).toBe(false);
    expect(turnModifiersAdmitCell(f, c('consultations:dispatch'))).toBe(true);
    expect(turnModifiersAdmitCell(f, c('plans:write'))).toBe(true);
    expect(turnModifiersAdmitCell(f, c('pages:write'))).toBe(false);
  });

  it('[section:sf7rtxwi] companion rule: in plan mode run_remote goes and get_run stays', () => {
    const f = { ...NONE, effectivePlanMode: true };
    expect(turnModifierCuttingOperation(f, op('run_remote'), lookup)).toBe('plan-mode');
    expect(turnModifierCuttingOperation(f, op('get_run'), lookup)).toBeNull();
  });

  it.each([['workflowSubThread', 'workflow-sub-thread'], ['delegatedThread', 'delegated-thread']] as const)(
    '[section:sf7rtxwi] companion rule: in a %s the companion follows its cut dispatch',
    (fact, id) => {
      const f = { ...NONE, [fact]: true };
      expect(turnModifierCuttingOperation(f, op('get_run'), lookup)).toBe(id);
      expect(turnModifierCuttingOperation(f, op('list_plans'), lookup)).toBe(id);
      // A read that is not a companion stays.
      expect(turnModifierCuttingOperation(f, op('list_runs'), lookup)).toBeNull();
    },
  );

  it('[section:sf7rtxwi] the bound filter exposes the same answers for access evaluation and turn assembly', () => {
    const filter = turnCellFilter({ ...NONE, workflowSubThread: true }, lookup);
    expect(filter.active).toEqual(['workflow-sub-thread']);
    expect(filter.admitsCell(c('remote-runs:dispatch'))).toBe(false);
    expect(filter.admitsOperation(op('get_run'))).toBe(false);
    expect(filter.admitsOperation(op('ask'))).toBe(true);
    expect(filter.cuttingModifier(op('spawn_child_turn'))).toBe('workflow-sub-thread');
  });
});
