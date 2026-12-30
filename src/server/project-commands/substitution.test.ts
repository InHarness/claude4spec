import { spawnSync } from 'node:child_process';
import { describe, expect, it } from 'vitest';
import type { ProjectCommandParam } from '../../shared/project-commands.js';
import {
  buildRun,
  ParamValueError,
  resolveParamValues,
  shellQuote,
  substituteRun,
  type ParamValues,
} from './substitution.js';

const files: ProjectCommandParam = { name: 'files', description: 'Test files to run', required: false, multiple: true };
const target: ProjectCommandParam = { name: 'target', description: 'The build target', required: true };
const mode: ProjectCommandParam = { name: 'mode', description: 'The mode', required: true, default: 'fast' };
const grep: ProjectCommandParam = { name: 'grep', description: 'A test name filter', required: false, pattern: '[\\s\\S]*' };

/** The refusal of a call, or a failure when the call is accepted. */
function refusal(params: ProjectCommandParam[], values?: ParamValues): ParamValueError {
  try {
    resolveParamValues(params, values);
  } catch (e) {
    expect(e).toBeInstanceOf(ParamValueError);
    return e as ParamValueError;
  }
  throw new Error('expected an INVALID_ARGUMENT refusal');
}

describe('resolveParamValues — refusals (M68 3jem3087)', () => {
  it('[ac:ac-run-command-bez-wartosci-parametru-wy] a missing required value without default gives INVALID_ARGUMENT', () => {
    const e = refusal([target], {});
    expect(e.code).toBe('INVALID_ARGUMENT');
    expect(e.param).toBe('target');
    expect(e.message).toContain("'target'");
    const list: ProjectCommandParam = { name: 'paths', description: 'Paths', required: true, multiple: true };
    expect(refusal([list], { paths: [] }).param).toBe('paths');
  });

  it('[ac:ac-run-command-z-nazwa-parametru-spoza-d] an undeclared param name gives INVALID_ARGUMENT', () => {
    const e = refusal([files], { file: ['a.ts'] });
    expect(e.code).toBe('INVALID_ARGUMENT');
    expect(e.param).toBe('file');
    expect(e.message).toContain("'file'");
    expect(refusal([], { files: 'a.ts' }).code).toBe('INVALID_ARGUMENT');
  });

  it('[ac:ac-run-command-z-wartoscia-niezgodna-z-p] a value failing the pattern gives INVALID_ARGUMENT', () => {
    const digits: ProjectCommandParam = { name: 'shard', description: 'Shard number', required: false, pattern: '[0-9]+' };
    const e = refusal([digits], { shard: '1a' });
    expect(e.code).toBe('INVALID_ARGUMENT');
    expect(e.message).toContain("'shard'");
    expect(resolveParamValues([digits], { shard: '12' })).toEqual({ shard: ['12'] });
    // the pattern matches the value whole, not a part of it
    expect(refusal([digits], { shard: 'x12y' }).code).toBe('INVALID_ARGUMENT');
  });

  it('refuses a single string for a multiple param and a list for a non-multiple one', () => {
    expect(refusal([files], { files: 'a.ts' }).param).toBe('files');
    expect(refusal([target], { target: ['x'] }).param).toBe('target');
  });
});

describe('resolveParamValues — character rules (M68 3jem3087)', () => {
  it('[ac:ac-pusta-wartosc-parametru-przy-domyslny] an empty value under the default pattern gives INVALID_ARGUMENT', () => {
    const e = refusal([target], { target: '' });
    expect(e.code).toBe('INVALID_ARGUMENT');
    expect(e.param).toBe('target');
    expect(refusal([files], { files: ['a.ts', ''] }).code).toBe('INVALID_ARGUMENT');
  });

  it('[ac:ac-wartosc-parametru-zaczynajaca-sie-od] a value starting with - gives INVALID_ARGUMENT', () => {
    const e = refusal([target], { target: '--watch' });
    expect(e.code).toBe('INVALID_ARGUMENT');
    expect(e.param).toBe('target');
    expect(resolveParamValues([target], { target: 'a-b' })).toEqual({ target: ['a-b'] });
  });

  it('[ac:ac-wartosc-parametru-ze-znakiem-nowej-li] a value with a newline gives INVALID_ARGUMENT', () => {
    const e = refusal([target], { target: 'a\nrm -rf /' });
    expect(e.code).toBe('INVALID_ARGUMENT');
    expect(e.param).toBe('target');
    expect(refusal([target], { target: 'a\u007fb' }).code).toBe('INVALID_ARGUMENT');
    // an explicit pattern may allow a newline, an empty value or an option
    expect(resolveParamValues([grep], { grep: 'a\nb' })).toEqual({ grep: ['a\nb'] });
    expect(resolveParamValues([grep], { grep: '' })).toEqual({ grep: [''] });
    expect(resolveParamValues([grep], { grep: '-x' })).toEqual({ grep: ['-x'] });
  });

  it('[ac:ac-wartosc-parametru-z-bajtem-nul-daje-o] NUL gives INVALID_ARGUMENT even with an explicit pattern', () => {
    const e = refusal([grep], { grep: 'a\u0000b' });
    expect(e.code).toBe('INVALID_ARGUMENT');
    expect(e.param).toBe('grep');
    expect(e.message).toContain('NUL');
    expect(refusal([target], { target: 'a\u0000' }).code).toBe('INVALID_ARGUMENT');
  });
});

