import { useMemo } from 'react';
import { useQuery } from '@tanstack/react-query';
import { DISABLED_PLUGINS_KEY } from '../../../server/core/plugin-host/disabled-plugins.js';
import type { PluginUnknownStatus } from '../../../shared/plugin-host/types.js';
import { ElementField } from '../../components/settings/controls.js';
import type { ConfigKeyPath, ElementContext, SettingsElementDecl } from '../../components/settings/registry.js';
import { metaApi, type PluginPackageRecord } from '../../lib/api.js';

/** The config key the element edits — the plugin host's blacklist, as a key path. */
export const PLUGINS_KEY: ConfigKeyPath = [DISABLED_PLUGINS_KEY];

/** The per-project pool diagnostics (`GET /api/projects/:id/_meta/plugins`) — shared with the trust modal. */
export const PROJECT_PLUGINS_QUERY_KEY = ['plugins-meta'] as const;
/** The current context's partition (`GET /api/_meta/entities`). */
export const PLUGIN_PARTITION_QUERY_KEY = ['entities-meta'] as const;

/** One editable option: a plugin of the effective pool. */
interface PoolOption {
  name: string;
  label: string;
}

/** A blacklist name outside the effective pool — greyed, not editable, kept on save. */
interface StrayName {
  name: string;
  status: PluginUnknownStatus;
}

/** The identity of a package in the activation: its manifest name, as the partition names it. */
function pluginName(record: PluginPackageRecord): string {
  return record.manifestName ?? record.package;
}

/**
 * The options: every plugin of the project's effective pool `base ∪ overlay`
 * — the loaded packages of the per-project diagnostics (an overlay plugin
 * replaces the base one of its name) plus every plugin the partition names as
 * part of the pool (active, disabled, filtered), so a plugin the diagnostics
 * list under no package (a built-in envelope) is still offered. Sorted by name.
 */
function poolOptions(
  packages: readonly PluginPackageRecord[],
  partition: { active: string[]; disabled: string[]; filtered: { name: string }[] },
): PoolOption[] {
  const byName = new Map<string, PoolOption>();
  const loaded = packages.filter((p) => p.status === 'loaded');
  // Base first, overlay after: a same-named overlay plugin replaces the base one.
  for (const p of [...loaded.filter((x) => x.layer !== 'overlay'), ...loaded.filter((x) => x.layer === 'overlay')]) {
    const name = pluginName(p);
    byName.set(name, { name, label: p.manifestName ?? p.package });
  }
  for (const name of [...partition.active, ...partition.disabled, ...partition.filtered.map((f) => f.name)]) {
    if (!byName.has(name)) byName.set(name, { name, label: name });
  }
  return [...byName.values()].sort((a, b) => a.name.localeCompare(b.name));
}

/**
 * 2.2.26 (M13 `4ckqwi8t`, `m26esec`, `m13actv0`) — the `Plugins` element of the
 * `#plugins` card: axis A, the activation of the plugins of this project's
 * effective pool. A multiselect whose stored value is the INVERSE of the
 * selection — a ticked plugin is absent from the blacklist, unticking one
 * appends its name to it. The options come from the per-project
 * `GET /api/projects/:id/_meta/plugins` (labels from the manifest), the state
 * from the current context's partition (`GET /api/_meta/entities`):
 *
 *  - a plugin the project type's activation filter rejects (`filtered`) is
 *    ticked — it is not disabled — with the filter's reason beside it;
 *  - a blacklist name outside the pool (axis-B status `skipped` / `failed` /
 *    `incompatible` / `untrusted`, or `unknown`) is greyed with its status, has
 *    no control and stays in the list the card saves.
 *
 * The card's [Save] writes this one key. The pool itself (axis B) is never
 * written here: the workspace's plugin list is the read-only `#plugin-pool`
 * card's view, the overlay is the project's repository.
 */
