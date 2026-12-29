/**
 * Project the adapter's `sdkConfig` onto the small, fixed set of fields the
 * server log is allowed to carry.
 *
 * The one caller is the `adapter_ready` branch of the turn loop, which logs
 * what the turn actually ran with so a support question can be answered from
 * the server log. `sdkConfig` is LIBRARY-OWNED: its shape grows between
 * releases, and `@inharness-ai/agent-adapters` 0.21.x puts the whole host
 * `process.env` into it, next to `custom_env` with a decrypted API key.
 *
 * The rule is therefore ALLOW-LIST, not deny-list: a NEW object is built from
 * the fields named below and nothing else. The input is never copied and then
 * stripped, so an unknown field, a field a future release adds, or a renamed
 * env block can never reach the log. Host env (`env` or any other env-shaped
 * field) is never read at all — neither its values nor its names.
 *
 * This runs in the log path of a live turn, so it never throws: non-object
 * input yields `{}`, and only allow-listed top-level fields are read (with
 * `Object.keys` for the name-only maps), so a cyclic input is harmless.
 */

/** Scalars copied verbatim when their type is `string | number | boolean`. */
const SCALAR_FIELDS = [
  'model',
  'fallbackModel',
  'cwd',
  'permissionMode',
  'maxTurns',
  'maxThinkingTokens',
  'effort',
  'resume',
  'sessionId',
  'continue',
  'architecture',
  'adapter',
] as const;

/** Tool/path gating lists; only their string elements are kept. */
const STRING_ARRAY_FIELDS = ['allowedTools', 'disallowedTools', 'additionalDirectories'] as const;

/** Maps logged as their sorted key names only, under the given output name. */
const NAME_ONLY_FIELDS: ReadonlyArray<readonly [input: string, output: string]> = [
  ['mcpServers', 'mcpServerNames'],
  ['agents', 'agentNames'],
  ['custom_env', 'customEnvKeys'],
];

const isPlainRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

/** Read one own property without letting a hostile getter take the turn down. */
const readField = (source: Record<string, unknown>, key: string): unknown => {
  try {
    return Object.prototype.hasOwnProperty.call(source, key) ? source[key] : undefined;
  } catch {
    return undefined;
  }
};

const sortedKeys = (value: unknown): string[] | undefined => {
  if (!isPlainRecord(value)) return undefined;
  try {
    return Object.keys(value).sort();
  } catch {
    return undefined;
  }
};

export function projectSdkConfigForLog(sdkConfig: unknown): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  if (!isPlainRecord(sdkConfig)) return out;

  for (const key of SCALAR_FIELDS) {
    const value = readField(sdkConfig, key);
    if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
      out[key] = value;
    }
  }

  for (const key of STRING_ARRAY_FIELDS) {
    const value = readField(sdkConfig, key);
    if (Array.isArray(value)) {
      out[key] = value.filter((entry): entry is string => typeof entry === 'string');
    }
  }

  for (const [inputKey, outputKey] of NAME_ONLY_FIELDS) {
    const names = sortedKeys(readField(sdkConfig, inputKey));
    if (names !== undefined) out[outputKey] = names;
  }

  // The prompt text itself is never logged; its size is enough for diagnosis.
  const systemPrompt = readField(sdkConfig, 'systemPrompt');
  if (typeof systemPrompt === 'string') out.systemPromptLength = systemPrompt.length;

  return out;
}
