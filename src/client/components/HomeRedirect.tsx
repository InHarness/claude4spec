import { useMemo } from 'react';
import { Navigate } from '@tanstack/react-router';
import { useConfig, useRoots } from '../hooks/useConfig.js';
import { useLastPage } from '../hooks/useLastPage.js';
import { usePages } from '../hooks/usePages.js';
import { resolveLandingTarget } from '../lib/landing.js';
import { hasPagesCapability, hasWorkflowCapability } from '../lib/capabilities.js';
import { HomeEmptyState, HomeNoPagesState } from './HomeEmptyState.js';
import { WorkflowGraphView } from './workflow/WorkflowGraphView.js';
import { WorkflowTemplatePicker } from './workflow/WorkflowTemplatePicker.js';

function promptNewPage() {
  window.dispatchEvent(new CustomEvent('c4s:new-page'));
}

/**
 * ui-view `home-redirect-empty-state` — route `/`, the landing (M02 `4dcvgivu`).
 * The chain is `resolveLandingTarget`'s; this component waits for the data a
 * remembered page validates against, then navigates (replacing the history
 * entry) or renders the empty state.
 *
 * 2.1.89: in a project without the capability `pages` the chain has two steps —
 * the last opened file of a root with a facade (the code root's file in a
 * Codebase project), else the `no-pages` state: `Select a file in the
 * sidebar.`, with no page-creation action.
 *
 * 2.1.129: in a project with the capability `workflow` the entry opens the
 * workflow graph view and the chain does not run.
 */
export function HomeRedirect() {
  const roots = useRoots();
  const { data: config, isLoading: rootsLoading } = useConfig();
  const capabilities = config?.capabilities;
  const hasPages = hasPagesCapability(capabilities);
  const [lastPage] = useLastPage();
  // 0.2.101: the landing tree is the BASE root's, found by its flag — `'pages'`
  // is only the default identifier of a project that never renamed it.
  const baseRootId = roots.find((r) => r.builtin)?.id ?? null;
  const { data: pagesTree = [] } = usePages(baseRootId);
  const { data: lastPageTree = [], isLoading: lastPageTreeLoading } = usePages(lastPage?.rootId ?? baseRootId);
  // A remembered page still validating (roots/lastPageTree not loaded yet) must not be treated
  // as invalid just because these queries default to `[]`/`false` while in flight — that race
  // would send a live remembered page to the fallback chain and never come back (Navigate unmounts
  // this component). Only decide once its own validating data has actually settled.
  // The config itself is waited for too: before it arrives `capabilities` is
  // undefined, which would read as a project with `pages` and flash the
  // pages-flavoured empty state in a Codebase project.
  const stillValidatingLastPage = rootsLoading || (!!lastPage && lastPageTreeLoading);
  const isWorkflow = hasWorkflowCapability(capabilities);
  const target = useMemo(() => {
    if (stillValidatingLastPage || isWorkflow) return undefined;
    return resolveLandingTarget({ lastPage, roots, pagesTree, lastPageTree, capabilities });
  }, [stillValidatingLastPage, isWorkflow, lastPage, roots, pagesTree, lastPageTree, capabilities]);
  if (isWorkflow) {
    // M69: the `empty` state carries the template choice and „Empty workflow”.
    return <WorkflowGraphView emptyContent={<WorkflowTemplatePicker />} />;
  }
  if (target === undefined) {
    return null;
  }
  if (target) {
    return <Navigate to="/space/$rootId/$" params={{ rootId: target.rootId, _splat: target.path }} replace />;
  }
  return (
    <main className="flex-1 flex flex-col min-w-0 h-full" style={{ background: 'var(--c-bg)' }}>
      {hasPages ? <HomeEmptyState onNewPage={promptNewPage} /> : <HomeNoPagesState />}
    </main>
  );
}
