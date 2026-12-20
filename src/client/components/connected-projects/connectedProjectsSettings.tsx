/**
 * DEBT (2.2.18, Host UI Kit slice of M76 `aarto169`): the checklist of the
 * "Connected projects" element ({@link ConnectedProjectsChecklist}) is a list
 * with ticking — the same shape as the lists of `#spec-projects` and `#skills`.
 * The catalog has no component to replace it; catalog-trajectory candidate: a
 * selection list with ticking, built on `EntityListRow`.
 */
import { useQuery, type QueryClient } from '@tanstack/react-query';
import type { AppConfigAccess } from '../../../shared/app-config.js';
import type { ListProjectsResponse } from '../../../shared/list-projects-response.js';
import { cellModeOf, type CellAction, type CellMode } from '../../../shared/project-types.js';
import { PROJECT_ID } from '../../lib/api-core.js';
import type { ConfigPatchAccessEntry, ConfigResponse } from '../../lib/api.js';
import { WORKSPACE_PROJECTS_QUERY_KEY, workspaceProjectsApi } from '../../lib/workspace-projects-api.js';
import { FormField } from '../../host-ui-kit/form/FormField.js';
import { EntityListRow } from '../../host-ui-kit/list/EntityListRow.js';
import { EmptyState } from '../../host-ui-kit/list/EmptyState.js';
import { Badge } from '../../host-ui-kit/actions/Badge.js';
import { ActionButton } from '../../host-ui-kit/actions/ActionButton.js';
import {
  accessTargetsAllowing,
  entryTouchesPackage,
  packageEntryPatch,
} from '../code-spec-projects/codeSpecProjectsSettings.js';
import type { ElementContext, SettingsContribution, SettingsElementDecl } from '../settings/registry.js';

/**
 * 2.2.18 — what M76 (Project Type: Agent) declares on `/settings` (L17
 * `k2coadcb`, `4z1phtu4`): the `#connected-projects` card in the Project group
 * (weight 20, scope `projekt`) with one own element, "Connected projects"
 * (weight 10), whose value is the `access` package `pages:read` +
 * `entities:read` + `threads:dispatch` + `workflow-runs:dispatch`.
 *
 * The card is visible only when the project's type gives `pick` to every cell
 * of the package (`GET /api/config` → `others`) — a `spec` project has no such
 * card. Cells in mode `open` (consultations, workflow descriptions) are not
 * part of the package: they work without a connection.
 */

/** The config key the element writes; its draft is the PATCH value (changed targets only). */
export const ACCESS_KEY = ['access'] as const;

/** `k2coadcb` `Wartość`: the cells of the card's package. */
export const CONNECTED_PROJECTS_PACKAGE: readonly string[] = [
  'pages:read',
  'entities:read',
  'threads:dispatch',
  'workflow-runs:dispatch',
];

/** L17 `Teksty pomocnicze` — the card's note. */
export const CONNECTED_PROJECTS_CARD_NOTE =
  'Projects this agent reads and dispatches work to. Consultations and workflow descriptions need no connection.';

/** L17 `Elementy` — the element's effect message. */
export const CONNECTED_PROJECTS_EFFECT = "Applies to the agent's next call.";

/** `4z1phtu4` "Stany elementu" — the empty state. */
export const CONNECTED_PROJECTS_EMPTY = 'No other projects in this workspace.';

/** `4z1phtu4` "Stany elementu" — the read error (shown with `Retry`). */
export const CONNECTED_PROJECTS_READ_ERROR = 'Could not read the projects of this workspace.';

/** `4z1phtu4` "Znacznik" — the marker of an entry whose target is not in the workspace. */
export const NOT_IN_WORKSPACE = 'Not in workspace';

/**
 * `k2coadcb` `Warunek widoczności`: the type has the mode `pick` for every cell
 * of the package. A response without `others` shows no card.
 */
export function typePicksPackage(
  others: Readonly<Record<string, CellMode>> | undefined,
  pkg: readonly string[] = CONNECTED_PROJECTS_PACKAGE,
): boolean {
  if (!others) return false;
  return pkg.every((cell) => {
    const [subject, action] = cell.split(':') as [string, CellAction];
    return cellModeOf(others, subject, action) === 'pick';
  });
}

