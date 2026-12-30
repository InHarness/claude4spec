/**
 * 2.1.142 — M66 (Workflow Runs) — the registry of workflow node types (layer
 * L23, M66 `t75ndpiz`).
 *
 *  - The index of types (M66 `zi058hlq`) is the one list of types: each row
 *    names a type and the module that contributes its card. A new type is a
 *    row of the index, a card in its module and an entry here; no rule of
 *    validation, walk or presentation names a type.
 *  - The registry (M66 `t7abl151`) is a constant code map type → entry. The
 *    entry carries the fields of the type's card the engine reads: the schema
 *    fragment, the ports (what happens without an edge, the effect of a human
 *    answer), the kind (and, for a container, the body field, the names only
 *    the body sees, the instance segment and the barrier), the tree effect,
 *    the execution traits, the `waiting` reasons the type contributes, the
 *    static rules and the presentation — and the type's executor. Every place
 *    of the engine that depends on the type of a node reads a field of its
 *    entry: the walk (`./graph-walk.ts`) and the loop (`./loop.ts`) run every
 *    instance through `entry.executor`, the validation of a description
 *    (`./description.ts`, `./description-validation.ts`) reads the fragments,
 *    the ports, the names in a body and the static rules, the description
 *    graph and the instance tree read the presentation.
 *  - Completeness at process start (M66 `1et8bjvv`):
 *    {@link validateWorkflowNodeTypeRegistry} throws
 *    `WORKFLOW_NODE_TYPE_REGISTRY_INVALID` and the server does not start.
 *  - The source gate (M66 `mbe1zy5j`): the registry admits entries only from
 *    the host package ({@link admitWorkflowNodeTypeEntry}); it is the one place
 *    that closes the catalogue.
 *  - The executor contract (M66 `1juyomaa`): {@link WorkflowNodeExecutor} —
 *    the engine gives the instance path, the node's fields resolved by the
 *    card's field „Pola ze ścieżkami”, the read of the run and its services
 *    („commit the scope”, the node sub-thread for a type with the trait
 *    `opensSubthread`, the run of a project command), and writes the instance
 *    data and `waiting` from the executor's outcome; on the stop signal it
 *    interrupts the running instance through its executor.
 *  - The composition of the description schema (M66 `ys98qkcz`):
 *    {@link composeWorkflowDescriptionSchema} — the envelope of
 *    code-snippet `schemat-opisu-workflow` with `$defs/node` a `oneOf` of one
 *    branch per entry, the fragment of the card with `type` added.
 *
 * No I/O of its own: an executor reaches the tree, the repository and the
 * agents only through the engine's services.
 */
import type { ImplementationCheck } from '../../shared/implementations.js';
import { WORKFLOW_NODE_PRESENTATION, type WorkflowNodePresentationEntry } from '../../shared/workflow-node-presentation.js';
import type { WorkflowFinding } from '../../shared/workflow-runs.js';
import { SELECTABLE_MODELS } from '../../core/agent/models.js';
import { runCommandSet } from '../implementations/run-commands.js';
import { CHECK_COMMAND_NOT_FOUND, type CheckRunResult } from './check-runner.js';
import type { WorkflowDescriptionNode } from './description.js';
import type { ContextTypeRow } from '../services/context-types/row.js';

// ─── Card fields ──────────────────────────────────────────────────────────

/** The kind of a type (card field „Rodzaj”). */
export type WorkflowNodeKind = 'container' | 'leaf' | 'end';

/** The effect of a node on the working tree (card field „Drzewo”). */
export type WorkflowNodeTreeEffect = 'changes' | 'commits' | 'ends' | 'untouched';

/** A JSON Schema fragment, as the card's field „Pola” writes it. */
export type JsonSchemaFragment = Readonly<Record<string, unknown>>;

/** The data of a node instance an executor reads and writes through its outcome (`items`, `round`, `result`, …). */
export type WorkflowNodeInstanceData = Readonly<Record<string, unknown>>;

/** What the question of a `waiting` of a port without an edge is built from. */
export interface WorkflowPortWaitingQuestionInput {
  at: string;
  /** The instance's data, its output of the port included. */
  instance: WorkflowNodeInstanceData | null;
  /** The node's fields resolved at the instance. */
  fields: Readonly<Record<string, unknown>>;
}

/**
 * The effect of the answer to the `waiting` of a port without an edge:
 * `repeat-instance` — the instance runs again; `repeat-repeatable-before` —
 * the last instance before it in its iteration whose type has the trait
 * `repeatableOnNoChanges` runs again, then the walk comes back to it;
 * `executor` — the executor's {@link WorkflowNodeExecutor.answer} decides.
 */
export type WorkflowPortAnswerEffect = 'repeat-instance' | 'repeat-repeatable-before' | 'executor';

/** One port of a type (card field „Porty”). */
export interface WorkflowNodePort {
  name: string;
  /** When the instance leaves through this port. */
  when: string;
  /**
   * What happens when no edge leaves the port: the container's pass ends
   * (`ends-container`) or the run waits with `waitingReason` (`waiting`), with
   * the question `question` and the effect `onAnswer` of its answer.
   */
  withoutEdge:
    | { kind: 'ends-container' }
    | { kind: 'waiting'; waitingReason: string; onAnswer: WorkflowPortAnswerEffect; question: (input: WorkflowPortWaitingQuestionInput) => string };
  /** Through which port the instance leaves after a human answer to its own `waiting`, or `null`. */
  answerEffect: string | null;
  /**
   * The port exists only for nodes this holds for (e.g. `approve` / `reject`
   * with `gate`); absent — for every node of the type.
   */
  activeWhen?: (node: Readonly<Record<string, unknown>>) => boolean;
}

/** One iteration of a container as a read of a body name sees it. */
export interface WorkflowBodyFrame {
  /** The container's node. */
  node: Readonly<Record<string, unknown>>;
  /** The index of the iteration. */
  index: number;
  /** The path of the iteration, e.g. `waves[0]/units[2]`. */
  iterationPath: string;
  /** The data of the container instance (e.g. its frozen `items`). */
  instance: WorkflowNodeInstanceData | null;
}

/** The body of a container type (card field „Rodzaj”, container). */
export interface WorkflowNodeContainer {
  /** The field of the node holding the body. */
  bodyField: string;
  /** Path roots seen only in the body (e.g. `$index`, `loop`, `previous`). */
  bodyRoots: readonly string[];
  /** Fields of the node whose value is a further root seen only in the body (e.g. `as`). */
  bodyRootFields: readonly string[];
  /** Body roots whose path `<root>.nodes.<id>.<field>` reads a node of the previous iteration of this container. */
  previousIterationRoots: readonly string[];
  /** Fields of the node read in the scope of its own body, at each iteration (e.g. `where`); the engine leaves them unresolved. */
  ownScopeFields: readonly string[];
  /** Edge markers allowed only in the body (e.g. `@break`); the iteration ends with the marker's name without `@`. */
  edgeMarkers: readonly string[];
  /** The segment of an instance path after the instance prefix: `[` (iteration index) or `/`. */
  instanceSegment: '[' | '/';
  /** Whether the end of a pass of the body is a barrier of the rule „tree committed before the end”. */
  barrier: boolean;
  /** The field of the container instance holding the index of its current iteration, or `null`. */
  iterationField: string | null;
  /**
   * The value of the body name `name` (a body root or a value of a body root
   * field) followed by `rest`, read in the iteration `frame`; `undefined` for
   * a path of a wrong shape. Roots of {@link previousIterationRoots} are read
   * by the engine.
   */
  resolveBodyName: (name: string, rest: readonly string[], frame: WorkflowBodyFrame) => unknown;
  /** What `get_my_step` shows of the nearest iteration of this container: its key → the value from a read at the step. */
  stepFields: Readonly<Record<string, (resolve: (path: string) => unknown) => unknown>>;
}

/**
 * The row of the context-type registry with the value `value`, as the tree
 * effect reads it: `undefined` (or `null`) — no row known.
 */
export type WorkflowNodeTreeRowLookup = (value: string) => ContextTypeRow | null | undefined;

/**
 * The tree effect, fixed or resolved from a field of the node (card field
 * „Drzewo”). A resolved effect may also read the whole node and the row of the
 * context-type registry a field of it names (M72 `0n2vkgtm`: the pinned posture).
 */
export type WorkflowNodeTree =
  | { fixed: WorkflowNodeTreeEffect }
  | {
      field: string;
      resolve: (value: unknown, node: Readonly<Record<string, unknown>>, contextTypeRow: WorkflowNodeTreeRowLookup) => WorkflowNodeTreeEffect;
    };

