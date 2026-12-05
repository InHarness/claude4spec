import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { WORKFLOW_REGISTRY, workflowDeclarationProblems } from '../workflows/registry.js';
import { validateWorkflowResult } from '../workflows/role-results.js';
import { nextWorkflowRunId } from '../workflows/start.js';
import type { WorkflowRole, WorkflowStartContext } from '../workflows/declaration.js';
import type { WorkflowRunFile, WorkflowStep } from '../../shared/workflow-runs.js';
import { registerBriefImplementationSpec, unregisterBriefImplementationSpec, type BriefImplementationSpec } from './brief-spec.js';
import {
  BRIEF_IMPLEMENTATION_WORKFLOW,
  SPEC_PROJECT_NOT_CONFIRMED,
  briefGateLevels,
  briefImplementationRunId,
  briefImplementationSubject,
  fileBuilderDeviations,
} from './workflow.js';
import { PACKET_KB } from './plan-validator.js';

const DIR = '/tmp/brief-implementation-workflow-test';

const ctx = {
  projectId: 'code',
  projectDir: DIR,
  roots: { byKind: () => [], list: () => [] },
  repoRoot: DIR,
  input: { kind: 'brief', projectId: 'spec', path: '2-1-114-to-2-1-115.md' },
} as unknown as WorkflowStartContext;

const role = (name: string): WorkflowRole => BRIEF_IMPLEMENTATION_WORKFLOW.roles.find((r) => r.name === name)!;

interface FakeSpec extends BriefImplementationSpec {
  patches: Array<{ kind: string; desc: string; body: string }>;
  marked: number;
  failPatchAt: number | null;
  notConfirmed: boolean;
  /** The `toRelease` each plan read was asked at. */
  readAt: Array<string | null>;
}

function fakeSpec(): FakeSpec {
  const spec: FakeSpec = {
    patches: [],
    marked: 0,
    failPatchAt: null,
    notConfirmed: false,
    readAt: [],
    readBrief: async () => {
      if (spec.notConfirmed) throw Object.assign(new Error('spec project not confirmed'), { code: SPEC_PROJECT_NOT_CONFIRMED });
      return { fromRelease: '2.1.114', toRelease: '2.1.115', implemented: false };
    },
    planReads: (ref) => {
      spec.readAt.push(ref.toRelease);
      return {
        page: async (key) =>
          key === 'pages/modules/m65.md'
            ? { sections: [{ anchor: 'aaaaaaaa', size: 100 }, { anchor: 'bbbbbbbb', size: PACKET_KB * 1024 * 3 }] }
            : null,
        // `refused` exists, but its payload upgrade was refused (the presence row's `rejected`).
        entities: async (_type, slugs) =>
          new Map<string, number | { rejected: string }>(
            slugs.filter((s) => s !== 'missing').map((s) => [s, s === 'refused' ? { rejected: 'no upgrade step from v3' } : 10]),
          ),
      };
    },
    createPatch: async (_ref, input) => {
      if (spec.failPatchAt !== null && spec.patches.length === spec.failPatchAt) throw new Error('spec project unavailable');
      spec.patches.push(input);
      return { path: `patch-${spec.patches.length}.md` };
    },
    markBriefImplemented: async () => {
      spec.marked += 1;
    },
  };
  return spec;
}

function plan(over: Record<string, unknown> = {}) {
  return {
    waves: [
      {
        id: 'w1',
        title: 'Engine',
        units: [
          {
            id: 'u1',
            title: 'Declare the workflow',
            goal: 'the workflow is declared',
            dependsOn: [],
            read: [{ kind: 'page', path: 'pages/modules/m65.md', sections: ['#aaaaaaaa'] }],
            portions: [{ id: 'p1', scope: 'the declaration' }],
            ...over,
          },
        ],
      },
      {
        id: 'w2',
        title: 'Surface',
        units: [
          {
            id: 'u2',
            title: 'Run it',
            goal: 'it runs',
            dependsOn: ['u1'],
            read: [{ kind: 'entity', type: 'ac', slugs: ['ac-one'] }],
            portions: [{ id: 'p1', scope: 'the run' }],
          },
        ],
      },
    ],
  };
}

