/**
 * 2.1.115 — M65 (Brief Implementation) — `## Workflow (L22)` (`kr027fcn`) put
 * into code: the declaration of the workflow `brief-implementation`, executed
 * by the M66 engine and registered in its registry (`../workflows/registry.ts`).
 * The loop, the run file, the step commit, the waiting, the report, the lock
 * and the role sub-threads are the engine's; the module brings only what the
 * engine has not: the brief's model, the unit's fields and the nodes that file
 * patches and mark the brief (M65 `5zaq4wxl`).
 *
 * 2.1.121 (release delta 2.1.120 → 2.1.121):
 *  - **Workflow** (`zz8f1kjj`): input — a brief (`brief`) of the run's own
 *    project, its file a path in that project's `briefs` root; commits in the
 *    code repository (`kod`); the run id is the brief's file name without its
 *    extension (the engine adds `-2`, `-3` only with `--new`).
 *  - **Start refusals** (`cu4ywshv`): none of its own.
 *  - **Roles** (`y25ecgwj`): `planner` (planning), `builder` (writing, with
 *    `get_run_diff`), `verifier` and `reviewer` (step-assessing) and `auditor`
 *    (whole-assessing, `complete` → dalej, `incomplete` → dalej), with no
 *    pinned artifact — 2.1.122: the reading nodes (planner, verifier,
 *    reviewer) in `code_reader` threads, builder and auditor in
 *    `brief_implementation` threads — instructed by the
 *    first message (`./role-instructions.ts`; 2.1.122: the host skill
 *    `brief-implementation` is gone), results checked against the `result`
 *    of the node in the description (`../workflows/result-schema.ts`; 2.1.122: the
 *    separate role result schemas are gone). The role tools' mount is `implementation-tools`'
 *    (M65 `1zgve19j`): the builder files deviations with `create_patch`.
 *    2.1.122 (M65 `zz8f1kjj`): every role's first message is the prompt of its
 *    node in the description (`./role-instructions.ts`); the auditor reads only
 *    (`code_reader`) and does not mark the brief.
 *  - **Step model** (`yh3s05bw`): `grupa` (wave) → `krok` (unit) → `część`
 *    (portion); a unit's `read` names a declared specification project and
 *    one of its releases. 2.1.122 (M65 `u8q0d4zj`): the module's plan
 *    validator is gone — the planner checks the conditions of its plan itself
 *    (unique ids, `dependsOn` backward, `read` present in its release, a
 *    portion per unit, at most 64 KB of reading per portion), as its prompt says.
 *  - **Step run** (`q3lmevyu`): checks `implementation.checks`, step
 *    assessments `verifier` and `reviewer` (off with `review: false`), whole
 *    assessment `auditor`, rounds `maxRounds`, gates `gates` (`wave` →
 *    `grupa`, `unit` → `krok`, `none`). 2.1.129 (M65 `t7fw7nwq`): `review`,
 *    `maxRounds` and `gates` are the template's settings, chosen at start.
 *  - **Commit scope** (`r6r3dhno`): subject = the unit's title; no action
 *    before a step commit — a patch the builder filed enters the commit of its
 *    step because the step changed its file. `Ścieżki` and `Brudny zakres przy
 *    starcie` are gone (the engine computes what a run commits).
 *  - **Waiting** (`6kzde6pu`): 2.1.122 — none of its own: the reasons
 *    `brief-empty` and `spec-unreadable` are gone; a node that cannot go on
 *    asks a role question.
 *  - **Closing** (`8z4hrk73`): done after the auditor's whole assessment.
 *    2.1.122 (M65 `zz8f1kjj`): the auditor's turn ends with the commit
 *    `Audit <run id>` (node `auditCommit`); after the verdict `complete` the
 *    context agent of the node `finalize` ({@link FINALIZE_ROLE_DECLARATION},
 *    the engine's closing role) calls `mark_brief_implemented` and the flag
 *    enters the close commit `Brief <path> implemented` (node `closeCommit`);
 *    a `finalize` that did not mark the brief is `waiting: no-changes`. At
 *    `incomplete` the brief stays pending and the run ends with
 *    `endReason: incomplete`; a rejected gate ends it with `stopped-at-gate`
 *    (the engine's port `reject`).
 *  - **Report** (`1wchm3xq`): `decisions` — the patches the builder filed in
 *    the units the verifier accepted, and the auditor's verdict; `conflicts` —
 *    at `incomplete`, what the auditor found missing. A person's answers go to
 *    neither.
 */
