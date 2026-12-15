/**
 * 2.1.129 — M70 (Workflow Description): the owning core of the operation
 * `get_workflow_description` (spec-operation `get-workflow-description`).
 *
 * The project has exactly one workflow description: the one file of the file
 * map of the `workflow` kind, in the single root of that kind (M70
 * `bl2pozns`). The root is resolved from the registry BY KIND and the file
 * name comes from the kind's declaration (`glixc8kp`, No-hardcode assert) —
 * never from a root id or a config key.
 *
 * The read is of the WORKING state of the file, not of a release: what runs in
 * other projects is read from the latest release by the engine's workflow
 * registry (M66). A missing file is no refusal — `content` and `hash` are
 * `null`, which the graph view shows as its `empty` state. A file that does not
 * parse as JSON comes back with its content and the parser's message, and no
 * rule is counted. A syntactically valid file comes back with the errors the
 * engine's description rules find in it, each with the path of a node or a
 * field (DTO `workflow-description-response`); the operation reports them and
 * fixes nothing. The read takes no repository lock and writes nothing.
 *
 * 2.1.129 — also the owning core of `update_workflow_description`
 * (spec-operation `update-workflow-description`, M70 `kf1l3e46`): the write of
 * the WHOLE file, guarded by `expectedHash`. Only content that does not parse
 * as JSON is refused, before the file is touched; the registry's rules are not
 * checked before the write — the answer carries the errors counted after it,
 * exactly as the read counts them. The write changes the working tree alone:
 * no commit, no release, so what runs in other projects (the latest release,
 * read by the engine's registry) does not change until the next release.
 */
import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { describedNodes, type WorkflowDescription } from '../workflows/description.js';
import { descriptionNodePath, validateWorkflowDescription } from '../workflows/description-validation.js';
import { nodeProjectRuleErrors, type WorkflowNodeRuleProject } from '../workflows/node-types.js';
import { CONTEXT_TYPE_REGISTRY } from '../services/context-types/registry.js';
import { DomainError } from '../services/tags.js';
import {
  WORKFLOW_DESCRIPTION_CONFLICT,
  WORKFLOW_DESCRIPTION_NOT_JSON,
} from './workflow-description-tools-schema.js';
import { WORKFLOW_DESCRIPTION_EXISTS } from '../workflow-templates/templates-schema.js';
import { workflowDescriptionFileName, type RegistryRoot } from '../../shared/root-kinds.js';

/** One rule error of the description: `path` names a node or a field, `message` is in English. */
export interface WorkflowDescriptionError {
  path: string;
  message: string;
}

/** DTO `workflow-description-response`. */
export interface WorkflowDescriptionResponse {
  /** The whole text of the description file; `null` when the project has no description yet. */
  content: string | null;
  /** sha256 of the file's content; `null` without a description. */
  hash: string | null;
  /** The parser's message when the file is not valid JSON; `errors` is then empty. */
  jsonError: string | null;
  /** The errors of the workflow registry's rules. */
  errors: WorkflowDescriptionError[];
  /**
   * M72 `0n2vkgtm`: the context-type values whose registry row pins its posture
   * to plan mode — the graph draws the plan-mode marker at a `context-agent` of
   * such a value from the same source as its tree effect, never from the name.
   */
  planPinnedContextTypes: string[];
}

/** The values of the context-type registry whose posture is pinned to plan mode (M72 `bm70ap42`). */
export function planPinnedContextTypes(): string[] {
  return Object.entries(CONTEXT_TYPE_REGISTRY)
    .filter(([, row]) => row.posture.kind === 'pinned' && row.posture.planMode)
    .map(([value]) => value)
    .sort();
}

/** sha256 (hex) of a description's text — the `hash` of the read and the `expectedHash` of the write. */
export function workflowDescriptionHash(content: string): string {
  return createHash('sha256').update(content, 'utf8').digest('hex');
}

/**
 * The errors of a parsed description under the rules the engine's workflow
 * registry applies to a description (M66 `j50xaclv`: the engine's internal
 * validation of the description, {@link validateWorkflowDescription} — the
 * schema `c4s-workflow/1` and the static rules, each error with the path of a
 * node or a field — and the static rules „against the project” of every
 * node's type, against the values of the context-type registry, e.g. the
 * `contextType` of a `context-agent`). `knownContextTypes` defaults to the
 * process-wide context-type registry.
 */
