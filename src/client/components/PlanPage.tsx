import { useCallback, useRef, useState } from 'react';
import { Pencil } from 'lucide-react';
import { ActionBar } from '../host-ui-kit/actions/ActionBar.js';
import { ApiError } from '../lib/api-core.js';
import { requestChatPrefill } from '../chat/chatPrefill.js';
import { useChatStore } from '../state/chat.js';
import {
  usePlan,
  usePlanLastThread,
  usePlanVersions,
  useSavePlan,
  useCreateThreadFromPlan,
  useUpdatePlanTitle,
  useSetPlanApplied,
} from '../hooks/usePlan.js';
import { useArtifactThreads } from '../hooks/useArtifactThreads.js';
import { PlanEditor } from './PlanEditor.js';
import { ArtifactThreadsPanel } from './ArtifactThreadsPanel.js';
import { FileVersionHistory } from './FileVersionHistory.js';
import { ButtonGroup } from './ButtonGroup.js';
import { SegmentedControl } from './SegmentedControl.js';
import { OutlineButton } from './OutlineButton.js';
import { useOutlineStore } from '../state/outline.js';
import { stem } from '../lib/artifact-path.js';
import { withFrontmatterOf } from '../lib/artifact-frontmatter.js';
import { AppliedBadge } from './AppliedBadge.js';
import { PlanWorkflowRunBadges, planWorkflowInput, useHasPlanWorkflowRuns } from './workflow-runs/PlanWorkflowRunActions.js';
import { useRunWorkflow } from './workflow-runs/RunWorkflowAction.js';
import { Badge } from '../host-ui-kit/actions/Badge.js';
import { useUnsavedEditsSource } from '../tiptap/unsavedEdits.js';

interface Props {
  planPath: string;
}

/**
 * 0.1.138: running a plan is a pure chat workflow. Both footer buttons take the
 * SAME backend path (`POST /api/plans/:slug/create-thread` → new thread with
 * `plan_path` attached) and differ only in the draft they drop into the
 * composer. Nothing is auto-sent — the user edits and sends it themselves.
 */
const RUN_PLAN_PROMPT = 'Execute the attached plan';
const ANALYSE_PLAN_PROMPT = 'Analyse the plan 3 times';

/**
 * 0.1.139: the page went multi-panel, at parity with the brief detail page —
 * artifact / threads / version history, collapsed into a switcher the same way
 * `BriefDetail` and `PatchDetail` collapse theirs. The plan↔thread relation
 * used to be a "Used by N threads" badge with a dropdown wedged into the top
 * bar; it is a real panel now.
 *
 * Compare (a version-to-version diff panel) went with it: `<FileVersionHistory />`
 * answers the same question — what changed, and when — and the spec had already
 * dropped Compare (D1) before this release.
 */
/*
 * 2.1.28 (M10 Host UI Kit slice `0dy3js11`): the footer is the catalog
 * `ActionBar` — M10 passes action descriptions, never bar markup. The threads
 * panel (`ArtifactThreadsPanel`) and the version history (`FileVersionHistory`)
 * are the slice's two recorded DŁUG entries, not rebuilt in this window.
 */
type PlanView = 'plan' | 'threads' | 'history';

/** 2.1.100: the read of the plan answered `404 PLAN_NOT_FOUND`. */
function isPlanNotFound(err: unknown): boolean {
  return err instanceof ApiError && (err.code === 'PLAN_NOT_FOUND' || err.status === 404);
}