import path from 'node:path';
import { BRIEF_IMPLEMENTATION_CONTEXT_TYPE } from '../../shared/implementations.js';
import {
  workflowStepsInOrder,
  type WorkflowGroup,
  type WorkflowRunFile,
  type WorkflowRunInput,
  type WorkflowStep,
} from '../../shared/workflow-runs.js';
import { MODULE_REQUIREMENTS } from '../project-types/module-requirements.js';
import type {
  WorkflowDeclaration,
  WorkflowFinalRole,
  WorkflowLevel,
  WorkflowRole,
  WorkflowStartContext,
  WorkflowStartRefusal,
  WorkflowWaitingReason,
} from '../workflows/declaration.js';
import { relativeArtifactPath } from '../workflows/declaration.js';
import { describedNodes, type WorkflowDescription } from '../workflows/description.js';
import BRIEF_IMPLEMENTATION_DESCRIPTION_FILE from './brief-implementation.json' with { type: 'json' };
import { briefImplementationSpecFor, type BriefContent, type BriefRef } from './brief-spec.js';
import { nodeResultSchema, schemaProblems } from '../workflows/result-schema.js';
import {
  FINALIZE_ROLE,
  ROLE_INSTRUCTIONS,
  renderRoleInstructions,
  roleInstructionSnippet,
  type BriefImplementationRoleName,
} from './role-instructions.js';

/** The name of the engine's code declaration that executes the template's descriptions. */
export const BRIEF_IMPLEMENTATION_WORKFLOW_NAME = 'brief-implementation';

/**
 * 2.1.122 (M65 `zz8f1kjj`, L22 `nproes48`) — the description `c4s-workflow/1` of the
 * workflow. 2.1.129 (M65 `zz8f1kjj` `### Szablon`): the file `./brief-implementation.json` of the
 * host package is the exact content of the code-snippet `opis-workflow-brief-implementation` —
 * the TEMPLATE the template catalog loads (`../workflow-templates/workflow-templates.ts`); it has
 * no `name` (the schema refuses it), so the engine's declaration keeps it with its own name. The
 * code does not rewrite it, it loads it: the node graph planner → waves/units/portions builder → the fix loop (`checks` first,
 * a red check reruns the pass through `fixer`, then `verifier` and, with the setting `review`,
 * `reviewer`) → unit commit → gates → auditor → audit commit → `finalize` → close commit. The
 * registry (`../workflows/registry.ts`) checks it when the server starts, together with the rest
 * of the declaration below; a description that fails the check keeps the workflow out of the registry.
 */
export const BRIEF_IMPLEMENTATION_DESCRIPTION: WorkflowDescription = {
  ...(BRIEF_IMPLEMENTATION_DESCRIPTION_FILE as unknown as Omit<WorkflowDescription, 'name'>),
  name: BRIEF_IMPLEMENTATION_WORKFLOW_NAME,
};

/** The code-snippet the description is the content of. */
export const DESCRIPTION_SNIPPET = 'opis-workflow-brief-implementation';

/** `Wejście`: the artifact kind of the input. */
export const BRIEF_INPUT_KIND = 'brief';

/**
 * The keys of `Przebieg kroku`. `Checki` is the L17 key `implementation.checks`; 2.1.129 (M65
 * `t7fw7nwq`, M66 `84y3pgo2`): the others are the template's `settings` — `review`, `maxRounds`,
 * `gates` — whose values the run's `settings` carries from its start, not project settings.
 */
