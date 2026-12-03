import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  PROMPT_EXECUTION_AGENT,
  PROMPT_EXECUTION_HUMAN_DECISION_OPERATIONS,
  PROMPT_EXECUTION_MIN_C4S_VERSION,
} from './prompt-execution-agent.js';
import { RUN_AGENT_DEFINITIONS, runRequestAgentOf, runTimeoutMinutesOf } from './run-agent-definitions.js';
import { CATALOG, HUMAN_DECISION_TAG } from '../operations/catalog.js';
import { registerCoreOperations } from '../operations/core-operations.js';
import { compareVersions } from './run-remote.js';
import { registerHomeCommand } from '../../bin/c4s/commands/register-home.js';
import { confirmSkillUsesCommand } from '../../bin/c4s/commands/confirm-skill-uses.js';

registerCoreOperations();

const content = PROMPT_EXECUTION_AGENT.content;
const lines = content.split('\n');

/** The lines of the block headed `head` up to the next empty line. */
const block = (head: string): string[] => {
  const start = lines.findIndex((l) => l.startsWith(head));
  expect(start, head).toBeGreaterThan(-1);
  const end = lines.findIndex((l, i) => i > start && l === '');
  return lines.slice(start, end === -1 ? undefined : end);
};

/** The forbidden list of a `do(es) not perform these/the operations: <list>.` sentence, name by name. */
const forbiddenIn = (text: string): string[] => {
  const m = /do(?:es)? not perform (?:these|the) operations: ([^.]+)\./i.exec(text);
  expect(m, text).not.toBeNull();
  return m![1]!.split(',').map((n) => n.trim());
};

const rule = lines.find((l) => l.startsWith('- The c4s turn does not perform these operations:'))!;
const promptLine = lines.find((l) => l.startsWith('- With the prompt:'))!;
const promptCommand = promptLine.split('`')[1]!;

/** M67 Runnable Process (L21) `hpujed9x` — the definition of the agent "prompt-execution". */
describe('agent definition "prompt-execution" (M67 L21)', () => {
  it('is a frozen package constant named "prompt-execution", built into the package definitions', () => {
    expect(PROMPT_EXECUTION_AGENT.name).toBe('prompt-execution');
    expect(Object.isFrozen(PROMPT_EXECUTION_AGENT)).toBe(true);
    expect(RUN_AGENT_DEFINITIONS['prompt-execution']).toBe(PROMPT_EXECUTION_AGENT);
    expect(Object.keys(PROMPT_EXECUTION_AGENT).sort()).toEqual(['content', 'inputKind', 'minC4sVersion', 'name', 'version']);
  });

  it('[ac:ac-definicja-prompt-execution-ma-rodzaj] has the kind `owijka`', () => {
    expect(PROMPT_EXECUTION_AGENT.inputKind).toBe('owijka');
  });

  it('[ac:ac-definicja-prompt-execution-ma-wersje] has the version `1`', () => {
    expect(PROMPT_EXECUTION_AGENT.version).toBe('1');
    expect(runRequestAgentOf(PROMPT_EXECUTION_AGENT)).toEqual({ name: 'prompt-execution', version: '1', content });
  });

  it('[section:hpujed9x] has an empty time limit — an order without a timeout carries none', () => {
    expect(Object.hasOwn(PROMPT_EXECUTION_AGENT, 'timeoutMinutes')).toBe(false);
    expect(runTimeoutMinutesOf(PROMPT_EXECUTION_AGENT, undefined)).toBeUndefined();
  });

  it('[ac:ac-minimalna-wersja-c4s-definicji-plan-e] the minimal c4s version is a release containing `c4s register-home`', () => {
    const appRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
    expect(registerHomeCommand.name).toBe('register-home');
    expect(confirmSkillUsesCommand.name).toBe('confirm-skill-uses');
    expect(fs.readFileSync(path.join(appRoot, 'src/bin/c4s.ts'), 'utf8')).toMatch(/^\s+registerHomeCommand,$/m);
    expect(PROMPT_EXECUTION_AGENT.minC4sVersion).toBe(PROMPT_EXECUTION_MIN_C4S_VERSION);
    // Above the last release without the registry commands (2.1.64), and the release carrying them (ASSUMPTION:dev-6707).
    expect(compareVersions(PROMPT_EXECUTION_MIN_C4S_VERSION, '2.1.64')).toBeGreaterThan(0);
    expect(PROMPT_EXECUTION_MIN_C4S_VERSION).toBe('2.1.67');
  });
});

