/**
 * 2.2.26 (M22 `1mr6c6fq`; M69 `czqzscsb`, `0pcdt4br`): M22 requires
 * `pages | sources`, so a Workflow project (subject `workflow` alone) does not
 * mount the module, while Specification and Codebase do. The settings card side
 * (`#external-skills` absent in Workflow) is tested in the client's
 * `components/settings/catalog.test.ts`.
 */
import { describe, it, expect } from 'vitest';
import { capabilitiesOfProjectType } from './external-skills-service.js';
import { moduleMounted } from '../project-types/module-requirements.js';

const capsOf = (slug: string): ReadonlySet<string> => {
  const caps = capabilitiesOfProjectType(slug);
  if (!caps) throw new Error(`project type ${slug} is not registered`);
  return caps;
};

describe('M22 is mounted only with `pages | sources` (2.2.26)', () => {
  it('[ac:ac-projekt-workflow-nie-ma-karty-externa] a Workflow project does not mount M22; Spec and Codebase do', () => {
    expect(moduleMounted(capsOf('workflow'), 'M22')).toBe(false);
    for (const slug of ['spec', 'codebase']) expect(moduleMounted(capsOf(slug), 'M22'), slug).toBe(true);
  });
});