export const IMPLEMENTATION_CHECKS_KEY = 'implementation.checks';
export const IMPLEMENTATION_REVIEW_KEY = 'review';
export const IMPLEMENTATION_MAX_ROUNDS_KEY = 'maxRounds';
export const IMPLEMENTATION_GATES_KEY = 'gates';

/** 2.1.121 (M65 `y25ecgwj`): the role assessing the whole run. */
export const AUDITOR_ROLE = 'auditor';

// ── Workflow ──────────────────────────────────────────────────────────────────

/**
 * `Identyfikator przebiegu`: the brief's file name without its extension
 * (`<nazwa>.md` → `<nazwa>`). A further run of the same brief gets `-2`, `-3`
 * from the engine, and only on an explicit request of a new run (`--new`).
 */
export function briefImplementationRunId(input: WorkflowRunInput): string {
  const base = path.posix.basename(input.path.replace(/\\/g, '/'));
  return base.endsWith('.md') ? base.slice(0, -'.md'.length) : base;
}

/** The brief a run implements: the input's project (the run's own) and path. */
export function briefOf(ctx: Pick<WorkflowStartContext, 'input'>): BriefRef {
  return { projectId: ctx.input.projectId, path: ctx.input.path };
}

/**
 * 2.1.122 (M65 `1zgve19j`) — `Wejście.read`: the input brief as `get_run_input`
 * hands it to the planner and the auditor (body, origin, implemented), read
 * through the project's port; it refuses as `get-brief` does.
 */
export async function readBriefInput(ctx: Pick<WorkflowStartContext, 'projectDir' | 'input'>): Promise<BriefContent> {
  return briefImplementationSpecFor(ctx.projectDir).readBrief(briefOf(ctx));
}

// ── Odmowy startu ─────────────────────────────────────────────────────────────

/** M65 `cu4ywshv`: the workflow has no start refusal of its own. */
const START_REFUSALS: WorkflowStartRefusal[] = [];

// ── Role ──────────────────────────────────────────────────────────────────────

/**
 * 2.1.122 (M65 `1zgve19j`, M62): the context type a node runs in, as the description names it. A
 * node that only reads (planner, verifier, reviewer, auditor) is a `code_reader` thread — code-tools
 * and, with its step pin, workflow-tools, but no `implementation-tools`. A node that writes is a
 * `brief_implementation` thread with the whole set: the builder (and the fixer, its round of fixes).
 * The brief's flag is no longer the auditor's: the node `finalize` sets it ({@link FINALIZE_ROLE_DECLARATION}).
 */
export const CODE_READER_CONTEXT_TYPE = 'code_reader';

/** The context type of a context-agent node of the description. */
function nodeContextType(node: string): string {
  const found = BRIEF_IMPLEMENTATION_DESCRIPTION.nodes[node];
  if (found?.type === 'context-agent') return found.contextType;
  throw new Error(`brief-implementation: the description has no top-level context-agent node ${node}`);
}

function roleRow(
  name: BriefImplementationRoleName,
  kind: WorkflowRole['kind'],
  contextType: string,
  roleTools: readonly string[],
  verdicts: WorkflowRole['verdicts'],
): WorkflowRole {
  return {
    name,
    kind,
    contextType,
    pinnedArtifact: null,
    // 2.1.122 (M65 `zz8f1kjj`, `rcs4dsha`): the first message is the prompt of the role's node in the
    // description (the builder's round of fixes: the `fixer`'s), filled for the thread.
    instructions: {
      kind: 'template',
      snippet: roleInstructionSnippet(name),
      template: ROLE_INSTRUCTIONS[name],
      render: (message) => renderRoleInstructions(name, message),
    },
    roleTools,
    // 2.1.122 (M65 `zz8f1kjj`): the result is the `result` of the role's node in the description
    // (the builder's round of fixes hands the same shape as the `fixer`).
    resultSchema: {
      snippet: `${DESCRIPTION_SNIPPET} · nodes.${name}.result`,
      validate: (result) => schemaProblems(nodeResultSchema(BRIEF_IMPLEMENTATION_DESCRIPTION, name), result),
    },
    verdicts,
  };
}

