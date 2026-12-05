import {
  DEFAULT_EFFORT,
  DEFAULT_MODEL,
  isReasoningLevel,
  REASONING_LEVELS,
  type ReasoningLevel,
} from '../../core/agent/models.js';
import { isAdaptiveAlias } from './models.js';

/**
 * 2.1.108 (M05 `72e4sljl`, `rwyp2283`) — the ONE recipe that turns a reasoning level
 * into the adapter's thinking/effort fields, shared by every turn-starting route
 * (`POST /api/chat`, `POST /api/threads/:id/ask`). It used to live twice — in the chat
 * client (`thinkingToConfig`) and in the `/ask` handler — and the two copies differed
 * in the branch of a model that is not adaptive-only. One model and one level now give
 * one adapter configuration, whatever door the turn came through.
 *
 * The consumer sends a LEVEL (`effort`), never the adapter fields: the reasoning fields
 * of a client `architectureConfig` are dropped by {@link stripClientReasoningFields}.
 */

/** Adapter fields this module owns; a client never sets them. */
export const REASONING_CONFIG_FIELDS = ['claude_thinking', 'claude_thinking_budget', 'claude_effort'] as const;

/** Fixed thinking budget per level, for a model that is NOT adaptive-only. */
const THINKING_BUDGET: Record<Exclude<ReasoningLevel, 'off'>, number> = {
  low: 2048,
  medium: 8192,
  high: 24000,
  max: 24000,
};

/**
 * Level → adapter fields, by the model's class read programmatically
 * (`isAdaptiveAlias`: `resolveModel`, then membership in `ADAPTIVE_THINKING_ONLY`):
 *
 * - adaptive-only → `claude_thinking: 'adaptive'` and `claude_effort` equal to the
 *   level, with no fixed thinking budget at any level;
 * - any other model → `claude_thinking: 'enabled'` with the budget of the level's row,
 *   and `claude_effort` equal to the level as well, except `max`, which such a model
 *   does not declare: it is sent as `claude_effort: 'high'`, the level whose budget row
 *   it already shares; for `off` thinking is switched off (`claude_thinking: 'disabled'`)
 *   and no effort is set.
 *
 * 2.1.118 (M05 `ac-pole-askrequest-effort-jest-pass-throu`): every thinking level carries
 * `claude_effort` whatever the model's class — each branch sets it next to its thinking
 * fields (`off` sets none). ASSUMPTION:dev-0001 — the criterion and the
 * `post-api-threads-id-ask` endpoint say "always"; M05 `72e4sljl` lists the effort only
 * for the adaptive-only branch without forbidding it in the other. One recipe, so every
 * route (chat, ask, server turn, banka) carries the same fields.
 *
 * `off` on an adaptive-only model has no mapping — {@link validateReasoningLevel}
 * refuses it before dispatch; reaching here with it is a programming error.
 */
export function reasoningToArchitectureConfig(level: ReasoningLevel, model: string): Record<string, unknown> {
  if (isAdaptiveAlias(model)) {
    if (level === 'off') {
      throw new Error(`reasoning level 'off' is not available for adaptive-only model '${model}'`);
    }
    return { claude_thinking: 'adaptive', claude_effort: level };
  }
  if (level === 'off') return { claude_thinking: 'disabled' };
  // `max` is not an effort value a non-adaptive model declares (low/medium/high only);
  // it shares the `high` budget row, so it is sent as `high`.
  const effort = level === 'max' ? 'high' : level;
  return { claude_effort: effort, claude_thinking: 'enabled', claude_thinking_budget: THINKING_BUDGET[level] };
}

/**
 * Reads and validates the request's `effort` against the one set of levels and the
 * model's class. Both routes call it BEFORE dispatch (and, on `POST /api/chat`, before
 * a thread is created), so a refused request leaves nothing behind:
 *
 * - a value outside `off | low | medium | high | max` → `400 VALIDATION`;
 * - `off` for an adaptive-only model → `400 VALIDATION` — the same reason as an alias
 *   outside the selectable list: there are not two sets, shown and reachable; such a
 *   model always thinks, so `off` would promise a turn the model never gets.
 *
 * `undefined` (no `effort` in the body) is not an error and yields `level: undefined`.
 */
export function validateReasoningLevel(
  raw: unknown,
  model: string,
):
  | { ok: true; level: ReasoningLevel | undefined }
  | { ok: false; body: { error: { code: 'VALIDATION'; message: string } } } {
  if (raw === undefined || raw === null) return { ok: true, level: undefined };
  if (!isReasoningLevel(raw)) {
    return {
      ok: false,
      body: {
        error: {
          code: 'VALIDATION',
          message: `invalid effort — expected one of ${REASONING_LEVELS.join(', ')}`,
        },
      },
    };
  }
  if (raw === 'off' && isAdaptiveAlias(model)) {
    return {
      ok: false,
      body: {
        error: {
          code: 'VALIDATION',
          message: `effort 'off' is not available for model '${model}' — adaptive thinking is always on for it`,
        },
      },
    };
  }
  return { ok: true, level: raw };
}

