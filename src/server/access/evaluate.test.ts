import { describe, it, expect } from 'vitest';
import {
  companionPresent,
  evaluateAccess,
  evaluateOperationCall,
  relationAdmits,
  targetParamDeclared,
  toolPresent,
  turnCellsToward,
  TOWARD_OTHERS,
  TOWARD_SELF,
  type AccessDecision,
  type AccessSource,
  type AccessTurnContext,
  type EvaluateAccessInput,
} from './evaluate.js';
import { turnCellFilter, type ConcreteCell, type TurnModifierFacts } from './turn-modifiers.js';
import { OPERATION_CELLS } from '../operations/operation-cells.js';
import { rowCells, type RowCells } from '../services/context-types/row.js';
import { CHAT_ROW } from '../services/context-types/rows/chat.js';

/**
 * 2.2.8 (M77 `sk51nzdg`, `v11xnvt3`, `n9aokqj2`, `3wkpfj2n`, brief §2.4) — one
 * access evaluation over five levels, presence vs call.
 */

const NO_MODIFIERS: TurnModifierFacts = {
  effectivePlanMode: false,
  consultationTurn: false,
  workflowSubThread: false,
  workflowSubThreadNoTransagent: false,
  delegatedThread: false,
};
const lookup = (name: string): ConcreteCell | undefined => OPERATION_CELLS[name];
const filter = (facts: Partial<TurnModifierFacts> = {}) => turnCellFilter({ ...NO_MODIFIERS, ...facts }, lookup);

/** A code project: sources/commands/briefs, every-type subjects; releases and patches `pick`, pages `open`. */
const CODE: AccessSource = {
  id: 'code-1',
  capabilities: new Set([
    'sources',
    'commands',
    'briefs',
    'releases',
    'skills',
    'workflow-runs',
    'threads',
    'consultations',
    'projects',
    'remote-runs',
    'shadows',
    'host',
  ]),
  others: {
    'releases:read': 'pick',
    'patches:write': 'pick',
    'pages:read': 'open',
    'consultations:dispatch': 'open',
    'skills:read': 'pick',
  },
};

const ROW: RowCells = rowCells({
  cells: {
    self: ['*:read', 'briefs:write', 'patches:write'],
    others: ['*:read', 'patches:write', 'consultations:dispatch'],
    except: [{ operation: 'get_patch', reason: 'not in this thread' }],
  },
});

function input(over: Partial<EvaluateAccessInput>): EvaluateAccessInput {
  return {
    source: CODE,
    toward: TOWARD_SELF,
    subject: 'sources',
    action: 'read',
    row: ROW,
    modifiers: filter(),
    mode: 'call',
    ...over,
  };
}

function denied(d: AccessDecision) {
  if (d.pass) throw new Error('expected a refusal');
  return d;
}

