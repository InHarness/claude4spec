/**
 * DEBT (2.1.93, Host UI Kit slice of M64 `hj1y7f5g`): the checklist of the
 * "Spec projects" element ({@link SpecProjectsChecklist}) renders its own rows —
 * a checkbox, the label and a status marker per workspace project. It fails
 * locality condition (2): the list of workspace projects with ticking and a
 * status marker is universal (the "Used skill projects" list of M52 has the
 * same shape). The catalog has no component to replace it; catalog-trajectory
 * candidate: a selection list with ticking, built on `EntityListRow`.
 */
import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query';
import type {
  CodeSpecProjectCandidate,
  CodeSpecProjectRow,
  CodeSpecProjectStatus,
  CodeSpecProjectsConfirmationRequest,
  CodeSpecProjectsResponse,
} from '../../../shared/code-spec-projects.js';
import { PROJECT_ID } from '../../lib/api-core.js';
import { CODE_SPEC_PROJECTS_QUERY_KEY, codeSpecProjectsApi } from '../../lib/code-spec-projects-api.js';
import { FormField } from '../../host-ui-kit/form/FormField.js';
import type { ElementContext, SettingsContribution, SettingsElementDecl } from '../settings/registry.js';

/**
 * 2.1.93 — what M64 (Code Spec Projects) declares on `/settings`
 * (L17 `sgayj9tv`, `5ckbmtvt`): the `#spec-projects` card in the Project group
 * (weight 20, scope `projekt`) with one own element, "Spec projects" (weight 10),
 * bound to `code.specProjects`.
 *
 * The module requires `code-root` (L19 `Moduł wymaga`), and every layer section
 * inherits it: the card and its element carry it as `requires`, so a project
 * without `code-root` has neither the card nor its `#spec-projects` anchor
 * (`assembleSettings` skips the row).
 */

/** M64 `Moduł wymaga` (L19): the capability the card and its element inherit. */
export const CODE_ROOT = 'code-root';

/** The config key the element writes. */
export const SPEC_PROJECTS_KEY = ['code', 'specProjects'] as const;

/** L17 `Teksty pomocnicze` — the card's note. */
export const SPEC_PROJECTS_CARD_NOTE =
  'Spec projects whose briefs this code project implements. Briefs open in the spec project. The agent reads only spec projects confirmed on this machine.';

/** L17 `Elementy` — the element's effect message. */
export const SPEC_PROJECTS_EFFECT = 'Applies to the next read.';

/** `5ckbmtvt` "Stany elementu" — the empty state. */
export const SPEC_PROJECTS_EMPTY = 'No spec projects in this workspace.';

/** `5ckbmtvt` "Stany elementu" — the read error (shown with `Retry`). */
export const SPEC_PROJECTS_READ_ERROR = 'Could not read the spec projects.';

/**
 * 2.1.95 `5ckbmtvt` "Stany elementu" — a failed write of the confirmations
 * (after the card's save, or from a row's `Confirm`), shown in the element.
 */
export const SPEC_PROJECTS_CONFIRM_ERROR = "Couldn't confirm spec projects. Try again.";

/** 2.1.95 `5ckbmtvt` "Potwierdzenie" — the marker of an entry not confirmed on this machine. */
export const UNCONFIRMED_MARKER = 'Unconfirmed';

/**
 * `5ckbmtvt` "Znaczniki": the marker of an entry whose status is not `ready`.
 * A marker never blocks the card's save.
 */
const MARKERS: Record<Exclude<CodeSpecProjectStatus, 'ready'>, string> = {
  'not-in-workspace': 'Not in workspace',
  'no-briefs': 'No briefs',
  building: 'Building',
  'needs-activation': 'Not opened yet',
  failed: 'Build failed',
};

export function statusMarker(status: CodeSpecProjectStatus): string | null {
  return status === 'ready' ? null : MARKERS[status];
}

/** One row of the card's list: an entry of the list or a candidate. */
export interface SpecProjectChoice {
  id: string;
  /** `name`, or `id` when the name is `null`. */
  label: string;
  /** The status marker of an entry; candidates carry none. */
  marker: string | null;
  /**
   * 2.1.95 `5ckbmtvt` "Potwierdzenie": an entry of the list not confirmed on
   * this machine (`confirmed: false`) — it carries `Unconfirmed`. Candidates
   * are not entries and never carry it.
   */
  unconfirmed: boolean;
  /** An unconfirmed entry that offers `Confirm` — every one but `Not in workspace`. */
  confirmable: boolean;
}

