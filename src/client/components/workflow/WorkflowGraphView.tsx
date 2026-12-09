/**
 * 2.1.129 — ui-view `workflow-graph` (M70): the view a project with the
 * capability `workflow` opens on `/` (`home-redirect-empty-state`). This is the
 * mount point the landing renders; the graph itself (the read-only graph of the
 * description, its errors and the `empty` state with the template cards of M69)
 * is delivered by the unit of the graph view, which fills this component.
 */
export function WorkflowGraphView() {
  return (
    <main
      className="flex-1 flex flex-col min-w-0 h-full"
      style={{ background: 'var(--c-bg)' }}
      data-testid="workflow-graph"
      aria-label="Workflow graph"
    />
  );
}
