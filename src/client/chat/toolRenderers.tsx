import type { ReactNode } from 'react';
import { Link } from '@tanstack/react-router';
import { BriefUpdateCard } from './BriefUpdateCard.js';
import { clientPluginHost } from '../core/plugin-host/host.js';
import { useListTagLookup } from '../entities/useListTagLookup.js';
import { useRefLookup } from '../entities/useRefLookup.js';
import { HostCard } from '../entities/HostCard.js';
import { parseResultBlocks } from './ToolResultContent.js';
import { shortRunId, workspaceRunHref } from '../lib/workspace-shadows.js';
import { foreignThreadHref } from './projectRoutes.js';

export interface ToolRenderer {
  summary(input: unknown, result?: unknown): string;
  renderInput?(input: unknown, result?: unknown): ReactNode;
  renderResult?(result: unknown): ReactNode;
}

// Strip `mcp__<server>__` prefix from a fully-qualified MCP tool name.
// `mcp__database-tools__create_database_table` → `create_database_table`
export function prettyToolName(full: string | undefined): string {
  // Same contract as `localToolCategory`: a missing name is a label problem, not
  // a reason to throw out of render.
  if (typeof full !== 'string' || full === '') return 'unknown';
  return full.startsWith('mcp__') ? (full.split('__').slice(-1)[0] ?? full) : full;
}

// Compact key/value row used by renderInput/renderResult.
export function kv(label: string, value: ReactNode) {
  return (
    <div style={{ display: 'grid', gridTemplateColumns: '88px 1fr', gap: 10, alignItems: 'start' }}>
      <span
        className="font-mono uppercase"
        style={{ fontSize: 10, color: 'var(--c-subtle)', letterSpacing: '0.04em', paddingTop: 2 }}
      >
        {label}
      </span>
      <span className="text-[12.5px] break-words" style={{ color: 'var(--c-ink)' }}>
        {value}
      </span>
    </div>
  );
}

export function mono(value: ReactNode) {
  return (
    <span className="font-mono text-[12px]" style={{ color: 'var(--c-ink)' }}>
      {value}
    </span>
  );
}

// `tool_result.content` is the agent-chat wire `summary` string.
// From the claude-code adapter, summary is a JSON-serialized MCP content array:
//   [{"type":"text","text":"<our JSON>"}]
// We need to parse both layers to get our MCP tool's payload.
export function parseToolResult(raw: string): unknown {
  if (!raw) return null;
  try {
    const outer = JSON.parse(raw);
    if (Array.isArray(outer) && outer[0]?.type === 'text' && typeof outer[0].text === 'string') {
      try {
        return JSON.parse(outer[0].text);
      } catch {
        return outer[0].text;
      }
    }
    return outer;
  } catch {
    return raw;
  }
}

/**
 * M53 (2.1.87) — the result as the `tool-json-view` window shows it: raw. A
 * result holding an image keeps its whole content array, full base64 included
 * — `parseToolResult` would keep only the leading text block and drop the
 * image after it.
 */
export function rawToolResult(raw: string): unknown {
  if (parseResultBlocks(raw)) return JSON.parse(raw);
  return parseToolResult(raw);
}

interface RendererContext {
  input: Record<string, unknown>;
  result: Record<string, unknown> | null;
}

function cx(input: unknown): RendererContext {
  return { input: (input ?? {}) as Record<string, unknown>, result: null };
}
function cx2(input: unknown, result: unknown): RendererContext {
  return { input: (input ?? {}) as Record<string, unknown>, result: (result ?? {}) as Record<string, unknown> };
}

// --- Endpoint tools (2) — CRUD moved to entity-tools (M13); only the
// cross-entity DTO-link relation tools remain custom. ---

const endpointRenderers: Record<string, ToolRenderer> = {
  link_dto: {
    summary(i) {
      const { endpointSlug, dtoSlug, relation } = cx(i).input;
      return `Link ${dtoSlug ?? '?'} → ${endpointSlug ?? '?'} (${relation ?? '?'})`;
    },
  },
  unlink_dto: {
    summary(i) {
      const { endpointSlug, dtoSlug, relation } = cx(i).input;
      return `Unlink ${dtoSlug ?? '?'} ✗ ${endpointSlug ?? '?'} (${relation ?? '?'})`;
    },
  },
};

// --- Reference tools (9) ---

const referenceRenderers: Record<string, ToolRenderer> = {
  create_tag: { summary: (i) => `Create tag: ${cx(i).input.name ?? '?'}` },
  update_tag: { summary: (i) => `Update tag: ${cx(i).input.slug ?? '?'}` },
  delete_tag: { summary: (i) => `Delete tag: ${cx(i).input.slug ?? '?'}` },
  list_tags: {
    // 0.2.3 — the tool answers the core's page shape (`{ items, total,
    // hasMore }`); `total` is the whole taxonomy, `items` only this page.
    summary(_i, r) {
      const { result } = cx2(_i, r);
      const items = Array.isArray(result?.items) ? (result!.items as unknown[]) : null;
      const total = typeof result?.total === 'number' ? (result!.total as number) : items?.length;
      return typeof total === 'number' ? `List tags (${total})` : 'List tags';
    },
  },
  tag_entity: {
    summary(i) {
      const { type, slug, tags } = cx(i).input;
      const tagList = Array.isArray(tags) ? (tags as string[]).join(', ') : '';
      return `Tag ${type ?? '?'} ${slug ?? '?'}: ${tagList}`;
    },
  },
  untag_entity: {
    summary(i) {
      const { type, slug, tags } = cx(i).input;
      const tagList = Array.isArray(tags) ? (tags as string[]).join(', ') : '';
      return `Untag ${type ?? '?'} ${slug ?? '?'}: ${tagList}`;
    },
  },
  find_references: {
    /**
     * `find_references` takes a discriminated `target` — an entity, a section
     * or a page. This summary read `type`/`slug` unconditionally, which are
     * absent on two of the three variants, so a section or page sweep rendered
     * as the literal "Find refs to ? ?" in the panel.
     */
    summary(i, r) {
      const { target, type, slug, anchor, rootId, path } = cx(i).input;
      const { result } = cx2(i, r);
      const refs = Array.isArray(result?.references) ? (result!.references as unknown[]).length : undefined;
      const subject =
        target === 'section'
          ? `section ${anchor ?? '?'}`
          : target === 'page'
            ? `page ${rootId ?? '?'}/${path ?? '?'}`
            : `${type ?? '?'} ${slug ?? '?'}`;
      const base = `Find refs to ${subject}`;
      return typeof refs === 'number' ? `${base} (${refs})` : base;
    },
  },
  check_consistency: {
    summary(_i, r) {
      const { result } = cx2(_i, r);
      const s = result?.summary as { total?: number; errors?: number; warnings?: number } | undefined;
      if (!s) return 'Consistency check';
      return `Consistency: ${s.errors ?? 0} errors, ${s.warnings ?? 0} warnings`;
    },
  },
};