describe('resolveParamValues — defaults and lists (M68 3jem3087)', () => {
  it('a caller without values gets the defaults; an optional param without a value has none', () => {
    expect(resolveParamValues([mode, files])).toEqual({ mode: ['fast'], files: [] });
    expect(resolveParamValues(undefined)).toEqual({});
  });

  it('a given value overrides the default; a list gives every value; an empty list means no value', () => {
    expect(resolveParamValues([mode], { mode: 'slow' })).toEqual({ mode: ['slow'] });
    expect(resolveParamValues([files], { files: ['a.ts', 'b c.ts'] })).toEqual({ files: ['a.ts', 'b c.ts'] });
    const withDefault: ProjectCommandParam = { ...files, default: ['src'] };
    expect(resolveParamValues([withDefault], { files: [] })).toEqual({ files: ['src'] });
    expect(resolveParamValues([files], { files: [] })).toEqual({ files: [] });
  });
});

/** Whether a POSIX `sh` is available to run the round trips. */
const hasSh = (() => {
  const r = spawnSync('sh', ['-c', 'exit 0'], { encoding: 'utf8' });
  return r.error === undefined && r.status === 0;
})();

/** The arguments `sh -c` passes to `printf` in the final `run`, one per line, bracketed. */
function argvOf(run: string): string[] {
  const r = spawnSync('sh', ['-c', run], { encoding: 'utf8', env: { ...process.env, HOME: '/home/someone' } });
  expect(r.status).toBe(0);
  return r.stdout.split('\n').filter((l) => l !== '');
}

const printArgs = { run: "printf '[%s]\\n' {{target}}", params: [{ ...target, pattern: '[\\s\\S]*' }] };

describe('substituteRun — quoted substitution (M68 3jem3087)', () => {
  it('[C-S1] a value replaces its marker in single quotes', () => {
    expect(buildRun({ run: 'npx vitest run {{target}}', params: [target] }, { target: 'src/a.test.ts' })).toBe(
      "npx vitest run 'src/a.test.ts'",
    );
    // a default is quoted the same way; a multiple value gives one quoted word per element
    expect(buildRun({ run: 'build --mode {{mode}}', params: [mode] })).toBe("build --mode 'fast'");
    expect(buildRun({ run: 'npx vitest run {{files}} --reporter dot', params: [files] }, { files: ['a.ts', 'b c.ts'] })).toBe(
      "npx vitest run 'a.ts' 'b c.ts' --reporter dot",
    );
    // text in double braces that is not a declared marker stays as it is; env references stay literal
    expect(
      buildRun({ run: "docker ps --format '{{.Names}}' {{target}} > $HOME/out {{json .}}", params: [target] }, { target: 'x' }),
    ).toBe("docker ps --format '{{.Names}}' 'x' > $HOME/out {{json .}}");
    expect(substituteRun('echo {{other}} {{target}}', [target], { target: ['v'] })).toBe("echo {{other}} 'v'");
  });

  it('[C-S2] an optional param without a value disappears with its word', () => {
    expect(buildRun({ run: 'npx vitest run {{files}} --reporter dot', params: [files] })).toBe('npx vitest run --reporter dot');
    expect(buildRun({ run: 'npx vitest run {{files}} --reporter dot', params: [files] }, { files: [] })).toBe(
      'npx vitest run --reporter dot',
    );
    expect(buildRun({ run: 'npx vitest run {{files}}', params: [files] })).toBe('npx vitest run');
    expect(buildRun({ run: '{{files}} x', params: [files] })).toBe('x');
    expect(buildRun({ run: 'a {{files}} {{grep}} b', params: [files, grep] })).toBe('a b');
    expect(buildRun({ run: 'a {{files}}; b', params: [files] })).toBe('a; b');
  });

  it.skipIf(!hasSh)('[C-S2] sh round trip: the removed word leaves no empty argument', () => {
    const run = buildRun({ run: "printf '[%s]\\n' first {{files}} last", params: [files] });
    expect(argvOf(run)).toEqual(['[first]', '[last]']);
  });

  it('[C-S3] a value with an apostrophe is one word, apostrophe included', () => {
    expect(shellQuote("it's")).toBe("'it'\\''s'");
    expect(buildRun({ run: 'grep {{target}}', params: [target] }, { target: "it's" })).toBe("grep 'it'\\''s'");
  });

  it.skipIf(!hasSh)('[C-S3] sh round trip: an apostrophe stays inside one argument', () => {
    expect(argvOf(buildRun(printArgs, { target: "it's a 'quoted' word" }))).toEqual(["[it's a 'quoted' word]"]);
    expect(argvOf(buildRun(printArgs, { target: "'" }))).toEqual(["[']"]);
  });

  it('[C-S4] a value with shell metacharacters is one word, not code', () => {
    const value = 'a; rm -rf / $(echo x) `id` | cat && $HOME > f';
    expect(buildRun(printArgs, { target: value })).toBe(`printf '[%s]\\n' '${value}'`);
  });

  it.skipIf(!hasSh)('[C-S4] sh round trip: metacharacters stay one argument and are not run', () => {
    const value = 'a; echo pwned $(echo sub) `echo tick` | cat && $HOME > f\n* "dq" \\';
    expect(argvOf(buildRun(printArgs, { target: value }))).toEqual([
      '[a; echo pwned $(echo sub) `echo tick` | cat && $HOME > f',
      '* "dq" \\]',
    ]);
    const multi = buildRun({ run: "printf '[%s]\\n' {{files}}", params: [files] }, { files: ['x; y', '$(z)', "o'k"] });
    expect(argvOf(multi)).toEqual(['[x; y]', '[$(z)]', "[o'k]"]);
  });
});
