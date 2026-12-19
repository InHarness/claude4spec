import { useState } from 'react';
import { useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query';
import type { ExposedProjectRow } from '../../../shared/spec-skills.js';
import { SKILL_EXPOSURE_SWITCH } from '../../../shared/subjects.js';
import type { ProjectTypeCard } from '../../../shared/project-types.js';
import type { WritingStylesResponse } from '../../../shared/writing-styles.js';
import type { AppConfigAccess, AppConfigAccessEntry } from '../../../shared/app-config.js';
import { ApiError, PROJECT_ID } from '../../lib/api-core.js';
import type { ConfigPatchAccessEntry } from '../../lib/api.js';
import { EXPOSED_PROJECTS_QUERY_KEY, specSkillsApi } from '../../lib/spec-skills-api.js';
import { useWritingStyles } from '../../hooks/useWritingStyles.js';
import { useProjectTypes } from '../../hooks/useProjectTypes.js';
import { groupByType } from '../../lib/group-by-type.js';
import { entryAllowsCells, packageEntryPatch } from '../code-spec-projects/codeSpecProjectsSettings.js';
import { ElementField } from '../settings/controls.js';
import { EFFECT, type ElementContext, type SettingsContribution, type SettingsElementDecl } from '../settings/registry.js';

/**
 * 2.1.9 — what the spec-skills module (M52 L17 `1osy2o5r`) declares on
 * `/settings`: the `#skills` card in the Agent group — the exposure fields of a
 * project exposed as a skill of its workspace and the skill projects it uses —
 * and the element "Fork writing style locally" (weight 80, M52 `oqhvnhyf`), an
 * action outside the card's shared save.
 *
 * 2.1.77 (M52 `0ay8qh6u`, `ybbal0vf`, `1osy2o5r`): a project is a provider by
 * its type's capability `skill-exposure`, exposed from founding — there is no
 * exposure toggle and no scope choice any more (the scope follows from the
 * provider's type). The four exposure elements require `skill-exposure`: a
 * project whose type lacks it does not show them (`assembleSettings` drops
 * them); "Used skill projects" and the fork element stay in every type.
 *
 * 2.2.8 (M52 `1osy2o5r`, `qtq9iusb`; M77 `m5rt1n64`): no `Context types`
 * element — the attachment is the consumer's business. "Used skill projects"
 * writes the `access` package `skills:read`, with an `Attach in` map per
 * ticked row, instead of `skill.uses`.
 */

/**
 * The config key "Used skill projects" writes: `access`. Its draft is not the
 * relation but the PATCH value for it — only the targets whose connection or
 * map changed, each with its new entry, or `null` to delete it (M52 `qtq9iusb`
 * "Zapis").
 */
export const ACCESS_KEY = ['access'] as const;

/** M52 `1osy2o5r` `Wartość`: the card's package — one cell. */
export const SKILLS_READ = 'skills:read';
export const SKILLS_PACKAGE: readonly string[] = [SKILLS_READ];

/** The switch the exposure elements require (M52 `0ay8qh6u`). */
export const SKILL_EXPOSURE = SKILL_EXPOSURE_SWITCH;

/** Effect message of the exposure fields: they act in the CONSUMERS. */
const FOR_CONSUMERS = 'Applies from the next new conversation in projects that use it.';

/** The marker a row of "Used skill projects" carries — never blocking a save. */
export function attachmentMarker(row: Pick<ExposedProjectRow, 'status'>): 'Unavailable' | null {
  // 2.2.8 (DTO `exposed-project-row`): a row is `ok` or `unavailable` — no ambiguity.
  return row.status === 'unavailable' ? 'Unavailable' : null;
}

/**
 * `afterSave` of "Used skill projects": the save wrote `access`, so the list
 * is re-read (the rows' `uses` and statuses). 2.1.116 (M52 `qtq9iusb`): an
 * attachment needs no confirmation on the machine — the save is the only write.
 */
export async function refreshAfterSave(queryClient: QueryClient): Promise<void> {
  await queryClient.invalidateQueries({ queryKey: EXPOSED_PROJECTS_QUERY_KEY });
}

// ── the package in an `access` entry ─────────────────────────────────────────

/**
 * The connection of a row: whether the entry's `allow` has `skills:read`
 * (less `deny`), and its attachment — `null` for every value of the registry
 * (`skills:read` without a map, or mapped to `"*"`), else the mapped values.
 */
export interface SkillConnection {
  on: boolean;
  attachIn: string[] | null;
}

/** The map keys that cover `skills:read`, in the order the server reads them (`exposed-projects.ts` `mapOf`). */
const SKILLS_READ_MAP_KEYS = [SKILLS_READ, 'skills:*', '*:read', '*:*'] as const;

/** M52 `qtq9iusb` "Połączenie" and "Typy kontekstu dołączenia" — the connection one stored entry holds. */
export function skillConnectionOf(entry: AppConfigAccessEntry | null | undefined): SkillConnection {
  if (!entry || !entryAllowsCells(entry, SKILLS_PACKAGE)) return { on: false, attachIn: null };
  const allow = entry.allow;
  if (allow !== undefined && allow !== '*' && !Array.isArray(allow)) {
    for (const key of SKILLS_READ_MAP_KEYS) {
      if (!Object.prototype.hasOwnProperty.call(allow, key)) continue;
      const types = allow[key];
      return { on: true, attachIn: types === '*' || types === undefined ? null : [...types] };
    }
  }
  return { on: true, attachIn: null };
}

/**
 * An `Attach in` selection over the registry `registry`: `null` when it holds
 * every value (the default — no map), else its values in registry order.
 */
export function normalizeAttachIn(attachIn: readonly string[] | null, registry: readonly string[]): string[] | null {
  if (attachIn === null) return null;
  const chosen = new Set(attachIn);
  if (registry.every((v) => chosen.has(v))) return null;
  return registry.filter((v) => chosen.has(v));
}

function sameConnection(a: SkillConnection, b: SkillConnection, registry: readonly string[]): boolean {
  if (a.on !== b.on) return false;
  if (!a.on) return true;
  const x = normalizeAttachIn(a.attachIn, registry);
  const y = normalizeAttachIn(b.attachIn, registry);
  if (x === null || y === null) return x === y;
  return x.length === y.length && x.every((v, i) => v === y[i]);
}

/**
 * M52 `qtq9iusb` "Dodanie i zdjęcie" and "Typy kontekstu dołączenia" — the
 * PATCH value of one target that brings its stored entry to `desired`:
 *  - unticked: `skills:read` leaves `allow` with its map, every other cell
 *    stays; an entry left with no cell in `allow` nor in `deny` is `null`
 *    (the rules of `#spec-projects`, {@link packageEntryPatch});
 *  - ticked with every value: `skills:read` without a map — added to a list
 *    (a new target is appended by the server, an existing one keeps its
 *    place); in an attachment map holding other cells it is mapped to `"*"`
 *    (every value), a map holding no other cell goes back to a list;
 *  - ticked with a subset (an empty one keeps the access without attachment):
 *    the map `skills:read → [values]`. A list `allow` becomes a map, each of
 *    its other cells mapped to `"*"` (a list cell attaches in every value), and
 *    is sent whole, since an object replaces a list on PATCH; a stored map is
 *    merged per cell by the server, so only `skills:read` is sent.
 */
export function skillEntryPatch(
  stored: AppConfigAccessEntry | undefined,
  desired: SkillConnection,
  registry: readonly string[],
): ConfigPatchAccessEntry | null {
  if (!desired.on) return packageEntryPatch(stored, SKILLS_PACKAGE, false);
  const attachIn = normalizeAttachIn(desired.attachIn, registry);
  const allow = stored?.allow;
  const isMap = allow !== undefined && allow !== '*' && !Array.isArray(allow);
  if (attachIn === null) {
    if (!isMap) return packageEntryPatch(stored, SKILLS_PACKAGE, true);
    const others = Object.keys(allow).filter((c) => c !== SKILLS_READ);
    return others.length === 0 ? { allow: [SKILLS_READ] } : { allow: { [SKILLS_READ]: '*' } };
  }
  if (isMap) return { allow: { [SKILLS_READ]: attachIn } };
  if (allow === '*') return { allow: { '*:*': '*', [SKILLS_READ]: attachIn } };
  const map: Record<string, string[] | '*'> = {};
  for (const cell of allow ?? []) if (cell !== SKILLS_READ) map[cell] = '*';
  map[SKILLS_READ] = attachIn;
  return { allow: map };
}

/**
 * The stored entry after the server merges `patch` into it (M26 `hozcm4w5`):
 * `undefined` leaves it, `null` deletes it, a list or `"*"` replaces `allow`
 * whole, an attachment map merges per cell into a stored map (a `null` cell
 * is deleted) and replaces anything else.
 */
export function applyEntryPatch(
  stored: AppConfigAccessEntry | undefined,
  patch: ConfigPatchAccessEntry | null | undefined,
): AppConfigAccessEntry | undefined {
  if (patch === undefined) return stored;
  if (patch === null) return undefined;
  const out: AppConfigAccessEntry = { ...(stored ?? {}) };
  if (patch.deny !== undefined) out.deny = patch.deny;
  const allow = patch.allow;
  if (allow !== undefined) {
    if (allow === '*' || Array.isArray(allow)) {
      out.allow = allow;
    } else {
      const prev = stored?.allow;
      const map: Record<string, string[] | '*'> = prev !== undefined && prev !== '*' && !Array.isArray(prev) ? { ...prev } : {};
      for (const [cell, types] of Object.entries(allow)) {
        if (types === null) delete map[cell];
        else map[cell] = types;
      }
      out.allow = map;
    }
  }
  return out;
}

/** The PATCH value of `access`: target → its new entry, or `null` to delete it. */
export type SkillsAccessPatch = Record<string, ConfigPatchAccessEntry | null>;

/** The connection of `id` the card shows: the stored entry with the draft's patch applied. */
export function draftConnection(
  patch: SkillsAccessPatch,
  access: AppConfigAccess | undefined,
  id: string,
): SkillConnection {
  return skillConnectionOf(applyEntryPatch(access?.[id], id in patch ? patch[id] : undefined));
}

/**
 * The draft after setting the connection of `id` to `desired`: a target back
 * to its stored connection leaves the patch, every other one carries its new
 * entry. Only targets whose connection or map changed are ever written.
 *
 * A change no entry patch can reach — unticking a row whose `skills:read`
 * comes from a wildcard cell (`"*"`, `*:read`, `skills:*`, …), which the card
 * does not rewrite — leaves the patch as it was.
 */
export function setSkillConnection(
  patch: SkillsAccessPatch,
  access: AppConfigAccess | undefined,
  id: string,
  desired: SkillConnection,
  registry: readonly string[],
): SkillsAccessPatch {
  const stored = access?.[id];
  const next: SkillsAccessPatch = { ...patch };
  delete next[id];
  if (sameConnection(skillConnectionOf(stored), desired, registry)) return next;
  const entryPatch = skillEntryPatch(stored, desired, registry);
  if (!sameConnection(skillConnectionOf(applyEntryPatch(stored, entryPatch)), desired, registry)) return patch;
  next[id] = entryPatch;
  return next;
}

/**
 * Whether `skills:read` of `entry` comes only from a wildcard cell: the row is
 * ticked, but unticking it cannot remove the connection without editing that
 * cell, so the card shows its checkbox disabled.
 */
export function connectionFromWildcard(entry: AppConfigAccessEntry | null | undefined): boolean {
  if (!entry || !skillConnectionOf(entry).on) return false;
  const off = packageEntryPatch(entry, SKILLS_PACKAGE, false);
  return skillConnectionOf(applyEntryPatch(entry, off)).on;
}

/**
 * Whether the `deny` list of `entry` covers `skills:read` (`skills:read`,
 * `skills:*`, `*:read`, …): the row is unticked, and ticking it cannot connect
 * the project without editing that deny cell, so the card shows its checkbox
 * disabled.
 */
export function connectionDeniedBy(entry: AppConfigAccessEntry | null | undefined): boolean {
  if (!entry || skillConnectionOf(entry).on) return false;
  const on = packageEntryPatch(entry, SKILLS_PACKAGE, true);
  return !skillConnectionOf(applyEntryPatch(entry, on)).on;
}

/**
 * Ticking or unticking the row of `id`. A row ticked anew gets the default —
 * every value of the registry; ticking back a target connected in the file
 * restores its stored map.
 */
export function toggleSkillProject(
  patch: SkillsAccessPatch,
  access: AppConfigAccess | undefined,
  id: string,
  on: boolean,
  registry: readonly string[],
): SkillsAccessPatch {
  const stored = skillConnectionOf(access?.[id]);
  const desired: SkillConnection = !on ? { on: false, attachIn: null } : stored.on ? stored : { on: true, attachIn: null };
  return setSkillConnection(patch, access, id, desired, registry);
}

/** A new `Attach in` selection of the ticked row of `id`. */
export function attachSkillProject(
  patch: SkillsAccessPatch,
  access: AppConfigAccess | undefined,
  id: string,
  values: readonly string[],
  registry: readonly string[],
): SkillsAccessPatch {
  return setSkillConnection(patch, access, id, { on: true, attachIn: [...values] }, registry);
}

/**
 * The list itself, presentational: one row per project from
 * `GET /api/spec-skills/exposed-projects` (keyed by `projectId`), ticked when
 * `connectionOf` says so; a ticked row has the `Attach in` multiselect over
 * the registry values `contextTypes`. The current project never has a row.
 *
 * 2.1.86 (M52): the rows are grouped by the provider's project type
 * ({@link groupByType} on `row.projectType`) — the order and the headers from
 * `types` (`GET /api/workspace/project-types`), no empty group; the rows with
 * no type (unavailable entries) come last, after every group, with no header.
 * Without `types` the list is flat.
 */
export function UsedSkillProjectsList({
  rows,
  types,
  contextTypes,
  connectionOf,
  wildcardOf,
  deniedOf,
  disabled,
  onToggle,
  onAttach,
}: {
  rows: readonly ExposedProjectRow[];
  /** The type registry list, in its order; absent → no grouping. */
  types?: readonly ProjectTypeCard[];
  /** The values of the project's context-type registry — the options of `Attach in`. */
  contextTypes: readonly string[];
  connectionOf: (projectId: string) => SkillConnection;
  /** Whether the row's connection comes from a wildcard cell — its checkbox cannot untick it. */
  wildcardOf?: (projectId: string) => boolean;
  /** Whether the row's `skills:read` is denied by the entry's deny list — its checkbox cannot tick it. */
  deniedOf?: (projectId: string) => boolean;
  disabled?: boolean;
  onToggle: (projectId: string, on: boolean) => void;
  onAttach: (projectId: string, values: string[]) => void;
}) {
  if (rows.length === 0) {
    return (
      <span className="text-[12px]" style={{ color: 'var(--c-subtle)' }}>
        No project of this workspace is exposed as a skill.
      </span>
    );
  }
  const renderRow = (row: ExposedProjectRow) => {
    const marker = attachmentMarker(row);
    const conn = connectionOf(row.projectId);
    const wildcard = conn.on && (wildcardOf?.(row.projectId) ?? false);
    const denied = !conn.on && (deniedOf?.(row.projectId) ?? false);
    const selected = new Set(conn.attachIn ?? contextTypes);
    return (
      <div
        key={row.projectId}
        className="flex flex-col gap-1.5 rounded-md px-3 py-2"
        style={{ background: 'var(--c-bg)', border: '1px solid var(--c-hair)' }}
        data-skill-name={row.name}
        data-project-id={row.projectId}
      >
        <label className="flex items-start gap-3">
          <input
            type="checkbox"
            checked={conn.on}
            disabled={disabled || wildcard || denied}
            onChange={(e) => onToggle(row.projectId, e.target.checked)}
            className="mt-0.5 h-4 w-4"
            data-use-project={row.projectId}
          />
          <span className="flex-1">
            <span className="flex items-center gap-2 text-[13px] font-medium" style={{ color: 'var(--c-ink)' }}>
              {row.name}
              {marker ? (
                <span
                  className="rounded px-1.5 py-0.5 text-[10.5px] font-medium uppercase tracking-wide"
                  style={{ border: '1px solid var(--c-hair)', color: '#a86a1a' }}
                  data-marker={marker}
                >
                  {marker}
                </span>
              ) : null}
            </span>
            {row.description ? (
              <span className="block text-[11.5px] mt-0.5" style={{ color: 'var(--c-subtle)' }}>
                {row.description}
              </span>
            ) : null}
            {wildcard ? (
              <span className="block text-[11.5px] mt-0.5" style={{ color: 'var(--c-subtle)' }} data-wildcard-hint={row.projectId}>
                Connected by a wildcard cell of the access entry; remove it by editing that cell.
              </span>
            ) : null}
            {denied ? (
              <span className="block text-[11.5px] mt-0.5" style={{ color: 'var(--c-subtle)' }} data-deny-hint={row.projectId}>
                Denied by the deny list of the access entry; remove skills:read from deny to connect.
              </span>
            ) : null}
          </span>
        </label>
        {conn.on ? (
          <div className="ml-7 flex flex-col gap-1" data-attach-in={row.projectId}>
            <span className="text-[11px] font-medium" style={{ color: 'var(--c-subtle)' }}>
              Attach in
            </span>
            <div className="flex flex-wrap gap-x-3 gap-y-1">
              {contextTypes.map((value) => (
                <label key={value} className="flex items-center gap-1.5 text-[12px]" style={{ color: 'var(--c-ink)' }}>
                  <input
                    type="checkbox"
                    checked={selected.has(value)}
                    disabled={disabled}
                    onChange={(e) => {
                      const next = new Set(selected);
                      if (e.target.checked) next.add(value);
                      else next.delete(value);
                      onAttach(
                        row.projectId,
                        contextTypes.filter((v) => next.has(v)),
                      );
                    }}
                    className="h-3.5 w-3.5"
                    data-attach-value={value}
                  />
                  {value}
                </label>
              ))}
            </div>
          </div>
        ) : null}
      </div>
    );
  };
  if (!types) {
    return (
      <div className="flex flex-col gap-1.5" data-testid="used-skill-projects">
        {rows.map(renderRow)}
      </div>
    );
  }
  // A row of a type the registry does not know cannot be `ok` (such a provider
  // never activates); should one come, it stays with the untyped rows.
  const g = groupByType(rows, (r) => r.projectType, types);
  const tail = [...g.unknown.flatMap((u) => u.items), ...g.untyped];
  return (
    <div className="flex flex-col gap-1.5" data-testid="used-skill-projects">
      {g.known.map((group) => (
        <div key={group.slug} className="flex flex-col gap-1.5" data-project-type-group={group.slug}>
          <div
            data-testid="project-type-group-header"
            className="pt-1 text-[10.5px] font-medium uppercase tracking-wide"
            style={{ color: 'var(--c-subtle)' }}
          >
            {group.name}
          </div>
          {group.items.map(renderRow)}
        </div>
      ))}
      {tail.length > 0 ? (
        <div className="flex flex-col gap-1.5" data-untyped-rows="">
          {tail.map(renderRow)}
        </div>
      ) : null}
    </div>
  );
}

/**
 * The custom element "Used skill projects": the list, wired to the card's draft
 * of `access` — only the targets whose connection or map changed. A draft that
 * changes nothing is dropped (set back to the stored relation), so the card's
 * [Save] stays off. 2.1.116 (M52 `qtq9iusb`): no confirmation marker and no
 * confirmation action — a ticked row works once the card is saved.
 */
function UsedSkillProjectsElement({ config, draft, decl }: ElementContext & { decl: SettingsElementDecl }) {
  const { data: rows } = useQuery({ queryKey: EXPOSED_PROJECTS_QUERY_KEY, queryFn: () => specSkillsApi.exposedProjects() });
  // 2.1.86: the type list orders and names the groups; unreadable → a flat list.
  const { data: types, isError: typesFailed } = useProjectTypes();
  const access = config.access as AppConfigAccess | undefined;
  const registry = config.contextTypes ?? [];
  const patch: SkillsAccessPatch = draft.isDirty(ACCESS_KEY)
    ? ((draft.get(ACCESS_KEY) as SkillsAccessPatch | undefined) ?? {})
    : {};
  const write = (next: SkillsAccessPatch) => draft.set(ACCESS_KEY, Object.keys(next).length > 0 ? next : config.access);
  return (
    <ElementField label={decl.label} help={decl.help} error={draft.error(ACCESS_KEY)} asLabel={false}>
      {rows === undefined || (types === undefined && !typesFailed) ? (
        <span className="text-[12px]" style={{ color: 'var(--c-subtle)' }}>
          Loading…
        </span>
      ) : (
        <UsedSkillProjectsList
          rows={rows.filter((r) => r.projectId !== PROJECT_ID)}
          types={types}
          contextTypes={registry}
          connectionOf={(id) => draftConnection(patch, access, id)}
          wildcardOf={(id) => connectionFromWildcard(applyEntryPatch(access?.[id], id in patch ? patch[id] : undefined))}
          deniedOf={(id) => connectionDeniedBy(applyEntryPatch(access?.[id], id in patch ? patch[id] : undefined))}
          disabled={draft.saving}
          onToggle={(id, on) => write(toggleSkillProject(patch, access, id, on, registry))}
          onAttach={(id, values) => write(attachSkillProject(patch, access, id, values, registry))}
        />
      )}
    </ElementField>
  );
}

/** Inline messages of "Fork writing style locally" (M52 `oqhvnhyf`). */
export const FORK_DONE_MESSAGE = "Copied to the project's skills. The local copy now takes precedence over the plugin.";
export const FORK_CONFLICT_MESSAGE = 'A skill with this name already exists in this project.';

/**
 * Visibility of "Fork writing style locally": the slug of the active writing
 * style when its winning entry comes from a plugin (so it is not shadowed by a
 * package of another source), otherwise `null` — the element is hidden.
 */
export function forkableWritingStyle(styles: WritingStylesResponse | undefined): string | null {
  if (!styles?.active) return null;
  const active = styles.available.find((s) => s.slug === styles.active);
  return active?.source === 'plugin' ? active.slug : null;
}

/** Ready → in progress → done, or a refusal (the conflict has its own message). */
export type ForkState = { kind: 'ready' } | { kind: 'pending' } | { kind: 'done' } | { kind: 'failed'; message: string };

/** The refusal of a fork, in the words the card shows inline. */
export function forkFailureMessage(err: unknown): string {
  if (err instanceof ApiError && err.code === 'SKILL_ALREADY_EXISTS') return FORK_CONFLICT_MESSAGE;
  return err instanceof Error ? err.message : String(err);
}

/**
 * The element, presentational: one button, blocked while the fork runs, and the
 * inline result under it. No dialog, no toast.
 */
export function ForkWritingStyleControl({ state, onFork }: { state: ForkState; onFork: () => void }) {
  return (
    <div className="flex flex-col gap-1.5" data-testid="fork-writing-style">
      <div>
        <button
          type="button"
          className="rounded-md px-3 py-1.5 text-[12.5px] font-medium"
          style={{ border: '1px solid var(--c-hair)', color: 'var(--c-ink)', background: 'var(--c-bg)' }}
          disabled={state.kind === 'pending'}
          onClick={onFork}
        >
          Fork writing style locally
        </button>
      </div>
      {state.kind === 'done' ? (
        <span className="text-[12px]" style={{ color: 'var(--c-muted)' }} data-fork-result="done">
          {FORK_DONE_MESSAGE}
        </span>
      ) : null}
      {state.kind === 'failed' ? (
        <span className="text-[12px]" style={{ color: '#a8321a' }} data-fork-result="failed">
          {state.message}
        </span>
      ) : null}
    </div>
  );
}

/**
 * "Fork writing style locally" (weight 80): calls `POST /api/spec-skills/style-forks`
 * with the active style's slug. Shown only while the active style comes from a
 * plugin — a condition on a query, so it lives here rather than in `visible` —
 * and kept after a fork so its result stays readable. `config.writingStyle` is
 * not touched; the writing-styles list is refetched (the active style now comes
 * from the project's skills root), and the new package's accordion arrives with
 * the sidebar's own `sidebar:accordions-changed`.
 */
function ForkWritingStyleElement(_props: ElementContext & { decl: SettingsElementDecl }) {
  const { data: styles } = useWritingStyles();
  const queryClient = useQueryClient();
  const [state, setState] = useState<ForkState>({ kind: 'ready' });
  const [slug, setSlug] = useState<string | null>(null);
  const forkable = forkableWritingStyle(styles);
  const target = slug ?? forkable;
  if (target === null || (forkable === null && state.kind === 'ready')) return null;
  const onFork = () => {
    setSlug(target);
    setState({ kind: 'pending' });
    specSkillsApi.forkWritingStyle(target).then(
      () => {
        setState({ kind: 'done' });
        void queryClient.invalidateQueries({ queryKey: ['writing-styles'] });
      },
      (err: unknown) => setState({ kind: 'failed', message: forkFailureMessage(err) }),
    );
  };
  return (
    // The button carries the element's name; the field adds no second label.
    <ElementField asLabel={false}>
      <ForkWritingStyleControl state={state} onFork={onFork} />
    </ElementField>
  );
}

export const SPEC_SKILLS_SETTINGS: SettingsContribution = {
  cards: [
    {
      anchor: 'skills',
      title: 'Skills',
      group: 'Agent',
      weight: 20,
      owner: 'spec-skills',
      scope: 'project',
    },
  ],
  elements: [
    {
      id: 'skill-name',
      card: 'skills',
      weight: 20,
      kind: 'text',
      owner: 'spec-skills',
      configKey: ['skill', 'name'],
      label: 'Skill name',
      tooltip: 'The name under which projects in this workspace see this project as a skill.',
      emptyAsNull: true,
      effectMessage: FOR_CONSUMERS,
      requires: [SKILL_EXPOSURE],
    },
    {
      id: 'skill-description',
      card: 'skills',
      weight: 30,
      kind: 'textarea',
      owner: 'spec-skills',
      configKey: ['skill', 'description'],
      label: 'Skill description',
      emptyAsNull: true,
      effectMessage: FOR_CONSUMERS,
      requires: [SKILL_EXPOSURE],
    },
    {
      id: 'skill-entry',
      card: 'skills',
      weight: 40,
      kind: 'text',
      owner: 'spec-skills',
      configKey: ['skill', 'entry'],
      label: 'Entry page',
      placeholder: 'index.md',
      emptyAsNull: true,
      help: 'Projects that use this one read it live and read-only.',
      effectMessage: 'Applies to the next read.',
      requires: [SKILL_EXPOSURE],
    },
    {
      id: 'used-skill-projects',
      card: 'skills',
      weight: 70,
      kind: 'custom',
      owner: 'spec-skills',
      keys: [[...ACCESS_KEY]],
      label: 'Used skill projects',
      effectMessage: EFFECT.newThread,
      component: UsedSkillProjectsElement,
      afterSave: ({ queryClient }) => refreshAfterSave(queryClient),
    },
    {
      id: 'fork-writing-style',
      card: 'skills',
      weight: 80,
      kind: 'custom',
      owner: 'spec-skills',
      label: 'Fork writing style locally',
      component: ForkWritingStyleElement,
    },
  ],
};
