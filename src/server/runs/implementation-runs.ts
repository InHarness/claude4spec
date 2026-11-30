import type { RemoteRunRegistry, RemoteRunRow } from './remote-run-registry.js';
import type { RunRemoteHost } from './run-remote.js';
import {
  IMPLEMENTATION_RUN_FINAL_STATES,
  IMPLEMENTATION_RUN_STATE_UNKNOWN,
  type ImplementationRunRow,
} from '../../shared/implementations.js';

/** The state of one Run as the list carries it. */
export interface ImplementationRunState {
  state: string;
  outcome?: string;
}

/**
 * 2.1.109 — M65 (`4e4yjrq8`), endpoint `get-api-implementations`: the Runs
 * implementing briefs whose project is this code project, as `runs` of the
 * implementation list. The rows come from the Runs registry (columns
 * `brief_project_id` + `brief_path`, M55 `gsw1z1h3`), read in process; the
 * state of each Run from the in-process read of the Run's STATE only
 * (`getRunState` of run-read.ts — the host, never the REST channel, never a
 * `fetch()` nor a shadow read). A Run whose read fails — its host does not
 * answer, is not known any more, refuses the token — is listed with the state
 * {@link IMPLEMENTATION_RUN_STATE_UNKNOWN}, never a refusal of the list.
 *
 * A Run in a final state never moves again: its state is kept in
 * {@link ImplementationRunsDeps.finalStates} and not read again, so the cost
 * of a list read follows the Runs still under way, not every Run the registry
 * ever held.
 */
export interface ImplementationRunsDeps {
  /** The code project whose Runs are listed (the registry's `project_id`). */
  projectId: string;
  /** The workspace of this process, read per call; without a home there is no workspace DB, so no Runs. */
  workspace(): { home?: string };
  /** The Runs registry (workspace DB). */
  registry(): RemoteRunRegistry;
  /** Every runner host of the workspace (M54 `43dazlrg`), read per call. */
  hosts(): Pick<RunRemoteHost, 'id' | 'name' | 'hostId'>[];
  /** The in-process read of one Run's state (`getRunState` of run-read.ts); it throws when the Run cannot be read. */
  read(runId: string): Promise<ImplementationRunState>;
  /**
   * The states of Runs already seen in a final state, kept across list reads
   * (one map per project context). Absent: every Run is read on every call.
   */
  finalStates?: Map<string, ImplementationRunState>;
  /** Where a failed read is reported; the list goes on. */
  log?: (message: string, err?: unknown) => void;
}

export async function listImplementationRuns(deps: ImplementationRunsDeps): Promise<ImplementationRunRow[]> {
  if (deps.workspace().home === undefined) return [];
  let rows: RemoteRunRow[];
  try {
    rows = deps.registry().listBriefRuns(deps.projectId);
  } catch (err) {
    // The registry cannot be opened: the local implementations are still listed.
    deps.log?.('the Runs registry cannot be read — the list carries no Runs', err);
    return [];
  }
  if (rows.length === 0) return [];
  const hosts = deps.hosts();
  const finalStates = deps.finalStates;
  return Promise.all(
    rows.map(async (row): Promise<ImplementationRunRow> => {
      const host = hosts.find((h) => h.hostId === row.hostId);
      const out: ImplementationRunRow = {
        runId: row.runId,
        brief: { projectId: row.briefProjectId!, path: row.briefPath! },
        host: { hostId: row.hostId, id: host?.id ?? null, name: host?.name ?? null },
        state: IMPLEMENTATION_RUN_STATE_UNKNOWN,
        createdAt: row.createdAt,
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
        if (finalStates && IMPLEMENTATION_RUN_FINAL_STATES.includes(view.state)) {
          finalStates.set(
            row.runId,
            typeof view.outcome === 'string' ? { state: view.state, outcome: view.outcome } : { state: view.state },
          );
        }
      } catch (err) {
        deps.log?.(`Run ${row.runId} cannot be read — listed with the state '${IMPLEMENTATION_RUN_STATE_UNKNOWN}'`, err);
      }
      return out;
    }),
  );
}