describe('evaluateAccess (M77 v11xnvt3)', () => {
  it('[section:v11xnvt3] [section:3wkpfj2n] 2.7-06: a pick cell with no entry for the target → ACCESS_DENIED level 2 with cell, target and card hint', () => {
    const d = denied(
      evaluateAccess(input({ toward: { kind: 'others', projectId: 'spec-a' }, subject: 'releases', action: 'read' })),
    );
    expect(d.level).toBe(2);
    expect(d.refusal.code).toBe('ACCESS_DENIED');
    expect(d.refusal.details).toMatchObject({ level: 2, cell: 'releases:read', target: 'spec-a' });
    expect(d.refusal.details.hint).toContain('#spec-projects');
    expect(d.refusal.details.hint).toContain('spec-a');
  });

  it('[section:q7663nq1] an allow entry for the target turns the pick cell on (the next call passes)', () => {
    const source = { ...CODE, access: { 'spec-a': { allow: ['releases:read'] } } };
    expect(
      evaluateAccess(input({ source, toward: { kind: 'others', projectId: 'spec-a' }, subject: 'releases', action: 'read' }))
        .pass,
    ).toBe(true);
    // Another target still has no entry.
    expect(
      denied(evaluateAccess(input({ source, toward: { kind: 'others', projectId: 'spec-b' }, subject: 'releases', action: 'read' })))
        .level,
    ).toBe(2);
  });

  it('[section:n9aokqj2] presence mode evaluates levels 1, 4, 5 only: the relation does not change it', () => {
    expect(evaluateAccess(input({ toward: TOWARD_OTHERS, subject: 'releases', action: 'read', mode: 'presence' })).pass).toBe(
      true,
    );
  });

  it('[section:9ck78djl] level 1: a none cell never applies toward others; at home the project must have the subject', () => {
    const others = denied(
      evaluateAccess(input({ toward: { kind: 'others', projectId: 'p2' }, subject: 'sources', action: 'read' })),
    );
    expect(others.level).toBe(1);
    expect(others.refusal.details.target).toBe('p2');
    const home = denied(evaluateAccess(input({ subject: 'pages', action: 'read' })));
    expect(home.level).toBe(1);
    expect(home.refusal.details.target).toBeNull();
    // A relation cannot switch a none cell on.
    const source = { ...CODE, access: { p2: { allow: ['sources:read'] } } };
    expect(
      denied(evaluateAccess(input({ source, toward: { kind: 'others', projectId: 'p2' }, subject: 'sources', action: 'read' })))
        .level,
    ).toBe(1);
  });

  it('[section:q7663nq1] 2.7-07: open cells — per-target deny, "*" deny, concrete allow restores', () => {
    const open = (source: AccessSource, target: string) =>
      evaluateAccess(input({ source, toward: { kind: 'others', projectId: target }, subject: 'pages', action: 'read' }));
    expect(open(CODE, 'p2').pass).toBe(true);
    const perTarget = { ...CODE, access: { p2: { deny: ['pages:read'] } } };
    expect(denied(open(perTarget, 'p2')).level).toBe(2);
    expect(open(perTarget, 'p3').pass).toBe(true);
    const star = { ...CODE, access: { '*': { deny: ['pages:*'] }, p3: { allow: ['pages:read'] } } };
    expect(denied(open(star, 'p2')).level).toBe(2);
    expect(open(star, 'p3').pass).toBe(true);
    expect(relationAdmits(star, 'p3', 'pages', 'read')).toBe(true);
  });

  it('[section:v11xnvt3] level 3 is a hook: a refusing target gives level 3', () => {
    const source = { ...CODE, access: { p2: { allow: ['releases:read'] } } };
    const d = denied(
      evaluateAccess(
        input({
          source,
          toward: { kind: 'others', projectId: 'p2' },
          subject: 'releases',
          action: 'read',
          targetCheck: () => ({ pass: false }),
        }),
      ),
    );
    expect(d.level).toBe(3);
    expect(d.refusal.details).toMatchObject({ cell: 'releases:read', target: 'p2' });
  });

  it('[section:v11xnvt3] level 4: the row others/self cells and except', () => {
    const source = { ...CODE, access: { p2: { allow: ['skills:read'] } } };
    const noConsult: RowCells = { ...ROW, others: ['skills:read'] };
    expect(
      denied(
        evaluateAccess(
          input({ row: noConsult, toward: { kind: 'others', projectId: 'p2' }, subject: 'consultations', action: 'dispatch' }),
        ),
      ).level,
    ).toBe(4);
    expect(
      evaluateAccess(input({ source, row: noConsult, toward: { kind: 'others', projectId: 'p2' }, subject: 'skills', action: 'read' }))
        .pass,
    ).toBe(true);
    expect(denied(evaluateAccess(input({ subject: 'sources', action: 'write' }))).level).toBe(4);
    const exc = denied(evaluateAccess(input({ subject: 'briefs', action: 'read', operation: 'get_patch' })));
    expect(exc.level).toBe(4);
    expect(exc.refusal.details.hint).toContain('not in this thread');
  });

  it('[section:v11xnvt3] level 5: plan mode cuts a write at home', () => {
    const d = denied(evaluateAccess(input({ subject: 'briefs', action: 'write', modifiers: filter({ effectivePlanMode: true }) })));
    expect(d.level).toBe(5);
    expect(evaluateAccess(input({ subject: 'briefs', action: 'write' })).pass).toBe(true);
  });

  it('[section:7egx3m6g] workspace subjects ignore the relation; host counts levels 4 and 5 only', () => {
    expect(
      evaluateAccess(input({ toward: { kind: 'others', projectId: 'p2' }, subject: 'projects', action: 'read' })).pass,
    ).toBe(true);
    const bare: AccessSource = { id: 'x', capabilities: new Set(), others: {} };
    expect(evaluateAccess(input({ source: bare, subject: 'host', action: 'read' })).pass).toBe(true);
    expect(denied(evaluateAccess(input({ source: bare, subject: 'host', action: 'write' }))).level).toBe(4);
  });

  it('a target equal to the source id is the project itself', () => {
    expect(
      evaluateAccess(input({ toward: { kind: 'others', projectId: 'code-1' }, subject: 'sources', action: 'read' })).pass,
    ).toBe(true);
  });
});

