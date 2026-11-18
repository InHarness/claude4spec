import { useEffect } from 'react';
import { useGitStatus } from '../../hooks/useGitStatus.js';
import { useGitBranches } from '../../hooks/useGitBranches.js';
import {
  COMMIT_TARGET_PREVIEW_RELEASE_NAME,
  isRefSafeBranchName,
  renderCommitTargetTemplate,
  localDateYYYYMMDD,
} from '../../../shared/git.js';
import { EFFECT, readKey, type ElementContext, type SettingsContribution } from '../settings/registry.js';

const K = {
  enabled: ['git', 'enabled'],
  syncPushOnRelease: ['git', 'syncPushOnRelease'],
  mode: ['git', 'commitTarget', 'mode'],
  branch: ['git', 'commitTarget', 'branch'],
  template: ['git', 'commitTarget', 'template'],
  base: ['git', 'commitTarget', 'base'],
  switchAfterRelease: ['git', 'switchAfterRelease'],
} as const;

/**
 * 0.2.113 — the git-sync module's card. One element, three states: git off
 * (an empty state, plus the amber regression banner when a stale
 * `syncPushOnRelease: true` survives from before the master switch), no repository
 * detected, and a detected repository with its settings. Everything saves through
 * the card's [Save]; a change acts on the next release, pull or shadow
 * acceptance (2.1.55, M28 4cp5vqa6: the push is a step of creating a release,
 * not an action of its own; 2.1.91, M28 fxcropku: accepting a shadow creates a
 * release, so it pushes too, its result in the answer's `gitPush`). The card
 * itself runs no git operation, so its copy is unchanged.
 */
export const GIT_SETTINGS: SettingsContribution = {
  cards: [
    {
      anchor: 'git',
      title: 'Git',
      description: 'Mirror release activity into the git repository that holds your pages.',
      group: 'Project',
      weight: 30,
      owner: 'git-sync',
      scope: 'project',
      // 2.1.89 (M28 4cp5vqa6): the card exists only with `pages`.
      requires: ['pages'],
    },
  ],
  elements: [
    {
      id: 'git-integration',
      card: 'git',
      weight: 10,
      kind: 'custom',
      owner: 'git-sync',
      keys: Object.values(K),
      // 2.1.89 (M28 4cp5vqa6): `Wymaga możliwości` = `pages`.
      requires: ['pages'],
      effectMessage: EFFECT.git,
      component: GitIntegrationElement,
    },
  ],
};

