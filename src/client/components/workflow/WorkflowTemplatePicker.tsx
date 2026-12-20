/**
 * 2.1.129 — M69 (Project Type: Workflow), UI (L5): the contribution to the
 * `empty` state of ui-view `workflow-graph` — the choice between a copy of a
 * template from the engine's template catalog and a start without a template.
 *
 * The cards are templates only, one per row of `GET /api/workflow-templates`
 * (2.2.18): the card's title is the template's `name` (its catalog entry's
 * display name, not its slug), its body the `description`, its line
 * `Runs on <inputKind>`. A template the catalog rejected at process start
 * (no name, an empty description, a repeated name or slug) is not in the
 * list, so it has no card. Under the cards, outside them and not as a card,
 * the link `Start without a template` (2.2.18). A click on a
 * card calls `POST /api/workflow-templates/import` with the template's slug,
 * a click on the link with `template: "empty"`; until the answer every card
 * and the link are inactive and the clicked element shows a loading
 * indicator. A refusal puts its `message` above the cards and the cards and
 * the link are active again. After a
 * successful import the description query is invalidated, so the `empty`
 * state gives way to the imported graph without a page reload (a `file:changed`
 * of the root of kind `workflow` does the same).
 *
 * Above the cards (2.2.18), the UI Kit `SegmentedControlTabs` pills: `All`
 * and one per `inputKind` of the list, in the order of its first occurrence,
 * labelled with the key capitalised (`Plans`, `Briefs`, `Patches`). `All` is
 * selected by default; the choice lives in component state, not in the URL,
 * and narrows the cards to the templates of that `inputKind`. The link
 * `Start without a template` stands outside the pills and stays under any
 * filter.
 *
 * States: list loading — skeleton cards; an empty catalog — the pill `All`
 * alone, no cards, only the link `Start without a template`.
 */
import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Loader2 } from 'lucide-react';
import { ApiError } from '../../lib/api-core.js';
import { SegmentedControlTabs } from '../../host-ui-kit/detail/SegmentedControlTabs.js';
import { WORKFLOW_DESCRIPTION_QUERY_KEY } from '../../lib/workflow-description-api.js';
import {
  EMPTY_WORKFLOW_TEMPLATE,
  WORKFLOW_TEMPLATES_QUERY_KEY,
  workflowTemplatesApi,
  type WorkflowTemplateRow,
} from '../../lib/workflow-templates-api.js';

export function useWorkflowTemplates() {
  return useQuery<WorkflowTemplateRow[]>({
    queryKey: WORKFLOW_TEMPLATES_QUERY_KEY,
    queryFn: () => workflowTemplatesApi.list(),
    staleTime: Infinity,
  });
}

/**
 * `Runs on plans` / `Runs on briefs` / `Runs on patches` (2.1.199, M69
 * `3f8ryy7d`) — the card's line for the template's input kind, the
 * artifact-kind key of `WorkflowTemplateRow.inputKind` as given.
 */
export function inputKindLabel(inputKind: string): string {
  return `Runs on ${inputKind}`;
}

/** The pill id of `All` — no `inputKind` is filtered. */
export const ALL_INPUT_KINDS = 'all';

/** `plans` → `Plans`: the pill label of an input kind, the key capitalised. */
export function inputKindPillLabel(inputKind: string): string {
  return inputKind.charAt(0).toUpperCase() + inputKind.slice(1);
}

/** The pills: `All`, then each `inputKind` of the list in the order of its first occurrence. */
export function inputKindPills(templates: readonly WorkflowTemplateRow[]): { id: string; label: string }[] {
  const kinds: string[] = [];
  for (const t of templates) if (!kinds.includes(t.inputKind)) kinds.push(t.inputKind);
  return [{ id: ALL_INPUT_KINDS, label: 'All' }, ...kinds.map((k) => ({ id: k, label: inputKindPillLabel(k) }))];
}