// --- Entity tools (7) — M13: generic CRUD for every active entity type,
// parametrized by `input.type`. Card/row rendering is delegated to the
// type's own client entity registration (`clientPluginHost`) rather than
// reinventing per-type markup here.

function entityLabel(type: unknown, plural = true): string {
  const t = typeof type === 'string' ? type : '?';
  const mod = clientPluginHost.getEntity(t);
  if (mod) return plural ? mod.labelPlural : mod.label;
  return t;
}

interface ItemEnvelope {
  slug?: unknown;
  error?: unknown;
  code?: unknown;
  warnings?: unknown;
}

function isErrorItem(item: unknown): item is { error: string; code: string } {
  return !!item && typeof item === 'object' && 'error' in (item as Record<string, unknown>);
}

function ItemBadgeList({ items }: { items: unknown[] }) {
  if (items.length === 0) return <span style={{ color: 'var(--c-subtle)' }}>(none)</span>;
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
      {items.slice(0, 12).map((raw, i) => {
        const item = raw as ItemEnvelope;
        if (isErrorItem(item)) {
          return (
            <div key={i} className="font-mono text-[12px]" style={{ color: 'var(--c-red)' }}>
              ✗ {String(item.error)} <span style={{ color: 'var(--c-subtle)' }}>({String(item.code)})</span>
            </div>
          );
        }
        const warnings = Array.isArray(item.warnings) ? (item.warnings as string[]) : [];
        return (
          <div key={i} className="font-mono text-[12px]" style={{ color: 'var(--c-ink)' }}>
            {String(item.slug ?? '?')}
            {warnings.length > 0 && (
              <span style={{ color: 'var(--c-yellow-ink)' }}> — {warnings.join('; ')}</span>
            )}
          </div>
        );
      })}
      {items.length > 12 && (
        <div className="font-mono text-[11px] scroll-thin" style={{ color: 'var(--c-subtle)' }}>
          … +{items.length - 12} more
        </div>
      )}
    </div>
  );
}

function EntityRows({ type, items }: { type: string; items: unknown[] }) {
  const mod = clientPluginHost.getEntity(type);
  // One `['tags']` query for the whole result list, the same map for every row (2.1.40).
  const tagLookup = useListTagLookup();
  // 2.1.41 — one refLookup for the shown rows, the same map for every row.
  const refLookup = useRefLookup(type, items.slice(0, 12));
  if (items.length === 0) return <span style={{ color: 'var(--c-subtle)' }}>(no results)</span>;
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
      {items.slice(0, 12).map((entity, i) => {
        const slug = String((entity as { slug?: unknown })?.slug ?? '?');
        if (mod?.renderRow) {
          const Row = mod.renderRow;
          return <Row key={i} slug={slug} entity={entity} tagLookup={tagLookup} refLookup={refLookup} />;
        }
        return (
          <div key={i} className="font-mono text-[12px]" style={{ color: 'var(--c-ink)' }}>
            {slug}
          </div>
        );
      })}
      {items.length > 12 && (
        <div className="font-mono text-[11px] scroll-thin" style={{ color: 'var(--c-subtle)' }}>
          … +{items.length - 12} more
        </div>
      )}
    </div>
  );
}

