/**
 * 2.2.26 (M13 `no8witqs`, `o4ju2d7m`, `m13actv0`) — the per-project plugin
 * blacklist, owned by the plugin host.
 *
 * Single abstraction rule: the config key's literal lives ONLY under
 * `src/server/core/plugin-host/` (`disabled-plugins.confinement.test.ts` scans
 * `src/` for it). Everything else — the config loader, the settings field
 * registry, the config route, the shared wire contract, the client and every
 * test outside this directory — names the key through {@link DISABLED_PLUGINS_KEY}
 * and the slice types below, and reads its value through
 * {@link readDisabledPlugins}.
 *
 * Dependency-free on purpose: the server config loader, `src/shared/` and the
 * client import it, so it must not pull in Node-only modules or the host.
 */

/** The config key of the per-project plugin blacklist (M13 `o4ju2d7m`). */
export const DISABLED_PLUGINS_KEY = 'disabledPlugins' as const;

export type DisabledPluginsKey = typeof DISABLED_PLUGINS_KEY;

/**
 * The plugin host's slice of the project config (`config.json`): package names
 * of the plugins this project turns off. Absent = `[]` = no plugin disabled. A
 * name outside the effective pool is kept (warned about at context build).
 */
export interface DisabledPluginsConfig {
  disabledPlugins?: string[];
}

/**
 * The slice of the `GET/PATCH /api/config` response (dto `app-config-response`):
 * required — its declarant requires no subject, so it is in every project type;
 * absent in the file = `[]`.
 */
export interface DisabledPluginsResponse {
  disabledPlugins: string[];
}

/** The slice of a `PATCH /api/config` body: replaces the whole list. */
export interface DisabledPluginsPatch {
  disabledPlugins?: string[];
}

/**
 * The value of the key in a config-like object, `[]` when it is absent (or the
 * object is `null`/`undefined`). Never validates — the loader did.
 */
export function readDisabledPlugins(config: unknown): string[] {
  if (config === null || typeof config !== 'object') return [];
  const value = (config as DisabledPluginsConfig).disabledPlugins;
  return Array.isArray(value) ? value : [];
}

/**
 * Load-time check of the key in a raw `config.json` object: type only — a name
 * outside the pool is no load error. Returns `undefined` when the key is
 * absent; throws a `config.json: field '<key>' …` error on a non-list or a
 * non-string element.
 */
export function parseDisabledPluginsField(raw: Record<string, unknown>): string[] | undefined {
  if (!(DISABLED_PLUGINS_KEY in raw)) return undefined;
  const value = raw[DISABLED_PLUGINS_KEY];
  if (!Array.isArray(value)) {
    throw new Error(`config.json: field '${DISABLED_PLUGINS_KEY}' expected string[], got ${value === null ? 'null' : typeof value}`);
  }
  if (!value.every((e) => typeof e === 'string')) {
    throw new Error(`config.json: field '${DISABLED_PLUGINS_KEY}' expected string[], got non-string element`);
  }
  return value as string[];
}

/** An object carrying only the key — `{ [key]: names }` (a PATCH body, a fixture). */
export function pluginBlacklistEntry(names: string[]): Required<DisabledPluginsPatch> {
  return { disabledPlugins: names };
}
