/**
 * 2.1.113 — M63 (Plan Execution) — the message templates of the roles of the
 * `plan-execution` workflow (M63 `2yo19q7x`, `07rjyjk3`), verbatim from the
 * code-snippets `szablon-wiadomosci-plan-execution-planner`,
 * `szablon-wiadomosci-plan-execution-executor` and
 * `szablon-wiadomosci-plan-execution-reviewer`, and how they are filled.
 *
 * 2.1.122 (M63 `2yo19q7x`, code-snippet `opis-workflow-plan-execution`): the
 * executor's template is the prompt of both the `executor` and the `fixer` (a
 * step of fixes after the review, `fix-<n>`); a point that would change
 * `applied` of any plan, write `.gitignore` or `config.json`, or remove or move
 * the plan's file is handed back in `outOfScope[]` instead of being done — the
 * former unconditional ban on those writes is gone.
 *
 * The template language is the snippets' own: `{{name}}` is a variable and
 * `{{#name}}…{{/name}}` a block kept only when `name` is non-empty. A variable
 * the template names and the run has no value for renders empty.
 */
import { HUMAN_DECISION_OPERATIONS } from '../operations/human-decision.js';
import { workflowStepsInOrder, type WorkflowStep } from '../../shared/workflow-runs.js';
import type { WorkflowRoleMessageContext } from '../workflows/declaration.js';

export const PLANNER_TEMPLATE_SNIPPET = 'szablon-wiadomosci-plan-execution-planner';
export const EXECUTOR_TEMPLATE_SNIPPET = 'szablon-wiadomosci-plan-execution-executor';
export const REVIEWER_TEMPLATE_SNIPPET = 'szablon-wiadomosci-plan-execution-reviewer';

export const PLANNER_TEMPLATE = `Jesteś planerem wykonania przypiętego planu \`{{planPath}}\` (przebieg \`{{runId}}\`).

Przeczytaj plan w całości (\`get_plan\`) i podziel go na etapy. Niczego nie zapisuj.

Zasady podziału:
- etap to spójna porcja zapisów, którą jeden wątek wykona i która zamyka się jednym commitem;
- tnij wzdłuż granic modułów i zachowuj kolejność wpisów planu;
- etap wskazuje sekcje planu po kotwicach (\`sections[]\`); sekcja wraz z poddrzewem należy do dokładnie jednego etapu;
- sekcje bez działania (intencja, obraz stanu, decyzje, rozwidlenia) kieruj do \`context[]\`, nie do etapu;
- sekcje bez zapisu (weryfikacja) przypisz do osobnego etapu; jego wykonawca odda wynik z \`confirmNoChanges: true\`;
- każdy etap ma \`goal\`: jedno zdanie o tym, co po nim jest prawdą w specyfikacji.
{{#instruction}}

Instrukcja od człowieka: {{instruction}}
Podziel od nowa wyłącznie sekcje etapów, które nie są \`committed\`: {{pendingSections}}.
{{/instruction}}

Wynik oddaj narzędziem \`submit_result\`; przed oddaniem możesz go sprawdzić \`validate_result\`. Jeśli wynik wróci z \`problems[]\`, popraw go w tej samej turze.`;

export const EXECUTOR_TEMPLATE = `Jesteś wykonawcą etapu \`{{stepId}}\` przypiętego planu \`{{planPath}}\` (przebieg \`{{runId}}\`, runda {{round}}).

Cel etapu: {{goal}}
Sekcje planu do wykonania: {{sections}}
Cały plan czytaj jako kontekst; wykonuj wyłącznie sekcje tego etapu. \`get_my_step\` zwraca etap i uwagi z poprzednich rund.
{{#findings}}

Uwagi do poprawienia w tej rundzie:
{{findings}}
{{/findings}}

Zasady:
- działasz autonomicznie: nie zadajesz pytań; każdą decyzję, którą podejmujesz za człowieka, zapisujesz w \`decisions[]\` wyniku;
- nie wykonujesz operacji: {{humanDecisionOperations}}; punkt, który ich wymaga, oddajesz w \`outOfScope[]\`;
- nie zapisujesz niczego w innym projekcie i nie prosisz o to przez \`ask\`; taki punkt oddajesz w \`outOfScope[]\` z projektem docelowym;
- nie wołasz \`mark_plan_applied\` ani \`run_remote\`; punkt, który wymagałby zmiany \`applied\` któregoś planu, zapisu \`.gitignore\` albo \`config.json\`, usunięcia albo przeniesienia pliku planu, oddajesz w \`outOfScope[]\` zamiast go wykonać;
- nie zapisujesz w korzeniu wydań; treść planu wolno ci poprawić, ale nie usuwaj kotwic sekcji;
- nie commitujesz: commit etapu robi pętla.

Wynik oddaj narzędziem \`submit_result\` ze \`status: finished\`, a gdy przerywasz przed końcem — \`stopped-early\`. Etap bez zmian oddaj z \`confirmNoChanges: true\`.`;

