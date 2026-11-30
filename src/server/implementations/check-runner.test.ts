/**
 * 2.1.109 — M65 `Domain > Pętla` (`ao0op0lo`): the runner of one check — the
 * command runs in the code root, its exit code comes back as is (`127` for a
 * missing command), past `timeoutSeconds` the whole process tree is killed, and
 * the output is cut to a fixed limit, head and tail.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { CHECK_OUTPUT_LIMIT, clipOutput, OutputClip, runCheck } from './check-runner.js';

const posix = process.platform !== 'win32';
const node = JSON.stringify(process.execPath);

let dir: string;
beforeEach(() => {
  dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'c4s-check-runner-')));
});
afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});

const script = (name: string, body: string): string => {
  const p = path.join(dir, name);
  fs.writeFileSync(p, body);
  return `${node} ${JSON.stringify(p)}`;
};

const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

describe('OutputClip — the fixed output limit (M65 ao0op0lo)', () => {
  it('[ac:ac-wyjscie-checka-dluzsze-niz-staly-limi] output within the limit is kept whole', () => {
    expect(clipOutput('abc', 10)).toEqual({ output: 'abc', truncated: false });
    expect(clipOutput('0123456789', 10)).toEqual({ output: '0123456789', truncated: false });
  });

  it('[ac:ac-wyjscie-checka-dluzsze-niz-staly-limi] longer output is cut to its head and tail with a marker of what was cut', () => {
    const { output, truncated } = clipOutput('HEAD-' + 'x'.repeat(100) + '-TAIL', 10);
    expect(truncated).toBe(true);
    expect(output.startsWith('HEAD-')).toBe(true);
    expect(output.endsWith('-TAIL')).toBe(true);
    expect(output).toContain('[100 characters cut]');
  });

  it('[ac:ac-wyjscie-checka-dluzsze-niz-staly-limi] chunks pushed one by one give the same head and tail as the whole text', () => {
    const text = Array.from({ length: 500 }, (_, i) => `line ${i}\n`).join('');
    const clip = new OutputClip(200);
    for (let i = 0; i < text.length; i += 7) clip.push(text.slice(i, i + 7));
    expect(clip.text()).toBe(clipOutput(text, 200).output);
    expect(clip.truncated).toBe(true);
  });
});

describe('runCheck (M65 ao0op0lo)', () => {
  it('[section:ao0op0lo] runs the command in the code root and returns exit code 0 with its output', async () => {
    const r = await runCheck(
      { name: 'cwd', run: script('cwd.js', 'console.log(process.cwd()); console.error("on stderr");'), timeoutSeconds: 30 },
      { cwd: dir },
    );
    expect(r).toMatchObject({ name: 'cwd', exitCode: 0, timedOut: false, truncated: false });
    expect(r.output).toContain(dir);
    expect(r.output).toContain('on stderr');
  });

  it('[ac:ac-check-zakonczony-kodem-roznym-od-0-wr] a failing command returns its own non-zero exit code', async () => {
    const r = await runCheck({ name: 'fail', run: script('fail.js', 'console.log("broken"); process.exit(3);'), timeoutSeconds: 30 }, { cwd: dir });
    expect(r.exitCode).toBe(3);
    expect(r.timedOut).toBe(false);
    expect(r.output).toContain('broken');
  });

  it.runIf(posix)('[ac:ac-check-zakonczony-kodem-127-przenosi-i] a command the shell does not find returns 127', async () => {
    const r = await runCheck({ name: 'missing', run: 'c4s-no-such-command-xyz --flag', timeoutSeconds: 30 }, { cwd: dir });
    expect(r.exitCode).toBe(127);
    expect(r.timedOut).toBe(false);
  });

  it('[ac:ac-wyjscie-checka-dluzsze-niz-staly-limi] a long output is cut to the limit, head and tail', async () => {
    const r = await runCheck(
      {
        name: 'loud',
        run: script('loud.js', 'process.stdout.write("FIRST" + "y".repeat(5000) + "LAST");'),
        timeoutSeconds: 30,
      },
      { cwd: dir, outputLimit: 100 },
    );
    expect(r.exitCode).toBe(0);
    expect(r.truncated).toBe(true);
    expect(r.output.startsWith('FIRST')).toBe(true);
    expect(r.output.endsWith('LAST')).toBe(true);
    expect(r.output.length).toBeLessThan(200);
    expect(CHECK_OUTPUT_LIMIT).toBeGreaterThan(0);
  });

  it.runIf(posix)(
    '[ac:ac-check-ktory-przekracza-timeoutseconds] past timeoutSeconds the whole process tree is killed and the result says so',
    async () => {
      const pidFile = path.join(dir, 'grandchild.pid');
      const run = script(
        'hang.js',
        [
          "const { spawn } = require('node:child_process');",
          "const c = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });",
          `require('node:fs').writeFileSync(${JSON.stringify(pidFile)}, String(c.pid));`,
          'console.log("started");',
          'setInterval(() => {}, 1000);',
        ].join('\n'),
      );
      const r = await runCheck({ name: 'hang', run, timeoutSeconds: 1 }, { cwd: dir });
      expect(r.timedOut).toBe(true);
      expect(r.exitCode).toBeNull();
      expect(r.output).toContain('started');
      expect(r.durationMs).toBeLessThan(10_000);
      const grandchild = Number(fs.readFileSync(pidFile, 'utf8'));
      // SIGKILL is delivered asynchronously; give the kernel a moment.
      for (let i = 0; i < 50 && alive(grandchild); i++) await new Promise((res) => setTimeout(res, 50));
      expect(alive(grandchild)).toBe(false);
    },
    20_000,
  );
});