/** The execution traits a type declares (card field „Cechy wykonania”). */
export interface WorkflowNodeTraits {
  /** Opens a node sub-thread; `resultSchemaField` — the field holding the schema of its result. */
  opensSubthread: { resultSchemaField: string } | null;
  /** A human answer to an engine `waiting` is appended to the next turn of an instance of the type. */
  acceptsAnswer: boolean;
  /** Runs again on the answer to `no-changes`. */
  repeatableOnNoChanges: boolean;
}

/** One error of a static rule or of a run condition; `path` is relative to the node (`''` — the node itself). */
export interface WorkflowNodeRuleError {
  path: string;
  message: string;
  /** For a run condition: the missing value the engine's `waiting: node-unrunnable` names. */
  value?: string;
}

/**
 * 2.1.193 (M66 `2cfcivj6`, L23 `k2ed75wr`): the project a run condition is
 * checked against — the project the instance executes in, before the
 * instance. The list of workflows, the start and the validation of a
 * description never check run conditions.
 */
export interface WorkflowNodeRunProject {
  /** The project's id, named in the question of `node-unrunnable`. */
  projectId: string;
  /** The row of the project's context-type registry with the value `value`; `undefined` — no such row. */
  contextTypeRow: (value: string) => ContextTypeRow | undefined;
}

/** A static rule of one type (card field „Reguły statyczne”): checked by the validation of the description, independent of any project. */
export interface WorkflowNodeStaticRule {
  id: string;
  check: (node: Readonly<Record<string, unknown>>) => WorkflowNodeRuleError[];
}

/**
 * 2.1.193 — a run condition of one type (card field „Warunki wykonania”, L23
 * `k2ed75wr`): checked by the engine before every instance, against the
 * project the instance executes in; an unmet one is the engine's
 * `waiting: node-unrunnable` (M66 `2cfcivj6`).
 */
export interface WorkflowNodeRunCondition {
  id: string;
  check: (node: Readonly<Record<string, unknown>>, project: WorkflowNodeRunProject) => WorkflowNodeRuleError[];
}

/** The presentation of a node in the description graph and in the instance tree (card field „Prezentacja”). */
export type WorkflowNodePresentation = WorkflowNodePresentationEntry;

// ─── Executor contract (M66 `1juyomaa`) ───────────────────────────────────

/** Where an instance stands when the engine hands it to its executor. */
export type WorkflowNodePosition =
  /** The instance is entered. */
  | { kind: 'enter' }
  /** An iteration of the container ended: by the end of its body, or by an edge marker (`continue`, `break`). */
  | { kind: 'iteration-ended'; index: number; how: string };

/** The read of the run the engine gives an executor. */
export interface WorkflowNodeRunRead {
  /** The result of an instance, or `null`. */
  result: (instancePath: string) => Readonly<Record<string, unknown>> | null;
  settings: Readonly<Record<string, unknown>>;
  input: Readonly<Record<string, unknown>>;
  /**
   * A predicate of one of the node's `ownScopeFields`, evaluated at the
   * container's iteration `iteration` with the container instance's data
   * `data` (e.g. `where` of a `forEach` over its candidate list).
   */
  holdsInIteration: (predicate: unknown, iteration: number, data: WorkflowNodeInstanceData) => boolean;
}

/** What the engine gives an executor for a decision without I/O. */
export interface WorkflowNodeDecisionContext {
  /** The instance path, e.g. `waves[0]/units[2]/builder`. */
  instancePath: string;
  /** The node's field values, resolved by the card's field „Pola ze ścieżkami”. */
  fields: Readonly<Record<string, unknown>>;
  /** The instance's data so far, or `null`. */
  instance: WorkflowNodeInstanceData | null;
  position: WorkflowNodePosition;
  read: WorkflowNodeRunRead;
}

/** A human answer to the instance's own `waiting`. */
export interface WorkflowNodeAnswerContext extends WorkflowNodeDecisionContext {
  answer: string;
  question: string;
  reason: string;
}

/**
 * What the executor of a type with the trait `opensSubthread` gives the engine
 * to open the node sub-thread (M66 `8icfbtzp`): the value of the context-type
 * registry the sub-thread is opened in and its opening — the engine reads no
 * field of the node for it and names no value. Every value is resolved at the
 * instance already.
 */
export interface WorkflowSubthreadOpening {
  /** The value of the context-type registry of the run project. */
  contextType: string;
  /** The first message's own text; the engine adds the answer's block and how to hand the result. */
  prompt: string;
  /** Opening arguments, the camelCase names of the value's `Wątek` column (`planPath`, `briefPath`, `patchPath`). */
  args?: Readonly<Record<string, string>>;
  /** Plan mode of the sub-thread. */
  planMode?: boolean;
  /** A model alias; empty or absent — the server's default. */
  model?: string;
  /** A level of effort; empty or absent — the server's default. */
  effort?: string;
  /**
   * 2.2.18 (M72 `0n2vkgtm`): the turn-dispatch setting — `false`: the sub-thread
   * dispatches no turns; absent or `true`: the value's row and the access
   * evaluation decide (M44 `sf7rtxwi`).
   */
  enableTransagent?: boolean;
}

/**
 * What the service „node sub-thread” hands back to the executor (M66
 * `4wjznbrz`): the `finished` result; the text of the agent's question (its
 * turn aborted); or no valid result — `attempts` sub-threads without one, of
 * them `stoppedEarly` ending with `stopped-early`.
 */
export type WorkflowSubthreadOutcome =
  | { kind: 'finished'; result: Readonly<Record<string, unknown>> }
  | { kind: 'question'; question: string }
  | { kind: 'no-result'; attempts: number; stoppedEarly: number };

/** The engine's services. The executor gets no git lock and never writes the run file. */
export interface WorkflowNodeServices {
  /**
   * „Commit the scope” (M66 `g7e2ozoz`): the files changed since the run's
   * last commit and the run file, with the rendered `subject`; `null` — no
   * file a context agent changed, no commit. The instance leaves through
   * `leaveThrough` before the commit, so the commit carries the run file
   * already past it.
   */
  commitScope: (scope: { subject: string; exceptKinds?: readonly string[]; leaveThrough: string }) => Promise<{ sha: string } | null>;
  /**
   * The node sub-thread (M66 `4wjznbrz`); present only for a type with the
   * trait `opensSubthread`. Resolves with what the sub-thread gave: the
   * `finished` result, the agent's question, or no valid result after the
   * fresh sub-threads — the reason of a `waiting` for the last two is the
   * type's.
   */
  openSubthread?: (opening: WorkflowSubthreadOpening) => Promise<WorkflowSubthreadOutcome>;
  /** Runs one project command (M68), killable by `signal`; the engine notes its result for the body of the next commit. */
  runCommand: (command: ImplementationCheck, signal: AbortSignal) => Promise<CheckRunResult>;
}

/** What the engine gives the executor of an instance. */
export interface WorkflowNodeExecutionContext extends WorkflowNodeDecisionContext {
  services: WorkflowNodeServices;
  /** The stop signal (M66 `vig1wpm2`). */
  signal: AbortSignal;
}

/** What the engine expects back: the next position in the body, a port with output data, a `waiting`, or an end. */
export type WorkflowNodeOutcome =
  | { kind: 'body'; iteration: number; data?: WorkflowNodeInstanceData }
  | { kind: 'port'; port: string; data?: WorkflowNodeInstanceData }
  | { kind: 'waiting'; reason: string; question: string; data?: WorkflowNodeInstanceData }
  | { kind: 'end'; reason: string | null };

/** The executor of a type. The engine writes instance data and `waiting` from its outcome. */
export interface WorkflowNodeExecutor {
  execute: (ctx: WorkflowNodeExecutionContext) => Promise<WorkflowNodeOutcome>;
  /**
   * The same decision without I/O and without services, for a type that needs
   * none (a control node): the walk takes it at once instead of stopping for
   * the loop.
   */
  decide?: (ctx: WorkflowNodeDecisionContext) => WorkflowNodeOutcome;
  /** The effect of a human answer to the instance's own `waiting`, or to a port `waiting` with `onAnswer: 'executor'`. */
  answer?: (ctx: WorkflowNodeAnswerContext) => WorkflowNodeOutcome;
  /** The engine interrupts a running instance through its executor on the stop signal. */
  interrupt?: (instancePath: string) => void;
}

// ─── Entry, index, source ─────────────────────────────────────────────────

/** Where an entry comes from: the host package, or anything else. */
export type WorkflowNodeTypeSource = { package: 'host' } | { package: string };