export const REVIEWER_TEMPLATE = `Jesteś recenzentem wykonania przypiętego planu \`{{planPath}}\` (przebieg \`{{runId}}\`, runda recenzji {{reviewRound}}).

Oceń całą zmianę od bazy przebiegu (\`get_run_diff\` bez \`stepId\`); przegląd etapów daje \`get_run_overview\`. Niczego nie zapisujesz.

Oceniasz w trzech osiach:
1. Pokrycie planu: każdy wpis planu jest wykonany albo oddany w \`outOfScope\` któregoś etapu.
2. Spójność: referencje i kotwice (\`check_consistency\`) oraz audyty typów encji dostępne w tej turze.
3. Zgodność ze stylem specyfikacji: jeśli w tej turze jest subagent oceniający zapisaną zmianę specyfikacji, deleguj mu tę ocenę i przenieś jego odchylenia do uwag.

Werdykt \`approve\`, gdy zmiana pokrywa plan i nie ma uwag do poprawienia; \`changes\`, gdy są — każda uwaga w \`findings[]\` wskazuje miejsce i to, co ma być zamiast.

Wynik oddaj narzędziem \`submit_result\`.`;

/** Fills `template`: blocks by the emptiness of their variable, then the variables. */
export function renderRoleTemplate(template: string, vars: Readonly<Record<string, string | null | undefined>>): string {
  const blocks = template.replace(/\{\{#(\w+)\}\}\n?([\s\S]*?)\{\{\/\1\}\}\n?/g, (_m, name: string, inner: string) =>
    vars[name] ? inner : '',
  );
  return blocks.replace(/\{\{(\w+)\}\}/g, (_m, name: string) => vars[name] ?? '');
}

/** The operations of the catalog of human decisions (M43 `rp99fpc1`), by name. */
export function humanDecisionOperationsList(): string {
  return Object.keys(HUMAN_DECISION_OPERATIONS)
    .map((name) => `\`${name}\``)
    .join(', ');
}

function anchorsOf(step: WorkflowStep): string[] {
  const s = step.fields.sections;
  return Array.isArray(s) ? s.filter((x): x is string => typeof x === 'string' && x.length > 0) : [];
}

function anchorList(anchors: readonly string[]): string {
  return anchors.length > 0 ? anchors.map((a) => `\`${a}\``).join(', ') : '—';
}

/** The planner's message; with a person's answer it re-divides the sections of the steps not `committed`. */
export function renderPlannerMessage(m: WorkflowRoleMessageContext): string {
  const pending = workflowStepsInOrder(m.file.steps)
    .filter((s) => s.status !== 'committed')
    .flatMap(anchorsOf);
  return renderRoleTemplate(PLANNER_TEMPLATE, {
    planPath: m.file.input.path,
    runId: m.file.id,
    instruction: m.instruction,
    pendingSections: anchorList(pending),
  });
}

/** The executor's message for its stage (or a step of fixes after the review). */
export function renderExecutorMessage(m: WorkflowRoleMessageContext): string {
  const step = m.step;
  const goal = step && typeof step.fields.goal === 'string' && step.fields.goal.trim() ? step.fields.goal : step?.title ?? '';
  const findings = step && step.findings.length > 0 ? step.findings.map((f) => `- (${f.from}) ${f.text}`).join('\n') : '';
  return renderRoleTemplate(EXECUTOR_TEMPLATE, {
    stepId: step?.id ?? '',
    planPath: m.file.input.path,
    runId: m.file.id,
    round: String(step?.round ?? 1),
    goal,
    sections: step ? anchorList(anchorsOf(step)) : '—',
    findings,
    humanDecisionOperations: humanDecisionOperationsList(),
  });
}

/** The reviewer's message; the review round is the one being run (the rounds so far plus one). */
export function renderReviewerMessage(m: WorkflowRoleMessageContext): string {
  return renderRoleTemplate(REVIEWER_TEMPLATE, {
    planPath: m.file.input.path,
    runId: m.file.id,
    reviewRound: String(m.file.reviewRound + 1),
  });
}