const entityToolsRenderers: Record<string, ToolRenderer> = {
  create_entities: {
    summary(i, r) {
      const { type, items } = cx(i).input;
      const { result } = cx2(i, r);
      const count = Array.isArray(items) ? (items as unknown[]).length : 0;
      const results = Array.isArray(result?.results) ? (result!.results as unknown[]) : [];
      const label = entityLabel(type, count !== 1);
      if (count === 1 && results[0] && !isErrorItem(results[0])) {
        return `Created ${entityLabel(type, false)}: ${String((results[0] as ItemEnvelope).slug ?? '?')}`;
      }
      return `Created ${count} ${label}`;
    },
    renderResult(r) {
      const { result } = cx2({}, r);
      const items = Array.isArray(result?.results) ? (result!.results as unknown[]) : [];
      return <ItemBadgeList items={items} />;
    },
  },
  get_entities: {
    summary(i, r) {
      const { type, slugs } = cx(i).input;
      const { result } = cx2(i, r);
      const results = Array.isArray(result?.results) ? (result!.results as unknown[]) : [];
      const count = results.length || (Array.isArray(slugs) ? (slugs as unknown[]).length : 0);
      return `Fetched ${count} ${entityLabel(type, count !== 1)}`;
    },
    renderResult(r) {
      const { result } = cx2({}, r);
      const type = typeof result?.type === 'string' ? (result!.type as string) : '';
      const results = Array.isArray(result?.results) ? (result!.results as Array<{ slug: string; entity: unknown }>) : [];
      const mod = clientPluginHost.getEntity(type);
      if (results.length === 0) return <span style={{ color: 'var(--c-subtle)' }}>(no results)</span>;
      return (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
          {results.slice(0, 10).map(({ slug, entity }, i) => {
            if (entity == null) {
              return (
                <div key={i} className="font-mono text-[12px]" style={{ color: 'var(--c-subtle)' }}>
                  {slug} — not found
                </div>
              );
            }
            if (mod?.renderCard) {
              return <HostCard key={i} type={type} card={mod.renderCard} slug={slug} entity={entity} />;
            }
            return (
              <div key={i} className="font-mono text-[12px]" style={{ color: 'var(--c-ink)' }}>
                {slug}
              </div>
            );
          })}
        </div>
      );
    },
  },
  update_entities: {
    summary(i, r) {
      const { type, updates } = cx(i).input;
      const { result } = cx2(i, r);
      const count =
        (Array.isArray(result?.results) ? (result!.results as unknown[]).length : 0) ||
        (Array.isArray(updates) ? (updates as unknown[]).length : 0);
      return `Updated ${count} ${entityLabel(type, count !== 1)}`;
    },
    renderResult(r) {
      const { result } = cx2({}, r);
      const items = Array.isArray(result?.results) ? (result!.results as unknown[]) : [];
      return <ItemBadgeList items={items} />;
    },
  },
  delete_entities: {
    summary(i, r) {
      const { type, slugs } = cx(i).input;
      const { result } = cx2(i, r);
      const count =
        (Array.isArray(result?.results) ? (result!.results as unknown[]).length : 0) ||
        (Array.isArray(slugs) ? (slugs as unknown[]).length : 0);
      return `Deleted ${count} ${entityLabel(type, count !== 1)}`;
    },
    renderResult(r) {
      const { result } = cx2({}, r);
      const items = Array.isArray(result?.results) ? (result!.results as unknown[]) : [];
      if (items.length === 0) return <span style={{ color: 'var(--c-subtle)' }}>(none)</span>;
      return (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
          {items.map((raw, i) => {
            const item = raw as ItemEnvelope & { brokenReferences?: Array<{ pagePath: string; count: number }> };
            if (isErrorItem(item)) {
              return (
                <div key={i} className="font-mono text-[12px]" style={{ color: 'var(--c-red)' }}>
                  ✗ {String(item.error)} <span style={{ color: 'var(--c-subtle)' }}>({String(item.code)})</span>
                </div>
              );
            }
            const broken = item.brokenReferences ?? [];
            return (
              <div key={i} className="font-mono text-[12px]" style={{ color: 'var(--c-ink)' }}>
                {String(item.slug ?? '?')}
                {broken.length > 0 && (
                  <span style={{ color: 'var(--c-yellow-ink)' }}>
                    {' '}
                    — {broken.reduce((n, b) => n + b.count, 0)} broken reference(s) in {broken.length} page(s)
                  </span>
                )}
              </div>
            );
          })}
        </div>
      );
    },
  },
  list_entities: {
    summary(i, r) {
      const { type } = cx(i).input;
      const { result } = cx2(i, r);
      const total = result?.total;
      const items = Array.isArray(result?.items) ? (result!.items as unknown[]) : [];
      const count = typeof total === 'number' ? total : items.length;
      return `Listed ${count} ${entityLabel(type, count !== 1)}`;
    },
    renderResult(r) {
      // `renderResult` only receives `result`, not the tool input — `type` is
      // read back off the response envelope (entity-tools echoes it) instead.
      const { result } = cx2({}, r);
      const items = Array.isArray(result?.items) ? (result!.items as unknown[]) : [];
      const type = typeof result?.type === 'string' ? (result!.type as string) : '';
      return <EntityRows type={type} items={items} />;
    },
  },
  /**
   * 0.2.3 — `search_entities` searches exactly ONE type and answers flat
   * (`{ type, items, total, hasMore, searchedFields }`). It used to answer
   * `{ results: [{ type, items, total }] }` for one type or all of them; reading
   * the old key against the new payload renders "Found 0 matches" next to an
   * agent reply listing a dozen hits, which reads as a broken search rather than
   * a stale renderer.
   */
  search_entities: {
    summary(i, r) {
      // 0.2.95 — either input, whichever the agent used. Reading only `query`
      // rendered every `regex` call as `Found 3 matches for ""`, which reads as
      // a search that ran on nothing.
      const { query, regex } = cx(i).input;
      const { result } = cx2(i, r);
      const items = Array.isArray(result?.items) ? (result!.items as unknown[]) : [];
      const total = typeof result?.total === 'number' ? (result!.total as number) : items.length;
      const pattern = typeof regex === 'string' && regex !== '' ? regex : query;
      return `Found ${total} matches for "${String(pattern ?? '')}"`;
    },
    renderResult(r) {
      const { result } = cx2({}, r);
      const items = Array.isArray(result?.items) ? (result!.items as unknown[]) : [];
      const type = typeof result?.type === 'string' ? (result!.type as string) : '';
      // The scope, when the search covered nothing: an empty result is
      // otherwise indistinguishable from a field that was never searched, which
      // is the whole reason the response carries `searchedFields`.
      const searched = Array.isArray(result?.searchedFields) ? (result!.searchedFields as string[]) : [];
      if (items.length === 0) {
        return (
          <span style={{ color: 'var(--c-subtle)' }}>
            (no matches{searched.length > 0 ? ` — searched ${searched.join(', ')}` : ''})
          </span>
        );
      }
      const total = typeof result?.total === 'number' ? (result!.total as number) : items.length;
      return (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          <div>
            <div
              className="font-mono uppercase"
              style={{ fontSize: 10, color: 'var(--c-subtle)', letterSpacing: '0.04em', marginBottom: 4 }}
            >
              {entityLabel(type)} ({total})
            </div>
            <EntityRows type={type} items={items} />
          </div>
        </div>
      );
    },
  },
  describe_entity_type: {
    summary(_i, r) {
      const { result } = cx2(_i, r);
      const types = Array.isArray(result?.types) ? (result!.types as unknown[]) : [];
      return `Described ${types.length} entity type${types.length === 1 ? '' : 's'}`;
    },
    renderResult(r) {
      const { result } = cx2({}, r);
      const types = Array.isArray(result?.types)
        ? (result!.types as Array<{
            type: string;
            label: string;
            crudSupported: boolean;
            // 0.2.4: `searchSupported` is gone from the tool's output — with a
            // non-empty scope mandatory for every active type it was always
            // true. What is worth showing instead is how WIDE the scope is,
            // which is the count of derived paths.
            searchableFields?: string[];
            createSchema?: { properties?: Record<string, unknown> };
          }>)
        : [];
      if (types.length === 0) return <span style={{ color: 'var(--c-subtle)' }}>(no types)</span>;
      return (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
          {types.map((t, i) => (
            <div key={i} className="font-mono text-[12px]" style={{ color: 'var(--c-ink)' }}>
              {t.type}{' '}
              <span style={{ color: 'var(--c-subtle)' }}>
                crud={String(t.crudSupported)} fields=
                {Object.keys(t.createSchema?.properties ?? {}).length} searchable=
                {t.searchableFields?.length ?? 0}
              </span>
            </div>
          ))}
        </div>
      );
    },
  },
};

// --- Plan tools (4) ---

/**
 * 0.2.43 — a call is summarised by its input VARIANT, not by a top-level action,
 * because there is no longer a top-level action to read. The three variants are
 * mutually exclusive by contract, so the first one present is the one made.
 */
function planVariantOf(input: Record<string, unknown>): { label: string; detail: string } {
  const edits = Array.isArray(input.edits) ? (input.edits as Array<Record<string, unknown>>) : null;
  if (edits) {
    const actions = [...new Set(edits.map((e) => String(e.action ?? '?')))].join(', ');
    return { label: 'edits', detail: `${edits.length} section${edits.length === 1 ? '' : 's'} — ${actions}` };
  }
  const textEdits = Array.isArray(input.textEdits) ? input.textEdits : null;
  if (textEdits) {
    return {
      label: 'textEdits',
      detail: `${textEdits.length} substitution${textEdits.length === 1 ? '' : 's'}`,
    };
  }
  if (typeof input.content === 'string') return { label: 'content', detail: 'whole plan' };
  return { label: '?', detail: '' };
}