describe('presence and call over operation records (M77 n9aokqj2)', () => {
  const ctx = (over: Partial<AccessTurnContext> = {}): AccessTurnContext => ({
    source: CODE,
    row: ROW,
    modifiers: filter(),
    ...over,
  });

  it('[section:n9aokqj2] a tool whose only target is another project is present by its target cell, independent of the relation', () => {
    expect(toolPresent('create_patch', ctx())).toBe(true);
    const element = OPERATION_CELLS.create_patch!.cele[0]!;
    expect(targetParamDeclared('create_patch', element, ctx())).toBe(true);
    const narrow: RowCells = { ...ROW, self: ['*:read'], others: ['*:read'] };
    expect(toolPresent('create_patch', ctx({ row: narrow }))).toBe(false);
    expect(targetParamDeclared('create_patch', element, ctx({ row: narrow }))).toBe(false);
  });

  it('[section:n9aokqj2] a call evaluates each target parameter over levels 1–5', () => {
    const d = denied(evaluateOperationCall('create_patch', { specProject: 'spec-a' }, ctx()));
    expect(d.level).toBe(2);
    expect(d.refusal.details).toMatchObject({ cell: 'patches:write', target: 'spec-a' });
    const connected = ctx({ source: { ...CODE, access: { 'spec-a': { allow: ['patches:write'] } } } });
    expect(evaluateOperationCall('create_patch', { specProject: 'spec-a' }, connected).pass).toBe(true);
    // A dotted parameter.
    expect(denied(evaluateOperationCall('create_brief', { origin: { spec: 'spec-a' } }, ctx())).level).toBe(2);
    // Without a target value the call acts at home: a code project has no patches.
    expect(denied(evaluateOperationCall('create_patch', {}, ctx())).level).toBe(1);
  });

  it('[section:n9aokqj2] an operation acting at home needs its own cell even when a target parameter is named', () => {
    const noBriefs: RowCells = { ...ROW, self: ['*:read'], others: ['*:read'] };
    const source = { ...CODE, access: { 'spec-a': { allow: ['releases:read'] } } };
    // Present only through its own cell: origin.spec passing does not bring the tool in.
    expect(toolPresent('create_brief', ctx({ source, row: noBriefs }))).toBe(false);
    const d = denied(evaluateOperationCall('create_brief', { origin: { spec: 'spec-a' } }, ctx({ source, row: noBriefs })));
    expect(d.level).toBe(4);
    expect(d.refusal.details).toMatchObject({ cell: 'briefs:write', target: null });
    // With briefs:write in the row both the own cell and the target pass.
    expect(toolPresent('create_brief', ctx({ source }))).toBe(true);
    expect(evaluateOperationCall('create_brief', { origin: { spec: 'spec-a' } }, ctx({ source })).pass).toBe(true);
    // Plan mode cuts the own cell of a call naming a target.
    expect(
      denied(
        evaluateOperationCall('create_brief', { origin: { spec: 'spec-a' } }, ctx({ source, modifiers: filter({ effectivePlanMode: true }) })),
      ).level,
    ).toBe(5);
  });

  it('[section:n9aokqj2] without a home address, only a target carrying the own cell brings the tool in — an input read elsewhere does not', () => {
    // A project without `briefs`: update_brief / create_brief have no home address.
    const caps = new Set(CODE.capabilities);
    caps.delete('briefs');
    const source: AccessSource = { ...CODE, capabilities: caps, access: { 'spec-a': { allow: ['releases:read'] } } };
    // origin.spec (releases:read toward others) passes, yet it is an input, not the operation's cell.
    expect(targetParamDeclared('update_brief', OPERATION_CELLS.update_brief!.cele[0]!, ctx({ source }))).toBe(true);
    expect(toolPresent('update_brief', ctx({ source }))).toBe(false);
    expect(toolPresent('create_brief', ctx({ source }))).toBe(false);
    // A call naming origin.spec is judged on its own cell: refused at level 1.
    expect(denied(evaluateOperationCall('create_brief', { origin: { spec: 'spec-a' } }, ctx({ source }))).level).toBe(1);
    // create_patch acts IN its target: still present without `patches`.
    expect(toolPresent('create_patch', ctx({ source }))).toBe(true);
  });

  it('an operation without a cell record fails closed', () => {
    expect(toolPresent('no_such_operation', ctx())).toBe(false);
    expect(() => evaluateOperationCall('no_such_operation', {}, ctx())).toThrow(/no cell record/);
  });

  it('[section:n9aokqj2] a companion is present when its own cell passes 1, 4, 5 and its dispatch passes 1 and 4', () => {
    const withRuns: RowCells = { ...ROW, self: [...ROW.self, 'remote-runs:dispatch'] };
    expect(companionPresent('get_run', ctx({ row: withRuns }))).toBe(true);
    expect(toolPresent('get_run', ctx({ row: withRuns }))).toBe(true);
    // In plan mode run_remote goes, get_run stays (the dispatch is judged on levels 1 and 4 only).
    expect(toolPresent('run_remote', ctx({ row: withRuns, modifiers: filter({ effectivePlanMode: true }) }))).toBe(false);
    expect(toolPresent('get_run', ctx({ row: withRuns, modifiers: filter({ effectivePlanMode: true }) }))).toBe(true);
    // Without the dispatch in the row, the companion goes too.
    expect(companionPresent('get_run', ctx())).toBe(false);
    // A delegated thread removes the dispatch and the companion with it.
    expect(toolPresent('get_run', ctx({ row: withRuns, modifiers: filter({ delegatedThread: true }) }))).toBe(false);
    expect(companionPresent('list_runs', ctx({ row: withRuns }))).toBe(false);
  });

  it('[section:n9aokqj2] the chat row keeps its except operations out', () => {
    const chat = rowCells(CHAT_ROW);
    const spec: AccessSource = { ...CODE, capabilities: new Set([...CODE.capabilities, 'patches', 'pages']) };
    expect(toolPresent('get_patch', { source: spec, row: chat, modifiers: filter() })).toBe(false);
    expect(toolPresent('list_patches', { source: spec, row: chat, modifiers: filter() })).toBe(true);
  });
});

