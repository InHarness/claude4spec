/**
 * DEBT (2.1.93, Host UI Kit slice of M64 `hj1y7f5g`): the checklist of the
 * "Spec projects" element ({@link SpecProjectsChecklist}) renders its own rows —
 * a checkbox, the label and a status marker per workspace project. It fails
 * locality condition (2): the list of workspace projects with ticking and a
 * status marker is universal (the "Used skill projects" list of M52 has the
 * same shape). The catalog has no component to replace it; catalog-trajectory
 * candidate: a selection list with ticking, built on `EntityListRow`.
 */
import { useQuery, type QueryClient } from '@tanstack/react-query';
import type {
  CodeSpecProjectCandidate,
  CodeSpecProjectRow,
  CodeSpecProjectStatus,
  CodeSpecProjectsResponse,
} from '../../../shared/code-spec-projects.js';
import type { AppConfigAccess, AppConfigAccessEntry } from '../../../shared/app-config.js';
import { PROJECT_ID } from '../../lib/api-core.js';
import type { ConfigPatchAccessEntry } from '../../lib/api.js';
import { CODE_SPEC_PROJECTS_QUERY_KEY, codeSpecProjectsApi } from '../../lib/code-spec-projects-api.js';
import { FormField } from '../../host-ui-kit/form/FormField.js';
import type { ElementContext, SettingsContribution, SettingsElementDecl } from '../settings/registry.js';

/**
 * 2.2.8 — what M64 (Code Spec Projects) declares on `/settings`
 * (L17 `sgayj9tv`, `5ckbmtvt`): the `#spec-projects` card in the Project group
 * (weight 20, scope `projekt`) with one own element, "Spec projects" (weight 10),
 * whose value is the `access` package `releases:read` + `patches:write`
 * (M77 `m5rt1n64`: the key has no control of its own — card elements write
 * packages of cells into its entries).
 *
 * The module requires the subject `sources` (L19 `Moduł wymaga`), and every
 * layer section inherits it: the card and its element carry it as `requires`,
 * so a project without `sources` has neither the card nor its `#spec-projects` anchor
 * (`assembleSettings` skips the row).
 */

/** M64 `Moduł wymaga` (L19): the subject the card and its element inherit (2.2.8: `sources`). */
export const CODE_ROOT = 'sources';

/**
 * The config key the element writes: `access`. Its draft is not the relation
 * but the PATCH value for it — only the targets whose selection changed, each
 * with its full `allow`, or `null` to delete the entry (M64 `5ckbmtvt` "Zapis").
 */
export const ACCESS_KEY = ['access'] as const;

/** M64 `sgayj9tv` `Wartość`: the cells of the card's package (M64 `88s95dfu`). */
export const SPEC_PROJECTS_PACKAGE: readonly string[] = ['releases:read', 'patches:write'];

/** L17 `Teksty pomocnicze` — the card's note. */
export const SPEC_PROJECTS_CARD_NOTE = 'Spec projects whose releases this code project implements.';

/** L17 `Elementy` — the element's effect message. */
export const SPEC_PROJECTS_EFFECT = 'Applies to the next read.';

/** `5ckbmtvt` "Stany elementu" — the empty state. */
export const SPEC_PROJECTS_EMPTY = 'No spec projects in this workspace.';

/** `5ckbmtvt` "Stany elementu" — the read error (shown with `Retry`). */
export const SPEC_PROJECTS_READ_ERROR = 'Could not read the spec projects.';

/**
 * `5ckbmtvt` "Znaczniki": the marker of an entry whose status is not `ready`.
 * A marker never blocks the card's save.
 */
const MARKERS: Record<Exclude<CodeSpecProjectStatus, 'ready'>, string> = {
  'not-in-workspace': 'Not in workspace',
  // 2.1.121 (M64 `5ckbmtvt`): `No releases` replaces `No briefs`.
  'no-releases': 'No releases',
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
}

/**
 * The rows the card offers: the entries (`projects`, append order) then the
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
    out.push({
      id: row.id,
      label: row.name ?? row.id,
      marker: entry ? statusMarker(entry.status) : null,
    });
  };
  for (const p of data.projects) add(p, p);
  for (const c of data.candidates) add(c, null);
  return out;
}

// ── the package in an `access` entry ─────────────────────────────────────────

/** The cells an `allow` names — a list as is, the keys of the attachment map, `"*"` as every cell. */
function allowCells(allow: AppConfigAccessEntry['allow']): string[] {
  if (allow === undefined) return [];
  if (allow === '*') return ['*:*'];
  return Array.isArray(allow) ? allow : Object.keys(allow);
}

/** `true` when one of `cells` names `cell` itself or by a wildcard (`subject:*`, `*:action`, `*:*`). */
function covers(cells: readonly string[], cell: string): boolean {
  const [subject, action] = cell.split(':');
  return cells.some((c) => {
    const [s, a] = c.split(':');
    return (s === '*' || s === subject) && (a === '*' || a === action);
  });
}

