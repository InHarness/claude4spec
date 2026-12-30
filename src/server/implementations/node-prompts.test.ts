/**
 * 2.1.122 — M65 (Brief Implementation) `### Opis` (`zz8f1kjj`): the prompts and results of the
 * nodes of the description `brief-implementation`, the first message every role thread gets from
 * them (`./role-instructions.ts`) and the node `finalize` that marks the brief. 2.1.129 (M66
 * `j50xaclv`): there is no code declaration — the run of `finalize` is the graph's
 * (`./brief-implementation-run.test.ts`).
 */
import { describe, expect, it } from 'vitest';
import { describedNodes, type WorkflowDescription, type WorkflowDescriptionNode } from '../workflows/description.js';
import { nodeResultSchema, schemaProblems } from '../workflows/result-schema.js';
import { nodePrompt } from './role-instructions.js';
import { BRIEF_IMPLEMENTATION_DESCRIPTION } from './workflow.js';
import BRIEF_IMPLEMENTATION_QUICK_FILE from './brief-implementation-quick.json' with { type: 'json' };

/** The template `brief-implementation-quick` (M65 `bvxnzz2u`), kept with its slug as its name. */
const BRIEF_IMPLEMENTATION_QUICK_DESCRIPTION: WorkflowDescription = {
  ...(BRIEF_IMPLEMENTATION_QUICK_FILE as unknown as Omit<WorkflowDescription, 'name'>),
  name: 'brief-implementation-quick',
};

/** The snippet `opis-workflow-brief-implementation-quick-prompt-part-planner` (app-spec 2.2.18), without its final newline. */
const PART_PLANNER_PROMPT = [
  'You split a brief into parts for implementation (run `{{run.id}}`). You write nothing.',
  '',
  '`get_run_input` gives the brief, and `get_spec_project_scope` gives the specification releases in scope with their change lists. You do not read page or entity content: the builder of each part reads it. Report an empty brief with a question with reason `brief-empty`, and a missing release or a specification that is not ready with a question with reason `spec-unreadable`. When the human tells you to end, return empty `parts`.',
  '',
  "Split the brief into parts in implementation order (the brief's own split is a hint). A part is one module or one topic with at most about 20 criteria and entities, so that one builder turn can implement it; split a larger topic into consecutive parts. Every criterion and every entity of the brief goes into the `scope` of exactly one part, and `scope.sections` points at the brief sections the part comes from. `goal` says what the part delivers, and `title` is its commit subject. Part ids are unique and short.",
].join('\n');

/** The snippet `opis-workflow-brief-implementation-quick-prompt-part-builder` (app-spec 2.2.18), without its final newline. */
const PART_BUILDER_PROMPT = [
  'You implement part `{{part.id}}` ("{{part.title}}") of run `{{run.id}}` in the code repository.',
  'Part goal: {{part.goal}}',
  'Part scope: {{part.scope}}',
  '',
  '`get_run_input` gives the brief, and `get_spec_project_scope` gives the specification releases. Read the specification only in those releases and only within the part scope: the brief sections, criteria and entities it names, and what they reference. Earlier parts are already committed.',
  '',
  'Implement the part so that every criterion in its scope holds, using the code write tools and the commands from `list_commands`. Run the `check` commands before you finish.',
  '- Do not write lockfiles, generated files or binary files; when the part needs one, ask with a reason.',
  '- Report a deviation from the brief with `create_patch`, naming the project and release you read, only for a release that is wrong by the patch rule, and return it in `deviations`. Do not work around in code what you cannot do with your tools.',
  '- Do not call `mark_brief_implemented`.',
  '- When the work does not fit in this turn, end with status `stopped-early`; the audit picks up what is left.',
].join('\n');

/** The snippet `opis-workflow-brief-implementation-quick-prompt-part-fixer` (app-spec 2.2.18), without its final newline. */
const PART_FIXER_PROMPT = [
  'You fix part `{{part.id}}` ("{{part.title}}") of run `{{run.id}}`, pass {{loop.round}}.',
  'Part goal: {{part.goal}}',
  'Part scope: {{part.scope}}',
  'Failed checks:',
  '{{previous.nodes.partChecks.findings}}',
  '',
  'Fix the code so that the checks pass, within the part scope. A check error is command output: fix code errors, and ask with a reason when the cause is a missing dependency, tool or network. Read the specification only in the releases from `get_spec_project_scope` and only within the part scope. Run the `check` commands before you finish.',
  '- Do not weaken a check, and do not write lockfiles, generated files or binary files; ask with a reason instead.',
  '- Report a deviation from the brief with `create_patch` only for a release that is wrong by the patch rule, and return it in `deviations`.',
  '- Do not call `mark_brief_implemented`.',
  '- When the work does not fit in this turn, end with status `stopped-early`.',
].join('\n');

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
  // 2.2.47: mounted next to the command tools.
  'get_command_output',
]);

