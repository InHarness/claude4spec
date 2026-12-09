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
 */
import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { describedNodes, workflowDescriptionProblems, type WorkflowDescription } from '../workflows/description.js';
import { CONTEXT_TYPE_REGISTRY } from '../services/context-types/registry.js';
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
}

/** sha256 (hex) of a description's text — the `hash` of the read and the `expectedHash` of the write. */
export function workflowDescriptionHash(content: string): string {
  return createHash('sha256').update(content, 'utf8').digest('hex');
}

/** The path of a node in the description: `nodes.<a>.body.nodes.<b>` for a node in the body of `a`. */
function nodePath(containers: readonly string[], id: string): string {
  return [...containers, id].map((c) => `nodes.${c}`).join('.body.');
}

/**
 * The errors of a parsed description under the rules the engine's workflow
 * registry applies to a description (M66 `j50xaclv`,
 * {@link workflowDescriptionProblems}, and the `contextType` of every
 * `context-agent` naming a value of the context-type registry), each bound to
 * the path of the node or field it concerns. `knownContextTypes` defaults to
 * the process-wide context-type registry.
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
  const pathOfNode = new Map<string, string>();
  for (const { id, containers } of described) if (!pathOfNode.has(id)) pathOfNode.set(id, nodePath(containers, id));

  const errors: WorkflowDescriptionError[] = [];
  let problems: string[];
  try {
    problems = workflowDescriptionProblems(desc);
  } catch (err) {
    problems = [];
    errors.push({ path: '', message: `the description cannot be checked: ${(err as Error).message}` });
  }
  for (const message of problems) errors.push({ path: problemPath(message, pathOfNode), message });

  for (const { id, node, containers } of described) {
    if (node?.type === 'context-agent' && !knownContextTypes.has(node.contextType)) {
      errors.push({
        path: `${nodePath(containers, id)}.contextType`,
        message: `unknown context type ${JSON.stringify(node.contextType)}`,
      });
    }
  }
  return errors;
}

/**
 * The path a problem of the engine's rules concerns, read from the shape of its
 * message: `$schema …`, `node id <id> …` and `<reader>.<field>: <path> …`
 * (the reader being a node id or `outputs`). `''` — the whole description.
 */
function problemPath(message: string, pathOfNode: ReadonlyMap<string, string>): string {
  if (message.startsWith('$schema')) return '$schema';
  const dup = /^node id (\S+) /.exec(message);
  if (dup) return pathOfNode.get(dup[1]!) ?? `nodes.${dup[1]}`;
  const read = /^([^.\s:]+)\.([^:]+): /.exec(message);
  if (read) {
    const [, reader, field] = read;
    if (reader === 'outputs') return `outputs.${field}`;
    const at = pathOfNode.get(reader!);
    if (at) return `${at}.${field}`;
  }
  return '';
}

/** The working state of the description of a project whose root of kind `workflow` is `root`. */
export async function readWorkflowDescription(cwd: string, root: Pick<RegistryRoot, 'dir'>): Promise<WorkflowDescriptionResponse> {
  const file = path.resolve(cwd, root.dir, workflowDescriptionFileName());
  let content: string;
  try {
    content = await fs.readFile(file, 'utf8');
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return { content: null, hash: null, jsonError: null, errors: [] };
    throw err;
  }
  const hash = workflowDescriptionHash(content);
  let parsed: unknown;
  try {
    parsed = JSON.parse(content);
  } catch (err) {
    return { content, hash, jsonError: (err as Error).message, errors: [] };
  }
  return { content, hash, jsonError: null, errors: workflowDescriptionErrors(parsed) };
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