const planRenderers: Record<string, ToolRenderer> = {
  get_plan: { summary: () => 'Read plan' },
  list_plan_versions: {
    summary(_i, r) {
      const { result } = cx2(_i, r);
      const total = result?.total;
      return typeof total === 'number' ? `List plan versions (${total})` : 'List plan versions';
    },
  },
  get_plan_version: {
    summary(i) {
      return `Plan v${cx(i).input.version ?? '?'}`;
    },
  },
  update_plan: {
    summary(i) {
      const { input } = cx(i);
      const { label } = planVariantOf(input);
      const changeSummary = input.changeSummary;
      return changeSummary ? `Plan ${label}: ${changeSummary}` : `Plan ${label}`;
    },
    renderInput(i) {
      const { input } = cx(i);
      const { label, detail } = planVariantOf(input);
      const edits = Array.isArray(input.edits) ? (input.edits as Array<Record<string, unknown>>) : null;
      const textEdits = Array.isArray(input.textEdits)
        ? (input.textEdits as Array<Record<string, unknown>>)
        : null;
      const text = typeof input.content === 'string' ? input.content : '';
      const preview = text.length > 320 ? `${text.slice(0, 320)}…` : text;
      const codeBlock = (body: string) => (
        <pre
          className="font-mono text-[11.5px] scroll-thin"
          style={{
            background: 'var(--c-panel)',
            color: 'var(--c-ink)',
            padding: '6px 8px',
            borderRadius: 4,
            margin: 0,
            whiteSpace: 'pre-wrap',
            wordBreak: 'break-word',
            maxHeight: 160,
            overflow: 'auto',
          }}
        >
          {body}
        </pre>
      );
      return (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
          {kv(
            'Variant',
            <span
              className="font-mono text-[11px] px-1.5 py-[1px] rounded-sm"
              style={{
                background: 'var(--c-panel)',
                border: '1px solid var(--c-hair)',
                color: 'var(--c-ink)',
              }}
            >
              {label}
            </span>,
          )}
          {detail ? kv('Scope', detail) : null}
          {input.changeSummary ? kv('Summary', String(input.changeSummary)) : null}
          {edits
            ? kv(
                'Sections',
                codeBlock(
                  edits
                    .map((e) => `${String(e.action ?? '?')} ${String(e.anchor ?? '?')}`)
                    .join('\n'),
                ),
              )
            : null}
          {textEdits
            ? kv('Find', codeBlock(textEdits.map((t) => String(t.find ?? '')).join('\n---\n')))
            : null}
          {preview ? kv('Body', codeBlock(preview)) : null}
        </div>
      );
    },
    renderResult(r) {
      const { result } = cx2({}, r);
      /**
       * `path`, not `planPath`. The tool has answered `path` since 0.2.15 (every
       * other operation calls it that) while this reader still looked for the old
       * name, so the link silently never rendered.
       */
      const planPath = result?.path;
      const version = result?.version;
      if (typeof planPath !== 'string' || typeof version !== 'number') return null;
      const results = Array.isArray(result?.results) ? (result.results as Array<Record<string, unknown>>) : [];
      const dropped = results.flatMap((row) =>
        Array.isArray(row.droppedAnchors) ? (row.droppedAnchors as string[]) : [],
      );
      /**
       * The mirror of `dropped`, read the same structural way. `update_plan` does
       * not fill it today — the field is `update_sections`', which has a reader of
       * its own below — but showing what a write BROUGHT IN next to what it cost
       * is the pair that makes either number mean anything, so the row is read
       * here too rather than waiting for the plan path to grow one.
       */
      const added = results.flatMap((row) =>
        Array.isArray(row.addedAnchors) ? (row.addedAnchors as string[]) : [],
      );
      const replacements = results.reduce(
        (n, row) => n + (typeof row.replacements === 'number' ? row.replacements : 0),
        0,
      );
      return (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
          <div className="text-[12px]" style={{ color: 'var(--c-ink)' }}>
            Updated to v{version}
          </div>
          {replacements > 0 ? (
            <div className="text-[11.5px]" style={{ color: 'var(--c-subtle)' }}>
              {replacements} substitution{replacements === 1 ? '' : 's'}
            </div>
          ) : null}
          {dropped.length > 0 ? (
            <div className="text-[11.5px]" style={{ color: 'var(--c-subtle)' }}>
              dropped anchors: {dropped.join(', ')}
            </div>
          ) : null}
          {added.length > 0 ? (
            <div className="text-[11.5px]" style={{ color: 'var(--c-subtle)' }}>
              added anchors: {added.join(', ')}
            </div>
          ) : null}
          <Link
            to="/plans/$planPath"
            params={{ planPath }}
            className="text-[11.5px] underline"
            style={{ color: 'var(--c-accent)' }}
          >
            Open plan →
          </Link>
        </div>
      );
    },
  },
};

// --- Brief tools (4) — analog Plan, used in codebase_chat threads with a pinned brief ---

const BRIEF_ACTION_LABEL: Record<string, string> = {
  replace: 'replace',
  append: 'append',
  insert_after_section: 'insert',
};

const briefRenderers: Record<string, ToolRenderer> = {
  get_brief: {
    summary() {
      return 'Read brief';
    },
  },
  update_brief: {
    summary(i) {
      const { action, changeSummary, textEdits } = cx(i).input;
      const label = Array.isArray(textEdits)
        ? 'edit'
        : (BRIEF_ACTION_LABEL[String(action ?? '')] ?? String(action ?? '?'));
      return changeSummary ? `Brief ${label}: ${changeSummary}` : `Brief ${label}`;
    },
    renderInput(i, r) {
      const { action, changeSummary, anchor, heading, content, textEdits } = cx(i).input;
      const { result } = cx2(i, r);
      const newHash = typeof result?.newHash === 'string' ? (result.newHash as string) : null;
      return (
        <BriefUpdateCard
          action={Array.isArray(textEdits) ? 'edit' : String(action ?? '?')}
          changeSummary={typeof changeSummary === 'string' ? changeSummary : null}
          anchor={typeof anchor === 'string' ? anchor : null}
          heading={typeof heading === 'string' ? heading : null}
          content={typeof content === 'string' ? content : null}
          newHash={newHash}
        />
      );
    },
  },
};

// 2.1.4 (M23): the patch thread's own server.
const patchRenderers: Record<string, ToolRenderer> = {
  get_patch: {
    summary() {
      return 'Read patch';
    },
  },
  mark_patch_applied: {
    summary() {
      return 'Mark patch applied';
    },
  },
  // 2.2.47 (M23 `bvnwdrba`, mcp-tool `patch-tools-mark-patch-rejected`): the
  // reason the agent gave, and the answer — `changed: true` (now rejected) or
  // `changed: false` (already rejected, with the reason already stored).
  mark_patch_rejected: {
    summary(i, r) {
      const { result } = cx2(i, r);
      if (result?.changed === false) return 'Patch already rejected';
      if (result?.changed === true) return 'Mark patch rejected';
      return 'Reject patch';
    },
    renderInput(i, r) {
      const { reason } = cx(i).input;
      const { result } = cx2(i, r);
      const already = result?.changed === false;
      const stored = typeof result?.rejected_reason === 'string' ? (result.rejected_reason as string) : null;
      return (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
          {typeof reason === 'string' && reason !== '' ? kv('Reason', reason) : null}
          {result?.changed === true ? kv('Result', 'rejected') : null}
          {already ? kv('Result', 'already rejected — nothing changed') : null}
          {already && stored ? kv('Stored', stored) : null}
        </div>
      );
    },
  },
};

