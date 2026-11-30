import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  PLAN_EXECUTION_AGENT,
  PLAN_EXECUTION_HUMAN_DECISION_OPERATIONS,
  PLAN_EXECUTION_MIN_C4S_VERSION,
} from './plan-execution-agent.js';
import { DEFAULT_RUN_AGENT_NAME, RUN_AGENT_DEFINITIONS } from './run-agent-definitions.js';
import { CATALOG, HUMAN_DECISION_TAG } from '../operations/catalog.js';
import { registerCoreOperations } from '../operations/core-operations.js';
import { mcpServerSetForProfile, profileAdmits } from '../operations/profiles.js';
import { compareVersions } from './run-remote.js';
import { registerHomeCommand } from '../../bin/c4s/commands/register-home.js';
import { confirmSkillUsesCommand } from '../../bin/c4s/commands/confirm-skill-uses.js';

registerCoreOperations();

/** M63 (2.1.92; M55 `e1dwekyc` since 2.1.66) — the definition of the agent "plan-execution". */
describe('agent definition "plan-execution" (M63)', () => {
  const content = PLAN_EXECUTION_AGENT.content;

  it('is a frozen package constant named "plan-execution", the default Run type, and replaces "shadow"', () => {
    expect(PLAN_EXECUTION_AGENT.name).toBe('plan-execution');
    expect(DEFAULT_RUN_AGENT_NAME).toBe('plan-execution');
    expect(Object.isFrozen(PLAN_EXECUTION_AGENT)).toBe(true);
    expect(Object.keys(RUN_AGENT_DEFINITIONS)).toContain('plan-execution');
    expect(RUN_AGENT_DEFINITIONS['plan-execution']).toBe(PLAN_EXECUTION_AGENT);
    expect(Object.hasOwn(RUN_AGENT_DEFINITIONS, 'shadow')).toBe(false);
  });

  it('[section:qmdm7jz1] is version 9 (2.1.106) and carries the minimal c4s version only', () => {
    expect(PLAN_EXECUTION_AGENT.version).toBe('9');
    expect(PLAN_EXECUTION_AGENT.minC4sVersion).toBe(PLAN_EXECUTION_MIN_C4S_VERSION);
    expect(Object.keys(PLAN_EXECUTION_AGENT).sort()).toEqual(['content', 'inputKind', 'minC4sVersion', 'name', 'version']);
  });

  it('[section:qmdm7jz1] 2.1.109: is a wrapper (`owijka`) with an empty time limit — no `timeoutMinutes`', () => {
    expect(PLAN_EXECUTION_AGENT.inputKind).toBe('owijka');
    expect(Object.hasOwn(PLAN_EXECUTION_AGENT, 'timeoutMinutes')).toBe(false);
  });

  it('describes the plan turn and the prompt turn through `c4s agent`, with path and projectId from the Run context and no --server', () => {
    expect(content).toMatch(/`c4s agent "[^"]*" --plan <path> --project <projectId>`/);
    const promptLine = content.split('\n').find((l) => l.startsWith('- With a prompt:'))!;
    expect(promptLine).toMatch(/c4s agent "<prompt>[^"]*"[^`]* --project <projectId>`/);
    expect(promptLine.split('`')[1]).not.toContain('--plan');
    expect(content).toMatch(/Take `path` and `projectId` from the Run context/);
    expect(content).toMatch(/Do not pass `--server`/);
    expect(content).not.toMatch(/--server </);
  });

  it('leaves model and effort to the Run Agent, and continues the same thread after any other question, by the recommendation', () => {
    expect(content).toMatch(/Choose `--model` and `--effort`/);
    expect(content).toMatch(/ends with any other question, continue the same thread with `c4s agent "[^"]*recommendation[^"]*" --thread <id>`/);
  });

  it('puts the Run contract\'s prohibition above the definition where they contradict (0e8792bl)', () => {
    expect(content).toMatch(/contradicts a prohibition of the Run contract, the Run contract's prohibition holds/);
  });

  it('[section:6nyj9gs2] watches the deadline with a partial handoff, and sets the commit rules: only the c4s turn\'s spec changes, no server files, no blanket ban on the plan file', () => {
    expect(content).toMatch(/Watch the `deadline` from the Run context\. Before it passes, leave your commits and a `partial` handoff/);
    expect(content).toMatch(/do not change the specification or the plan yourself\. Only the c4s turn brings specification changes/);
    expect(content).toMatch(/Commit only the specification changes the c4s turn made/);
    expect(content).toMatch(/every commit message carries the "why"/);
    expect(content).toMatch(/Do not commit files the c4s server wrote, such as `\.gitignore`/);
    // 2.1.101 (M63 `6nyj9gs2`): the old blanket ban on committing the plan file is gone — the plan-file rule replaces it.
    expect(content).not.toMatch(/Do not commit any change of the plan file/);
    expect(content).toMatch(/handoff according to the Run contract/);
  });
});

/**
 * M63 "Wersja bieżąca" `qmdm7jz1` (until 2.1.91 M55 `nosqcr6z`, `41d3hcq3`; 2.1.68; 2.1.74: v5; 2.1.97: v6;
 * 2.1.101: v7; 2.1.106: v9, the list unchanged) — the human-decision operations by name, and the minimal c4s
 * version. v7 is v6's list without `mark_plan_applied` and
 * `mark_brief_implemented`, which left the catalog (M43 `rp99fpc1`); v6 was v5's
 * list with `reject_shadow`, which joined it; v5 was v4's list without
 * `mark_patch_applied`, which left it.
 */
describe('agent definition "plan-execution" v9 (M63 Wersja bieżąca)', () => {
  const content = PLAN_EXECUTION_AGENT.content;
  const lines = content.split('\n');
  const planCommand = lines.find((l) => l.startsWith('- With a plan:'))!.split('`')[1]!;
  const promptCommand = lines.find((l) => l.startsWith('- With a prompt:'))!.split('`')[1]!;

  /** The forbidden list of a `do(es) not perform these/the operations: <list>.` sentence, name by name. */
  const forbiddenIn = (text: string): string[] => {
    const m = /do(?:es)? not perform (?:these|the) operations: ([^.]+)\./i.exec(text);
    expect(m, text).not.toBeNull();
    return m![1]!.split(',').map((n) => n.trim());
  };
  const rule = lines.find((l) => l.startsWith('- The c4s turn does not perform these operations:'))!;

  // 2.1.101 — the v6 criterion that forbade release_create AND mark_plan_applied is
  // deprecated; the two criteria below split it, with mark_plan_applied inverted.
  it('[ac:ac-tresc-definicji-plan-execution-wymien-2] the content names release_create as an operation the c4s turn does not perform', () => {
    expect(PLAN_EXECUTION_AGENT.version).toBe('9');
    expect(forbiddenIn(rule)).toContain('release_create');
    // The instruction the c4s turn receives forbids it by name, in both forms of the call.
    for (const command of [planCommand, promptCommand]) {
      expect(forbiddenIn(command)).toContain('release_create');
    }
    const instruction = lines.find((l) => l.startsWith('- The instruction for the c4s turn always forbids'))!;
    expect(instruction).toMatch(/every operation of the list above, release_create among them/);
    expect(planCommand).toMatch(/^c4s agent "[^"]+" --plan <path> --project <projectId>$/);
    expect(planCommand).toMatch(/end the turn with a question/);
  });

  it('[ac:ac-tresc-definicji-plan-execution-nie-wy] the content does not name mark_plan_applied among the operations the c4s turn does not perform', () => {
    expect(PLAN_EXECUTION_AGENT.version).toBe('9');
    expect(PLAN_EXECUTION_HUMAN_DECISION_OPERATIONS).not.toContain('mark_plan_applied');
    expect(forbiddenIn(rule)).not.toContain('mark_plan_applied');
    for (const command of [planCommand, promptCommand]) {
      expect(forbiddenIn(command)).not.toContain('mark_plan_applied');
    }
    // The line on the turn's instruction names only release_create as forbidden; mark_plan_applied is the marking that travels with the shadow.
    const instruction = lines.find((l) => l.startsWith('- The instruction for the c4s turn always forbids'))!;
    expect(instruction).not.toMatch(/mark_plan_applied and release_create among them/);
    expect(instruction).toMatch(/\(mark_plan_applied\) travels with the shadow and is accepted together with it/);
    // No sentence of the content forbids it by name.
    for (const line of lines) {
      if (/\bmark_plan_applied\b/.test(line)) expect(line, line).not.toMatch(/do not (?:perform|call|use) mark_plan_applied/i);
    }
  });

  it('[ac:ac-tresc-definicji-plan-execution-kaze-t] the content tells the c4s turn to mark the plan as applied once it has executed it in full', () => {
    expect(PLAN_EXECUTION_AGENT.version).toBe('9');
    // In the instruction the plan turn receives, after the forbidden list, as its last step.
    const marking = planCommand.split(/end the turn with a question\./)[1]!;
    expect(marking).toMatch(/When you have executed the plan in full, mark it as applied with mark_plan_applied as the last step\./);
    // Only the plan form carries it: a prompt turn has no plan to mark.
    expect(promptCommand).not.toMatch(/mark_plan_applied/);
  });

  it('[ac:ac-tresc-definicji-plan-execution-v3-kaz] the v9 content ends the Run with an entry in `conflicts` when the turn asks about a human-decision operation', () => {
    expect(PLAN_EXECUTION_AGENT.version).toBe('9');
    const question = lines.find((l) => l.includes('ends with a question about an operation of the list above'))!;
    expect(question).toBeDefined();
    expect(question).toMatch(/do not continue the thread/);
    expect(question).toMatch(/write the turn's question and the operation into `conflicts` of the handoff/);
    expect(question).toMatch(/end the Run according to the Run contract/);
    // Only the other questions continue the thread.
    expect(question).not.toMatch(/--thread/);
  });

  it('[ac:ac-tresc-definicji-plan-execution-wymien] the content names every operation tagged decyzja-czlowieka at the release of its version', () => {
    const tagged = CATALOG.listTagged(HUMAN_DECISION_TAG).map((op) => op.name).sort();
    expect(tagged.length).toBeGreaterThan(0);
    // The snapshot in the content is the catalog at this version — a membership change must raise `version`.
    expect([...PLAN_EXECUTION_HUMAN_DECISION_OPERATIONS].sort()).toEqual(tagged);
    for (const name of tagged) {
      expect(rule, name).toMatch(new RegExp(`\\b${name}\\b`));
      expect(planCommand, name).toMatch(new RegExp(`\\b${name}\\b`));
      expect(promptCommand, name).toMatch(new RegExp(`\\b${name}\\b`));
    }
  });

  it('[section:qmdm7jz1] [section:nosqcr6z] v9 names release_create, release_restore, release_update, accept_shadow, reject_shadow and delete_thread — mark_plan_applied, mark_brief_implemented and mark_patch_applied no longer', () => {
    expect(PLAN_EXECUTION_AGENT.version).toBe('9');
    expect([...PLAN_EXECUTION_HUMAN_DECISION_OPERATIONS]).toEqual([
      'release_create',
      'release_restore',
      'release_update',
      'accept_shadow',
      'reject_shadow',
      'delete_thread',
    ]);
    // The patch and brief flags are not forbidden anywhere in the content.
    for (const text of [rule, planCommand, promptCommand, content]) {
      expect(text).not.toMatch(/\bmark_patch_applied\b/);
      expect(text).not.toMatch(/\bmark_brief_implemented\b/);
    }
    // The plan flag and the brief flag are absent from the forbidden list of the rule and of both forms of the turn's instruction.
    for (const text of [rule, planCommand, promptCommand]) {
      expect(forbiddenIn(text)).toEqual([...PLAN_EXECUTION_HUMAN_DECISION_OPERATIONS]);
    }
    // The rejection of a shadow is forbidden by name in the rule and in both forms of the turn's instruction.
    for (const text of [rule, planCommand, promptCommand]) {
      expect(forbiddenIn(text)).toContain('reject_shadow');
    }
  });

  it('[ac:ac-minimalna-wersja-c4s-definicji-plan-e] the minimal c4s version of v9 is a release containing `c4s register-home`', () => {
    expect(PLAN_EXECUTION_AGENT.version).toBe('9');
    const appRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
    // `register-home` (and `confirm-skill-uses`) are registered commands of this c4s.
    expect(registerHomeCommand.name).toBe('register-home');
    expect(confirmSkillUsesCommand.name).toBe('confirm-skill-uses');
    expect(fs.readFileSync(path.join(appRoot, 'src/bin/c4s.ts'), 'utf8')).toMatch(/^\s+registerHomeCommand,$/m);
    // The minimum is above the last release WITHOUT them (2.1.64, the published package before the commands)…
    expect(PLAN_EXECUTION_AGENT.minC4sVersion).toBe(PLAN_EXECUTION_MIN_C4S_VERSION);
    expect(compareVersions(PLAN_EXECUTION_MIN_C4S_VERSION, '2.1.64')).toBeGreaterThan(0);
    // …and is the release that carries them (ASSUMPTION:dev-6707: numbered after specification 2.1.67).
    expect(PLAN_EXECUTION_MIN_C4S_VERSION).toBe('2.1.67');
  });

  it('[ac:ac-minimalna-wersja-c4s-definicji-plan-e-2] the minimal c4s version of v9 is a release in which the `c4s agent --plan` turn offers the agent mark_plan_applied', () => {
    expect(PLAN_EXECUTION_AGENT.version).toBe('9');
    const appRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
    // `c4s agent --plan` opens a thread of the default value, `chat` (no `--ct` goes with it)…
    const agentCommand = fs.readFileSync(path.join(appRoot, 'src/bin/c4s/commands/agent.ts'), 'utf8');
    expect(agentCommand).toMatch(/--plan opens a thread of the default value \(chat\)/);
    // …whose profile mounts plan-tools and admits mark_plan_applied…
    const markPlanApplied = CATALOG.require('mark_plan_applied');
    expect(mcpServerSetForProfile('chat').planTools).toBe(true);
    expect(profileAdmits('chat', markPlanApplied)).toBe(true);
    expect(markPlanApplied.channels.mcp.kind).toBe('direct');
    // …and plan-tools registers it as a tool, with no human-decision tag on its row (no gate the definition must respect).
    expect(fs.readFileSync(path.join(appRoot, 'src/server/mcp/plan-tools.ts'), 'utf8')).toMatch(/mcpTool\(\s*'mark_plan_applied'/);
    expect(markPlanApplied.tags ?? []).not.toContain(HUMAN_DECISION_TAG);
    // `c4s agent --plan` arrived in 2.1.64, and the tool was in plan-tools before it: the minimum (2.1.67, set by the
    // registry commands) is the first release meeting every condition, mark_plan_applied included.
    expect(compareVersions(PLAN_EXECUTION_MIN_C4S_VERSION, '2.1.64')).toBeGreaterThanOrEqual(0);
    expect(PLAN_EXECUTION_AGENT.minC4sVersion).toBe(PLAN_EXECUTION_MIN_C4S_VERSION);
  });
});

/** M63 `6nyj9gs2` "Granice zapisu" and `41d3hcq3` "Handoff o oznaczeniu" (2.1.101, v7; 2.1.106, v9: the input plan file) — the plan file, the brief files and the handoff. */
describe('agent definition "plan-execution" v9 — plan file, brief files and the handoff (M63)', () => {
  const lines = PLAN_EXECUTION_AGENT.content.split('\n');
  const start = lines.findIndex((l) => l === 'Write boundaries:');
  const end = lines.findIndex((l, i) => i > start && l === '');
  const boundaries = lines.slice(start, end);
  const planFile = boundaries.find((l) => l.startsWith('- From the input plan file'))!;
  const flagCondition = boundaries.find((l) => l.startsWith('- Commit the change of `applied` only when'))!;

  it('[ac:ac-tresc-definicji-plan-execution-pozwal] the content allows committing from the input plan file only the change of the field `applied`', () => {
    expect(PLAN_EXECUTION_AGENT.version).toBe('9');
    expect(start).toBeGreaterThan(-1);
    expect(planFile).toMatch(/^- From the input plan file, commit only the change of the field `applied` to `true`\./);
    expect(planFile).toMatch(/Leave out every other change of that file, the anchors the c4s server injected among them/);
  });

  it('[ac:ac-tresc-definicji-plan-execution-zabran] the content forbids committing the change of `applied` with a `partial` handoff', () => {
    expect(PLAN_EXECUTION_AGENT.version).toBe('9');
    expect(flagCondition).toMatch(/only when the handoff is not `partial`/);
    expect(flagCondition).toMatch(/do not commit it with a `partial` handoff/);
  });

  it('[ac:ac-tresc-definicji-plan-execution-zabran-2] the content forbids committing the change of `applied` with a non-empty `conflicts`', () => {
    expect(PLAN_EXECUTION_AGENT.version).toBe('9');
    expect(flagCondition).toMatch(/its `conflicts` is empty/);
    expect(flagCondition).toMatch(/do not commit it with a non-empty `conflicts`/);
  });

  it('[ac:ac-tresc-definicji-plan-execution-zabran-3] the content forbids committing a change of a brief file', () => {
    expect(PLAN_EXECUTION_AGENT.version).toBe('9');
    const brief = boundaries.find((l) => l.includes('brief file'))!;
    expect(brief).toMatch(/^- Do not commit any change of a brief file/);
    expect(brief).toMatch(/does not implement a brief/);
    // A shadow carrying only the plan's flag is not listed; the plan stays unmarked.
    expect(boundaries.some((l) => /only change is the input plan's flag does not reach the list of shadows; the plan then stays unmarked/.test(l))).toBe(true);
  });

  it('[ac:ac-podsumowanie-handoffu-runu-ktory-ozna] the content makes the handoff summary of a Run that marked the plan say the plan was marked as applied', () => {
    expect(PLAN_EXECUTION_AGENT.version).toBe('9');
    const hStart = lines.findIndex((l) => l === 'Handoff:');
    expect(hStart).toBeGreaterThan(-1);
    const handoff = lines.slice(hStart);
    const marked = handoff.find((l) => l.includes('marked as applied'))!;
    expect(marked).toMatch(/^- When the plan was marked as applied, the summary of the handoff says that the plan was marked as applied\./);
    // Why: `plans` is outside a release, so the shadow preview does not show it.
    expect(marked).toMatch(/`plans` is not part of a release, so the shadow's preview does not show that change: the human sees it in the handoff/);
  });
});

/** M63 (until 2.1.91 M55 `fmzjz3kn`; 2.1.68, unchanged in v5, v6, v7 and v9) — the obligations of a continuation Run. */
describe('agent definition "plan-execution" v9 — continuation Run (M63)', () => {
  const content = PLAN_EXECUTION_AGENT.content;
  const lines = content.split('\n');
  const start = lines.findIndex((l) => l.startsWith('Continuation Run'));
  const end = lines.findIndex((l, i) => i > start && l === '');
  const section = lines.slice(start, end);

  it('[ac:ac-tresc-definicji-plan-execution-v4-kaz-2] the v9 content, under `continuation`, reads the parent\'s history as `git log <continuation.parentBaseSha>..HEAD`', () => {
    expect(PLAN_EXECUTION_AGENT.version).toBe('9');
    expect(start).toBeGreaterThan(-1);
    expect(section[0]).toMatch(/when the Run context carries `continuation`/);
    const history = section.find((l) => l.includes('the parent\'s history'))!;
    expect(history).toMatch(/`git log <continuation\.parentBaseSha>\.\.HEAD`/);
    expect(history).toMatch(/HEAD is the parent's tip, so the range holds exactly the parent's commits/);
    expect(history).toMatch(/Do not parse the parent's record/);
    // The handoff is the other source; without it, the history is the only one.
    expect(section.some((l) => /`continuation\.parentHandoff`/.test(l))).toBe(true);
    const noHandoff = section.find((l) => l.includes('Without a parent\'s handoff'))!;
    expect(noHandoff).toMatch(/only from `git log <continuation\.parentBaseSha>\.\.HEAD`/);
  });

  it('[ac:ac-tresc-definicji-plan-execution-v4-kaz] the v9 content, under `continuation`, does not repeat the points the parent already did', () => {
    expect(PLAN_EXECUTION_AGENT.version).toBe('9');
    expect(start).toBeGreaterThan(-1);
    const next = section.find((l) => l.includes('Carry out the rest of the plan'))!;
    expect(next).toMatch(/the rest of the plan and the continuation instruction/);
    expect(next).toMatch(/Do not repeat the points the parent already did/);
    // The parent's conflicts are taken up only when the instruction resolves them, others are carried over.
    const conflicts = section.find((l) => l.includes('parent\'s `conflicts`'))!;
    expect(conflicts).toMatch(/only when the continuation instruction resolves it; otherwise move it into your own `conflicts`/);
    expect(section.some((l) => /Do not change the records of other Runs/.test(l))).toBe(true);
  });
});

/**
 * M63 2.1.106 (v9) — the write scope of the Run's project (`6nyj9gs2` "Zakres", "Warunek flagi",
 * "Inne plany"), the turn's instruction on plans and other projects (`z9uzcvp9`), the held point of
 * the plan written into `planProposals` (`wg5976ia`) and the handoff summary naming it (`dbyg1mn8`).
 */
describe('agent definition "plan-execution" v9 — the Run\'s project as the write scope, plan proposals (M63)', () => {
  const content = PLAN_EXECUTION_AGENT.content;
  const lines = content.split('\n');
  const planCommand = lines.find((l) => l.startsWith('- With a plan:'))!.split('`')[1]!;
  const promptLine = lines.find((l) => l.startsWith('- With a prompt:'))!;
  const start = lines.findIndex((l) => l === 'Write boundaries:');
  const end = lines.findIndex((l, i) => i > start && l === '');
  const boundaries = lines.slice(start, end);
  const scope = boundaries.find((l) => l.startsWith('- Commit only changes in the specification roots'))!;
  const flagCondition = boundaries.find((l) => l.startsWith('- Commit the change of `applied` only when'))!;
  const otherPlans = boundaries.find((l) => l.startsWith('- Do not create, change or commit any other plan file'))!;
  const proposalQuestion = lines.find((l) => l.includes('ends with a question about a plan or about writing in another project'))!;

  it('[section:l4yoyjfp] the Run Agent works over the specification of the Run\'s project and reads the workspace composition — no longer the whole workspace', () => {
    expect(lines[0]).toMatch(/over the specification of the Run's project, reading the workspace composition/);
    expect(content).not.toMatch(/specification of the whole workspace/);
  });

  it('[ac:ac-tresc-definicji-plan-execution-zabran-4] the content forbids committing a file outside the spec roots of the Run\'s project without the plans root, except the input plan\'s flag and the own Run record directory', () => {
    expect(PLAN_EXECUTION_AGENT.version).toBe('9');
    expect(scope).toBeDefined();
    expect(scope).toMatch(/^- Commit only changes in the specification roots of the Run's project \(without the plans root and without the briefs root\)/);
    expect(scope).toMatch(/the flag of the input plan file and the directory of your own Run's record\./);
    expect(scope).toMatch(/Do not commit any other file\./);
    expect(scope).toMatch(/Never commit a file of another project of the workspace, even when the checkout holds it/);
  });

  it('[ac:ac-tresc-definicji-plan-execution-zabran-5] the content forbids the c4s turn to create plans', () => {
    expect(PLAN_EXECUTION_AGENT.version).toBe('9');
    // In the instruction the plan turn receives.
    expect(planCommand).toMatch(/Do not create plans,/);
  });

  it('[ac:ac-tresc-definicji-plan-execution-zabran-6] the content forbids the c4s turn to change plans other than the input plan', () => {
    expect(PLAN_EXECUTION_AGENT.version).toBe('9');
    expect(planCommand).toMatch(/do not change plans other than the input plan/);
    // The input plan itself is never the subject of a proposed change.
    expect(planCommand).toMatch(/the input plan is never the subject of a proposed change/);
  });

  it('[ac:ac-tresc-definicji-plan-execution-zabran-8] the content forbids the c4s turn to ask another project through ask for a change', () => {
    expect(PLAN_EXECUTION_AGENT.version).toBe('9');
    expect(planCommand).toMatch(/do not write anything in another project and do not ask another project through ask for a change/);
    // When a point of the plan needs it, the turn ends with a question naming the target project and the full proposed plan.
    expect(planCommand).toMatch(/when a point of the plan needs that, end the turn with a question naming the target project and the full content of the proposed plan/);
    // The prompt turn gets no such instruction: only the accept of the shadow enforces its scope.
    expect(promptLine.split('`')[1]).not.toMatch(/another project/);
    expect(promptLine).toMatch(/does not get the instruction about plans and other projects: its scope is enforced only by the accept of the shadow/);
  });

  it('[ac:ac-tresc-definicji-plan-execution-zabran-7] the content forbids committing the flag `applied` of a plan other than the input plan', () => {
    expect(PLAN_EXECUTION_AGENT.version).toBe('9');
    expect(otherPlans).toBeDefined();
    expect(otherPlans).toMatch(/^- Do not create, change or commit any other plan file in any project, its flag `applied` included/);
    expect(otherPlans).toMatch(/do not commit the flag `applied` of a plan other than the input plan\./);
  });

  it('[ac:ac-tresc-definicji-plan-execution-zabran-9] the content forbids committing a plan file the c4s turn left in the checkout', () => {
    expect(PLAN_EXECUTION_AGENT.version).toBe('9');
    expect(otherPlans).toMatch(/Do not commit a plan file the c4s turn left in the checkout \(for example through ask at a peer\)/);
    expect(otherPlans).toMatch(/report it as a proposal in `planProposals` of the handoff instead/);
  });

  it('[ac:ac-tresc-definicji-plan-execution-zabran-10] the content forbids committing the flag `applied` with a non-empty `planProposals` of the handoff', () => {
    expect(PLAN_EXECUTION_AGENT.version).toBe('9');
    expect(flagCondition).toMatch(/only when the handoff is not `partial`, its `conflicts` is empty and its `planProposals` is empty/);
    expect(flagCondition).toMatch(/do not commit it with a non-empty `planProposals`/);
  });

  it('[ac:ac-tresc-definicji-plan-execution-kaze-w-2] the content tells the Run Agent to write the proposed plan into the field `planProposals` of the handoff', () => {
    expect(PLAN_EXECUTION_AGENT.version).toBe('9');
    expect(proposalQuestion).toBeDefined();
    expect(proposalQuestion).toMatch(/do not continue the thread: hold that point of the plan/);
    expect(proposalQuestion).toMatch(/write the proposed plan into the field `planProposals` of the handoff/);
    // The proposal's shape (`c4s-runner` dto `run-handoff`, field `planProposals`).
    expect(proposalQuestion).toMatch(/the target project `projectId`, `kind` \(`create` or `update`, with `path` for `update`\), `title`, the full `content` and `reason`/);
    expect(proposalQuestion).toMatch(/A non-empty `planProposals` blocks the commit of the plan's flag/);
    // The removed rule: such a point no longer goes into `conflicts` with the plan's content.
    expect(proposalQuestion).not.toMatch(/`conflicts`/);
    expect(proposalQuestion).not.toMatch(/--thread/);
  });

  it('[ac:ac-podsumowanie-handoffu-runu-z-wstrzyma] the content makes the handoff summary of a Run with a held plan proposal name that proposal', () => {
    expect(PLAN_EXECUTION_AGENT.version).toBe('9');
    const hStart = lines.findIndex((l) => l === 'Handoff:');
    expect(hStart).toBeGreaterThan(-1);
    const held = lines.slice(hStart).find((l) => l.includes('held a point of the plan'))!;
    expect(held).toMatch(/^- When the Run held a point of the plan with a proposed plan, the summary of the handoff names that proposal/);
    expect(held).toMatch(/its content is in the field `planProposals`/);
    expect(held).toMatch(/which the human reviews when comparing the shadow and which get_run also gives in the thread that ordered the Run/);
  });
});