/** The snippet `opis-workflow-brief-implementation-prompt-wave-planner` (app-spec 2.2.18), without its final newline. */
const WAVE_PLANNER_PROMPT = [
  'You plan wave `{{wave.id}}` ("{{wave.title}}") of run `{{run.id}}`. You write nothing.',
  'Wave goal: {{wave.goal}}',
  'Wave scope: {{wave.scope}}',
  '',
  '`get_run_input` gives the brief, and `get_spec_project_scope` gives the specification releases. Read the specification only in those releases and only within the wave scope. You see the changes of earlier waves through `get_run_diff` without `scope`: call it with `stat: true` first, and read content only for the files you need.',
  '',
  "Split the wave scope into units and portions. Every criterion and every entity of the wave scope goes into exactly one unit. A unit's `read` points at pages with anchors and at entities, each with its project and release. A unit's `title` is its commit subject.",
  '',
  'Check these yourself, because the engine does not:',
  '- unit ids are unique and start with `{{wave.id}}`, and portion ids are unique within their unit;',
  '- `dependsOn` points only at earlier units of this wave, so it makes no cycle;',
  '- everything in `read` exists in its release, and an entity refused by a payload upgrade counts as missing;',
  '- every unit has a portion;',
  "- a unit's `read`, split into portions, is at most 64 KB of section content per portion.",
  '',
  'When the wave scope cannot be split into units, ask with a reason. Never return an empty list of units.',
].join('\n');

type AgentNode = Extract<WorkflowDescriptionNode, { type: 'context-agent' }>;
const agent = (id: string): AgentNode => {
  const found = describedNodes(BRIEF_IMPLEMENTATION_DESCRIPTION).find((n) => n.id === id)?.node;
  if (found?.type !== 'context-agent') throw new Error(`${id} is not a context-agent node`);
  return found;
};

