/**
 * DEBT (2.1.20, Host UI Kit slice of M21): the `brief-generate` window draws
 * its own scrim and panel. It fails locality condition 2 — it is universal
 * across entity types. Its catalog replacement is `Dialog`.
 * Recorded, not fixed here.
 */
import { useState } from 'react';
import { Link, useNavigate } from '@tanstack/react-router';
import { useQuery } from '@tanstack/react-query';
import { FileText, X } from 'lucide-react';
import { useCreateBrief } from '../hooks/useBriefs.js';
import { useChatStore } from '../state/chat.js';
import { encodeBriefPath } from '../lib/briefs-api.js';
import {
  CODE_SPEC_PROJECTS_QUERY_KEY,
  codeSpecProjectsApi,
  specProjectScopeQueryKey,
} from '../lib/code-spec-projects-api.js';
import type { CodeSpecProjectRow, CodeSpecProjectStatus } from '../../shared/code-spec-projects.js';
import { BriefScopeFields, type BriefScope } from './briefs/BriefScopeModal.js';
import { ReleaseSelect } from './release/ReleaseSelect.js';
import { projectKey } from '../state/persisted.js';

/**
 * Sentinel value in the "From" `<select>` for the beginning of the specification
 * (`origin.fromReleaseName: null`). An option value is a string, so a marker
 * stands in for `null` and is mapped back on submit.
 */
const BEGINNING_FROM_VALUE = '__BEGINNING__';

/** The releases of a spec project the window lists — one page, newest first. */
const SCOPE_RELEASE_LIMIT = 1000;

/**
 * 0.1.104: last-used additional-prompt text, preloaded on modal open. Project-
 * scoped via `projectKey` — claude4spec serves multiple projects from one
 * host:port, and this dialog's own convention (see `state/persisted.ts`)
 * suffixes every persisted key so values don't leak across projects.
 */
const LAST_ADDITIONAL_PROMPT_KEY = projectKey('c4s:briefs:last-additional-prompt');

function loadLastAdditionalPrompt(): string {
  try {
    return localStorage.getItem(LAST_ADDITIONAL_PROMPT_KEY) ?? '';
  } catch {
    return '';
  }
}

function persistLastAdditionalPrompt(value: string): void {
  try {
    localStorage.setItem(LAST_ADDITIONAL_PROMPT_KEY, value);
  } catch {
    /* quota/private-mode — best-effort only */
  }
}

/**
 * M21 `m21m17ax` — why a declared specification cannot be read now. The window
 * shows it, unselectable, with this reason.
 */
const NOT_READY_REASON: Record<Exclude<CodeSpecProjectStatus, 'ready'>, string> = {
  'not-in-workspace': 'not in this workspace',
  building: 'still building',
  'needs-activation': 'needs activation',
  failed: 'build failed',
  'no-releases': 'no releases yet',
};

/** The label of a declared specification in the "Spec" list. */
function specLabel(row: CodeSpecProjectRow): string {
  const name = row.name ?? row.id;
  return row.status === 'ready' ? name : `${name} — ${NOT_READY_REASON[row.status]}`;
}

interface Props {
  onClose: () => void;
}

/**
 * M21 window `brief-generate` (2.1.121, `m21ui001` / `m21m17ax`) — opened by
 * the "Generate brief" action on the briefs list of a codebase project. No
 * payload. Fields, in order:
 *
 *  - **Spec** — the specifications declared in this project
 *    (`list_code_spec_projects`); one that cannot be read now is listed,
 *    unselectable, with its reason;
 *  - **To** — a released release of the chosen specification, the newest by default;
 *  - **From** — a released release or the beginning of the specification, with
 *    no default: the window never suggests how far the implementation has got;
 *  - the **page roots** of the chosen specification, mode (a) all / (b) selected,
 *    with per-root counts from `get_spec_project_scope` for the window;
 *  - **Suffix** and **Additional prompt**.
 *
 * A project with no declared specification sees a pointer to the settings
 * instead of the fields. Submit → `POST /api/briefs` with `{ origin, suffix? }`
 * → the brief page, with the initial thread open and the first prompt seeded.
 * A "from" later than "to" is shown before the submit; the server still refuses
 * it (`BRIEF_WINDOW_REVERSED`) when the state changed in between.
 */