export function WorkflowTemplatePicker() {
  const queryClient = useQueryClient();
  const templates = useWorkflowTemplates();
  const [pending, setPending] = useState<string | null>(null);
  const [inputKind, setInputKind] = useState<string>(ALL_INPUT_KINDS);
  const importTemplate = useMutation({
    mutationFn: (template: string) => workflowTemplatesApi.import(template),
    onMutate: (template) => setPending(template),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: WORKFLOW_DESCRIPTION_QUERY_KEY }),
    onSettled: () => setPending(null),
  });

  const busy = pending !== null;
  const error = importTemplate.error;
  const errorMessage = error ? (error instanceof ApiError ? error.message : String(error)) : null;
  const rows = templates.data ?? [];
  const pills = inputKindPills(rows);
  const activePill = pills.some((p) => p.id === inputKind) ? inputKind : ALL_INPUT_KINDS;
  const shown = activePill === ALL_INPUT_KINDS ? rows : rows.filter((t) => t.inputKind === activePill);

  return (
    <section data-testid="workflow-template-picker" aria-label="Start your workflow" className="flex flex-col gap-4 max-w-[720px]">
      <div className="flex flex-col gap-1">
        <h2 className="text-[15px] font-semibold" style={{ color: 'var(--c-ink)' }}>
          Start your workflow
        </h2>
        <p className="text-[13px]" style={{ color: 'var(--c-subtle)' }}>
          Last step of setting up this project: pick a template to copy into it, or start without one and ask the agent to build the workflow.
        </p>
      </div>
      {errorMessage && !busy && (
        <div
          role="alert"
          data-testid="workflow-template-import-error"
          className="rounded-lg px-4 py-3 text-[13px]"
          style={{ background: 'var(--c-card)', border: '1px solid var(--c-danger, #d14343)', color: 'var(--c-danger, #d14343)' }}
        >
          {errorMessage}
        </div>
      )}
      <div data-testid="workflow-template-pills">
        <SegmentedControlTabs tabs={pills} active={activePill} onChange={setInputKind} />
      </div>
      <ul className="grid gap-3" style={{ gridTemplateColumns: 'repeat(auto-fill, minmax(260px, 1fr))' }}>
        {templates.isPending ? (
          [0, 1].map((i) => (
            <li
              key={`skeleton-${i}`}
              data-testid="workflow-template-skeleton"
              aria-hidden="true"
              className="rounded-lg h-[92px] animate-pulse"
              style={{ background: 'var(--c-panel)', border: '1px solid var(--c-hair)' }}
            />
          ))
        ) : (
          shown.map((t) => (
            <TemplateCard
              key={t.template}
              template={t.template}
              title={t.name}
              description={t.description}
              detail={inputKindLabel(t.inputKind)}
              disabled={busy}
              loading={pending === t.template}
              onPick={() => importTemplate.mutate(t.template)}
            />
          ))
        )}
      </ul>
      <div>
        <button
          type="button"
          data-testid="workflow-start-without-template"
          data-loading={pending === EMPTY_WORKFLOW_TEMPLATE ? 'true' : undefined}
          disabled={busy}
          aria-busy={pending === EMPTY_WORKFLOW_TEMPLATE || undefined}
          onClick={() => importTemplate.mutate(EMPTY_WORKFLOW_TEMPLATE)}
          className="inline-flex items-center gap-2 text-[13px] underline underline-offset-2 bg-transparent border-0 p-0 cursor-pointer disabled:cursor-not-allowed"
          style={{
            color: 'var(--c-accent)',
            opacity: busy && pending !== EMPTY_WORKFLOW_TEMPLATE ? 0.6 : 1,
          }}
        >
          Start without a template
          {pending === EMPTY_WORKFLOW_TEMPLATE && (
            <Loader2 size={13} className="animate-spin" aria-label="Importing" style={{ color: 'var(--c-subtle)' }} />
          )}
        </button>
      </div>
      <p className="text-[12px]" style={{ color: 'var(--c-muted)' }}>
        Other projects run this workflow only after you release this project.
      </p>
    </section>
  );
}

interface TemplateCardProps {
  template: string;
  title: string;
  description: string;
  detail?: string;
  disabled: boolean;
  loading: boolean;
  onPick: () => void;
}

function TemplateCard({ template, title, description, detail, disabled, loading, onPick }: TemplateCardProps) {
  return (
    <li>
      <button
        type="button"
        data-template={template}
        data-loading={loading ? 'true' : undefined}
        disabled={disabled}
        aria-busy={loading || undefined}
        onClick={onPick}
        className="w-full h-full text-left rounded-lg px-4 py-3 flex flex-col gap-1 transition-colors disabled:cursor-not-allowed"
        style={{
          background: 'var(--c-card)',
          border: '1px solid var(--c-hair-strong)',
          opacity: disabled && !loading ? 0.6 : 1,
        }}
      >
        <span className="flex items-center gap-2">
          <span data-testid="workflow-template-title" className="text-[13px] font-medium" style={{ color: 'var(--c-ink)' }}>
            {title}
          </span>
          {loading && <Loader2 size={13} className="animate-spin" aria-label="Importing" style={{ color: 'var(--c-subtle)' }} />}
        </span>
        <span className="text-[12px]" style={{ color: 'var(--c-subtle)' }}>
          {description}
        </span>
        {detail && (
          <span className="text-[11px]" style={{ color: 'var(--c-muted)' }}>
            {detail}
          </span>
        )}
      </button>
    </li>
  );
}
