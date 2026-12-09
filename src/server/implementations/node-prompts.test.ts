/**
 * 2.1.122 — M65 (Brief Implementation) `### Opis` (`zz8f1kjj`): the prompts and results of the
 * nodes of the description `brief-implementation`, the first message every role thread gets from
 * them (`./role-instructions.ts`) and the node `finalize` that marks the brief (`./workflow.ts`).
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { WorkflowRoleMessageContext, WorkflowStartContext } from '../workflows/declaration.js';
import type { WorkflowRunFile, WorkflowStep } from '../../shared/workflow-runs.js';
import { describedNodes, type WorkflowDescriptionNode } from '../workflows/description.js';
import { registerBriefImplementationSpec, unregisterBriefImplementationSpec, type BriefImplementationSpec, type BriefRef } from './brief-spec.js';
import { nodeOfRole, nodePrompt, renderNodePrompt, renderRoleInstructions } from './role-instructions.js';
import {
  BRIEF_IMPLEMENTATION_DESCRIPTION,
  BRIEF_IMPLEMENTATION_WORKFLOW,
  FINALIZE_ROLE_DECLARATION,
  briefImplementationReportDecisions,
} from './workflow.js';

/** The built-in tools of the agent SDK: no prompt of a writing node may name one. */
const BUILT_IN_TOOLS = ['Read', 'Write', 'Edit', 'MultiEdit', 'NotebookEdit', 'Bash', 'Glob', 'Grep', 'WebFetch', 'WebSearch', 'Task', 'TodoWrite', 'Agent', 'Skill'];

/** The tools the builder and the fixer may name: their MCP mounts' tools. */
const WRITING_NODE_TOOLS = new Set([
  'smart_replace',
  'write_code_file',
  'move_code_file',
  'delete_code_file',
  'create_patch',
  'mark_brief_implemented',
  'get_dependencies',
  'get_run_diff',
  'list_commands',
  'run_command',
]);

const DIR = '/tmp/brief-implementation-node-prompts-test';

const ctx = {
  projectId: 'code',
  projectDir: DIR,
  roots: { byKind: () => [], list: () => [] },
  repoRoot: DIR,
  input: { kind: 'brief', projectId: 'code', path: '2-1-121-to-2-1-122.md' },
} as unknown as WorkflowStartContext;

type AgentNode = Extract<WorkflowDescriptionNode, { type: 'context-agent' }>;
const agent = (id: string): AgentNode => {
  const found = describedNodes(BRIEF_IMPLEMENTATION_DESCRIPTION).find((n) => n.id === id)?.node;
  if (found?.type !== 'context-agent') throw new Error(`${id} is not a context-agent node`);
  return found;
};

function unit(over: Partial<WorkflowStep> = {}): WorkflowStep {
  return {
    id: 'u4',
    title: 'M65: the node graph',
    fields: { goal: 'the run is a node graph', dependsOn: [], read: [{ kind: 'page', specProject: 'app-spec', release: '2.1.122', path: 'pages/m65.md' }] },
    parts: [
      { id: 'p1', status: 'done', fields: { scope: 'the description' } },
      { id: 'p2', status: 'pending', fields: { scope: 'the prompts' } },
    ],
    status: 'writing',
    // The engine starts a step's first pass at round 1.
    round: 1,
    baseSha: 'abc',
    result: null,
    findings: [],
    ...over,
  };
}

function runFile(steps: WorkflowStep[], wholeResult?: Record<string, unknown>): WorkflowRunFile {
  return {
    $schemaVersion: 3,
    id: '2-1-121-to-2-1-122',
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
    steps: [{ id: 'w1', title: 'Wave', fields: {}, steps }],
    waiting: null,
    decisions: [],
    ...(wholeResult ? { wholeResult } : {}),
  } as WorkflowRunFile;
}

const message = (step: WorkflowStep | null, partId?: string): WorkflowRoleMessageContext => ({
  ctx,
  file: runFile(step ? [step] : []),
  step,
  ...(partId !== undefined ? { partId } : {}),
  instruction: null,
});

