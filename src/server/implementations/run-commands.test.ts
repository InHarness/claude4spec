/**
 * 2.1.122 — the command set granted to `list_commands` / `run_command` (M65
 * `1zgve19j`, M66 `vhzwphy5`): read from the `settings` of the run file.
 *
 * 2.2.47 (M68 `3jem3087`, `0gigzc06`, `ek6cb95o`, `nr8w64oi`): every command
 * carries `params`; the run takes the caller's values, the thread and its
 * deadline, always retains the output and passes on the executor's refusals.
 */
import { describe, expect, it } from 'vitest';
import os from 'node:os';
import {
  COMMAND_NOT_AVAILABLE,
  DEFAULT_CHECK_TIMEOUT_SECONDS,
  RunCommandError,
  runCommandSet,
  runGrantedCommand,
} from './run-commands.js';
import { COMMAND_DEADLINE_RESERVE_MS } from '../project-commands/executor.js';
import type { ProjectCommand } from '../../shared/project-commands.js';
import { newWorkflowRunFile, parseWorkflowRunFile, serializeWorkflowRunFile } from '../workflows/run-file.js';

describe('runCommandSet', () => {
  it('nothing frozen is an empty set', () => {
    expect(runCommandSet(undefined)).toEqual([]);
    expect(runCommandSet({})).toEqual([]);
    expect(runCommandSet({ commands: 'nope' })).toEqual([]);
  });

  it('[section:9n0avtp1] a run frozen in a project without the subject `commands` (an empty registry) grants no command, its checks key aside', () => {
    expect(runCommandSet({ commands: [], 'implementation.checks': [{ name: 'x', run: 'x', timeoutSeconds: 1 }] })).toEqual([]);
  });

  it('the run\'s `commands` win over its checks, in registry order; a command without params gets `params: []`', () => {
    const commands = [
      { id: 'install', kind: 'setup', run: 'npm ci', timeoutSeconds: 600 },
      { id: 'lint', kind: 'check', run: 'npm run lint', timeoutSeconds: 60 },
    ];
    expect(runCommandSet({ commands, 'implementation.checks': [{ name: 'x', run: 'x', timeoutSeconds: 1 }] })).toEqual(
      commands.map((c) => ({ ...c, params: [] })),
    );
  });

  it('2.2.47: keeps the `params` of each command', () => {
    const params = [{ name: 'files', description: 'Files.', required: true, multiple: true }];
    const commands = [{ id: 'test-files', kind: 'other', run: 'npx vitest run {{files}}', timeoutSeconds: 300, params }];
    expect(runCommandSet({ commands })).toEqual(commands);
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
    expect(set).toEqual([{ id: 'ok', kind: 'check', run: 'tsc', timeoutSeconds: 30, params: [] }]);
  });

  it('the checks key (flat or nested) gives `check` commands with kebab-case unique ids and the default check timeout', () => {
    const checks = [
      { name: 'Type Check', run: 'tsc --noEmit', timeoutSeconds: 300 },
      { name: 'type_check', run: 'tsc -b', timeoutSeconds: 200 },
      'npm test',
      { run: 'eslint .' },
    ];
    const expected = [
      { id: 'type-check', kind: 'check', run: 'tsc --noEmit', timeoutSeconds: 300, params: [] },
      { id: 'type-check-2', kind: 'check', run: 'tsc -b', timeoutSeconds: 200, params: [] },
      { id: 'npm-test', kind: 'check', run: 'npm test', timeoutSeconds: DEFAULT_CHECK_TIMEOUT_SECONDS, params: [] },
      { id: 'eslint', kind: 'check', run: 'eslint .', timeoutSeconds: DEFAULT_CHECK_TIMEOUT_SECONDS, params: [] },
    ];
    expect(runCommandSet({ 'implementation.checks': checks })).toEqual(expected);
    expect(runCommandSet({ implementation: { checks } })).toEqual(expected);
  });
});

