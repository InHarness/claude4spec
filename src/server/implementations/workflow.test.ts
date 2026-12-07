import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { WORKFLOW_REGISTRY, workflowDeclarationProblems } from '../workflows/registry.js';
import { validateWorkflowResult } from '../workflows/role-results.js';
import { nextWorkflowRunId } from '../workflows/start.js';
import { resolveWorkflowInput } from '../workflows/input-resolution.js';
import { roleQuestionReason } from '../workflows/loop.js';
import type { WorkflowRole, WorkflowStartContext } from '../workflows/declaration.js';
import type { WorkflowRunFile, WorkflowStep } from '../../shared/workflow-runs.js';
import { registerBriefImplementationSpec, unregisterBriefImplementationSpec, type BriefImplementationSpec } from './brief-spec.js';
import {
  BRIEF_IMPLEMENTATION_WORKFLOW,
  readBriefInput,
  briefGateLevels,
  briefImplementationRunId,
  briefImplementationSubject,
} from './workflow.js';
import { PACKET_KB, type PlanReadAt } from './plan-validator.js';

const DIR = '/tmp/brief-implementation-workflow-test';

const ctx = {
  projectId: 'code',
  projectDir: DIR,
  roots: { byKind: () => [], list: () => [] },
  repoRoot: DIR,
  input: { kind: 'brief', projectId: 'code', path: '2-1-114-to-2-1-115.md' },
} as unknown as WorkflowStartContext;

const role = (name: string): WorkflowRole => BRIEF_IMPLEMENTATION_WORKFLOW.roles.find((r) => r.name === name)!;

interface FakeSpec extends BriefImplementationSpec {
  /** The (spec project, release) each page and entity read was asked at. */
  readAt: PlanReadAt[];
}

/** One declared spec project `app-spec` with the releases `2.1.114` and `2.1.115`. */
function fakeSpec(): FakeSpec {
  const spec: FakeSpec = {
    readAt: [],
    readBrief: async () => ({ body: '# Brief', origin: { spec: 'app-spec', from: '2.1.114', to: '2.1.115' }, implemented: false }),
    planReads: () => ({
      release: async (specProject, release) => {
        if (specProject !== 'app-spec') return `spec project '${specProject}' cannot be read: not declared`;
        return ['2.1.114', '2.1.115'].includes(release) ? null : `release '${release}' does not exist in the declared spec project '${specProject}'`;
      },
      page: async (at, key) => {
        spec.readAt.push(at);
        return key === 'pages/modules/m65.md'
          ? { sections: [{ anchor: 'aaaaaaaa', size: 100 }, { anchor: 'bbbbbbbb', size: PACKET_KB * 1024 * 3 }] }
          : null;
      },
      // `refused` exists, but its payload upgrade was refused (the presence row's `rejected`).
      entities: async (at, _type, slugs) => {
        spec.readAt.push(at);
        return new Map<string, number | { rejected: string }>(
          slugs.filter((s) => s !== 'missing').map((s) => [s, s === 'refused' ? { rejected: 'no upgrade step from v3' } : 10]),
        );
      },
    }),
  };
  return spec;
}

const AT = { specProject: 'app-spec', release: '2.1.115' };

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
            read: [{ kind: 'page', ...AT, path: 'pages/modules/m65.md', sections: ['#aaaaaaaa'] }],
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
            read: [{ kind: 'entity', ...AT, type: 'ac', slugs: ['ac-one'] }],
            portions: [{ id: 'p1', scope: 'the run' }],
          },
        ],
      },
    ],
  };
}

