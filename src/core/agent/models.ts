/**
 * 0.2.108 — the ONE place that names the turn's models.
 *
 * `DEFAULT_MODEL` is the default for every channel (chat, headless `ask`, MCP
 * `ask`, CLI `--model`), resolved by the SERVER on the first turn of a thread
 * (`server/routes/reasoning.ts`). The consumers (`runAgent`, the CLI, the MCP `ask`)
 * assign no default: an absent model is left out of the request.
 * The literal lives only under `src/core/agent/`; everyone else imports it.
 *
 * `SELECTABLE_MODELS` is the server's contract, not picker cosmetics: a deliberately
 * NARROWED subset of the adapter catalog, strongest first. An alias the catalog still
 * knows (and does not mark retired) is still not selectable unless it is listed here —
 * `opus-5` is the case in point, we only show the newest Opus generation. The server
 * exposes the list, with its metadata, from `GET /api/chat/config` and refuses any other
 * alias with `400` before a turn is dispatched; clients render it as received.
 *
 * No import from `@inharness-ai/agent-adapters` here: the CLI loads this module, and the
 * package's main entry pulls the agent runtime. The per-alias metadata (resolved id,
 * adaptive class, context window) is computed server-side in `server/routes/models.ts`.
 */
export const DEFAULT_MODEL = 'opus-5.5';

export const SELECTABLE_MODELS = ['fable-5.1', 'opus-5.5', 'sonnet-5', 'haiku-4.5'] as const;
export type SelectableModel = (typeof SELECTABLE_MODELS)[number];

export const isSelectableModel = (alias: unknown): alias is SelectableModel =>
  typeof alias === 'string' && (SELECTABLE_MODELS as readonly string[]).includes(alias);

/**
 * 2.1.108 (M05 `rwyp2283`) — the ONE set of reasoning levels, for every channel (chat,
 * headless `ask`, MCP `ask`, CLI `--effort`, transagent child). No channel exposes a
 * subset of it. `off` is an explicit value (a turn without thinking), not an absence;
 * it is refused for an adaptive-only model before dispatch. Lives here, next to the
 * models, for the same reason: the CLI loads this module without the agent runtime.
 * The mapping of a level onto adapter fields is server-side (`server/routes/reasoning.ts`).
 */
export const REASONING_LEVELS = ['off', 'low', 'medium', 'high', 'max'] as const;
export type ReasoningLevel = (typeof REASONING_LEVELS)[number];

export const isReasoningLevel = (value: unknown): value is ReasoningLevel =>
  typeof value === 'string' && (REASONING_LEVELS as readonly string[]).includes(value);

/**
 * 2.1.108 (M05 `rwyp2283`) — the default reasoning level of a turn, the companion of
 * `DEFAULT_MODEL`. Both are resolved by the SERVER on the first turn of a thread in
 * which they did not arrive (`server/routes/reasoning.ts`); a consumer does not assign
 * them. On a resuming turn an absent value means the turn-1 value, never this default.
 * `GET /api/chat/config` serves it as `defaultEffort`, so the client keeps no copy.
 */
export const DEFAULT_EFFORT: ReasoningLevel = 'medium';
