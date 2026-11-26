import { optionalString, type ParsedArgs } from './args.js';
import { CliError } from './errors.js';
import { isReasoningLevel, REASONING_LEVELS, type ReasoningLevel } from '../../core/agent/models.js';

/**
 * Shared `--model` parsing for `c4s agent`/`c4s ask`.
 *
 * 0.2.108: pass-through, no local list. The selectable models are the PEER's
 * contract — each project publishes its own through `GET /api/chat/config` — and
 * the peer refuses anything outside it with `400` before the turn is dispatched.
 * The local check used to exist because the server silently fell back to its own
 * default; that fallback is gone, and a copy of the list here would only be a
 * second, staler answer to a question the peer already answers.
 *
 * 2.1.108 (M11 `m11dcore`): absent flag → `undefined`, and the request goes
 * WITHOUT a `model` field: the server resolves the model (its default on a new
 * thread, the turn-1 model on a continuation). Neither this side nor `runAgent`
 * assigns a default.
 */
export function parseModelFlag(args: ParsedArgs): string | undefined {
  return optionalString(args, 'model');
}

/**
 * Shared `--effort` parsing for `c4s agent`/`c4s ask`.
 *
 * 2.1.108 (M11 `m11dcore`, M05 `rwyp2283`): the full set of reasoning levels —
 * `off`, `low`, `medium`, `high`, `max` — taken from the one list in
 * `core/agent/models.ts`, never a subset. `off` is an explicit value (a turn
 * without thinking), sent as such. Absent flag → `undefined`, and the request
 * goes WITHOUT an `effort` field: the server resolves the level. No local default
 * and no local mapping onto the adapter configuration — that is server-side.
 * A value outside the set (or an empty one) is `INVALID_ARGS` before any request.
 */
export function parseEffortFlag(args: ParsedArgs): ReasoningLevel | undefined {
  const raw = optionalString(args, 'effort');
  if (raw === undefined) {
    if (args.flags.has('effort')) {
      throw new CliError(
        'INVALID_ARGS',
        `--effort needs a reasoning level (got an empty value)`,
        `pass one of ${REASONING_LEVELS.join(', ')}`,
      );
    }
    return undefined;
  }
  if (!isReasoningLevel(raw)) {
    throw new CliError(
      'INVALID_ARGS',
      `--effort '${raw}' is not a reasoning level`,
      `pass one of ${REASONING_LEVELS.join(', ')}`,
    );
  }
  return raw;
}
