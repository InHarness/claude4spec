/**
 * 2.1.113 — M63 L17 (`ks6yu53l`) and L19 (`gwwpggbk`): the two keys of the
 * project config (`planExecution.review`, `planExecution.maxRounds`) in the
 * field registry, and the module's requirement `pages`: a project without it
 * has neither the keys nor the workflow.
 */
import { describe, expect, it } from 'vitest';
import { STATIC_FIELD_REGISTRY } from '../settings/registry.js';
import { projectCapabilitySet } from '../project-types/capabilities.js';
import { MODULE_REQUIREMENTS } from '../project-types/module-requirements.js';
import { findWorkflow, WORKFLOW_REGISTRY } from '../workflows/registry.js';
import { PLAN_EXECUTION_WORKFLOW, PLAN_EXECUTION_WORKFLOW_NAME } from './workflow.js';

describe('M63 settings keys and the requirement `pages` (2.1.113)', () => {
  it('[section:ks6yu53l] planExecution.review (boolean, true) and planExecution.maxRounds (integer, 2, 1..10) are registered, per-operation, writable through the API, requiring pages', () => {
    const review = STATIC_FIELD_REGISTRY.get('planExecution.review');
    const maxRounds = STATIC_FIELD_REGISTRY.get('planExecution.maxRounds');
    expect(review).toMatchObject({ type: 'boolean', default: true, effect: 'per-operation', resumeLock: false, apiWritable: true });
    expect(maxRounds).toMatchObject({ type: 'integer', default: 2, effect: 'per-operation', resumeLock: false, apiWritable: true });
    expect(review?.requires).toEqual(['pages']);
    expect(maxRounds?.requires).toEqual(['pages']);
    const inactive = STATIC_FIELD_REGISTRY.inactiveKeys(projectCapabilitySet(['code-root']));
    expect(inactive).toContain('planExecution.review');
    expect(inactive).toContain('planExecution.maxRounds');
  });

  it('[section:gwwpggbk] the module requires pages; the workflow does not exist in a project without it', () => {
    expect(MODULE_REQUIREMENTS.M63).toEqual(['pages']);
    expect(PLAN_EXECUTION_WORKFLOW.requires).toEqual(['pages']);
    expect(WORKFLOW_REGISTRY.has(PLAN_EXECUTION_WORKFLOW_NAME)).toBe(true);
    expect(findWorkflow(PLAN_EXECUTION_WORKFLOW_NAME, projectCapabilitySet(['code-root', 'code-write']))).toBeNull();
  });
});
