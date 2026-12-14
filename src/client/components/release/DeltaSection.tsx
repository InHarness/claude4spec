import { useMemo } from 'react';
import type { FileDiff, RawDeltaEntityChange, RawDeltaFileChange, SpecSnapshot } from '../../../shared/entities.js';
import { clientPluginHost } from '../../core/plugin-host/host.js';
import { registryList } from '../../../shared/root-kinds.js';
import { useConfig } from '../../hooks/useConfig.js';
import { EntityDiffCard } from './EntityDiffCard.js';
import { PageDiffCard } from './PageDiffCard.js';
import { FileDiffCard } from './FileDiffCard.js';
import type { ShadowCompare } from './ShadowCardParts.js';

/**
 * Sections per entity type, in REGISTRY registration order (spec m17uidet01).
 * Pages stay first; the entity sections that follow are no longer a hardcoded
 * `Endpoints → DTOs → Database Tables → UI Views` list — they are derived from
 * `clientPluginHost` (`listAvailable()`, by type — the identity carries no
 * ordering field since 2.1.26), one section per available type, plugins
 * included (e.g. Database Tables from the preinstalled plugin). Labels come from
 * each module's `label` / `labelPlural`.
 */
export function registrySectionOrder(): Array<{
  type: string;
  label: string;
  singular: string;
  plural: string;
}> {
  return clientPluginHost.listAvailable().map((m) => ({
    type: m.type,
    label: m.labelPlural,
    singular: m.label,
    plural: m.labelPlural,
  }));
}

/**
 * Colorized render of a `RawDelta` — shared between the release-detail
 * "compare to" view and the `/releases` Compare tab (0.1.122). `emptyMessage`
 * lets each caller phrase the zero-changes state for its own direction
 * ("between these two releases" vs "since `<release>`").
 *
 * 2.1.46: also the Shadows tab's render (`shadow` set) — the same sections and
 * counter, with the cards in their shadow form (m17ui002).
 */