export function PluginsElement({ draft, decl }: ElementContext & { decl: SettingsElementDecl }) {
  const pool = useQuery({ queryKey: PROJECT_PLUGINS_QUERY_KEY, queryFn: () => metaApi.plugins() });
  const partition = useQuery({ queryKey: PLUGIN_PARTITION_QUERY_KEY, queryFn: () => metaApi.entities() });

  const raw = draft.get(PLUGINS_KEY);
  const disabled = useMemo(() => (Array.isArray(raw) ? raw.filter((n): n is string => typeof n === 'string') : []), [raw]);

  const options = useMemo(
    () => (pool.data && partition.data ? poolOptions(pool.data.packages ?? [], partition.data.plugins) : []),
    [pool.data, partition.data],
  );
  const reasons = useMemo(
    () => new Map((partition.data?.plugins.filtered ?? []).map((f) => [f.name, f.reason] as const)),
    [partition.data],
  );
  const strays = useMemo((): StrayName[] => {
    if (!pool.data || !partition.data) return [];
    const inPool = new Set(options.map((o) => o.name));
    const statusOf = new Map(partition.data.plugins.unknown.map((u) => [u.name, u.status] as const));
    return disabled.filter((n) => !inPool.has(n)).map((name) => ({ name, status: statusOf.get(name) ?? 'unknown' }));
  }, [disabled, options, pool.data, partition.data]);

  const toggle = (name: string, checked: boolean) => {
    // Inverse of the selection: ticking removes the name, unticking appends it.
    // Names this element cannot edit (the greyed ones) are never touched.
    const next = checked ? disabled.filter((n) => n !== name) : disabled.includes(name) ? disabled : [...disabled, name];
    draft.set(PLUGINS_KEY, next);
  };

  const loading = pool.isLoading || partition.isLoading;
  const failed = !loading && (!pool.data || !partition.data);

  return (
    <ElementField label={decl.label} help={decl.help} error={draft.error(PLUGINS_KEY)} asLabel={false}>
      {loading ? (
        <p className="text-[12px]" style={{ color: 'var(--c-subtle)' }}>
          Loading plugins…
        </p>
      ) : failed ? (
        <p className="text-[12px]" style={{ color: 'var(--c-subtle)' }} data-testid="plugins-unavailable">
          The project's plugins could not be read.
        </p>
      ) : (
        <div className="flex flex-col gap-1.5" data-testid="plugins-element">
          {options.length === 0 && strays.length === 0 ? (
            <span className="text-[12px]" style={{ color: 'var(--c-subtle)' }}>
              No plugins in this project's pool.
            </span>
          ) : null}
          {options.map((o) => {
            const checked = !disabled.includes(o.name);
            const reason = checked ? reasons.get(o.name) : undefined;
            return (
              <label
                key={o.name}
                className="flex items-start gap-2"
                data-plugin={o.name}
                data-checked={checked ? 'true' : 'false'}
                {...(reason ? { 'data-filtered': 'true' } : {})}
              >
                <input
                  type="checkbox"
                  className="mt-0.5 h-4 w-4"
                  checked={checked}
                  disabled={draft.saving}
                  onChange={(e) => toggle(o.name, e.target.checked)}
                  aria-label={o.label}
                />
                <span className="flex-1 min-w-0">
                  <span className="block text-[13px]" style={{ color: 'var(--c-ink)' }}>
                    {o.label}
                  </span>
                  {o.label !== o.name ? (
                    <span className="block text-[11px] font-mono" style={{ color: 'var(--c-subtle)' }}>
                      {o.name}
                    </span>
                  ) : null}
                  {reason ? (
                    <span
                      className="block text-[11.5px] mt-0.5"
                      style={{ color: 'var(--c-muted)' }}
                      data-testid="plugin-filter-reason"
                    >
                      {reason}
                    </span>
                  ) : null}
                </span>
              </label>
            );
          })}
          {strays.map((s) => (
            <div
              key={`stray:${s.name}`}
              className="flex items-center gap-2"
              style={{ opacity: 0.55 }}
              data-plugin={s.name}
              data-greyed="true"
              data-status={s.status}
            >
              <input type="checkbox" className="h-4 w-4" checked={false} disabled readOnly aria-label={s.name} />
              <span className="flex-1 min-w-0 text-[13px] font-mono" style={{ color: 'var(--c-ink)' }}>
                {s.name}
              </span>
              <span
                className="shrink-0 text-[10px] font-mono uppercase tracking-wide rounded px-1.5 py-0.5"
                style={{ background: 'var(--c-bg)', border: '1px solid var(--c-hair)', color: 'var(--c-muted)' }}
                data-testid="plugin-stray-status"
              >
                {s.status}
              </span>
            </div>
          ))}
        </div>
      )}
    </ElementField>
  );
}