/**
 * The rows the card offers: the entries (`projects`, file order) then the
 * candidates, each `id` once, never the current project. Whether a row is
 * ticked is the draft's business, not the row's — the read says which rows
 * exist (an entry unticked in the draft keeps its row until the next read).
 */
export function specProjectChoices(data: CodeSpecProjectsResponse, currentProjectId: string): SpecProjectChoice[] {
  const out: SpecProjectChoice[] = [];
  const seen = new Set<string>();
  const add = (row: CodeSpecProjectRow | CodeSpecProjectCandidate, entry: CodeSpecProjectRow | null) => {
    if (row.id === currentProjectId || seen.has(row.id)) return;
    seen.add(row.id);
    const unconfirmed = entry !== null && !entry.confirmed;
    out.push({
      id: row.id,
      label: row.name ?? row.id,
      marker: entry ? statusMarker(entry.status) : null,
      unconfirmed,
      confirmable: unconfirmed && entry?.status !== 'not-in-workspace',
    });
  };
  for (const p of data.projects) add(p, p);
  for (const c of data.candidates) add(c, null);
  return out;
}

/**
 * `5ckbmtvt` "Zapis": the list the card saves replaces the stored one whole —
 * every entry kept (an unavailable one too), in order, each `id` once, without
 * the current project's `id`.
 */
export function specProjectsForSave(list: readonly string[], currentProjectId: string): string[] {
  return [...new Set(list)].filter((id) => id !== currentProjectId);
}

/**
 * `5ckbmtvt` "Dodanie i zdjęcie": ticking appends the project at the end of the
 * list, unticking removes it. The result is already the list a save writes
 * ({@link specProjectsForSave}), so every edit of the card drops the duplicates
 * and the current project's `id` — and nothing else.
 */
export function toggleSpecProject(list: readonly string[], id: string, on: boolean, currentProjectId: string): string[] {
  const without = list.filter((x) => x !== id);
  return specProjectsForSave(on ? [...without, id] : without, currentProjectId);
}

/**
 * 2.1.95 `5ckbmtvt` "Dodanie i zdjęcie": the confirmation write that follows
 * the card's PATCH of `saved` (the list just written). `keep` — the confirmed
 * ids that stay on the list; `confirm` — the ids newly added (not entries of
 * the list read before the save). A removed entry is in neither, so its
 * consent goes.
 */
export function confirmationAfterSave(
  rows: readonly CodeSpecProjectRow[],
  saved: readonly string[],
): CodeSpecProjectsConfirmationRequest {
  const onList = new Set(saved);
  const entries = new Set(rows.map((r) => r.id));
  return {
    keep: rows.filter((r) => r.confirmed && onList.has(r.id)).map((r) => r.id),
    confirm: [...onList].filter((id) => !entries.has(id)),
  };
}

/**
 * 2.1.95 `5ckbmtvt` "Potwierdzenie": the write a row's `Confirm` sends at once —
 * `keep` the confirmed ids of the list, `confirm` this id. No card save.
 */
export function confirmationForAction(rows: readonly CodeSpecProjectRow[], id: string): CodeSpecProjectsConfirmationRequest {
  return { keep: rows.filter((r) => r.confirmed && r.id !== id).map((r) => r.id), confirm: [id] };
}

/**
 * What the element knows when the card saves, kept for its `afterSave` (which
 * gets no draft): the entries as last read and the list the draft holds. Per
 * query client, so two apps in one page never share it.
 */
const pendingSave = new WeakMap<QueryClient, { rows: CodeSpecProjectRow[]; list: string[] }>();

/**
 * The element's confirmation error, per query client: set by a failed write
 * (from `afterSave`, outside the element's render tree, or from `Confirm`),
 * cleared by a successful one.
 */
const confirmErrors = new WeakMap<QueryClient, string | null>();
const confirmErrorListeners = new Set<() => void>();

function setConfirmError(queryClient: QueryClient, message: string | null): void {
  if ((confirmErrors.get(queryClient) ?? null) === message) return;
  confirmErrors.set(queryClient, message);
  for (const l of confirmErrorListeners) l();
}

function subscribeConfirmError(listener: () => void): () => void {
  confirmErrorListeners.add(listener);
  return () => confirmErrorListeners.delete(listener);
}