/** M67 `41d3hcq3`, `z9uzcvp9` — the human-decision operations and the call of the c4s turn. */
describe('agent definition "prompt-execution" v1 — the c4s turn (M67)', () => {
  it('[section:z9uzcvp9] calls `c4s agent "<prompt>" --project <projectId>` without `--plan`, with projectId from the Run context and no --server', () => {
    expect(promptCommand).toMatch(/^c4s agent "<prompt>[^"]*"[^`]* --project <projectId>$/);
    expect(promptCommand).not.toContain('--plan');
    expect(promptLine).toMatch(/without `--plan`/);
    expect(promptLine).toMatch(/does not get the instruction about plans and other projects: its scope is enforced only by the accept of the shadow/);
    expect(promptCommand).not.toMatch(/another project/);
    expect(content).toMatch(/Take `projectId` from the Run context/);
    expect(content).toMatch(/Do not pass `--server`/);
    expect(content).not.toMatch(/--server </);
    expect(content).toMatch(/Choose `--model` and `--effort`/);
  });

  it('[ac:ac-tresc-definicji-plan-execution-wymien-2] the content names release_create as an operation the c4s turn does not perform', () => {
    expect(forbiddenIn(rule)).toContain('release_create');
    expect(forbiddenIn(promptCommand)).toContain('release_create');
    const instruction = lines.find((l) => l.startsWith('- The instruction for the c4s turn always forbids'))!;
    expect(instruction).toMatch(/every operation of the list above, release_create among them/);
    expect(promptCommand).toMatch(/end the turn with a question/);
  });

  it('[ac:ac-tresc-definicji-plan-execution-wymien] the content names every operation tagged decyzja-czlowieka at the release of its version', () => {
    const tagged = CATALOG.listTagged(HUMAN_DECISION_TAG).map((op) => op.name).sort();
    expect(tagged.length).toBeGreaterThan(0);
    expect([...PROMPT_EXECUTION_HUMAN_DECISION_OPERATIONS].sort()).toEqual(tagged);
    for (const name of tagged) {
      expect(rule, name).toMatch(new RegExp(`\\b${name}\\b`));
      expect(promptCommand, name).toMatch(new RegExp(`\\b${name}\\b`));
    }
    // The snapshot of `41d3hcq3`, in order.
    expect([...PROMPT_EXECUTION_HUMAN_DECISION_OPERATIONS]).toEqual([
      'release_create',
      'release_restore',
      'release_update',
      'accept_shadow',
      'reject_shadow',
      'delete_thread',
    ]);
    for (const text of [rule, promptCommand]) expect(forbiddenIn(text)).toEqual([...PROMPT_EXECUTION_HUMAN_DECISION_OPERATIONS]);
  });

  it('[section:l4yoyjfp] carries no plan handling: no `--plan` form, no mark_plan_applied, no input plan, no flag to commit', () => {
    expect(content).not.toMatch(/--plan </);
    expect(content).not.toMatch(/\bmark_plan_applied\b/);
    expect(content).not.toMatch(/input plan/);
    expect(content).not.toMatch(/Execute the plan/);
    expect(content).not.toMatch(/marked as applied/);
    expect(content).not.toMatch(/planProposals/);
    expect(lines[0]).toMatch(/You do not execute plans and you do not mark any plan as applied\./);
  });
});

