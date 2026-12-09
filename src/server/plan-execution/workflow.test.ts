import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { WorkflowRunFile, WorkflowStep } from '../../shared/workflow-runs.js';
import { HUMAN_DECISION_OPERATIONS } from '../operations/human-decision.js';
import { WORKFLOW_REGISTRY, workflowDeclarationProblems } from '../workflows/registry.js';
import { validateWorkflowResult } from '../workflows/role-results.js';
import type { WorkflowStartContext } from '../workflows/declaration.js';
import {
  PLAN_ALREADY_APPLIED,
  PLAN_CHANGED,
  PLAN_EXECUTION_WORKFLOW,
  PLAN_NOT_FOUND,
  planExecutionRunId,
  planExecutionSubject,
} from './workflow.js';
import { renderExecutorMessage, renderPlannerMessage, renderRoleTemplate } from './templates.js';
import { reportDecisions, reportOutOfScope, unplacedSections } from './results.js';

/**
 * M63 `## Workflow (L22)` — the declaration of `plan-execution`, its roles,
 * message templates, result schemas and stage validator.
 */
const PLAN = `---
type: plan
title: Rollout
created_at: 2026-12-01T00:00:00.000Z
created_by: user
---
<!-- anchor: aaaaaaaa -->
# Rollout

<!-- anchor: bbbbbbbb -->
## Intent

why

<!-- anchor: cccccccc -->
## M10 changes

<!-- anchor: dddddddd -->
### Section one

<!-- anchor: eeeeeeee -->
### Section two

<!-- anchor: ffffffff -->
## Verification
`;

let dir: string;
let ctx: WorkflowStartContext;

function writePlan(text: string, name = 'rollout.md'): void {
  fs.writeFileSync(path.join(dir, 'plans', name), text, 'utf-8');
}

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'plan-exec-'));
  fs.mkdirSync(path.join(dir, 'plans'), { recursive: true });
  writePlan(PLAN);
  const plansRoot = { id: 'plans', name: 'Plans', dir: 'plans', builtin: false, kind: 'plans' };
  ctx = {
    projectId: 'app',
    projectDir: dir,
    repoRoot: dir,
    roots: { byKind: (k: string) => (k === 'plans' ? [plansRoot] : []), list: () => [plansRoot] } as never,
    input: { kind: 'plan', projectId: 'app', path: 'rollout.md' },
  };
});

afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

const role = (name: string) => PLAN_EXECUTION_WORKFLOW.roles.find((r) => r.name === name)!;

function runFile(steps: WorkflowStep[] = []): WorkflowRunFile {
  return {
    $schemaVersion: 3,
    id: 'rollout',
    workflowProject: 'plan-execution',
    release: 'v1',
    releaseSha: 'b'.repeat(40),
    workflow: 'plan-execution',
    input: ctx.input,
    createdAt: '',
    createdBy: 'user',
    baseSha: 'abc',
    settings: {},
    done: false,
    reviewRound: 0,
    steps,
    waiting: null,
    decisions: [],
  };
}

function stage(id: string, sections: string[], over: Partial<WorkflowStep> = {}): WorkflowStep {
  return { id, title: `Stage ${id}`, fields: { goal: 'g', sections }, status: 'pending', round: 1, baseSha: null, result: null, findings: [], ...over };
}