/** 2.2.8: `true` when the entry's `allow` has every one of `cells` and its `deny` takes none of them away. */
export function entryAllowsCells(entry: AppConfigAccessEntry | null | undefined, cells: readonly string[]): boolean {
  if (!entry) return false;
  const allow = allowCells(entry.allow);
  const deny = entry.deny ?? [];
  return cells.every((cell) => covers(allow, cell) && !covers(deny, cell));
}

/**
 * 2.2.18 (M76 `4z1phtu4` "Lista"): `true` when the entry carries any one of
 * `cells`, in `allow` or in `deny` (itself or by a wildcard).
 */
export function entryTouchesPackage(entry: AppConfigAccessEntry | null | undefined, cells: readonly string[]): boolean {
  if (!entry) return false;
  const allow = allowCells(entry.allow);
  const deny = entry.deny ?? [];
  return cells.some((cell) => covers(allow, cell) || covers(deny, cell));
}

/**
 * M64 `5ckbmtvt` "Połączenie": an entry connects its target when its `allow`
 * has every cell of the package and its `deny` takes none of them away.
 */
export function entryHasSpecProjectsPackage(entry: AppConfigAccessEntry | null | undefined): boolean {
  return entryAllowsCells(entry, SPEC_PROJECTS_PACKAGE);
}

/**
 * 2.2.8: the concrete targets of `access` whose entry allows every cell of
 * `cells` (less `deny`), in the relation's append order — never the `"*"`
 * entry. M22 `stegqpdx` reads it with `releases:read` alone.
 */
export function accessTargetsAllowing(access: AppConfigAccess | undefined, cells: readonly string[]): string[] {
  return Object.entries(access ?? {})
    .filter(([target, entry]) => target !== '*' && entryAllowsCells(entry, cells))
    .map(([target]) => target);
}

/**
 * The concrete targets of `access` whose entry holds the whole package, in the
 * relation's append order — never the `"*"` entry (M64 `88s95dfu`).
 */
export function connectedSpecProjects(access: AppConfigAccess | undefined): string[] {
  return accessTargetsAllowing(access, SPEC_PROJECTS_PACKAGE);
}

/** `allow` with the package cells added: a list gets the missing ones at its end, the attachment map gets them without context types. */
function allowWithPackage(
  allow: AppConfigAccessEntry['allow'],
  pkg: readonly string[],
): NonNullable<AppConfigAccessEntry['allow']> {
  if (allow === '*') return '*';
  if (allow === undefined || Array.isArray(allow)) {
    const list = allow ?? [];
    return [...list, ...pkg.filter((c) => !list.includes(c))];
  }
  const map: Record<string, string[] | '*'> = { ...allow };
  for (const cell of pkg) if (!(cell in map)) map[cell] = [];
  return map;
}

/** `allow` without the package cells; every other cell stays, with its context types. */
function allowWithoutPackage(
  allow: AppConfigAccessEntry['allow'],
  pkg: readonly string[],
): NonNullable<AppConfigAccessEntry['allow']> {
  // `"*"` names no cell to take away — it stays as stored.
  if (allow === '*') return '*';
  if (allow === undefined || Array.isArray(allow)) return (allow ?? []).filter((c) => !pkg.includes(c));
  const map: Record<string, string[] | '*'> = {};
  for (const [cell, types] of Object.entries(allow)) if (!pkg.includes(cell)) map[cell] = types;
  return map;
}

/** `true` when an `allow` names no cell. */
function isEmptyAllow(allow: NonNullable<AppConfigAccessEntry['allow']>): boolean {
  return allow !== '*' && (Array.isArray(allow) ? allow.length === 0 : Object.keys(allow).length === 0);
}

/** The PATCH value of `access`: target → its new entry, or `null` to delete it. */
export type SpecProjectsAccessPatch = Record<string, ConfigPatchAccessEntry | null>;

/**
 * `5ckbmtvt` "Dodanie i zdjęcie" — the stored entry of a target after ticking
 * (`on`) or unticking its row, as the PATCH value of that target:
 *  - ticking adds the package cells to `allow` (a target without an entry gets
 *    a new one, which the server appends at the end of the relation; a target
 *    with an entry keeps its place);
 *  - unticking takes the package cells out of `allow` and keeps every other
 *    cell with its context types;
 *  - an entry left with no cell in `allow` nor in `deny` is deleted (`null`).
 * A list `allow` is sent full, since arrays replace whole on PATCH. An
 * attachment map merges deeply on the server (`mergeConfigPatch`, JSON Merge
 * Patch), so a map that loses the package cells sends those keys as `null` —
 * the server deletes them and keeps every other cell with its context types.
 */
export function specProjectEntryPatch(
  stored: AppConfigAccessEntry | undefined,
  on: boolean,
): ConfigPatchAccessEntry | null {
  return packageEntryPatch(stored, SPEC_PROJECTS_PACKAGE, on);
}