describe('turnCellsToward — the turn\'s cells toward one project (M31 `2y6f9py8`, brief §5.3)', () => {
  const turn = (over: Partial<AccessTurnContext> = {}) => ({ source: CODE, row: ROW, modifiers: filter(), ...over });

  it('[section:2y6f9py8] lists the cells passing levels 1, 2, 4 and 5 toward the project: open cells without a relation entry', () => {
    expect(turnCellsToward('spec-a', turn())).toEqual(['pages:read', 'consultations:dispatch']);
  });

  it('[section:v11xnvt3] level 2: an allow entry turns a pick cell on, a deny entry turns open cells off', () => {
    const source: AccessSource = {
      ...CODE,
      access: { 'spec-a': { allow: ['releases:read'], deny: ['pages:read', 'consultations:dispatch'] } },
    };
    expect(turnCellsToward('spec-a', turn({ source }))).toEqual(['releases:read']);
    // Another target keeps the type's open cells.
    expect(turnCellsToward('spec-b', turn({ source }))).toEqual(['pages:read', 'consultations:dispatch']);
  });

  it('[section:9ck78djl] every cell toward others in mode none: no connection, an empty list', () => {
    expect(turnCellsToward('spec-a', turn({ source: { ...CODE, others: {} } }))).toEqual([]);
    // A relation cannot switch on a `none` cell.
    expect(
      turnCellsToward('spec-a', turn({ source: { ...CODE, others: {}, access: { 'spec-a': { allow: '*' } } } })),
    ).toEqual([]);
  });

  it('[section:v11xnvt3] levels 4 and 5 narrow: a cell outside the row\'s others and a dispatch a modifier cuts are left out', () => {
    const row: RowCells = { ...ROW, others: ['pages:read'] };
    expect(turnCellsToward('spec-a', turn({ row }))).toEqual(['pages:read']);
    // The delegated-thread modifier subtracts the dispatch cells (threads / workflow / workflow-runs /
    // remote-runs:dispatch, M44 `sf7rtxwi`); a consultation is not one of them and stays.
    const dispatching = turn({
      source: { ...CODE, others: { ...CODE.others, 'threads:dispatch': 'open' } },
      row: { ...ROW, others: [...ROW.others, 'threads:dispatch'] },
    });
    expect(turnCellsToward('spec-a', dispatching)).toContain('threads:dispatch');
    const delegated = turnCellsToward('spec-a', { ...dispatching, modifiers: filter({ delegatedThread: true }) });
    expect(delegated).not.toContain('threads:dispatch');
    expect(delegated).toContain('consultations:dispatch');
  });

  it('the project itself: its own cells at home (levels 1, 4, 5), no workspace or host subject', () => {
    const own = turnCellsToward('code-1', turn());
    expect(own).toContain('sources:read');
    expect(own).toContain('briefs:write');
    expect(own).not.toContain('pages:read');
    expect(own.some((c) => c.startsWith('projects:') || c.startsWith('host:'))).toBe(false);
  });
});