/** One entry of the registry of node types. */
export interface WorkflowNodeTypeEntry {
  type: string;
  source: WorkflowNodeTypeSource;
  /** The card's field „Pola”: without `id` and `type`, with `additionalProperties: false`. */
  fragment: JsonSchemaFragment;
  ports: readonly WorkflowNodePort[];
  kind: WorkflowNodeKind;
  container: WorkflowNodeContainer | null;
  tree: WorkflowNodeTree;
  traits: WorkflowNodeTraits;
  /** The `waiting` reasons the type contributes. */
  waitingReasons: readonly string[];
  /** The output fields of an instance read by `nodes.<id>.<field>`; `{ fromSchemaField }` — the properties of that field's schema plus `extra`. */
  output: { fields: readonly string[] } | { fromSchemaField: string; extra: readonly string[] };
  /** The fields carrying a bare path or a predicate, and the template fields with `{{…}}` placeholders. */
  pathFields: readonly string[];
  templateFields: readonly string[];
  staticRules: readonly WorkflowNodeStaticRule[];
  /** 2.1.193: the card's field „Warunki wykonania” — apart from the static rules. */
  runConditions: readonly WorkflowNodeRunCondition[];
  presentation: WorkflowNodePresentation;
  /**
   * The card's field „Plik przebiegu” (M66 `vhzwphy5`): the fields an
   * instance of the type keeps in the run file beside `status` and `result`.
   * The run file's parser, serializer and durable layer read them from here.
   */
  runFile: readonly WorkflowRunFileField[];
  /** The executor of the type (M66 `1juyomaa`). */
  executor: WorkflowNodeExecutor;
}

/** The value shape of an instance field of the run file. */
export type WorkflowRunFileFieldValue = 'list' | 'count' | 'findings';

/**
 * One instance field a type keeps in the run file (card field „Plik
 * przebiegu”): its name, its value shape and whether the durable layer keeps
 * it on an instance that is not `done` (a `forEach`'s frozen `items`).
 */
export interface WorkflowRunFileField {
  name: 'items' | 'round' | 'repeats' | 'findings' | 'attempt';
  value: WorkflowRunFileFieldValue;
  durable: boolean;
}

/**
 * The instance fields of the run file declared by the registry's types, by
 * name. The file does not name an instance's type, so the parser reads every
 * field some type declares.
 */
export function workflowRunFileFields(registry: ReadonlyMap<string, WorkflowNodeTypeEntry> = WORKFLOW_NODE_TYPES): WorkflowRunFileField[] {
  const out = new Map<string, WorkflowRunFileField>();
  for (const entry of registry.values()) for (const f of entry.runFile) if (!out.has(f.name)) out.set(f.name, f);
  return [...out.values()];
}

/** One row of the index of types (M66 `zi058hlq`). */
export interface WorkflowNodeTypeIndexRow {
  type: string;
  module: string;
  moduleSlug: string;
}

/** The index of types — the one list of types. */
export const WORKFLOW_NODE_TYPE_INDEX: readonly WorkflowNodeTypeIndexRow[] = [
  { type: 'context-agent', module: 'M72', moduleSlug: 'workflow-agent-node' },
  { type: 'checks', module: 'M73', moduleSlug: 'workflow-repository-nodes' },
  { type: 'commit', module: 'M73', moduleSlug: 'workflow-repository-nodes' },
  { type: 'branch', module: 'M71', moduleSlug: 'workflow-steering-nodes' },
  { type: 'wait', module: 'M71', moduleSlug: 'workflow-steering-nodes' },
  { type: 'forEach', module: 'M71', moduleSlug: 'workflow-steering-nodes' },
  { type: 'loop', module: 'M71', moduleSlug: 'workflow-steering-nodes' },
  { type: 'end', module: 'M71', moduleSlug: 'workflow-steering-nodes' },
];

/** The engine's `waiting` reason of a tree or HEAD the loop did not expect (M66 `2cfcivj6`). */
export const ENGINE_WAITING_REASON = 'unclear-state';

/** 2.1.193 (M66 `2cfcivj6`): the engine's `waiting` reason of an instance whose run condition is unmet. */
export const NODE_UNRUNNABLE_REASON = 'node-unrunnable';

/** The engine's own `waiting` reasons (M66 `2cfcivj6`); every other reason is a type's. */
export const ENGINE_WAITING_REASONS: readonly string[] = [ENGINE_WAITING_REASON, NODE_UNRUNNABLE_REASON];

/** The path roots of the engine; a container's body names are disjoint from them. */
export const ENGINE_PATH_ROOTS: readonly string[] = ['input', 'run', 'settings', 'nodes', 'all'];

const HOST: WorkflowNodeTypeSource = { package: 'host' };
const ENDS: WorkflowNodePort['withoutEdge'] = { kind: 'ends-container' };
/**
 * A `$ref` to a shared definition of the envelope, with the card's
 * `description` of the field beside it (2.1.149: every field of a fragment
 * carries its description, which the client projection hands to the settings
 * panel of a node; a validator reads only the `$ref`).
 */
const ref = (def: string, description?: string) => (description === undefined ? { $ref: `#/$defs/${def}` } : { $ref: `#/$defs/${def}`, description });
const NO_TRAITS: WorkflowNodeTraits = { opensSubthread: null, acceptsAnswer: false, repeatableOnNoChanges: false };
const str = (v: unknown) => (typeof v === 'string' ? v : '');
const num = (v: unknown, fallback = 0) => (typeof v === 'number' && Number.isFinite(v) ? v : fallback);
const presentationOf = (type: string): WorkflowNodePresentation => WORKFLOW_NODE_PRESENTATION[type]!;
/** An executor that only decides: its `execute` is its `decide`. */
const deciding = (decide: NonNullable<WorkflowNodeExecutor['decide']>, more: Omit<WorkflowNodeExecutor, 'execute' | 'decide'> = {}): WorkflowNodeExecutor => ({
  execute: async (ctx) => decide(ctx),
  decide,
  ...more,
});

// ─── Gate answers of `wait` (M71) ─────────────────────────────────────────

/**
 * 2.1.122 (M66 `2cfcivj6`, `qkwk4tui`): the first words of an answer to a gate that choose its
 * port `reject` (`Reject.`, `Nie, zatrzymaj przebieg`, `no, stop here please`).
 */
export const GATE_REJECT_ANSWERS: readonly string[] = ['reject', 'rejected', 'stop', 'no', 'nope', 'nie', 'odrzuć', 'odrzucam', 'odrzucone', 'zatrzymaj', 'stój', 'koniec', 'zakończ', 'end', 'abort', 'cancel'];

/** The first words of an answer to a gate that choose its port `approve` (`approve`, `go on`, `Tak, dalej`). */
export const GATE_APPROVE_ANSWERS: readonly string[] = ['approve', 'approved', 'yes', 'y', 'ok', 'okay', 'go', 'continue', 'proceed', 'tak', 'dalej', 'kontynuuj', 'wdrażaj', 'zatwierdzam', 'zgoda', 'akceptuję'];

/** What a gate's question says about its two answers. */
export const GATE_ANSWER_HINT = 'Answer `approve` to go on, or `reject` to take the other way.';

/**
 * The port an answer to a `wait` node with `gate: true` picks, from its first word (any case,
 * punctuation aside): `reject`, `approve`, or `null` when the answer is neither — the gate then
 * asks again instead of guessing, so a refusal in other words never goes on silently.
 */
