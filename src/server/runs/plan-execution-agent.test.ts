import { describe, expect, it } from 'vitest';
import {
  PLAN_EXECUTION_AGENT,
  PLAN_EXECUTION_MIN_C4S_VERSION,
  PLAN_EXECUTION_PROCESS,
  PLAN_EXECUTION_TIMEOUT_MINUTES,
} from './plan-execution-agent.js';
import { DEFAULT_RUN_AGENT_NAME, RUN_AGENT_DEFINITIONS, processArgvOf, runRequestAgentOf } from './run-agent-definitions.js';
import { compareVersions } from './run-remote.js';
import { applyPlanCommand } from '../../bin/c4s/commands/apply-plan.js';

/**
 * M63 Runnable Process (L21) (`lyabz3fo`, 2.1.113) — the Run agent definition `plan-execution`: a
 * command (`komenda`) running `c4s apply-plan`, version 11, time limit 240. Until version 10 it was a
 * model wrapper whose content bound the c4s turn and the Run Agent's commits of the `applied` flag;
 * those criteria are deprecated in 2.1.113 (ac-tresc-definicji-plan-execution-kaze-t, -pozwal,
 * -pozwal-2, -zabran, -zabran-2, -nie-wy, -w-wers, ac-podsumowanie-handoffu-runu-ktory-ozna,
 * ac-minimalna-wersja-c4s-definicji-plan-e-2, ac-zlecenie-runu-z-agentem-plan-executio and -2).
 */
describe('agent definition "plan-execution" (M63 L21)', () => {
  it('is a frozen package constant named "plan-execution", the default Run type, and replaces "shadow"', () => {
    expect(PLAN_EXECUTION_AGENT.name).toBe('plan-execution');
    expect(DEFAULT_RUN_AGENT_NAME).toBe('plan-execution');
    expect(Object.isFrozen(PLAN_EXECUTION_AGENT)).toBe(true);
    expect(Object.isFrozen(PLAN_EXECUTION_PROCESS)).toBe(true);
    expect(RUN_AGENT_DEFINITIONS['plan-execution']).toBe(PLAN_EXECUTION_AGENT);
    expect(Object.hasOwn(RUN_AGENT_DEFINITIONS, 'shadow')).toBe(false);
  });

  it('[ac:ac-definicja-plan-execution-ma-rodzaj-ko] is a command (`komenda`)', () => {
    expect(PLAN_EXECUTION_AGENT.inputKind).toBe('komenda');
  });

  it('[ac:ac-definicja-plan-execution-ma-wersje-11] is version 11', () => {
    expect(PLAN_EXECUTION_AGENT.version).toBe('11');
  });

  it('[section:qmdm7jz1] has a 240-minute time limit and the shape of a command — no content', () => {
    expect(PLAN_EXECUTION_TIMEOUT_MINUTES).toBe(240);
    expect(PLAN_EXECUTION_AGENT.timeoutMinutes).toBe(240);
    expect(PLAN_EXECUTION_AGENT.process).toBe(PLAN_EXECUTION_PROCESS);
    expect(Object.keys(PLAN_EXECUTION_AGENT).sort()).toEqual(['inputKind', 'minC4sVersion', 'name', 'process', 'timeoutMinutes', 'version']);
    expect(Object.hasOwn(PLAN_EXECUTION_AGENT, 'content')).toBe(false);
    expect(Object.hasOwn(runRequestAgentOf(PLAN_EXECUTION_AGENT), 'content')).toBe(false);
  });

  it('[section:qmdm7jz1] its minimal c4s version is the first release with `apply-plan` and the workflow engine', () => {
    expect(PLAN_EXECUTION_AGENT.minC4sVersion).toBe(PLAN_EXECUTION_MIN_C4S_VERSION);
    expect(PLAN_EXECUTION_MIN_C4S_VERSION).toBe('2.1.113');
    expect(compareVersions(PLAN_EXECUTION_MIN_C4S_VERSION, '2.1.112')).toBeGreaterThan(0);
    expect(applyPlanCommand.name).toBe('apply-plan');
  });
});

describe('plan-execution process fields (M63 L21 `mqel74aa`, `vv6ga1vy`, `orr9kbdi`)', () => {
  it('[ac:ac-run-z-agentem-plan-execution-uruchami] `Wejście`: the Run runs `c4s apply-plan <plan> --wait --handoff <plik>`, the same command as locally', () => {
    expect(processArgvOf(PLAN_EXECUTION_PROCESS.input, { plan: 'plans/p.md', handoff: '/tmp/h.json' })).toEqual([
      'c4s', 'apply-plan', 'plans/p.md', '--wait', '--handoff', '/tmp/h.json',
    ]);
    expect([...PLAN_EXECUTION_PROCESS.taskValues]).toEqual(['plan']);
    expect(PLAN_EXECUTION_PROCESS.handoffArgument).toBe('--handoff');
    // Every literal flag of the argv is one `c4s apply-plan` accepts.
    for (const arg of [...PLAN_EXECUTION_PROCESS.input, ...PLAN_EXECUTION_PROCESS.resume]) {
      if (typeof arg === 'string' && arg.startsWith('--')) expect(applyPlanCommand.flags).toContain(arg.slice(2));
    }
  });

  it('[section:vv6ga1vy] `Czekanie i odpowiedź`: the answer returns by `--answer` of `c4s apply-plan --resume <id>`', () => {
    expect(PLAN_EXECUTION_PROCESS.answerArgument).toBe('--answer');
    const argv = processArgvOf(PLAN_EXECUTION_PROCESS.resume, { resumeId: 'wf-0001', answer: 'Tak', handoff: 'h.json' });
    expect(argv.slice(0, 4)).toEqual(['c4s', 'apply-plan', '--resume', 'wf-0001']);
    expect(argv[argv.indexOf('--answer') + 1]).toBe('Tak');
    expect(argv).toContain('--wait');
    expect(argv[argv.indexOf('--handoff') + 1]).toBe('h.json');
  });

  it('[section:orr9kbdi] `Wynik`: done with empty conflicts → done; conflicts, waiting or interrupted → partial; refusal or error → failed', () => {
    const { result } = PLAN_EXECUTION_PROCESS;
    expect(result.outcomes.map((o) => o.outcome)).toEqual(['done', 'partial', 'failed']);
    expect(result.outcomes[0]!.state).toMatch(/done: true.*empty conflicts/);
    expect(result.outcomes[1]!.state).toMatch(/conflicts.*waiting.*interrupted/);
    expect(result.outcomes[2]!.state).toMatch(/refused start.*error/);
    expect(result.summary).toMatch(/waiting: the reason and the question/);
    expect(result.commits).toMatch(/base, step plan, stages, fixes and closing/);
    expect(result.decisions).toMatch(/executor decisions/);
    expect(result.conflicts).toMatch(/outOfScope/);
    expect(result.decisions).toMatch(/not the human answers/);
    expect(result.conflicts).toMatch(/not the human answers/);
  });

  it('[section:qmdm7jz1] carries no obligation about the `applied` flag: no content, nothing in the process fields', () => {
    expect(JSON.stringify(PLAN_EXECUTION_AGENT)).not.toMatch(/applied|mark_plan_applied/);
  });
});
