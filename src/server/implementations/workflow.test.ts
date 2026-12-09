import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { WORKFLOW_REGISTRY, workflowDeclarationProblems } from '../workflows/registry.js';
import { validateWorkflowResult } from '../workflows/role-results.js';
import { nextWorkflowRunId } from '../workflows/start.js';
import { resolveWorkflowInput } from '../workflows/input-resolution.js';
import { roleQuestionReason } from '../workflows/loop.js';
import { describedNodes } from '../workflows/description.js';
import type { WorkflowRole, WorkflowStartContext } from '../workflows/declaration.js';
import type { WorkflowRunFile, WorkflowStep } from '../../shared/workflow-runs.js';
import { registerBriefImplementationSpec, unregisterBriefImplementationSpec, type BriefImplementationSpec } from './brief-spec.js';
import {
  BRIEF_IMPLEMENTATION_DESCRIPTION,
  BRIEF_IMPLEMENTATION_WORKFLOW,
  readBriefInput,
  briefGateLevels,
  briefImplementationRunId,
  briefImplementationSubject,
} from './workflow.js';

const DIR = '/tmp/brief-implementation-workflow-test';

const ctx = {
  projectId: 'code',
  projectDir: DIR,
  roots: { byKind: () => [], list: () => [] },
  repoRoot: DIR,
  input: { kind: 'brief', projectId: 'code', path: '2-1-114-to-2-1-115.md' },
} as unknown as WorkflowStartContext;

const role = (name: string): WorkflowRole => BRIEF_IMPLEMENTATION_WORKFLOW.roles.find((r) => r.name === name)!;

