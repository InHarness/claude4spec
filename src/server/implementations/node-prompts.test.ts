/**
 * 2.1.122 — M65 (Brief Implementation) `### Opis` (`zz8f1kjj`): the prompts and results of the
 * nodes of the description `brief-implementation`, the first message every role thread gets from
 * them (`./role-instructions.ts`) and the node `finalize` that marks the brief. 2.1.129 (M66
 * `j50xaclv`): there is no code declaration — the run of `finalize` is the graph's
 * (`./brief-implementation-run.test.ts`).
 */
import { describe, expect, it } from 'vitest';
import { describedNodes, type WorkflowDescriptionNode } from '../workflows/description.js';
import { nodeResultSchema, schemaProblems } from '../workflows/result-schema.js';
import { nodePrompt } from './role-instructions.js';
import { BRIEF_IMPLEMENTATION_DESCRIPTION } from './workflow.js';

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

type AgentNode = Extract<WorkflowDescriptionNode, { type: 'context-agent' }>;
const agent = (id: string): AgentNode => {
  const found = describedNodes(BRIEF_IMPLEMENTATION_DESCRIPTION).find((n) => n.id === id)?.node;
  if (found?.type !== 'context-agent') throw new Error(`${id} is not a context-agent node`);
  return found;
};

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