// --- Built-in tools ---

/**
 * Claude Code v2.1.63 renamed the native subagent tool `Task` → `Agent`. Both
 * literals reach the client — the SDK emits `Agent` in `tool_use` blocks while
 * `system:init` still reports `Task` — and `getRenderer` is an exact-name
 * lookup, so the renderer is registered under both names (one object, aliased).
 */
const subagentRenderer: ToolRenderer = {
  summary(i) {
    const { description, subagent_type } = cx(i).input;
    const base = typeof description === 'string' ? description : 'Subagent task';
    return subagent_type ? `${base} (${subagent_type})` : base;
  },
  renderInput(i) {
    const { description, subagent_type, prompt } = cx(i).input;
    return (
      <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
        {description ? kv('What', String(description)) : null}
        {subagent_type
          ? kv(
              'Agent',
              <span
                className="font-mono text-[11px] px-1.5 py-[1px] rounded-sm"
                style={{
                  background: 'var(--c-panel)',
                  border: '1px solid var(--c-hair)',
                  color: 'var(--c-ink)',
                }}
              >
                {String(subagent_type)}
              </span>,
            )
          : null}
        {prompt
          ? kv(
              'Prompt',
              <pre
                className="font-mono text-[11.5px] scroll-thin"
                style={{
                  background: 'var(--c-panel)',
                  color: 'var(--c-ink)',
                  padding: '6px 8px',
                  borderRadius: 4,
                  margin: 0,
                  whiteSpace: 'pre-wrap',
                  wordBreak: 'break-word',
                  maxHeight: 200,
                  overflow: 'auto',
                }}
              >
                {clip(String(prompt), 1200)}
              </pre>,
            )
          : null}
      </div>
    );
  },
};

