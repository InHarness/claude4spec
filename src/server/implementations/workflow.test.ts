/**
 * 2.1.129 — M65 (Brief Implementation): the helpers of the workflow
 * `brief-implementation` around its template. There is no code declaration and
 * no code registry (M66 `j50xaclv`): a run executes the description of a
 * Workflow project imported from the template, and its graph run is tested in
 * `./brief-implementation-run.test.ts`. What stays here: the read of the input
 * brief, the run id, the template's settings and nodes, and the report lines.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { nextWorkflowRunId } from '../workflows/start.js';
import { resolveDescriptionInput } from '../workflows/input-resolution.js';
import { describedNodes } from '../workflows/description.js';
import { nodeResultSchema, schemaProblems } from '../workflows/result-schema.js';
import type { WorkflowStartContext } from '../workflows/declaration.js';
import type { WorkflowRunFile } from '../../shared/workflow-runs.js';
import { reportOutputs } from '../workflows/report.js';
import { newWorkflowRunFile } from '../workflows/run-file.js';
import { registerBriefImplementationSpec, unregisterBriefImplementationSpec, type BriefImplementationSpec } from './brief-spec.js';
import {
  AUDIT_COMMIT_NODE,
  BRIEF_IMPLEMENTATION_DESCRIPTION,
  readBriefInput,
  briefGateLevels,
  briefImplementationRunId,
  STOPPED_END_NODE,
  FOLLOW_UP_COMMIT_NODE,
  FOLLOW_UP_NODE,
  FOLLOWED_UP_END_NODE,
  FOLLOWED_UP_END_REASON,
  briefPlanSkeleton,
  describedCommitSubject,
} from './workflow.js';

const DIR = '/tmp/brief-implementation-workflow-test';

const ctx = {
  projectId: 'code',
  projectDir: DIR,
  roots: { byKind: () => [], list: () => [] },
  repoRoot: DIR,
  input: { kind: 'brief', projectId: 'code', path: '2-1-114-to-2-1-115.md' },
} as unknown as WorkflowStartContext;

/** The prompt of a top-level or nested context-agent node of the template. */
const promptOf = (id: string): string => {
  const node = describedNodes(BRIEF_IMPLEMENTATION_DESCRIPTION).find((n) => n.id === id)?.node;
  return node?.type === 'context-agent' ? node.prompt : '';
};

/** The problems of a result against the `result` of its node in the template. */
const problemsOf = (node: string, result: unknown) => schemaProblems(nodeResultSchema(BRIEF_IMPLEMENTATION_DESCRIPTION, node), result);

/** The port of the run's project: the brief only. */
function fakeSpec(): BriefImplementationSpec {
  return {
    readBrief: async () => ({ body: '# Brief', origin: { spec: 'app-spec', from: '2.1.114', to: '2.1.115' }, implemented: false }),
  };
}

const AT = { specProject: 'app-spec', release: '2.1.115' };

/** The run planner's result: waves with their scope, no units. */
function plan() {
  return {
    waves: [
      {
        id: 'w1',
        title: 'Engine',
        goal: 'the engine runs the workflow',
        scope: { sections: ['§1'], criteria: ['ac-one'], entities: [] },
      },
    ],
  };
}

/** The wave planner's result: the units of one wave, each with its portions. */
function wavePlan(over: Record<string, unknown> = {}) {
  return {
    units: [
      {
        id: 'w1-u1',
        title: 'Declare the workflow',
        goal: 'the workflow is declared',
        dependsOn: [],
        read: [{ kind: 'page', ...AT, path: 'pages/modules/m65.md', sections: ['#aaaaaaaa'] }],
        portions: [{ id: 'p1', scope: 'the declaration' }],
        ...over,
      },
    ],
  };
}

function runFile(): WorkflowRunFile {
  return newWorkflowRunFile({ id: '2-1-114-to-2-1-115', workflowProject: 'brief-implementation', input: ctx.input, createdBy: 'user', baseSha: 'abc', settings: {} });
}

/** The edges of the forEach `units` of the template. */
const unitsEdges = () => {
  const units = describedNodes(BRIEF_IMPLEMENTATION_DESCRIPTION).find((n) => n.id === 'units')?.node;
  if (units?.type !== 'forEach') throw new Error('units is not a forEach');
  return units.body.edges;
};

let spec: BriefImplementationSpec;
beforeEach(() => {
  spec = fakeSpec();
  registerBriefImplementationSpec(DIR, spec);
});
afterEach(() => unregisterBriefImplementationSpec(DIR));

