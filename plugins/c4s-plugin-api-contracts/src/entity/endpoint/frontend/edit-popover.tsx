/**
 * `endpoint-edit` — the edit popover, opened with Alt+click on an `endpoint`
 * chip (the entity-popover convention: Alt+click edits).
 *
 * Fields, all filled with the current values: Method (dropdown GET/POST/PUT/
 * PATCH/DELETE), Path, Summary, Tags (comma separated, with the project's tags
 * as autocomplete). A changed path or method is a new slug; the host propagates
 * it (M19) and the node in the editor stays valid. Remove (red, bottom left)
 * opens `endpoint-delete`. A slug conflict (409) is an inline error with a
 * suggestion.
 *
 * 2.1.118 (`ac-endpoint-koperta-wnosi-pelen-vertical-9`): the envelope brings
 * this popover itself — the host draws no edit window for a plugin type.
 */

import { useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { ArrowRightLeft } from 'lucide-react';
import { useQueryClient } from '@tanstack/react-query';
import { toast, useTags } from '@c4s/plugin-runtime';
import {
  FieldLabel,
  InlineError,
  PopoverFooter,
  SelectInput,
  TextInput,
} from '../../../frontend-kit/popover-form.js';
import { SlashPopoverShell, useSlashSubmit, type CaretCoords } from '../../../frontend-kit/slash-create.js';
import type { Endpoint, HttpMethod } from '../../../types.js';
import { endpointsApi } from './api.js';
import { useUpdateEndpoint } from './hooks.js';
import { confirmAndDeleteEndpoint } from './delete-confirm.js';

export const ENDPOINT_EDIT_POPOVER_KIND = 'endpoint-edit';

const HTTP_METHODS: HttpMethod[] = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'];

function parseTags(raw: string): string[] {
  return raw
    .split(',')
    .map((t) => t.trim())
    .filter(Boolean);
}

/** A 409 is a slug conflict: the message names it, the suggestion says what to change. */
function conflictMessage(err: unknown): string | null {
  const status = (err as { status?: unknown } | null)?.status;
  if (status !== 409) return null;
  const message = err instanceof Error ? err.message : 'Slug conflict';
  return `${message} — change the path or the method.`;
}

export function EndpointEditForm({
  entity,
  coords,
  onClose,
}: {
  entity: Endpoint;
  coords?: CaretCoords | null;
  onClose: () => void;
}) {
  const [method, setMethod] = useState<HttpMethod>(entity.method);
  const [path, setPath] = useState(entity.path);
  const [summary, setSummary] = useState(entity.summary ?? '');
  const [tagsRaw, setTagsRaw] = useState((entity.tags ?? []).join(', '));
  const { data: knownTags = [] } = useTags();
  const update = useUpdateEndpoint();
  const qc = useQueryClient();
  const pathRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const t = window.setTimeout(() => pathRef.current?.focus(), 0);
    return () => window.clearTimeout(t);
  }, []);

  const { error, setError, busy, submit } = useSlashSubmit(async () => {
    const trimmed = path.trim();
    if (!trimmed) throw new Error('Path is required');
    if (!trimmed.startsWith('/')) throw new Error('Path must start with /');
    try {
      return await update.mutateAsync({
        slug: entity.slug,
        input: { method, path: trimmed, summary: summary.trim(), tags: parseTags(tagsRaw) },
      });
    } catch (err) {
      const conflict = conflictMessage(err);
      throw conflict ? new Error(conflict) : err;
    }
  });

  const save = async () => {
    const updated = await submit();
    if (!updated) return;
    toast.success('Endpoint updated');
    onClose();
  };

  const remove = () => {
    onClose();
    void confirmAndDeleteEndpoint({ slug: entity.slug, title: entity.title }, async (slug) => {
      await endpointsApi.remove(slug);
      void qc.invalidateQueries({ queryKey: ['endpoints'] });
      qc.removeQueries({ queryKey: ['endpoint', slug] });
      void qc.invalidateQueries({ queryKey: ['tags'] });
    });
  };

  const onEnter = (e: React.KeyboardEvent) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      void save();
    }
  };

  return (
    <SlashPopoverShell
      width={380}
      title="Edit endpoint"
      icon={<ArrowRightLeft size={12} style={{ color: 'var(--c-accent)' }} />}
      coords={coords ?? null}
      onCancel={onClose}
    >
      <div style={{ display: 'flex', gap: 8, marginBottom: 8 }}>
        <div style={{ width: 100 }}>
          <FieldLabel>Method</FieldLabel>
          <SelectInput
            aria-label="Method"
            value={method}
            onChange={(e) => {
              setMethod(e.target.value as HttpMethod);
              if (error) setError(null);
            }}
          >
            {HTTP_METHODS.map((m) => (
              <option key={m} value={m}>
                {m}
              </option>
            ))}
          </SelectInput>
        </div>
        <div style={{ flex: 1, minWidth: 0 }}>
          <FieldLabel>Path</FieldLabel>
          <TextInput
            ref={pathRef}
            aria-label="Path"
            value={path}
            onChange={(e) => {
              setPath(e.target.value);
              if (error) setError(null);
            }}
            onKeyDown={onEnter}
            placeholder="/api/..."
            style={{ fontFamily: 'ui-monospace, monospace' }}
          />
        </div>
      </div>
      <FieldLabel>Summary</FieldLabel>
      <TextInput
        aria-label="Summary"
        value={summary}
        onChange={(e) => setSummary(e.target.value)}
        onKeyDown={onEnter}
        placeholder="Short description"
      />
      <div className="mt-2">
        <FieldLabel>Tags (comma separated)</FieldLabel>
        <TextInput
          aria-label="Tags"
          list="c4s-endpoint-edit-tags"
          value={tagsRaw}
          onChange={(e) => setTagsRaw(e.target.value)}
          placeholder="m07, public"
        />
        <datalist id="c4s-endpoint-edit-tags">
          {knownTags.map((t: { slug: string }) => (
            <option key={t.slug} value={t.slug} />
          ))}
        </datalist>
      </div>
      <InlineError message={error} />
      <PopoverFooter onCancel={onClose} onSubmit={() => void save()} submitLabel="Save" busy={busy} onRemove={remove} />
    </SlashPopoverShell>
  );
}

