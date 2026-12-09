/**
 * 2.1.129 — M66 (Workflow Runs): a stand-in of the workspace's Workflow
 * projects for engine tests. Every test declaration is a Workflow project with
 * the declaration's name as its id and one release whose description has the
 * declaration's input kind and commit repository — so the start resolves the
 * project, reads its released description and executes that declaration.
 */
import type { WorkflowDeclaration } from '../../src/server/workflows/declaration.js';
import type { WorkflowDescriptionRead, WorkflowDescriptionSource } from '../../src/server/workflows/workflow-candidates.js';
import { DomainError } from '../../src/server/services/tags.js';

/** The marker SHA of the stand-in release. */
export const TEST_WORKFLOW_RELEASE_SHA = 'f'.repeat(40);
export const TEST_WORKFLOW_RELEASE = 'v1';

const ROOT_KIND_OF: Readonly<Record<string, string>> = { plan: 'plans', brief: 'briefs', patch: 'patches' };

/** A minimal description that passes the registry's rules for `decl`. */
export function testWorkflowDescription(decl: WorkflowDeclaration, over: Record<string, unknown> = {}): Record<string, unknown> {
  const kind = ROOT_KIND_OF[decl.workflow.input.kind] ?? decl.workflow.input.kind;
  return {
    $schema: 'c4s-workflow/1',
    description: `Test workflow ${decl.workflow.name}.`,
    inputs: { artifact: { type: 'artifact', kind } },
    commitRepository: decl.workflow.commitRepository,
    entry: 'work',
    nodes: {
      work: { type: 'context-agent', contextType: decl.roles[0]?.contextType ?? 'chat', prompt: 'Work.', result: { type: 'object', properties: {} } },
      save: { type: 'commit', subject: 'work' },
      done: { type: 'end' },
    },
    edges: [
      { from: 'work', port: 'next', to: 'save' },
      { from: 'save', port: 'next', to: 'done' },
    ],
    ...over,
  };
}

/** The source: each declaration a released Workflow project; `descriptions` overrides a project's description. */
export function testWorkflowSource(
  decls: readonly WorkflowDeclaration[],
  descriptions: Record<string, Record<string, unknown>> = {},
): WorkflowDescriptionSource {
  return {
    async read(workflowProject, version): Promise<WorkflowDescriptionRead> {
      const decl = decls.find((d) => d.workflow.name === workflowProject);
      if (!decl) return { kind: 'not-found' };
      const content = JSON.stringify(descriptions[workflowProject] ?? testWorkflowDescription(decl));
      if (version.kind === 'sha' && !TEST_WORKFLOW_RELEASE_SHA.startsWith(version.sha)) {
        throw new DomainError('RELEASE_CONTENT_UNAVAILABLE', `${version.sha} is no marker`);
      }
      if (version.kind === 'draft') return { kind: 'read', release: null, releaseSha: null, file: { kind: 'ok', content, truncated: false } };
      return { kind: 'read', release: TEST_WORKFLOW_RELEASE, releaseSha: TEST_WORKFLOW_RELEASE_SHA, file: { kind: 'ok', content, truncated: false } };
    },
  };
}
