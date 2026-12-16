/**
 * 2.1.129 — M69 (Project Type: Workflow), UI (L5): the contribution to the
 * `empty` state of ui-view `workflow-graph` — the choice between a copy of a
 * template from the engine's template catalog and the empty description.
 *
 * One card per template of `GET /api/workflow-templates` (its slug as the
 * title, its description, its input kind), then the card `Empty workflow`.
 * A click calls `POST /api/workflow-templates/import`; until the answer every
 * card is inactive and the clicked one shows a loading indicator. A refusal
 * puts its `message` above the list and the cards are active again. After a
 * successful import the description query is invalidated, so the `empty`
 * state gives way to the imported graph without a page reload (a `file:changed`
 * of the root of kind `workflow` does the same).
 *
 * States: list loading — skeleton cards; an empty catalog — only the card
 * `Empty workflow`.
 */
import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Loader2 } from 'lucide-react';
import { ApiError } from '../../lib/api-core.js';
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

export function WorkflowTemplatePicker() {
  const queryClient = useQueryClient();
  const templates = useWorkflowTemplates();
  const [pending, setPending] = useState<string | null>(null);
  const importTemplate = useMutation({
    mutationFn: (template: string) => workflowTemplatesApi.import(template),
    onMutate: (template) => setPending(template),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: WORKFLOW_DESCRIPTION_QUERY_KEY }),
    onSettled: () => setPending(null),
  });

  const busy = pending !== null;
  const error = importTemplate.error;
  const errorMessage = error ? (error instanceof ApiError ? error.message : String(error)) : null;

  return (
    <section data-testid="workflow-template-picker" aria-label="Start your workflow" className="flex flex-col gap-4 max-w-[720px]">
      <div className="flex flex-col gap-1">
        <h2 className="text-[15px] font-semibold" style={{ color: 'var(--c-ink)' }}>
          Start your workflow
        </h2>
        <p className="text-[13px]" style={{ color: 'var(--c-subtle)' }}>
          Pick a template to copy into this project, or start from an empty description and ask the agent to build it.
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
          (templates.data ?? []).map((t) => (
            <TemplateCard
              key={t.template}
              template={t.template}
              title={t.template}
              description={t.description}
              detail={inputKindLabel(t.inputKind)}
              disabled={busy}
              loading={pending === t.template}
              onPick={() => importTemplate.mutate(t.template)}
            />
          ))
        )}
        <TemplateCard
          template={EMPTY_WORKFLOW_TEMPLATE}
          title="Empty workflow"
          description="An empty description. The graph will list what is missing until the agent adds the first steps."
          disabled={busy}
          loading={pending === EMPTY_WORKFLOW_TEMPLATE}
          onPick={() => importTemplate.mutate(EMPTY_WORKFLOW_TEMPLATE)}
        />
      </ul>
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
          <span className="text-[13px] font-medium" style={{ color: 'var(--c-ink)' }}>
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