export function gateAnswerPort(answer: string): 'approve' | 'reject' | null {
  const first = answer.trim().toLowerCase().split(/[\s,.;:!?()"'`—–-]+/u).find((w) => w !== '') ?? '';
  if (GATE_REJECT_ANSWERS.includes(first)) return 'reject';
  if (GATE_APPROVE_ANSWERS.includes(first)) return 'approve';
  return null;
}

/** Whether an answer to a gate picks its port `reject`. */
export function isGateRejection(answer: string): boolean {
  return gateAnswerPort(answer) === 'reject';
}

const GATE_UNCLEAR_PREFIX = /^The answer [\s\S]*? neither approves nor rejects the gate\. /;

/** The question of a gate asked again after an answer that is neither `approve` nor `reject`. */
export function gateQuestionAgain(question: string, answer: string): string {
  return `The answer ${JSON.stringify(answer.trim())} neither approves nor rejects the gate. ${question.replace(GATE_UNCLEAR_PREFIX, '')}`;
}

// ─── Commands of `checks` (M73) ───────────────────────────────────────────

/**
 * M66 `rj12047l`: the checks of `kind` — the commands of that kind of the
 * run's command set ({@link runCommandSet}, the set the run froze in its
 * `settings`), in the registry's order. A check's `name` is the command's `id`.
 * 2.2.47 (M73 `kd2voqf2`): a command with params carries them, so the
 * executor inserts their defaults (or refuses before start).
 */
export function checkCommandsOf(settings: Readonly<Record<string, unknown>> | null | undefined, kind: string): ImplementationCheck[] {
  return runCommandSet(settings as Record<string, unknown> | null | undefined)
    .filter((c) => c.kind === kind)
    .map((c) => ({ name: c.id, run: c.run, timeoutSeconds: c.timeoutSeconds, ...(c.params.length > 0 ? { params: c.params } : {}) }));
}

/**
 * The text of a red check's finding (M66 `rj12047l`): the command's `id`, its
 * exit code — or „limit czasu” past the time limit — and its cut output. Pure.
 */
export function workflowCheckFindingText(check: ImplementationCheck, result: Pick<CheckRunResult, 'exitCode' | 'timedOut' | 'output'>): string {
  const head = result.timedOut
    ? `Check '${check.name}' (\`${check.run}\`): time limit (limit czasu) — killed after ${check.timeoutSeconds} s, no exit code.`
    : `Check '${check.name}' (\`${check.run}\`): exit code ${result.exitCode ?? 'none'}.`;
  const output = result.output.trim() === '' ? '(no output)' : result.output;
  return `${head}\n\n${output}`;
}

/** The limit of repeats of a `loop` from its resolved `max`: a number, or a numeric string; anything else — `0`. */
export function repeatLimit(max: unknown): number {
  const n = typeof max === 'number' ? max : typeof max === 'string' && max.trim() !== '' ? Number(max) : NaN;
  return Number.isFinite(n) ? Math.max(0, Math.floor(n)) : 0;
}

// ─── The host's executors ─────────────────────────────────────────────────

/**
 * M72 `bm70ap42`, M66 `8icfbtzp`: the opening of a `context-agent`
 * instance's sub-thread from the node's fields resolved at the instance — its
 * `contextType`, `args`, `planMode`, `model`, `effort`, `enableTransagent`
 * (only its `false` is carried) and `prompt`. Pure.
 * The node carries no cells: the posture and the cells of the sub-thread are
 * the row of `contextType`'s, the workflow sub-thread modifier subtracts the
 * run dispatch cells and, at `enableTransagent: false`, `threads:dispatch`
 * (M44 `sf7rtxwi`), and the engine's tools come from the instance pin
 * (M66 `8icfbtzp`).
 */
export function contextAgentSubthreadOpening(fields: Readonly<Record<string, unknown>>): WorkflowSubthreadOpening {
  const args: Record<string, string> = {};
  const raw = fields.args;
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    for (const [key, value] of Object.entries(raw as Record<string, unknown>)) if (typeof value === 'string') args[key] = value.trim();
  }
  return {
    contextType: str(fields.contextType),
    prompt: str(fields.prompt),
    args,
    planMode: fields.planMode === true,
    model: str(fields.model).trim(),
    effort: str(fields.effort).trim(),
    ...(fields.enableTransagent === false ? { enableTransagent: false } : {}),
  };
}

const contextAgentExecutor: WorkflowNodeExecutor = {
  // M72: the agent's turn in the node sub-thread; the engine's service keeps the attempts and the nudges.
  execute: async (ctx) => {
    const open = ctx.services.openSubthread;
    if (!open) throw new Error(`${ctx.instancePath}: the engine gave no node sub-thread`);
    const outcome = await open(contextAgentSubthreadOpening(ctx.fields));
    switch (outcome.kind) {
      case 'finished':
        return { kind: 'port', port: 'next', data: { result: outcome.result } };
      // M72: the type's reasons of `waiting` — the agent's question, and no valid result after the fresh sub-threads.
      case 'question':
        return { kind: 'waiting', reason: 'role-question', question: outcome.question };
      case 'no-result':
        return {
          kind: 'waiting',
          reason: 'no-valid-result',
          question:
            outcome.stoppedEarly >= outcome.attempts
              ? `The agent of ${ctx.instancePath} stopped early ${outcome.stoppedEarly} times. How should it go on?`
              : `The agent of ${ctx.instancePath} gave no valid result in ${outcome.attempts} attempts. How should it go on?`,
        };
    }
  },
};

/** The checks of one instance in progress, by instance path — {@link checksExecutor}'s `interrupt` aborts them. */
const runningChecks = new Map<string, AbortController>();

const checksExecutor: WorkflowNodeExecutor = {
  // M73, M66 `rj12047l`: the commands of `kind`, one after another; the first red one leaves through `fail`.
  execute: async (ctx) => {
    const controller = new AbortController();
    const abort = () => {
      if (!controller.signal.aborted) controller.abort();
    };
    if (ctx.signal.aborted) abort();
    ctx.signal.addEventListener('abort', abort, { once: true });
    runningChecks.set(ctx.instancePath, controller);
    try {
      for (const check of checkCommandsOf(ctx.read.settings, str(ctx.fields.kind))) {
        const result = await ctx.services.runCommand(check, controller.signal);
        if (result.refused) {
          // M73 `kd2voqf2`: a refusal before start is not a port — no later command, no `fail`, no finding.
          return {
            kind: 'waiting',
            reason: ENGINE_WAITING_REASON,
            question: `The check ${check.name} (\`${check.run}\`) was refused before start: ${result.refused.code}: ${result.refused.message}. Fix the command or the platform, then answer to run the checks again?`,
          };
        }
        if (!result.timedOut && result.exitCode === 0) continue;
        if (!result.timedOut && result.exitCode === CHECK_COMMAND_NOT_FOUND) {
          return {
            kind: 'waiting',
            reason: ENGINE_WAITING_REASON,
            question: `The check ${check.name} ended with exit code 127: its program is missing (\`${check.run}\`). Install the program or fix the command, then answer to run the checks again?`,
          };
        }
        const finding: WorkflowFinding = {
          from: 'check',
          id: check.name,
          ...(result.exitCode !== null && !result.timedOut ? { exit: result.exitCode } : {}),
          text: workflowCheckFindingText(check, result),
        };
        return { kind: 'port', port: 'fail', data: { findings: [finding] } };
      }
      return { kind: 'port', port: 'pass', data: { findings: [] } };
    } finally {
      ctx.signal.removeEventListener('abort', abort);
      if (runningChecks.get(ctx.instancePath) === controller) runningChecks.delete(ctx.instancePath);
    }
  },
  interrupt: (instancePath) => {
    const controller = runningChecks.get(instancePath);
    if (controller && !controller.signal.aborted) controller.abort();
  },
};

const commitExecutor: WorkflowNodeExecutor = {
  // M73, M66 `g7e2ozoz`: no file a context agent changed — no commit, the port `empty`.
  execute: async (ctx) => {
    const exceptKinds = Array.isArray(ctx.fields.exceptKinds) ? (ctx.fields.exceptKinds as unknown[]).filter((k): k is string => typeof k === 'string') : [];
    const committed = await ctx.services.commitScope({ subject: str(ctx.fields.subject), exceptKinds, leaveThrough: 'next' });
    return { kind: 'port', port: committed ? 'next' : 'empty' };
  },
};

const branchExecutor = deciding((ctx) => ({ kind: 'port', port: ctx.fields.predicate === true ? 'true' : 'false' }));

const waitExecutor: WorkflowNodeExecutor = {
  // M71, M66 `2cfcivj6`: `waiting` with the node's own `reason` and its rendered `question`.
  execute: async (ctx) => {
    const question = str(ctx.fields.question).trim();
    return { kind: 'waiting', reason: str(ctx.fields.reason), question: ctx.fields.gate === true ? `${question} ${GATE_ANSWER_HINT}`.trim() : question };
  },
  // The answer is the instance's data `{ answer }`; with `gate` it picks `approve` or `reject`, otherwise the gate asks again.
  answer: (ctx) => {
    const data = { result: { answer: ctx.answer } };
    if (ctx.fields.gate !== true) return { kind: 'port', port: 'answer', data };
    const port = gateAnswerPort(ctx.answer);
    if (port === null) return { kind: 'waiting', reason: ctx.reason, question: gateQuestionAgain(ctx.question, ctx.answer) };
    return { kind: 'port', port, data };
  },
};

/** The list of a `forEach` at entry: the value of `items`, filtered by `where` read at each element's iteration. */
function forEachItems(ctx: WorkflowNodeDecisionContext): unknown[] {
  const raw = ctx.fields.items;
  const list = Array.isArray(raw) ? [...raw] : raw === null || raw === undefined ? [] : [raw];
  const where = ctx.fields.where;
  if (where === undefined || where === null) return list;
  return list.filter((_, i) => ctx.read.holdsInIteration(where, i, { items: list }));
}

const forEachExecutor = deciding((ctx) => {
  if (ctx.position.kind === 'enter') {
    // M71 `rj12047l`: a list frozen already (a resume) is kept; a later change of its source never counts.
    const frozen = ctx.instance?.items;
    const items = Array.isArray(frozen) ? frozen : forEachItems(ctx);
    return items.length === 0 ? { kind: 'port', port: 'next', data: { items } } : { kind: 'body', iteration: 0, data: { items } };
  }
  const items = Array.isArray(ctx.instance?.items) ? (ctx.instance!.items as unknown[]) : [];
  const next = ctx.position.index + 1;
  return next < items.length ? { kind: 'body', iteration: next } : { kind: 'port', port: 'next' };
});

const loopExecutor = deciding(
  (ctx) => {
    if (ctx.position.kind === 'enter') return { kind: 'body', iteration: 0, data: { round: 0, repeats: 0 } };
    if (ctx.position.how === 'break') return { kind: 'port', port: 'next' };
    // M66 `977hk73a`: `round` is the pass from 0, never reset; a repeat over `max` starts no pass.
    const repeats = num(ctx.instance?.repeats);
    if (repeats >= repeatLimit(ctx.fields.max)) return { kind: 'port', port: 'exhausted' };
    const round = num(ctx.instance?.round) + 1;
    return { kind: 'body', iteration: round, data: { round, repeats: repeats + 1 } };
  },
  {
    // The answer to `max-rounds`: the count of repeats is reset and the next pass starts, the first repeat since the answer.
    answer: (ctx) => {
      const round = num(ctx.instance?.round) + 1;
      return { kind: 'body', iteration: round, data: { round, repeats: 1 } };
    },
  },
);

const endExecutor: WorkflowNodeExecutor = {
  // M71, M66 `st109le9`: the end of the run with the node's `reason`.
  execute: async (ctx) => ({ kind: 'end', reason: typeof ctx.fields.reason === 'string' ? ctx.fields.reason : null }),
};

// ─── Run conditions ───────────────────────────────────────────────────────

/** Whether a row's posture is pinned to plan mode — the subthread of such a value does not touch the tree (M72 `bm70ap42`). */
function postureVetoesTree(row: ContextTypeRow | null | undefined): boolean {
  return !!row && row.posture.kind === 'pinned' && row.posture.planMode;
}

/** The key of the `args` of a node that carries the thread column of a row (`plan_path` → `planPath`). */
function argsKeyOf(row: ContextTypeRow): string | null {
  return row.threadArtifact === null ? null : row.threadArtifact.replace(/_([a-z])/g, (_m, c: string) => c.toUpperCase());
}

/**
 * The run condition `context-type` of `context-agent` (M72 `0n2vkgtm`,
 * 2.1.193): against the project the instance executes in, the node's
 * `contextType` is a row of its context-type registry, its `args` keys are the
 * row's thread column, the key of a mandatory anchoring of that column is
 * given, and `planMode` stands only at a value whose posture follows the
 * thread's flag (a pinned posture decides plan mode by itself). The first
 * error only — `node-unrunnable` names one missing value.
 */
function contextTypeConditionErrors(node: Readonly<Record<string, unknown>>, project: WorkflowNodeRunProject): WorkflowNodeRuleError[] {
  const contextType = str(node.contextType);
  const row = project.contextTypeRow(contextType);
  if (row === undefined) return [{ path: 'contextType', message: `the context type ${JSON.stringify(contextType)} is not a row of the context-type registry of project ${project.projectId}`, value: contextType }];
  const allowed = argsKeyOf(row);
  const args = node.args && typeof node.args === 'object' ? Object.keys(node.args) : [];
  for (const key of args) {
    if (key !== allowed) return [{ path: `args.${key}`, message: `the context type ${contextType} takes no argument ${key}`, value: key }];
  }
  // M72 `0n2vkgtm` (2.1.176): a mandatory anchoring of the `Wątek` column needs its `args` key — no thread of the value without the artifact.
  if (allowed !== null && row.threadAnchoring === 'required' && !args.includes(allowed)) {
    return [{ path: 'args', message: `the context type ${contextType} needs the argument ${allowed}: its thread is anchored to ${row.threadArtifact}`, value: allowed }];
  }
  if (node.planMode !== undefined && row.posture.kind !== 'follow-thread') {
    return [{ path: 'planMode', message: `the context type ${contextType} does not follow the thread's plan-mode flag; the node gives no planMode`, value: 'planMode' }];
  }
  return [];
}

/**
 * 2.1.193 (M66 `2cfcivj6`, `1juyomaa`): the errors of the run conditions of a
 * node's type against the project its instance executes in; `[]` for a type
 * the registry does not hold or when every condition holds.
 */
export function nodeRunConditionErrors(node: WorkflowDescriptionNode | Readonly<Record<string, unknown>>, project: WorkflowNodeRunProject): WorkflowNodeRuleError[] {
  const entry = nodeTypeEntry(asRecord(node).type);
  if (!entry) return [];
  const errs: WorkflowNodeRuleError[] = [];
  for (const condition of entry.runConditions) errs.push(...condition.check(asRecord(node), project));
  return errs;
}

// ─── The host's entries ───────────────────────────────────────────────────

const contextAgent: WorkflowNodeTypeEntry = {
  type: 'context-agent',
  source: HOST,
  fragment: {
    type: 'object',
    required: ['contextType', 'prompt', 'result'],
    additionalProperties: false,
    properties: {
      contextType: { type: 'string', description: 'A value from the context-type registry.' },
      args: {
        type: 'object',
        description: 'Thread-opening arguments from the Thread column of the value\'s row, e.g. planPath.',
        propertyNames: { pattern: '^[a-z][A-Za-z0-9]*$' },
        additionalProperties: ref('template'),
      },
      planMode: { type: 'boolean', description: 'true: the subthread runs in plan mode and does not touch the tree.' },
      model: { type: 'string', description: 'A model alias or {{settings.<key>}}.' },
      effort: {
        description: 'The effort level of the subthread\'s agent or {{settings.<key>}}; absent gives the server\'s default level.',
        anyOf: [{ enum: ['off', 'low', 'medium', 'high', 'max'] }, { type: 'string', pattern: '^\\{\\{settings\\.[^}]+\\}\\}$' }],
      },
      // 2.2.18 (M72 `0n2vkgtm`): optional; `required` stays as it was.
      enableTransagent: {
        type: 'boolean',
        description: "false: the subthread dispatches no turns; absent or true: it dispatches them when the value's row lets threads:dispatch through.",
      },
      prompt: ref('template', 'Template of the subthread\'s first message.'),
      result: { type: 'object', description: 'JSON Schema of the submit_result argument, without the status field.' },
    },
  },
  // M72 `0n2vkgtm`: after an answer to `role-question` or `no-valid-result` the instance runs anew and leaves through `next`.
  ports: [{ name: 'next', when: 'the agent handed a valid result with status: finished', withoutEdge: ENDS, answerEffect: 'next' }],
  kind: 'leaf',
  container: null,
  // M72 `0n2vkgtm`: untouched at `planMode: true` or when the row of `contextType` pins its posture to plan mode.
  tree: { field: 'planMode', resolve: (planMode, node, rowOf) => (planMode === true || postureVetoesTree(rowOf(str(node.contextType))) ? 'untouched' : 'changes') },
  traits: { opensSubthread: { resultSchemaField: 'result' }, acceptsAnswer: true, repeatableOnNoChanges: true },
  waitingReasons: ['no-valid-result', 'role-question'],
  output: { fromSchemaField: 'result', extra: ['status'] },
  pathFields: [],
  templateFields: ['prompt', 'model', 'effort', 'args'],
  staticRules: [
    {
      id: 'model-alias',
      check: (node) => {
        const model = node.model;
        if (typeof model !== 'string' || /^\{\{\s*settings\.[^}]+\}\}$/.test(model)) return [];
        return (SELECTABLE_MODELS as readonly string[]).includes(model)
          ? []
          : [{ path: 'model', message: `${JSON.stringify(model)} is not a model alias of the server (${SELECTABLE_MODELS.join(', ')})` }];
      },
    },
  ],
  // M72 `0n2vkgtm` (2.1.193): `contextType`, the `args` keys and `planMode` against the context-type registry of the project the instance executes in.
  runConditions: [{ id: 'context-type', check: contextTypeConditionErrors }],
  presentation: presentationOf('context-agent'),
  runFile: [{ name: 'attempt', value: 'count', durable: false }],
  executor: contextAgentExecutor,
};