const ROLES: WorkflowRole[] = [
  // 2.1.122 (M65 `1zgve19j`): the input brief is read with the engine's `get_run_input`
  // (`Wejście.read` below), now that `get_brief` left `implementation-tools`.
  roleRow('planner', 'planning', nodeContextType('planner'), ['get_run_input', 'get_run_overview'], null),
  roleRow('builder', 'writing', BRIEF_IMPLEMENTATION_CONTEXT_TYPE, ['get_run_diff'], null),
  roleRow('verifier', 'step-assessing', CODE_READER_CONTEXT_TYPE, [], { covered: 'next', gaps: 'round' }),
  roleRow('reviewer', 'step-assessing', CODE_READER_CONTEXT_TYPE, [], { approve: 'next', changes: 'round' }),
  // 2.1.121 (M65 `y25ecgwj`): both verdicts lead on — `incomplete` leaves the brief pending.
  // 2.1.122 (M65 `1zgve19j`, `zz8f1kjj`): the auditor reads only — a `code_reader` node.
  roleRow('auditor', 'whole-assessing', nodeContextType('auditor'), ['get_run_input'], { complete: 'next', incomplete: 'next' }),
  // 2.1.122 (M65 `zz8f1kjj`): the context agent of the node `finalize` — a `brief_implementation`
  // thread run by the engine at closing ({@link FINALIZE_ROLE_DECLARATION}); it writes only the flag.
  roleRow(FINALIZE_ROLE, 'writing', nodeContextType(FINALIZE_ROLE), [], null),
];

// ── Model kroków ──────────────────────────────────────────────────────────────

const isObject = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v);

/**
 * The skeleton the planner's `{ waves[] }` carries, as the engine's raw step
 * nodes: a wave is a group (`id`, `title`), a unit a step (`id`, `title` and
 * the fields `goal`, `dependsOn[]`, `read[]`), a portion a part (`id`, `scope`).
 * Anything not of that shape is left as it is, for the engine to report.
 */
export function briefPlanSkeleton(result: Record<string, unknown>): unknown {
  const waves = result.waves;
  if (!Array.isArray(waves)) return waves;
  return waves.map((w) => {
    if (!isObject(w)) return w;
    const units = Array.isArray(w.units) ? w.units : [];
    return {
      id: w.id,
      ...(typeof w.title === 'string' ? { title: w.title } : {}),
      steps: units.map((u) => {
        if (!isObject(u)) return u;
        const portions = Array.isArray(u.portions) ? u.portions : [];
        return {
          id: u.id,
          ...(typeof u.title === 'string' ? { title: u.title } : {}),
          goal: u.goal,
          dependsOn: u.dependsOn,
          read: u.read,
          parts: portions.map((p) => (isObject(p) ? { id: p.id, scope: p.scope } : p)),
        };
      }),
    };
  });
}

/**
 * 2.1.122 (M65 `u8q0d4zj`, `zz8f1kjj`): the module has no plan validator any more. The planner's
 * result is checked only against the `result` of its node in the description; the conditions of a
 * plan (unique ids, `dependsOn` only backward in wave order, every `read` present in the release it
 * names, an entity refused by the payload upgrade counting as absent, a portion per unit, at most
 * 64 KB of section content per portion) are the planner's to check, as its prompt says.
 */
export const BRIEF_PLAN_RULES: readonly string[] = [];

// ── Przebieg kroku ────────────────────────────────────────────────────────────