/** The port of the run's project: the brief only (2.1.122 — no plan validator reads a spec project). */
function fakeSpec(): BriefImplementationSpec {
  return {
    readBrief: async () => ({ body: '# Brief', origin: { spec: 'app-spec', from: '2.1.114', to: '2.1.115' }, implemented: false }),
  };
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
    $schemaVersion: 3,
    id: '2-1-114-to-2-1-115',
    workflowProject: 'brief-implementation',
    release: 'v1',
    releaseSha: 'b'.repeat(40),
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

let spec: BriefImplementationSpec;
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
      // 2.1.122 (M65 `zz8f1kjj`): the auditor only reads — the brief's flag is the node `finalize`'s.
      ['auditor', 'whole-assessing', 'code_reader', ['get_run_input'], { complete: 'next', incomplete: 'next' }],
      // 2.1.122 (M65 `zz8f1kjj`): the context agent of the node `finalize`, run by the engine at closing.
      ['finalize', 'writing', 'brief_implementation', [], null],
    ]);
    expect(BRIEF_IMPLEMENTATION_WORKFLOW.closing.finalRole?.role).toBe('finalize');
    for (const name of ['planner', 'auditor']) {
      // 2.1.122 (M65 `1zgve19j`): the input brief is read with the engine's get_run_input, not get_brief.
      const r = role(name);
      expect(r.instructions.kind === 'template' ? r.instructions.template : '').toContain('get_run_input');
    }
    for (const r of BRIEF_IMPLEMENTATION_WORKFLOW.roles) {
      // 2.1.122: the host skill `brief-implementation` is gone — the first message is the prompt of the role's node.
      expect(r.instructions.kind).toBe('template');
      const template = r.instructions.kind === 'template' ? r.instructions.template : '';
      const node = describedNodes(BRIEF_IMPLEMENTATION_DESCRIPTION).find((n) => n.id === r.name)?.node;
      expect(template).toBe(node?.type === 'context-agent' ? node.prompt : null);
      expect(r.instructions.kind === 'template' ? typeof r.instructions.render : null).toBe('function');
      expect(template).not.toMatch(/load_skill_file|get_brief\b/);
      // 2.1.122 (M65 `zz8f1kjj`): no separate role result schema — the result is the node's `result` in the description.
      expect(r.resultSchema.snippet).toBe(`opis-workflow-brief-implementation · nodes.${r.name}.result`);
      expect(r.resultSchema.snippet).not.toMatch(/wynik-roli/);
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
  });

  it('[section:u8q0d4zj] 2.1.122: the module has no plan validator — no plan rule, no read of a spec project', async () => {
    expect(BRIEF_IMPLEMENTATION_WORKFLOW.stepModel.planRules).toEqual([]);
    expect(spec).not.toHaveProperty('planReads');
    // A read the release does not hold is no problem of the engine: the planner checks its reads itself.
    const v = await validateWorkflowResult(
      BRIEF_IMPLEMENTATION_WORKFLOW,
      role('planner'),
      plan({ read: [{ kind: 'page', specProject: 'app-spec', release: '9.9.9', path: 'pages/nope.md', sections: ['zzzzzzzz'] }] }),
      ctx,
    );
    expect(v.ok).toBe(true);
  });

  it('[ac:ac-planer-przebiegu-brief-implementation] [section:zz8f1kjj] [section:y25ecgwj] the planner\'s prompt carries the conditions of the plan, the 64 KB reading per portion among them', () => {
    const prompt = role('planner').instructions;
    const text = prompt.kind === 'template' ? prompt.template : '';
    expect(text).toMatch(/unikalne/);
    expect(text).toMatch(/dependsOn/);
    expect(text).toMatch(/64 KB/);
    expect(text).toMatch(/upgrade payloadu/);
  });

  // 2.1.122 (M65 `y25ecgwj`): the checks of the plan are the planner's duties, stated in its prompt;
  // the engine runs no plan validator of the module (`plan-validator.ts` is gone).
  const plannerText = (): string => {
    const prompt = role('planner').instructions;
    return prompt.kind === 'template' ? prompt.template : '';
  };

  it('[ac:ac-przebieg-brief-implementation-briefu-2] the planner reads the brief with get_run_input and asks about an empty brief before it hands a plan', () => {
    expect(plannerText()).toContain('Brief daje `get_run_input`');
    expect(plannerText()).toMatch(/Pusty brief zgłaszasz pytaniem/);
  });

  it('[ac:ac-planer-przebiegu-brief-implementation-2] [ac:ac-walidator-planu-brief-implementation-10] the planner names only releases of the spec scope and asks about a missing release', () => {
    expect(plannerText()).toContain('wydania specyfikacji `get_spec_project_scope`; specyfikację czytasz tylko w wydaniach');
    expect(plannerText()).toMatch(/brak wydania albo niegotową specyfikację pytaniem/);
  });

  it('[ac:ac-planer-przebiegu-brief-implementation-3] the planner told to end hands empty waves', () => {
    expect(plannerText()).toContain('Gdy człowiek każe zakończyć, oddaj puste `waves`');
  });

  it('[ac:ac-walidator-planu-brief-implementation] the planner checks that wave, unit and portion ids are unique', () => {
    expect(plannerText()).toMatch(/Sprawdź sam, bo silnik tego nie robi: identyfikatory są unikalne/);
  });

  it('[ac:ac-walidator-planu-brief-implementation-2] [ac:ac-walidator-planu-brief-implementation-3] the planner points dependsOn only backward in wave order, so there is no cycle', () => {
    expect(plannerText()).toMatch(/`dependsOn` wskazuje tylko unity wcześniejsze w kolejności fal, więc nie tworzy cyklu/);
  });

  it('[ac:ac-walidator-planu-brief-implementation-4] [ac:ac-walidator-planu-brief-implementation-7] the planner checks every read exists in its release and counts a rejected entity as missing', () => {
    expect(plannerText()).toMatch(/wszystko z `read` istnieje w swoim wydaniu, a encja odmówiona przez upgrade payloadu liczy się jak brak/);
  });

  it('[ac:ac-walidator-planu-brief-implementation-6] the planner keeps the reading per portion at 64 KB of section content', () => {
    expect(plannerText()).toMatch(/najwyżej 64 KB treści sekcji na porcję/);
  });

  it('[ac:ac-walidator-planu-brief-implementation-5] a unit with no portion is refused by the planner node\'s result schema', async () => {
    expect(plannerText()).toMatch(/unit ma porcję/);
    const v = await validateWorkflowResult(BRIEF_IMPLEMENTATION_WORKFLOW, role('planner'), plan({ portions: [] }), ctx);
    expect(v.ok).toBe(false);
    if (!v.ok) expect(v.problems.some((x) => x.path === 'result.waves[0].units[0].portions')).toBe(true);
  });

  it('[section:zz8f1kjj] a planner result outside its node\'s result schema is refused', async () => {
    const v = await validateWorkflowResult(BRIEF_IMPLEMENTATION_WORKFLOW, role('planner'), { steps: [] }, ctx);
    expect(v.ok).toBe(false);
    if (!v.ok) expect(v.problems.map((x) => x.path)).toContain('result.waves');
  });

  it('[section:y25ecgwj] 2.1.122: the builder, verifier, reviewer and auditor results are checked against the `result` of their node', async () => {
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
    // The node's result requires `deviations`, each with `kind` and `description`.
    expect((await validateWorkflowResult(BRIEF_IMPLEMENTATION_WORKFLOW, builder, { status: 'finished' }, ctx)).ok).toBe(false);
    const bad = await validateWorkflowResult(BRIEF_IMPLEMENTATION_WORKFLOW, builder, { status: 'finished', deviations: [{ kind: 'drift' }] }, ctx);
    expect(bad.ok).toBe(false);
    if (!bad.ok) expect(bad.problems.map((p) => p.path)).toContain('result.deviations[0].description');
    expect((await validateWorkflowResult(BRIEF_IMPLEMENTATION_WORKFLOW, role('verifier'), { verdict: 'gaps', findings: [{ file: 'a.ts', line: 1, text: 'missing' }] }, ctx)).ok).toBe(true);
    expect((await validateWorkflowResult(BRIEF_IMPLEMENTATION_WORKFLOW, role('verifier'), { verdict: 'approve', findings: [] }, ctx)).ok).toBe(false);
    expect((await validateWorkflowResult(BRIEF_IMPLEMENTATION_WORKFLOW, role('reviewer'), { verdict: 'changes', findings: [] }, ctx)).ok).toBe(true);
    expect((await validateWorkflowResult(BRIEF_IMPLEMENTATION_WORKFLOW, role('auditor'), { verdict: 'complete', findings: [] }, ctx)).ok).toBe(true);
    expect((await validateWorkflowResult(BRIEF_IMPLEMENTATION_WORKFLOW, role('auditor'), { verdict: 'incomplete', findings: ['no endpoint'] }, ctx)).ok).toBe(true);
    expect((await validateWorkflowResult(BRIEF_IMPLEMENTATION_WORKFLOW, role('auditor'), { verdict: 'approve', findings: [] }, ctx)).ok).toBe(false);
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

  it('[section:8z4hrk73] [section:zz8f1kjj] closing: done after the whole assessment with every unit committed; finalize is a context agent, no closing action', () => {
    const closing = BRIEF_IMPLEMENTATION_WORKFLOW.closing;
    expect(closing.done(runFile([step()]))).toBe(false);
    expect(closing.done(runFile([step({ status: 'committed' })]))).toBe(true);
    expect(closing.actions).toEqual([]);
  });

  it('[ac:ac-flaga-implemented-postawiona-przez-au] [ac:ac-przebieg-brief-implementation-z-werdy] the commits and end reasons of the description: Audit <run id>, Brief <path> implemented, incomplete', () => {
    const complete = runFile([step({ status: 'committed' })]);
    complete.wholeResult = { verdict: 'complete', findings: [] };
    const incomplete = runFile([step({ status: 'committed' })]);
    incomplete.wholeResult = { verdict: 'incomplete', findings: ['the endpoint is missing'] };
    expect(BRIEF_IMPLEMENTATION_WORKFLOW.stepRun.wholeAssessmentCommit?.subject(complete)).toBe(`Audit ${complete.id}`);
    const closing = BRIEF_IMPLEMENTATION_WORKFLOW.closing;
    expect(closing.subject?.(complete)).toBe(`Brief ${complete.input.path} implemented`);
    expect(closing.subject?.(incomplete)).toBe(`Close of workflow run ${incomplete.id}`);
    expect(closing.endReason?.(complete)).toBeNull();
    expect(closing.endReason?.(incomplete)).toBe('incomplete');
    // A run stopped at a gate is not finalized, whatever its file holds.
    complete.endReason = 'stopped-at-gate';
    expect(closing.subject?.(complete)).toBe(`Close of workflow run ${complete.id}`);
  });

  it('[ac:ac-przebieg-brief-implementation-briefu-2] [section:6kzde6pu] 2.1.122: no reason of its own — an empty brief or an unreadable spec is the planner\'s question', () => {
    expect(BRIEF_IMPLEMENTATION_WORKFLOW.waitingReasons).toEqual([]);
    expect(roleQuestionReason(BRIEF_IMPLEMENTATION_WORKFLOW, 'brief-empty: the brief has no content — fill it or end the run')).toBe('role-question');
    expect(roleQuestionReason(BRIEF_IMPLEMENTATION_WORKFLOW, 'spec-unreadable: app-spec, release 9.9.9, status ready')).toBe('role-question');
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
    file.wholeResult = { verdict: 'incomplete', findings: ['the endpoint is missing', { file: 'src/a.ts', line: 3, text: 'the route is missing' }] };
    expect(report.decisions(file)).toEqual(['auditor: incomplete']);
    expect(report.conflicts(file)).toEqual(['the endpoint is missing', 'src/a.ts:3: the route is missing']);
  });
});
