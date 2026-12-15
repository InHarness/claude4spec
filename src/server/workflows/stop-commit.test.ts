/**
 * 2.1.176 — M66 (Workflow Runs), `g7e2ozoz`, `vhzwphy5`: the pure parts of
 * the stop commit — its subject, the root kinds it leaves out (the union of
 * `exceptKinds` of the description's commit nodes), the check lines read back
 * from its body on a resume, and the snapshot of the run's last commit after
 * it.
 */
import { describe, expect, it } from 'vitest';
import type { WorkflowDescription } from './description.js';
import { stopCommitCheckLines, stopCommitExceptKinds, stopCommitSnapshot, stopCommitSubject } from './loop.js';

describe('the subject of a stop commit (M66 g7e2ozoz)', () => {
  it('[ac:ac-temat-commitu-zatrzymania-nie-zaczyna] is `Zatrzymanie: <reason> w <at>`, never starting with `run <runId>: `', () => {
    expect(stopCommitSubject('max-rounds', 'waves[0]/units[1]/fixes')).toBe('Zatrzymanie: max-rounds w waves[0]/units[1]/fixes');
    expect(stopCommitSubject('stop', 'steps[0]/builder')).toBe('Zatrzymanie: stop w steps[0]/builder');
    for (const subject of [stopCommitSubject('unclear-state', 'planner'), stopCommitSubject('thread-gone', 'audit[0]/auditor')]) {
      expect(subject).not.toMatch(/^run\s+\S+:\s/);
    }
  });
});

describe('the root kinds a stop commit leaves out (M66 g7e2ozoz)', () => {
  it('[ac:ac-commit-zatrzymania-nie-niesie-plikow] is the union of `exceptKinds` of every commit node, containers\' bodies included', () => {
    const description = {
      nodes: {
        save: { type: 'commit', subject: 'a', exceptKinds: ['releases'] },
        other: { type: 'commit', subject: 'b' },
        units: {
          type: 'forEach',
          items: 'nodes.planner.units',
          as: 'unit',
          body: {
            entry: 'unitCommit',
            nodes: { unitCommit: { type: 'commit', subject: 'c', exceptKinds: ['pages', 'releases'] } },
            edges: [],
          },
        },
        done: { type: 'end' },
      },
    } as unknown as Pick<WorkflowDescription, 'nodes'>;
    expect(stopCommitExceptKinds(description).sort()).toEqual(['pages', 'releases']);
    expect(stopCommitExceptKinds({ nodes: { done: { type: 'end' } } })).toEqual([]);
  });
});

describe('the check lines of a stop commit (M73 jlp91gs6)', () => {
  it('[ac:ac-tresc-commitu-wezla-commit-po-wznowie] are the `- ` lines under `Checks:`, up to the first other line', () => {
    const message = [
      'Zatrzymanie: stop w waves[0]/units[0]/fixes[1]/fixer',
      '',
      'Workflow run r1 was stopped. Interrupted at waves[0]/units[0]/fixes[1]/fixer.',
      '',
      'Checks:',
      '- Check typecheck (waves[0]/units[0]/fixes[0]/checks): failed, exit code 2',
      '- Check typecheck (waves[0]/units[0]/fixes[1]/checks): passed',
      '',
      'C4s-Workflow-Run: r1',
      'C4s-Step: waves[0]/units[0]/fixes[1]/fixer',
      'C4s-Stop: interrupted',
    ].join('\n');
    expect(stopCommitCheckLines(message)).toEqual([
      'Check typecheck (waves[0]/units[0]/fixes[0]/checks): failed, exit code 2',
      'Check typecheck (waves[0]/units[0]/fixes[1]/checks): passed',
    ]);
    expect(stopCommitCheckLines('Zatrzymanie: no-changes w save\n\nWaiting at save (no-changes): Nothing changed.\n\nC4s-Stop: waiting\n')).toEqual([]);
  });
});

describe('the snapshot of the run\'s last commit after a stop commit (M66 vhzwphy5)', () => {
  it('moves on only for the paths the stop commit carried; a path it left in the tree keeps its entry', () => {
    const before = { 'README.md': 'r0', 'src.ts': 's0' };
    // After the commit: src.ts is clean against the new HEAD; releases/1.json (excepted) and README.md still differ.
    const after = { 'README.md': 'r0', 'releases/1.json': 'x1', 'lib.ts': 'l1' };
    expect(stopCommitSnapshot(before, after, ['src.ts', 'lib.ts'])).toEqual({ 'README.md': 'r0', 'lib.ts': 'l1' });
    // Nothing carried: the snapshot is unchanged.
    expect(stopCommitSnapshot(before, after, [])).toEqual(before);
  });
});
