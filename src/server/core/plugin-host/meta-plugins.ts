/**
 * M33 (2.1.120, `mb89ks1x`, `854vqiup`) — the typed responses of the two pool
 * diagnostics routes, kept free of express so the `c4s plugins` CLI and the
 * client can share the contract without pulling a router in:
 *
 *   - `GET /api/_meta/plugins` (process-global, DTO `plugins-meta-response`):
 *     the Host API version, one record per BASE package and the type states of
 *     the base pool — no overlay entry, no project trust decision;
 *   - `GET /api/projects/:id/_meta/plugins` (DTO `project-plugins-response`):
 *     base ∪ overlay of one project, the project's trust decision on the
 *     envelope and, on every overlay record, its own trust state — kept apart
 *     from its status: an untrusted overlay package is `trust: 'untrusted'`
 *     AND `status: 'skipped'` + `PLUGIN_PROJECT_UNTRUSTED`, two fields, never
 *     one combined state.
 */

import type { PluginLayer, PluginLoadCode, PluginLoadRecord, PluginLoadStatus } from './loader.js';
import type { PoolTypeState } from './base-packages.js';

/**
 * The dictionary of the four package statuses with the codes each may carry
 * (M33 `854vqiup`). `loaded` carries no code; every other status names one.
 */
export const PLUGIN_STATUS_CODES: { readonly [S in PluginLoadStatus]: readonly PluginLoadCode[] } = {
  loaded: [],
  skipped: [
    // range unsatisfied within the host's Host API major, or an unreadable major
    'PLUGIN_HOST_API_MISMATCH',
    'PLUGIN_ENGINE_UNSATISFIED',
    // a base package listed by the workspace, absent from its `node_modules`
    'PLUGIN_NOT_INSTALLED',
    // an overlay package of a project without trust
    'PLUGIN_PROJECT_UNTRUSTED',
  ],
  // a `hostApiVersion` major other than the host's; the record carries `migration`
  incompatible: ['PLUGIN_HOST_API_MISMATCH'],
  failed: ['PLUGIN_IMPORT_FAILED', 'PLUGIN_INVALID_MANIFEST', 'PLUGIN_TYPE_CONFLICT'],
};

/** Trust state of one overlay package — separate from its load status. */
export type OverlayPackageTrust = 'trusted' | 'untrusted';

/** A base package record of the process-global route: always `layer: 'base'`, no trust, no origin. */
export type BasePluginMetaRecord = Omit<PluginLoadRecord, 'layer' | 'trust' | 'origin'> & { layer: 'base' };

/** A package record of the per-project route: a base record, or an overlay one carrying its trust state. */
export type ProjectPluginMetaRecord =
  | BasePluginMetaRecord
  | (Omit<PluginLoadRecord, 'layer' | 'trust'> & { layer: Extract<PluginLayer, 'overlay'>; trust: OverlayPackageTrust });

/** A type of the base pool: the process-global route knows no overlay, so no type is `shadowed`. */
export interface BasePoolTypeState {
  type: string;
  state: 'active';
  origin: { base?: string };
}

/** DTO `plugins-meta-response` — `GET /api/_meta/plugins`. */
export interface PluginsMetaResponse {
  hostApiVersion: string;
  packages: BasePluginMetaRecord[];
  types: BasePoolTypeState[];
}

/** DTO `project-plugins-response` — `GET /api/projects/:id/_meta/plugins`. */
export interface ProjectPluginsMetaResponse {
  hostApiVersion: string;
  /** True when `<cwd>/.claude4spec/plugins/` ships at least one package. */
  localPluginsPresent: boolean;
  /** The machine's `trustProjectPlugins` decision; the key is absent when undecided. */
  trust?: boolean;
  packages: ProjectPluginMetaRecord[];
  types: PoolTypeState[];
}

/** A base load record as the diagnostics report it. */
export function toBaseMetaRecord(record: PluginLoadRecord): BasePluginMetaRecord {
  const { layer: _layer, trust: _trust, origin: _origin, ...rest } = record;
  return { ...rest, layer: 'base' };
}

/**
 * An overlay load record as the per-project route reports it: its trust state
 * always present and kept apart from its status. A record the loader left
 * without one is untrusted exactly when it was skipped for want of trust.
 */
export function toOverlayMetaRecord(record: PluginLoadRecord): ProjectPluginMetaRecord {
  const { layer: _layer, trust, ...rest } = record;
  return {
    ...rest,
    layer: 'overlay',
    trust: trust ?? (record.code === 'PLUGIN_PROJECT_UNTRUSTED' ? 'untrusted' : 'trusted'),
  };
}

/** The type states of the base pool, narrowed to what the process-global route can say. */
export function toBasePoolTypeStates(states: readonly PoolTypeState[]): BasePoolTypeState[] {
  return states.map((s) => ({
    type: s.type,
    state: 'active',
    origin: s.origin.base !== undefined ? { base: s.origin.base } : {},
  }));
}
