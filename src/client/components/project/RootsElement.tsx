import { useEffect, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { useRenameRoot } from '../../hooks/useConfig.js';
import { ApiError } from '../../lib/api.js';
import { toast } from '../../ui/events.js';
import type { Root } from '../../../shared/types.js';
import { admittedUserRootKinds, isSystemRootId, type UserRootKind } from '../../../shared/root-kinds.js';
import { hasSourcesSubject } from '../../lib/capabilities.js';
import { ElementField, Feedback, PathControl, inputStyle } from '../settings/controls.js';
import type { ElementContext, SettingsElementDecl } from '../settings/registry.js';
import { FIXED_TARGETS, isPathSafeRelative, rootsOverlap } from './dirOverlap.js';

const ROOTS = ['roots'] as const;

/** label → root id: lowercase, non-alphanumerics collapsed to '-', trimmed. */
export function slugify(s: string): string {
  return s
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

/**
 * Why a root's `dir` is refused before saving, or `null`: path safety, and a
 * namespace overlap (2.1.8) with another root, the fixed directory of any kind
 * with source `code` (2.2.20: every kind of the enum, `workflow` included, also
 * when the project lacks its subject — M01 `m01rootsval` pt 3) or the plugin dir.
 * A root at `.` passes: its namespace never reaches `.claude4spec/`.
 */
function dirError(root: Root, roots: Root[]): string | null {
  if (!isPathSafeRelative(root.dir)) return 'Must be a relative path inside the project.';
  for (const other of roots) {
    if (other !== root && isPathSafeRelative(other.dir) && rootsOverlap(root.dir, other.dir)) {
      return `Overlaps the root '${other.id}'.`;
    }
  }
  for (const t of FIXED_TARGETS) {
    if (rootsOverlap(root.dir, t.dir)) return `Overlaps ${t.label}.`;
  }
  return null;
}

/**
 * 2.2.8 (M01 `m26stsec`, `nai0sy86`, `m01rootsval` pt 8, 5) — the entry a new
 * row adds: its `kind` is a user-root kind of the project's subjects — `pages`
 * when the project has the subject `pages`, otherwise `sources` (the subject
 * `sources`; the element itself exists only with the switch `multi-root`,
 * M01 `9t587fj1`). A kind chosen in the form wins when the project admits it.
 * Only a `pages` entry carries `builtin` (`false` for an added root); a
 * `sources` entry is `{ id, name, dir, kind }` and nothing else.
 */
export function newRootEntry(
  id: string,
  name: string,
  dir: string,
  capabilities: readonly string[] | undefined,
  chosenKind?: UserRootKind,
): Root {
  const admitted = admittedUserRootKindsOf(capabilities);
  const kind =
    chosenKind && admitted.includes(chosenKind)
      ? chosenKind
      : admitted.includes('pages')
        ? 'pages'
        : (admitted[0] ?? 'pages');
  return kind === 'pages' ? { id, name, dir, kind, builtin: false } : { id, name, dir, kind };
}

/**
 * The user-root kinds of the project's subjects (M01 `m01rootsval` pt 8): the
 * kind `pages` with the subject `pages`, the kind `sources` with the subject
 * `sources`; capabilities absent (config not read yet) = every kind.
 */
export function admittedUserRootKindsOf(capabilities: readonly string[] | undefined): UserRootKind[] {
  return admittedUserRootKinds(capabilities ? new Set(capabilities) : undefined);
}

/**
 * 2.2.8 (M01 `m26stsec`, `m01rootsval` pt 5): whether the row of `root` has no
 * remove button — the base root (`builtin`), and the last `sources` root of a
 * project with the subject `sources` (read by `hasSourcesSubject`: capabilities
 * absent = present, so an unread config never offers that removal).
 */
export function isRootUnremovable(root: Root, roots: readonly Root[], capabilities: readonly string[] | undefined): boolean {
  if (root.builtin) return true;
  if (root.kind !== 'sources') return false;
  if (!hasSourcesSubject(capabilities)) return false;
  return roots.filter((r) => r.kind === 'sources').length <= 1;
}

/**
 * 0.2.113 — the Roots element of the Directories card (§6.2 / §6.3).
 *
 * Each row — the base root (`builtin`) included — edits two things: the label
 * (`name`) and the directory (`dir`, chosen with the `directory-browse` picker,
 * not typed). Neither ever changes `id`. `builtin` has no control: the row sends
 * it back unchanged (with its `kind`) — a root record is exactly `{ id, name, dir, kind, builtin }`, and
 * it is complete or it is invalid. The system roots are not listed: they are
 * fixed in code and have no configuration.
 *
 * "Change root ID" is NOT part of the card's save: it is an action on its own
 * route, carrying the config's state token, and it holds the card's [Save] while
 * it runs.
 */
export function RootsElement({ config, draft }: ElementContext & { decl: SettingsElementDecl }) {
  const roots = (draft.get(ROOTS) ?? []) as Root[];
  const setRoots = (next: Root[]) => draft.set(ROOTS, next);
  const renameRoot = useRenameRoot();
  const qc = useQueryClient();
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameError, setRenameError] = useState<string | null>(null);
  const [newName, setNewName] = useState('');
  const [newDir, setNewDir] = useState('');
  // M01 `m26stsec`: the kind of the added root, chosen among the kinds of the
  // project's subjects; with one admitted kind the form does not ask.
  const admittedKinds = admittedUserRootKindsOf(config.capabilities);
  const [newKind, setNewKind] = useState<UserRootKind | null>(null);
  const effectiveNewKind: UserRootKind | undefined =
    newKind && admittedKinds.includes(newKind) ? newKind : undefined;
  const selectedNewKind = (effectiveNewKind ?? (admittedKinds.includes('pages') ? 'pages' : admittedKinds[0])) as
    | UserRootKind
    | undefined;
  const [addError, setAddError] = useState<{ name?: string; dir?: string }>({});
  const [confirmRemoveId, setConfirmRemoveId] = useState<string | null>(null);

  // Live validation: one error per row's dir, reported to the card so it blocks [Save]
  // — only once the roots are edited: an untouched `roots[]` is not sent, and a
  // collision it already carries must not hold a save of another field.
  const rootsEdited = draft.isDirty(ROOTS);
  const firstDirError = rootsEdited
    ? (roots.map((r) => dirError(r, roots)).find((e) => e !== null) ?? null)
    : null;
  useEffect(() => {
    draft.setLiveError(ROOTS, firstDirError);
  }, [firstDirError, draft]);

  const updateRoot = (id: string, patch: Partial<Root>) =>
    setRoots(roots.map((r) => (r.id === id ? { ...r, ...patch } : r)));

  function removeRoot(id: string) {
    setRoots(roots.filter((r) => r.id !== id));
    setConfirmRemoveId(null);
  }

  function addRoot() {
    const name = newName.trim();
    const id = slugify(name);
    const errors: { name?: string; dir?: string } = {};
    if (!id) errors.name = 'Enter a label with at least one letter or digit.';
    else if (roots.some((r) => r.id === id)) errors.name = `A root with the id '${id}' already exists.`;
    // M01 `m01rootsval` pt 6: the ids of EVERY `code` kind of the enum are
    // reserved (`plans`, `workflow` included), whatever subjects the project has.
    else if (isSystemRootId(id)) errors.name = `The id '${id}' is reserved for a system root.`;
    const dir = newDir.trim() || id;
    // M01 `nai0sy86`, `m26stsec`: the entry names its `kind` — never defaulted
    // on the server — and that kind is one of the project's subjects: `pages`
    // (with `builtin: false`) with the subject `pages`, else `sources`.
    const candidate = newRootEntry(id, name, dir, config.capabilities, effectiveNewKind);
    if (!errors.name) {
      const e = dirError(candidate, [...roots, candidate]);
      if (e) errors.dir = e;
    }
    setAddError(errors);
    if (errors.name || errors.dir) return;
    setRoots([...roots, candidate]);
    setNewName('');
    setNewDir('');
  }

  async function submitRename(rootId: string, newId: string) {
    setRenameError(null);
    draft.setBusy('Changing the root ID…');
    try {
      const result = await renameRoot.mutateAsync({
        rootId,
        newId: newId.trim(),
        expectedConfigHash: config.configHash,
      });
      // `alreadyApplied` — a lost response, a second click — is the target state,
      // not an error: the space already answers under the new identifier.
      toast.success(
        result.alreadyApplied
          ? `Root ID is already ${result.rootId}`
          : `Root ID changed to ${result.rootId}`,
      );
      setRenamingId(null);
    } catch (err) {
      if (err instanceof ApiError && err.code === 'CONFIG_CONFLICT') {
        // The file changed under us — show the roots as they are on disk now.
        await qc.invalidateQueries({ queryKey: ['config'] });
      }
      // ROOT_ID_TAKEN carries two different texts — taken by another root, or
      // retired by an earlier rename — and each is shown as the server wrote it.
      setRenameError(err instanceof ApiError ? err.message : 'Rename failed');
    } finally {
      draft.setBusy(null);
    }
  }

  const rootsDirty = rootsEdited;

  return (
    <div className="flex flex-col gap-3">
      <span className="text-[11.5px] font-medium uppercase tracking-wide" style={{ color: 'var(--c-muted)' }}>
        Roots
      </span>
      {roots.map((root) => {
        const saved = config.roots.some((r) => r.id === root.id);
        return (
          <div
            key={root.id}
            data-root-id={root.id}
            className="flex flex-col gap-3 rounded-md p-3"
            style={{ background: 'var(--c-bg)', border: '1px solid var(--c-hair)' }}
          >
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2 min-w-0">
                <span className="text-[13px] font-medium truncate" style={{ color: 'var(--c-ink)' }}>
                  {root.name || root.id}
                </span>
                <span className="text-[10.5px] font-mono" style={{ color: 'var(--c-subtle)' }}>
                  {root.id}
                </span>
                <span className="text-[10.5px]" data-root-kind={root.kind} style={{ color: 'var(--c-muted)' }}>
                  {root.kind}
                </span>
                {root.builtin ? (
                  <span
                    className="rounded px-1.5 py-0.5 text-[10px] font-medium uppercase tracking-wide"
                    style={{ background: 'var(--c-accent-soft)', color: 'var(--c-accent)' }}
                  >
                    built-in
                  </span>
                ) : null}
              </div>
              <div className="flex items-center gap-1 shrink-0">
                {renamingId !== root.id && saved ? (
                  <button
                    type="button"
                    onClick={() => {
                      setRenameError(null);
                      setRenamingId(root.id);
                    }}
                    disabled={rootsDirty || renameRoot.isPending || draft.saving}
                    title={rootsDirty ? 'Save or discard the changes to the roots first.' : undefined}
                    className="rounded px-2 py-1 text-[11.5px] font-medium disabled:opacity-50"
                    style={{ color: 'var(--c-accent)' }}
                  >
                    Change root ID
                  </button>
                ) : null}
                {!isRootUnremovable(root, roots, config.capabilities) && confirmRemoveId !== root.id ? (
                  <button
                    type="button"
                    onClick={() => setConfirmRemoveId(root.id)}
                    disabled={renameRoot.isPending || draft.saving}
                    className="rounded px-2 py-1 text-[11.5px] font-medium disabled:opacity-50"
                    style={{ color: '#b3261e' }}
                  >
                    Remove
                  </button>
                ) : null}
              </div>
            </div>

            {confirmRemoveId === root.id ? (
              <div
                className="flex items-center justify-between gap-2 rounded-md px-3 py-2 text-[12px]"
                style={{ background: 'rgba(179, 38, 30, 0.08)', color: 'var(--c-ink)' }}
                data-testid="root-remove-confirm"
              >
                <span>Remove this root? Its files stay on disk.</span>
                <span className="flex items-center gap-2 shrink-0">
                  <button
                    type="button"
                    onClick={() => setConfirmRemoveId(null)}
                    className="rounded px-2 py-1 text-[11.5px]"
                    style={{ color: 'var(--c-muted)' }}
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    onClick={() => removeRoot(root.id)}
                    className="rounded px-2 py-1 text-[11.5px] font-medium"
                    style={{ background: '#b3261e', color: '#fff' }}
                  >
                    Remove
                  </button>
                </span>
              </div>
            ) : null}

            {renamingId === root.id ? (
              <RenameForm
                sourceId={root.id}
                error={renameError}
                pending={renameRoot.isPending}
                onCancel={() => {
                  setRenameError(null);
                  setRenamingId(null);
                }}
                onSubmit={(newId) => void submitRename(root.id, newId)}
              />
            ) : null}

            <ElementField label="Name">
              <input
                type="text"
                value={root.name}
                onChange={(e) => updateRoot(root.id, { name: e.target.value })}
                disabled={draft.saving}
                className="w-full rounded-md px-3 py-1.5 text-[13px]"
                style={inputStyle}
              />
            </ElementField>
            <ElementField label="Directory" error={dirError(root, roots)}>
              <PathControl
                value={root.dir}
                set={(v) => updateRoot(root.id, { dir: v })}
                disabled={draft.saving}
                label="Directory"
                readOnlyText
              />
            </ElementField>
          </div>
        );
      })}

      <div className="flex flex-col gap-3 rounded-md p-3" style={{ border: '1px dashed var(--c-hair)' }}>
        <ElementField label="Add root — label" error={addError.name ?? null}>
          <input
            type="text"
            value={newName}
            onChange={(e) => {
              setNewName(e.target.value);
              if (addError.name) setAddError({});
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                addRoot();
              }
            }}
            className="w-full rounded-md px-3 py-1.5 text-[13px]"
            style={inputStyle}
            placeholder="e.g. Guides"
          />
        </ElementField>
        <ElementField label="Directory (optional — defaults to the label's slug)" error={addError.dir ?? null}>
          <PathControl value={newDir} set={setNewDir} disabled={false} label="Directory" readOnlyText />
        </ElementField>
        {admittedKinds.length > 1 ? (
          <ElementField label="Kind">
            <select
              aria-label="Root kind"
              value={selectedNewKind}
              onChange={(e) => setNewKind(e.target.value as UserRootKind)}
              className="w-full rounded-md px-3 py-1.5 text-[13px]"
              style={inputStyle}
            >
              {admittedKinds.map((k) => (
                <option key={k} value={k}>
                  {k}
                </option>
              ))}
            </select>
          </ElementField>
        ) : null}
        <div className="flex justify-end">
          <button
            type="button"
            onClick={addRoot}
            className="rounded-md px-3 py-1.5 text-[12px] font-medium"
            style={{ border: '1px solid var(--c-hair)', color: 'var(--c-ink)' }}
          >
            Add
          </button>
        </div>
      </div>
      <Feedback error={draft.error(ROOTS)} />
    </div>
  );
}

