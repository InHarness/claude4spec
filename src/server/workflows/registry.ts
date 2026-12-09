/**
 * 2.1.113 — M66 (Workflow Runs) — the workflow registry (M66 `j50xaclv`): a
 * code map, workflow name → declaration. A new workflow is the L22 section of
 * its module plus one entry in {@link WORKFLOW_DECLARATIONS}.
 *
 * The registry checks every declaration when it is imported: the count of
 * roles per kind, `krok` among the levels, the settings keys the `Przebieg
 * kroku` fields name, and the existence of every `Typ kontekstu` value. A
 * declaration that fails the check does not enter the registry (a warning
 * names why). Per project, a workflow whose `Typ kontekstu` is not a row of
 * that project's context-type registry does not exist there either, and its
 * start is `422 WORKFLOW_NOT_FOUND` (M66 `8icfbtzp`).
 *
 * Lifetime (M66 `stke4n4t`): `proces`, no key — a code constant without any
 * project's data, built at module import.
 */
import { CONTEXT_TYPE_REGISTRY, projectContextTypeRows } from '../services/context-types/registry.js';
import {
  WORKFLOW_LEVELS,
  WORKFLOW_ROLE_KINDS,
  declaredRunSettings,
  stepRunSettingKeys,
  type WorkflowDeclaration,
  type WorkflowRole,
} from './declaration.js';
import { describedNodes, roleTemplateAllNodesProblems, workflowDescriptionProblems } from './description.js';
import { PLAN_EXECUTION_WORKFLOW } from '../plan-execution/workflow.js';
import { BRIEF_IMPLEMENTATION_WORKFLOW } from '../implementations/workflow.js';

/** The workflow name rule of L22: kebab-case. */
const WORKFLOW_NAME_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

/**
 * Every problem of one declaration against the L22 slice schema and the
 * import-time checks of M66 `j50xaclv`; `[]` when it may enter the registry.
 * `knownContextTypes` defaults to the process-wide context-type registry.
 */