const builtinRenderers: Record<string, ToolRenderer> = {
  Read: {
    summary(i) {
      const path = cx(i).input.file_path ?? cx(i).input.path;
      return path ? `Read ${path}` : 'Read file';
    },
    renderInput(i) {
      const { file_path, path } = cx(i).input;
      return (
        <pre
          className="font-mono text-[11.5px] scroll-thin"
          style={{
            background: 'var(--c-panel)',
            color: 'var(--c-ink)',
            padding: '3px 8px',
            borderRadius: 4,
            margin: 0,
            whiteSpace: 'pre',
            overflowX: 'auto',
          }}
        >
          {String(file_path ?? path ?? '?')}
        </pre>
      );
    },
  },
  Write: {
    summary(i) {
      const path = cx(i).input.file_path ?? cx(i).input.path;
      return path ? `Write ${path}` : 'Write file';
    },
    renderInput(i) {
      const { file_path, content } = cx(i).input;
      const text = typeof content === 'string' ? content : '';
      const lines = text.split('\n').length;
      return (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
          <pre
            className="font-mono text-[11.5px] scroll-thin"
            style={{
              background: 'var(--c-panel)',
              color: 'var(--c-ink)',
              padding: '3px 8px',
              borderRadius: 4,
              margin: 0,
              whiteSpace: 'pre',
              overflowX: 'auto',
            }}
          >
            {String(file_path ?? '?')}
          </pre>
          <div className="text-[11px]" style={{ color: 'var(--c-subtle)' }}>
            {lines} lines · {text.length} chars
          </div>
        </div>
      );
    },
  },
  Edit: {
    summary(i) {
      const path = cx(i).input.file_path ?? cx(i).input.path;
      return path ? `Edit ${path}` : 'Edit file';
    },
    renderInput(i) {
      const { file_path, old_string, new_string, replace_all } = cx(i).input;
      const oldText = typeof old_string === 'string' ? old_string : '';
      const newText = typeof new_string === 'string' ? new_string : '';
      return (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
            <pre
              className="font-mono text-[11.5px] scroll-thin"
              style={{
                background: 'var(--c-panel)',
                color: 'var(--c-ink)',
                padding: '3px 8px',
                borderRadius: 4,
                margin: 0,
                whiteSpace: 'pre',
                overflowX: 'auto',
                flex: 1,
                minWidth: 0,
              }}
            >
              {String(file_path ?? '?')}
            </pre>
            {replace_all ? (
              <span
                className="font-mono text-[10px] uppercase tracking-wider"
                style={{ color: 'var(--c-subtle)', flexShrink: 0 }}
              >
                replace all
              </span>
            ) : null}
          </div>
          <pre
            className="font-mono text-[11.5px] scroll-thin"
            style={{
              background: 'var(--c-red-soft)',
              color: 'var(--c-ink)',
              padding: '4px 8px',
              borderRadius: 4,
              margin: 0,
              maxHeight: 80,
              overflow: 'auto',
              whiteSpace: 'pre',
            }}
          >
            {clip(oldText, 500)}
          </pre>
          <pre
            className="font-mono text-[11.5px] scroll-thin"
            style={{
              background: 'var(--c-green-soft)',
              color: 'var(--c-ink)',
              padding: '4px 8px',
              borderRadius: 4,
              margin: 0,
              maxHeight: 80,
              overflow: 'auto',
              whiteSpace: 'pre',
            }}
          >
            {clip(newText, 500)}
          </pre>
        </div>
      );
    },
  },
  Glob: {
    summary(i) {
      return `Find: ${cx(i).input.pattern ?? '?'}`;
    },
    renderInput(i) {
      const { pattern, path } = cx(i).input;
      return (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
          {kv('Pattern', mono(String(pattern ?? '?')))}
          {path ? kv('Path', mono(String(path))) : null}
        </div>
      );
    },
    renderResult(r) {
      const text = typeof r === 'string' ? r : null;
      if (!text) return null;
      const lines = text.split('\n').filter(Boolean);
      return (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
          <div className="font-mono text-[11.5px] scroll-thin" style={{ color: 'var(--c-subtle)' }}>
            {lines.length} match{lines.length === 1 ? '' : 'es'}
          </div>
          {lines.slice(0, 8).map((ln, idx) => (
            <div
              key={idx}
              className="font-mono text-[11.5px] truncate"
              style={{ color: 'var(--c-ink)' }}
            >
              {ln}
            </div>
          ))}
          {lines.length > 8 && (
            <div className="font-mono text-[11px] scroll-thin" style={{ color: 'var(--c-subtle)' }}>
              … +{lines.length - 8} more
            </div>
          )}
        </div>
      );
    },
  },
  Grep: {
    summary(i) {
      const { pattern, path } = cx(i).input;
      return `Search "${pattern ?? '?'}"${path ? ` in ${path}` : ''}`;
    },
    renderInput(i) {
      const { pattern, path, glob, type, output_mode } = cx(i).input;
      const filters: string[] = [];
      if (path) filters.push(`in ${path}`);
      if (glob) filters.push(`glob ${glob}`);
      if (type) filters.push(`type ${type}`);
      if (output_mode) filters.push(`mode ${output_mode}`);
      return (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
          <pre
            className="font-mono text-[11.5px] scroll-thin"
            style={{
              background: 'var(--c-panel)',
              color: 'var(--c-ink)',
              padding: '3px 8px',
              borderRadius: 4,
              margin: 0,
              whiteSpace: 'pre',
              overflowX: 'auto',
            }}
          >
            {String(pattern ?? '?')}
          </pre>
          {filters.length > 0 ? (
            <div className="text-[11px]" style={{ color: 'var(--c-subtle)' }}>
              {filters.join(' · ')}
            </div>
          ) : null}
        </div>
      );
    },
    renderResult(r) {
      const text = typeof r === 'string' ? r : null;
      if (!text) return null;
      const lines = text.split('\n').filter(Boolean);
      return (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
          <div className="font-mono text-[11.5px] scroll-thin" style={{ color: 'var(--c-subtle)' }}>
            {lines.length} line{lines.length === 1 ? '' : 's'}
          </div>
          {lines.slice(0, 8).map((ln, idx) => (
            <div
              key={idx}
              className="font-mono text-[11.5px] truncate"
              style={{ color: 'var(--c-ink)' }}
            >
              {ln}
            </div>
          ))}
          {lines.length > 8 && (
            <div className="font-mono text-[11px] scroll-thin" style={{ color: 'var(--c-subtle)' }}>
              … +{lines.length - 8} more
            </div>
          )}
        </div>
      );
    },
  },
  ToolSearch: {
    summary(i) {
      const q = cx(i).input.query;
      return typeof q === 'string' ? `Find tool: ${q}` : 'Find tool';
    },
    renderInput(i, result) {
      const { query } = cx(i).input;
      const names = extractToolSearchNames(result);
      return (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
          <pre
            className="font-mono text-[11.5px] scroll-thin"
            style={{
              background: 'var(--c-panel)',
              color: 'var(--c-ink)',
              padding: '3px 8px',
              borderRadius: 4,
              margin: 0,
              whiteSpace: 'pre',
              overflowX: 'auto',
            }}
          >
            {String(query ?? '?')}
          </pre>
          {names.length > 0 ? (
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4 }}>
              {names.map((n) => (
                <span
                  key={n}
                  className="font-mono text-[11px]"
                  style={{
                    background: 'var(--c-panel)',
                    color: 'var(--c-ink)',
                    border: '1px solid var(--c-hair)',
                    borderRadius: 3,
                    padding: '1px 6px',
                  }}
                >
                  {n}
                </span>
              ))}
            </div>
          ) : null}
        </div>
      );
    },
  },
  Bash: {
    summary(i) {
      const cmd = cx(i).input.command;
      if (typeof cmd !== 'string') return 'Run shell command';
      const short = cmd.length > 80 ? `${cmd.slice(0, 77)}…` : cmd;
      return `$ ${short}`;
    },
    renderInput(i) {
      const { command, description } = cx(i).input;
      return (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
          {description ? (
            <div className="text-[12px]" style={{ color: 'var(--c-muted)' }}>
              {String(description)}
            </div>
          ) : null}
          <pre
            className="font-mono text-[11.5px] scroll-thin"
            style={{
              background: 'var(--c-panel)',
              color: 'var(--c-ink)',
              padding: '3px 8px',
              borderRadius: 4,
              margin: 0,
              whiteSpace: 'pre',
              overflowX: 'auto',
            }}
          >
            {String(command ?? '?')}
          </pre>
        </div>
      );
    },
  },
  WebFetch: {
    summary(i) {
      const url = cx(i).input.url;
      return typeof url === 'string' ? `Fetch ${url}` : 'Fetch URL';
    },
    renderInput(i) {
      const { url, prompt } = cx(i).input;
      return (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
          {kv('Url', mono(String(url ?? '?')))}
          {prompt ? kv('Prompt', clip(String(prompt), 280)) : null}
        </div>
      );
    },
  },
  WebSearch: {
    summary(i) {
      const query = cx(i).input.query;
      return typeof query === 'string' ? `Search web: "${query}"` : 'Web search';
    },
    renderInput(i) {
      const { query, allowed_domains, blocked_domains } = cx(i).input;
      const allow = Array.isArray(allowed_domains) ? (allowed_domains as string[]) : [];
      const block = Array.isArray(blocked_domains) ? (blocked_domains as string[]) : [];
      return (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
          {kv('Query', mono(String(query ?? '?')))}
          {allow.length > 0 ? kv('Allow', mono(allow.join(', '))) : null}
          {block.length > 0 ? kv('Block', mono(block.join(', '))) : null}
        </div>
      );
    },
  },
  Task: subagentRenderer,
  Agent: subagentRenderer,
  TodoWrite: {
    summary(i) {
      const todos = cx(i).input.todos;
      const count = Array.isArray(todos) ? (todos as unknown[]).length : undefined;
      return typeof count === 'number' ? `Update todos (${count})` : 'Update todos';
    },
    renderInput(i) {
      const list = cx(i).input.todos;
      const todos = Array.isArray(list) ? (list as unknown[]) : [];
      if (todos.length === 0) {
        return <span style={{ color: 'var(--c-subtle)' }}>(no todos)</span>;
      }
      return (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
          {todos.map((t, idx) => {
            const todo = t as { content?: string; activeForm?: string; status?: string };
            const status = todo.status ?? 'pending';
            const marker =
              status === 'completed' ? '☑' : status === 'in_progress' ? '▣' : '☐';
            const color =
              status === 'completed'
                ? 'var(--c-subtle)'
                : status === 'in_progress'
                  ? 'var(--c-accent)'
                  : 'var(--c-ink)';
            const text = status === 'in_progress' ? todo.activeForm ?? todo.content : todo.content;
            return (
              <div
                key={idx}
                className="text-[12px] flex gap-2"
                style={{
                  color,
                  textDecoration: status === 'completed' ? 'line-through' : undefined,
                }}
              >
                <span style={{ width: 12 }}>{marker}</span>
                <span className="break-words">{text ?? '(empty)'}</span>
              </div>
            );
          })}
        </div>
      );
    },
  },
  NotebookEdit: {
    summary(i) {
      const path = cx(i).input.notebook_path ?? cx(i).input.file_path;
      return path ? `Edit notebook ${path}` : 'Edit notebook';
    },
    renderInput(i) {
      const { notebook_path, cell_id, cell_type, edit_mode, new_source } = cx(i).input;
      const text = typeof new_source === 'string' ? new_source : '';
      return (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
          {kv('Path', mono(String(notebook_path ?? '?')))}
          {cell_id ? kv('Cell', mono(String(cell_id))) : null}
          {cell_type ? kv('Type', mono(String(cell_type))) : null}
          {edit_mode ? kv('Mode', mono(String(edit_mode))) : null}
          {text
            ? kv(
                'Source',
                <pre
                  className="font-mono text-[11.5px] scroll-thin"
                  style={{
                    background: 'var(--c-panel)',
                    color: 'var(--c-ink)',
                    padding: '6px 8px',
                    borderRadius: 4,
                    margin: 0,
                    whiteSpace: 'pre-wrap',
                    wordBreak: 'break-word',
                    maxHeight: 200,
                    overflow: 'auto',
                  }}
                >
                  {clip(text, 800)}
                </pre>,
              )
            : null}
        </div>
      );
    },
  },
};