/** `4z1phtu4` "Lista": an entry carrying any cell of the package — the same rule as the `#spec-projects` card. */
export { entryTouchesPackage };

/** One row of the card's list. */
export interface ConnectedProjectChoice {
  id: string;
  /** `name`, or `id` when the project has no name. */
  label: string;
  /** `Not in workspace` for an entry whose target the workspace does not list. */
  marker: string | null;
}

/**
 * `4z1phtu4` "Lista": the projects of the workspace (in its order), then every
 * entry of a concrete target carrying any cell of the package whose target the
 * workspace does not list (in the relation's order, marked `Not in workspace`).
 * Never the current project, never the `"*"` entry; each `id` once.
 */
export function connectedProjectChoices(
  data: ListProjectsResponse,
  access: AppConfigAccess | undefined,
  currentProjectId: string,
): ConnectedProjectChoice[] {
  const out: ConnectedProjectChoice[] = [];
  const seen = new Set<string>();
  for (const p of data.projects) {
    if (p.id === currentProjectId || seen.has(p.id)) continue;
    seen.add(p.id);
    out.push({ id: p.id, label: p.name || p.id, marker: null });
  }
  for (const [target, entry] of Object.entries(access ?? {})) {
    if (target === '*' || target === currentProjectId || seen.has(target)) continue;
    if (!entryTouchesPackage(entry, CONNECTED_PROJECTS_PACKAGE)) continue;
    seen.add(target);
    out.push({ id: target, label: target, marker: NOT_IN_WORKSPACE });
  }
  return out;
}

/**
 * `4z1phtu4` "Połączenie": the concrete targets whose `allow` has every cell of
 * the package (and whose `deny` takes none away), in the relation's order.
 */
export function connectedTargets(access: AppConfigAccess | undefined): string[] {
  return accessTargetsAllowing(access, CONNECTED_PROJECTS_PACKAGE);
}

/** The PATCH value of `access`: target → its new entry, or `null` to delete it. */
export type ConnectedProjectsAccessPatch = Record<string, ConfigPatchAccessEntry | null>;

/**
 * The draft after ticking or unticking `id` (`4z1phtu4` "Dodanie i zdjęcie",
 * "Zapis"): a target whose selection is back to what the read says leaves the
 * patch; every other one carries its new entry — the full `allow` with the
 * package added (a target without an entry gets a new one, appended by the
 * server at the end of the relation) or without it, or `null` when no cell is
 * left in `allow` nor in `deny`.
 */
export function toggleConnectedProject(
  patch: ConnectedProjectsAccessPatch,
  access: AppConfigAccess | undefined,
  connected: readonly string[],
  id: string,
  on: boolean,
): ConnectedProjectsAccessPatch {
  const next: ConnectedProjectsAccessPatch = { ...patch };
  delete next[id];
  if (on !== connected.includes(id)) next[id] = packageEntryPatch(access?.[id], CONNECTED_PROJECTS_PACKAGE, on);
  return next;
}

/** Whether a row is ticked: a target in the draft is the opposite of the read. */
export function isConnectedProjectTicked(
  patch: ConnectedProjectsAccessPatch,
  connected: readonly string[],
  id: string,
): boolean {
  return id in patch ? !connected.includes(id) : connected.includes(id);
}

/**
 * `afterSave`: M76 L5 `Stan` — the card's save invalidates the project's
 * configuration, from which the card reads the relation's entries.
 */
export async function refreshAfterSave(queryClient: QueryClient): Promise<void> {
  await queryClient.invalidateQueries({ queryKey: ['config'] });
}