describe('the prompts of the nodes of brief-implementation (M65 zz8f1kjj)', () => {
  it('[ac:ac-planer-przebiegu-brief-implementation] [ac:ac-planer-przebiegu-brief-implementation-2] [ac:ac-planer-przebiegu-brief-implementation-3] the planner puts every criterion and entity in exactly one wave and asks instead of a plan it cannot make', () => {
    const p = agent('planner').prompt;
    expect(p).toContain('Każde kryterium i każda encja briefu trafia do `scope` dokładnie jednej fali');
    expect(p).toMatch(/Identyfikatory fal są unikalne/);
    expect(p).toMatch(/Treści stron i encji nie czytasz i nie sprawdzasz lektury/);
    expect(p).toMatch(/brak wydania albo niegotową specyfikację pytaniem/);
    expect(p).toMatch(/Gdy człowiek każe zakończyć, oddaj puste `waves`/);
    expect(p).toMatch(/Niczego nie zapisujesz/);
    expect(agent('planner').result).toMatchObject({ required: ['waves'] });
  });

  it('[section:atirhbai] [section:y25ecgwj] 2.2.18: the wave planner\'s prompt is the snippet word for word', () => {
    expect(agent('wavePlanner').prompt).toBe(WAVE_PLANNER_PROMPT);
  });

  it('[ac:ac-planer-fali-przebiegu-brief-implement] the wave planner puts every criterion and every entity of the wave scope in exactly one unit', () => {
    const w = agent('wavePlanner').prompt;
    expect(w).toContain('Split the wave scope into units and portions. Every criterion and every entity of the wave scope goes into exactly one unit.');
    expect(w).toContain('Wave scope: {{wave.scope}}');
  });

  it('[ac:ac-planer-fali-przebiegu-brief-implement-2] [ac:ac-planer-fali-przebiegu-brief-implement-3] the wave planner gives unique unit ids starting with the wave id and portion ids unique within their unit', () => {
    expect(agent('wavePlanner').prompt).toContain('- unit ids are unique and start with `{{wave.id}}`, and portion ids are unique within their unit;');
  });

  it('[ac:ac-planer-fali-przebiegu-brief-implement-4] the wave planner asks with a reason about a scope it cannot split and never hands an empty list of units', () => {
    const w = agent('wavePlanner');
    expect(w.prompt).toContain('When the wave scope cannot be split into units, ask with a reason. Never return an empty list of units.');
    expect(w.result).toMatchObject({ required: ['units'], properties: { units: { minItems: 1 } } });
  });

  it('[ac:ac-walidator-planu-brief-implementation-2] [ac:ac-walidator-planu-brief-implementation-3] the wave planner points dependsOn only at earlier units of this wave, so there is no cycle', () => {
    expect(agent('wavePlanner').prompt).toContain('- `dependsOn` points only at earlier units of this wave, so it makes no cycle;');
  });

  it('[ac:ac-walidator-planu-brief-implementation-4] [ac:ac-walidator-planu-brief-implementation-7] [ac:ac-walidator-planu-brief-implementation-10] the wave planner names only releases of the spec scope, checks every read exists there and counts a rejected entity as missing', () => {
    const w = agent('wavePlanner').prompt;
    expect(w).toContain('`get_spec_project_scope` gives the specification releases. Read the specification only in those releases and only within the wave scope.');
    expect(w).toContain('- everything in `read` exists in its release, and an entity refused by a payload upgrade counts as missing;');
  });

  it('[ac:ac-walidator-planu-brief-implementation-5] every unit has a portion: the prompt says so and the result schema refuses a unit without one', () => {
    const w = agent('wavePlanner');
    expect(w.prompt).toContain('- every unit has a portion;');
    expect(w.result).toMatchObject({ properties: { units: { items: { required: expect.arrayContaining(['portions']), properties: { portions: { minItems: 1 } } } } } });
    const unit = { id: 'w1-u1', title: 't', goal: 'g', dependsOn: [], read: [] };
    const schema = nodeResultSchema(BRIEF_IMPLEMENTATION_DESCRIPTION, 'wavePlanner');
    expect(schemaProblems(schema, { units: [{ ...unit, portions: [] }] }).length).toBeGreaterThan(0);
    expect(schemaProblems(schema, { units: [{ ...unit, portions: [{ id: 'p1', scope: 's' }] }] })).toEqual([]);
  });

  it('[ac:ac-walidator-planu-brief-implementation-6] the wave planner keeps the reading per portion at 64 KB of section content', () => {
    expect(agent('wavePlanner').prompt).toContain('- a unit\'s `read`, split into portions, is at most 64 KB of section content per portion.');
  });

  it('[section:atirhbai] 2.2.18: the unit conditions of the plan belong to the wave planner, not the run planner', () => {
    const p = agent('planner').prompt;
    expect(p).not.toMatch(/dependsOn/);
    expect(p).not.toMatch(/64 KB/);
    expect(p).not.toMatch(/\bunity\b|porcje/);
    expect(p).not.toMatch(/porcj/);
    expect(p).not.toMatch(/upgrade/);
    expect(p).not.toMatch(/`read`/);
  });

  it('[ac:ac-builder-przebiegu-brief-implementatio] [ac:ac-builder-przebiegu-brief-implementatio-2] [ac:ac-builder-przebiegu-brief-implementatio-4] the builder works in its portion, asks when it cannot read or build, runs checks in the last portion', () => {
    const p = agent('builder').prompt;
    expect(p).toMatch(/Kod zmieniasz tylko w zakresie porcji/);
    expect(p).toMatch(/Gdy lektury nie przeczytasz albo porcji nie zrealizujesz, pytasz/);
    expect(p).toMatch(/W ostatniej porcji przed końcem uruchom komendy rodzaju `check`/);
    expect(p).toMatch(/Czego nie zrobisz narzędziami, nie obchodzisz w kodzie: gdy unit bez tego nie przejdzie, pytasz/);
    expect(p).toMatch(/Checka nie osłabiasz/);
  });

  it('[ac:ac-builder-przebiegu-brief-implementatio-5] the builder does not file a patch for work it did not do in its portion', () => {
    const p = agent('builder').prompt;
    expect(p).toMatch(/tylko gdy release jest niepoprawny/);
    expect(p).toMatch(/Praca, której w porcji nie zrobisz, nie jest patchem/);
    expect(p).toMatch(/gdy praca nie mieści się w turze, oddaj `status: stopped-early`/);
  });

  it('[ac:ac-builder-przebiegu-brief-implementatio-6] [ac:ac-builder-przebiegu-brief-implementatio-7] the builder asks about a lockfile without a refreshing command and about a binary file to add, instead of a deviation', () => {
    const p = agent('builder').prompt;
    expect(p).toMatch(/Lockfile i plik generowany odświeża tylko komenda z zestawu; bez niej taką zmianę, jak każdy plik binarny do dodania, zgłaszasz pytaniem/);
    expect(p).not.toMatch(/zmiana jest odchyleniem/);
  });

  it('[ac:ac-builder-przebiegu-brief-implementatio-8] the builder asks when the unit goal needs a check change', () => {
    expect(agent('builder').prompt).toMatch(/Checka nie osłabiasz; gdy cel unitu wymaga zmiany checka, pytasz/);
  });

  it('[ac:ac-fixer-przebiegu-brief-implementation] [ac:ac-fixer-przebiegu-brief-implementation-2] the fixer stops early with stopped-early and files no patch for a remark it did not fix', () => {
    const p = agent('fixer').prompt;
    expect(p).toMatch(/Gdy praca nie mieści się w turze, oddaj `status: stopped-early`/);
    expect(p).toMatch(/zgłaszasz tylko, gdy release jest niepoprawny/);
    expect(p).toMatch(/uwaga, której nie naprawisz, nie jest patchem/);
    expect(p).toMatch(/gdy unit bez nich nie przejdzie, pytasz/);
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
    expect(p).toMatch(/`create_patch` zgłaszasz w tej turze, z projektem i wydaniem/);
    expect(p).toMatch(/bez `patchPath`, gdy zgłoszenie zawiodło/);
    expect(p).toMatch(/Nie wołasz `mark_brief_implemented`/);
    expect(agent('builder').result).toEqual({
      type: 'object',
      required: ['deviations'],
      properties: { deviations: { type: 'array', items: { type: 'object', required: ['kind', 'description'] } } },
    });
  });

  it('[ac:ac-porazka-create-patch-nie-zatrzymuje-k] a failed create_patch does not stop the builder: its result with a deviation without `patchPath` is accepted and the report says the patch was not filed', () => {
    const result = {
      status: 'finished',
      deviations: [{ kind: 'drift', description: 'the tool takes stepId, not scope', specProject: 'app-spec', release: '2.1.122' }],
    };
    expect(schemaProblems(nodeResultSchema(BRIEF_IMPLEMENTATION_DESCRIPTION, 'builder'), result)).toEqual([]);
    expect(BRIEF_IMPLEMENTATION_DESCRIPTION.outputs?.decisions).toEqual(expect.arrayContaining(['all.nodes.builder.deviations']));
  });

  it('[ac:ac-patch-zgloszony-przez-buildera-jest-w] a patch the builder filed enters a commit under its unit\'s instance prefix: the first commit after the portions is a fixer pass\'s commit or the unit commit, both inside the unit, and the report names the patch on its unit', () => {
    const units = describedNodes(BRIEF_IMPLEMENTATION_DESCRIPTION).find((n) => n.id === 'units')?.node;
    if (units?.type !== 'forEach') throw new Error('units is not a forEach');
    // The portions (where the builder files) run before the fixes and the unit commit, in the same unit.
    expect(units.body.edges).toEqual(
      expect.arrayContaining([
        { from: 'portions', port: 'next', to: 'fixes' },
        { from: 'fixes', port: 'next', to: 'unitCommit' },
      ]),
    );
    // The only commit node of the unit's fix loop is the fixer pass's commit, so its path lies under the unit.
    const fixes = units.body.nodes.fixes;
    if (fixes?.type !== 'loop') throw new Error('fixes is not a loop');
    expect(Object.entries(fixes.body.nodes).filter(([, n]) => n.type === 'commit').map(([id]) => id)).toEqual(['fixCommit']);
    expect(Object.entries(units.body.nodes).filter(([, n]) => n.type === 'commit').map(([id]) => id)).toEqual(['unitCommit']);
    expect(BRIEF_IMPLEMENTATION_DESCRIPTION.outputs?.decisions).toEqual(
      expect.arrayContaining(['all.nodes.builder.deviations', 'all.nodes.fixer.deviations', 'all.nodes.remedy.deviations']),
    );
  });

  it('[ac:ac-wezel-fixer-przebiegu-brief-implement] [ac:ac-prompt-wezla-fixer-przebiegu-brief-im] the fixer works through the findings of the previous pass, `from: check` first, and files deviations with create_patch', () => {
    const fixer = agent('fixer');
    expect(fixer.contextType).toBe('brief_implementation');
    expect(fixer.prompt).toContain('{{previous.nodes.checks.findings}}');
    expect(fixer.prompt).toContain('{{previous.nodes.verifier.findings}}');
    expect(fixer.prompt).toContain('{{previous.nodes.reviewer.findings}}');
    expect(fixer.prompt).toMatch(/Uwaga `from: check` to wyjście komendy: błąd kodu naprawiasz, także zastany w bazie/);
    expect(fixer.prompt).toMatch(/`create_patch` z projektem i wydaniem, które czytałeś, zgłaszasz/);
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
    expect(v.prompt).toMatch(/Naprawa błędu checka spoza celu nie jest odchyleniem/);
  });

  it('[ac:ac-weryfikator-przebiegu-brief-implement-3] the verifier counts a code gap described by a run patch as a gap', () => {
    const v = agent('verifier');
    expect(v.prompt).toMatch(/Brak w kodzie jest luką także wtedy, gdy opisuje go patch przebiegu/);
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
    // [ac:ac-audytor-przebiegu-brief-implementatio-3] a code gap described by a run patch gives `incomplete`.
    expect(a.prompt).toMatch(/Brak w kodzie jest brakiem także wtedy, gdy opisuje go patch przebiegu/);
    expect(a.result).toMatchObject({ required: ['verdict', 'findings'], properties: { verdict: { enum: ['complete', 'incomplete'] } } });
  });

  it('[ac:ac-flaga-implemented-postawiona-przez-au] [section:zz8f1kjj] finalize marks the brief of the run, and only finalize calls mark_brief_implemented', () => {
    expect(nodePrompt('finalize')).toBe(agent('finalize').prompt);
    const f = agent('finalize');
    expect(f.contextType).toBe('brief_implementation');
    expect(f.prompt).toBe('Wywołaj `mark_brief_implemented` dla briefu `{{input.brief}}`. Niczego poza tym nie zmieniaj.');
    const callers = describedNodes(BRIEF_IMPLEMENTATION_DESCRIPTION).filter(
      ({ node }) => node.type === 'context-agent' && /mark_brief_implemented/.test(node.prompt) && !/Nie wołasz `mark_brief_implemented`|Briefu nie oznaczasz/.test(node.prompt),
    );
    expect(callers.map((c) => c.id)).toEqual(['finalize']);
  });
});