export function DeltaSection({
  entityChanges,
  pageChanges,
  fileChanges = [],
  fromSnapshot,
  emptyMessage = 'No changes between these two releases.',
  shadow,
}: {
  entityChanges: RawDeltaEntityChange[];
  pageChanges: FileDiff[];
  /**
   * 2.1.121 (M17 `87eua06x`) — the delta's `files` dimension: files of release
   * roots without a structural diff. Rendered as the Files section, after Pages.
   */
  fileChanges?: RawDeltaFileChange[];
  fromSnapshot?: SpecSnapshot;
  emptyMessage?: string;
  shadow?: ShadowCompare;
}) {
  const visiblePages = pageChanges.filter((c) => c.op !== 'noop');
  const entitiesByType = useMemo(() => groupByType(entityChanges), [entityChanges]);
  // The registry's root names and order (the shell's `['config']` query, deduplicated).
  const { data: config } = useConfig();
  const fileGroups = useMemo(
    () => groupFilesByRoot(fileChanges, config ? registryOrder(config.roots, config.capabilities) : []),
    [fileChanges, config],
  );
  const sectionOrder = registrySectionOrder();

  const counter = useMemo(
    () => buildGlobalCounter(visiblePages.length, fileChanges.length, entitiesByType, sectionOrder),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [visiblePages.length, fileChanges.length, entitiesByType],
  );

  if (counter.total === 0) {
    return (
      <div
        className="text-center py-12 rounded-lg text-[12.5px]"
        style={{
          background: 'var(--c-card)',
          border: '1px dashed var(--c-hair-strong)',
          color: 'var(--c-subtle)',
        }}
      >
        {emptyMessage}
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {/* Globalny licznik zmian (m17uidet01) */}
      <div
        className="text-[13px]"
        style={{ color: 'var(--c-ink)' }}
      >
        <strong>{counter.total} {counter.total === 1 ? 'change' : 'changes'}:</strong>{' '}
        <span style={{ color: 'var(--c-muted)' }}>{counter.parts.join(', ')}</span>
      </div>

      {/* Pages first (m17uidet01 kolejność) */}
      {visiblePages.length > 0 && (
        <section>
          <SectionHeading label={`Pages (${visiblePages.length})`} />
          <div className="space-y-2">
            {visiblePages.map((c) => (
              <PageDiffCard key={`${c.rootId}/${c.path}`} change={c} shadow={shadow} />
            ))}
          </div>
        </section>
      )}

      {/* 2.1.121: Files after Pages — files of release roots without a structural diff. */}
      {fileChanges.length > 0 && (
        <section>
          <SectionHeading label={`Files (${fileChanges.length})`} />
          <div className="space-y-4">
            {fileGroups.map((group) => (
              <div key={group.rootId} data-file-root-group={group.rootId}>
                <h4
                  className="text-[11.5px] font-mono mb-1.5"
                  style={{ color: 'var(--c-muted)' }}
                >
                  {group.name} ({group.changes.length})
                </h4>
                <div className="space-y-2">
                  {group.changes.map((c) => (
                    <FileDiffCard key={`${c.rootId}/${c.path}`} change={c} />
                  ))}
                </div>
              </div>
            ))}
          </div>
        </section>
      )}

      {/* Entities in registry registration order (core types, then active plugins).
          Sections with 0 changes — HIDDEN. */}
      {sectionOrder.map(({ type, label }) => {
        const items = entitiesByType.get(type) ?? [];
        if (items.length === 0) return null;
        return (
          <section key={type}>
            <SectionHeading label={`${label} (${items.length})`} />
            <div className="space-y-2">
              {items.map((c) => (
                <EntityDiffCard
                  key={`${c.type}-${c.slug}`}
                  change={c}
                  fromSnapshot={fromSnapshot ?? undefined}
                  shadow={shadow}
                />
              ))}
            </div>
          </section>
        );
      })}

      {/* Entity types not in the registry (e.g. a historical type) — fallback at the end. */}
      {Array.from(entitiesByType.keys())
        .filter((t) => !sectionOrder.some((s) => s.type === t))
        .map((type) => {
          const items = entitiesByType.get(type)!;
          if (items.length === 0) return null;
          return (
            <section key={type}>
              <SectionHeading label={`${type} (${items.length})`} />
              <div className="space-y-2">
                {items.map((c) => (
                  <EntityDiffCard
                    key={`${c.type}-${c.slug}`}
                    change={c}
                    fromSnapshot={fromSnapshot ?? undefined}
                    shadow={shadow}
                  />
                ))}
              </div>
            </section>
          );
        })}
    </div>
  );
}

/** The project's root registry as `rootId → name`, in registry order (user roots, then code-source roots). */
function registryOrder(
  roots: Parameters<typeof registryList>[0] | undefined,
  capabilities: readonly string[] | null | undefined,
): Array<{ id: string; name: string }> {
  return registryList(roots ?? [], capabilities ? new Set(capabilities) : undefined).map((r) => ({ id: r.id, name: r.name }));
}

export interface FileRootGroup {
  rootId: string;
  /** The root's `name` from the current registry; its `rootId` when the registry does not (yet) hold it. */
  name: string;
  changes: RawDeltaFileChange[];
}

/**
 * 2.1.169 (ui-view `release-detail`, section Files) — the `files` dimension
 * grouped by the entry's `rootId`: one group per root with at least one changed
 * file, labelled with the root's `name` from the current registry, in the
 * registry's root order. A root the registry does not hold (renamed or removed
 * since, or the config not read yet) keeps its group, labelled with its id,
 * after the registry's roots.
 */
export function groupFilesByRoot(
  changes: readonly RawDeltaFileChange[],
  registry: ReadonlyArray<{ id: string; name: string }>,
): FileRootGroup[] {
  const byRoot = new Map<string, RawDeltaFileChange[]>();
  for (const c of changes) {
    const list = byRoot.get(c.rootId) ?? [];
    list.push(c);
    byRoot.set(c.rootId, list);
  }
  const groups: FileRootGroup[] = [];
  for (const root of registry) {
    const list = byRoot.get(root.id);
    if (!list || groups.some((g) => g.rootId === root.id)) continue;
    groups.push({ rootId: root.id, name: root.name, changes: list });
  }
  for (const [rootId, list] of byRoot) {
    if (groups.some((g) => g.rootId === rootId)) continue;
    groups.push({ rootId, name: rootId, changes: list });
  }
  return groups;
}

function groupByType(changes: RawDeltaEntityChange[]): Map<string, RawDeltaEntityChange[]> {
  const out = new Map<string, RawDeltaEntityChange[]>();
  for (const c of changes) {
    if (c.op === 'noop') continue;
    const arr = out.get(c.type) ?? [];
    arr.push(c);
    out.set(c.type, arr);
  }
  return out;
}

function buildGlobalCounter(
  pagesCount: number,
  filesCount: number,
  entitiesByType: Map<string, RawDeltaEntityChange[]>,
  sectionOrder: Array<{ type: string; singular: string; plural: string }>,
): { total: number; parts: string[] } {
  const parts: string[] = [];
  if (pagesCount > 0) parts.push(`${pagesCount} ${pagesCount === 1 ? 'page' : 'pages'}`);
  if (filesCount > 0) parts.push(`${filesCount} ${filesCount === 1 ? 'file' : 'files'}`);
  let total = pagesCount + filesCount;
  for (const { type, singular, plural } of sectionOrder) {
    const n = entitiesByType.get(type)?.length ?? 0;
    if (n === 0) continue;
    total += n;
    parts.push(`${n} ${n === 1 ? singular : plural}`);
  }
  for (const [type, items] of entitiesByType) {
    if (sectionOrder.some((s) => s.type === type)) continue;
    if (items.length === 0) continue;
    total += items.length;
    parts.push(`${items.length} ${type}`);
  }
  return { total, parts };
}

function SectionHeading({ label }: { label: string }) {
  return (
    <h3
      className="text-[11px] uppercase tracking-wider font-mono font-semibold mb-2"
      style={{ color: 'var(--c-subtle)' }}
    >
      {label}
    </h3>
  );
}