const checks: WorkflowNodeTypeEntry = {
  type: 'checks',
  source: HOST,
  fragment: {
    type: 'object',
    required: ['kind'],
    additionalProperties: false,
    // M73 `kd2voqf2`: `kind` is a non-empty string; a kind with no command in the run's set is no rule — it gives `pass`.
    properties: { kind: { type: 'string', minLength: 1, description: 'A command kind from the project\'s command registry, e.g. check.' } },
  },
  ports: [
    { name: 'pass', when: 'every command passed', withoutEdge: ENDS, answerEffect: null },
    {
      name: 'fail',
      when: 'a command failed',
      withoutEdge: {
        kind: 'waiting',
        waitingReason: 'checks-failed',
        onAnswer: 'repeat-instance',
        question: ({ at, instance }) => {
          const findings = (Array.isArray(instance?.findings) ? instance!.findings : []) as WorkflowFinding[];
          const lines = findings.map((f) => `- ${f.id ? `${f.id}: ` : ''}${f.text}`).join('\n');
          return `The checks of ${at} failed${lines ? `:\n${lines}` : '.'}\nAnswer to run the checks again.`;
        },
      },
      answerEffect: null,
    },
  ],
  kind: 'leaf',
  container: null,
  tree: { fixed: 'changes' },
  traits: NO_TRAITS,
  waitingReasons: ['checks-failed'],
  output: { fields: ['findings'] },
  pathFields: [],
  templateFields: [],
  staticRules: [],
  runConditions: [],
  presentation: presentationOf('checks'),
  runFile: [{ name: 'findings', value: 'findings', durable: false }],
  executor: checksExecutor,
};

