import { describe, expect, it } from 'vitest';
import {
  commandParamsVersionError,
  commandParamsVersionMessage,
  commandsNeedParamsVersion,
  copyProjectCommands,
  isRunnableWithoutValues,
  paramValueAllowed,
  projectCommandsError,
  type ProjectCommand,
} from './project-commands.js';

function cmd(over: Record<string, unknown>): Record<string, unknown> {
  return { id: 'test-files', kind: 'other', run: 'npx vitest run {{files}}', timeoutSeconds: 60, ...over };
}

const filesParam = { name: 'files', description: 'Test files to run', required: false, multiple: true };

describe('projectCommandsError — params (M68 v38b9gxj)', () => {
  it('accepts a command without params and one with a declared marker', () => {
    expect(projectCommandsError([cmd({ run: 'npm test' })])).toBeNull();
    expect(projectCommandsError([cmd({ params: [filesParam] })])).toBeNull();
  });

  it('keeps the existing rules', () => {
    expect(projectCommandsError([cmd({ id: 'Bad Id', params: [filesParam] })])).toMatch(/kebab-case/);
    expect(projectCommandsError([cmd({ kind: 'lint', params: [filesParam] })])).toMatch(/kind/);
    expect(projectCommandsError([cmd({ timeoutSeconds: 0, params: [filesParam] })])).toMatch(/timeoutSeconds/);
  });

  it('[ac:ac-komenda-ze-znacznikiem-nazwa-w-run-be] a {{name}} marker in run without a declaration in params fails validation', () => {
    expect(projectCommandsError([cmd({})])).toMatch(/commands\[0\]\.run marker '\{\{files\}\}' has no declaration/);
    expect(projectCommandsError([cmd({ params: [{ ...filesParam, name: 'other' }], run: 'x {{files}} {{other}}' })])).toMatch(
      /has no declaration/,
    );
  });

  it('[ac:ac-komenda-kind-check-z-parametrem-wymag] a kind: check command with a required param without default fails validation', () => {
    const required = { name: 'files', description: 'Files', required: true };
    expect(projectCommandsError([cmd({ kind: 'check', params: [required] })])).toMatch(/required without default/);
    expect(projectCommandsError([cmd({ kind: 'check', params: [{ ...required, default: 'src' }] })])).toBeNull();
    expect(projectCommandsError([cmd({ kind: 'check', params: [{ ...required, required: false }] })])).toBeNull();
    expect(projectCommandsError([cmd({ kind: 'other', params: [required] })])).toBeNull();
  });

  it('text in double braces outside the name grammar is not a marker', () => {
    expect(projectCommandsError([cmd({ run: "docker ps --format '{{.Names}}'" })])).toBeNull();
    expect(projectCommandsError([cmd({ run: 'docker inspect --format {{json .}} app' })])).toBeNull();
    expect(projectCommandsError([cmd({ run: "docker ps --format '{{.Names}}' {{files}}", params: [filesParam] })])).toBeNull();
    expect(projectCommandsError([cmd({ run: "docker ps --format '{{.Names}}' {{files}}" })])).toMatch(
      /marker '\{\{files\}\}' has no declaration/,
    );
  });

  it('a declaration without a marker fails', () => {
    expect(projectCommandsError([cmd({ run: 'npx vitest run', params: [filesParam] })])).toMatch(/has no marker '\{\{files\}\}'/);
  });

  it('a marker in quotes or glued to another word fails', () => {
    expect(projectCommandsError([cmd({ run: "npx vitest run '{{files}}'", params: [filesParam] })])).toMatch(/outside quotes/);
    expect(projectCommandsError([cmd({ run: 'npx vitest run "{{files}}"', params: [filesParam] })])).toMatch(/outside quotes/);
    expect(projectCommandsError([cmd({ run: 'npx vitest run --dir={{files}}', params: [filesParam] })])).toMatch(/separate word/);
    expect(projectCommandsError([cmd({ run: "echo 'a' {{files}} && true", params: [filesParam] })])).toBeNull();
  });

  it('an invalid regex in pattern fails', () => {
    expect(projectCommandsError([cmd({ params: [{ ...filesParam, pattern: '[a-z' }] })])).toMatch(/not a valid regular expression/);
  });

  it('a default failing the explicit or the default pattern fails', () => {
    expect(projectCommandsError([cmd({ params: [{ ...filesParam, pattern: '[a-z]+', default: ['src', 'X1'] }] })])).toMatch(
      /default 'X1' does not match pattern/,
    );
    expect(projectCommandsError([cmd({ params: [{ ...filesParam, default: ['-rf'] }] })])).toMatch(/default pattern/);
    expect(projectCommandsError([cmd({ params: [{ ...filesParam, default: 'src' }] })])).toMatch(/list of strings when multiple/);
    expect(projectCommandsError([cmd({ params: [{ ...filesParam, pattern: '[\\s\\S]*', default: ['a\u0000b'] }] })])).toMatch(/NUL/);
  });

  it('param name unique, in the id grammar, with a non-empty description', () => {
    expect(projectCommandsError([cmd({ run: 'x {{files}}', params: [filesParam, filesParam] })])).toMatch(/not unique/);
    expect(projectCommandsError([cmd({ run: 'x {{Files}}', params: [{ ...filesParam, name: 'Files' }] })])).toMatch(/kebab-case/);
    expect(projectCommandsError([cmd({ params: [{ ...filesParam, description: ' ' }] })])).toMatch(/description/);
  });
});