describe('the workflow brief-implementation (M65 kr027fcn)', () => {
  it('[section:zz8f1kjj] the template commits in the code repository and takes a brief of the run project', () => {
    expect(BRIEF_IMPLEMENTATION_DESCRIPTION.commitRepository).toBe('code');
    expect(Object.values(BRIEF_IMPLEMENTATION_DESCRIPTION.inputs ?? {})).toEqual([expect.objectContaining({ type: 'artifact', kind: 'briefs' })]);
  });

  it('[section:1zgve19j] 2.1.122: the input brief is read through the project\'s port — what get_run_input answers the planner and the auditor', async () => {
    let asked: unknown = null;
    spec.readBrief = async (ref) => {
      asked = ref;
      return { body: '# Brief', origin: null, implemented: false };
    };
    await expect(readBriefInput(ctx)).resolves.toEqual({ body: '# Brief', origin: null, implemented: false });
    expect(asked).toEqual({ projectId: 'code', path: '2-1-114-to-2-1-115.md' });
  });

  it('[section:zz8f1kjj] 2.1.121: the input is `{ projectId: the current project, path }`; another project is a mismatch', () => {
    // 2.1.129 (M66 `zayvd1h0`): by the description's `inputs` — a brief of the run project.
    const desc = { inputs: { brief: { type: 'artifact' as const, kind: 'briefs', project: 'run' as const } } };
    expect(resolveDescriptionInput('brief-implementation', desc, 'code', { artifact: '2-1-120-to-2-1-121.md' })).toEqual({
      kind: 'briefs',
      projectId: 'code',
      path: '2-1-120-to-2-1-121.md',
    });
    expect(() => resolveDescriptionInput('brief-implementation', desc, 'code', { artifact: 'b.md', artifactProjectId: 'app-spec' })).toThrow(
      /run project/,
    );
  });

  it('[ac:ac-przebieg-brief-implementation-briefu] [ac:ac-start-brief-implementation-z-new-dla] the run id is the brief file name; --new adds -2', () => {
    expect(briefImplementationRunId(ctx.input)).toBe('2-1-114-to-2-1-115');
    expect(nextWorkflowRunId('2-1-114-to-2-1-115', ['2-1-114-to-2-1-115'], true)).toBe('2-1-114-to-2-1-115-2');
    expect(nextWorkflowRunId('2-1-114-to-2-1-115', ['2-1-114-to-2-1-115'], false)).toBe('2-1-114-to-2-1-115');
  });

  it('[section:t7fw7nwq] the settings are the template\'s, chosen at start', () => {
    expect(BRIEF_IMPLEMENTATION_DESCRIPTION.settings).toEqual({
      gates: { type: 'string', default: 'none', enum: ['none', 'wave', 'unit'] },
      review: { type: 'boolean', default: true },
      maxRounds: { type: 'integer', default: 3, minimum: 1, maximum: 10 },
    });
  });

  it('[ac:ac-przy-implementation-gates-wave-przebi] [ac:ac-przy-implementation-gates-unit-przebi] [ac:ac-przy-implementation-gates-none-przebi] gates map wave → grupa, unit → krok, none → no gate', () => {
    expect(briefGateLevels('wave')).toEqual(['group']);
    expect(briefGateLevels('unit')).toEqual(['step']);
    expect(briefGateLevels('none')).toEqual([]);
  });

  it('[section:yh3s05bw] a plan becomes waves → units → portions with the unit fields', () => {
    expect(problemsOf('planner', plan())).toEqual([]);
    expect(problemsOf('wavePlanner', wavePlan())).toEqual([]);
    const twoStep = { waves: plan().waves.map((w) => ({ ...w, units: wavePlan().units })) };
    const [w1] = briefPlanSkeleton(twoStep) as Array<{ id: string; title: string; steps: Array<Record<string, unknown>> }>;
    expect(w1).toMatchObject({ id: 'w1', title: 'Engine' });
    expect(w1!.steps[0]).toMatchObject({ id: 'w1-u1', title: 'Declare the workflow', goal: 'the workflow is declared', dependsOn: [] });
    expect(w1!.steps[0]!.parts).toEqual([{ id: 'p1', scope: 'the declaration' }]);
  });

  it('[ac:ac-planer-przebiegu-brief-implementation] the run planner puts every criterion and every entity of the brief in the scope of exactly one wave', () => {
    expect(promptOf('planner')).toContain('Każde kryterium i każda encja briefu trafia do `scope` dokładnie jednej fali');
    // The wave's scope carries its criteria and entities: the schema requires both lists.
    expect(problemsOf('planner', { waves: [{ id: 'w1', title: 'Engine', goal: 'g', scope: { sections: [] } }] }).map((x) => x.path)).toEqual(
      expect.arrayContaining(['result.waves[0].scope.criteria', 'result.waves[0].scope.entities']),
    );
  });

  it('[ac:ac-planer-przebiegu-brief-implementation-4] the run planner hands waves without units and portions; a wave needs no units', () => {
    const planner = describedNodes(BRIEF_IMPLEMENTATION_DESCRIPTION).find((n) => n.id === 'planner')?.node;
    const wave = planner?.type === 'context-agent' ? (planner.result as { properties: { waves: { items: { required: string[]; properties: Record<string, unknown> } } } }).properties.waves.items : null;
    expect(wave!.required).toEqual(['id', 'title', 'goal', 'scope']);
    expect(Object.keys(wave!.properties)).not.toContain('units');
    expect(Object.keys(wave!.properties)).not.toContain('portions');
    // A plan of waves without units passes; a wave without goal or scope does not.
    expect(problemsOf('planner', plan())).toEqual([]);
    expect(problemsOf('planner', { waves: [{ id: 'w1', title: 'Engine' }] }).map((x) => x.path)).toEqual(
      expect.arrayContaining(['result.waves[0].goal', 'result.waves[0].scope']),
    );
    expect(promptOf('planner')).toMatch(/Podziel brief na fale/);
    expect(promptOf('planner')).not.toMatch(/porcj/);
  });

  it('[ac:ac-wynik-planera-fali-z-pusta-lista-unit] an empty list of units breaks the wave planner\'s result schema, so the result is refused', () => {
    expect(problemsOf('wavePlanner', { units: [] }).map((x) => x.path)).toContain('result.units');
    expect(problemsOf('wavePlanner', wavePlan())).toEqual([]);
    expect(promptOf('wavePlanner')).toContain('Never return an empty list of units.');
  });

  it('[section:zz8f1kjj] [section:y25ecgwj] the wave planner\'s prompt carries the conditions of the plan, the 64 KB reading per portion among them', () => {
    const text = promptOf('wavePlanner');
    expect(text).toMatch(/unique/);
    expect(text).toMatch(/dependsOn/);
    expect(text).toMatch(/64 KB/);
    expect(text).toMatch(/payload upgrade/);
  });

  it('[ac:ac-przebieg-brief-implementation-briefu-2] the planner reads the brief with get_run_input and asks about an empty brief before it hands a plan', () => {
    expect(promptOf('planner')).toContain('Brief daje `get_run_input`');
    expect(promptOf('planner')).toMatch(/Pusty brief zgłaszasz pytaniem/);
  });

  it('[ac:ac-planer-przebiegu-brief-implementation-2] the run planner takes the releases from the spec scope and asks about a missing release', () => {
    expect(promptOf('planner')).toContain('listę zmian wydań specyfikacji `get_spec_project_scope`');
    expect(promptOf('planner')).toMatch(/brak wydania albo niegotową specyfikację pytaniem/);
  });

  it('[ac:ac-planer-przebiegu-brief-implementation-3] the planner told to end hands empty waves', () => {
    expect(promptOf('planner')).toContain('Gdy człowiek każe zakończyć, oddaj puste `waves`');
  });

  it('[ac:ac-walidator-planu-brief-implementation] the run planner hands a plan whose wave ids are unique', () => {
    expect(promptOf('planner')).toMatch(/Identyfikatory fal są unikalne i krótkie, bo zaczynają się od nich identyfikatory unitów/);
  });

  it('[ac:ac-planer-fali-przebiegu-brief-implement] the wave planner puts every criterion and every entity of the wave scope in exactly one unit', () => {
    expect(promptOf('wavePlanner')).toContain('Every criterion and every entity of the wave scope goes into exactly one unit.');
    expect(promptOf('wavePlanner')).toContain('Wave scope: {{wave.scope}}');
  });

  it('[ac:ac-planer-fali-przebiegu-brief-implement-2] [ac:ac-planer-fali-przebiegu-brief-implement-3] the wave planner checks that unit ids are unique and start with the wave id, and portion ids are unique in their unit', () => {
    expect(promptOf('wavePlanner')).toMatch(/unit ids are unique and start with `\{\{wave\.id\}\}`, and portion ids are unique within their unit/);
  });

  it('[ac:ac-planer-fali-przebiegu-brief-implement-4] the wave planner asks with a reason about a wave scope it cannot split, and never hands an empty list of units', () => {
    expect(promptOf('wavePlanner')).toContain('When the wave scope cannot be split into units, ask with a reason. Never return an empty list of units.');
    expect(problemsOf('wavePlanner', { units: [] }).map((x) => x.path)).toContain('result.units');
  });

  it('[ac:ac-walidator-planu-brief-implementation-2] [ac:ac-walidator-planu-brief-implementation-3] the wave planner points dependsOn only at earlier units of its wave, so there is no cycle', () => {
    expect(promptOf('wavePlanner')).toMatch(/`dependsOn` points only at earlier units of this wave, so it makes no cycle/);
  });

  it('[ac:ac-walidator-planu-brief-implementation-4] [ac:ac-walidator-planu-brief-implementation-7] [ac:ac-walidator-planu-brief-implementation-10] the wave planner reads only the scope\'s releases, checks every read exists in its release and counts a rejected entity as missing', () => {
    expect(promptOf('wavePlanner')).toContain('`get_spec_project_scope` gives the specification releases. Read the specification only in those releases and only within the wave scope.');
    expect(promptOf('wavePlanner')).toMatch(/everything in `read` exists in its release, and an entity refused by a payload upgrade counts as missing/);
  });

  it('[ac:ac-walidator-planu-brief-implementation-6] the wave planner keeps the reading per portion at 64 KB of section content', () => {
    expect(promptOf('wavePlanner')).toMatch(/at most 64 KB of section content per portion/);
  });

  it('[ac:ac-walidator-planu-brief-implementation-5] a unit with no portion is refused by the wave planner node\'s result schema', () => {
    expect(promptOf('wavePlanner')).toMatch(/every unit has a portion/);
    expect(problemsOf('wavePlanner', wavePlan({ portions: [] })).some((x) => x.path === 'result.units[0].portions')).toBe(true);
  });

  it('[section:zz8f1kjj] a planner result outside its node\'s result schema is refused', () => {
    expect(problemsOf('planner', { steps: [] }).map((x) => x.path)).toContain('result.waves');
  });

  it('[section:y25ecgwj] the builder, verifier, reviewer and auditor results are checked against the `result` of their node', () => {
    expect(problemsOf('builder', { deviations: [] })).toEqual([]);
    const filed = {
      deviations: [
        { kind: 'drift', description: 'renamed', specProject: 'app-spec', release: '2.1.115', patchPath: '2-1-115-renamed-x.md' },
        // Filing failed: the deviation goes into the result without a path.
        { kind: 'missing', description: 'no endpoint', specProject: 'app-spec', release: '2.1.115' },
      ],
    };
    expect(problemsOf('builder', filed)).toEqual([]);
    // The node's result requires `deviations`, each with `kind` and `description`.
    expect(problemsOf('builder', {})).not.toEqual([]);
    expect(problemsOf('builder', { deviations: [{ kind: 'drift' }] }).map((p) => p.path)).toContain('result.deviations[0].description');
    expect(problemsOf('verifier', { verdict: 'gaps', findings: [{ file: 'a.ts', line: 1, text: 'missing' }] })).toEqual([]);
    expect(problemsOf('verifier', { verdict: 'approve', findings: [] })).not.toEqual([]);
    expect(problemsOf('reviewer', { verdict: 'changes', findings: [] })).toEqual([]);
    expect(problemsOf('auditor', { verdict: 'complete', findings: [] })).toEqual([]);
    expect(problemsOf('auditor', { verdict: 'incomplete', findings: ['no endpoint'] })).toEqual([]);
    expect(problemsOf('auditor', { verdict: 'approve', findings: [] })).not.toEqual([]);
  });

  it('[ac:ac-temat-commitu-unitu-przebiegu-brief-i] the unit commit subject is the unit title', () => {
    const commit = describedNodes(BRIEF_IMPLEMENTATION_DESCRIPTION).find((n) => n.id === 'unitCommit')?.node;
    expect(commit).toMatchObject({ type: 'commit', subject: '{{unit.title}}' });
    expect(unitsEdges()).toEqual(expect.arrayContaining([{ from: 'fixes', port: 'next', to: 'unitCommit' }]));
  });

  it('[ac:ac-flaga-implemented-postawiona-przez-au] [ac:ac-przebieg-brief-implementation-z-werdy] the commits and end reasons of the description: Audit <run id> <round>, Brief <path> implemented, stopped-at-planner, no end `incomplete`', () => {
    const file = runFile();
    expect(describedCommitSubject(AUDIT_COMMIT_NODE, file, 1)).toBe(`Audit ${file.id} 1`);
    expect(describedCommitSubject('closeCommit', file)).toBe(`Brief ${file.input.path} implemented`);
    expect(describedNodes(BRIEF_IMPLEMENTATION_DESCRIPTION).find((n) => n.id === STOPPED_END_NODE)?.node).toMatchObject({ type: 'end', reason: 'stopped-at-planner' });
    expect(describedNodes(BRIEF_IMPLEMENTATION_DESCRIPTION).find((n) => n.id === 'incomplete')).toBeUndefined();
    expect(describedNodes(BRIEF_IMPLEMENTATION_DESCRIPTION).find((n) => n.id === FOLLOWED_UP_END_NODE)?.node).toEqual({ type: 'end', reason: 'followed-up' });
    expect(FOLLOWED_UP_END_REASON).toBe('followed-up');
    expect(describedNodes(BRIEF_IMPLEMENTATION_DESCRIPTION).find((n) => n.id === FOLLOW_UP_NODE)?.node).toMatchObject({ type: 'context-agent', contextType: 'codebase_chat' });
    expect(describedCommitSubject(FOLLOW_UP_COMMIT_NODE, file)).toBe(`Follow-up brief ${file.id}`);
  });

  it('[ac:ac-pole-decisions-raportu-koncowego-nies] [section:1wchm3xq] report: `decisions` are the deviations of the builder, the fixer and `remedy`; the person\'s answers go to neither', () => {
    const file = runFile();
    const deviation = { kind: 'drift', description: 'renamed the helper', specProject: 'app-spec', release: '2.1.115', patchPath: 'p.md' };
    const fixed = { kind: 'missing', description: 'no endpoint in the release', specProject: 'app-spec', release: '2.1.115' };
    const blocked = { kind: 'blocked', description: 'the lockfile needs a refresh' };
    file.nodes['waves[0]/units[0]/portions[0]/builder'] = { status: 'done', result: { status: 'finished', deviations: [deviation] } };
    file.nodes['waves[0]/units[0]/fixes[1]/fixer'] = { status: 'done', result: { status: 'finished', deviations: [fixed] } };
    file.nodes['audit[0]/auditor'] = { status: 'done', result: { verdict: 'incomplete', findings: ['[r0] the endpoint is missing'] } };
    file.nodes['audit[1]/remedy'] = { status: 'done', result: { status: 'finished', deviations: [blocked] } };
    file.nodes['audit[1]/auditor'] = { status: 'done', result: { verdict: 'complete', findings: [] } };
    file.decisions.push({ at: 'waves[0]/units[0]/unitGate', reason: 'gate', question: 'Go on?', answer: 'yes', answeredAt: 'now', answeredBy: 'user' });
    expect(reportOutputs(BRIEF_IMPLEMENTATION_DESCRIPTION, file)).toEqual({
      decisions: [JSON.stringify(deviation), JSON.stringify(fixed), JSON.stringify(blocked)],
      conflicts: [],
    });
    expect(BRIEF_IMPLEMENTATION_DESCRIPTION.outputs?.decisions).toEqual(
      expect.arrayContaining(['all.nodes.builder.deviations', 'all.nodes.fixer.deviations', 'all.nodes.remedy.deviations']),
    );
  });

  it('[section:1wchm3xq] the description declares no `conflicts`: the auditor\'s findings are not the report\'s conflicts', () => {
    const file = runFile();
    file.nodes['audit[0]/auditor'] = { status: 'done', result: { verdict: 'incomplete', findings: ['[r0] the endpoint is missing'] } };
    expect(BRIEF_IMPLEMENTATION_DESCRIPTION.outputs?.conflicts).toBeUndefined();
    expect(reportOutputs(BRIEF_IMPLEMENTATION_DESCRIPTION, file)).toEqual({ decisions: [], conflicts: [] });
  });

  it('[ac:ac-kazda-uwaga-audytora-przebiegu-brief] [ac:ac-czerwony-check-calosci-przed-audytem] the auditor\'s prompt: every finding opens with the round, a red check is always `incomplete`', () => {
    expect(promptOf('auditor')).toContain('Każda uwaga zaczyna się od `[r{{loop.round}}]`.');
    expect(promptOf('auditor')).toContain('{{nodes.auditChecks.findings}}');
    expect(promptOf('auditor')).toContain('Czerwony check zawsze daje `incomplete`, a jego błąd jest uwagą.');
  });

  it('[ac:ac-werdykt-incomplete-audytora-przy-niew] the prompt of `remedy` carries the gaps of the previous audit', () => {
    expect(promptOf('remedy')).toContain('Braki:\n{{previous.nodes.auditor.findings}}');
  });
});
