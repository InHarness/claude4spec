import type { ElementsMenuEntry } from './elements-menu.js';
import type { Root } from './types.js';
import { DISABLED_PLUGINS_KEY, type DisabledPluginsResponse } from '../server/core/plugin-host/disabled-plugins.js';

/**
 * 2.1.90 (M26 `ournm78e`, dto `app-config-response`): the body of `GET /api/config`
 * and `PATCH /api/config` as the server sends it — the effective configuration
 * after normalization, ACTIVE keys only.
 *
 * A required field is in the response in EVERY project type: a key whose declarant
 * requires no capability (`name`, `onboarding`), the server-computed `configHash`
 * and the file version `$schemaVersion`. A key that depends on a capability is
 * optional, because the read leaves out a key of a capability the project lacks —
 * `roots`, `writingStyle` and `language` need `pages`, so a `codebase` project
 * gets none of them.
 *
 * 2.2.26 (M13 `o4ju2d7m`, `no8witqs`): the plugin blacklist is the plugin host's
 * slice ({@link DisabledPluginsResponse}): plugin package names switched off in
 * this project, as saved (names outside the effective pool included); absent in
 * the file = `[]`. Required: its declarant requires no subject, so it is in
 * every project type.
 */
export interface AppConfigResponse extends DisabledPluginsResponse {
  /** Display name of the project; default `path.basename(cwd)`. */
  name: string;
  /** One-line "elevator pitch" (0–200); `null` = none. */
  description?: string | null;
  /** User roots (`pages` kind), exactly one `builtin`. Present only with `pages`. */
  roots?: Root[];
  /** Response-only: sha256 of `config.json` as read (optimistic-concurrency token). */
  configHash: string;
  /** Writing-style slug or `null` ("no style"). Present only with `pages`. */
  writingStyle?: string | null;
  /** Response-only: the configured style cannot be selected today. */
  writingStyleUnavailable?: { reason: string } | null;
  /** Spec-authoring language (display name) or `null`. Present only with `pages`. */
  language?: string | null;
  // 2.2.26 (M13 `o4ju2d7m`): no `entities` — the type whitelist left the file;
  // plugin activation is the plugin host's own key (M13 `m13actv0`), inherited above.
  /** ELEMENTS menu layout; absent = flat list in `sidebarTab.order`. */
  elementsMenu?: ElementsMenuEntry[];
  agent?: {
    claudeUsePreset: boolean;
    conversationalLanguage: string | null;
    allowedPaths: string[];
    disallowedPaths: string[];
    disableDirectFilesystemAccess: boolean;
    // 2.1.167 (M05 `5xehv8t2`): no `pathScopeStrength`, no `hardSandboxRequired`.
  };
  // 2.1.158 (M28): no `git` — git sync has no settings.
  /**
   * 2.2.8 (M77 `q7663nq1`, `m5rt1n64`): the access relation — one entry per
   * target (a project id or `"*"`), in the order the entries were appended.
   * Default `{}`; required: no capability gates it, so it is in the response in
   * every project type. An entry for a project outside the workspace is kept
   * as the file holds it — its status is computed on read by the cards
   * (`src/server/access/entry-status.ts`), never by this response.
   */
  access: AppConfigAccess;
  /** Derived from `config.onboardingCompleted`. */
  onboarding: { completed: boolean };
  /** Current config file version (`6`, 2.2.8). */
  $schemaVersion: number;
}

/**
 * 2.2.8 (M77 `q7663nq1`): one entry of the access relation — `allow`: cells of
 * effective mode `pick` (a list, `"*"`, or the attachment map cell → context
 * types | `"*"`); `deny`: cells of effective mode `open`.
 */
export interface AppConfigAccessEntry {
  allow?: string[] | Record<string, string[] | '*'> | '*';
  deny?: string[];
}

/** 2.2.8 (M77 `m5rt1n64`): target id (or `"*"`) → entry, in insertion order. */
export type AppConfigAccess = Record<string, AppConfigAccessEntry>;

/** The fields of `AppConfigResponse` present in every project type. */
export const APP_CONFIG_RESPONSE_REQUIRED = ['name', 'configHash', DISABLED_PLUGINS_KEY, 'access', 'onboarding', '$schemaVersion'] as const satisfies readonly (keyof AppConfigResponse)[];

/** Every field `AppConfigResponse` names — required or capability-dependent. */
export const APP_CONFIG_RESPONSE_FIELDS = [
  'name',
  'description',
  'roots',
  'configHash',
  'writingStyle',
  'writingStyleUnavailable',
  'language',
  DISABLED_PLUGINS_KEY,
  'elementsMenu',
  'agent',
  'access',
  'onboarding',
  '$schemaVersion',
] as const satisfies readonly (keyof AppConfigResponse)[];