const commit: WorkflowNodeTypeEntry = {
  type: 'commit',
  source: HOST,
  fragment: {
    type: 'object',
    required: ['subject'],
    additionalProperties: false,
    properties: {
      subject: ref('template', 'Template of the commit subject.'),
      exceptKinds: { type: 'array', items: { type: 'string', minLength: 1 }, description: 'Root kinds whose files the commit skips.' },
    },
  },
  ports: [
    { name: 'next', when: 'a commit was made', withoutEdge: ENDS, answerEffect: null },
    {
      name: 'empty',
      when: 'the service returned that no commit was made',
      withoutEdge: {
        kind: 'waiting',
        waitingReason: 'no-changes',
        onAnswer: 'repeat-repeatable-before',
        question: ({ at }) =>
          `The commit ${at} found no file a context agent changed since the run's previous commit. Answer to repeat the last context agent before it in a fresh sub-thread.`,
      },
      answerEffect: null,
    },
  ],
  kind: 'leaf',
  container: null,
  tree: { fixed: 'commits' },
  traits: NO_TRAITS,
  waitingReasons: ['no-changes'],
  output: { fields: [] },
  pathFields: [],
  templateFields: ['subject'],
  staticRules: [],
  runConditions: [],
  presentation: presentationOf('commit'),
  runFile: [],
  executor: commitExecutor,
};

const branch: WorkflowNodeTypeEntry = {
  type: 'branch',
  source: HOST,
  fragment: {
    type: 'object',
    required: ['predicate'],
    additionalProperties: false,
    properties: { predicate: ref('predicate', 'A predicate whose result picks the true or false port.') },
  },
  ports: [
    { name: 'true', when: 'the predicate holds', withoutEdge: ENDS, answerEffect: null },
    { name: 'false', when: 'the predicate does not hold', withoutEdge: ENDS, answerEffect: null },
  ],
  kind: 'leaf',
  container: null,
  tree: { fixed: 'untouched' },
  traits: NO_TRAITS,
  waitingReasons: [],
  output: { fields: [] },
  pathFields: ['predicate'],
  templateFields: [],
  staticRules: [],
  runConditions: [],
  presentation: presentationOf('branch'),
  runFile: [],
  executor: branchExecutor,
};

const wait: WorkflowNodeTypeEntry = {
  type: 'wait',
  source: HOST,
  fragment: {
    type: 'object',
    required: ['reason', 'question'],
    additionalProperties: false,
    properties: {
      reason: ref('kebab', 'The waiting reason the run stops with, in kebab-case.'),
      question: ref('template', 'Template of the question a human gets when the run stops.'),
      gate: { type: 'boolean', description: 'true: ports approve and reject instead of answer.' },
    },
  },
  ports: [
    { name: 'answer', when: 'a human answered', withoutEdge: ENDS, answerEffect: 'answer', activeWhen: (node) => node.gate !== true },
    { name: 'approve', when: 'a human approved', withoutEdge: ENDS, answerEffect: 'approve', activeWhen: (node) => node.gate === true },
    { name: 'reject', when: 'a human rejected', withoutEdge: ENDS, answerEffect: 'reject', activeWhen: (node) => node.gate === true },
  ],
  kind: 'leaf',
  container: null,
  tree: { fixed: 'untouched' },
  traits: NO_TRAITS,
  // The reason of a `wait` is the node's own field `reason`, not a fixed reason of the type.
  waitingReasons: [],
  output: { fields: ['answer'] },
  pathFields: [],
  templateFields: ['question'],
  staticRules: [],
  runConditions: [],
  presentation: presentationOf('wait'),
  runFile: [],
  executor: waitExecutor,
};

const forEach: WorkflowNodeTypeEntry = {
  type: 'forEach',
  source: HOST,
  fragment: {
    type: 'object',
    required: ['items', 'as', 'body'],
    additionalProperties: false,
    properties: {
      items: ref('path', 'Path to the list whose items set the body\'s iterations.'),
      as: ref('id', 'The name under which the body reads the current list item.'),
      where: ref('predicate', 'A predicate evaluated against the as item; an item that does not satisfy it drops out of the work list.'),
      body: ref('body', 'The node graph walked once for every list item.'),
    },
  },
  ports: [{ name: 'next', when: 'every item passed the body', withoutEdge: ENDS, answerEffect: null }],
  kind: 'container',
  container: {
    bodyField: 'body',
    bodyRoots: ['$index', '$isLast', '$path'],
    bodyRootFields: ['as'],
    previousIterationRoots: [],
    ownScopeFields: ['where'],
    edgeMarkers: [],
    instanceSegment: '[',
    barrier: true,
    iterationField: null,
    resolveBodyName: (name, rest, frame) => {
      const items = Array.isArray(frame.instance?.items) ? (frame.instance!.items as unknown[]) : [];
      if (name === '$index' || name === '$isLast' || name === '$path') {
        if (rest.length !== 0) return undefined;
        if (name === '$index') return frame.index;
        if (name === '$path') return frame.iterationPath;
        return frame.index === items.length - 1;
      }
      // The name `as`: the current element, or one field of it.
      if (rest.length > 1) return undefined;
      const item = items[frame.index];
      if (rest.length === 0) return item === undefined ? null : item;
      if (!item || typeof item !== 'object' || Array.isArray(item)) return null;
      const v = (item as Record<string, unknown>)[rest[0]!];
      return v === undefined ? null : v;
    },
    stepFields: { $index: (resolve) => resolve('$index'), $isLast: (resolve) => resolve('$isLast') },
  },
  tree: { fixed: 'untouched' },
  traits: NO_TRAITS,
  waitingReasons: [],
  output: { fields: [] },
  pathFields: ['items', 'where'],
  templateFields: [],
  staticRules: [],
  runConditions: [],
  presentation: presentationOf('forEach'),
  runFile: [{ name: 'items', value: 'list', durable: true }],
  executor: forEachExecutor,
};

const loop: WorkflowNodeTypeEntry = {
  type: 'loop',
  source: HOST,
  fragment: {
    type: 'object',
    required: ['max', 'body'],
    additionalProperties: false,
    properties: {
      max: {
        description: 'Repeat limit (@continue): a number or a settings.<key> path.',
        anyOf: [{ type: 'integer', minimum: 0 }, { type: 'string', pattern: '^settings\\.' }],
      },
      body: ref('body', 'The node graph walked in every pass of the loop.'),
    },
  },
  ports: [
    { name: 'next', when: 'the way in the body reached @break', withoutEdge: ENDS, answerEffect: null },
    {
      name: 'exhausted',
      when: 'the next repeat would exceed max',
      withoutEdge: {
        kind: 'waiting',
        waitingReason: 'max-rounds',
        onAnswer: 'executor',
        question: ({ at, instance, fields }) =>
          `The loop ${at} used its limit of ${repeatLimit(fields.max)} repeats after pass ${num(instance?.round)}. Answer to start its next pass.`,
      },
      answerEffect: null,
    },
  ],
  kind: 'container',
  container: {
    bodyField: 'body',
    bodyRoots: ['loop', 'previous'],
    bodyRootFields: [],
    previousIterationRoots: ['previous'],
    ownScopeFields: [],
    edgeMarkers: ['@break', '@continue'],
    instanceSegment: '[',
    barrier: false,
    iterationField: 'round',
    resolveBodyName: (name, rest, frame) => (name === 'loop' && rest.length === 1 && rest[0] === 'round' ? frame.index : undefined),
    stepFields: { loop: (resolve) => ({ round: resolve('loop.round') }) },
  },
  tree: { fixed: 'untouched' },
  traits: NO_TRAITS,
  waitingReasons: ['max-rounds'],
  output: { fields: ['round'] },
  pathFields: ['max'],
  templateFields: [],
  staticRules: [],
  runConditions: [],
  presentation: presentationOf('loop'),
  runFile: [{ name: 'round', value: 'count', durable: false }, { name: 'repeats', value: 'count', durable: false }],
  executor: loopExecutor,
};