/** The setting `gates`: `wave` is the level `grupa`, `unit` the level `krok`, `none` no gate. */
export function briefGateLevels(value: unknown): readonly WorkflowLevel[] {
  if (value === 'wave') return ['group'];
  if (value === 'unit') return ['step'];
  return [];
}

/** The `commit` node of the description after the fixes of a unit. */
export const UNIT_COMMIT_NODE = 'unitCommit';

/**
 * 2.1.122 (M65 `zz8f1kjj`): whether the port `empty` of the node `unitCommit` has an edge in
 * its container — then a unit that changed nothing passes on without a commit and without
 * `waiting` (the engine's `stepRun.emptyStepPassesOn`).
 */
export function unitCommitEmptyLeadsOn(desc: WorkflowDescription = BRIEF_IMPLEMENTATION_DESCRIPTION): boolean {
  const container = describedNodes(desc).find(
    (n) => (n.node.type === 'forEach' || n.node.type === 'loop') && n.node.body?.nodes?.[UNIT_COMMIT_NODE]?.type === 'commit',
  );
  if (!container || (container.node.type !== 'forEach' && container.node.type !== 'loop')) return false;
  return (container.node.body.edges ?? []).some((e) => e.from === UNIT_COMMIT_NODE && e.port === 'empty');
}

/** The `wait` nodes of the description the gates are: after a unit and after a wave. */
export const UNIT_GATE_NODE = 'unitGate';
export const WAVE_GATE_NODE = 'waveGate';

/** The `question` of a gate node of the description (nested in `waves`/`units`), by id. */
function describedGateQuestion(id: string): string {
  const found = describedNodes(BRIEF_IMPLEMENTATION_DESCRIPTION).find((n) => n.id === id);
  const question = found?.node.type === 'wait' ? found.node.question : undefined;
  if (typeof question !== 'string') throw new Error(`brief-implementation: the description has no gate node ${id} with a question`);
  return question;
}

/**
 * 2.1.122 (M65 `zz8f1kjj`, M66 `qkwk4tui`): the question of a gate — the `question` of the node
 * `unitGate` (`{{unit.title}}`) or, after the last unit of a wave, `waveGate` (`{{wave.title}}`);
 * the engine adds the answers `approve` and `reject`.
 */
export function briefGateQuestion(_file: WorkflowRunFile, step: WorkflowStep, group: WorkflowGroup | null): string {
  const template = describedGateQuestion(group ? WAVE_GATE_NODE : UNIT_GATE_NODE);
  const unitTitle = step.title?.trim() || step.id;
  const waveTitle = group ? group.title?.trim() || group.id : '';
  return template.replace(/\{\{\s*([^{}\s]+)\s*\}\}/g, (whole, p: string) =>
    p === 'unit.title' ? unitTitle : p === 'wave.title' ? waveTitle : whole,
  );
}

// ── Zakres commitu ────────────────────────────────────────────────────────────

/** `Temat`: the unit's title. */
export function briefImplementationSubject(file: WorkflowRunFile, stepId: string): string {
  const step = workflowStepsInOrder(file.steps).find((s) => s.id === stepId);
  return step?.title?.trim() || stepId;
}

// ── Powody waiting ────────────────────────────────────────────────────────────

/**
 * 2.1.122 (M65 `6kzde6pu`, `zz8f1kjj`): no reason of its own. The reasons `brief-empty` and
 * `spec-unreadable` are gone: an empty brief or an unreadable specification is a question of the
 * planner (`role-question`), and the person's answer goes back to it with the question.
 */
const WAITING_REASONS: WorkflowWaitingReason[] = [];

// ── Raport ────────────────────────────────────────────────────────────────────

/** A deviation as the builder (or the fixer) hands it in `deviations[]` (the description's `result`). */
export interface NodeDeviation {
  kind: string;
  description: string;
  specProject?: string;
  release?: string;
  patchPath?: string;
}

const nonEmpty = (v: unknown): string | null => (typeof v === 'string' && v.trim() !== '' ? v : null);