export function workflowDescriptionErrors(
  parsed: unknown,
  knownContextTypes: ReadonlySet<string> = new Set(Object.keys(CONTEXT_TYPE_REGISTRY)),
): WorkflowDescriptionError[] {
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return [{ path: '', message: 'the description must be a JSON object' }];
  }
  const desc = parsed as WorkflowDescription;
  let described: ReturnType<typeof describedNodes>;
  try {
    described = describedNodes(desc);
  } catch (err) {
    return [{ path: 'nodes', message: `the nodes of the description cannot be read: ${(err as Error).message}` }];
  }
  const errors: WorkflowDescriptionError[] = [];
  try {
    errors.push(...validateWorkflowDescription(desc));
  } catch (err) {
    errors.push({ path: '', message: `the description cannot be checked: ${(err as Error).message}` });
  }

  // M66 `t7abl151`: the rules „against the project” of every node's type, against the known context types by value only.
  const project: WorkflowNodeRuleProject = { contextTypeRow: (value) => (knownContextTypes.has(value) ? null : undefined) };
  for (const { id, node, containers } of described) {
    if (!node) continue;
    const base = descriptionNodePath(containers, id);
    for (const e of nodeProjectRuleErrors(node, project)) errors.push({ path: e.path === '' ? base : `${base}.${e.path}`, message: e.message });
  }
  return errors;
}

/** The working state of the description of a project whose root of kind `workflow` is `root`. */
export async function readWorkflowDescription(cwd: string, root: Pick<RegistryRoot, 'dir'>): Promise<WorkflowDescriptionResponse> {
  const file = path.resolve(cwd, root.dir, workflowDescriptionFileName());
  let content: string;
  try {
    content = await fs.readFile(file, 'utf8');
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return { content: null, hash: null, jsonError: null, errors: [], planPinnedContextTypes: planPinnedContextTypes() };
    throw err;
  }
  const hash = workflowDescriptionHash(content);
  let parsed: unknown;
  try {
    parsed = JSON.parse(content);
  } catch (err) {
    return { content, hash, jsonError: (err as Error).message, errors: [], planPinnedContextTypes: planPinnedContextTypes() };
  }
  return { content, hash, jsonError: null, errors: workflowDescriptionErrors(parsed), planPinnedContextTypes: planPinnedContextTypes() };
}

/**
 * What the project context hands the channels of the operation: the read over
 * its one root of kind `workflow`, resolved by kind when the context is built.
 */
export interface WorkflowDescriptionReader {
  read(): Promise<WorkflowDescriptionResponse>;
}

export function workflowDescriptionReader(cwd: string, root: Pick<RegistryRoot, 'dir'>): WorkflowDescriptionReader {
  return { read: () => readWorkflowDescription(cwd, root) };
}

/** The input of `update_workflow_description`. */
export interface UpdateWorkflowDescriptionInput {
  /** The whole description as JSON text. */
  content: string;
  /** The hash of the file on disk; omitted only when the project has no description yet. */
  expectedHash?: string;
}

/** The answer of `update_workflow_description`: the hash of the saved content and the rule errors counted after the write. */
export interface UpdateWorkflowDescriptionResult {
  hash: string;
  errors: WorkflowDescriptionError[];
}

/** `WORKFLOW_DESCRIPTION_CONFLICT`, carrying the current hash (absent when there is no file) as its remedy. */
class WorkflowDescriptionConflictError extends DomainError {
  constructor(
    message: string,
    hint: string,
    public readonly currentHash?: string,
  ) {
    super(WORKFLOW_DESCRIPTION_CONFLICT, message, hint);
  }
}

/** One write at a time per description file, so the hash check and the write are one step for this process. */
const writeQueues = new Map<string, Promise<unknown>>();

