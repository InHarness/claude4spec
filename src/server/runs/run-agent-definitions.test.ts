import { describe, expect, it } from 'vitest';
import {
  DEFAULT_RUN_AGENT_NAME,
  RUN_AGENT_DEFINITIONS,
  findRunAgentDefinition,
  processArgvOf,
  runAgentDefinitionsOf,
  runRequestAgentOf,
  runTimeoutMinutesOf,
  type RunAgentDefinition,
} from './run-agent-definitions.js';
import { PLAN_EXECUTION_AGENT } from './plan-execution-agent.js';
import { PROMPT_EXECUTION_AGENT } from './prompt-execution-agent.js';
import {
  BRIEF_IMPLEMENTATION_AGENT,
  BRIEF_IMPLEMENTATION_MIN_C4S_VERSION,
  BRIEF_IMPLEMENTATION_PROCESS,
} from './brief-implementation-agent.js';
import { CATALOG, HUMAN_DECISION_TAG } from '../operations/catalog.js';
import { registerCoreOperations } from '../operations/core-operations.js';
import { compareVersions } from './run-remote.js';

registerCoreOperations();

const def = (name: string): RunAgentDefinition => ({ name, version: '1', inputKind: 'owijka', content: '', minC4sVersion: '2.1.67' });

/** M55 (2.1.92, Domain "Definicje agenta Runu"; 2.1.109 L21) — the package's definitions, their selection and the rules of their version. */
describe('Run agent definitions (M55)', () => {
  it('are the package constants, keyed by a unique name; the default is the built-in "plan-execution"', () => {
    expect(DEFAULT_RUN_AGENT_NAME).toBe('plan-execution');
    expect(Object.isFrozen(RUN_AGENT_DEFINITIONS)).toBe(true);
    expect(findRunAgentDefinition(DEFAULT_RUN_AGENT_NAME)).toBe(PLAN_EXECUTION_AGENT);
    for (const [key, definition] of Object.entries(RUN_AGENT_DEFINITIONS)) expect(definition.name).toBe(key);
  });

  it('2.1.109 (`c6n15wxj`), 2.1.113: the built-in definitions are the ones the L21 sections declare — plan-execution (M63), prompt-execution (M67) and brief-implementation (M65)', () => {
    expect(Object.keys(RUN_AGENT_DEFINITIONS)).toEqual(['plan-execution', 'prompt-execution', 'brief-implementation']);
    expect(findRunAgentDefinition('prompt-execution')).toBe(PROMPT_EXECUTION_AGENT);
    expect(findRunAgentDefinition('brief-implementation')).toBe(BRIEF_IMPLEMENTATION_AGENT);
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

  it('every wrapper\'s content names every operation tagged decyzja-czlowieka — a catalog change raises every wrapper\'s version', () => {
    const tagged = CATALOG.listTagged(HUMAN_DECISION_TAG).map((op) => op.name);
    expect(tagged.length).toBeGreaterThan(0);
    const wrappers = Object.values(RUN_AGENT_DEFINITIONS).filter((d) => d.inputKind === 'owijka');
    expect(wrappers.length).toBeGreaterThan(0);
    for (const definition of wrappers) {
      for (const name of tagged) {
        expect(definition.content, `${definition.name}: ${name}`).toMatch(new RegExp(`\\b${name}\\b`));
      }
    }
  });

  it('`nosqcr6z` (2.1.109): every definition has an input kind; only a wrapper has content, a command declares its process instead', () => {
    for (const definition of Object.values(RUN_AGENT_DEFINITIONS)) {
      expect(['owijka', 'komenda']).toContain(definition.inputKind);
      if (definition.inputKind === 'owijka') {
        expect(typeof definition.content).toBe('string');
        expect(definition.content.length).toBeGreaterThan(0);
      } else {
        expect(Object.hasOwn(definition, 'content')).toBe(false);
        expect(definition.process.input.length).toBeGreaterThan(0);
      }
    }
  });
});

/** M65 L21 "Definicja agenta Runu" (`kyrtqntb`) and its fields (`b8n37nlo`, `dbbkm6tj`, `y5fht61t`). */
describe('brief-implementation (M65 L21)', () => {
  it('is a command, version 1, with a 480-minute time limit', () => {
    expect(BRIEF_IMPLEMENTATION_AGENT.name).toBe('brief-implementation');
    expect(BRIEF_IMPLEMENTATION_AGENT.version).toBe('1');
    expect(BRIEF_IMPLEMENTATION_AGENT.inputKind).toBe('komenda');
    expect(BRIEF_IMPLEMENTATION_AGENT.timeoutMinutes).toBe(480);
    expect(BRIEF_IMPLEMENTATION_AGENT.process).toBe(BRIEF_IMPLEMENTATION_PROCESS);
    expect(Object.isFrozen(BRIEF_IMPLEMENTATION_AGENT)).toBe(true);
    expect(Object.keys(BRIEF_IMPLEMENTATION_AGENT).sort()).toEqual(['inputKind', 'minC4sVersion', 'name', 'process', 'timeoutMinutes', 'version']);
  });

  it('needs a c4s newer than the prompt-execution wrapper (checks and `--handoff` came later)', () => {
    expect(BRIEF_IMPLEMENTATION_AGENT.minC4sVersion).toBe(BRIEF_IMPLEMENTATION_MIN_C4S_VERSION);
    expect(compareVersions(BRIEF_IMPLEMENTATION_MIN_C4S_VERSION, PROMPT_EXECUTION_AGENT.minC4sVersion)).toBeGreaterThan(0);
  });

  it('`Wejście`: the same command as locally — `c4s implement <brief> --spec-project <id> --wait --handoff <plik>`', () => {
    expect(processArgvOf(BRIEF_IMPLEMENTATION_PROCESS.input, { brief: '2-1-108-to-2-1-109.md', specProject: 'app-spec', handoff: '/tmp/h.json' })).toEqual([
      'c4s', 'implement', '2-1-108-to-2-1-109.md', '--spec-project', 'app-spec', '--wait', '--handoff', '/tmp/h.json',
    ]);
    expect([...BRIEF_IMPLEMENTATION_PROCESS.taskValues]).toEqual(['brief', 'specProject']);
    expect(BRIEF_IMPLEMENTATION_PROCESS.handoffArgument).toBe('--handoff');
  });

  it('`Czekanie i odpowiedź`: the answer returns by `--answer` of `c4s implement --resume <id>`', () => {
    expect(BRIEF_IMPLEMENTATION_PROCESS.answerArgument).toBe('--answer');
    const argv = processArgvOf(BRIEF_IMPLEMENTATION_PROCESS.resume, { resumeId: 'impl-1', answer: 'Tak', handoff: 'h.json' });
    expect(argv.slice(0, 4)).toEqual(['c4s', 'implement', '--resume', 'impl-1']);
    expect(argv[argv.indexOf('--answer') + 1]).toBe('Tak');
    expect(argv[argv.indexOf('--handoff') + 1]).toBe('h.json');
  });

  it('`Wynik`: committed → done, waiting/interrupted → partial, error → failed; conflicts empty', () => {
    expect(BRIEF_IMPLEMENTATION_PROCESS.result.outcomes.map((o) => o.outcome)).toEqual(['done', 'partial', 'failed']);
    expect(BRIEF_IMPLEMENTATION_PROCESS.result.conflicts).toBe('empty');
  });

  it('a placeholder without a value throws', () => {
    expect(() => processArgvOf(BRIEF_IMPLEMENTATION_PROCESS.input, { brief: 'b.md' })).toThrow(/specProject/);
  });
});

/** M55 `c6n15wxj` and `arzrwkiq` (2.1.109) — the order's `agent` and `timeoutMinutes` from the definition. */
describe('the order from the definition (M55)', () => {
  // 2.1.113: ac-zlecenie-runu-z-agentem-plan-executio is deprecated — plan-execution is a command (v11).
  it('a wrapper\'s order (prompt-execution) carries the definition\'s `content` in `agent`', () => {
    expect(runRequestAgentOf(PROMPT_EXECUTION_AGENT)).toEqual({
      name: 'prompt-execution',
      version: PROMPT_EXECUTION_AGENT.version,
      content: PROMPT_EXECUTION_AGENT.content,
    });
  });

  // 2.1.114: ac-definicja-plan-execution-ma-wersje-11 is deprecated — the command is `c4s run-workflow` (v12).
  it('[ac:ac-definicja-plan-execution-ma-wersje-12] a plan-execution order carries `name` and `version` 12 and no `content`', () => {
    const agent = runRequestAgentOf(PLAN_EXECUTION_AGENT);
    expect(agent).toEqual({ name: 'plan-execution', version: '12' });
    expect(Object.hasOwn(agent, 'content')).toBe(false);
  });

  it('[ac:ac-zlecenie-runu-z-definicja-komenda-nie] a command\'s order carries no `content` in `agent`', () => {
    const agent = runRequestAgentOf(BRIEF_IMPLEMENTATION_AGENT);
    expect(agent).toEqual({ name: 'brief-implementation', version: '1' });
    expect(Object.hasOwn(agent, 'content')).toBe(false);
  });

  it('[ac:ac-zlecenie-runu-z-agentem-brief-impleme] without a timeout a brief-implementation order carries `timeoutMinutes: 480`', () => {
    expect(runTimeoutMinutesOf(BRIEF_IMPLEMENTATION_AGENT, undefined)).toBe(480);
  });

  // 2.1.113: ac-zlecenie-runu-z-agentem-plan-executio-2 is deprecated — plan-execution has a 240-minute limit.
  it('[ac:ac-bez-parametru-timeout-zlecenie-nie-ni] without a timeout a definition with an empty cell (prompt-execution) gives none', () => {
    expect(PROMPT_EXECUTION_AGENT.timeoutMinutes).toBeUndefined();
    expect(runTimeoutMinutesOf(PROMPT_EXECUTION_AGENT, undefined)).toBeUndefined();
  });

  it('[section:qmdm7jz1] without a timeout a plan-execution order carries `timeoutMinutes: 240`', () => {
    expect(runTimeoutMinutesOf(PLAN_EXECUTION_AGENT, undefined)).toBe(240);
  });

  it('a given timeout passes unchanged, whatever the definition\'s limit', () => {
    expect(runTimeoutMinutesOf(BRIEF_IMPLEMENTATION_AGENT, 30)).toBe(30);
    expect(runTimeoutMinutesOf(PLAN_EXECUTION_AGENT, 45)).toBe(45);
  });
});