function GitIntegrationElement({ config, draft }: ElementContext) {
  const enabled = Boolean(draft.get(K.enabled));
  const syncPushOnRelease = Boolean(draft.get(K.syncPushOnRelease));
  const mode = (draft.get(K.mode) as 'current' | 'named' | 'new' | undefined) ?? 'current';
  const branch = (draft.get(K.branch) as string | null | undefined) ?? '';
  const template = (draft.get(K.template) as string | null | undefined) ?? '';
  const base = (draft.get(K.base) as string | null | undefined) ?? '';
  const switchAfterRelease = Boolean(draft.get(K.switchAfterRelease));
  const disabled = draft.saving;

  // M28 rhj0h9rl / fxcropku: the card's states come from `GET /api/git/status`
  // (`["git-status"]`); the branch list (`GET /api/git/branches`,
  // `["git-branches"]`) feeds only the commit-target lists, which exist only
  // with a detected repository — so it is not read before that.
  const { data: status, isLoading } = useGitStatus({ enabled });
  const { data: branches } = useGitBranches({
    enabled: enabled && status?.detected === true && mode !== 'current',
  });

  // The companion field of the active mode must be set before anything is sent —
  // the server would refuse the pair anyway. 2.1.49 (M28 fxcropku): the template
  // is also checked live against the ref-name rule on its rendered preview.
  const branchMissing = mode === 'named' && !branch;
  const templateMissing = mode === 'new' && !template;
  const preview = template ? renderTemplatePreview(template) : '';
  const templateInvalid = mode === 'new' && !!preview && !isRefSafeBranchName(preview);
  useEffect(() => {
    draft.setLiveError(K.branch, branchMissing ? 'Pick a branch for the commit target.' : null);
    draft.setLiveError(
      K.template,
      templateMissing
        ? 'Enter a branch name template.'
        : templateInvalid
          ? `The template renders to an invalid branch name: "${preview}".`
          : null,
    );
  }, [branchMissing, templateMissing, templateInvalid, preview, draft]);

  return (
    <div className="flex flex-col gap-4">
      <Toggle
        checked={enabled}
        disabled={disabled}
        onChange={(next) => {
          draft.set(K.enabled, next);
          // Switching git off hides the commit-target controls. An unfinished target
          // left behind would hold [Save] with no visible reason (and the server
          // would refuse it anyway), so it falls back to what config holds.
          if (!next && (branchMissing || templateMissing)) {
            for (const k of [K.mode, K.branch, K.template]) draft.set(k, readKey(config, k));
          }
        }}
        title="Enable Git integration"
        hint="When enabled, creating a release or pulling unreleased changes automatically git commits the pages, entities, releases and config."
      />

      {!enabled && syncPushOnRelease ? (
        <div
          className="rounded-md px-3 py-2 text-[12px]"
          style={{ background: 'rgba(168, 112, 51, 0.18)', color: '#a87033' }}
        >
          Git sync was previously configured but is now off. Enable Git integration to restore it.
        </div>
      ) : null}

      {!enabled ? (
        <EmptyText>Git off — using local history only. Enable to restore commit-on-release and git status.</EmptyText>
      ) : isLoading ? (
        <EmptyText>Loading…</EmptyText>
      ) : !status?.detected ? (
        <EmptyText>
          No git repository detected. Git sync options are available only when your pages live inside a git repository.
        </EmptyText>
      ) : (
        <div className="flex flex-col gap-4">
          <div className="flex flex-col gap-2">
            <Row label="Remote" value={status.remoteUrl ?? 'No origin remote'} />
            <Row label="Branch" value={status.branch ?? 'Detached HEAD'} />
            <Row label="Root" value={status.rootPath ?? '—'} mono />
            <div className="grid grid-cols-3 gap-2 text-[12.5px]">
              <span style={{ color: 'var(--c-muted)' }}>Working tree</span>
              <span className="col-span-2">
                <DirtyBadge dirty={status.isDirty} />
              </span>
            </div>
          </div>

          <div className="flex flex-col gap-3 pt-3" style={{ borderTop: '1px solid var(--c-hair)' }}>
            <Toggle
              checked={syncPushOnRelease}
              disabled={disabled}
              onChange={(next) => draft.set(K.syncPushOnRelease, next)}
              title="Push to git remote on release"
              hint="When you create a release, also git push the release's target branch."
            />
          </div>

          <div className="flex flex-col gap-3 pt-3" style={{ borderTop: '1px solid var(--c-hair)' }}>
            <div>
              <span className="block text-[13px] font-medium" style={{ color: 'var(--c-ink)' }}>
                Commit target
              </span>
              <span className="block text-[11.5px] mt-0.5" style={{ color: 'var(--c-subtle)' }}>
                Where a release commit lands.
              </span>
            </div>
            <RadioRow
              checked={mode === 'current'}
              disabled={disabled}
              onChange={() => draft.set(K.mode, 'current')}
              label="Current branch"
              hint="Commit on whatever branch HEAD is currently on (previous behavior)."
            />
            <RadioRow
              checked={mode === 'named'}
              disabled={disabled}
              onChange={() => draft.set(K.mode, 'named')}
              label="Specific branch"
              hint="Commit onto an existing branch's tip, without switching HEAD."
            />
            {mode === 'named' ? (
              <div className="ml-7 flex flex-col gap-1">
                <select
                  value={branch}
                  disabled={disabled}
                  onChange={(e) => draft.set(K.branch, e.target.value || null)}
                  className="rounded-md px-2 py-1 text-[12.5px] w-56"
                  style={selectStyle}
                >
                  <option value="" disabled>
                    Select a branch…
                  </option>
                  {(branches?.branches ?? []).map((b) => (
                    <option key={b} value={b}>
                      {b === branches?.current ? `${b} (current)` : b}
                    </option>
                  ))}
                </select>
                {draft.error(K.branch) ? <ErrorText>{draft.error(K.branch)}</ErrorText> : null}
                {branch && branches && !branches.branches.includes(branch) ? (
                  <span className="text-[11.5px]" style={{ color: '#a87033' }} role="status" data-git-branch-missing>
                    This branch no longer exists — pick another or it will fail on release.
                  </span>
                ) : null}
              </div>
            ) : null}
            <RadioRow
              checked={mode === 'new'}
              disabled={disabled}
              onChange={() => draft.set(K.mode, 'new')}
              label="New branch"
              hint="Create a new branch from a base branch's tip for each release."
            />
            {mode === 'new' ? (
              <div className="ml-7 flex flex-col gap-2">
                <div className="flex flex-col gap-1">
                  <input
                    type="text"
                    value={template}
                    disabled={disabled}
                    placeholder="release/{release_slug}"
                    onChange={(e) => draft.set(K.template, e.target.value || null)}
                    className="rounded-md px-2 py-1 text-[12.5px] w-56"
                    style={selectStyle}
                  />
                  <span className="text-[11px]" style={{ color: 'var(--c-subtle)' }}>
                    Placeholders: {'{release_slug}'}, {'{release_name}'}, {'{date}'}
                    {preview ? (
                      <>
                        {' '}
                        — preview: <span className="font-mono">{preview}</span>
                      </>
                    ) : null}
                  </span>
                  {draft.error(K.template) ? <ErrorText>{draft.error(K.template)}</ErrorText> : null}
                </div>
                <div className="flex flex-col gap-1">
                  <span className="text-[11.5px]" style={{ color: 'var(--c-muted)' }}>
                    Base branch
                  </span>
                  <select
                    value={base}
                    disabled={disabled}
                    onChange={(e) => draft.set(K.base, e.target.value || null)}
                    className="rounded-md px-2 py-1 text-[12.5px] w-56"
                    style={selectStyle}
                  >
                    <option value="">(default)</option>
                    {(branches?.branches ?? []).map((b) => (
                      <option key={b} value={b}>
                        {b === branches?.current ? `${b} (current)` : b}
                      </option>
                    ))}
                  </select>
                </div>
              </div>
            ) : null}
            {mode !== 'current' ? (
              <Toggle
                checked={switchAfterRelease}
                disabled={disabled}
                onChange={(next) => draft.set(K.switchAfterRelease, next)}
                title="Switch to branch after release"
                hint="After a successful commit, switch HEAD/working tree to the target branch."
              />
            ) : null}
          </div>
        </div>
      )}
    </div>
  );
}