describe('runGrantedCommand', () => {
  it('[entity:run-command] refuses an id outside the set with COMMAND_NOT_AVAILABLE and the ids of the set', async () => {
    const set = [{ id: 'lint', kind: 'check' as const, run: 'true', timeoutSeconds: 5 }];
    const err = await runGrantedCommand(set, 'other', { cwd: os.tmpdir(), threadId: 'rc-t1' }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(RunCommandError);
    expect((err as RunCommandError).code).toBe(COMMAND_NOT_AVAILABLE);
    expect((err as RunCommandError).data).toEqual({ ids: ['lint'] });
  });

  it.skipIf(process.platform === 'win32')('an aborted call before the start runs nothing', async () => {
    const controller = new AbortController();
    controller.abort();
    const r = await runGrantedCommand([{ id: 'x', kind: 'other', run: 'echo ran', timeoutSeconds: 5 }], 'x', {
      cwd: os.tmpdir(),
      threadId: 'rc-t1',
      signal: controller.signal,
    });
    expect(r).toMatchObject({ id: 'x', exitCode: null, timedOut: false, passed: false, output: '' });
  });

  const withParam: ProjectCommand = {
    id: 'say',
    kind: 'other',
    run: 'echo {{word}}',
    timeoutSeconds: 5,
    params: [{ name: 'word', description: 'What to say.', required: true }],
  };

  it.skipIf(process.platform === 'win32')('[entity:run-command] 2.2.47: inserts the caller\'s values; the result carries `run` and `executionId`', async () => {
    const r = await runGrantedCommand([withParam], 'say', { cwd: os.tmpdir(), threadId: 'rc-t1', args: { word: 'a b' } });
    expect(r).toMatchObject({ id: 'say', run: "echo 'a b'", exitCode: 0, passed: true, timeoutCause: null });
    expect(r.output).toContain('a b');
    expect(r.executionId).toMatch(/\S/);
  });

  it.skipIf(process.platform === 'win32')('[ac:ac-run-command-buildera-uruchamia-komend] runs the command as worded in the run file\'s settings, its frozen params reaching the executor: values inserted single-quoted', async () => {
    // The run file as the start writes it (`$schemaVersion: 4`, params frozen) and the tools read it back.
    const text = serializeWorkflowRunFile(
      newWorkflowRunFile({
        id: 'b',
        workflowProject: 'brief-implementation',
        source: { release: '1.0.0', releaseSha: 'marker' },
        input: { kind: 'briefs', projectId: 'app', path: 'b.md' },
        createdBy: 'user',
        baseSha: 'abc',
        settings: { commands: [withParam] },
      }),
    );
    const file = parseWorkflowRunFile(text);
    expect(file.$schemaVersion).toBe(4);
    const set = runCommandSet(file.settings);
    expect(set).toEqual([withParam]);
    const r = await runGrantedCommand(set, 'say', { cwd: os.tmpdir(), threadId: 'rc-t1', args: { word: 'a; echo pwned' } });
    expect(r).toMatchObject({ id: 'say', run: "echo 'a; echo pwned'", exitCode: 0, passed: true });
    expect(r.output.trim()).toBe('a; echo pwned');
  });

  it('[entity:run-command] 2.2.47: a value refusal of the executor is a RunCommandError with INVALID_ARGUMENT', async () => {
    const err = await runGrantedCommand([withParam], 'say', { cwd: os.tmpdir(), threadId: 'rc-t1', args: {} }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(RunCommandError);
    expect((err as RunCommandError).code).toBe('INVALID_ARGUMENT');
  });

  it('[entity:run-command] 2.2.47: a command with params without `sh` is a RunCommandError with COMMAND_SHELL_UNAVAILABLE', async () => {
    const err = await runGrantedCommand([withParam], 'say', {
      cwd: os.tmpdir(),
      threadId: 'rc-t1',
      args: { word: 'x' },
      shAvailable: () => false,
    }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(RunCommandError);
    expect((err as RunCommandError).code).toBe('COMMAND_SHELL_UNAVAILABLE');
  });

  it('[ac:ac-wynik-komendy-ktora-nie-wystartowala] [ac:ac-wynik-komendy-ktora-nie-wystartowala-2] 2.2.47: with no more than the reserve before the deadline the command does not start — `exitCode: null`, `lines: 0`, an `executionId` still', async () => {
    const now = 1_000_000;
    const r = await runGrantedCommand([{ id: 'x', kind: 'other', run: 'echo ran', timeoutSeconds: 5 }], 'x', {
      cwd: os.tmpdir(),
      threadId: 'rc-t1',
      deadline: now + COMMAND_DEADLINE_RESERVE_MS,
      now: () => now,
    });
    expect(r).toMatchObject({ exitCode: null, timedOut: true, timeoutCause: 'deadline', lines: 0, durationMs: 0, output: '', passed: false });
    expect(r.executionId).toMatch(/\S/);
  });
});