/** The error lives while the element does: leaving the card clears it. */
function useConfirmError(queryClient: QueryClient): string | null {
  useEffect(() => () => setConfirmError(queryClient, null), [queryClient]);
  return useSyncExternalStore(subscribeConfirmError, () => confirmErrors.get(queryClient) ?? null);
}

/**
 * `afterSave` of "Spec projects": the PATCH already wrote `code.specProjects`;
 * now the confirmations ({@link confirmationAfterSave}). A failed write shows
 * {@link SPEC_PROJECTS_CONFIRM_ERROR} in the element and compensates nothing —
 * the list stays as saved, an added row reads back `Unconfirmed`, a removed
 * one keeps its consent in the registry. Either way the list is re-read.
 */
export async function confirmAfterSave(
  queryClient: QueryClient,
  confirm: (body: CodeSpecProjectsConfirmationRequest) => Promise<unknown> = (body) => codeSpecProjectsApi.confirm(body),
): Promise<void> {
  const pending = pendingSave.get(queryClient);
  pendingSave.delete(queryClient);
  try {
    if (pending) {
      await confirm(confirmationAfterSave(pending.rows, pending.list));
      setConfirmError(queryClient, null);
    }
  } catch {
    setConfirmError(queryClient, SPEC_PROJECTS_CONFIRM_ERROR);
  } finally {
    await queryClient.invalidateQueries({ queryKey: CODE_SPEC_PROJECTS_QUERY_KEY });
  }
}

/**
 * The checklist itself, presentational: one row per choice, ticked when the
 * draft's list holds it, the label and the status marker beside it; an
 * unconfirmed entry carries `Unconfirmed` and, unless `Not in workspace`, its
 * `Confirm` action.
 */
export function SpecProjectsChecklist({
  choices,
  selected,
  disabled,
  onToggle,
  onConfirm,
  confirming,
}: {
  choices: readonly SpecProjectChoice[];
  selected: readonly string[];
  disabled?: boolean;
  onToggle: (id: string, on: boolean) => void;
  onConfirm?: (id: string) => void;
  /** The id whose confirmation is in flight; every `Confirm` waits meanwhile. */
  confirming?: string | null;
}) {
  if (choices.length === 0) {
    return (
      <span className="text-[12px]" style={{ color: 'var(--c-subtle)' }} data-testid="spec-projects-empty">
        {SPEC_PROJECTS_EMPTY}
      </span>
    );
  }
  return (
    <div className="flex flex-col gap-1.5" data-testid="spec-projects-list">
      {choices.map((c) => (
        <div
          key={c.id}
          className="flex items-center gap-3 rounded-md px-3 py-2"
          style={{ background: 'var(--c-bg)', border: '1px solid var(--c-hair)' }}
          data-spec-project={c.id}
        >
          <label className="flex flex-1 items-center gap-3">
            <input
              type="checkbox"
              checked={selected.includes(c.id)}
              disabled={disabled}
              onChange={(e) => onToggle(c.id, e.target.checked)}
              className="h-4 w-4"
            />
            <span className="flex flex-1 items-center gap-2 text-[13px] font-medium" style={{ color: 'var(--c-ink)' }}>
              {c.label}
              {c.marker ? (
                <span
                  className="rounded px-1.5 py-0.5 text-[10.5px] font-medium uppercase tracking-wide"
                  style={{ border: '1px solid var(--c-hair)', color: '#a86a1a' }}
                  data-marker={c.marker}
                >
                  {c.marker}
                </span>
              ) : null}
              {c.unconfirmed ? (
                <span
                  className="rounded px-1.5 py-0.5 text-[10.5px] font-medium uppercase tracking-wide"
                  style={{ border: '1px solid var(--c-hair)', color: '#a86a1a' }}
                  data-unconfirmed=""
                >
                  {UNCONFIRMED_MARKER}
                </span>
              ) : null}
            </span>
          </label>
          {c.confirmable && onConfirm ? (
            <button
              type="button"
              className="rounded-md px-2 py-1 text-[11.5px] font-medium"
              style={{ border: '1px solid var(--c-hair)', color: 'var(--c-ink)', background: 'var(--c-bg)' }}
              disabled={disabled || (confirming ?? null) !== null}
              onClick={() => onConfirm(c.id)}
              data-confirm={c.id}
            >
              {confirming === c.id ? 'Confirming…' : 'Confirm'}
            </button>
          ) : null}
        </div>
      ))}
    </div>
  );
}

/**
 * The own element "Spec projects": the rows from `['code-spec-projects']`
 * (`GET /api/code-spec-projects`), ticked by the draft of `code.specProjects`.
 * The draft starts from the file's list as GET /config returns it — an
 * unavailable entry is in it and stays unless unticked.
 */