/**
 * --- Page tools — the write path's anchor accounting.
 *
 * `update_sections` is the only tool that fills `addedAnchors`, so without a
 * reader keyed to ITS name the field never reaches a screen: the shape is
 * identical to `update_plan`'s, but the registry keys on the full tool name and
 * nothing was registered under `mcp__page-tools__`. No link out — the result
 * carries a page path but not the root it lives in, and a link that guesses the
 * root is worse than none.
 */
const pageRenderers: Record<string, ToolRenderer> = {
  update_sections: {
    summary(i) {
      const { input } = cx(i);
      const changeSummary = input.changeSummary;
      const edits = Array.isArray(input.edits) ? input.edits.length : 0;
      const what = edits === 1 ? '1 section' : `${edits} sections`;
      return changeSummary ? `Page ${what}: ${String(changeSummary)}` : `Page ${what}`;
    },
    renderInput(i) {
      const { input } = cx(i);
      const edits = Array.isArray(input.edits) ? (input.edits as Array<Record<string, unknown>>) : null;
      if (!edits) return null;
      return (
        <div className="font-mono text-[11.5px]" style={{ color: 'var(--c-subtle)' }}>
          {edits.map((e) => `${String(e.action ?? '?')} ${String(e.anchor ?? '?')}`).join('\n')}
        </div>
      );
    },
    renderResult(r) {
      const { result } = cx2({}, r);
      const pagePath = result?.path;
      if (typeof pagePath !== 'string') return null;
      const results = Array.isArray(result?.results) ? (result.results as Array<Record<string, unknown>>) : [];
      const anchorsNamed = (key: string) =>
        results.flatMap((row) => (Array.isArray(row[key]) ? (row[key] as string[]) : []));
      const dropped = anchorsNamed('droppedAnchors');
      const added = anchorsNamed('addedAnchors');
      const version = result?.version;
      return (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
          <div className="text-[12px]" style={{ color: 'var(--c-ink)' }}>
            {pagePath}
            {typeof version === 'number' && version > 0 ? ` — v${version}` : ''}
          </div>
          {dropped.length > 0 ? (
            <div className="text-[11.5px]" style={{ color: 'var(--c-subtle)' }}>
              dropped anchors: {dropped.join(', ')}
            </div>
          ) : null}
          {added.length > 0 ? (
            <div className="text-[11.5px]" style={{ color: 'var(--c-subtle)' }}>
              added anchors: {added.join(', ')}
            </div>
          ) : null}
        </div>
      );
    },
  },
};

/**
 * --- Run tools — M53 `gen9181n` (2.1.127). Without an entry the card showed
 * the bare tool name and the ordered Remote Run's runId only in the raw JSON
 * window. The summary of `run_remote` is the short runId (M55 `cfkuz5ub`) and
 * the host label, with "not confirmed" for an `unconfirmed` answer and the
 * count of `warnings`; `get_run`'s is the Run's state, outcome and reason.
 * Both cards link "View run" to the Remote Run's page (ui-view `workspace-run`)
 * in a NEW browser tab: the workspace route has no chat overlay, so navigating
 * in this tab would close the conversation.
 */
function runIdOf(...sources: Array<Record<string, unknown> | null>): string | null {
  for (const s of sources) {
    const id = s?.runId;
    if (typeof id === 'string' && id !== '') return id;
  }
  return null;
}

function runRemoteSummary(result: Record<string, unknown> | null): string {
  const runId = runIdOf(result);
  if (!runId) return 'Run remote';
  const host = (result?.host ?? null) as { id?: unknown; name?: unknown } | null;
  const hostLabel =
    typeof host?.name === 'string' && host.name !== ''
      ? host.name
      : typeof host?.id === 'string'
        ? host.id
        : null;
  const parts = [`Run ${shortRunId(runId)}${hostLabel ? ` on ${hostLabel}` : ''}`];
  if (result?.unconfirmed === true) parts.push('not confirmed');
  const warnings = Array.isArray(result?.warnings) ? result.warnings.length : 0;
  if (warnings > 0) parts.push(warnings === 1 ? '1 warning' : `${warnings} warnings`);
  return parts.join(' · ');
}

function getRunSummary(input: Record<string, unknown>, result: Record<string, unknown> | null): string {
  const runId = runIdOf(input, result);
  const head = runId ? `Run ${shortRunId(runId)}` : 'Run';
  const state = typeof result?.state === 'string' ? result.state : null;
  if (!state) return head;
  const tail = [state, result?.outcome, result?.reason].filter(
    (v): v is string => typeof v === 'string' && v !== '',
  );
  return `${head}: ${tail.join(' · ')}`;
}

function RunCardBody({ summary, runId }: { summary: string; runId: string | null }) {
  return (
    <div className="text-[12.5px] font-mono flex gap-2 flex-wrap" style={{ color: 'var(--c-ink)' }}>
      <span style={{ color: 'var(--c-subtle)' }}>·</span>
      <span className="break-words" title={runId ?? undefined}>
        {summary}
      </span>
      {runId ? (
        <a
          href={workspaceRunHref(runId)}
          target="_blank"
          rel="noopener"
          style={{ color: 'var(--c-accent)' }}
          data-testid="view-run-link"
        >
          View run
        </a>
      ) : null}
    </div>
  );
}

function asRecord(v: unknown): Record<string, unknown> | null {
  return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
}