const end: WorkflowNodeTypeEntry = {
  type: 'end',
  source: HOST,
  fragment: {
    type: 'object',
    required: [],
    additionalProperties: false,
    properties: { reason: ref('kebab', 'The end reason written to the run\'s endReason, in kebab-case.') },
  },
  ports: [],
  kind: 'end',
  container: null,
  tree: { fixed: 'ends' },
  traits: NO_TRAITS,
  waitingReasons: [],
  output: { fields: [] },
  pathFields: [],
  templateFields: [],
  staticRules: [],
  runConditions: [],
  presentation: presentationOf('end'),
  runFile: [],
  executor: endExecutor,
};

/** The entries the host package contributes. */
export const HOST_WORKFLOW_NODE_TYPE_ENTRIES: readonly WorkflowNodeTypeEntry[] = [contextAgent, checks, commit, branch, wait, forEach, loop, end];

// ─── Source gate (M66 `mbe1zy5j`) ─────────────────────────────────────────

/**
 * The source gate: an entry enters the registry only from the host package.
 * 2.1.142 (index, open question #97): this is the only thing that keeps
 * plugins from contributing node types — no rule of the engine names a type.
 * Opening it waits for an L11 entry and a decision on whether a plugin's type
 * may run code; until then only `source.package === 'host'` is admitted.
 */
export function admitWorkflowNodeTypeEntry(entry: WorkflowNodeTypeEntry): boolean {
  return entry.source.package === 'host';
}

/** Builds the registry from candidate entries, through the source gate. */
export function buildWorkflowNodeTypeRegistry(candidates: readonly WorkflowNodeTypeEntry[]): ReadonlyMap<string, WorkflowNodeTypeEntry> {
  const map = new Map<string, WorkflowNodeTypeEntry>();
  for (const entry of candidates) if (admitWorkflowNodeTypeEntry(entry) && !map.has(entry.type)) map.set(entry.type, entry);
  return map;
}

/** The registry of node types: a constant code map type → entry. */
export const WORKFLOW_NODE_TYPES: ReadonlyMap<string, WorkflowNodeTypeEntry> = buildWorkflowNodeTypeRegistry(HOST_WORKFLOW_NODE_TYPE_ENTRIES);

// ─── Readers of the entry ─────────────────────────────────────────────────

/** The entry of `type`, or `undefined` for a type the registry does not hold. */
export function nodeTypeEntry(type: unknown): WorkflowNodeTypeEntry | undefined {
  return typeof type === 'string' ? WORKFLOW_NODE_TYPES.get(type) : undefined;
}

/** The types the registry holds, in index order. */
export function registeredNodeTypes(): string[] {
  return [...WORKFLOW_NODE_TYPES.keys()];
}

const asRecord = (node: WorkflowDescriptionNode | Readonly<Record<string, unknown>>) => node as unknown as Readonly<Record<string, unknown>>;

/** The ports of a node — of its type, filtered by `activeWhen`. */
export function nodeTypePorts(node: WorkflowDescriptionNode | Readonly<Record<string, unknown>>): readonly WorkflowNodePort[] {
  const entry = nodeTypeEntry(asRecord(node).type);
  return entry ? entry.ports.filter((p) => !p.activeWhen || p.activeWhen(asRecord(node))) : [];
}

/** No row known: the tree effect reads the node's own fields alone. */
const NO_ROWS: WorkflowNodeTreeRowLookup = () => undefined;

/**
 * The tree effect of a node. `contextTypeRow` gives the rows of the
 * context-type registry a type's tree may read (M72 `0n2vkgtm`: a value whose
 * posture is pinned to plan mode leaves the tree untouched); absent — none.
 */
export function nodeTreeEffect(
  node: WorkflowDescriptionNode | Readonly<Record<string, unknown>>,
  contextTypeRow: WorkflowNodeTreeRowLookup = NO_ROWS,
): WorkflowNodeTreeEffect {
  const entry = nodeTypeEntry(asRecord(node).type);
  if (!entry) return 'untouched';
  return 'fixed' in entry.tree ? entry.tree.fixed : entry.tree.resolve(asRecord(node)[entry.tree.field], asRecord(node), contextTypeRow);
}

/** The container of a node's type, or `null` for a type that is not a container. */
export function nodeContainer(node: WorkflowDescriptionNode | Readonly<Record<string, unknown>> | undefined): WorkflowNodeContainer | null {
  if (!node) return null;
  const entry = nodeTypeEntry(asRecord(node).type);
  return entry && entry.kind === 'container' ? entry.container : null;
}

/** The body of a container node (in its entry's body field), or `undefined`. */
export function nodeBody<B = unknown>(node: WorkflowDescriptionNode | Readonly<Record<string, unknown>> | undefined): B | undefined {
  const container = nodeContainer(node);
  if (!container || !node) return undefined;
  const body = asRecord(node)[container.bodyField];
  return body && typeof body === 'object' ? (body as B) : undefined;
}

/** Whether `name` is a body name of a container node: one of its type's body roots, or the value of one of its body root fields. */
export function containerProvidesName(node: WorkflowDescriptionNode | Readonly<Record<string, unknown>> | undefined, name: string): boolean {
  const container = nodeContainer(node);
  if (!container || !node) return false;
  return container.bodyRoots.includes(name) || container.bodyRootFields.some((f) => asRecord(node)[f] === name);
}

/** The type that declares `name` as a body root, or `null`. */
export function bodyRootOwner(name: string, registry: ReadonlyMap<string, WorkflowNodeTypeEntry> = WORKFLOW_NODE_TYPES): string | null {
  for (const [type, entry] of registry) if (entry.container?.bodyRoots.includes(name)) return type;
  return null;
}

// ─── Completeness at process start (M66 `1et8bjvv`) ───────────────────────

const KEBAB_RE = /^[a-z0-9]+(-[a-z0-9]+)*$/;

/** The violations of the registry's construction invariants; `[]` when it is complete. */
export function workflowNodeTypeRegistryProblems(
  registry: ReadonlyMap<string, WorkflowNodeTypeEntry> = WORKFLOW_NODE_TYPES,
  index: readonly WorkflowNodeTypeIndexRow[] = WORKFLOW_NODE_TYPE_INDEX,
): string[] {
  const problems: string[] = [];
  const indexed = new Set(index.map((r) => r.type));
  for (const t of indexed) if (!registry.has(t)) problems.push(`the index row ${t} has no registry entry`);
  for (const t of registry.keys()) if (!indexed.has(t)) problems.push(`the registry entry ${t} has no index row`);

  const reasons = new Map<string, string>();
  const bodyNames = new Map<string, string>();
  const runFileFields = new Map<string, WorkflowRunFileField>();
  for (const [type, entry] of registry) {
    if (entry.type !== type) problems.push(`the registry key ${type} holds the entry of ${entry.type}`);
    if (!entry.executor || typeof entry.executor.execute !== 'function') problems.push(`${type}: the entry has no executor`);
    const ports = entry.ports.map((p) => p.name);
    if (new Set(ports).size !== ports.length) problems.push(`${type}: port names are not unique`);
    if (entry.kind === 'end' && ports.length > 0) problems.push(`${type}: a type of kind end has no ports`);
    if ((entry.kind === 'container') !== (entry.container !== null)) problems.push(`${type}: only a type of kind container, and every one, has a body`);
    if (entry.kind === 'container' && !entry.executor?.decide) problems.push(`${type}: a container type decides its body without I/O (executor.decide)`);
    for (const f of entry.runFile) {
      if ((f.name as string) === 'status' || (f.name as string) === 'result') problems.push(`${type}: the run-file field ${f.name} is the engine's`);
      const other = runFileFields.get(f.name);
      if (other !== undefined && (other.value !== f.value || other.durable !== f.durable)) problems.push(`${type}: the run-file field ${f.name} is declared otherwise by another type`);
      runFileFields.set(f.name, f);
    }
    if (entry.presentation.kind !== entry.kind) problems.push(`${type}: the presentation's kind is not the entry's`);
    if ((entry.presentation.bodyField ?? null) !== (entry.container?.bodyField ?? null)) problems.push(`${type}: the presentation's body field is not the entry's`);
    if ((entry.presentation.iteration !== null) !== (entry.kind === 'container')) problems.push(`${type}: only a container type, and every one, presents its iterations`);
    const fragment = entry.fragment;
    if (fragment.additionalProperties !== false) problems.push(`${type}: the schema fragment must have additionalProperties: false`);
    const props = (fragment.properties ?? {}) as Record<string, unknown>;
    if ('type' in props || 'id' in props) problems.push(`${type}: the schema fragment must not declare type or id`);
    if (entry.container && !(entry.container.bodyField in props)) problems.push(`${type}: the body field ${entry.container.bodyField} is not a field of the fragment`);
    if ('field' in entry.tree && !(entry.tree.field in props)) problems.push(`${type}: the tree field ${entry.tree.field} is not a field of the fragment`);
    for (const reason of entry.waitingReasons) {
      if (!KEBAB_RE.test(reason)) problems.push(`${type}: the waiting reason ${reason} is not kebab-case`);
      if (ENGINE_WAITING_REASONS.includes(reason)) problems.push(`${type}: the waiting reason ${reason} is the engine's`);
      const owner = reasons.get(reason);
      if (owner !== undefined && owner !== type) problems.push(`${type}: the waiting reason ${reason} is already ${owner}'s`);
      reasons.set(reason, type);
    }
    for (const p of entry.ports) {
      if (p.withoutEdge.kind === 'waiting' && !entry.waitingReasons.includes(p.withoutEdge.waitingReason)) {
        problems.push(`${type}: the port ${p.name} waits with ${p.withoutEdge.waitingReason}, which the type does not contribute`);
      }
      if (p.withoutEdge.kind === 'waiting' && p.withoutEdge.onAnswer === 'executor' && !entry.executor?.answer) {
        problems.push(`${type}: the answer to the waiting of port ${p.name} is the executor's, which takes no answer`);
      }
      if (p.answerEffect !== null && !ports.includes(p.answerEffect)) problems.push(`${type}: the answer effect of port ${p.name} names no port of the type`);
    }
    if (entry.container) {
      for (const root of entry.container.previousIterationRoots) {
        if (!entry.container.bodyRoots.includes(root)) problems.push(`${type}: the previous-iteration root ${root} is not a body root`);
      }
      for (const name of [...entry.container.bodyRoots, ...entry.container.edgeMarkers]) {
        if (ENGINE_PATH_ROOTS.includes(name)) problems.push(`${type}: the body name ${name} is a root of the engine`);
        const owner = bodyNames.get(name);
        if (owner !== undefined && owner !== type) problems.push(`${type}: the body name ${name} is already ${owner}'s`);
        bodyNames.set(name, type);
      }
    }
  }
  return problems;
}