export function workflowDeclarationProblems(
  decl: WorkflowDeclaration,
  knownContextTypes: ReadonlySet<string> = new Set(Object.keys(CONTEXT_TYPE_REGISTRY)),
): string[] {
  const problems: string[] = [];
  const name = decl.workflow?.name;
  if (typeof name !== 'string' || !WORKFLOW_NAME_RE.test(name)) {
    problems.push(`Workflow.Nazwa ${JSON.stringify(name)} is not kebab-case`);
  }
  if (decl.workflow && decl.workflow.commitRepository !== 'spec' && decl.workflow.commitRepository !== 'code') {
    problems.push(`Workflow.Repozytorium commitów must be spec | code`);
  }

  // Odmowy startu: each own code with its status; the engine's codes are not repeated.
  for (const r of decl.startRefusals ?? []) {
    if (!r.code) problems.push('Odmowy startu: a refusal without a code');
    if (!Number.isInteger(r.status) || r.status < 400 || r.status > 599) {
      problems.push(`Odmowy startu: ${r.code} needs an HTTP error status`);
    }
  }

  // Role: the count per kind and every column.
  const roles: readonly WorkflowRole[] = decl.roles ?? [];
  const count = (kind: WorkflowRole['kind']) => roles.filter((r) => r.kind === kind).length;
  if (count('planning') !== 1) problems.push(`Role: exactly one role planująca, got ${count('planning')}`);
  if (count('writing') < 1) problems.push('Role: at least one role pisząca');
  if (count('whole-assessing') > 1) problems.push(`Role: at most one role oceniająca całości, got ${count('whole-assessing')}`);
  const roleNames = new Set<string>();
  for (const role of roles) {
    if (!role.name) problems.push('Role: a row without Rola');
    if (roleNames.has(role.name)) problems.push(`Role: ${role.name} is declared twice`);
    roleNames.add(role.name);
    if (!(WORKFLOW_ROLE_KINDS as readonly string[]).includes(role.kind)) {
      problems.push(`Role: ${role.name} has an unknown Rodzaj ${JSON.stringify(role.kind)}`);
    }
    if (!knownContextTypes.has(role.contextType)) {
      problems.push(`Role: ${role.name} names Typ kontekstu ${JSON.stringify(role.contextType)}, which is not in the context-type registry`);
    }
    // `Przypięty artefakt` (M66 `4wjznbrz`): the engine founds a role thread through the server turn
    // with the step pin and, for `plan_path`, the run's input plan (M63 `2yo19q7x`). The pin must be
    // the one the value's `Wątek` column names, and the input must be a plan; any other artifact
    // (brief/patch path, implementation pin) has no value the engine could pin, so it is refused.
    const pinned = role.pinnedArtifact;
    if (pinned !== null && pinned !== undefined) {
      const row = (CONTEXT_TYPE_REGISTRY as unknown as Record<string, { threadArtifact?: string } | undefined>)[role.contextType];
      if (pinned.pin !== 'plan_path' || pinned.value !== 'input') {
        problems.push(
          `Role: ${role.name} names Przypięty artefakt ${JSON.stringify(pinned)}, which the engine cannot pin to a role thread; it must be — or plan_path = the input plan`,
        );
      } else if (decl.workflow?.input?.kind !== 'plan') {
        problems.push(`Role: ${role.name} pins plan_path to the input, but the workflow's Wejście is not a plan`);
      } else if (row && row.threadArtifact !== 'plan_path') {
        problems.push(`Role: ${role.name} pins plan_path, but the thread of Typ kontekstu ${JSON.stringify(role.contextType)} carries no plan_path`);
      }
    }
    if (!role.instructions) problems.push(`Role: ${role.name} has no Źródło instrukcji`);
    if (!role.resultSchema || typeof role.resultSchema.validate !== 'function') {
      problems.push(`Role: ${role.name} has no Schemat wyniku`);
    }
    const assessing = role.kind === 'step-assessing' || role.kind === 'whole-assessing';
    if (assessing) {
      const verdicts = role.verdicts ? Object.entries(role.verdicts) : [];
      if (verdicts.length === 0) problems.push(`Role: ${role.name} (oceniająca) needs Werdykty → przejście`);
      for (const [verdict, to] of verdicts) {
        if (to !== 'next' && to !== 'round') problems.push(`Role: ${role.name} verdict ${verdict} must lead to dalej | runda`);
      }
    } else if (role.verdicts !== null) {
      problems.push(`Role: ${role.name} is not an assessing role, Werdykty → przejście must be —`);
    }
  }

  // Model kroków: `krok` is mandatory; levels in the order grupa → krok → część.
  const levels = decl.stepModel?.levels ?? [];
  if (!levels.includes('step')) problems.push('Model kroków.Poziomy must contain krok');
  const order = levels.map((l) => WORKFLOW_LEVELS.indexOf(l));
  if (order.some((i) => i < 0) || order.some((i, k) => k > 0 && i <= order[k - 1]!)) {
    problems.push('Model kroków.Poziomy must be a subset of grupa → krok → część, in that order');
  }

  // Przebieg kroku: the roles it names exist with the right kind; its keys are declared by the module's L17.
  const roleOf = (n: string) => roles.find((r) => r.name === n);
  for (const a of decl.stepRun?.stepAssessments ?? []) {
    if (roleOf(a.role)?.kind !== 'step-assessing') problems.push(`Przebieg kroku.Oceny kroku: ${a.role} is not a role oceniająca kroku`);
  }
  const whole = decl.stepRun?.wholeAssessment;
  if (whole && roleOf(whole.role)?.kind !== 'whole-assessing') {
    problems.push(`Przebieg kroku.Ocena całości: ${whole.role} is not a role oceniająca całości`);
  }
  if (!whole && count('whole-assessing') > 0) problems.push('Przebieg kroku.Ocena całości: the role oceniająca całości is never run');
  if (!decl.stepRun?.maxRoundsKey) problems.push('Przebieg kroku.Rundy poprawek must name a settings key');
  // 2.1.129 (M66 `84y3pgo2`): a key is an L17 key of the module or a setting of the template it executes.
  const declaredKeys = new Set([...(decl.settingsFields ?? []).map((f) => f.key), ...Object.keys(declaredRunSettings(decl))]);
  for (const key of decl.stepRun ? stepRunSettingKeys(decl) : []) {
    if (!declaredKeys.has(key)) {
      problems.push(`Przebieg kroku names the settings key ${key}, which neither the module's L17 section nor its template's settings declare`);
    }
  }

  // Zakres commitu. 2.1.121 (M66 `g7e2ozoz`): `Ścieżki` and `Brudny zakres przy starcie` are
  // no longer validated — the engine computes what a run commits.
  const scope = decl.commitScope;
  if (!scope) problems.push('Zakres commitu is missing');
  else if (typeof scope.subject !== 'function') problems.push('Zakres commitu.Temat is missing');

  if (!decl.closing || typeof decl.closing.done !== 'function') problems.push('Zamknięcie.done is missing');
  // 2.1.122 (M66 `st109le9`): the context agent closing the work is a writing role, never the
  // one the steps run (the first writing role).
  const final = decl.closing?.finalRole;
  if (final) {
    const writers = roles.filter((r) => r.kind === 'writing');
    if (roleOf(final.role)?.kind !== 'writing') problems.push(`Zamknięcie.finalRole: ${final.role} is not a role pisząca`);
    else if (writers[0]?.name === final.role) problems.push(`Zamknięcie.finalRole: ${final.role} is the writing role of the steps`);
  }
  if (!decl.report) problems.push('Raport is missing');

  // 2.1.122 (M66 `j50xaclv`): the description `c4s-workflow/1`, when the module carries one —
  // a node id unique across every container; `all.nodes.<id>` naming a node of any container.
  if (decl.description) {
    const desc = decl.description;
    for (const p of workflowDescriptionProblems(desc)) problems.push(`Opis: ${p}`);
    // L22 `nproes48`: the description is the registry entry's source — its name and commit
    // repository are the workflow's, and every `context-agent` names a value of the L15 registry.
    if (desc.name !== decl.workflow?.name) {
      problems.push(`Opis: name ${JSON.stringify(desc.name)} is not the workflow's name ${JSON.stringify(decl.workflow?.name)}`);
    }
    if (decl.workflow && desc.commitRepository !== decl.workflow.commitRepository) {
      problems.push(`Opis: commitRepository ${JSON.stringify(desc.commitRepository)} is not the workflow's ${JSON.stringify(decl.workflow.commitRepository)}`);
    }
    for (const { id, node } of describedNodes(desc)) {
      if (node?.type === 'context-agent' && !knownContextTypes.has(node.contextType)) {
        problems.push(`Opis: node ${id} names contextType ${JSON.stringify(node.contextType)}, which is not in the context-type registry`);
      }
    }
  }
  // The roles are the nodes of a role declaration: `all.nodes.<id>` in a role's template names a declared role.
  for (const p of roleTemplateAllNodesProblems(roles)) problems.push(`Role: ${p}`);
  return problems;
}