function step(over: Partial<WorkflowStep> = {}): WorkflowStep {
  return { id: 'u1', title: 'Declare the workflow', fields: {}, status: 'assessing', round: 1, baseSha: 'abc', result: null, findings: [], ...over };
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
  it('[section:zz8f1kjj] is in the engine registry with no problem: a brief of the current project, the code repository', () => {
    expect(workflowDeclarationProblems(BRIEF_IMPLEMENTATION_WORKFLOW)).toEqual([]);
    expect(WORKFLOW_REGISTRY.get('brief-implementation')).toBe(BRIEF_IMPLEMENTATION_WORKFLOW);
    expect(BRIEF_IMPLEMENTATION_WORKFLOW.workflow.commitRepository).toBe('code');
    expect(BRIEF_IMPLEMENTATION_WORKFLOW.workflow.input.kind).toBe('brief');
    expect(BRIEF_IMPLEMENTATION_WORKFLOW.workflow.input.project).toBe('current');
  });

  it('[section:1zgve19j] 2.1.122: `Wejście.read` reads the input brief through the project\'s port — what get_run_input answers the planner and the auditor', async () => {
    expect(BRIEF_IMPLEMENTATION_WORKFLOW.workflow.input.read).toBe(readBriefInput);
    let asked: unknown = null;
    spec.readBrief = async (ref) => {
      asked = ref;
      return { body: '# Brief', origin: null, implemented: false };
    };
    await expect(readBriefInput(ctx)).resolves.toEqual({ body: '# Brief', origin: null, implemented: false });
    expect(asked).toEqual({ projectId: 'code', path: '2-1-114-to-2-1-115.md' });
  });

  it('[section:zz8f1kjj] 2.1.121: the input is `{ projectId: the current project, path }`; another project is a mismatch', () => {
    const at = { projectId: 'code', registry: WORKFLOW_REGISTRY };
    expect(resolveWorkflowInput(at, { workflow: 'brief-implementation', artifact: '2-1-120-to-2-1-121.md' })).toEqual({
      kind: 'brief',
      projectId: 'code',
      path: '2-1-120-to-2-1-121.md',
    });
    expect(() => resolveWorkflowInput(at, { workflow: 'brief-implementation', artifact: 'b.md', artifactProjectId: 'app-spec' })).toThrow(
      /current project/,
    );
  });

  it('[ac:ac-przebieg-brief-implementation-briefu] [ac:ac-start-brief-implementation-z-new-dla] the run id is the brief file name; --new adds -2', () => {
    expect(briefImplementationRunId(ctx.input)).toBe('2-1-114-to-2-1-115');
    expect(nextWorkflowRunId('2-1-114-to-2-1-115', ['2-1-114-to-2-1-115'], true)).toBe('2-1-114-to-2-1-115-2');
    expect(nextWorkflowRunId('2-1-114-to-2-1-115', ['2-1-114-to-2-1-115'], false)).toBe('2-1-114-to-2-1-115');
  });

  it('[section:y25ecgwj] five roles: planner, builder with get_run_diff, verifier and reviewer as step assessments, auditor as the whole assessment', () => {
    const rows = BRIEF_IMPLEMENTATION_WORKFLOW.roles.map((r) => [r.name, r.kind, r.contextType, r.roleTools, r.verdicts]);
    expect(rows).toEqual([
      // 2.1.122 (M65 `1zgve19j`, M62): the reading nodes run in `code_reader`, without implementation-tools.
      ['planner', 'planning', 'code_reader', ['get_run_input', 'get_run_overview'], null],
      ['builder', 'writing', 'brief_implementation', ['get_run_diff'], null],
      ['verifier', 'step-assessing', 'code_reader', [], { covered: 'next', gaps: 'round' }],
      ['reviewer', 'step-assessing', 'code_reader', [], { approve: 'next', changes: 'round' }],
      ['auditor', 'whole-assessing', 'brief_implementation', ['get_run_input'], { complete: 'next', incomplete: 'next' }],
    ]);
    for (const name of ['planner', 'auditor']) {
      // 2.1.122 (M65 `1zgve19j`): the input brief is read with the engine's get_run_input, not get_brief.
      const r = role(name);
      expect(r.instructions.kind === 'template' ? r.instructions.template : '').toContain('get_run_input');
    }
    for (const r of BRIEF_IMPLEMENTATION_WORKFLOW.roles) {
      // 2.1.122: the host skill `brief-implementation` is gone — the first message carries the role's work.
      expect(r.instructions.kind).toBe('template');
      const template = r.instructions.kind === 'template' ? r.instructions.template : '';
      expect(template).toContain(`# Node: ${r.name}`);
      expect(template).toContain('submit_result');
      expect(template).not.toMatch(/load_skill_file|get_brief\b/);
      expect(r.resultSchema.snippet).toBe(`wynik-roli-brief-implementation-${r.name}`);
    }
  });

  it('[section:q3lmevyu] the step run takes its keys from implementation.*; the whole assessment is the auditor', () => {
    const s = BRIEF_IMPLEMENTATION_WORKFLOW.stepRun;
    expect([s.checksKey, s.maxRoundsKey, s.gatesKey]).toEqual(['implementation.checks', 'implementation.maxRounds', 'implementation.gates']);
    expect(s.stepAssessments).toEqual([{ role: 'verifier' }, { role: 'reviewer', disabledBy: 'implementation.review' }]);
    expect(s.wholeAssessment).toEqual({ role: 'auditor' });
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
    expect(unit.fields).toMatchObject({ goal: 'the workflow is declared', dependsOn: [] });
    // 2.1.121: the unit has no `deviations[]` field any more.
    expect(unit.fields).not.toHaveProperty('deviations');
    expect(unit.parts).toEqual([{ id: 'p1', status: 'pending', fields: { scope: 'the declaration' } }]);
    // Every read is made at the release its entry names.
    expect(spec.readAt).toEqual(expect.arrayContaining([AT]));
  });

  it('[section:yh3s05bw] a plan with no wave is refused', async () => {
    const v = await validateWorkflowResult(BRIEF_IMPLEMENTATION_WORKFLOW, role('planner'), { waves: [] }, ctx);
    expect(v.ok).toBe(false);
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

  it('[ac:ac-walidator-planu-brief-implementation-4] a unit whose read names a page, a section or an entity absent from the release its entry names is refused', async () => {
    const v = await validateWorkflowResult(
      BRIEF_IMPLEMENTATION_WORKFLOW,
      role('planner'),
      plan({
        read: [
          { kind: 'page', ...AT, path: 'pages/nope.md', sections: [] },
          { kind: 'page', ...AT, path: 'pages/modules/m65.md', sections: ['#zzzzzzzz'] },
          { kind: 'entity', ...AT, type: 'ac', slugs: ['missing'] },
        ],
      }),
      ctx,
    );
    expect(spec.readAt.every((at) => at.specProject === 'app-spec' && at.release === '2.1.115')).toBe(true);
    expect(v.ok).toBe(false);
    if (!v.ok) {
      expect(v.problems.some((x) => x.path === 'result.waves[0].units[0].read[0].path')).toBe(true);
      expect(v.problems.some((x) => x.path === 'result.waves[0].units[0].read[1].sections[0]')).toBe(true);
      expect(v.problems.some((x) => x.path === 'result.waves[0].units[0].read[2].slugs[0]')).toBe(true);
    }
  });

  it('[ac:ac-walidator-planu-brief-implementation-10] a unit whose read names a release the declared spec project does not have is refused', async () => {
    const v = await validateWorkflowResult(
      BRIEF_IMPLEMENTATION_WORKFLOW,
      role('planner'),
      plan({ read: [{ kind: 'page', specProject: 'app-spec', release: '9.9.9', path: 'pages/modules/m65.md', sections: [] }] }),
      ctx,
    );
    expect(v.ok).toBe(false);
    if (!v.ok) {
      const p = v.problems.find((x) => x.path === 'result.waves[0].units[0].read[0].release');
      expect(p?.message).toMatch(/release '9\.9\.9' does not exist/);
    }
  });

  it('[section:yh3s05bw] a read entry without a spec project or a release is refused by the planner schema', async () => {
    const v = await validateWorkflowResult(
      BRIEF_IMPLEMENTATION_WORKFLOW,
      role('planner'),
      plan({ read: [{ kind: 'page', path: 'pages/modules/m65.md', sections: [] }] }),
      ctx,
    );
    expect(v.ok).toBe(false);
    if (!v.ok) {
      expect(v.problems.map((x) => x.path)).toEqual(
        expect.arrayContaining(['result.waves[0].units[0].read[0].specProject', 'result.waves[0].units[0].read[0].release']),
      );
    }
  });

  it('[ac:ac-walidator-planu-brief-implementation-7] a unit whose read names an entity refused by the payload upgrade is refused', async () => {
    const v = await validateWorkflowResult(
      BRIEF_IMPLEMENTATION_WORKFLOW,
      role('planner'),
      plan({ read: [{ kind: 'entity', ...AT, type: 'ac', slugs: ['ac-one', 'refused'] }] }),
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
      plan({ read: [{ kind: 'page', ...AT, path: 'pages/modules/m65.md', sections: ['bbbbbbbb'] }] }),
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

  it('[section:y25ecgwj] the builder, verifier, reviewer and auditor results are checked against their schemas', async () => {
    const builder = role('builder');
    expect((await validateWorkflowResult(BRIEF_IMPLEMENTATION_WORKFLOW, builder, { status: 'finished', confirmNoChanges: true, deviations: [] }, ctx)).ok).toBe(true);
    const filed = {
      status: 'finished',
      deviations: [
        { kind: 'drift', description: 'renamed', specProject: 'app-spec', release: '2.1.115', patchPath: '2-1-115-renamed-x.md' },
        // Filing failed: the deviation goes into the result without a path.
        { kind: 'missing', description: 'no endpoint', specProject: 'app-spec', release: '2.1.115' },
      ],
    };
    expect((await validateWorkflowResult(BRIEF_IMPLEMENTATION_WORKFLOW, builder, filed, ctx)).ok).toBe(true);
    const bad = await validateWorkflowResult(BRIEF_IMPLEMENTATION_WORKFLOW, builder, { status: 'finished', deviations: [{ kind: 'oops' }] }, ctx);
    expect(bad.ok).toBe(false);
    // 2.1.121: a deviation names the spec project and the release it was found in.
    const noRelease = await validateWorkflowResult(BRIEF_IMPLEMENTATION_WORKFLOW, builder, { status: 'finished', deviations: [{ kind: 'drift', description: 'x' }] }, ctx);
    expect(noRelease.ok).toBe(false);
    expect((await validateWorkflowResult(BRIEF_IMPLEMENTATION_WORKFLOW, role('verifier'), { verdict: 'gaps', findings: [{ file: 'a.ts', line: 1, text: 'missing' }] }, ctx)).ok).toBe(true);
    expect((await validateWorkflowResult(BRIEF_IMPLEMENTATION_WORKFLOW, role('verifier'), { verdict: 'approve' }, ctx)).ok).toBe(false);
    expect((await validateWorkflowResult(BRIEF_IMPLEMENTATION_WORKFLOW, role('reviewer'), { verdict: 'changes', findings: [] }, ctx)).ok).toBe(true);
    expect((await validateWorkflowResult(BRIEF_IMPLEMENTATION_WORKFLOW, role('auditor'), { verdict: 'complete', findings: [] }, ctx)).ok).toBe(true);
    expect(
      (await validateWorkflowResult(BRIEF_IMPLEMENTATION_WORKFLOW, role('auditor'), { verdict: 'incomplete', findings: [{ file: 'b.md', line: 0, text: 'no endpoint' }] }, ctx)).ok,
    ).toBe(true);
    expect((await validateWorkflowResult(BRIEF_IMPLEMENTATION_WORKFLOW, role('auditor'), { verdict: 'approve' }, ctx)).ok).toBe(false);
  });

  it('[section:cu4ywshv] the workflow has no start refusal of its own — no `SPEC_PROJECT_NOT_CONFIRMED`', () => {
    expect(BRIEF_IMPLEMENTATION_WORKFLOW.startRefusals).toEqual([]);
  });

  it('[ac:ac-temat-commitu-unitu-przebiegu-brief-i] the step commit subject is the unit title', () => {
    expect(briefImplementationSubject(runFile([step()]), 'u1')).toBe('Declare the workflow');
  });

  it('[section:r6r3dhno] 2.1.121: no action before a step commit, no `Ścieżki`, no `Brudny zakres przy starcie`', () => {
    expect(BRIEF_IMPLEMENTATION_WORKFLOW.commitScope.beforeStepCommit).toBeNull();
    expect(BRIEF_IMPLEMENTATION_WORKFLOW.commitScope.paths).toBeUndefined();
    expect(BRIEF_IMPLEMENTATION_WORKFLOW.commitScope.dirtyAtStart).toBeUndefined();
  });

  it('[section:8z4hrk73] closing: done after the whole assessment with every unit committed; no closing action', () => {
    const closing = BRIEF_IMPLEMENTATION_WORKFLOW.closing;
    expect(closing.done(runFile([step()]))).toBe(false);
    expect(closing.done(runFile([step({ status: 'committed' })]))).toBe(true);
    expect(closing.actions).toEqual([]);
  });

  it('[ac:ac-przebieg-brief-implementation-briefu-2] [section:6kzde6pu] brief-empty and spec-unreadable are raised by the planner\'s role question', () => {
    const reasons = BRIEF_IMPLEMENTATION_WORKFLOW.waitingReasons;
    expect(reasons.map((r) => [r.reason, r.raisedByRole])).toEqual([
      ['brief-empty', true],
      ['spec-unreadable', true],
    ]);
    expect(roleQuestionReason(BRIEF_IMPLEMENTATION_WORKFLOW, 'brief-empty: the brief has no content — fill it or end the run')).toBe('brief-empty');
    expect(roleQuestionReason(BRIEF_IMPLEMENTATION_WORKFLOW, 'spec-unreadable: app-spec, release 9.9.9, status ready')).toBe('spec-unreadable');
    expect(roleQuestionReason(BRIEF_IMPLEMENTATION_WORKFLOW, 'Which module owns the parser?')).toBe('role-question');
  });

  it('[ac:ac-pole-decisions-raportu-koncowego-nies] [section:1wchm3xq] report: `decisions` are the patches of the committed units and the auditor\'s verdict; the person\'s answers go to neither', () => {
    const report = BRIEF_IMPLEMENTATION_WORKFLOW.report;
    const file = runFile([
      step({
        id: 'u1',
        status: 'committed',
        result: {
          status: 'finished',
          deviations: [{ kind: 'drift', description: 'renamed the helper', specProject: 'app-spec', release: '2.1.115', patchPath: 'p.md' }],
        },
      }),
      // Not yet accepted by the verifier: its deviations are not in the report.
      step({
        id: 'u2',
        status: 'assessing',
        result: { status: 'finished', deviations: [{ kind: 'missing', description: 'no endpoint', specProject: 'app-spec', release: '2.1.115' }] },
      }),
    ]);
    file.decisions.push({ at: { step: 'u1' }, reason: 'gate', question: 'Go on?', answer: 'yes', answeredAt: 'now', answeredBy: 'user' });
    file.wholeResult = { verdict: 'complete', findings: [] };
    expect(report.decisions(file)).toEqual(['u1: drift — renamed the helper (patch p.md at app-spec@2.1.115)', 'auditor: complete']);
    expect(report.conflicts(file)).toEqual([]);
  });

  it('[section:1wchm3xq] at `incomplete` the auditor\'s findings are the report\'s conflicts', () => {
    const report = BRIEF_IMPLEMENTATION_WORKFLOW.report;
    const file = runFile([step({ status: 'committed', result: { status: 'finished' } })]);
    file.wholeResult = { verdict: 'incomplete', findings: [{ file: 'src/a.ts', line: 3, text: 'the endpoint is missing' }] };
    expect(report.decisions(file)).toEqual(['auditor: incomplete']);
    expect(report.conflicts(file)).toEqual(['src/a.ts:3: the endpoint is missing']);
  });
});