/** The deviations of an accepted builder or fixer result; `[]` when none. */
export function nodeDeviationsOf(result: Record<string, unknown> | null | undefined): NodeDeviation[] {
  if (!result || !Array.isArray(result.deviations)) return [];
  return result.deviations.flatMap((d): NodeDeviation[] => {
    if (!isObject(d)) return [];
    const kind = nonEmpty(d.kind);
    const description = nonEmpty(d.description);
    if (kind === null || description === null) return [];
    const specProject = nonEmpty(d.specProject);
    const release = nonEmpty(d.release);
    const patchPath = nonEmpty(d.patchPath);
    return [
      {
        kind,
        description,
        ...(specProject !== null ? { specProject } : {}),
        ...(release !== null ? { release } : {}),
        ...(patchPath !== null ? { patchPath } : {}),
      },
    ];
  });
}

/** The auditor's verdicts, as the `result` of its node in the description lists them. */
const AUDITOR_VERDICTS: readonly string[] = (() => {
  const props = nodeResultSchema(BRIEF_IMPLEMENTATION_DESCRIPTION, AUDITOR_ROLE).properties;
  const e = isObject(props) && isObject(props.verdict) ? props.verdict.enum : undefined;
  return Array.isArray(e) ? e.filter((x): x is string => typeof x === 'string') : ['complete', 'incomplete'];
})();

/**
 * The auditor's verdict and findings out of the accepted whole result; `null` when none. A finding
 * is a string (the description's `result`) or, as the engine admits it, an object with `text`.
 */
export function auditorVerdictOf(result: Record<string, unknown> | null | undefined): { verdict: string; findings: string[] } | null {
  if (!result || typeof result.verdict !== 'string' || !AUDITOR_VERDICTS.includes(result.verdict)) return null;
  const findings = Array.isArray(result.findings)
    ? result.findings.flatMap((f): string[] => {
        if (typeof f === 'string') return f.trim() !== '' ? [f] : [];
        if (!isObject(f)) return [];
        const text = nonEmpty(f.text);
        if (text === null) return [];
        const file = nonEmpty(f.file);
        const line = typeof f.line === 'number' && f.line > 0 ? `:${f.line}` : '';
        return [file !== null ? `${file}${line}: ${text}` : text];
      })
    : [];
  return { verdict: result.verdict, findings };
}

/**
 * `Raport` → `decisions` (M65 `1wchm3xq`, 2.1.121; 2.1.122: the description's
 * `outputs.decisions`, the deviations of the builder and the fixer): the patches
 * filed in the units the verifier accepted — the `deviations` of the accepted
 * result of every committed unit (a unit commits only after its assessments
 * let it through), in plan order, one line each:
 * `<unit>: <kind> — <description> (patch <path> at <spec>@<release>)`, or
 * `(not filed)` when filing failed — and then the auditor's verdict. The
 * person's answers (the file's `decisions[]`) are not read.
 */
export function briefImplementationReportDecisions(file: WorkflowRunFile): string[] {
  const patches = workflowStepsInOrder(file.steps)
    .filter((s) => s.status === 'committed')
    .flatMap((s) =>
      nodeDeviationsOf(s.result).map((d) => {
        const where = d.specProject && d.release ? ` at ${d.specProject}@${d.release}` : '';
        return `${s.id}: ${d.kind} — ${d.description} (${d.patchPath ? `patch ${d.patchPath}${where}` : `not filed${where}`})`;
      }),
    );
  const audit = auditorVerdictOf(file.wholeResult);
  return audit ? [...patches, `${AUDITOR_ROLE}: ${audit.verdict}`] : patches;
}

/**
 * `Raport` → `conflicts` (M65 `1wchm3xq`, 2.1.121): at the auditor's
 * `incomplete`, what it found missing (its `findings[]`), because the brief
 * stays pending and the report says why; empty otherwise.
 */