export function PlanPage({ planPath }: Props) {
  // 2.1.48 (M36 `r2nekhf5`): the detail route's default projection — the WHOLE
  // plan file whatever its length, no budget, no window, no `truncated`. Save
  // replaces the whole file, so anything less would write a cut copy back.
  const { data: plan, isLoading, error: planError, refetch: refetchPlan } = usePlan(planPath);
  const savePlan = useSavePlan();
  const createThread = useCreateThreadFromPlan();
  const updateTitle = useUpdatePlanTitle();
  const setApplied = useSetPlanApplied();
  // 2.1.129 (M66 L5 `k4f5501k`): `Run workflow…` opens the engine's
  // `workflow-run-place` window with this plan as the input, any workflow.
  const { runWorkflow, opening: workflowWindowOpening } = useRunWorkflow();
  // 2.2.8 (M66 `9n0avtp1`): gone in a project without the subject `plans`.
  const hasPlanWorkflowRuns = useHasPlanWorkflowRuns();
  // 0.1.139: the generic artifact listing — one query shared with the brief and
  // patch panels, not a plan-specific projection.
  const threadsQuery = useArtifactThreads('plan', planPath);
  const { data: lastThreadId = null } = usePlanLastThread(planPath);
  // currentVersion isn't part of the generic artifact detail response (no
  // stored column backs it anymore) — derive it from the version log's most
  // recent entry (listVersions sorts DESC). A fresh plan with no entry yet is `v1`.
  const { data: versionsData } = usePlanVersions(planPath);
  const currentVersion = versionsData?.versions[0]?.version ?? 1;
  const editor = useOutlineStore((s) => s.editor);
  const setChatThreadId = useChatStore((s) => s.setChatThreadId);
  const setChatOpen = useChatStore((s) => s.setChatOpen);
  /** Guards against a second create-thread before `isPending` has re-rendered. */
  const runInFlightRef = useRef(false);

  const [dirtyContent, setDirtyContent] = useState<string | null>(null);
  // 2.1.22 (M20 `m20l11sc`): a plan is saved by hand — a plugin-driven document
  // reload waits until the buffer is saved or discarded.
  useUnsavedEditsSource(() => dirtyContent !== null && dirtyContent !== plan?.body);
  const [view, setView] = useState<PlanView>('plan');
  const [error, setError] = useState<string | null>(null);
  // 2.1.48 (M02 `m02octconc`): a `409 PLAN_CONFLICT` on Save — the file changed
  // on disk since the edit began. An inline banner whose only action is
  // "Reload"; there is no "Override" and nothing is written.
  const [conflict, setConflict] = useState(false);
  const [editingTitle, setEditingTitle] = useState(false);
  const [titleDraft, setTitleDraft] = useState('');

  // 0.2.104 — the hash the user's edit is based on, captured the moment the
  // editor turns dirty. Save sends THIS, not `plan.hash`: a `plan:updated`
  // refetch mid-edit replaces `plan.hash` with the agent's newer hash, and
  // sending that one would let a stale buffer silently overwrite the agent's
  // write. With the base hash the server answers `409 PLAN_CONFLICT` instead,
  // and the buffer survives until the user discards it.
  const baseHashRef = useRef<string | null>(null);
  // The newest hash this page knows the file to have: the server copy after
  // every refetch, moved forward at once by the page's OWN writes (Save, title,
  // applied) with the hash the server returned — so neither a keystroke right
  // after a save (before the refetch lands) nor a rename mid-edit is mistaken
  // for somebody else's write.
  const knownHashRef = useRef<string | null>(null);
  const serverHash = plan?.hash ?? null;
  const lastServerHashRef = useRef<string | null>(null);
  if (serverHash !== lastServerHashRef.current) {
    lastServerHashRef.current = serverHash;
    knownHashRef.current = serverHash;
  }
  /** A write of this page moved the file from `from` to `to`; the edit's base
   *  follows only if it was based on `from` (nothing foreign in between). */
  const adoptOwnWrite = useCallback((from: string | null, to: string) => {
    if (knownHashRef.current === from) knownHashRef.current = to;
    if (baseHashRef.current !== null && baseHashRef.current === from) baseHashRef.current = to;
  }, []);
  const handleEditorChange = useCallback((md: string, dirty: boolean) => {
    if (!dirty) {
      baseHashRef.current = null;
      setDirtyContent(null);
      return;
    }
    if (baseHashRef.current === null) baseHashRef.current = knownHashRef.current;
    setDirtyContent(md);
  }, []);
  const handleDiscard = useCallback(() => {
    baseHashRef.current = null;
    setDirtyContent(null);
    setError(null);
    setConflict(false);
  }, []);
  /** The conflict banner's "Reload": the latest file from disk replaces the buffer. */
  const handleReload = useCallback(async () => {
    const reloaded = await refetchPlan();
    if (reloaded.isError) {
      // The buffer stays: without the latest copy there is nothing to replace it with.
      setError(reloaded.error instanceof Error ? reloaded.error.message : String(reloaded.error));
      return;
    }
    baseHashRef.current = null;
    setDirtyContent(null);
    setError(null);
    setConflict(false);
  }, [refetchPlan]);

  const handleSave = useCallback(async () => {
    if (!plan || dirtyContent === null) return;
    try {
      const expectedHash = baseHashRef.current ?? knownHashRef.current ?? plan.hash;
      const saved = await savePlan.mutateAsync({
        planPath: plan.path,
        // The editor holds the body only; `PUT .../content` replaces the whole
        // file. Carry the original frontmatter across or the save is rejected.
        content: withFrontmatterOf(plan.content, dirtyContent),
        expectedHash,
      });
      adoptOwnWrite(expectedHash, saved.hash);
      baseHashRef.current = null;
      setDirtyContent(null);
      setError(null);
      setConflict(false);
    } catch (err) {
      if (err instanceof ApiError && err.code === 'PLAN_CONFLICT') {
        // The banner is the only message: an earlier failure's text goes.
        setError(null);
        setConflict(true);
        return;
      }
      setError(err instanceof Error ? err.message : String(err));
    }
  }, [plan, dirtyContent, savePlan, adoptOwnWrite]);

  const runWithPrompt = useCallback(
    async (prompt: string) => {
      if (!plan) return;
      // `createThread.isPending` only flips on the next render, so two clicks
      // landing in the same tick (Run plan, then Analyse plan) would each POST
      // create-thread and leave one of the two new threads orphaned. The ref
      // closes that window.
      if (runInFlightRef.current) return;
      runInFlightRef.current = true;
      try {
        // Always a NEW thread with the plan attached (plan_path reference — the
        // plan body is never copied into the thread). Query invalidation is
        // handled by useCreateThreadFromPlan.
        const { threadId } = await createThread.mutateAsync({ planPath: plan.path });
        setError(null);
        setChatThreadId(threadId);
        setChatOpen(true);
        // The draft is editable and NOT sent — ChatOverlay holds the prompt
        // across the thread switch above (see its pendingPrefillRef).
        requestChatPrefill({ prompt, autoSend: false });
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err));
      } finally {
        runInFlightRef.current = false;
      }
    },
    [plan, createThread, setChatThreadId, setChatOpen],
  );

  /** The header's display name — also the seed for the rename input. A plan
   *  written by an agent can land with no `title` key at all, in which case
   *  both fall back to the filename rather than to `undefined` (which would
   *  make the input uncontrolled and throw on `.trim()` when saved). */
  const displayTitle = plan ? plan.frontmatter.title || stem(plan.path) : '';

  const handleStartEditTitle = useCallback(() => {
    if (!plan) return;
    setTitleDraft(displayTitle);
    setEditingTitle(true);
  }, [plan, displayTitle]);

  const handleSaveTitle = useCallback(async () => {
    if (!plan) return;
    const next = titleDraft.trim();
    if (!next || next === displayTitle) {
      setEditingTitle(false);
      return;
    }
    try {
      const from = knownHashRef.current;
      const written = await updateTitle.mutateAsync({ planPath: plan.path, title: next });
      adoptOwnWrite(from, written.hash);
      setEditingTitle(false);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }, [plan, titleDraft, displayTitle, updateTitle, adoptOwnWrite]);

  const handleToggleApplied = useCallback(async () => {
    if (!plan) return;
    const from = knownHashRef.current;
    try {
      const written = await setApplied.mutateAsync({
        planPath,
        applied: plan.frontmatter.applied !== true,
      });
      adoptOwnWrite(from, written.hash);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }, [plan, planPath, setApplied, adoptOwnWrite]);

  const handleOpenThread = useCallback(
    (threadId: string) => {
      setChatThreadId(threadId);
      setChatOpen(true);
    },
    [setChatThreadId, setChatOpen],
  );

  /** Threads panel's "New conversation" — same attach path as Run/Analyse, no draft. */
  const handleNewThread = useCallback(async () => {
    if (!plan) return;
    try {
      const { threadId } = await createThread.mutateAsync({ planPath: plan.path });
      setError(null);
      handleOpenThread(threadId);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }, [plan, createThread, handleOpenThread]);

  // 2.1.100 (M10): state `plan-not-found` — no plan file under the route's slug
  // in this project (`404 PLAN_NOT_FOUND`): the text alone, no artifact panel,
  // no threads panel, no version history.
  if (!plan && isPlanNotFound(planError)) {
    return (
      <div className="flex-1 flex items-center justify-center px-10" data-state="plan-not-found">
        <div className="text-[13px]" style={{ color: 'var(--c-muted)' }}>
          This plan does not exist in this project.
        </div>
      </div>
    );
  }

  if (isLoading || !plan) {
    return (
      <div className="flex-1 flex items-center justify-center px-10">
        <div className="text-[13px]" style={{ color: 'var(--c-muted)' }}>
          {isLoading ? 'Loading plan…' : 'Plan not found'}
        </div>
      </div>
    );
  }

  const applied = plan.frontmatter.applied === true;
  const isDirty = dirtyContent !== null && dirtyContent !== plan.body;
  const displayContent = dirtyContent ?? plan.body;
  const canExecute = plan.body.trim().length > 0;

  return (
    <div className="flex-1 flex flex-col min-w-0 min-h-0">
      <header
        className="flex items-center gap-2 px-5 py-2.5"
        style={{ borderBottom: '1px solid var(--c-hair)', background: 'var(--c-bg)' }}
      >
        <div className="flex items-center gap-2 min-w-0">
          {editingTitle ? (
            <input
              type="text"
              value={titleDraft}
              autoFocus
              onChange={(e) => setTitleDraft(e.target.value)}
              onBlur={handleSaveTitle}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  void handleSaveTitle();
                } else if (e.key === 'Escape') {
                  setEditingTitle(false);
                }
              }}
              placeholder={plan.path}
              className="text-[13px] font-semibold bg-transparent outline-none"
              style={{
                color: 'var(--c-ink)',
                borderBottom: '1px solid var(--c-accent)',
                minWidth: 220,
              }}
            />
          ) : (
            <button
              onClick={handleStartEditTitle}
              className="text-[13px] font-semibold btn-ghost rounded px-1 py-0.5 inline-flex items-center gap-1.5"
              style={{ color: 'var(--c-ink)' }}
              title="Click to rename plan"
            >
              <span className="truncate" style={{ maxWidth: 360 }}>
                {displayTitle}
              </span>
              <Pencil size={10} style={{ color: 'var(--c-subtle)' }} />
            </button>
          )}
          {/* 2.1.40: a read-only value — the catalog `Badge` (`v1` for a fresh plan). */}
          <Badge label={`Plan v${currentVersion}`} mono small foreground="var(--c-muted)" />
          {/* 0.2.14: the plan's execution flag. Three actors set it: the agent that
              ran the plan (through `mark_plan_applied`), the user here, and
              (2.1.113, M10 `m10appl0`) the loop of the workflow `plan-execution`
              by its closing action, on its input plan only. This toggle is the
              ONLY way back to `pending`, which is why it lives here and not in
              the tiptap. */}
          <button
            onClick={() => void handleToggleApplied()}
            disabled={setApplied.isPending}
            className="btn-ghost rounded px-0.5 py-0.5 inline-flex items-center"
            style={{ opacity: setApplied.isPending ? 0.5 : 1 }}
            title={
              applied
                ? 'Applied to the specification — click to mark pending again.'
                : 'Not applied yet — click to declare it applied (the agent that executes it, or the plan-execution workflow after a clean review, sets it too). Nothing verifies this against the spec.'
            }
          >
            <AppliedBadge applied={applied} />
          </button>
          {/* 2.1.129 (M66 `k4f5501k`; M63 `sfwtdmhw` brings nothing here — its
              `Apply plan` is gone): the header's place for the workflow engine —
              the badge of the plan's last run (local or Remote Run, any
              workflow) and `Cancel` beside a Remote Run that is not final. */}
          <PlanWorkflowRunBadges planPath={plan.path} />
        </div>
        <span className="flex-1" />
        <SegmentedControl
          value={view}
          onChange={setView}
          options={[
            { value: 'plan', label: 'Plan' },
            { value: 'threads', label: 'Threads' },
            { value: 'history', label: 'History' },
          ]}
        />
        {editor && (
          <ButtonGroup>
            <OutlineButton />
          </ButtonGroup>
        )}
      </header>

      {conflict ? (
        <div
          role="alert"
          data-testid="plan-conflict-banner"
          className="px-5 py-2 text-[12px] flex items-center justify-between"
          style={{
            background: 'rgba(179, 58, 58, 0.08)',
            color: '#b33a3a',
            borderBottom: '1px solid var(--c-hair)',
          }}
        >
          <span>Plan was modified elsewhere. Reload to see the latest content.</span>
          <button
            onClick={() => void handleReload()}
            className="px-2 py-0.5 rounded text-[11.5px]"
            style={{ background: '#b33a3a', color: '#fff' }}
          >
            Reload
          </button>
        </div>
      ) : null}

      {error ? (
        <div
          className="px-5 py-2 text-[12px]"
          style={{
            background: 'rgba(179, 58, 58, 0.08)',
            color: '#b33a3a',
            borderBottom: '1px solid var(--c-hair)',
          }}
        >
          {error}
        </div>
      ) : null}

      <div className="flex-1 flex min-w-0 min-h-0">
        <div className="flex-1 flex flex-col min-w-0 min-h-0">
          {view === 'plan' ? (
            <>
              <PlanEditor
                content={displayContent}
                onChange={handleEditorChange}
                currentPage={`/plans/${plan.path}`}
              />
              {(isDirty || canExecute) && (
                <ActionBar
                  status={isDirty ? 'Unsaved changes' : undefined}
                  actions={[
                    ...(isDirty
                      ? [
                          {
                            key: 'discard',
                            label: 'Discard',
                            variant: 'ghost' as const,
                            disabled: savePlan.isPending,
                            onClick: handleDiscard,
                          },
                          {
                            key: 'save',
                            label: savePlan.isPending ? 'Saving…' : 'Save',
                            variant: 'primary' as const,
                            disabled: savePlan.isPending,
                            onClick: handleSave,
                          },
                        ]
                      : []),
                    ...(canExecute
                      ? [
                          {
                            key: 'analyse',
                            label: 'Analyse plan',
                            variant: 'secondary' as const,
                            disabled: createThread.isPending,
                            title:
                              'Open a new thread with this plan attached and draft the analysis prompt',
                            onClick: () => void runWithPrompt(ANALYSE_PLAN_PROMPT),
                          },
                          ...(hasPlanWorkflowRuns
                            ? [
                                {
                                  key: 'run-workflow',
                                  label: 'Run workflow…',
                                  variant: 'secondary' as const,
                                  disabled: workflowWindowOpening,
                                  title: 'Choose a workflow to run on this plan, and where',
                                  onClick: () => void runWorkflow(planWorkflowInput(plan.path)),
                                },
                              ]
                            : []),
                          {
                            key: 'run',
                            label: 'Run plan',
                            variant: 'primary' as const,
                            disabled: createThread.isPending,
                            title:
                              'Open a new thread with this plan attached and draft the run prompt',
                            onClick: () => void runWithPrompt(RUN_PLAN_PROMPT),
                          },
                        ]
                      : []),
                  ]}
                />
              )}
            </>
          ) : view === 'threads' ? (
            <ArtifactThreadsPanel
              title="Attached threads"
              emptyHint='Click "New conversation" to start one with this plan attached.'
              threads={threadsQuery.threads}
              onOpen={handleOpenThread}
              onCreate={() => void handleNewThread()}
              creating={createThread.isPending}
              loading={threadsQuery.isPending}
              hasMore={threadsQuery.hasNextPage}
              loadingMore={threadsQuery.isFetchingNextPage}
              onLoadMore={() => void threadsQuery.fetchNextPage()}
              lastThreadId={lastThreadId}
            />
          ) : (
            <FileVersionHistory kind="plan" path={plan.path} />
          )}
        </div>
      </div>

    </div>
  );
}