/** M67 `wg5976ia` — continuing the turn's thread. */
describe('agent definition "prompt-execution" v1 — the turn\'s thread (M67)', () => {
  const thread = block('Continuing the turn\'s thread:');

  it('[ac:ac-tresc-definicji-plan-execution-v3-kaz] ends the Run with an entry in `conflicts` when the turn asks about a human-decision operation', () => {
    const question = thread.find((l) => l.includes('ends with a question about an operation of the list above'))!;
    expect(question).toBeDefined();
    expect(question).toMatch(/do not continue the thread/);
    expect(question).toMatch(/write the turn's question and the operation into `conflicts` of the handoff/);
    expect(question).toMatch(/end the Run according to the Run contract/);
    expect(question).not.toMatch(/--thread/);
  });

  it('[ac:ac-tresc-definicji-plan-execution-kaze-w-3] writes the turn\'s question about writing pages or entities of another project into `conflicts` of the handoff', () => {
    const question = thread.find((l) => l.includes('ends with a question about writing pages or entities in another project'))!;
    expect(question).toBeDefined();
    expect(question).toMatch(/do not continue the thread: hold that point of the work/);
    expect(question).toMatch(/write the turn's question and the target project into `conflicts` of the handoff/);
    expect(question).not.toMatch(/--thread/);
    expect(question).not.toMatch(/flag/);
  });

  it('[section:wg5976ia] continues the same thread after any other question, by the recommendation', () => {
    expect(thread.join('\n')).toMatch(/ends with any other question, continue the same thread with `c4s agent "[^"]*recommendation[^"]*" --thread <id>`/);
  });
});

/** M67 `fmzjz3kn` — the continuation Run; `4r16zzlw` — the deadline. */
describe('agent definition "prompt-execution" v1 — continuation Run and deadline (M67)', () => {
  const section = block('Continuation Run');

  it('[ac:ac-tresc-definicji-plan-execution-v4-kaz-2] under `continuation`, reads the parent\'s history as `git log <continuation.parentBaseSha>..HEAD`', () => {
    expect(section[0]).toMatch(/when the Run context carries `continuation`/);
    const history = section.find((l) => l.includes('the parent\'s history'))!;
    expect(history).toMatch(/`git log <continuation\.parentBaseSha>\.\.HEAD`/);
    expect(history).toMatch(/HEAD is the parent's tip, so the range holds exactly the parent's commits/);
    expect(history).toMatch(/Do not parse the parent's record/);
    expect(section.some((l) => /`continuation\.parentHandoff`/.test(l))).toBe(true);
    const noHandoff = section.find((l) => l.includes('Without a parent\'s handoff'))!;
    expect(noHandoff).toMatch(/only from `git log <continuation\.parentBaseSha>\.\.HEAD`/);
  });

  it('[ac:ac-tresc-definicji-plan-execution-v4-kaz] under `continuation`, does not repeat the points the parent already did', () => {
    const next = section.find((l) => l.includes('continuation instruction in the light of the parent'))!;
    expect(next).toMatch(/Do not repeat the points the parent already did/);
    expect(next).not.toMatch(/rest of the plan/);
    const conflicts = section.find((l) => l.includes('parent\'s `conflicts`'))!;
    expect(conflicts).toMatch(/only when the continuation instruction resolves it; otherwise move it into your own `conflicts`/);
    expect(section.some((l) => /Do not change the records of other Runs/.test(l))).toBe(true);
  });

  it('[section:4r16zzlw] watches the deadline and leaves commits and a `partial` handoff before it', () => {
    expect(content).toMatch(/Watch the `deadline` from the Run context\. Before it passes, leave your commits and a `partial` handoff/);
  });
});

/** M67 `6nyj9gs2` — the write boundaries. */
describe('agent definition "prompt-execution" v1 — write boundaries (M67)', () => {
  const boundaries = block('Write boundaries:');
  /** A point of the write boundaries with its indented sub-lines, as one text. */
  const point = (head: string): string => {
    const i = boundaries.findIndex((l) => l.startsWith(head));
    expect(i, head).toBeGreaterThan(-1);
    let j = i + 1;
    while (j < boundaries.length && boundaries[j]!.startsWith('  ')) j++;
    return boundaries.slice(i, j).join('\n');
  };
  const scope = point('- Commit only:');
  const turnPlans = point('- Plans created and changed by the c4s turn:');

  it('[section:6nyj9gs2] commits only the c4s turn\'s changes with the "why", never the server\'s files', () => {
    expect(content).toMatch(/You do not change the specification or any plan yourself\. Only the c4s turn brings specification changes/);
    expect(content).toMatch(/Commit only the specification changes and the plan files the accept admits, made by the c4s turn/);
    expect(content).toMatch(/every commit message carries the "why"/);
    expect(content).toMatch(/Do not commit files the c4s server wrote, such as `\.gitignore`/);
    expect(content).toMatch(/contradicts a prohibition of the Run contract, the Run contract's prohibition holds/);
    expect(content).toMatch(/handoff according to the Run contract/);
  });

  it('[ac:ac-tresc-definicji-plan-execution-zabran-12] forbids committing a file outside the spec roots of the Run\'s project and outside the `plans` roots in the Run\'s repository, except the own Run record directory', () => {
    expect(scope).toMatch(/^- Commit only:\n {2}- changes in the specification roots of the Run's project, outside its plans root \(the next item covers it\) and outside its briefs root/);
    expect(scope).toMatch(/\n {2}- plan files the accept admits: added or changed in the roots of kind `plans` of the Run's project and of the projects of the workspace whose directory lies in the Run's repository;/);
    expect(scope).toMatch(/\n {2}- the directory of your own Run's record\./);
    expect(scope).toMatch(/Do not commit any other file\./);
    expect(scope).toMatch(/Never commit any other file of another project of the workspace, even when the checkout holds it/);
    expect(scope).not.toMatch(/flag/);
  });

  it('[ac:ac-tresc-definicji-plan-execution-kaze-c] tells the Run Agent to commit a plan file the turn added in another project whose plans directory lies in the Run\'s repository', () => {
    expect(turnPlans).toMatch(/\n {2}- Commit a plan file the c4s turn added or changed, also through ask at a peer, within the scope above — in another project of the workspace too, when its plans directory lies in the Run's repository\./);
  });

  it('[ac:ac-tresc-definicji-plan-execution-zabran-11] forbids committing the deletion of a plan file', () => {
    expect(turnPlans).toMatch(/\n {2}- Do not commit the deletion or the move of a plan file\./);
    expect(turnPlans).toMatch(/The accept of the shadow would refuse each of these left-out changes anyway\./);
  });

  it('[ac:ac-tresc-definicji-plan-execution-zabran-7] forbids committing the change of the flag `applied` of any plan', () => {
    expect(turnPlans).toMatch(/\n {2}- Do not commit the change of the flag `applied` of any plan\./);
    // No exception for an input plan: the wrapper has none.
    expect(content).not.toMatch(/other than the input plan/);
    expect(content).not.toMatch(/commit only the change of the field `applied`/);
  });

  it('[ac:ac-tresc-definicji-plan-execution-zabran-3] forbids committing a change of a brief file', () => {
    const brief = boundaries.find((l) => l.includes('brief file'))!;
    expect(brief).toMatch(/^- Do not commit any change of a brief file/);
    expect(brief).toMatch(/does not implement a brief/);
    expect(boundaries.some((l) => /only change is a plan file is on the list of shadows of the Run's project; its accept gives a release without content changes/.test(l))).toBe(true);
  });
});