export function briefImplementationReportConflicts(file: WorkflowRunFile): string[] {
  const audit = auditorVerdictOf(file.wholeResult);
  if (!audit || audit.verdict !== 'incomplete') return [];
  return audit.findings.length > 0 ? audit.findings : [`${AUDITOR_ROLE}: the brief is not realised in full`];
}

// ── Zamknięcie ───────────────────────────────────────────────────────────────

/** The node of the description that marks the brief. */
export const FINALIZE_NODE = FINALIZE_ROLE;

/** The `commit` and `end` nodes of the description the engine's closing follows. */
export const AUDIT_COMMIT_NODE = 'auditCommit';
export const CLOSE_COMMIT_NODE = 'closeCommit';
export const INCOMPLETE_END_NODE = 'incomplete';

const describedNode = (id: string): Record<string, unknown> => {
  const node = (BRIEF_IMPLEMENTATION_DESCRIPTION.nodes as Record<string, unknown>)[id];
  if (!isObject(node)) throw new Error(`brief-implementation: the description has no top-level node ${id}`);
  return node;
};

/** The `subject` of a `commit` node of the description, its `{{run.id}}` and `{{input.brief}}` filled. */
export function describedCommitSubject(node: string, file: Pick<WorkflowRunFile, 'id' | 'input'>): string {
  const subject = describedNode(node).subject;
  if (typeof subject !== 'string') throw new Error(`brief-implementation: the node ${node} has no subject`);
  return subject.replace(/\{\{\s*([^{}\s]+)\s*\}\}/g, (whole, path: string) =>
    path === 'run.id' ? file.id : path === 'input.brief' ? file.input.path : whole,
  );
}

/** The `reason` of the `end` node `incomplete`. */
export const INCOMPLETE_END_REASON: string = (() => {
  const reason = describedNode(INCOMPLETE_END_NODE).reason;
  return typeof reason === 'string' ? reason : 'incomplete';
})();

const auditComplete = (file: WorkflowRunFile) => auditorVerdictOf(file.wholeResult)?.verdict === 'complete';

/**
 * 2.1.122 (M65 `zz8f1kjj`, M66 `st109le9`, spec-operation `mark-brief-implemented`) — the node
 * `finalize`: after the auditor's verdict `complete` the engine runs the context agent of the node
 * (role `finalize`, a `brief_implementation` thread) whose prompt has it call
 * `mark_brief_implemented` for the run's brief; its turn's change — the flag — enters the close
 * commit. The operation counts as done when the brief reads `implemented: true`; otherwise the run
 * waits with `no-changes`, and the answer runs the node again. At `incomplete` it does not run.
 */
export const FINALIZE_ROLE_DECLARATION: WorkflowFinalRole = {
  role: FINALIZE_ROLE,
  when: auditComplete,
  done: async (ctx) => {
    try {
      return (await readBriefInput(ctx)).implemented === true;
    } catch {
      return false;
    }
  },
  question: (file) =>
    `The node ${FINALIZE_NODE} did not mark the brief ${file.input.path} as implemented. Run it again (with what instruction), or set the flag by hand with \`c4s mark-brief-implemented\`?`,
};

/** The close commit's subject: `Brief <path> implemented` when the brief was finalized, else the engine's. */
export function briefImplementationCloseSubject(file: WorkflowRunFile): string | undefined {
  return !file.endReason && auditComplete(file) ? describedCommitSubject(CLOSE_COMMIT_NODE, file) : undefined;
}

/** The `endReason` at closing: `incomplete` after the auditor's verdict `incomplete`. */
export function briefImplementationEndReason(file: WorkflowRunFile): string | null {
  return auditorVerdictOf(file.wholeResult)?.verdict === 'incomplete' ? INCOMPLETE_END_REASON : null;
}

// ── the declaration ───────────────────────────────────────────────────────────