const runRenderers: Record<string, ToolRenderer> = {
  run_remote: {
    summary: (_i, r) => runRemoteSummary(asRecord(r)),
    renderInput(_i, r) {
      const result = asRecord(r);
      return <RunCardBody summary={runRemoteSummary(result)} runId={runIdOf(result)} />;
    },
  },
  get_run: {
    summary: (i, r) => getRunSummary(cx(i).input, asRecord(r)),
    renderInput(i, r) {
      const { input } = cx(i);
      const result = asRecord(r);
      return <RunCardBody summary={getRunSummary(input, result)} runId={runIdOf(input, result)} />;
    },
  },
};

/**
 * --- Dispatch tools — M53 `gen9181n` (2.1.193). `run_workflow`'s summary is
 * the run's project and the short run id; the answer comes once the start is
 * accepted, so the card shows no state. "Open run" opens the run's workflow
 * thread (`threadId`) in the run's project (`project`), in a new tab. The
 * summary of `stop_workflow` is the project, the short run id and the state
 * after the call; `get_run_overview`'s the run's state and the count of
 * instances in `nodes[]`.
 */
function projectOf(...sources: Array<Record<string, unknown> | null>): string | null {
  for (const s of sources) {
    const p = s?.project;
    if (typeof p === 'string' && p !== '') return p;
  }
  return null;
}

function runWorkflowSummary(input: Record<string, unknown>, result: Record<string, unknown> | null): string {
  const runId = runIdOf(result, input);
  const project = projectOf(result, input);
  const head = runId ? `Workflow run ${shortRunId(runId)}` : 'Workflow run';
  return project ? `${head} in ${project}` : head;
}

function stopWorkflowSummary(input: Record<string, unknown>, result: Record<string, unknown> | null): string {
  const head = runWorkflowSummary(input, result).replace(/^Workflow run/, 'Stop workflow run');
  const state = typeof result?.state === 'string' ? result.state : null;
  return state ? `${head}: ${state}` : head;
}

function runOverviewSummary(input: Record<string, unknown>, result: Record<string, unknown> | null): string {
  const runId = runIdOf(input, result);
  const head = runId ? `Workflow run ${shortRunId(runId)}` : 'Workflow run';
  const state = typeof result?.state === 'string' ? result.state : null;
  const nodes = Array.isArray(result?.nodes) ? result.nodes.length : null;
  const tail = [state, nodes !== null ? (nodes === 1 ? '1 instance' : `${nodes} instances`) : null].filter(
    (v): v is string => typeof v === 'string' && v !== '',
  );
  return tail.length > 0 ? `${head}: ${tail.join(' · ')}` : head;
}

function WorkflowRunCardBody({ summary, title, project, threadId }: { summary: string; title: string | null; project: string | null; threadId: string | null }) {
  return (
    <div className="text-[12.5px] font-mono flex gap-2 flex-wrap" style={{ color: 'var(--c-ink)' }}>
      <span style={{ color: 'var(--c-subtle)' }}>·</span>
      <span className="break-words" title={title ?? undefined}>
        {summary}
      </span>
      {project && threadId ? (
        <a
          href={foreignThreadHref(project, threadId)}
          target="_blank"
          rel="noopener"
          style={{ color: 'var(--c-accent)' }}
          data-testid="open-workflow-run-link"
        >
          Open run
        </a>
      ) : null}
    </div>
  );
}

const dispatchRenderers: Record<string, ToolRenderer> = {
  run_workflow: {
    summary: (i, r) => runWorkflowSummary(cx(i).input, asRecord(r)),
    renderInput(i, r) {
      const { input } = cx(i);
      const result = asRecord(r);
      const threadId = typeof result?.threadId === 'string' && result.threadId !== '' ? result.threadId : null;
      return (
        <WorkflowRunCardBody
          summary={runWorkflowSummary(input, result)}
          title={runIdOf(result, input)}
          project={projectOf(result, input)}
          threadId={threadId}
        />
      );
    },
  },
  stop_workflow: {
    summary: (i, r) => stopWorkflowSummary(cx(i).input, asRecord(r)),
    renderInput(i, r) {
      const { input } = cx(i);
      const result = asRecord(r);
      return <WorkflowRunCardBody summary={stopWorkflowSummary(input, result)} title={runIdOf(result, input)} project={null} threadId={null} />;
    },
  },
  get_run_overview: {
    summary: (i, r) => runOverviewSummary(cx(i).input, asRecord(r)),
    renderInput(i, r) {
      const { input } = cx(i);
      const result = asRecord(r);
      return <WorkflowRunCardBody summary={runOverviewSummary(input, result)} title={runIdOf(input, result)} project={null} threadId={null} />;
    },
  },
};

// --- Registry (keyed by full tool name) ---

export const toolRenderers: Record<string, ToolRenderer> = {
  ...Object.fromEntries(
    Object.entries(endpointRenderers).map(([k, v]) => [`mcp__endpoint-tools__${k}`, v]),
  ),
  ...Object.fromEntries(
    Object.entries(entityToolsRenderers).map(([k, v]) => [`mcp__entity-tools__${k}`, v]),
  ),
  ...Object.fromEntries(
    Object.entries(referenceRenderers).map(([k, v]) => [`mcp__reference-tools__${k}`, v]),
  ),
  ...Object.fromEntries(
    Object.entries(planRenderers).map(([k, v]) => [`mcp__plan-tools__${k}`, v]),
  ),
  ...Object.fromEntries(
    Object.entries(pageRenderers).map(([k, v]) => [`mcp__page-tools__${k}`, v]),
  ),
  ...Object.fromEntries(
    Object.entries(briefRenderers).map(([k, v]) => [`mcp__brief-tools__${k}`, v]),
  ),
  ...Object.fromEntries(
    Object.entries(patchRenderers).map(([k, v]) => [`mcp__patch-tools__${k}`, v]),
  ),
  ...Object.fromEntries(
    Object.entries(runRenderers).map(([k, v]) => [`mcp__run-tools__${k}`, v]),
  ),
  ...Object.fromEntries(
    Object.entries(dispatchRenderers).map(([k, v]) => [`mcp__dispatch-tools__${k}`, v]),
  ),
  ...builtinRenderers,
};

export function getRenderer(toolName: string): ToolRenderer | null {
  return toolRenderers[toolName] ?? null;
}

function clip(s: string, max: number): string {
  return s.length > max ? `${s.slice(0, max)}…` : s;
}

function extractToolSearchNames(result: unknown): string[] {
  const text = typeof result === 'string' ? result : '';
  if (!text) return [];
  const names: string[] = [];
  const re = /"name"\s*:\s*"([^"]+)"/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text)) !== null) {
    if (m[1]) names.push(m[1]);
  }
  return names;
}