describe('params helpers', () => {
  it('copyProjectCommands copies params deeply', () => {
    const list: ProjectCommand[] = [
      { id: 'a', kind: 'other', run: 'x {{files}}', timeoutSeconds: 5, params: [{ ...filesParam, default: ['src'] }] },
      { id: 'b', kind: 'check', run: 'y', timeoutSeconds: 5 },
    ];
    const copy = copyProjectCommands(list);
    expect(copy).toEqual(list);
    expect(copy[0]!.params).not.toBe(list[0]!.params);
    expect(copy[0]!.params![0]!.default).not.toBe(list[0]!.params![0]!.default);
    expect('params' in copy[1]!).toBe(false);
  });

  it('tells whether a command set needs version 7 and builds the version-gate message', () => {
    expect(commandsNeedParamsVersion([{ id: 'a', params: [] }])).toBe(false);
    expect(commandsNeedParamsVersion([{ id: 'a' }, { id: 'test-files', params: [filesParam] }])).toBe(true);
    expect(commandParamsVersionMessage(2, 'test-files', 6)).toBe(
      'config.json: commands[2].params (id "test-files") requires "$schemaVersion": 7, file has 6',
    );
    expect(commandParamsVersionError([{ id: 'a' }, { id: 'test-files', params: [filesParam] }], 6)).toBe(
      'config.json: commands[1].params (id "test-files") requires "$schemaVersion": 7, file has 6',
    );
    expect(commandParamsVersionError([{ id: 'test-files', params: [filesParam] }], 7)).toBeNull();
  });

  it('runnable without values and the character rules of a value', () => {
    expect(isRunnableWithoutValues({})).toBe(true);
    expect(isRunnableWithoutValues({ params: [{ name: 'a', description: 'd', required: true }] })).toBe(false);
    expect(paramValueAllowed({}, 'src/a.ts')).toBe(true);
    expect(paramValueAllowed({}, '')).toBe(false);
    expect(paramValueAllowed({}, '-x')).toBe(false);
    expect(paramValueAllowed({}, 'a\nb')).toBe(false);
    expect(paramValueAllowed({ pattern: '[\\s\\S]*' }, 'a\u0000b')).toBe(false);
    expect(paramValueAllowed({ pattern: '[\\s\\S]*' }, '')).toBe(true);
  });
});
