/**
 * 2.2.47 — M68 `0gigzc06` (Wykonanie), `ek6cb95o` (Wynik wykonania),
 * `3jem3087` (Parametry wywołania): the executor's refusals before start, the
 * new result shape (`run`, `timeoutCause`, `lines`) and its exit codes.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { ProjectCommandParam } from '../../shared/project-commands.js';
import {
  COMMAND_DEADLINE_RESERVE_MS,
  COMMAND_DEADLINE_RESERVE_SECONDS,
  COMMAND_SHELL_UNAVAILABLE,
  CommandShellUnavailableError,
  effectiveLimit,
  executeProjectCommand,
  isProjectCommandRefusal,
} from './executor.js';
import { ParamValueError } from './substitution.js';

const posix = process.platform !== 'win32';

let dir: string;
beforeEach(() => {
  dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'c4s-executor-')));
});
afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});

const param = (name: string, over: Partial<ProjectCommandParam> = {}): ProjectCommandParam => ({
  name,
  description: name,
  required: false,
  ...over,
});

describe('refusals before start (M68 0gigzc06)', () => {
  it('C-RF4 non-empty params without sh gives COMMAND_SHELL_UNAVAILABLE before start, even with no values', async () => {
    const marker = path.join(dir, 'ran');
    const command = {
      run: `touch ${JSON.stringify(marker)} {{file}}`,
      timeoutSeconds: 5,
      params: [param('file', { default: 'x' })],
    };
    let asked = 0;
    const shAvailable = () => {
      asked++;
      return false;
    };
    for (const args of [undefined, { file: 'a.ts' }]) {
      const err = await executeProjectCommand(command, { cwd: dir, shAvailable, ...(args ? { args } : {}) }).catch((e: unknown) => e);
      expect(err).toBeInstanceOf(CommandShellUnavailableError);
      expect(isProjectCommandRefusal(err)).toBe(true);
      expect((err as CommandShellUnavailableError).code).toBe(COMMAND_SHELL_UNAVAILABLE);
      expect((err as Error).message).toContain('needs POSIX sh');
      expect((err as Error).message).toContain('use a command without params');
    }
    expect(asked).toBe(2);
    expect(fs.existsSync(marker)).toBe(false);
  });

  it.runIf(posix)('values that do not match the params give INVALID_ARGUMENT before start', async () => {
    const marker = path.join(dir, 'ran');
    const command = { run: `touch ${JSON.stringify(marker)} {{file}}`, timeoutSeconds: 5, params: [param('file')] };
    const err = await executeProjectCommand(command, { cwd: dir, args: { other: 'x' } }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ParamValueError);
    expect((err as ParamValueError).code).toBe('INVALID_ARGUMENT');
    expect(fs.existsSync(marker)).toBe(false);
  });

  it('C-NS1 a command without params on a platform without sh returns a result', async () => {
    let asked = false;
    const r = await executeProjectCommand(
      { run: 'echo ran', timeoutSeconds: 10 },
      {
        cwd: dir,
        shAvailable: () => {
          asked = true;
          return false;
        },
      },
    );
    expect(asked).toBe(false);
    expect(r.exitCode).toBe(0);
    expect(r.run).toBe('echo ran');
    expect(r.output).toContain('ran');
    expect(r.timeoutCause).toBeNull();
  });
});

describe('result shape (M68 ek6cb95o)', () => {
  it.runIf(posix)('C-RS1 run keeps env references unexpanded', async () => {
    const r = await executeProjectCommand(
      { run: 'echo $C4S_EXEC_TEST {{word}}', timeoutSeconds: 10, params: [param('word')] },
      { cwd: dir, args: { word: 'w' }, env: { ...process.env, C4S_EXEC_TEST: 'expanded-value' } },
    );
    expect(r.run).toBe(`echo $C4S_EXEC_TEST 'w'`);
    expect(r.run).not.toContain('expanded-value');
    expect(r.output).toContain('expanded-value w');
  });

  it.runIf(posix)('C-RS4 result carries run after substitution', async () => {
    const r = await executeProjectCommand(
      {
        run: `printf '%s\\n' {{names}} {{flag}} done`,
        timeoutSeconds: 10,
        params: [param('names', { multiple: true }), param('flag')],
      },
      { cwd: dir, args: { names: ['a b', "it's"] } },
    );
    expect(r.run).toBe(`printf '%s\\n' 'a b' 'it'\\''s' done`);
    expect(r).toMatchObject({ exitCode: 0, timedOut: false, timeoutCause: null, truncated: false, lines: 3 });
    expect(r.output).toBe("a b\nit's\ndone\n");
    expect(r.executionId).toBeUndefined();
  });

  it.runIf(posix)('lines counts the whole output, not the cut fragment', async () => {
    const r = await executeProjectCommand(
      { run: `i=0; while [ $i -lt 500 ]; do echo line-$i; i=$((i+1)); done; printf last`, timeoutSeconds: 10 },
      { cwd: dir, outputLimit: 100 },
    );
    expect(r.truncated).toBe(true);
    expect(r.lines).toBe(501);
  });
});

describe('exitCode (M68 ek6cb95o)', () => {
  it.runIf(posix)(
    'C-EX1 killed after a limit gives exitCode null',
    async () => {
      const r = await executeProjectCommand({ run: 'echo started; sleep 30', timeoutSeconds: 1 }, { cwd: dir });
      expect(r).toMatchObject({ exitCode: null, timedOut: true, timeoutCause: 'command' });
      expect(r.output).toContain('started');
      expect(r.durationMs).toBeLessThan(10_000);
    },
    20_000,
  );

  it.runIf(posix)(
    'C-EX2 caller abort gives exitCode null with timedOut: false',
    async () => {
      const controller = new AbortController();
      const pending = executeProjectCommand({ run: 'sleep 30', timeoutSeconds: 30 }, { cwd: dir, signal: controller.signal });
      setTimeout(() => controller.abort(), 200);
      const r = await pending;
      expect(r).toMatchObject({ exitCode: null, timedOut: false, timeoutCause: null });
      expect(r.durationMs).toBeLessThan(10_000);
    },
    20_000,
  );

  it.runIf(posix)('C-EX3 an unsent signal gives 128 + n', async () => {
    const r = await executeProjectCommand({ run: 'kill -TERM $$', timeoutSeconds: 10 }, { cwd: dir });
    expect(r).toMatchObject({ exitCode: 128 + os.constants.signals.SIGTERM, timedOut: false, timeoutCause: null });
  });

  it.runIf(posix)('C-EX4 a failed shell start gives 127', async () => {
    const r = await executeProjectCommand({ run: 'echo never', timeoutSeconds: 10 }, { cwd: path.join(dir, 'missing-dir') });
    expect(r).toMatchObject({ exitCode: 127, timedOut: false, timeoutCause: null });
    expect(r.output).toContain('failed to start the command');
  });

  it.runIf(posix)('C-EX4 a missing program gives 127 as a result, not a refusal', async () => {
    const r = await executeProjectCommand({ run: 'c4s-no-such-command-xyz --flag', timeoutSeconds: 10 }, { cwd: dir });
    expect(r.exitCode).toBe(127);
  });
});

describe('time limits versus the caller deadline (M68 0gigzc06)', () => {
  /** A fixed injected clock: the deadline is measured against it, the timer runs in real time. */
  const NOW = 1_700_000_000_000;
  const now = () => NOW;

  it('the reserve is 120 s', () => {
    expect(COMMAND_DEADLINE_RESERVE_SECONDS).toBe(120);
    expect(COMMAND_DEADLINE_RESERVE_MS).toBe(120_000);
  });

  it('C-TL1 with no deadline the limit equals timeoutSeconds', () => {
    expect(effectiveLimit(7, undefined, NOW)).toEqual({ limitMs: 7_000, cause: 'command' });
    expect(effectiveLimit(3_600, undefined, NOW)).toEqual({ limitMs: 3_600_000, cause: 'command' });
  });

  it('with a deadline the limit is min(timeoutSeconds, timeToDeadline - reserve)', () => {
    // Plenty of time: the own limit binds.
    expect(effectiveLimit(10, NOW + 3_600_000, NOW)).toEqual({ limitMs: 10_000, cause: 'command' });
    // Little time: the deadline binds.
    expect(effectiveLimit(600, NOW + COMMAND_DEADLINE_RESERVE_MS + 5_000, NOW)).toEqual({ limitMs: 5_000, cause: 'deadline' });
    // A tie binds the own limit.
    expect(effectiveLimit(5, NOW + COMMAND_DEADLINE_RESERVE_MS + 5_000, NOW)).toEqual({ limitMs: 5_000, cause: 'command' });
    // No more than the reserve left: no start.
    expect(effectiveLimit(5, NOW + COMMAND_DEADLINE_RESERVE_MS, NOW)).toBeNull();
    expect(effectiveLimit(5, NOW - 1, NOW)).toBeNull();
  });

  it.runIf(posix)(
    'C-TL1 with no deadline the command runs to timeoutSeconds',
    async () => {
      const r = await executeProjectCommand({ run: 'sleep 30', timeoutSeconds: 1 }, { cwd: dir, now });
      expect(r).toMatchObject({ timedOut: true, timeoutCause: 'command', exitCode: null });
      expect(r.durationMs).toBeGreaterThanOrEqual(900);
      expect(r.durationMs).toBeLessThan(10_000);
    },
    20_000,
  );

  it.runIf(posix)(
    'C-TC1 timeoutCause command after timeoutSeconds',
    async () => {
      const r = await executeProjectCommand(
        { run: 'sleep 30', timeoutSeconds: 1 },
        { cwd: dir, now, deadline: NOW + COMMAND_DEADLINE_RESERVE_MS + 60_000 },
      );
      expect(r).toMatchObject({ timedOut: true, timeoutCause: 'command', exitCode: null });
      expect(r.durationMs).toBeLessThan(10_000);
    },
    20_000,
  );

  it.runIf(posix)(
    'C-TC2 timeoutCause deadline after the deadline',
    async () => {
      const r = await executeProjectCommand(
        { run: 'echo started; sleep 30', timeoutSeconds: 600 },
        { cwd: dir, now, deadline: NOW + COMMAND_DEADLINE_RESERVE_MS + 500 },
      );
      expect(r).toMatchObject({ timedOut: true, timeoutCause: 'deadline', exitCode: null });
      expect(r.output).toContain('started');
      expect(r.durationMs).toBeLessThan(10_000);
    },
    20_000,
  );

  it.runIf(posix)('C-TC3 timeoutCause null when finished in time', async () => {
    const withDeadline = await executeProjectCommand(
      { run: 'echo done', timeoutSeconds: 10 },
      { cwd: dir, now, deadline: NOW + COMMAND_DEADLINE_RESERVE_MS + 10_000 },
    );
    expect(withDeadline).toMatchObject({ exitCode: 0, timedOut: false, timeoutCause: null });
    const without = await executeProjectCommand({ run: 'echo done', timeoutSeconds: 10 }, { cwd: dir });
    expect(without).toMatchObject({ exitCode: 0, timedOut: false, timeoutCause: null });
  });

  it('with no more than the reserve left the command does not start', async () => {
    const marker = path.join(dir, 'ran');
    for (const deadline of [NOW + COMMAND_DEADLINE_RESERVE_MS, NOW + 1_000, NOW - 1_000]) {
      const r = await executeProjectCommand(
        { run: `touch ${JSON.stringify(marker)} {{file}}`, timeoutSeconds: 10, params: [param('file', { default: 'x' })] },
        { cwd: dir, now, deadline, shAvailable: () => true },
      );
      expect(r).toEqual({
        run: `touch ${JSON.stringify(marker)} 'x'`,
        timedOut: true,
        timeoutCause: 'deadline',
        exitCode: null,
        durationMs: 0,
        output: '',
        truncated: false,
        lines: 0,
      });
    }
    expect(fs.existsSync(marker)).toBe(false);
  });
});
