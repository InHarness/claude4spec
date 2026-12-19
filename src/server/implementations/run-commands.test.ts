/**
 * 2.1.122 — the command set granted to `list_commands` / `run_command` (M65
 * `1zgve19j`, M66 `vhzwphy5`): read from the `settings` of the run file.
 */
import { describe, expect, it } from 'vitest';
import os from 'node:os';
import { COMMAND_NOT_AVAILABLE, RUN_COMMAND_TOOL_LIMIT_SECONDS, RunCommandError, runCommandSet, runGrantedCommand } from './run-commands.js';

describe('runCommandSet', () => {
  it('nothing frozen is an empty set', () => {
    expect(runCommandSet(undefined)).toEqual([]);
    expect(runCommandSet({})).toEqual([]);
    expect(runCommandSet({ commands: 'nope' })).toEqual([]);
  });

  it('[section:9n0avtp1] a run frozen in a project without the subject `commands` (an empty registry) grants no command, its checks key aside', () => {
    expect(runCommandSet({ commands: [], 'implementation.checks': [{ name: 'x', run: 'x', timeoutSeconds: 1 }] })).toEqual([]);
  });

  it('the run\'s `commands` win over its checks, in registry order', () => {
    const commands = [
      { id: 'install', kind: 'setup', run: 'npm ci', timeoutSeconds: 600 },
      { id: 'lint', kind: 'check', run: 'npm run lint', timeoutSeconds: 60 },
    ];
    expect(runCommandSet({ commands, 'implementation.checks': [{ name: 'x', run: 'x', timeoutSeconds: 1 }] })).toEqual(commands);
  });

  it('a refused `commands` list still grants its well-formed entries, never a duplicate id', () => {
    const set = runCommandSet({
      commands: [
        { id: 'ok', kind: 'check', run: 'tsc', timeoutSeconds: 30 },
        { id: 'ok', kind: 'check', run: 'again', timeoutSeconds: 30 },
        { id: 'Bad Id', kind: 'check', run: 'x', timeoutSeconds: 30 },
        { id: 'no-kind', kind: 'test', run: 'x', timeoutSeconds: 30 },
        null,
      ],
    });
    expect(set).toEqual([{ id: 'ok', kind: 'check', run: 'tsc', timeoutSeconds: 30 }]);
  });

  it('the checks key (flat or nested) gives `check` commands with kebab-case unique ids', () => {
    const checks = [
      { name: 'Type Check', run: 'tsc --noEmit', timeoutSeconds: 300 },
      { name: 'type_check', run: 'tsc -b', timeoutSeconds: 200 },
      'npm test',
      { run: 'eslint .' },
    ];
    const expected = [
      { id: 'type-check', kind: 'check', run: 'tsc --noEmit', timeoutSeconds: 300 },
      { id: 'type-check-2', kind: 'check', run: 'tsc -b', timeoutSeconds: 200 },
      { id: 'npm-test', kind: 'check', run: 'npm test', timeoutSeconds: RUN_COMMAND_TOOL_LIMIT_SECONDS },
      { id: 'eslint', kind: 'check', run: 'eslint .', timeoutSeconds: RUN_COMMAND_TOOL_LIMIT_SECONDS },
    ];
    expect(runCommandSet({ 'implementation.checks': checks })).toEqual(expected);
    expect(runCommandSet({ implementation: { checks } })).toEqual(expected);
  });
});

describe('runGrantedCommand', () => {
  it('[entity:run-command] refuses an id outside the set with COMMAND_NOT_AVAILABLE and the ids of the set', async () => {
    const set = [{ id: 'lint', kind: 'check' as const, run: 'true', timeoutSeconds: 5 }];
    const err = await runGrantedCommand(set, 'other', { cwd: os.tmpdir() }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(RunCommandError);
    expect((err as RunCommandError).code).toBe(COMMAND_NOT_AVAILABLE);
    expect((err as RunCommandError).data).toEqual({ ids: ['lint'] });
  });

  it.skipIf(process.platform === 'win32')('an aborted call before the start runs nothing', async () => {
    const controller = new AbortController();
    controller.abort();
    const r = await runGrantedCommand([{ id: 'x', kind: 'other', run: 'echo ran', timeoutSeconds: 5 }], 'x', {
      cwd: os.tmpdir(),
      signal: controller.signal,
    });
    expect(r).toMatchObject({ id: 'x', exitCode: null, timedOut: false, passed: false, output: '' });
  });
});
