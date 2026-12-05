import { ArrowRightLeft, ChevronRight } from 'lucide-react';
import type { Endpoint } from '../../../types.js';
import { MethodChip, RowTagChips } from '../../../frontend-kit/atoms.js';
import { useEndpoint } from './hooks.js';
import { endpointsApi } from './api.js';
import { endpointData, endpointSlugPattern } from '../schema.js';
import type {
  EntityCardProps,
  EntityChipProps,
  EntityRowProps,
  FrontendModule,
} from '@c4s/plugin-runtime';
import { Badge } from '@c4s/plugin-runtime/ui';
import { EndpointDetail } from './detail-panel.js';
import { endpointRoutes } from './routes.js';
import { ENDPOINT_NO_SUMMARY } from './list-page.js';
import { endpointEditGesture } from './edit-popover.js';

/**
 * 2.1.16 (endpoint.md › Renderowanie, row in `element_list` / `tagged_list`):
 * the method `Badge` (method ink, no fill), `path` as the main content,
 * `summary` or "— no summary —" on the second line, the record's tags
 * (2.1.40, coloured through the host's `tagLookup`), the slug at the end of the row.
 */
export function EndpointRow({ entity, active, onOpen, tagLookup }: EntityRowProps<Endpoint>) {
  return (
    <button
      onClick={onOpen}
      className="w-full text-left px-2 py-1.5 rounded-md flex items-center gap-2 transition"
      style={{ background: active ? 'var(--c-accent-soft)' : 'transparent' }}
      onMouseEnter={(e) => {
        if (!active) e.currentTarget.style.background = 'var(--c-panel)';
      }}
      onMouseLeave={(e) => {
        if (!active) e.currentTarget.style.background = 'transparent';
      }}
    >
      <MethodChip method={entity.method} />
      <span className="flex-1 min-w-0">
        <span
          className="block font-mono text-[12.5px] truncate"
          style={{ color: 'var(--c-ink)' }}
        >
          {entity.path}
        </span>
        <span className="block text-[11.5px] truncate" style={{ color: 'var(--c-subtle)' }}>
          {entity.summary || ENDPOINT_NO_SUMMARY}
        </span>
      </span>
      <RowTagChips tags={entity.tags ?? []} tagLookup={tagLookup} />
      <span className="shrink-0 font-mono text-[10.5px]" style={{ color: 'var(--c-subtle)' }}>
        {entity.slug}
      </span>
    </button>
  );
}

function EndpointChip({ slug, entity, onOpen }: EntityChipProps<Endpoint>) {
  // 2.1.39 (M13): a broken chip is the catalog's broken `Badge` with the slug — not clickable.
  if (!entity) return <Badge variant="broken" label={slug} />;
  return (
    <button
      onClick={(e) => {
        // 2.1.118 — Alt+click edits (`endpoint-edit`); a plain click opens.
        if (endpointEditGesture(entity, e)) return;
        onOpen?.();
      }}
      className="inline-flex items-center gap-1 align-middle rounded px-1 py-[1px] transition"
      style={{ border: '1px solid var(--c-hair)', background: 'var(--c-card)' }}
      onMouseEnter={(e) => (e.currentTarget.style.borderColor = 'var(--c-hair-strong)')}
      onMouseLeave={(e) => (e.currentTarget.style.borderColor = 'var(--c-hair)')}
    >
      <MethodChip method={entity.method} />
      <span className="font-mono text-[12px]" style={{ color: 'var(--c-ink)' }}>
        {entity.path}
      </span>
    </button>
  );
}

function EndpointCard({ slug, entity, onOpen }: EntityCardProps<Endpoint>) {
  if (!entity) {
    return (
      <div
        className="rounded-md p-3"
        style={{
          background: 'var(--c-red-soft, rgba(196,90,59,0.08))',
          border: '1px dashed var(--c-red, #c45a3b)',
          color: 'var(--c-red, #c45a3b)',
        }}
      >
        <div className="text-[12px] font-mono">⚠ broken: endpoint "{slug}"</div>
        <div className="text-[11.5px] mt-1" style={{ opacity: 0.8 }}>
          entity not found — use agent or sidebar to create it
        </div>
      </div>
    );
  }
  return (
    <button
      onClick={onOpen}
      className="w-full text-left rounded-md p-3 transition"
      style={{ background: 'var(--c-card)', border: '1px solid var(--c-hair)' }}
      onMouseEnter={(e) => (e.currentTarget.style.borderColor = 'var(--c-accent)')}
      onMouseLeave={(e) => (e.currentTarget.style.borderColor = 'var(--c-hair)')}
    >
      <div className="flex items-center gap-2">
        <MethodChip method={entity.method} large />
        <span className="font-mono text-[14px]" style={{ color: 'var(--c-ink)', fontWeight: 600 }}>
          {entity.path}
        </span>
        <span className="flex-1" />
        <ChevronRight size={14} style={{ color: 'var(--c-subtle)' }} />
      </div>
      {entity.summary && (
        <div className="mt-1.5 text-[13px]" style={{ color: 'var(--c-muted)' }}>
          {entity.summary}
        </div>
      )}
      {entity.description && (
        <div className="mt-1 text-[12.5px]" style={{ color: 'var(--c-subtle)' }}>
          {entity.description}
        </div>
      )}
      {entity.tags.length > 0 && (
        <div className="mt-2 flex items-center gap-1 flex-wrap">
          {entity.tags.map((t) => (
            <span
              key={t}
              className="text-[10.5px] px-1.5 py-0.5 rounded"
              style={{ background: 'var(--c-panel)', color: 'var(--c-muted)' }}
            >
              {t}
            </span>
          ))}
        </div>
      )}
    </button>
  );
}

export const endpointFrontendModule: FrontendModule = {
  type: 'endpoint',
  // Host API 2.0.0 — the SAME declaration the backend contribution carries. The
  // hand-inlined `slugFrom` this replaces was a third spelling of the endpoint
  // slug rule, alongside the server's `endpointSlug` and the manifest's.
  data: endpointData,
  slugPattern: endpointSlugPattern,
  payloadVersion: 1,
  label: 'Endpoint',
  labelPlural: 'Endpoints',
  pathPrefix: '/endpoints',
  renderRow: EndpointRow as FrontendModule['renderRow'],
  renderChip: EndpointChip as FrontendModule['renderChip'],
  renderCard: EndpointCard as FrontendModule['renderCard'],
  // 2.1.19 (open question 59): the slot is checked for its SHAPE only — the host
  // never renders it. The `/endpoints/$slug` route in `routes.tsx` renders `EndpointDetail`
  // itself and hands it the props.
  detailPanel: EndpointDetail,
  useGetBySlug: (slug) => useEndpoint(slug) as ReturnType<FrontendModule['useGetBySlug']>,
  listByTags: ({ tags, filter }) => endpointsApi.list({ tags, tagFilter: filter }),
  routes: endpointRoutes,
  // NO `editorExtensions` slash command here. The manifest's `commands`
  // contribution (`capabilities/commands.ts`) is the one that works: it carries
  // a `popoverKind`, which is what `invokeSlash` dispatches on. A second entry
  // declared here would carry none, and since the host filters the palette by
  // substring both would show for `/{trigger}` — with THIS one selected by
  // default, because frontend modules mount before plugin commands register.
  // Choosing it deleted the typed text and opened nothing.
  sidebarTab: { icon: ArrowRightLeft, label: 'Endpoints', order: 10 },
};