function serialized<T>(key: string, run: () => Promise<T>): Promise<T> {
  const previous = writeQueues.get(key) ?? Promise.resolve();
  const next = previous.catch(() => undefined).then(run);
  const tail = next.catch(() => undefined);
  writeQueues.set(key, tail);
  void tail.then(() => {
    if (writeQueues.get(key) === tail) writeQueues.delete(key);
  });
  return next;
}

async function readCurrent(file: string): Promise<string | null> {
  try {
    return await fs.readFile(file, 'utf8');
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw err;
  }
}

/**
 * `update_workflow_description` — replaces the description file of the root of
 * kind `workflow` with `content`. Refuses content that is not JSON
 * (`WORKFLOW_DESCRIPTION_NOT_JSON`) before touching the file, and an
 * `expectedHash` that is not the hash of the file on disk — also one given
 * with no file, or one omitted with a file (`WORKFLOW_DESCRIPTION_CONFLICT`).
 * The registry's rules are not checked before the write: a description that
 * breaks them is saved, and the answer carries the errors.
 */
export async function updateWorkflowDescription(
  cwd: string,
  root: Pick<RegistryRoot, 'dir'>,
  input: UpdateWorkflowDescriptionInput,
): Promise<UpdateWorkflowDescriptionResult> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(input.content);
  } catch (err) {
    throw new DomainError(
      WORKFLOW_DESCRIPTION_NOT_JSON,
      `the content is not valid JSON: ${(err as Error).message}`,
      'send the whole description as valid JSON text; nothing was written',
    );
  }
  const dir = path.resolve(cwd, root.dir);
  const file = path.join(dir, workflowDescriptionFileName());
  return serialized(file, async () => {
    const current = await readCurrent(file);
    const currentHash = current === null ? null : workflowDescriptionHash(current);
    const expected = input.expectedHash;
    if (currentHash === null && expected !== undefined) {
      throw new WorkflowDescriptionConflictError(
        'the project has no workflow description, but expectedHash was given',
        'omit expectedHash to create the description',
      );
    }
    if (currentHash !== null && expected !== currentHash) {
      throw new WorkflowDescriptionConflictError(
        expected === undefined
          ? 'the project already has a workflow description, but expectedHash was omitted'
          : 'expectedHash is not the hash of the workflow description on disk',
        'read the description again with get_workflow_description and redo the edit on the fresh content',
        currentHash,
      );
    }
    await writeWhole(dir, file, input.content);
    return { hash: workflowDescriptionHash(input.content), errors: workflowDescriptionErrors(parsed) };
  });
}

/** Writes the whole description file: a temporary file renamed over it. */
async function writeWhole(dir: string, file: string, content: string): Promise<void> {
  await fs.mkdir(dir, { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  await fs.writeFile(tmp, content, 'utf8');
  await fs.rename(tmp, file);
}

/**
 * Creates the description file of the root of kind `workflow` with `content`,
 * only while the project has none — the write of `import_workflow_template`.
 * It runs in the same per-file queue as {@link updateWorkflowDescription}, so
 * the existence check and the write are one step against the agent's write as
 * well. A file already on disk is refused with `WORKFLOW_DESCRIPTION_EXISTS`
 * and left as it is.
 */
export async function createWorkflowDescription(
  cwd: string,
  root: Pick<RegistryRoot, 'dir'>,
  content: string,
): Promise<{ hash: string }> {
  const dir = path.resolve(cwd, root.dir);
  const file = path.join(dir, workflowDescriptionFileName());
  return serialized(file, async () => {
    if ((await readCurrent(file)) !== null) {
      throw new DomainError(
        WORKFLOW_DESCRIPTION_EXISTS,
        'this project already has a workflow description',
        'ask the workflow editor agent to change the description; the import does not overwrite it',
      );
    }
    await writeWhole(dir, file, content);
    return { hash: workflowDescriptionHash(content) };
  });
}

/** What the project context hands the write channel: the write over its one root of kind `workflow`. */
export interface WorkflowDescriptionWriter {
  update(input: UpdateWorkflowDescriptionInput): Promise<UpdateWorkflowDescriptionResult>;
}

export function workflowDescriptionWriter(cwd: string, root: Pick<RegistryRoot, 'dir'>): WorkflowDescriptionWriter {
  return { update: (input) => updateWorkflowDescription(cwd, root, input) };
}
