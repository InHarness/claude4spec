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
 *    a `finalize` that did not mark the brief is `waiting: no-changes`. Since
 *    2.1.169 `incomplete` repeats the loop `audit` through `remedy` (at most
 *    `settings.auditRounds` times) and an empty plan ends the run with
 *    `stopped-at-planner`, the brief not implemented; a rejected gate ends it
 *    with `stopped-at-gate` (the engine's port `reject`). The exhausted loop
 *    goes to `followUp` (a `codebase_chat` sub-thread): it resolves the gaps
 *    with evidence and founds one follow-up brief, the run id in its title,
 *    for the rest; `hasFollowup` sends a follow-up brief through its commit
 *    `Follow-up brief <run id>` to `finalize`, which marks the source brief
 *    after `complete` or after `followUp`; the run ends `followed-up` only
 *    with a follow-up brief (M65 `y25ecgwj`, `h14yypvd`).
 *  - **Report** (`1wchm3xq`): `decisions` — the deviations of the builder,
 *    the fixer and `remedy`, then the lines of `followUp`; no `conflicts`. A
 *    person's answers go to neither.
 */
import path from 'node:path';
import type { WorkflowRunFile, WorkflowRunInput } from '../../shared/workflow-runs.js';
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
 *
 * 2.1.169 (M65 `zz8f1kjj`, `h14yypvd`, `5zaq4wxl`): the file is the graph snippet
 * `opis-workflow-brief-implementation` with each `@prompt:<slug>` marker replaced by the text of
 * the prompt snippet of its node. A plan without waves goes `plannedWaves` → `stopCommit` →
 * `end` `stopped-at-planner`, before any audit or marking. After the waves the loop `audit`
 * (`max: settings.auditRounds`) runs `auditChecks` → `auditor` → `auditCommit`, a red check
 * reaching the auditor as a finding (port `fail` → `auditor`); `complete` breaks to `finalize`,
 * `incomplete` repeats with `remedy` → `remedyCommit` first, and the exhausted loop (with
 * `auditRounds: 0` already after the first audit, without `remedy`) goes to `followUp`. The
 * outputs have no `conflicts`; `decisions` gathers the deviations of builder, fixer and
 * `remedy`, the resolved gaps and the follow-up note.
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

// ── Zakres commitu ────────────────────────────────────────────────────────────

// ── Raport ────────────────────────────────────────────────────────────────────

/** A deviation as the builder, the fixer or `remedy` hands it in `deviations[]` (the description's `result`). */
export interface NodeDeviation {
  kind: string;
  description: string;
  specProject?: string;
  release?: string;
  patchPath?: string;
}

const nonEmpty = (v: unknown): string | null => (typeof v === 'string' && v.trim() !== '' ? v : null);

/** The deviations of an accepted builder, fixer or `remedy` result; `[]` when none. */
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

// ── Zamknięcie ───────────────────────────────────────────────────────────────

/**
 * The nodes of the description read here (2.1.169, M65 `h14yypvd`): the loop `audit` — the
 * pass of the auditor, every further pass opened by `remedy` with the gaps of the previous
 * verdict, at most `settings.auditRounds` repeats — with the commits `remedyCommit` and
 * `auditCommit` in its body, and the `end` node `stopped` a plan without waves leads to
 * (through `plannedWaves` and `stopCommit`). There is no `end` node `incomplete` any more: an
 * `incomplete` verdict repeats the loop, and an exhausted loop leads to `followUp`.
 */
export const AUDIT_LOOP_NODE = 'audit';
export const REMEDY_ROLE = 'remedy';
export const REMEDY_COMMIT_NODE = 'remedyCommit';
export const AUDIT_CHECKS_NODE = 'auditChecks';
export const AUDIT_COMMIT_NODE = 'auditCommit';
export const STOP_COMMIT_NODE = 'stopCommit';
export const STOPPED_END_NODE = 'stopped';
/** 2.1.169 (M65 `y25ecgwj`): the node settling the gaps left after the loop `audit`, and its brief commit. */
export const FOLLOW_UP_NODE = 'followUp';
export const FOLLOW_UP_COMMIT_NODE = 'followUpCommit';
export const FOLLOWED_UP_END_NODE = 'followedUpEnd';

/** A node of the description by id, in any container (the commits of the loop `audit` sit in its body). */
const describedNode = (id: string): Record<string, unknown> => {
  const node = describedNodes(BRIEF_IMPLEMENTATION_DESCRIPTION).find((n) => n.id === id)?.node as unknown;
  if (!isObject(node)) throw new Error(`brief-implementation: the description has no node ${id}`);
  return node;
};

/**
 * The `subject` of a `commit` node of the description, its `{{run.id}}`, `{{input.brief}}` and —
 * given the pass of the loop `audit` — `{{loop.round}}` filled.
 */
export function describedCommitSubject(node: string, file: Pick<WorkflowRunFile, 'id' | 'input'>, round?: number): string {
  const subject = describedNode(node).subject;
  if (typeof subject !== 'string') throw new Error(`brief-implementation: the node ${node} has no subject`);
  return subject.replace(/\{\{\s*([^{}\s]+)\s*\}\}/g, (whole, path: string) =>
    path === 'run.id' ? file.id : path === 'input.brief' ? file.input.path : path === 'loop.round' && round !== undefined ? String(round) : whole,
  );
}

/** The `reason` of the `end` node `stopped`: a plan without waves (M65 `y25ecgwj`). */
export const STOPPED_AT_PLANNER_END_REASON: string = (() => {
  const reason = describedNode(STOPPED_END_NODE).reason;
  return typeof reason === 'string' ? reason : 'stopped-at-planner';
})();

/** The `reason` of the `end` node `followedUpEnd`: a run whose remainder went to a follow-up brief. */
export const FOLLOWED_UP_END_REASON: string = (() => {
  const reason = describedNode(FOLLOWED_UP_END_NODE).reason;
  return typeof reason === 'string' ? reason : 'followed-up';
})();