describe('the prompts of the nodes of brief-implementation (M65 zz8f1kjj)', () => {
  it('[ac:ac-planer-przebiegu-brief-implementation] [ac:ac-planer-przebiegu-brief-implementation-2] [ac:ac-planer-przebiegu-brief-implementation-3] the planner checks the plan conditions itself and asks instead of a plan it cannot make', () => {
    const p = agent('planner').prompt;
    expect(p).toContain('Każde kryterium i encję briefu dostaje jeden unit');
    expect(p).toContain('Sprawdź sam, bo silnik tego nie robi');
    expect(p).toMatch(/identyfikatory są unikalne/);
    expect(p).toMatch(/`dependsOn` wskazuje tylko unity wcześniejsze/);
    expect(p).toMatch(/encja odmówiona przez upgrade payloadu liczy się jak brak/);
    expect(p).toMatch(/unit ma porcję/);
    expect(p).toMatch(/najwyżej 64 KB treści sekcji na porcję/);
    expect(p).toMatch(/brak wydania albo niegotową specyfikację pytaniem/);
    expect(p).toMatch(/Gdy człowiek każe zakończyć, oddaj puste `waves`/);
    expect(p).toMatch(/Niczego nie zapisujesz/);
    expect(agent('planner').result).toMatchObject({ required: ['waves'] });
  });

  it('[ac:ac-builder-przebiegu-brief-implementatio] [ac:ac-builder-przebiegu-brief-implementatio-2] [ac:ac-builder-przebiegu-brief-implementatio-3] [ac:ac-builder-przebiegu-brief-implementatio-4] the builder works in its portion, asks when it cannot read or build, runs checks in the last portion, reports a binary file as a deviation', () => {
    const p = agent('builder').prompt;
    expect(p).toMatch(/Kod zmieniasz tylko w zakresie porcji/);
    expect(p).toMatch(/Gdy lektury nie przeczytasz albo porcji nie zrealizujesz, pytasz/);
    expect(p).toMatch(/W ostatniej porcji przed końcem uruchom komendy rodzaju `check`/);
    expect(p).toMatch(/jak każdy plik binarny do dodania/);
    expect(p).toMatch(/Czego nie zrobisz narzędziami, nie obchodzisz w kodzie: to odchylenie albo, gdy unit bez tego nie przejdzie, pytanie/);
    expect(p).toMatch(/Checka nie osłabiasz/);
  });

  it('[ac:ac-plik-trybu-buildera-skilla-brief-impl] the builder\'s prompt (and the fixer\'s, its round of fixes) names no built-in tool', () => {
    for (const id of ['builder', 'fixer']) {
      const p = agent(id).prompt;
      for (const tool of BUILT_IN_TOOLS) expect(p, `${id} names ${tool}`).not.toMatch(new RegExp(`\\b${tool}\\b`));
      const named = [...p.matchAll(/`([a-z][a-z_]*)`/g)].map((m) => m[1]!).filter((t) => t.includes('_'));
      expect(named.length, id).toBeGreaterThan(0);
      for (const tool of named) expect(WRITING_NODE_TOOLS.has(tool), `${id} names ${tool}`).toBe(true);
    }
  });

  it('[ac:ac-patch-zgloszony-przez-buildera-jest-w] [ac:ac-porazka-create-patch-nie-zatrzymuje-k] the builder files a deviation with create_patch and keeps it in `deviations` without a path when filing failed', () => {
    const p = agent('builder').prompt;
    expect(p).toMatch(/Odchylenie od briefu zgłaszasz `create_patch` w tej turze, z projektem i wydaniem/);
    expect(p).toMatch(/bez `patchPath`, gdy zgłoszenie zawiodło/);
    expect(p).toMatch(/Nie wołasz `mark_brief_implemented`/);
    expect(agent('builder').result).toEqual({
      type: 'object',
      required: ['deviations'],
      properties: { deviations: { type: 'array', items: { type: 'object', required: ['kind', 'description'] } } },
    });
  });

  it('[ac:ac-porazka-create-patch-nie-zatrzymuje-k] a failed create_patch does not stop the builder: its result with a deviation without `patchPath` is accepted and the report says the patch was not filed', () => {
    const builder = BRIEF_IMPLEMENTATION_WORKFLOW.roles.find((r) => r.name === 'builder')!;
    const result = {
      status: 'finished',
      deviations: [{ kind: 'drift', description: 'the tool takes stepId, not scope', specProject: 'app-spec', release: '2.1.122' }],
    };
    expect(builder.resultSchema.validate(result)).toEqual([]);
    const decisions = briefImplementationReportDecisions(runFile([unit({ status: 'committed', result })]));
    expect(decisions).toEqual(['u4: drift — the tool takes stepId, not scope (not filed at app-spec@2.1.122)']);
  });

  it('[ac:ac-patch-zgloszony-przez-buildera-jest-w] a patch the builder filed enters the commit of its unit: no action stands before the unit commit, and the report names the patch on its unit', () => {
    expect(BRIEF_IMPLEMENTATION_WORKFLOW.commitScope.beforeStepCommit).toBeNull();
    const units = describedNodes(BRIEF_IMPLEMENTATION_DESCRIPTION).find((n) => n.id === 'units')?.node;
    if (units?.type !== 'forEach') throw new Error('units is not a forEach');
    // The portions (where the builder files) run before the fixes and the unit commit, in the same unit.
    expect(units.body.edges).toEqual(
      expect.arrayContaining([
        { from: 'portions', port: 'next', to: 'fixes' },
        { from: 'fixes', port: 'next', to: 'unitCommit' },
      ]),
    );
    const result = { deviations: [{ kind: 'missing', description: 'x', specProject: 'app-spec', release: '2.1.122', patchPath: 'patches/x.md' }] };
    expect(briefImplementationReportDecisions(runFile([unit({ status: 'committed', result })]))).toEqual([
      'u4: missing — x (patch patches/x.md at app-spec@2.1.122)',
    ]);
  });

  it('[ac:ac-wezel-fixer-przebiegu-brief-implement] [ac:ac-prompt-wezla-fixer-przebiegu-brief-im] the fixer works through the findings of the previous pass, `from: check` first, and files deviations with create_patch', () => {
    const fixer = agent('fixer');
    expect(fixer.contextType).toBe('brief_implementation');
    expect(fixer.prompt).toContain('{{previous.nodes.checks.findings}}');
    expect(fixer.prompt).toContain('{{previous.nodes.verifier.findings}}');
    expect(fixer.prompt).toContain('{{previous.nodes.reviewer.findings}}');
    expect(fixer.prompt).toMatch(/Uwaga `from: check` to wyjście komendy: błąd kodu naprawiasz, także zastany w bazie/);
    expect(fixer.prompt).toMatch(/Odchylenie zgłaszasz `create_patch`/);
    expect(fixer.prompt).toMatch(/Nie wołasz `mark_brief_implemented`/);
    expect(fixer.result).toEqual(agent('builder').result);
  });

  it('[ac:ac-weryfikator-przebiegu-brief-implement] [ac:ac-weryfikator-przebiegu-brief-implement-2] [ac:ac-podwatek-roli-builder-verifier-albo-r] the verifier reads the unit\'s change, asks when it cannot read, and judges covered | gaps', () => {
    const v = agent('verifier');
    expect(v.contextType).toBe('code_reader');
    expect(v.prompt).toMatch(/Niczego nie zapisujesz/);
    expect(v.prompt).toMatch(/gdy lektury nie przeczytasz, pytasz/);
    expect(v.prompt).toContain('Czytasz zmianę unitu (`get_run_diff`, `scope: {{$path}}`)');
    expect(v.prompt).toMatch(/inaczej `gaps` z uwagami: czego brakuje i gdzie/);
    expect(renderRoleInstructions('verifier', message(unit()))).toContain('(`get_run_diff`, `scope: u4`)');
    expect(v.prompt).toMatch(/Naprawa błędu checka spoza celu nie jest odchyleniem/);
    expect(v.result).toMatchObject({ required: ['verdict', 'findings'], properties: { verdict: { enum: ['covered', 'gaps'] } } });
  });

  it('[ac:ac-recenzent-przebiegu-brief-implementat] [ac:ac-przy-review-false-unit-przechodzi-z-v] the reviewer judges the quality: approve | changes, each finding with its place', () => {
    const r = agent('reviewer');
    expect(r.contextType).toBe('code_reader');
    expect(r.prompt).toMatch(/`approve` albo `changes` z uwagami, każda z miejscem i tym, co zamiast/);
    expect(r.prompt).toMatch(/zmianę pliku, od którego zależą komendy projektu, zgłaszasz uwagą/);
    expect(r.result).toMatchObject({ required: ['verdict', 'findings'], properties: { verdict: { enum: ['approve', 'changes'] } } });
  });

  it('[ac:ac-audytor-przebiegu-brief-implementatio] [ac:ac-rola-sprawdzajaca-calosc-w-przebiegu] the auditor compares the brief with the whole run and does not mark the brief', () => {
    const a = agent('auditor');
    expect(a.contextType).toBe('code_reader');
    expect(a.prompt).toMatch(/`get_run_diff` bez `scope`/);
    expect(a.prompt).toMatch(/Briefu nie oznaczasz/);
    expect(a.prompt).not.toMatch(/wywołaj `mark_brief_implemented`/i);
    expect(a.result).toMatchObject({ required: ['verdict', 'findings'], properties: { verdict: { enum: ['complete', 'incomplete'] } } });
  });

  it('[ac:ac-flaga-implemented-postawiona-przez-au] [section:zz8f1kjj] finalize marks the brief of the run, and only finalize calls mark_brief_implemented', () => {
    const f = agent('finalize');
    expect(f.contextType).toBe('brief_implementation');
    expect(f.prompt).toBe('Wywołaj `mark_brief_implemented` dla briefu `{{input.brief}}`. Niczego poza tym nie zmieniaj.');
    const callers = describedNodes(BRIEF_IMPLEMENTATION_DESCRIPTION).filter(
      ({ node }) => node.type === 'context-agent' && /mark_brief_implemented/.test(node.prompt) && !/Nie wołasz `mark_brief_implemented`|Briefu nie oznaczasz/.test(node.prompt),
    );
    expect(callers.map((c) => c.id)).toEqual(['finalize']);
  });
});