const selectStyle: React.CSSProperties = {
  background: 'var(--c-bg)',
  border: '1px solid var(--c-hair)',
  color: 'var(--c-ink)',
};

function ErrorText({ children }: { children: React.ReactNode }) {
  return (
    <span className="text-[11.5px]" role="alert" style={{ color: '#a83232' }}>
      {children}
    </span>
  );
}

/** Live preview — rendered exactly as the server's PATCH check renders it (`renderCommitTargetTemplate` + the shared preview release name), so the live ref-name check and the server's `git check-ref-format` judge the same name. */
function renderTemplatePreview(template: string): string {
  return renderCommitTargetTemplate(template, {
    releaseName: COMMIT_TARGET_PREVIEW_RELEASE_NAME,
    date: localDateYYYYMMDD(new Date()),
  });
}

function RadioRow({
  checked,
  disabled,
  onChange,
  label,
  hint,
}: {
  checked: boolean;
  disabled: boolean;
  onChange: () => void;
  label: string;
  hint: string;
}) {
  return (
    <label className="flex items-start gap-3">
      <input type="radio" checked={checked} disabled={disabled} onChange={onChange} className="mt-0.5 h-4 w-4" />
      <span className="flex-1">
        <span className="block text-[13px] font-medium" style={{ color: 'var(--c-ink)' }}>
          {label}
        </span>
        <span className="block text-[11.5px] mt-0.5" style={{ color: 'var(--c-subtle)' }}>
          {hint}
        </span>
      </span>
    </label>
  );
}

function Toggle({
  checked,
  disabled,
  onChange,
  title,
  hint,
}: {
  checked: boolean;
  disabled: boolean;
  onChange: (next: boolean) => void;
  title: string;
  hint: string;
}) {
  return (
    <label className="flex items-start gap-3">
      <input
        type="checkbox"
        checked={checked}
        onChange={(e) => onChange(e.target.checked)}
        disabled={disabled}
        className="mt-0.5 h-4 w-4"
      />
      <span className="flex-1">
        <span className="block text-[13px] font-medium" style={{ color: 'var(--c-ink)' }}>
          {title}
        </span>
        <span className="block text-[11.5px] mt-0.5" style={{ color: 'var(--c-subtle)' }}>
          {hint}
        </span>
      </span>
    </label>
  );
}

function DirtyBadge({ dirty }: { dirty: boolean }) {
  return (
    <span
      className="inline-block rounded-full px-2 py-0.5 text-[10.5px] font-medium uppercase tracking-wide"
      style={
        dirty
          ? { background: 'rgba(168, 112, 51, 0.18)', color: '#a87033' }
          : { background: 'var(--c-accent-soft)', color: 'var(--c-accent)' }
      }
    >
      {dirty ? 'Uncommitted changes' : 'Clean'}
    </span>
  );
}

function Row({ label, value, mono }: { label: string; value: string; mono?: boolean }) {
  return (
    <div className="grid grid-cols-3 gap-2 text-[12.5px]">
      <span style={{ color: 'var(--c-muted)' }}>{label}</span>
      <span
        className={`col-span-2 truncate${mono ? ' font-mono text-[11.5px]' : ''}`}
        style={{ color: mono ? 'var(--c-subtle)' : 'var(--c-ink)' }}
      >
        {value}
      </span>
    </div>
  );
}

function EmptyText({ children }: { children: React.ReactNode }) {
  return (
    <p className="text-[12.5px]" style={{ color: 'var(--c-subtle)' }}>
      {children}
    </p>
  );
}