/** Thrown at process start when the registry breaks a construction invariant. */
export class WorkflowNodeTypeRegistryError extends Error {
  readonly code = 'WORKFLOW_NODE_TYPE_REGISTRY_INVALID';
  constructor(readonly problems: readonly string[]) {
    super(`WORKFLOW_NODE_TYPE_REGISTRY_INVALID: ${problems.join('; ')}`);
    this.name = 'WorkflowNodeTypeRegistryError';
  }
}

/** M66 `1et8bjvv`: the host checks the registry at process start; a violation fails the start. */
export function validateWorkflowNodeTypeRegistry(): void {
  const problems = workflowNodeTypeRegistryProblems();
  if (problems.length > 0) throw new WorkflowNodeTypeRegistryError(problems);
}

// ─── Composition of the description schema (M66 `ys98qkcz`) ───────────────

/** The envelope of `c4s-workflow/1` (code-snippet `schemat-opisu-workflow`), without `$defs/node`. */
const ENVELOPE = {
  $schema: 'https://json-schema.org/draft/2020-12/schema',
  $id: 'c4s-workflow/1',
  title: 'Opis workflowu C4S',
  type: 'object',
  required: ['$schema', 'description', 'inputs', 'commitRepository', 'entry', 'nodes'],
  additionalProperties: false,
  properties: {
    $schema: { const: 'c4s-workflow/1' },
    description: { type: 'string', minLength: 1 },
    settings: {
      type: 'object',
      propertyNames: { allOf: [ref('id'), { not: { const: 'commands' } }] },
      additionalProperties: ref('settingDecl'),
    },
    inputs: {
      type: 'object',
      minProperties: 1,
      maxProperties: 1,
      propertyNames: ref('id'),
      additionalProperties: {
        type: 'object',
        required: ['type', 'kind'],
        additionalProperties: false,
        properties: {
          type: { const: 'artifact' },
          kind: { enum: ['plans', 'briefs', 'patches'] },
          project: { enum: ['run', 'param'], default: 'run' },
        },
      },
    },
    commitRepository: { enum: ['spec', 'code'] },
    entry: ref('id'),
    nodes: ref('nodes'),
    edges: ref('edges'),
    outputs: {
      type: 'object',
      additionalProperties: false,
      properties: { decisions: ref('paths'), conflicts: ref('paths') },
    },
  },
  $defs: {
    id: { type: 'string', pattern: '^[a-z][A-Za-z0-9]*$' },
    kebab: { type: 'string', pattern: '^[a-z0-9]+(-[a-z0-9]+)*$' },
    settingDecl: {
      oneOf: [
        { type: 'object', required: ['type', 'default'], additionalProperties: false, properties: { type: { const: 'boolean' }, default: { type: 'boolean' }, description: { type: 'string' } } },
        {
          type: 'object',
          required: ['type', 'default'],
          additionalProperties: false,
          properties: { type: { const: 'integer' }, default: { type: 'integer' }, minimum: { type: 'integer' }, maximum: { type: 'integer' }, description: { type: 'string' } },
        },
        {
          type: 'object',
          required: ['type', 'default'],
          additionalProperties: false,
          properties: { type: { const: 'string' }, default: { type: 'string' }, enum: { type: 'array', minItems: 1, items: { type: 'string' } }, description: { type: 'string' } },
        },
      ],
    },
    path: { type: 'string', pattern: '^\\$?[a-z][A-Za-z0-9]*(\\.[A-Za-z0-9_-]+)*$' },
    paths: { oneOf: [ref('path'), { type: 'array', minItems: 1, items: ref('path') }] },
    template: { type: 'string', minLength: 1 },
    predicate: {
      oneOf: [
        { type: 'object', required: ['path', 'is'], additionalProperties: false, properties: { path: ref('path'), is: { enum: ['empty', 'nonEmpty'] } } },
        { type: 'object', required: ['path', 'equals'], additionalProperties: false, properties: { path: ref('path'), equals: { type: ['string', 'number', 'boolean', 'null'] } } },
      ],
    },
    nodes: { type: 'object', minProperties: 1, propertyNames: ref('id'), additionalProperties: ref('node') },
    edges: {
      type: 'array',
      items: {
        type: 'object',
        required: ['from', 'port', 'to'],
        additionalProperties: false,
        properties: {
          from: ref('id'),
          port: { type: 'string', pattern: '^[a-z][a-z0-9-]*$' },
          to: { anyOf: [ref('id'), { type: 'string', pattern: '^@[a-z]+$' }] },
        },
      },
    },
    body: {
      type: 'object',
      required: ['entry', 'nodes'],
      additionalProperties: false,
      properties: { entry: ref('id'), nodes: ref('nodes'), edges: ref('edges') },
    },
  },
} as const;

/**
 * The shared `$defs` of the envelope the fragments of the card field „Pola”
 * point at (`path`, `template`, `predicate`, `body`, `kebab`, `id`) — the
 * `defs` of the client projection of the registry (spec-operation
 * `list-workflow-node-types`, dto `workflow-node-types-response`).
 */
export const WORKFLOW_NODE_FIELD_DEF_NAMES = ['path', 'template', 'predicate', 'body', 'kebab', 'id'] as const;

/** The shared `$defs` of the envelope named by {@link WORKFLOW_NODE_FIELD_DEF_NAMES}. */
export function workflowNodeFieldDefs(): Record<string, unknown> {
  const defs = ENVELOPE.$defs as Readonly<Record<string, unknown>>;
  const out: Record<string, unknown> = {};
  for (const name of WORKFLOW_NODE_FIELD_DEF_NAMES) out[name] = defs[name];
  return out;
}

/** The branch of `$defs/node` for one entry: the card's fragment with `type` added as a constant and required. */
export function nodeTypeSchemaBranch(entry: WorkflowNodeTypeEntry): Record<string, unknown> {
  const fragment = entry.fragment as Record<string, unknown>;
  const required = Array.isArray(fragment.required) ? (fragment.required as string[]) : [];
  const properties = (fragment.properties ?? {}) as Record<string, unknown>;
  return { ...fragment, type: 'object', required: ['type', ...required], properties: { type: { const: entry.type }, ...properties } };
}

/** The schema `c4s-workflow/1` composed from the envelope and the registry. */
export function composeWorkflowDescriptionSchema(registry: ReadonlyMap<string, WorkflowNodeTypeEntry> = WORKFLOW_NODE_TYPES): Record<string, unknown> {
  const branches: Record<string, unknown> = {};
  for (const entry of registry.values()) branches[entry.type] = nodeTypeSchemaBranch(entry);
  return {
    ...ENVELOPE,
    $defs: {
      ...ENVELOPE.$defs,
      node: { oneOf: [...registry.keys()].map((t) => ref(t)) },
      ...branches,
    },
  };
}