/**
 * The client's `architectureConfig` without the reasoning fields: the level travels in
 * `effort` and the server alone fills the adapter fields. Everything else the client
 * sends is kept (and then overridden only on the preset and the environment).
 */
export function stripClientReasoningFields(config: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = { ...config };
  for (const field of REASONING_CONFIG_FIELDS) delete out[field];
  return out;
}

/**
 * Where the thread stands: the parsed turn-1 snapshot when the turn RESUMES a session,
 * `null` on the first turn of a thread (no session yet, or no snapshot recorded).
 * The same "resuming" test the resume guard applies (`lastSessionId` and a snapshot).
 */
function resumedSnapshot(input: {
  snapshotJson: string | null;
  lastSessionId: string | null | undefined;
}): { model?: unknown; architectureConfig?: unknown } | null {
  if (input.lastSessionId == null || !input.snapshotJson) return null;
  try {
    const parsed = JSON.parse(input.snapshotJson) as unknown;
    return parsed && typeof parsed === 'object' ? (parsed as { model?: unknown; architectureConfig?: unknown }) : null;
  } catch {
    return null;
  }
}

/**
 * 2.1.108 (M05 `rwyp2283`, `ganrww5i`) — the turn's model, resolved by the server for
 * every turn-starting entry point (`POST /api/chat`, `POST /api/threads/:id/ask`, the
 * server function "open thread and run turn"):
 *
 * - a model in the request wins (it is validated afterwards against the selectable
 *   list, and on a resuming turn compared with turn 1 by the resume guard — a
 *   different explicit value is still `409 RESUME_CONFIG_LOCKED`);
 * - absent on a RESUMING turn → the model of turn 1, from the snapshot — never the
 *   default, which would change a session's configuration that must not change;
 * - absent on the first turn → `DEFAULT_MODEL`.
 */
export function resolveTurnModel(input: {
  requested: unknown;
  snapshotJson: string | null;
  lastSessionId: string | null | undefined;
}): string {
  if (typeof input.requested === 'string') return input.requested;
  const snapshot = resumedSnapshot(input);
  if (snapshot && typeof snapshot.model === 'string') return snapshot.model;
  return DEFAULT_MODEL;
}

/**
 * 2.1.108 (M05 `rwyp2283`, `ganrww5i`, `72e4sljl`) — the adapter's reasoning fields
 * of the turn, resolved by the server for every turn-starting entry point:
 *
 * - a level in the request (`effort`) is validated ({@link validateReasoningLevel}) and
 *   mapped by the one recipe ({@link reasoningToArchitectureConfig}); on a resuming
 *   turn a level different from turn 1 is then `409 RESUME_CONFIG_LOCKED`;
 * - absent on a RESUMING turn → the reasoning fields of turn 1, copied from the
 *   snapshot as they were recorded — so the resumed turn runs exactly as turn 1 did,
 *   also for a thread whose turn 1 ran without any level (nothing is copied then);
 * - absent on the first turn → `DEFAULT_EFFORT` (`medium`), mapped by the recipe.
 *
 * `model` is the turn's resolved model ({@link resolveTurnModel}).
 */
export function resolveTurnReasoning(input: {
  requested: unknown;
  model: string;
  snapshotJson: string | null;
  lastSessionId: string | null | undefined;
}):
  | { ok: true; config: Record<string, unknown> }
  | { ok: false; body: { error: { code: 'VALIDATION'; message: string } } } {
  const reasoning = validateReasoningLevel(input.requested, input.model);
  if (!reasoning.ok) return reasoning;
  if (reasoning.level !== undefined) {
    return { ok: true, config: reasoningToArchitectureConfig(reasoning.level, input.model) };
  }
  const snapshot = resumedSnapshot(input);
  if (snapshot) {
    const recorded =
      snapshot.architectureConfig && typeof snapshot.architectureConfig === 'object'
        ? (snapshot.architectureConfig as Record<string, unknown>)
        : {};
    const config: Record<string, unknown> = {};
    for (const field of REASONING_CONFIG_FIELDS) {
      if (recorded[field] !== undefined) config[field] = recorded[field];
    }
    return { ok: true, config };
  }
  return { ok: true, config: reasoningToArchitectureConfig(DEFAULT_EFFORT, input.model) };
}
