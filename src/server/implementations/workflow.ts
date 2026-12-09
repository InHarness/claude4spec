/**
 * 2.1.115 — M65 (Brief Implementation) — `## Workflow (L22)` (`kr027fcn`): the
 * helpers of the workflow `brief-implementation` around its template
 * `./brief-implementation.json`. 2.1.129 (M66 `j50xaclv`, `lp42hwva`): the
 * engine has no code declaration and no code registry any more — a run executes
 * the description of a Workflow project imported from the template; the code
 * declaration (roles, closing role `finalize`, close commit) is gone and what
 * stays here are the reads of the brief, the description's nodes and the report
 * lines. The history below names the declaration's fields as they were.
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
 *    context agent of the node `finalize` calls `mark_brief_implemented` and the flag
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
import {
  workflowStepsInOrder,
  type WorkflowGroup,
  type WorkflowRunFile,
  type WorkflowRunInput,
  type WorkflowStep,
} from '../../shared/workflow-runs.js';
import type { WorkflowLevel, WorkflowStartContext } from '../workflows/declaration.js';
import { describedNodes, type WorkflowDescription } from '../workflows/description.js';
import BRIEF_IMPLEMENTATION_DESCRIPTION_FILE from './brief-implementation.json' with { type: 'json' };
import { briefImplementationSpecFor, type BriefContent, type BriefRef } from './brief-spec.js';
import { nodeResultSchema } from '../workflows/result-schema.js';

/** The slug of the template `brief-implementation`. */
export const BRIEF_IMPLEMENTATION_WORKFLOW_NAME = 'brief-implementation';

/**
 * 2.1.122 (M65 `zz8f1kjj`, L22 `nproes48`) — the description `c4s-workflow/1` of the
 * workflow. 2.1.129 (M65 `zz8f1kjj` `### Szablon`): the file `./brief-implementation.json` of the
 * host package is the exact content of the code-snippet `opis-workflow-brief-implementation` —
 * the TEMPLATE the template catalog loads (`../workflow-templates/workflow-templates.ts`); it has
 * no `name` (the schema refuses it), so the helpers keep it with the template's slug. The
 * code does not rewrite it, it loads it: the node graph planner → waves/units/portions builder → the fix loop (`checks` first,
 * a red check reruns the pass through `fixer`, then `verifier` and, with the setting `review`,
 * `reviewer`) → unit commit → gates → auditor → audit commit → `finalize` → close commit. The
 * template catalog checks it when the process starts (M66 `lp42hwva`).
 */
export const BRIEF_IMPLEMENTATION_DESCRIPTION: WorkflowDescription = {
  ...(BRIEF_IMPLEMENTATION_DESCRIPTION_FILE as unknown as Omit<WorkflowDescription, 'name'>),
  name: BRIEF_IMPLEMENTATION_WORKFLOW_NAME,
};

/** `Wejście`: the artifact kind of the input. */
export const BRIEF_INPUT_KIND = 'brief';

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

/** The `commit` and `end` nodes of the description read here. */
export const AUDIT_COMMIT_NODE = 'auditCommit';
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

/** The `endReason` at closing: `incomplete` after the auditor's verdict `incomplete`. */
export function briefImplementationEndReason(file: WorkflowRunFile): string | null {
  return auditorVerdictOf(file.wholeResult)?.verdict === 'incomplete' ? INCOMPLETE_END_REASON : null;
}