/**
 * Builds the registry from declarations: a declaration with problems, or a
 * second one with the same name, is left out with a warning.
 */
export function buildWorkflowRegistry(
  declarations: readonly WorkflowDeclaration[],
  knownContextTypes?: ReadonlySet<string>,
  warn: (message: string) => void = (m) => console.warn(m),
): ReadonlyMap<string, WorkflowDeclaration> {
  const map = new Map<string, WorkflowDeclaration>();
  for (const decl of declarations) {
    const problems = workflowDeclarationProblems(decl, knownContextTypes);
    const name = decl.workflow?.name ?? '?';
    if (problems.length > 0) {
      warn(`[workflows] declaration ${name} left out of the registry: ${problems.join('; ')}`);
      continue;
    }
    if (map.has(name)) {
      warn(`[workflows] declaration ${name} left out of the registry: the name is already registered`);
      continue;
    }
    map.set(name, decl);
  }
  return map;
}

/**
 * The declared workflows. Each workflow module adds its declaration here; the
 * engine itself brings none (M66 `3azq033q`).
 *  - `plan-execution` — M63 `## Workflow (L22)` (`9kptocpv`);
 *  - `brief-implementation` — M65 `## Workflow (L22)` (`kr027fcn`), 2.1.115.
 */
export const WORKFLOW_DECLARATIONS: readonly WorkflowDeclaration[] = [PLAN_EXECUTION_WORKFLOW, BRIEF_IMPLEMENTATION_WORKFLOW];

/** The process-wide registry: name → declaration, checked at import. */
export const WORKFLOW_REGISTRY: ReadonlyMap<string, WorkflowDeclaration> = buildWorkflowRegistry(WORKFLOW_DECLARATIONS);

type CapabilitySet = { has(name: string): boolean };

/**
 * The workflow `name` as one project sees it: the registry's declaration when
 * every `Typ kontekstu` of its roles is a row of the project's context-type
 * registry and the project has every capability of the declaration's
 * `requires`; `null` otherwise — the start then answers `422 WORKFLOW_NOT_FOUND`.
 */
export function findWorkflow(
  name: string,
  capabilities: CapabilitySet,
  registry: ReadonlyMap<string, WorkflowDeclaration> = WORKFLOW_REGISTRY,
): WorkflowDeclaration | null {
  const decl = registry.get(name);
  if (!decl) return null;
  // 2.1.113 — the module's `Moduł wymaga` (L19): a project without one of its capabilities does not have it.
  if ((decl.requires ?? []).some((c) => !capabilities.has(c))) return null;
  const projectValues = new Set<string>(projectContextTypeRows(capabilities).map((r) => r.value));
  return decl.roles.every((r) => projectValues.has(r.contextType)) ? decl : null;
}

/** The names of the workflows one project has, in registry order. */
export function workflowNamesFor(
  capabilities: CapabilitySet,
  registry: ReadonlyMap<string, WorkflowDeclaration> = WORKFLOW_REGISTRY,
): string[] {
  return [...registry.keys()].filter((n) => findWorkflow(n, capabilities, registry) !== null);
}