export function CreateBriefDialog({ onClose }: Props) {
  const create = useCreateBrief();
  const navigate = useNavigate();
  const setChatThreadId = useChatStore((s) => s.setChatThreadId);
  const setChatOpen = useChatStore((s) => s.setChatOpen);
  const setSeedPrompt = useChatStore((s) => s.setSeedPrompt);

  const specsQuery = useQuery({
    queryKey: CODE_SPEC_PROJECTS_QUERY_KEY,
    queryFn: () => codeSpecProjectsApi.list(),
  });
  const specs = specsQuery.data?.projects ?? [];

  // `''` = no specification chosen yet.
  const [specId, setSpecId] = useState('');
  // `''` = the default (the newest release); otherwise a release name.
  const [toChoice, setToChoice] = useState('');
  // `''` = nothing chosen; BEGINNING_FROM_VALUE = the beginning; otherwise a release name.
  const [fromChoice, setFromChoice] = useState('');
  const [suffix, setSuffix] = useState('');
  const [additionalPrompt, setAdditionalPrompt] = useState(loadLastAdditionalPrompt);
  // M21/L13 brief scope — all roots (default) vs a selected subset of the spec's page roots.
  const [scope, setScope] = useState<BriefScope>({ kind: 'whole-release' });
  const [error, setError] = useState<string | null>(null);

  const scopeQuery = useQuery({
    queryKey: specProjectScopeQueryKey(specId),
    queryFn: () => codeSpecProjectsApi.scope(specId, { limit: SCOPE_RELEASE_LIMIT }),
    enabled: specId !== '',
  });
  const releases = scopeQuery.data?.releases ?? [];
  // Newest first, as the scope lists them: index 0 is the newest release.
  const releaseOptions = releases.map((r, i) => ({ id: i, name: r.name }));
  const toName = toChoice || releases[0]?.name || '';
  const fromName: string | null | undefined =
    fromChoice === '' ? undefined : fromChoice === BEGINNING_FROM_VALUE ? null : fromChoice;

  // The window's order, on the specification's own release axis (newest first).
  const toIndex = releases.findIndex((r) => r.name === toName);
  const fromIndex = typeof fromName === 'string' ? releases.findIndex((r) => r.name === fromName) : -1;
  const windowProblem: string | null =
    fromName === undefined || toName === ''
      ? null
      : fromName === toName
        ? '"From" and "To" are the same release.'
        : typeof fromName === 'string' && fromIndex !== -1 && toIndex !== -1 && fromIndex < toIndex
          ? '"From" is later than "To".'
          : null;
  const briefWindow =
    fromName !== undefined && toName !== '' && windowProblem === null ? { from: fromName, to: toName } : undefined;

  const countsQuery = useQuery({
    queryKey: specProjectScopeQueryKey(specId, briefWindow),
    queryFn: () => codeSpecProjectsApi.scope(specId, { window: briefWindow, limit: 1 }),
    enabled: specId !== '' && briefWindow !== undefined,
  });
  // Counts only for the window on screen: a stale window's counts never show.
  const scopeRoots = (briefWindow !== undefined ? countsQuery.data?.roots : undefined) ?? scopeQuery.data?.roots ?? [];
  const targets = scopeRoots.map((r) => ({ id: r.rootId, ...(r.changedPages !== undefined ? { changedPages: r.changedPages } : {}) }));

  const chooseSpec = (id: string) => {
    setSpecId(id);
    setToChoice('');
    setFromChoice('');
    setScope({ kind: 'whole-release' });
    setError(null);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!specId) {
      setError('Pick a specification.');
      return;
    }
    if (!toName) {
      setError('The specification has no released release to brief up to.');
      return;
    }
    if (fromName === undefined) {
      setError('Pick a "From" release (or the beginning of the specification).');
      return;
    }
    if (windowProblem) {
      setError(windowProblem);
      return;
    }
    if (scope.kind === 'roots' && scope.roots.length === 0) {
      setError('Select at least one root, or choose "All roots".');
      return;
    }
    setError(null);
    persistLastAdditionalPrompt(additionalPrompt);
    try {
      const result = await create.mutateAsync({
        origin: {
          specProjectId: specId,
          fromReleaseName: fromName,
          toReleaseName: toName,
          // Omitted for all roots — no `origin.roots` in the frontmatter.
          ...(scope.kind === 'roots' ? { roots: scope.roots } : {}),
        },
        suffix: suffix.trim() || undefined,
      });
      onClose();
      // The prompt is seeded into the chat without sending: setSeedPrompt wins in
      // ChatOverlay's restore-draft effect (read on the chatThreadId change). The
      // user picks the model and sends the first message himself.
      const spec = specs.find((s) => s.id === specId);
      const specName = spec?.name ?? specId;
      const basePrompt =
        fromName === null
          ? `Generate a brief from the beginning of the specification ${specName} up to ${toName}.`
          : `Generate a brief for the changes ${fromName} → ${toName} of the specification ${specName}.`;
      const trimmedExtra = additionalPrompt.trim();
      const prompt = trimmedExtra ? `${basePrompt}\n\n${trimmedExtra}` : basePrompt;
      setSeedPrompt(prompt);
      navigate({
        to: '/briefs/$path',
        params: { path: encodeBriefPath(result.path) },
      });
      // The thread created with the file is top-level, so it stands in threads[0].
      const initialThreadId = result.threads?.[0]?.id;
      if (initialThreadId) {
        setChatThreadId(initialThreadId);
        setChatOpen(true);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const noDeclaredSpecs = specsQuery.isSuccess && specs.length === 0;
  const fieldStyle = {
    background: 'var(--c-card)',
    border: '1px solid var(--c-hair)',
    color: 'var(--c-ink)',
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center"
      style={{ background: 'rgba(0,0,0,0.4)' }}
      onClick={onClose}
    >
      <form
        onSubmit={handleSubmit}
        onClick={(e) => e.stopPropagation()}
        className="rounded-lg w-[480px] p-5"
        style={{
          background: 'var(--c-bg)',
          border: '1px solid var(--c-hair-strong)',
          boxShadow: '0 12px 40px rgba(0,0,0,0.18)',
        }}
      >
        <div className="flex items-center justify-between mb-4">
          <div className="flex items-center gap-2">
            <FileText size={16} style={{ color: 'var(--c-accent)' }} />
            <h3 className="text-[14px] font-semibold" style={{ color: 'var(--c-ink)' }}>
              Generate brief
            </h3>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-md p-1 btn-ghost"
            style={{ color: 'var(--c-muted)' }}
          >
            <X size={14} />
          </button>
        </div>

        {specsQuery.isPending && (
          <div className="text-[12.5px] py-4" style={{ color: 'var(--c-muted)' }}>
            Loading specifications…
          </div>
        )}

        {specsQuery.isError && (
          <div className="text-[12.5px] py-4" style={{ color: '#b33a3a' }}>
            Could not read the declared specifications: {(specsQuery.error as Error).message}
          </div>
        )}

        {noDeclaredSpecs && (
          <div className="text-[12.5px] py-2 space-y-2" style={{ color: 'var(--c-muted)' }} data-testid="brief-generate-no-specs">
            <div>This project declares no specification to brief from.</div>
            <div>
              Declare one in{' '}
              <Link to="/settings" hash="spec-projects" onClick={onClose} style={{ color: 'var(--c-accent)' }}>
                Settings → Spec projects
              </Link>
              . A brief from a conversation needs no specification.
            </div>
          </div>
        )}

        {specsQuery.isSuccess && specs.length > 0 && (
          <div className="space-y-3 text-[12.5px]">
            <label className="block">
              <span style={{ color: 'var(--c-muted)' }}>Spec</span>
              <select
                value={specId}
                onChange={(e) => chooseSpec(e.target.value)}
                required
                className="mt-1 w-full rounded-md px-2 py-1.5 text-[12.5px]"
                style={fieldStyle}
              >
                <option value="">— pick a specification —</option>
                {specs.map((s) => (
                  <option key={s.id} value={s.id} disabled={s.status !== 'ready'}>
                    {specLabel(s)}
                  </option>
                ))}
              </select>
            </label>

            {specId !== '' && scopeQuery.isError && (
              <div className="text-[12px] px-2 py-1.5 rounded" style={{ background: 'rgba(179, 58, 58, 0.08)', color: '#b33a3a' }}>
                {(scopeQuery.error as Error).message}
              </div>
            )}

            {specId !== '' && scopeQuery.isSuccess && (
              <>
                <label className="block">
                  <span style={{ color: 'var(--c-muted)' }}>To</span>
                  <ReleaseSelect
                    releases={releaseOptions}
                    value={toName}
                    onChange={setToChoice}
                    latestId={0}
                    required
                    className="mt-1 w-full rounded-md px-2 py-1.5 font-mono text-[12.5px]"
                  />
                </label>

                <label className="block">
                  <span style={{ color: 'var(--c-muted)' }}>From</span>
                  <ReleaseSelect
                    releases={releaseOptions}
                    value={fromChoice}
                    onChange={setFromChoice}
                    leadingOptions={[
                      { value: '', label: '— pick a release —' },
                      { value: BEGINNING_FROM_VALUE, label: '— the beginning of the specification —' },
                    ]}
                    excludeName={toName}
                    required
                    className="mt-1 w-full rounded-md px-2 py-1.5 font-mono text-[12.5px]"
                  />
                </label>

                {windowProblem && (
                  <div className="text-[12px] px-2 py-1.5 rounded" style={{ background: 'rgba(179, 58, 58, 0.08)', color: '#b33a3a' }}>
                    {windowProblem}
                  </div>
                )}

                <div>
                  <span style={{ color: 'var(--c-muted)' }}>Scope</span>
                  <div className="mt-1">
                    <BriefScopeFields
                      key={specId}
                      targets={targets}
                      {...(briefWindow !== undefined && countsQuery.data?.changedEntities !== undefined
                        ? { changedEntities: countsQuery.data.changedEntities }
                        : {})}
                      countsLoading={briefWindow !== undefined && countsQuery.isPending}
                      onChange={setScope}
                    />
                  </div>
                </div>
              </>
            )}

            <label className="block">
              <span style={{ color: 'var(--c-muted)' }}>Filename suffix (optional)</span>
              <input
                type="text"
                value={suffix}
                onChange={(e) => setSuffix(e.target.value)}
                placeholder="e.g. juniors"
                className="mt-1 w-full rounded-md px-2 py-1.5 text-[12.5px] font-mono"
                style={fieldStyle}
              />
            </label>

            <label className="block">
              <span style={{ color: 'var(--c-muted)' }}>Additional prompt (optional)</span>
              <textarea
                value={additionalPrompt}
                onChange={(e) => setAdditionalPrompt(e.target.value)}
                placeholder="e.g. write it in Polish, for junior developers, keep a neutral tone"
                rows={2}
                className="mt-1 w-full rounded-md px-2 py-1.5 text-[12.5px]"
                style={{ ...fieldStyle, resize: 'vertical' }}
              />
            </label>

            {error && (
              <div className="text-[12px] px-2 py-1.5 rounded" style={{ background: 'rgba(179, 58, 58, 0.08)', color: '#b33a3a' }}>
                {error}
              </div>
            )}
          </div>
        )}

        <div className="flex items-center justify-end gap-2 mt-5">
          <button
            type="button"
            onClick={onClose}
            className="px-3 py-1.5 rounded text-[12.5px] btn-ghost"
            style={{ color: 'var(--c-muted)' }}
          >
            Cancel
          </button>
          {!noDeclaredSpecs && (
            <button
              type="submit"
              disabled={create.isPending || !specsQuery.isSuccess || windowProblem !== null}
              className="px-3 py-1.5 rounded text-[12.5px]"
              style={{ background: 'var(--c-accent)', color: '#fff', opacity: create.isPending || windowProblem ? 0.6 : 1 }}
            >
              {create.isPending ? 'Preparing…' : 'Prepare brief'}
            </button>
          )}
        </div>
      </form>
    </div>
  );
}