function step(over: Partial<WorkflowStep> = {}): WorkflowStep {
  return { id: 'u1', title: 'Declare the workflow', fields: { deviations: [] }, status: 'assessing', round: 1, baseSha: 'abc', result: null, findings: [], ...over };
}

function runFile(steps: WorkflowStep[]): WorkflowRunFile {
  return {
    $schemaVersion: 1,
    id: '2-1-114-to-2-1-115',
    workflow: 'brief-implementation',
    input: ctx.input,
    createdAt: '',
    createdBy: 'user',
    baseSha: 'abc',
    settings: {},
    done: false,
    reviewRound: 0,
    steps: [{ id: 'w1', title: 'Engine', fields: {}, steps }],
    waiting: null,
    decisions: [],
  };
}

let spec: FakeSpec;
beforeEach(() => {
  spec = fakeSpec();
  registerBriefImplementationSpec(DIR, spec);
});
afterEach(() => unregisterBriefImplementationSpec(DIR));

describe('the workflow brief-implementation (M65 kr027fcn)', () => {
  it('[section:zz8f1kjj] is in the engine registry with no problem: a brief input, the code repository', () => {
    expect(workflowDeclarationProblems(BRIEF_IMPLEMENTATION_WORKFLOW)).toEqual([]);
    expect(WORKFLOW_REGISTRY.get('brief-implementation')).toBe(BRIEF_IMPLEMENTATION_WORKFLOW);
    expect(BRIEF_IMPLEMENTATION_WORKFLOW.workflow.commitRepository).toBe('code');
    expect(BRIEF_IMPLEMENTATION_WORKFLOW.workflow.input.kind).toBe('brief');
  });

  it('[ac:ac-przebieg-brief-implementation-briefu] [ac:ac-start-brief-implementation-z-new-dla] the run id is the brief file name; --new adds -2', () => {
    expect(briefImplementationRunId(ctx.input)).toBe('2-1-114-to-2-1-115');
    expect(nextWorkflowRunId('2-1-114-to-2-1-115', ['2-1-114-to-2-1-115'], true)).toBe('2-1-114-to-2-1-115-2');
    expect(nextWorkflowRunId('2-1-114-to-2-1-115', ['2-1-114-to-2-1-115'], false)).toBe('2-1-114-to-2-1-115');
  });

  it('[section:y25ecgwj] four roles: planner, builder with get_run_diff, verifier and reviewer as step assessments', () => {
    const rows = BRIEF_IMPLEMENTATION_WORKFLOW.roles.map((r) => [r.name, r.kind, r.contextType, r.roleTools, r.verdicts]);
    expect(rows).toEqual([
      ['planner', 'planning', 'brief_implementation', [], null],
      ['builder', 'writing', 'brief_implementation', ['get_run_diff'], null],
      ['verifier', 'step-assessing', 'brief_implementation', [], { covered: 'next', gaps: 'round' }],
      ['reviewer', 'step-assessing', 'brief_implementation', [], { approve: 'next', changes: 'round' }],
    ]);
    for (const r of BRIEF_IMPLEMENTATION_WORKFLOW.roles) {
      expect(r.instructions).toEqual({ kind: 'skill', slug: 'brief-implementation', mode: `modes/${r.name}.md` });
      expect(r.resultSchema.snippet).toBe(`wynik-roli-brief-implementation-${r.name}`);
    }
  });

  it('[section:q3lmevyu] the step run takes its keys from implementation.*', () => {
    const s = BRIEF_IMPLEMENTATION_WORKFLOW.stepRun;
    expect([s.checksKey, s.maxRoundsKey, s.gatesKey]).toEqual(['implementation.checks', 'implementation.maxRounds', 'implementation.gates']);
    expect(s.stepAssessments).toEqual([{ role: 'verifier' }, { role: 'reviewer', disabledBy: 'implementation.review' }]);
    expect(s.wholeAssessment).toBeNull();
  });

  it('[section:8chskqxk] the implementation.* keys are the declaration settings fields, with their defaults and rules', async () => {
    const fields = new Map(BRIEF_IMPLEMENTATION_WORKFLOW.settingsFields.map((f) => [f.key, f]));
    expect([...fields.keys()].sort()).toEqual(['implementation.checks', 'implementation.gates', 'implementation.maxRounds', 'implementation.review']);
    expect(fields.get('implementation.gates')!.default).toBe('none');
    expect(fields.get('implementation.review')!.default).toBe(true);
    expect(fields.get('implementation.maxRounds')!.default).toBe(3);
    expect(fields.get('implementation.checks')!.default).toEqual([]);
    const rule = fields.get('implementation.maxRounds')!.validate!;
    const maxRounds = (v: unknown) => rule(v, {} as Parameters<typeof rule>[1]);
    expect(await maxRounds(1)).toEqual({ ok: true });
    expect(await maxRounds(10)).toEqual({ ok: true });
    expect(await maxRounds(11)).toMatchObject({ ok: false });
    expect(fields.get('implementation.checks')!.apiWritable).toBe(false);
  });

  it('[ac:ac-przy-implementation-gates-wave-przebi] [ac:ac-przy-implementation-gates-unit-przebi] [ac:ac-przy-implementation-gates-none-przebi] gates map wave → grupa, unit → krok, none → no gate', () => {
    expect(briefGateLevels('wave')).toEqual(['group']);
    expect(briefGateLevels('unit')).toEqual(['step']);
    expect(briefGateLevels('none')).toEqual([]);
  });

  it('[section:yh3s05bw] a valid plan becomes waves → units → portions with the unit fields', async () => {
    const v = await validateWorkflowResult(BRIEF_IMPLEMENTATION_WORKFLOW, role('planner'), plan(), ctx);
    expect(v.ok).toBe(true);
    if (!v.ok) return;
    const [w1] = v.accepted.steps!;
    expect(w1).toMatchObject({ id: 'w1', title: 'Engine' });
    const unit = (w1 as { steps: WorkflowStep[] }).steps[0]!;
    expect(unit).toMatchObject({ id: 'u1', title: 'Declare the workflow', status: 'pending' });
    expect(unit.fields).toMatchObject({ goal: 'the workflow is declared', dependsOn: [], deviations: [] });
    expect(unit.parts).toEqual([{ id: 'p1', status: 'pending', fields: { scope: 'the declaration' } }]);
  });

  it('[ac:ac-walidator-planu-brief-implementation] a duplicate unit id is refused', async () => {
    const p = plan();
    (p.waves[1]!.units[0] as { id: string }).id = 'u1';
    const v = await validateWorkflowResult(BRIEF_IMPLEMENTATION_WORKFLOW, role('planner'), p, ctx);
    expect(v.ok).toBe(false);
    if (!v.ok) expect(v.problems.some((x) => x.message.includes("duplicate unit id 'u1'"))).toBe(true);
  });

  it('[ac:ac-walidator-planu-brief-implementation-2] a dependency on a later wave is refused', async () => {
    const v = await validateWorkflowResult(BRIEF_IMPLEMENTATION_WORKFLOW, role('planner'), plan({ dependsOn: ['u2'] }), ctx);
    expect(v.ok).toBe(false);
    if (!v.ok) expect(v.problems.some((x) => x.path === 'result.waves[0].units[0].dependsOn[0]')).toBe(true);
  });

  it('[ac:ac-walidator-planu-brief-implementation-3] a unit with no portion is refused', async () => {
    const v = await validateWorkflowResult(BRIEF_IMPLEMENTATION_WORKFLOW, role('planner'), plan({ portions: [] }), ctx);
    expect(v.ok).toBe(false);
    if (!v.ok) expect(v.problems.some((x) => x.message.includes('at least one portion'))).toBe(true);
  });

  it('[ac:ac-walidator-planu-brief-implementation-4] a unit whose read names a page, a section or an entity absent from the brief\'s to_release state is refused', async () => {
    const v = await validateWorkflowResult(
      BRIEF_IMPLEMENTATION_WORKFLOW,
      role('planner'),
      plan({
        read: [
          { kind: 'page', path: 'pages/nope.md', sections: [] },
          { kind: 'page', path: 'pages/modules/m65.md', sections: ['#zzzzzzzz'] },
          { kind: 'entity', type: 'ac', slugs: ['missing'] },
        ],
      }),
      ctx,
    );
    // The reads are made at the brief's `to_release`.
    expect(spec.readAt).toEqual(['2.1.115']);
    expect(v.ok).toBe(false);
    if (!v.ok) {
      expect(v.problems.some((x) => x.path === 'result.waves[0].units[0].read[0].path')).toBe(true);
      expect(v.problems.some((x) => x.path === 'result.waves[0].units[0].read[1].sections[0]')).toBe(true);
      expect(v.problems.some((x) => x.path === 'result.waves[0].units[0].read[2].slugs[0]')).toBe(true);
    }
  });

  it('[ac:ac-walidator-planu-brief-implementation-7] a unit whose read names an entity refused by the payload upgrade is refused', async () => {
    const v = await validateWorkflowResult(
      BRIEF_IMPLEMENTATION_WORKFLOW,
      role('planner'),
      plan({ read: [{ kind: 'entity', type: 'ac', slugs: ['ac-one', 'refused'] }] }),
      ctx,
    );
    expect(v.ok).toBe(false);
    if (!v.ok) {
      const refused = v.problems.filter((x) => x.path === 'result.waves[0].units[0].read[0].slugs[1]');
      expect(refused).toHaveLength(1);
      expect(refused[0]!.message).toMatch(/refused by the payload upgrade/);
      // The entity that exists and was not refused is no problem.
      expect(v.problems.some((x) => x.path === 'result.waves[0].units[0].read[0].slugs[0]')).toBe(false);
    }
  });

  it('[ac:ac-walidator-planu-brief-implementation-5] a portion reading over packetKB is refused', async () => {
    const v = await validateWorkflowResult(
      BRIEF_IMPLEMENTATION_WORKFLOW,
      role('planner'),
      plan({ read: [{ kind: 'page', path: 'pages/modules/m65.md', sections: ['bbbbbbbb'] }] }),
      ctx,
    );
    expect(v.ok).toBe(false);
    if (!v.ok) expect(v.problems.some((x) => x.message.includes('packetKB'))).toBe(true);
  });

  it('[ac:ac-walidator-planu-brief-implementation-6] a planner result outside its schema is refused', async () => {
    const v = await validateWorkflowResult(BRIEF_IMPLEMENTATION_WORKFLOW, role('planner'), { steps: [] }, ctx);
    expect(v.ok).toBe(false);
    if (!v.ok) expect(v.problems.map((x) => x.path)).toEqual(expect.arrayContaining(['result.steps', 'result.waves']));
  });

  it('[section:y25ecgwj] the builder, verifier and reviewer results are checked against their schemas', async () => {
    const builder = role('builder');
    expect((await validateWorkflowResult(BRIEF_IMPLEMENTATION_WORKFLOW, builder, { status: 'finished', confirmNoChanges: true, deviations: [] }, ctx)).ok).toBe(true);
    const bad = await validateWorkflowResult(BRIEF_IMPLEMENTATION_WORKFLOW, builder, { status: 'finished', deviations: [{ kind: 'oops' }] }, ctx);
    expect(bad.ok).toBe(false);
    expect((await validateWorkflowResult(BRIEF_IMPLEMENTATION_WORKFLOW, role('verifier'), { verdict: 'gaps', findings: [{ file: 'a.ts', line: 1, text: 'missing' }] }, ctx)).ok).toBe(true);
    expect((await validateWorkflowResult(BRIEF_IMPLEMENTATION_WORKFLOW, role('verifier'), { verdict: 'approve' }, ctx)).ok).toBe(false);
    expect((await validateWorkflowResult(BRIEF_IMPLEMENTATION_WORKFLOW, role('reviewer'), { verdict: 'changes', findings: [] }, ctx)).ok).toBe(true);
  });

  it('[ac:ac-start-dla-briefu-z-projektu-specyfika] a brief of a spec project not confirmed here refuses 422 SPEC_PROJECT_NOT_CONFIRMED', async () => {
    const [refusal] = BRIEF_IMPLEMENTATION_WORKFLOW.startRefusals;
    expect([refusal!.code, refusal!.status]).toEqual([SPEC_PROJECT_NOT_CONFIRMED, 422]);
    expect(await refusal!.check({ ...ctx, resume: false })).toBeNull();
    spec.notConfirmed = true;
    expect(await refusal!.check({ ...ctx, resume: false })).toMatch(/not confirmed/);
  });

  it('[ac:ac-temat-commitu-unitu-przebiegu-brief-i] the step commit subject is the unit title', () => {
    expect(briefImplementationSubject(runFile([step()]), 'u1')).toBe('Declare the workflow');
  });

  it('[ac:ac-odchylenie-zgloszone-przez-buildera-s] [ac:ac-patch-odchylenia-ma-rodzaj-patcha-row] [ac:ac-tresc-patcha-odchylenia-niesie-opis-o] [ac:ac-sciezka-patcha-odchylenia-stoi-w-devi] deviations become patches and their paths stand in the unit', async () => {
    const s = step({ result: { status: 'finished', deviations: [{ kind: 'drift', description: 'the brief names X, the code has Y' }] } });
    const file = runFile([s]);
    expect(await fileBuilderDeviations(ctx, file, 'u1')).toEqual({ ok: true });
    expect(spec.patches).toEqual([expect.objectContaining({ kind: 'drift', body: expect.stringContaining('the brief names X, the code has Y') })]);
    expect(s.fields.deviations).toEqual([{ projectId: 'spec', kind: 'drift', patchPath: 'patch-1.md' }]);
    // A retry files nothing twice.
    expect(await fileBuilderDeviations(ctx, file, 'u1')).toEqual({ ok: true });
    expect(spec.patches).toHaveLength(1);
  });

  it('[ac:ac-porazka-utworzenia-patcha-odchylenia] a failed patch keeps the paths filed so far; the step commits and the action is retried', async () => {
    spec.failPatchAt = 1;
    const s = step({
      result: { status: 'finished', deviations: [{ kind: 'missing', description: 'one' }, { kind: 'incorrect', description: 'two' }] },
    });
    const file = runFile([s]);
    const r = await fileBuilderDeviations(ctx, file, 'u1');
    expect(r.ok).toBe(false);
    expect(BRIEF_IMPLEMENTATION_WORKFLOW.commitScope.beforeStepCommit?.onFailure).toBe('commit-and-retry');
    expect(s.fields.deviations).toEqual([{ projectId: 'spec', kind: 'missing', patchPath: 'patch-1.md' }]);
    spec.failPatchAt = null;
    expect(await fileBuilderDeviations(ctx, file, 'u1')).toEqual({ ok: true });
    expect((s.fields.deviations as unknown[]).length).toBe(2);
  });

  it('[ac:ac-po-zakonczeniu-implementacji-brief-w] closing: done after the last unit, mark-brief-implemented always and retried', async () => {
    const closing = BRIEF_IMPLEMENTATION_WORKFLOW.closing;
    expect(closing.done(runFile([step()]))).toBe(false);
    expect(closing.done(runFile([step({ status: 'committed' })]))).toBe(true);
    const [mark] = closing.actions;
    expect([mark!.name, mark!.mode, mark!.when(runFile([]))]).toEqual(['mark-brief-implemented', 'retried', true]);
    expect(await mark!.run(ctx, runFile([]))).toEqual({ ok: true });
    expect(spec.marked).toBe(1);
  });

  it('[section:r6r3dhno] the commit scope is the whole tree without ignored files and a dirty scope refuses the start', () => {
    expect(BRIEF_IMPLEMENTATION_WORKFLOW.commitScope.paths).toEqual({ kind: 'whole-tree' });
    expect(BRIEF_IMPLEMENTATION_WORKFLOW.commitScope.dirtyAtStart).toBe('refuse');
  });

  it('[ac:ac-pole-decisions-raportu-koncowego-nies] [section:1wchm3xq] report: `decisions` are the builder\'s deviations of the committed units, `conflicts` are empty, the person\'s answers go to neither', () => {
    const report = BRIEF_IMPLEMENTATION_WORKFLOW.report;
    const file = runFile([
      step({ id: 'u1', status: 'committed', result: { status: 'finished', deviations: [{ kind: 'drift', description: 'renamed the helper' }] } }),
      // Not yet accepted by the verifier: its deviations are not in the report.
      step({ id: 'u2', status: 'assessing', result: { status: 'finished', deviations: [{ kind: 'missing', description: 'no endpoint' }] } }),
    ]);
    file.decisions.push({ at: { step: 'u1' }, reason: 'gate', question: 'Go on?', answer: 'yes', answeredAt: 'now', answeredBy: 'user' });
    expect(report.decisions(file)).toEqual(['u1: drift — renamed the helper']);
    expect(report.conflicts(file)).toEqual([]);
  });
});
