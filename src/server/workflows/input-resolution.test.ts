/**
 * 2.1.129 — M66 (Workflow Runs): the input resolution (`zayvd1h0`) — the
 * engine's internal third operation, which turns the id of a Workflow project,
 * an artifact and an optional artifact project into the artifact's kind key,
 * project and file by the `inputs` of the description of the project's latest
 * release, with that release's name and marker SHA; an unresolvable input is
 * `WORKFLOW_INPUT_INVALID`, an unavailable description the registry's reason.
 */
import { describe, expect, it } from 'vitest';
import { relativeArtifactPath } from './declaration.js';
import {
  WORKFLOW_INPUT_INVALID,
  WorkflowInputInvalidError,
  WorkflowInputRefusalError,
  resolveDescriptionInput,
  resolveWorkflowInput,
  type WorkflowInputResolutionContext,
  type WorkflowInputResolutionRequest,
} from './input-resolution.js';
import type { WorkflowDescriptionSource } from './workflow-candidates.js';
import { DomainError } from '../services/tags.js';

const SHA = 'a'.repeat(40);

const description = (input: Record<string, unknown>, over: Record<string, unknown> = {}): Record<string, unknown> => ({
  $schema: 'c4s-workflow/1',
  description: 'Test workflow.',
  inputs: { artifact: { type: 'artifact', ...input } },
  commitRepository: 'spec',
  entry: 'work',
  nodes: {
    work: { type: 'context-agent', contextType: 'chat', prompt: 'Work.', result: { type: 'object', properties: {} } },
    save: { type: 'commit', subject: 'work' },
    done: { type: 'end' },
  },
  edges: [
    { from: 'work', port: 'next', to: 'save' },
    { from: 'save', port: 'next', to: 'done' },
  ],
  ...over,
});

const DESCRIPTIONS: Record<string, Record<string, unknown>> = {
  'local-flow': description({ kind: 'plans' }),
  'run-flow': description({ kind: 'briefs', project: 'run' }),
  'param-flow': description({ kind: 'patches', project: 'param' }),
  'broken-flow': { $schema: 'nope' },
  'odd-flow': description(
    { kind: 'plans' },
    {
      nodes: {
        work: { type: 'context-agent', contextType: 'no-such-context-type', prompt: 'Work.', result: { type: 'object', properties: {} } },
        save: { type: 'commit', subject: 'work' },
        done: { type: 'end' },
      },
    },
  ),
};

const source = (opts: { unreleased?: string[]; dangling?: string[] } = {}): WorkflowDescriptionSource => ({
  async read(workflowProject, version) {
    const desc = DESCRIPTIONS[workflowProject];
    if (!desc) return { kind: 'not-found' };
    if (opts.unreleased?.includes(workflowProject)) return { kind: 'not-released' };
    if (opts.dangling?.includes(workflowProject)) throw new DomainError('RELEASE_CONTENT_UNAVAILABLE', 'marker out of history');
    expect(version).toEqual({ kind: 'latest' });
    return { kind: 'read', release: 'v3', releaseSha: SHA, file: { kind: 'ok', content: JSON.stringify(desc), truncated: false } };
  },
});

const ctx: WorkflowInputResolutionContext = { projectId: 'app', source: source() };

async function refusal(request: WorkflowInputResolutionRequest, at: WorkflowInputResolutionContext = ctx): Promise<WorkflowInputRefusalError> {
  try {
    await resolveWorkflowInput(at, request);
  } catch (err) {
    expect(err).toBeInstanceOf(WorkflowInputRefusalError);
    return err as WorkflowInputRefusalError;
  }
  throw new Error('expected a refusal of the input resolution');
}