/** The checklist itself, presentational: one `EntityListRow` per choice. */
export function ConnectedProjectsChecklist({
  choices,
  isTicked,
  disabled,
  onToggle,
}: {
  choices: readonly ConnectedProjectChoice[];
  isTicked: (id: string) => boolean;
  disabled?: boolean;
  onToggle: (id: string, on: boolean) => void;
}) {
  if (choices.length === 0) {
    return (
      <div data-testid="connected-projects-empty">
        <EmptyState title={CONNECTED_PROJECTS_EMPTY} />
      </div>
    );
  }
  return (
    <div className="flex flex-col" data-testid="connected-projects-list">
      {choices.map((c) => (
        <div key={c.id} data-connected-project={c.id}>
          <EntityListRow
            tagLookup={EMPTY_TAGS}
            leading={
              <input
                type="checkbox"
                aria-label={c.label}
                checked={isTicked(c.id)}
                disabled={disabled}
                onChange={(e) => onToggle(c.id, e.target.checked)}
                className="h-4 w-4"
              />
            }
            trailing={
              c.marker ? (
                <span data-marker={c.marker}>
                  <Badge label={c.marker} small foreground="#a86a1a" />
                </span>
              ) : undefined
            }
          >
            <span className="text-[13px] font-medium" style={{ color: 'var(--c-ink)' }}>
              {c.label}
            </span>
          </EntityListRow>
        </div>
      ))}
    </div>
  );
}

const EMPTY_TAGS = new Map();

/**
 * The own element "Connected projects": rows from `['workspace-projects']` and
 * the relation's entries; a draft of `access` holding only the targets whose
 * selection changed. A draft that changes nothing is set back to the stored
 * relation, so the card's [Save] stays off.
 */
function ConnectedProjectsElement({ config, draft, decl }: ElementContext & { decl: SettingsElementDecl }) {
  const { data, isError, refetch, isFetching } = useQuery({
    queryKey: WORKSPACE_PROJECTS_QUERY_KEY,
    queryFn: () => workspaceProjectsApi.list(),
  });
  const access = config.access as AppConfigAccess | undefined;
  const patch: ConnectedProjectsAccessPatch = draft.isDirty(ACCESS_KEY)
    ? ((draft.get(ACCESS_KEY) as ConnectedProjectsAccessPatch | undefined) ?? {})
    : {};
  const connected = connectedTargets(access);
  let body;
  if (data) {
    body = (
      <ConnectedProjectsChecklist
        choices={connectedProjectChoices(data, access, PROJECT_ID)}
        isTicked={(id) => isConnectedProjectTicked(patch, connected, id)}
        disabled={draft.saving}
        onToggle={(id, on) => {
          const next = toggleConnectedProject(patch, access, connected, id, on);
          draft.set(ACCESS_KEY, Object.keys(next).length > 0 ? next : config.access);
        }}
      />
    );
  } else if (isError) {
    body = (
      <div className="flex items-center gap-3" data-testid="connected-projects-error">
        <span className="text-[12px]" style={{ color: 'var(--c-red, #c45a3b)' }}>
          {CONNECTED_PROJECTS_READ_ERROR}
        </span>
        <ActionButton label="Retry" disabled={isFetching} onClick={() => void refetch()} />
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
    <FormField label={decl.label ?? 'Connected projects'} error={draft.error(ACCESS_KEY)}>
      {body}
    </FormField>
  );
}

export const CONNECTED_PROJECTS_SETTINGS: SettingsContribution = {
  cards: [
    {
      anchor: 'connected-projects',
      title: 'Connected projects',
      description: CONNECTED_PROJECTS_CARD_NOTE,
      group: 'Project',
      weight: 20,
      owner: 'project-type-agent',
      scope: 'project',
      visible: (config: ConfigResponse) => typePicksPackage(config.others),
    },
  ],
  elements: [
    {
      id: 'connected-projects',
      card: 'connected-projects',
      weight: 10,
      kind: 'custom',
      owner: 'project-type-agent',
      keys: [[...ACCESS_KEY]],
      label: 'Connected projects',
      effectMessage: CONNECTED_PROJECTS_EFFECT,
      component: ConnectedProjectsElement,
      // M76 L5 `Stan`: the save invalidates the project's configuration.
      afterSave: ({ queryClient }) => refreshAfterSave(queryClient),
    },
  ],
};