function SpecProjectsElement({ draft, decl }: ElementContext & { decl: SettingsElementDecl }) {
  const queryClient = useQueryClient();
  const { data, isError, refetch, isFetching } = useQuery({
    queryKey: CODE_SPEC_PROJECTS_QUERY_KEY,
    queryFn: () => codeSpecProjectsApi.list(),
  });
  const raw = draft.get(SPEC_PROJECTS_KEY);
  const selected = Array.isArray(raw) ? (raw as string[]) : [];
  const confirmError = useConfirmError(queryClient);
  const [confirming, setConfirming] = useState<string | null>(null);
  // The card's save confirms what it adds (`afterSave` → confirmAfterSave): the
  // entries as read and the draft's list wait where `afterSave` finds them.
  useEffect(() => {
    if (data) pendingSave.set(queryClient, { rows: data.projects, list: selected });
  });
  // One confirmation at a time: a click while one is in flight is dropped.
  const inFlight = useRef(false);
  const onConfirm = (id: string) => {
    if (!data || inFlight.current) return;
    inFlight.current = true;
    setConfirming(id);
    codeSpecProjectsApi
      .confirm(confirmationForAction(data.projects, id))
      .then(
        () => setConfirmError(queryClient, null),
        () => setConfirmError(queryClient, SPEC_PROJECTS_CONFIRM_ERROR),
      )
      .finally(async () => {
        try {
          // L5 `Stan`: a write of the confirmations invalidates `['code-spec-projects']`.
          await queryClient.invalidateQueries({ queryKey: CODE_SPEC_PROJECTS_QUERY_KEY });
        } finally {
          inFlight.current = false;
          setConfirming(null);
        }
      });
  };
  let body;
  if (data) {
    body = (
      <>
        <SpecProjectsChecklist
          choices={specProjectChoices(data, PROJECT_ID)}
          selected={selected}
          disabled={draft.saving}
          onToggle={(id, on) => draft.set(SPEC_PROJECTS_KEY, toggleSpecProject(selected, id, on, PROJECT_ID))}
          onConfirm={onConfirm}
          confirming={confirming}
        />
        {confirmError ? (
          <span className="text-[12px]" style={{ color: 'var(--c-red, #c45a3b)' }} data-testid="spec-projects-confirm-error">
            {confirmError}
          </span>
        ) : null}
      </>
    );
  } else if (isError) {
    body = (
      <div className="flex items-center gap-3" data-testid="spec-projects-error">
        <span className="text-[12px]" style={{ color: 'var(--c-red, #c45a3b)' }}>
          {SPEC_PROJECTS_READ_ERROR}
        </span>
        <button
          type="button"
          className="rounded-md px-2 py-1 text-[11.5px] font-medium"
          style={{ border: '1px solid var(--c-hair)', color: 'var(--c-ink)', background: 'var(--c-bg)' }}
          disabled={isFetching}
          onClick={() => void refetch()}
        >
          Retry
        </button>
      </div>
    );
  } else {
    body = (
      <span className="text-[12px]" style={{ color: 'var(--c-subtle)' }}>
        Loading…
      </span>
    );
  }
  return (
    <FormField label={decl.label ?? 'Spec projects'} error={draft.error(SPEC_PROJECTS_KEY)}>
      {body}
    </FormField>
  );
}

export const CODE_SPEC_PROJECTS_SETTINGS: SettingsContribution = {
  cards: [
    {
      anchor: 'spec-projects',
      title: 'Spec projects',
      description: SPEC_PROJECTS_CARD_NOTE,
      group: 'Project',
      weight: 20,
      owner: 'code-spec-projects',
      scope: 'project',
      requires: [CODE_ROOT],
    },
  ],
  elements: [
    {
      id: 'spec-projects',
      card: 'spec-projects',
      weight: 10,
      kind: 'custom',
      owner: 'code-spec-projects',
      keys: [[...SPEC_PROJECTS_KEY]],
      label: 'Spec projects',
      effectMessage: SPEC_PROJECTS_EFFECT,
      component: SpecProjectsElement,
      requires: [CODE_ROOT],
      // 2.1.95: the save writes the list (PATCH), then the confirmations; L5
      // `Stan`: both invalidate `['code-spec-projects']`.
      afterSave: ({ queryClient }) => confirmAfterSave(queryClient),
    },
  ],
};