describe('input resolution (M66 zayvd1h0)', () => {
  it('[section:zayvd1h0] returns the kind key, the project and the file by the description\'s `inputs`, with the latest release and its marker', async () => {
    const local = await resolveWorkflowInput(ctx, { workflow: 'local-flow', artifact: 'rollout.md' });
    expect(local).toMatchObject({ kind: 'plans', projectId: 'app', path: 'rollout.md', release: 'v3', releaseSha: SHA });
    expect(local.description.inputs).toEqual({ artifact: { type: 'artifact', kind: 'plans' } });
    expect(await resolveWorkflowInput(ctx, { workflow: 'param-flow', artifact: 'a/fix.md', artifactProjectId: 'spec-a' })).toMatchObject({
      kind: 'patches',
      projectId: 'spec-a',
      path: 'a/fix.md',
      release: 'v3',
      releaseSha: SHA,
    });
  });

  it('[section:zayvd1h0] a `run` input (or one without `project`) takes the run project; naming the same project is accepted', async () => {
    expect(await resolveWorkflowInput(ctx, { workflow: 'run-flow', artifact: './b.md', artifactProjectId: 'app' })).toMatchObject({
      kind: 'briefs',
      projectId: 'app',
      path: 'b.md',
    });
    expect(await resolveWorkflowInput(ctx, { workflow: 'local-flow', artifact: 'p.md', artifactProjectId: 'app' })).toMatchObject({ projectId: 'app' });
  });

  it('[section:zayvd1h0] an id outside the workflow registry is WORKFLOW_INPUT_INVALID', async () => {
    for (const workflow of ['missing-flow', '']) {
      const err = await refusal({ workflow, artifact: 'a.md' });
      expect(err).toBeInstanceOf(WorkflowInputInvalidError);
      expect(err.code).toBe(WORKFLOW_INPUT_INVALID);
      expect(err.message).toMatch(/not in the workflow registry/);
    }
    expect((await refusal({ workflow: 'local-flow', artifact: 'a.md' }, { projectId: 'app' })).code).toBe(WORKFLOW_INPUT_INVALID);
  });

  it('[section:zayvd1h0] an artifact that does not match `inputs` is WORKFLOW_INPUT_INVALID', async () => {
    expect((await refusal({ workflow: 'run-flow', artifact: 'b.md', artifactProjectId: 'other' })).message).toMatch(/run project app/);
    expect((await refusal({ workflow: 'local-flow', artifact: 'b.md', artifactProjectId: 'other' })).code).toBe(WORKFLOW_INPUT_INVALID);
    expect((await refusal({ workflow: 'param-flow', artifact: 'b.md' })).message).toMatch(/--input-project/);
    for (const artifact of ['', '/abs/rollout.md', '../rollout.md', 'a//b.md', 'rollout.txt', 'a\\b.md']) {
      const err = await refusal({ workflow: 'local-flow', artifact });
      expect(err.code).toBe(WORKFLOW_INPUT_INVALID);
      expect(err.message).toMatch(/does not match the input of workflow local-flow/);
    }
  });

  it('[section:zayvd1h0] the registry\'s availability conditions refuse with the local start\'s reasons', async () => {
    expect((await refusal({ workflow: 'local-flow', artifact: 'a.md' }, { projectId: 'app', source: source({ unreleased: ['local-flow'] }) })).code).toBe(
      'WORKFLOW_NOT_RELEASED',
    );
    expect((await refusal({ workflow: 'local-flow', artifact: 'a.md' }, { projectId: 'app', source: source({ dangling: ['local-flow'] }) })).code).toBe(
      'RELEASE_CONTENT_UNAVAILABLE',
    );
    expect((await refusal({ workflow: 'broken-flow', artifact: 'a.md' })).code).toBe('WORKFLOW_DESCRIPTION_INVALID');
  });

  it('[section:zayvd1h0] a node whose contextType the run project lacks is no refusal: run conditions are checked before each instance', async () => {
    const noCapability: WorkflowInputResolutionContext = { projectId: 'app', capabilities: { has: () => false }, source: source() };
    expect(await resolveWorkflowInput(noCapability, { workflow: 'odd-flow', artifact: 'a.md' })).toMatchObject({ kind: 'plans', projectId: 'app', path: 'a.md' });
  });

  it('[section:zayvd1h0] the file rule is a relative POSIX markdown path in the root of the kind', () => {
    expect(resolveDescriptionInput('f', { inputs: { a: { type: 'artifact', kind: 'plans' } } }, 'app', { artifact: 'x/y.md' })).toEqual({
      kind: 'plans',
      projectId: 'app',
      path: 'x/y.md',
    });
    expect(relativeArtifactPath('a/b.md')).toBe('a/b.md');
    expect(relativeArtifactPath('./b.md')).toBe('b.md');
    expect(relativeArtifactPath('C:/b.md')).toBeNull();
    expect(relativeArtifactPath('a/./b.md')).toBeNull();
  });
});