export const BRIEF_IMPLEMENTATION_WORKFLOW: WorkflowDeclaration = {
  workflow: {
    name: BRIEF_IMPLEMENTATION_WORKFLOW_NAME,
    // 2.1.121 (M65 `zz8f1kjj`): the brief of the run's own project, in its `briefs` root.
    input: {
      kind: BRIEF_INPUT_KIND,
      project: 'current',
      file: { description: "the brief file, as a path relative to this project's briefs directory", pathOf: relativeArtifactPath },
      // 2.1.122 (M65 `1zgve19j`): what `get_run_input` answers — the brief read in the run's own project.
      read: readBriefInput,
    },
    // 2.1.122: the repository of the commits is the description's `commitRepository` (`code`).
    commitRepository: BRIEF_IMPLEMENTATION_DESCRIPTION.commitRepository,
    runId: briefImplementationRunId,
  },
  startRefusals: START_REFUSALS,
  roles: ROLES,
  stepModel: {
    levels: ['group', 'step', 'part'],
    stepFields: ['title', 'goal', 'dependsOn', 'read', 'scope'],
    // 2.1.122 (M65 `u8q0d4zj`): no plan validator of the module — the planner checks its plan.
    planRules: BRIEF_PLAN_RULES,
    skeletonOf: briefPlanSkeleton,
    validatePlan: () => [],
  },
  stepRun: {
    checksKey: IMPLEMENTATION_CHECKS_KEY,
    stepAssessments: [{ role: 'verifier' }, { role: 'reviewer', disabledBy: IMPLEMENTATION_REVIEW_KEY }],
    wholeAssessment: { role: AUDITOR_ROLE },
    maxRoundsKey: IMPLEMENTATION_MAX_ROUNDS_KEY,
    gatesKey: IMPLEMENTATION_GATES_KEY,
    gateLevels: briefGateLevels,
    gateQuestion: briefGateQuestion,
    // 2.1.122 (M65 `zz8f1kjj`): the node `auditCommit` — `Audit <run id>`.
    wholeAssessmentCommit: { subject: (file) => describedCommitSubject(AUDIT_COMMIT_NODE, file) },
    // 2.1.122 (M65 `zz8f1kjj`): `unitCommit`/`empty` → `unitGateOn` — an empty unit goes on.
    emptyStepPassesOn: unitCommitEmptyLeadsOn(),
  },
  // 2.1.121 (M65 `r6r3dhno`): no action before a step commit.
  commitScope: {
    subject: briefImplementationSubject,
    beforeStepCommit: null,
  },
  posture: [],
  waitingReasons: WAITING_REASONS,
  closing: {
    // `done`: after the auditor's whole assessment (the engine reaches closing only then).
    done: (file) => {
      const steps = workflowStepsInOrder(file.steps);
      return steps.length > 0 && steps.every((s) => s.status === 'committed');
    },
    // 2.1.122 (M66 `st109le9`): no closing action — the node `finalize` is a context agent.
    actions: [],
    finalRole: FINALIZE_ROLE_DECLARATION,
    subject: (file) => briefImplementationCloseSubject(file) ?? `Close of workflow run ${file.id}`,
    endReason: briefImplementationEndReason,
  },
  report: {
    kind: 'own',
    decisions: briefImplementationReportDecisions,
    conflicts: briefImplementationReportConflicts,
  },
  // 2.1.129 (module dependencies: M65 no longer requires M26): the legacy key is named here with
  // its default only; its L17 row lives with the settings module (`../settings/implementation-checks-field.ts`).
  settingsFields: [{ key: IMPLEMENTATION_CHECKS_KEY, default: [] }],
  // M65 `kku0ujzx` (L19 `Moduł wymaga`): the workflow exists only in a project with `code-write`.
  requires: [...MODULE_REQUIREMENTS.M65!],
  // 2.1.122 (M65 `zz8f1kjj`): the description loaded from the host package's file.
  description: BRIEF_IMPLEMENTATION_DESCRIPTION,
};
