import { useGitStatus } from '../../hooks/useGitStatus.js';
import { EFFECT, type ElementContext, type SettingsContribution } from '../settings/registry.js';

// 2.1.111 (M28 4cp5vqa6): `git.enabled` is no longer a key of the card — a
// detected repository is the whole gate. 2.1.131 (M28 4cp5vqa6): a release
// commit always lands on the current HEAD, so the card binds the push alone.
const K = {
  syncPushOnRelease: ['git', 'syncPushOnRelease'],
} as const;

/**
 * 0.2.113 — the git-sync module's card. 2.1.111 (M28 fxcropku): one element,
 * two states read from `GET /api/git/status` alone — no repository detected,
 * and a detected repository with its setting. There is no master switch, no
 * „Git off” state and no B1 regression banner: commit on release happens
 * whenever a repository is detected. 2.1.131 (M28 fxcropku): the push on
 * release is the card's only setting — no commit target, no branch lists, no
 * switch after release. It saves through the card's [Save]; a change acts
 * on the next release or shadow acceptance (2.1.55, M28 4cp5vqa6: the push is a step of creating a release,
 * not an action of its own; 2.1.91, M28 fxcropku: accepting a shadow creates a
 * release, so it pushes too, its result in the answer's `gitPush`). The card
 * itself runs no git operation.
 */
export const GIT_SETTINGS: SettingsContribution = {
  cards: [
    {
      anchor: 'git',
      title: 'Git',
      description: 'Mirror release activity into the git repository that holds this project.',
      group: 'Project',
      weight: 30,
      owner: 'git-sync',
      scope: 'project',
      // 2.1.121 (M28 4cp5vqa6): the card exists in every project type — no `requires`.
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
      // 2.1.121 (M28 4cp5vqa6): `Wymaga możliwości` empty — every project type.
      effectMessage: EFFECT.git,
      component: GitIntegrationElement,
    },
  ],
};

function GitIntegrationElement({ draft }: ElementContext) {
  const syncPushOnRelease = Boolean(draft.get(K.syncPushOnRelease));
  const disabled = draft.saving;

  // M28 rhj0h9rl / fxcropku: the card's states come from `GET /api/git/status`
  // (`["git-status"]`) alone.
  const { data: status, isLoading } = useGitStatus();

  return (
    <div className="flex flex-col gap-4">
      {isLoading ? (
        <EmptyText>Loading…</EmptyText>
      ) : !status?.detected ? (
        <EmptyText>
          No git repository detected. Git sync options are available only when this project lives inside a git repository.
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
              hint="When you create a release, also git push the current branch."
            />
          </div>
        </div>
      )}
    </div>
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
