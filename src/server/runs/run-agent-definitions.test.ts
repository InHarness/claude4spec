import { describe, expect, it } from 'vitest';
import {
  DEFAULT_RUN_AGENT_NAME,
  RUN_AGENT_DEFINITIONS,
  findRunAgentDefinition,
  runAgentDefinitionsOf,
  type RunAgentDefinition,
} from './run-agent-definitions.js';
import { PLAN_EXECUTION_AGENT } from './plan-execution-agent.js';
import { CATALOG, HUMAN_DECISION_TAG } from '../operations/catalog.js';
import { registerCoreOperations } from '../operations/core-operations.js';

registerCoreOperations();

const def = (name: string): RunAgentDefinition => ({ name, version: '1', content: '', minC4sVersion: '2.1.67' });

/** M55 (2.1.92, Domain "Definicje agenta Runu") — the package's definitions, their selection and the rules of their version. */
describe('Run agent definitions (M55)', () => {
  it('are the package constants, keyed by a unique name; the default is the built-in "plan-execution"', () => {
    expect(DEFAULT_RUN_AGENT_NAME).toBe('plan-execution');
    expect(Object.isFrozen(RUN_AGENT_DEFINITIONS)).toBe(true);
    expect(findRunAgentDefinition(DEFAULT_RUN_AGENT_NAME)).toBe(PLAN_EXECUTION_AGENT);
    for (const [key, definition] of Object.entries(RUN_AGENT_DEFINITIONS)) expect(definition.name).toBe(key);
  });

  it('refuse a duplicate name at load', () => {
    expect(() => runAgentDefinitionsOf([def('a'), def('b'), def('a')])).toThrow(/duplicate Run agent definition name 'a'/);
  });

  it('find a definition by its own name only — no Object.prototype key, no unknown name', () => {
    const defs = runAgentDefinitionsOf([def('a')]);
    expect(findRunAgentDefinition('a', defs)?.name).toBe('a');
    for (const name of ['b', 'constructor', 'toString', '__proto__', 'hasOwnProperty']) {
      expect(findRunAgentDefinition(name, defs), name).toBeUndefined();
    }
  });

  it('every definition\'s content names every operation tagged decyzja-czlowieka — a catalog change raises every version', () => {
    const tagged = CATALOG.listTagged(HUMAN_DECISION_TAG).map((op) => op.name);
    expect(tagged.length).toBeGreaterThan(0);
    for (const definition of Object.values(RUN_AGENT_DEFINITIONS)) {
      for (const name of tagged) {
        expect(definition.content, `${definition.name}: ${name}`).toMatch(new RegExp(`\\b${name}\\b`));
      }
    }
  });
});
