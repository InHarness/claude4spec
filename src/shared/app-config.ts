import type { ElementsMenuEntry } from './elements-menu.js';
import type { Root } from './types.js';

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
 */
export interface AppConfigResponse {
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
  /** Whitelist of active entity plugins; absent = all registered active. */
  entities?: string[];
  /** ELEMENTS menu layout; absent = flat list in `sidebarTab.order`. */
  elementsMenu?: ElementsMenuEntry[];
  agent?: {
    claudeUsePreset: boolean;
    conversationalLanguage: string | null;
    allowedPaths: string[];
    disallowedPaths: string[];
    disableDirectFilesystemAccess: boolean;
    /** Response-only: probed sandbox strength. */
    pathScopeStrength: 'none' | 'hard' | 'soft';
  };
  /** Remote-API override as the file holds it; `null` = production constant. */
  remoteApiUrl?: string | null;
  git?: {
    /**
     * @deprecated 2.1.111 (M28): the server no longer sends it — git sync has
     * no switch, a detected repository is the gate. Kept optional until the
     * client drops its last reads.
     */
    enabled?: boolean;
    syncPushOnRelease: boolean;
    commitTarget: {
      mode: 'current' | 'named' | 'new';
      branch: string | null;
      template: string | null;
      base: string | null;
    };
    switchAfterRelease: boolean;
  };
  /** Derived from `config.onboardingCompleted`. */
  onboarding: { completed: boolean };
  /** Current config file version (`4`). */
  $schemaVersion: number;
}

/** The fields of `AppConfigResponse` present in every project type. */
export const APP_CONFIG_RESPONSE_REQUIRED = ['name', 'configHash', 'onboarding', '$schemaVersion'] as const satisfies readonly (keyof AppConfigResponse)[];

/** Every field `AppConfigResponse` names — required or capability-dependent. */
export const APP_CONFIG_RESPONSE_FIELDS = [
  'name',
  'description',
  'roots',
  'configHash',
  'writingStyle',
  'writingStyleUnavailable',
  'language',
  'entities',
  'elementsMenu',
  'agent',
  'remoteApiUrl',
  'git',
  'onboarding',
  '$schemaVersion',
] as const satisfies readonly (keyof AppConfigResponse)[];