/**
 * Mount the popover imperatively inside the host's OWN query client — the
 * trigger is an Alt+click deep inside a Tiptap node view, where there is no
 * place to hang popover state; the shared client is what lets the save reach
 * the chip that opened it.
 */
export function openEndpointEditPopover(entity: Endpoint, coords?: CaretCoords | null): void {
  if (typeof document === 'undefined') return;
  const host = document.createElement('div');
  host.dataset.plugin = ENDPOINT_EDIT_POPOVER_KIND;
  document.body.appendChild(host);
  void (async () => {
    const [runtime, { QueryClientProvider }] = await Promise.all([
      import('@c4s/plugin-runtime') as unknown as Promise<{ queryClient: unknown }>,
      import('@tanstack/react-query'),
    ]);
    const root = createRoot(host);
    const close = () => {
      root.unmount();
      host.remove();
    };
    root.render(
      <QueryClientProvider client={runtime.queryClient as never}>
        <EndpointEditForm entity={entity} coords={coords} onClose={close} />
      </QueryClientProvider>,
    );
  })();
}

/**
 * Alt+click on a chip opens `endpoint-edit`; a plain click is left alone.
 * Answers whether the gesture was consumed.
 */
export function endpointEditGesture(entity: Endpoint | null | undefined, e: React.MouseEvent): boolean {
  if (!entity || !e.altKey) return false;
  e.preventDefault();
  e.stopPropagation();
  openEndpointEditPopover(entity, { x: e.clientX, y: e.clientY + 8 } as CaretCoords);
  return true;
}