/**
 * "Change root ID" — the source identifier read-only, the target editable. The
 * refusal is shown AT the target field, never as a toast.
 */
function RenameForm({
  sourceId,
  error,
  pending,
  onCancel,
  onSubmit,
}: {
  sourceId: string;
  error: string | null;
  pending: boolean;
  onCancel: () => void;
  onSubmit: (newId: string) => void;
}) {
  const [target, setTarget] = useState(sourceId);
  return (
    <div className="flex flex-col gap-1.5" data-testid="root-rename-form">
      <span className="text-[11.5px] font-medium uppercase tracking-wide" style={{ color: 'var(--c-muted)' }}>
        Change root ID
      </span>
      <div className="flex items-center gap-2">
        <input
          type="text"
          value={sourceId}
          readOnly
          aria-label="Current root ID"
          className="w-32 rounded-md px-3 py-1.5 text-[13px] font-mono"
          style={{ ...inputStyle, opacity: 0.7 }}
        />
        <span style={{ color: 'var(--c-muted)' }}>→</span>
        <input
          type="text"
          value={target}
          onChange={(e) => setTarget(e.target.value)}
          aria-label="New root ID"
          className="flex-1 rounded-md px-3 py-1.5 text-[13px] font-mono"
          style={{ ...inputStyle, border: `1px solid ${error ? '#b3261e' : 'var(--c-hair)'}` }}
          placeholder="kebab-case slug"
        />
        <button
          type="button"
          disabled={pending || target.trim() === '' || target.trim() === sourceId}
          onClick={() => onSubmit(target)}
          className="rounded-md px-3 py-1.5 text-[12px] font-medium disabled:opacity-50"
          style={{ background: 'var(--c-accent)', color: '#fff' }}
        >
          Change
        </button>
        <button type="button" onClick={onCancel} className="rounded-md px-2 py-1.5 text-[12px]" style={{ color: 'var(--c-muted)' }}>
          Cancel
        </button>
      </div>
      <span className="text-[11.5px]" style={{ color: 'var(--c-muted)' }}>
        Changes the address only — the directory, the pages and their version history stay. The previous identifier
        stays permanently reserved. Saved on its own, not by the card&apos;s [Save].
      </span>
      {error ? (
        <span className="text-[11.5px]" role="alert" style={{ color: '#b3261e' }}>
          {error}
        </span>
      ) : null}
    </div>
  );
}

