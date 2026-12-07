import { z } from 'zod';

/**
 * mcp-tool `run-tools-get-run` and `run-tools-cancel-run` — the wire contracts
 * of `get_run` and `cancel_run`, verbatim from the records. Shared by the
 * catalog rows (`core-operations.ts`) and the `run-tools` server.
 */
export const RUN_ID_INPUT_SCHEMA = {
  runId: z.string().describe('Id returned by run_remote.'),
};

export const GET_RUN_DESCRIPTION =
  'Reports the state of a Remote Run ordered earlier with run_remote: state, outcome, reason and the handoff when there is one — never logs. When the Remote Run left a result, tells that its shadow can be reviewed on the workspace Shadows screen, with changes grouped by project, that the shadow is already accepted, or that it is superseded by a continuation. The handoff carries runState (waiting, interrupted or done) when the report gives it. shadow is null when the Remote Run has no resultSha, else { id, visible, accepted, filter?, refMissing?, supersededBy? }: filter is why the shadow list rejected it, refMissing that the result ref is not in the repository, supersededBy the runIds of the continuations. Use it when the user asks how a Remote Run is doing.';

export const CANCEL_RUN_DESCRIPTION =
  'Cancels a Run ordered earlier with run_remote. Use it only when the user asks to stop the Run. Cancelling a Run that has already finished changes nothing and reports the Run as it is.';

/** spec-operation `get-run`, `podsumowanie`. */
export const GET_RUN_SUMMARY = "Podaje zwięzły stan Remote Runu zleconego wcześniej i drogę do jego cienia na ekranie cieni workspace'u.";

/** spec-operation `cancel-run`, `podsumowanie`. */
export const CANCEL_RUN_SUMMARY =
  'Anuluje Remote Run zlecony wcześniej; w toku przebiegu najpierw zatrzymuje go z okresem łaski, a Remote Run zakończony zwraca bez zmian.';