describe('the first message of a role thread is its node\'s prompt, filled (M65 zz8f1kjj)', () => {
  it('[section:zz8f1kjj] the builder of a portion: the unit, the portion, its scope, whether it is the last one', () => {
    const first = renderRoleInstructions('builder', message(unit(), 'p1'));
    expect(first).toContain('Budujesz porcję `p1` unitu `M65: the node graph`.');
    expect(first).toContain('Cel: the run is a node graph');
    expect(first).toContain('Zakres: the description');
    expect(first).toContain('Ostatnia porcja unitu: false');
    expect(first).toContain('"release": "2.1.122"');
    expect(first).not.toMatch(/\{\{/);
    expect(renderRoleInstructions('builder', message(unit(), 'p2'))).toContain('Ostatnia porcja unitu: true');
  });

  it('[section:zz8f1kjj] the engine\'s first pass of a unit (round 1) runs the builder of a portion, never the fixer', () => {
    const first = unit({ round: 1 });
    expect(nodeOfRole('builder', first)).toBe('builder');
    const text = renderRoleInstructions('builder', message(first, 'p1'));
    expect(text).toContain('Budujesz porcję `p1` unitu `M65: the node graph`.');
    expect(text).toContain('Zakres: the description');
    expect(text).not.toMatch(/\{\{/);
    // A step `fix-<n>` of the whole assessment has no portion: its builder is the fixer.
    expect(nodeOfRole('builder', { id: 'fix-1', round: 1 })).toBe('fixer');
  });

  it('[ac:ac-prompt-wezla-fixer-przebiegu-brief-im] [ac:ac-czerwony-check-po-porcjach-unitu-prze] a round of fixes runs the fixer\'s prompt with the findings of the previous pass, the check\'s among them', () => {
    const step = unit({
      round: 2,
      findings: [
        { from: 'check', text: 'npm run typecheck: src/a.ts(3,1): error TS2304' },
        { from: 'verifier', text: 'src/b.ts:1 the endpoint is missing' },
      ],
    });
    expect(nodeOfRole('builder', step)).toBe('fixer');
    const text = renderRoleInstructions('builder', message(step));
    expect(text).toContain('Poprawiasz unit `M65: the node graph` (przejście 1).');
    expect(text).toContain('- npm run typecheck: src/a.ts(3,1): error TS2304');
    expect(text).toContain('- src/b.ts:1 the endpoint is missing');
    expect(text).not.toMatch(/\{\{/);
  });

  it('[section:zz8f1kjj] the verifier and reviewer name the unit\'s instance; the planner and auditor the run', () => {
    expect(renderRoleInstructions('verifier', message(unit()))).toContain('`scope: u4`');
    expect(renderRoleInstructions('reviewer', message(unit()))).toContain('Recenzujesz unit `M65: the node graph`.');
    expect(renderRoleInstructions('planner', message(null))).toContain('przebieg `2-1-121-to-2-1-122`');
    expect(renderRoleInstructions('auditor', message(null))).toContain('Audytujesz przebieg `2-1-121-to-2-1-122`.');
  });

  it('[section:zz8f1kjj] finalize names the brief\'s path; `all.nodes` and unknown paths stay for the engine', () => {
    expect(renderNodePrompt(nodePrompt('finalize'), message(null))).toBe(
      'Wywołaj `mark_brief_implemented` dla briefu `2-1-121-to-2-1-122.md`. Niczego poza tym nie zmieniaj.',
    );
    expect(renderNodePrompt('{{all.nodes.builder.deviations}} {{wave.title}}', message(null))).toBe('{{all.nodes.builder.deviations}} {{wave.title}}');
  });

  it('[section:zz8f1kjj] every role of the declaration is instructed by the render of its node', () => {
    const whole = new Set(['planner', 'auditor', 'finalize']);
    for (const r of BRIEF_IMPLEMENTATION_WORKFLOW.roles) {
      if (r.instructions.kind !== 'template') throw new Error('expected a template');
      expect(r.instructions.render?.(message(whole.has(r.name) ? null : unit(), 'p1'))).toBe(
        renderRoleInstructions(r.name as 'planner', message(whole.has(r.name) ? null : unit(), 'p1')),
      );
    }
  });
});

describe('the node finalize (M65 zz8f1kjj, spec-operation mark-brief-implemented)', () => {
  let marked: BriefRef[];
  let spec: BriefImplementationSpec;
  beforeEach(() => {
    marked = [];
    spec = {
      readBrief: async () => ({ body: '# Brief', origin: null, implemented: false }),
      markImplemented: async (ref) => {
        marked.push(ref);
      },
    };
    registerBriefImplementationSpec(DIR, spec);
  });
  afterEach(() => unregisterBriefImplementationSpec(DIR));

  const committed = () => [unit({ status: 'committed' })];

  it('[ac:ac-rola-sprawdzajaca-calosc-w-przebiegu] [ac:ac-flaga-implemented-postawiona-przez-au] after the verdict complete the engine runs the context agent finalize; it is done once the brief reads implemented', async () => {
    const file = runFile(committed(), { verdict: 'complete', findings: [] });
    const final = BRIEF_IMPLEMENTATION_WORKFLOW.closing.finalRole!;
    expect(final).toBe(FINALIZE_ROLE_DECLARATION);
    expect(final.role).toBe('finalize');
    expect(BRIEF_IMPLEMENTATION_WORKFLOW.roles.find((r) => r.name === 'finalize')).toMatchObject({ kind: 'writing', contextType: 'brief_implementation' });
    expect(final.when(file)).toBe(true);
    await expect(final.done(ctx, file)).resolves.toBe(false);
    // The agent's mark_brief_implemented sets the flag; the engine reads it from the brief, not from the result.
    spec.readBrief = async () => ({ body: '# Brief', origin: null, implemented: true });
    await expect(final.done(ctx, file)).resolves.toBe(true);
    expect(marked).toEqual([]);
    expect(BRIEF_IMPLEMENTATION_WORKFLOW.closing.actions).toEqual([]);
  });

  it('[ac:ac-werdykt-incomplete-roli-auditor-zosta] [ac:ac-przebieg-brief-implementation-z-werdy] at incomplete it does not run: the brief stays pending', () => {
    const final = FINALIZE_ROLE_DECLARATION;
    expect(final.when(runFile(committed(), { verdict: 'incomplete', findings: [{ file: 'a.ts', line: 1, text: 'missing' }] }))).toBe(false);
    expect(final.when(runFile(committed()))).toBe(false);
  });

  it('[ac:ac-wezel-finalize-ktory-nie-oznaczyl-bri] a brief that cannot be read counts as not marked, and the question of no-changes names it', async () => {
    spec.readBrief = async () => {
      throw new Error("brief '2-1-121-to-2-1-122.md' not found");
    };
    const file = runFile(committed(), { verdict: 'complete', findings: [] });
    await expect(FINALIZE_ROLE_DECLARATION.done(ctx, file)).resolves.toBe(false);
    expect(FINALIZE_ROLE_DECLARATION.question(file)).toContain('2-1-121-to-2-1-122.md');
  });
});