describe('the part planner of brief-implementation-quick (M65 bvxnzz2u, l14rt3hc, y25ecgwj)', () => {
  const partPlanner = (): AgentNode => {
    const found = describedNodes(BRIEF_IMPLEMENTATION_QUICK_DESCRIPTION).find((n) => n.id === 'partPlanner')?.node;
    if (found?.type !== 'context-agent') throw new Error('partPlanner is not a context-agent node');
    return found;
  };
  const part = (id: string, criteria: string[], entities: string[]) => ({ id, title: `t ${id}`, goal: 'g', scope: { sections: ['s'], criteria, entities } });

  it('[section:bvxnzz2u] [section:y25ecgwj] 2.2.18: the part planner\'s prompt is the snippet word for word', () => {
    expect(partPlanner().prompt).toBe(PART_PLANNER_PROMPT);
  });

  it('[ac:ac-planer-czesci-przebiegu-brief-impleme] the part planner puts every criterion and every entity of the brief in the scope of exactly one part', () => {
    const p = partPlanner();
    expect(p.prompt).toContain('Every criterion and every entity of the brief goes into the `scope` of exactly one part');
    expect(p.result).toMatchObject({
      required: ['parts'],
      properties: { parts: { items: { required: expect.arrayContaining(['id', 'scope']), properties: { scope: { required: ['sections', 'criteria', 'entities'] } } } } },
    });
    const schema = nodeResultSchema(BRIEF_IMPLEMENTATION_QUICK_DESCRIPTION, 'partPlanner');
    expect(schemaProblems(schema, { parts: [part('p1', ['ac:a'], ['code-snippet:x']), part('p2', ['ac:b'], [])] })).toEqual([]);
    expect(schemaProblems(schema, { parts: [{ id: 'p1', title: 't', goal: 'g', scope: { sections: [] } }] }).length).toBeGreaterThan(0);
  });

  it('[ac:ac-planer-czesci-przebiegu-brief-impleme-2] [section:l14rt3hc] the part planner reads no page or entity content: only get_run_input and get_spec_project_scope, in a code_reader context', () => {
    const p = partPlanner();
    expect(p.contextType).toBe('code_reader');
    expect(p.prompt).toContain('You do not read page or entity content: the builder of each part reads it.');
    expect(p.prompt).toContain('You write nothing.');
    const tools = [...p.prompt.matchAll(/`([a-z]+(?:_[a-z]+)+)`/g)].map((m) => m[1]);
    expect(new Set(tools)).toEqual(new Set(['get_run_input', 'get_spec_project_scope']));
    expect(p.prompt).not.toMatch(/spec_project_release_(show|diff)|get_page|get_entity/);
  });

  it('[ac:ac-planer-czesci-przebiegu-brief-impleme-3] the part planner hands parts with unique ids', () => {
    expect(partPlanner().prompt).toContain('Part ids are unique and short.');
  });
});

