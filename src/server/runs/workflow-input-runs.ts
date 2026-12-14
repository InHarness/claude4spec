import type { RemoteRunRegistry } from './remote-run-registry.js';
import type { RunRemoteHost } from './run-remote.js';
import { ARTIFACT_ROOT_KIND, type ArtifactKind } from '../services/artifact-registry.js';
import {
  WORKFLOW_INPUT_RUN_STATE_UNKNOWN,
  type WorkflowInputRunRow,
  type WorkflowRunInput,
} from '../../shared/workflow-runs.js';

/** The state of one Run as the list carries it. */
export interface WorkflowInputRunState {
  state: string;
  outcome?: string;
}

/** A Run in this state never moves again, so its state is not read again. */
const FINAL_STATES: readonly string[] = ['finished'];

/**
 * 2.1.129 (M66 `zayvd1h0`) — the root kind of an artifact kind, as the order
 * resolves the artifact's root: a registry row of a new order carries the
 * artifact-kind key (`plans`, `briefs`), an older row and a workflow's
 * declared input the singular kind (`plan`, `brief`); both read as one root.
 */
function rootKindOf(kind: string): string {
  return Object.hasOwn(ARTIFACT_ROOT_KIND, kind) ? ARTIFACT_ROOT_KIND[kind as ArtifactKind] : kind;
}

/**
 * 2.1.113 — endpoint `get-api-workflow-runs`: the Runs whose input is a
 * workflow input of this project, as `runs` next to the run files. The
 * workflow input of a Run is a `plan` (the workflow `plan-execution`, M63) or,
 * 2.1.115 (M55 `x3t8r0bg`, `92k7635u`), a `brief` (the workflow
 * `brief-implementation`, M65), so the rows are the registry's rows with a plan
 * path or with a brief whose Run's project is this one (M55 `gsw1z1h3`), read
 * in process, newest first. A brief row carries the input as the workflow takes
 * it: the brief's specification project and its path. The badge at a brief
 * reads the state of its Run from here — not from the implementation list. The state of each Run comes from the
 * in-process read of the Run (`getRunState` of run-read.ts — the host, never
 * the REST channel); a Run whose host does not answer is listed with the state
 * {@link WORKFLOW_INPUT_RUN_STATE_UNKNOWN}, never a refusal of the list.
 */
export interface WorkflowInputRunsDeps {
  /** The project whose Runs are listed (the registry's `project_id`). */
  projectId: string;
  /**
   * 2.1.116 (endpoint `get-api-workflow-runs`): the artifact kinds that are the
   * input (`Wejście`) of a workflow this project has. A Remote Run whose
   * artifact from `task` is of another kind is no workflow input of this
   * project and is left out. Absent — every artifact kind is listed.
   */
  inputKinds?: () => ReadonlySet<string> | Promise<ReadonlySet<string>>;
  /** The workspace of this process; without a home there is no workspace DB, so no Runs. */
  workspace(): { home?: string };
  /** The Runs registry (workspace DB). */
  registry(): RemoteRunRegistry;
  /** Every runner host of the workspace (M54 `43dazlrg`), read per call. */
  hosts(): Pick<RunRemoteHost, 'id' | 'name' | 'hostId'>[];
  /** The in-process read of one Run's state; it throws when the Run cannot be read. */
  read(runId: string): Promise<WorkflowInputRunState>;
  /** The states of Runs already seen finished, kept across list reads. */
  finalStates?: Map<string, WorkflowInputRunState>;
  /** Where a failed read is reported; the list goes on. */
  log?: (message: string, err?: unknown) => void;
}

export async function listWorkflowInputRuns(deps: WorkflowInputRunsDeps): Promise<WorkflowInputRunRow[]> {
  if (deps.workspace().home === undefined) return [];
  let rows: Array<{ runId: string; hostId: string; input: WorkflowRunInput }>;
  try {
    const registry = deps.registry();
    // 2.1.116 (`gsw1z1h3`): the input is the row's artifact (kind, project, path), whatever its kind;
    // the registry gives the rows newest first.
    // 2.1.116 (`get-api-workflow-runs`): only an artifact that is a workflow input of this project.
    const declared = await deps.inputKinds?.();
    const kinds = declared ? new Set([...declared].map(rootKindOf)) : undefined;
    rows = registry
      .listArtifactRuns(deps.projectId)
      .filter((row) => !kinds || kinds.has(rootKindOf(row.artifactKind)))
      .map((row) => ({
        runId: row.runId,
        hostId: row.hostId,
        input: { kind: row.artifactKind, projectId: row.artifactProjectId, path: row.artifactPath },
      }));
  } catch (err) {
    // The registry cannot be opened: the run files are still listed.
    deps.log?.('the Runs registry cannot be read — the list carries no Runs', err);
    return [];
  }
  if (rows.length === 0) return [];
  const hosts = deps.hosts();
  const finalStates = deps.finalStates;
  return Promise.all(
    rows.map(async (row): Promise<WorkflowInputRunRow> => {
      const host = hosts.find((h) => h.hostId === row.hostId);
      const out: WorkflowInputRunRow = {
        runId: row.runId,
        input: { ...row.input },
        host: { hostId: row.hostId, id: host?.id ?? null, name: host?.name ?? null },
        // 2.1.167: no time field — the `runId` encodes the moment the Run was ordered.
        state: WORKFLOW_INPUT_RUN_STATE_UNKNOWN,
      };
      const known = finalStates?.get(row.runId);
      if (known) {
        out.state = known.state;
        if (typeof known.outcome === 'string') out.outcome = known.outcome;
        return out;
      }
      try {
        const view = await deps.read(row.runId);
        out.state = view.state;
        if (typeof view.outcome === 'string') out.outcome = view.outcome;
        if (finalStates && FINAL_STATES.includes(view.state)) {
          finalStates.set(row.runId, typeof view.outcome === 'string' ? { state: view.state, outcome: view.outcome } : { state: view.state });
        }
      } catch (err) {
        deps.log?.(`Run ${row.runId} cannot be read — listed with the state '${WORKFLOW_INPUT_RUN_STATE_UNKNOWN}'`, err);
      }
      return out;
    }),
  );
}