describe('plan-execution workflow declaration (M63 L22)', () => {
  it('[section:9kptocpv] the declaration passes the L22 schema and is registered under plan-execution', () => {
    expect(workflowDeclarationProblems(PLAN_EXECUTION_WORKFLOW)).toEqual([]);
    expect(WORKFLOW_REGISTRY.get('plan-execution')).toBe(PLAN_EXECUTION_WORKFLOW);
    expect(PLAN_EXECUTION_WORKFLOW.workflow.commitRepository).toBe('spec');
    expect(planExecutionRunId({ kind: 'plan', projectId: 'app', path: 'rollout.md' })).toBe('rollout');
  });

  it('[ac:ac-watek-wykonawcy-ma-plan-path-planu-we] [ac:ac-watek-wykonawcy-ma-plan-mode-false] every role is a chat thread pinned to the input plan with plan mode off', () => {
    for (const r of PLAN_EXECUTION_WORKFLOW.roles) {
      expect(r.contextType).toBe('chat');
      expect(r.pinnedArtifact).toEqual({ pin: 'plan_path', value: 'input', planMode: false });
    }
    expect(PLAN_EXECUTION_WORKFLOW.roles.map((r) => [r.name, r.kind])).toEqual([
      ['planner', 'planning'],
      ['executor', 'writing'],
      ['reviewer', 'whole-assessing'],
    ]);
    expect(role('reviewer').verdicts).toEqual({ approve: 'next', changes: 'round' });
  });

  it('[ac:ac-szablon-wykonawcy-wymienia-z-nazwy-op] the executor template names every operation of the human-decision catalog', () => {
    const text = renderExecutorMessage({ ctx, file: runFile([stage('s1', ['cccccccc'])]), step: stage('s1', ['cccccccc']), instruction: null });
    for (const op of Object.keys(HUMAN_DECISION_OPERATIONS)) expect(text).toContain(`\`${op}\``);
    expect(text).toContain('`cccccccc`');
    expect(text).not.toContain('{{');
    expect(text).not.toContain('Uwagi do poprawienia');
  });

  it('[ac:ac-wykonawca-plan-execution-oddaje-w-out-3] [ac:ac-wykonawca-plan-execution-oddaje-w-out-4] [ac:ac-wykonawca-plan-execution-oddaje-w-out-5] the executor template hands a point changing `applied` of any plan, writing `.gitignore`/`config.json` or removing/moving the plan file back in `outOfScope`; no unconditional ban remains', () => {
    const text = renderExecutorMessage({ ctx, file: runFile([stage('s1', ['cccccccc'])]), step: stage('s1', ['cccccccc']), instruction: null });
    const rule = text.split('\n').find((l) => l.includes('wymagałby zmiany'));
    expect(rule).toBeDefined();
    expect(rule).toContain('`applied` któregoś planu');
    expect(rule).toContain('`.gitignore` albo `config.json`');
    expect(rule).toContain('usunięcia albo przeniesienia pliku planu');
    expect(rule).toContain('oddajesz w `outOfScope[]` zamiast go wykonać');
    expect(text).not.toContain('nie zmieniasz `applied`');
    expect(text).not.toContain('nie zapisujesz `.gitignore`');
    expect(text).not.toContain('nie usuwasz i nie przenosisz');
  });

  it('[ac:ac-wykonawca-poprawek-plan-execution-odd-2] [ac:ac-wykonawca-poprawek-plan-execution-odd-3] [ac:ac-wykonawca-poprawek-plan-execution-odd-4] the step of fixes after the review gets the same rule: such points go to `outOfScope`', () => {
    const fix = stage('fix-1', [], { title: 'Plan review fixes 1', findings: [{ from: 'reviewer', text: 'set applied on the old plan' }] });
    const text = renderExecutorMessage({ ctx, file: runFile([fix]), step: fix, instruction: null });
    expect(text).toContain('Uwagi do poprawienia');
    const rule = text.split('\n').find((l) => l.includes('wymagałby zmiany'));
    expect(rule).toContain('`applied` któregoś planu');
    expect(rule).toContain('`.gitignore` albo `config.json`');
    expect(rule).toContain('usunięcia albo przeniesienia pliku planu');
    expect(rule).toContain('oddajesz w `outOfScope[]` zamiast go wykonać');
    expect(text.split('\n').filter((l) => l.includes('wymagałby zmiany'))).toHaveLength(1);
    expect(text).not.toContain('nie zmieniasz `applied`');
    expect(text).not.toContain('nie zapisujesz `.gitignore`');
    expect(text).not.toContain('nie usuwasz i nie przenosisz');
    const instructed = renderExecutorMessage({ ctx, file: runFile([fix]), step: fix, instruction: 'x' });
    expect(instructed.split('\n').filter((l) => l.includes('wymagałby zmiany'))).toEqual([rule]);
  });

  it('the planner template carries the person\'s instruction and the sections still to divide', () => {
    const file = runFile([stage('s1', ['cccccccc'], { status: 'committed' }), stage('s2', ['ffffffff'])]);
    const plain = renderPlannerMessage({ ctx, file: runFile(), step: null, instruction: null });
    expect(plain).not.toContain('Instrukcja od człowieka');
    const again = renderPlannerMessage({ ctx, file, step: null, instruction: 'split by module' });
    expect(again).toContain('Instrukcja od człowieka: split by module');
    expect(again).toContain('`ffffffff`');
    expect(again).not.toContain('`cccccccc`');
    expect(renderRoleTemplate('a\n{{#x}}\nX={{x}}\n{{/x}}\nb', { x: '' })).toBe('a\nb');
  });

  it('[section:uhnmlduz] a valid division passes the stage validator', async () => {
    const result = {
      stages: [
        { id: 's1', title: 'M10', goal: 'M10 changed', sections: ['cccccccc'] },
        { id: 's2', title: 'Verify', goal: 'verified', sections: ['ffffffff'] },
      ],
      context: ['bbbbbbbb'],
    };
    const v = await validateWorkflowResult(PLAN_EXECUTION_WORKFLOW, role('planner'), result, ctx);
    expect(v).toMatchObject({ ok: true });
    if (v.ok) expect(v.accepted.steps?.map((s) => ('fields' in s ? s.fields : null))).toEqual([
      { goal: 'M10 changed', sections: ['cccccccc'] },
      { goal: 'verified', sections: ['ffffffff'] },
    ]);
  });

  it('[ac:ac-walidator-etapow-odrzuca-kotwice-spoz] an anchor outside the input plan is refused', async () => {
    const v = await validateWorkflowResult(PLAN_EXECUTION_WORKFLOW, role('planner'), {
      stages: [{ id: 's1', title: 'All', goal: 'g', sections: ['cccccccc', 'ffffffff', 'zzzzzzzz'] }],
      context: ['bbbbbbbb'],
    }, ctx);
    expect(v.ok).toBe(false);
    if (!v.ok) expect(v.problems.some((p) => p.path === 'result.stages[0].sections[2]' && p.message.includes('zzzzzzzz'))).toBe(true);
  });

  it('[ac:ac-walidator-etapow-odrzuca-sekcje-przyp] a section in two stages is refused', async () => {
    const v = await validateWorkflowResult(PLAN_EXECUTION_WORKFLOW, role('planner'), {
      stages: [
        { id: 's1', title: 'A', goal: 'g', sections: ['cccccccc'] },
        { id: 's2', title: 'B', goal: 'g', sections: ['dddddddd', 'ffffffff'] },
      ],
      context: ['bbbbbbbb'],
    }, ctx);
    expect(v.ok).toBe(false);
    if (!v.ok) expect(v.problems.some((p) => p.message.includes('subtrees of different stages must be disjoint'))).toBe(true);
  });

  it('[ac:ac-walidator-etapow-odrzuca-wynik-planer] a planner result without a stage is refused', async () => {
    const v = await validateWorkflowResult(PLAN_EXECUTION_WORKFLOW, role('planner'), { stages: [], context: ['aaaaaaaa'] }, ctx);
    expect(v.ok).toBe(false);
    if (!v.ok) expect(v.problems.some((p) => p.path === 'result.stages')).toBe(true);
  });

  it('a section in no stage and not in context[] is refused', async () => {
    const v = await validateWorkflowResult(PLAN_EXECUTION_WORKFLOW, role('planner'), {
      stages: [{ id: 's1', title: 'A', goal: 'g', sections: ['dddddddd'] }],
      context: ['bbbbbbbb'],
    }, ctx);
    expect(v.ok).toBe(false);
    if (!v.ok) {
      const msgs = v.problems.map((p) => p.message).join('\n');
      expect(msgs).toContain('"eeeeeeee"');
      expect(msgs).toContain('"ffffffff"');
    }
    expect(unplacedSections([], new Set())).toEqual([]);
  });

  it('the executor and reviewer results are checked against their schemas', async () => {
    expect((await validateWorkflowResult(PLAN_EXECUTION_WORKFLOW, role('executor'), { status: 'finished', decisions: [], outOfScope: [] }, ctx)).ok).toBe(true);
    const bad = await validateWorkflowResult(PLAN_EXECUTION_WORKFLOW, role('executor'), { status: 'finished', decisions: [{ at: 'x' }] }, ctx);
    expect(bad.ok).toBe(false);
    if (!bad.ok) expect(bad.problems.map((p) => p.path)).toEqual(expect.arrayContaining(['result.decisions[0].decision', 'result.outOfScope']));
    expect((await validateWorkflowResult(PLAN_EXECUTION_WORKFLOW, role('reviewer'), { verdict: 'approve', findings: [] }, ctx)).ok).toBe(true);
    expect((await validateWorkflowResult(PLAN_EXECUTION_WORKFLOW, role('reviewer'), { verdict: 'changes', findings: [] }, ctx)).ok).toBe(false);
  });

  it('a reviewer finding { axis, at, text } reaches the fix step with its place and axis', async () => {
    const v = await validateWorkflowResult(
      PLAN_EXECUTION_WORKFLOW,
      role('reviewer'),
      { verdict: 'changes', findings: [{ axis: 'coverage', at: 'pages/modules/m10-plans.md#cccccccc', text: 'the section is not covered' }] },
      ctx,
    );
    expect(v.ok).toBe(true);
    if (v.ok) {
      expect(v.accepted.findings).toEqual(['[coverage] pages/modules/m10-plans.md#cccccccc — the section is not covered']);
    }
  });

  it('[ac:ac-decyzja-wykonawcy-trafia-do-decisions] [ac:ac-punkt-outofscope-trafia-do-conflicts] decisions and points out of scope go to the report', () => {
    const steps = [
      stage('s1', ['cccccccc'], {
        status: 'committed',
        result: {
          status: 'finished',
          decisions: [{ at: 'cccccccc', decision: 'kept the name', why: 'no rename asked' }],
          outOfScope: [{ at: 'ffffffff', needs: 'release_create', detail: 'cut a release' }],
        },
      }),
    ];
    expect(reportDecisions(steps)).toEqual(['cccccccc: kept the name — no rename asked']);
    expect(reportOutOfScope(steps)).toEqual(['ffffffff: release_create — cut a release']);
    const close = PLAN_EXECUTION_WORKFLOW.closing.actions[0]!;
    expect(close.mode).toBe('once');
    expect(close.when(runFile(steps))).toBe(false);
    expect(close.when(runFile([stage('s1', ['cccccccc'], { status: 'committed', result: { status: 'finished', decisions: [], outOfScope: [] } })]))).toBe(true);
  });

  it('[ac:ac-nowy-przebieg-na-planie-z-applied-tru] [ac:ac-plan-spoza-biezacego-projektu-daje-40] the start refusals', async () => {
    const [notFound, applied] = PLAN_EXECUTION_WORKFLOW.startRefusals;
    expect([notFound!.code, notFound!.status, applied!.code, applied!.status]).toEqual([PLAN_NOT_FOUND, 404, PLAN_ALREADY_APPLIED, 409]);
    expect(await notFound!.check({ ...ctx, resume: false })).toBeNull();
    expect(await notFound!.check({ ...ctx, input: { ...ctx.input, projectId: 'other' }, resume: false })).toMatch(/not in the current project/);
    expect(await notFound!.check({ ...ctx, input: { ...ctx.input, path: 'missing.md' }, resume: false })).toMatch(/not in the current project/);
    expect(await applied!.check({ ...ctx, resume: false })).toBeNull();
    writePlan(PLAN.replace('created_by: user', 'created_by: user\napplied: true'));
    expect(await applied!.check({ ...ctx, resume: false })).toMatch(/already applied/);
    expect(await applied!.check({ ...ctx, resume: true })).toBeNull();
  });

  it('[ac:ac-kotwica-etapu-usunieta-z-planu-przed] a stage whose anchor left the plan holds plan-changed before it starts', async () => {
    const reason = PLAN_EXECUTION_WORKFLOW.waitingReasons.find((r) => r.reason === PLAN_CHANGED)!;
    expect(await reason.holdsBeforeStep!(ctx, runFile(), stage('s1', ['cccccccc']))).toBe(false);
    expect(await reason.holdsBeforeStep!(ctx, runFile(), stage('s2', ['gggggggg']))).toBe(true);
  });

  it('[ac:ac-odpowiedz-na-plan-changed-uruchamia-p] the answer to plan-changed re-runs the planner over the stages not committed', async () => {
    const reason = PLAN_EXECUTION_WORKFLOW.waitingReasons.find((r) => r.reason === PLAN_CHANGED)!;
    expect(reason.answerEffect).toBe('replan');
    const committed = [stage('s1', ['cccccccc'], { status: 'committed' })];
    const replanCtx = { ...ctx, replan: { committed } };
    // The committed stage's sections count as placed: only the rest is divided again.
    const ok = await validateWorkflowResult(PLAN_EXECUTION_WORKFLOW, role('planner'), {
      stages: [{ title: 'Verify', goal: 'verified', sections: ['ffffffff'] }],
      context: ['bbbbbbbb'],
    }, replanCtx);
    expect(ok.ok).toBe(true);
    // A new stage may not take a section of a committed one.
    const bad = await validateWorkflowResult(PLAN_EXECUTION_WORKFLOW, role('planner'), {
      stages: [{ title: 'Again', goal: 'g', sections: ['dddddddd', 'ffffffff'] }],
      context: ['bbbbbbbb'],
    }, replanCtx);
    expect(bad.ok).toBe(false);
    if (!bad.ok) expect(bad.problems.some((p) => p.message.includes('committed stage s1'))).toBe(true);
  });

  it('[ac:ac-wznowienie-przebiegu-planu-z-applied] a resume of a run whose plan is applied is not refused', async () => {
    writePlan(PLAN.replace('created_by: user', 'created_by: user\napplied: true'));
    for (const r of PLAN_EXECUTION_WORKFLOW.startRefusals) expect(await r.check({ ...ctx, resume: true })).toBeNull();
  });

  it('[ac:ac-po-approve-przy-pustych-outofscope-pe] [ac:ac-approve-z-niepustymi-outofscope-koncz] the closing action marks the input plan applied, header only', async () => {
    const close = PLAN_EXECUTION_WORKFLOW.closing.actions[0]!;
    expect(close.name).toBe('mark-plan-applied');
    const file = runFile([stage('s1', ['cccccccc'], { status: 'committed', result: { status: 'finished', decisions: [], outOfScope: [] } })]);
    expect(PLAN_EXECUTION_WORKFLOW.closing.done(file)).toBe(true);
    expect(await close.run(ctx, file)).toEqual({ ok: true });
    const after = fs.readFileSync(path.join(dir, 'plans', 'rollout.md'), 'utf-8');
    expect(after).toMatch(/\napplied: true\n/);
    expect(after.slice(after.indexOf('<!-- anchor: aaaaaaaa -->'))).toBe(PLAN.slice(PLAN.indexOf('<!-- anchor: aaaaaaaa -->')));
  });

  it('the posture enforces only the two local write boundaries: releases root and the input plan applied', () => {
    expect(PLAN_EXECUTION_WORKFLOW.posture.map((r) => r.description)).toEqual([
      'Zmiana w korzeniu rodzaju `releases` po dowolnej roli daje `unclear-state`.',
      'Zmiana `applied` planu wejścia po dowolnej roli daje `unclear-state`.',
    ]);
  });

  it('[section:kxc054ww] [section:bvz0j1vx] the step run reads the template settings review and maxRounds, never project settings; no capability is required', () => {
    const s = PLAN_EXECUTION_WORKFLOW.stepRun;
    expect(s.wholeAssessment).toEqual({ role: 'reviewer', disabledBy: 'review' });
    expect(s.maxRoundsKey).toBe('maxRounds');
    expect(PLAN_EXECUTION_WORKFLOW.settingsFields).toEqual([]);
    expect(PLAN_EXECUTION_WORKFLOW.runSettings).toEqual({
      review: { type: 'boolean', default: true },
      maxRounds: { type: 'integer', default: 2, minimum: 1, maximum: 10 },
    });
    expect(PLAN_EXECUTION_WORKFLOW.requires ?? []).toEqual([]);
  });

  it('[ac:ac-przy-planexecution-review-false-petla] the plan is marked applied after a finish with no outOfScope point, not on a clean review', () => {
    const close = PLAN_EXECUTION_WORKFLOW.closing.actions[0]!;
    // no review step at all (the setting `review: false` of the run): done, and the action holds
    const clean = runFile([stage('s1', ['cccccccc'], { status: 'committed', result: { status: 'finished', decisions: [], outOfScope: [] } })]);
    expect(PLAN_EXECUTION_WORKFLOW.closing.done(clean)).toBe(true);
    expect(close.when(clean)).toBe(true);
    // done with a point out of scope: the action does not hold
    const withPoint = runFile([
      stage('s1', ['cccccccc'], {
        status: 'committed',
        result: { status: 'finished', decisions: [], outOfScope: [{ at: 'cccccccc', needs: 'release_create', detail: 'cut a release' }] },
      }),
    ]);
    expect(PLAN_EXECUTION_WORKFLOW.closing.done(withPoint)).toBe(true);
    expect(close.when(withPoint)).toBe(false);
  });

  it('[section:6pm8gnla] 2.1.121: the commit scope declares no `Ścieżki` and no `Brudny zakres przy starcie` — the engine computes what a stage commits', () => {
    expect('paths' in PLAN_EXECUTION_WORKFLOW.commitScope).toBe(false);
    expect('dirtyAtStart' in PLAN_EXECUTION_WORKFLOW.commitScope).toBe(false);
    expect(workflowDeclarationProblems(PLAN_EXECUTION_WORKFLOW)).toEqual([]);
  });

  it('[section:6pm8gnla] the subject is the stage title, and Plan review fixes <n> for a step of fixes', () => {
    const file = runFile([stage('s1', ['cccccccc'], { title: 'M10 plans' })]);
    expect(planExecutionSubject(file, 's1')).toBe('M10 plans');
    expect(planExecutionSubject(file, 'fix-2')).toBe('Plan review fixes 2');
  });
});