describe('the part builder and the part fixer of brief-implementation-quick (M65 bvxnzz2u, y25ecgwj, 2ck3fng9)', () => {
  const quickAgent = (id: string): AgentNode => {
    const found = describedNodes(BRIEF_IMPLEMENTATION_QUICK_DESCRIPTION).find((n) => n.id === id)?.node;
    if (found?.type !== 'context-agent') throw new Error(`${id} is not a context-agent node`);
    return found;
  };
  const deviationsResult = {
    type: 'object',
    required: ['deviations'],
    properties: { deviations: { type: 'array', items: { type: 'object', required: ['kind', 'description'] } } },
  };

  it('[section:bvxnzz2u] [section:y25ecgwj] 2.2.18: the part builder\'s and the part fixer\'s prompts are the snippets word for word, in brief_implementation, with deviations', () => {
    expect(quickAgent('partBuilder').prompt).toBe(PART_BUILDER_PROMPT);
    expect(quickAgent('partFixer').prompt).toBe(PART_FIXER_PROMPT);
    for (const id of ['partBuilder', 'partFixer']) {
      expect(quickAgent(id).contextType).toBe('brief_implementation');
      expect(quickAgent(id).result).toEqual(deviationsResult);
      const schema = nodeResultSchema(BRIEF_IMPLEMENTATION_QUICK_DESCRIPTION, id);
      expect(schemaProblems(schema, { deviations: [] })).toEqual([]);
      expect(schemaProblems(schema, { deviations: [{ kind: 'patch', description: 'd' }] })).toEqual([]);
      expect(schemaProblems(schema, {}).length).toBeGreaterThan(0);
      expect(schemaProblems(schema, { deviations: [{ kind: 'patch' }] }).length).toBeGreaterThan(0);
    }
  });

  it('[ac:ac-builder-czesci-przebiegu-brief-implem] the part builder reads the specification only in the releases from get_spec_project_scope and only within the part scope', () => {
    const p = quickAgent('partBuilder').prompt;
    expect(p).toContain('`get_spec_project_scope` gives the specification releases.');
    expect(p).toContain('Read the specification only in those releases and only within the part scope: the brief sections, criteria and entities it names, and what they reference.');
    expect(p).toContain('Part scope: {{part.scope}}');
    expect(p).not.toMatch(/\bcurrent\b|get_page|get_entity/);
  });

  it('[ac:ac-builder-czesci-zglasza-potrzebe-zapis] [section:2ck3fng9] the part builder writes no lockfile, generated file or binary file and asks with a reason instead', () => {
    const p = quickAgent('partBuilder').prompt;
    expect(p).toContain('- Do not write lockfiles, generated files or binary files; when the part needs one, ask with a reason.');
    for (const kind of ['lockfiles', 'generated files', 'binary files']) expect(p).toContain(kind);
    expect(p).not.toMatch(/create_patch[^\n]*(lockfile|generated|binary)/);
  });

  it('[ac:ac-fixer-czesci-zglasza-potrzebe-zapisu] [section:2ck3fng9] the part fixer writes no lockfile, generated file or binary file and asks with a reason instead', () => {
    const p = quickAgent('partFixer').prompt;
    expect(p).toContain('- Do not weaken a check, and do not write lockfiles, generated files or binary files; ask with a reason instead.');
    for (const kind of ['lockfiles', 'generated files', 'binary files']) expect(p).toContain(kind);
    expect(p).toContain('Read the specification only in the releases from `get_spec_project_scope` and only within the part scope.');
    expect(p).not.toMatch(/create_patch[^\n]*(lockfile|generated|binary)/);
  });
});