/**
 * 2.2.8: {@link specProjectEntryPatch} for any card package `pkg` — the same
 * rules of "Dodanie i zdjęcie" (M64 `5ckbmtvt`, M52 `qtq9iusb`): ticking adds
 * the cells (an attachment map gets them without context types), unticking
 * takes them out with their context types and keeps every other cell, an entry
 * left with no cell in `allow` nor in `deny` is deleted (`null`).
 */
export function packageEntryPatch(
  stored: AppConfigAccessEntry | undefined,
  pkg: readonly string[],
  on: boolean,
): ConfigPatchAccessEntry | null {
  const allow = on ? allowWithPackage(stored?.allow, pkg) : allowWithoutPackage(stored?.allow, pkg);
  if (isEmptyAllow(allow) && (stored?.deny ?? []).length === 0) return null;
  const storedAllow = stored?.allow;
  if (!on && storedAllow !== undefined && storedAllow !== '*' && !Array.isArray(storedAllow)) {
    const removal: Record<string, null> = {};
    for (const cell of pkg) if (cell in storedAllow) removal[cell] = null;
    return { allow: removal };
  }
  return { allow };
}

/**
 * The draft after ticking or unticking `id`: a target whose selection is back
 * to what the read says (`connected`) leaves the patch, every other one carries
 * its new entry. Only targets whose selection changed are ever written.
 */
export function toggleSpecProject(
  patch: SpecProjectsAccessPatch,
  access: AppConfigAccess | undefined,
  connected: readonly string[],
  id: string,
  on: boolean,
): SpecProjectsAccessPatch {
  const next: SpecProjectsAccessPatch = { ...patch };
  delete next[id];
  if (on !== connected.includes(id)) next[id] = specProjectEntryPatch(access?.[id], on);
  return next;
}

/**
 * Whether a row is ticked: the draft holds only targets whose selection
 * changed, so a target in it is the opposite of the read.
 */
export function isSpecProjectTicked(patch: SpecProjectsAccessPatch, connected: readonly string[], id: string): boolean {
  return id in patch ? !connected.includes(id) : connected.includes(id);
}

/**
 * `afterSave` of "Spec projects": the PATCH already wrote the `access` entries;
 * L5 `Stan` — the card's save invalidates `['code-spec-projects']`, so the list
 * is re-read. 2.1.116 (M64 `5ckbmtvt`): a spec project needs no confirmation
 * on the machine — the save is the only write.
 */
export async function refreshAfterSave(queryClient: QueryClient): Promise<void> {
  await queryClient.invalidateQueries({ queryKey: CODE_SPEC_PROJECTS_QUERY_KEY });
}

/**
 * The checklist itself, presentational: one row per choice, ticked when
 * `isTicked` says so, the label and the status marker beside it.
 */
export function SpecProjectsChecklist({
  choices,
  isTicked,
  disabled,
  onToggle,
}: {
  choices: readonly SpecProjectChoice[];
  isTicked: (id: string) => boolean;
  disabled?: boolean;
  onToggle: (id: string, on: boolean) => void;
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
              checked={isTicked(c.id)}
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
            </span>
          </label>
        </div>
      ))}
    </div>
  );
}

/**
 * The own element "Spec projects": the rows from `['code-spec-projects']`
 * (`GET /api/code-spec-projects`) — the connected targets ticked, the
 * candidates not — and a draft of `access` holding only the targets whose
 * selection changed. A draft that changes nothing is dropped (set back to the
 * stored relation), so the card's [Save] stays off.
 */
function SpecProjectsElement({ config, draft, decl }: ElementContext & { decl: SettingsElementDecl }) {
  const { data, isError, refetch, isFetching } = useQuery({
    queryKey: CODE_SPEC_PROJECTS_QUERY_KEY,
    queryFn: () => codeSpecProjectsApi.list(),
  });
  const access = config.access as AppConfigAccess | undefined;
  const patch: SpecProjectsAccessPatch = draft.isDirty(ACCESS_KEY)
    ? ((draft.get(ACCESS_KEY) as SpecProjectsAccessPatch | undefined) ?? {})
    : {};
  let body;
  if (data) {
    const connected = data.projects.map((p) => p.id);
    body = (
      <SpecProjectsChecklist
        choices={specProjectChoices(data, PROJECT_ID)}
        isTicked={(id) => isSpecProjectTicked(patch, connected, id)}
        disabled={draft.saving}
        onToggle={(id, on) => {
          const next = toggleSpecProject(patch, access, connected, id, on);
          draft.set(ACCESS_KEY, Object.keys(next).length > 0 ? next : config.access);
        }}
      />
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
    <FormField label={decl.label ?? 'Spec projects'} error={draft.error(ACCESS_KEY)}>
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
      keys: [[...ACCESS_KEY]],
      label: 'Spec projects',
      effectMessage: SPEC_PROJECTS_EFFECT,
      component: SpecProjectsElement,
      requires: [CODE_ROOT],
      // L5 `Stan`: the save (PATCH of the `access` entries) invalidates `['code-spec-projects']`.
      afterSave: ({ queryClient }) => refreshAfterSave(queryClient),
    },
  ],
};
