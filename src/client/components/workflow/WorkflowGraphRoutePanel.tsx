import { WorkflowNodeExplorer } from './WorkflowNodeExplorer.js';

/**
 * 2.1.149 (M70, `m70-requires-m50`, L5 `7406yrvs`) — M70's entry in the
 * shell's `Panel trasy` slot, shown only on the workflow description graph
 * (ui-view `workflow-graph`, `/workflow`): the node explorer (M70
 * `51rpkzym`) with the settings of the node selected on the graph.
 */
export function WorkflowGraphRoutePanel() {
  return (
    <div className="py-1" data-workflow-route-panel="">
      <div
        className="px-3 text-[10px] uppercase tracking-wider font-mono font-semibold pb-1"
        style={{ color: 'var(--c-subtle)' }}
      >
        Node
      </div>
      <WorkflowNodeExplorer />
    </div>
  );
}
