import { compileParamPattern, paramMarkerWords, type ProjectCommandParam } from '../../shared/project-commands.js';

/**
 * 2.2.47 — M68 `Domain > Parametry wywołania` (`3jem3087`): resolving the
 * values a caller passes for a command's params, before the command starts.
 *
 *  - The caller passes values by name. A name the command does not declare,
 *    and a required param with no value and no `default`, are refused with
 *    `INVALID_ARGUMENT`; the command does not start.
 *  - A param without a value takes its `default`. A caller without a model
 *    (the `checks` node) passes no values at all and so gets the defaults.
 *  - A `multiple` param takes a list, each value its own shell word; an empty
 *    list means "no value". A single string for a `multiple` param, or a list
 *    for a param that is not `multiple`, is refused.
 *  - Every value passes the character rules: NUL is refused always, even under
 *    an explicit `pattern` (a process argument cannot carry it); otherwise the
 *    value must match whole the explicit `pattern` or the default one
 *    (non-empty, not starting with `-`, no U+0000–U+001F / U+007F).
 *
 * Then {@link substituteRun} builds the final `run`: each value one POSIX shell
 * word in single quotes, an apostrophe written `'\''`; a param without a value
 * disappears together with its word. Nothing is shell-expanded here.
 */

/** The values a caller passes, by param name: a string, or a list for a `multiple` param. */
export type ParamValues = Readonly<Record<string, string | readonly string[]>>;

/**
 * The resolved values, by param name, for every declared param, in declaration
 * order: the list of values to insert, each one shell word; an empty list means
 * the param has no value (its word disappears).
 */
export type ResolvedParamValues = Record<string, string[]>;

/** The refusal code of a call whose values do not match the command's params. */
export const PARAM_VALUE_ERROR_CODE = 'INVALID_ARGUMENT';

/** A refusal of the caller's values; the command does not start. The message names the param. */
export class ParamValueError extends Error {
  readonly code = PARAM_VALUE_ERROR_CODE;

  constructor(
    /** The name of the param the refusal is about. */
    readonly param: string,
    message: string,
  ) {
    super(message);
    this.name = 'ParamValueError';
  }
}

/** A short, printable rendering of a value for a refusal message. */
function shown(value: string): string {
  return JSON.stringify(value);
}

/**
 * The character rules of one value of `param` (M68 `3jem3087`); throws
 * {@link ParamValueError} when the value fails them.
 */
function checkValue(param: ProjectCommandParam, re: RegExp, value: string, origin: 'value' | 'default'): void {
  const what = origin === 'default' ? `default value ${shown(value)}` : `value ${shown(value)}`;
  if (value.includes('\u0000')) {
    throw new ParamValueError(param.name, `param '${param.name}': ${what} contains NUL, which is never allowed`);
  }
  if (!re.test(value)) {
    const rule =
      param.pattern === undefined
        ? 'the default pattern (a non-empty value that does not start with "-" and has no control characters)'
        : `pattern '${param.pattern}'`;
    throw new ParamValueError(param.name, `param '${param.name}': ${what} does not match ${rule}`);
  }
}

/** The caller's value of `param` as a list (empty = no value), checking its shape. */
function givenValues(param: ProjectCommandParam, given: unknown): string[] {
  if (given === undefined) return [];
  if (param.multiple === true) {
    if (!Array.isArray(given)) {
      throw new ParamValueError(param.name, `param '${param.name}' takes a list of values (it is multiple), got a single value`);
    }
    for (const v of given as unknown[]) {
      if (typeof v !== 'string') throw new ParamValueError(param.name, `param '${param.name}': every value in the list must be a string`);
    }
    return [...(given as string[])];
  }
  if (Array.isArray(given)) {
    throw new ParamValueError(param.name, `param '${param.name}' takes a single value (it is not multiple), got a list`);
  }
  if (typeof given !== 'string') throw new ParamValueError(param.name, `param '${param.name}': the value must be a string`);
  return [given];
}

/** The `default` of `param` as a list (empty = none). */
function defaultValues(param: ProjectCommandParam): string[] {
  if (param.default === undefined) return [];
  return Array.isArray(param.default) ? [...param.default] : [param.default];
}

/**
 * Resolve the caller's `values` against the command's `params` (M68
 * `3jem3087`). Returns the values to insert for every declared param, defaults
 * applied; throws {@link ParamValueError} (`code: INVALID_ARGUMENT`, a message
 * naming the param) on the first refusal: an undeclared name, a value of the
 * wrong shape, a required param with neither a value nor a `default`, or a
 * value that fails the character rules. `values` absent means the caller
 * passes none.
 */
export function resolveParamValues(
  params: readonly ProjectCommandParam[] | undefined,
  values: ParamValues | undefined = {},
): ResolvedParamValues {
  const declared = params ?? [];
  const names = new Set(declared.map((p) => p.name));
  for (const name of Object.keys(values)) {
    if (!names.has(name)) {
      const known = declared.length === 0 ? 'the command declares no params' : `declared: ${declared.map((p) => p.name).join(', ')}`;
      throw new ParamValueError(name, `param '${name}' is not declared by the command (${known})`);
    }
  }
  const out: ResolvedParamValues = {};
  for (const param of declared) {
    const re = compileParamPattern(param.pattern);
    const given = givenValues(param, Object.prototype.hasOwnProperty.call(values, param.name) ? values[param.name] : undefined);
    let resolved: string[];
    if (given.length > 0) {
      for (const v of given) checkValue(param, re, v, 'value');
      resolved = given;
    } else {
      resolved = defaultValues(param);
      for (const v of resolved) checkValue(param, re, v, 'default');
      if (resolved.length === 0 && param.required) {
        throw new ParamValueError(param.name, `param '${param.name}' is required and has no default, but no value was given`);
      }
    }
    out[param.name] = resolved;
  }
  return out;
}

/**
 * `value` as one POSIX shell word in single quotes (M68 `3jem3087`): inside
 * single quotes nothing is special, and an apostrophe is written `'\''`
 * (close the quote, a backslash-escaped apostrophe, reopen), so the value is
 * always one argument, never shell code.
 */
export function shellQuote(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`;
}

/** Horizontal blanks around a removed marker word. */
function isBlank(ch: string | undefined): boolean {
  return ch === ' ' || ch === '\t';
}

/**
 * Build the final `run` from the command's `run` and the values resolved by
 * {@link resolveParamValues} (M68 `3jem3087`). Every marker `{{name}}` of a
 * declared param — standing outside quotes as a separate word — is replaced by
 * its values, each one single-quoted shell word ({@link shellQuote}), joined by
 * a space. A param with no value (an empty list) disappears together with its
 * word and the blanks separating it from the previous word (or the next one at
 * the start), so no double space is left. Text in double braces that is not a
 * declared marker (e.g. `{{.Names}}`) stays as it is, and nothing else of
 * `run` is touched: environment references like `$HOME` stay literal.
 */
export function substituteRun(
  run: string,
  params: readonly ProjectCommandParam[] | undefined,
  resolved: ResolvedParamValues,
): string {
  const declared = new Set((params ?? []).map((p) => p.name));
  if (declared.size === 0) return run;
  const markers = paramMarkerWords(run, declared);
  let out = run;
  // right to left, so the positions of the earlier markers stay valid
  for (let k = markers.length - 1; k >= 0; k--) {
    const m = markers[k]!;
    const values = resolved[m.name] ?? [];
    if (values.length > 0) {
      out = out.slice(0, m.start) + values.map(shellQuote).join(' ') + out.slice(m.end);
      continue;
    }
    let start = m.start;
    let end = m.end;
    while (start > 0 && isBlank(out[start - 1])) start--;
    if (start === m.start || start === 0) {
      // no blank before (or the word opens the line): drop the blanks after it instead
      start = m.start;
      while (end < out.length && isBlank(out[end])) end++;
    }
    out = out.slice(0, start) + out.slice(end);
  }
  return out;
}

/**
 * The final `run` of a command called with `values`: {@link resolveParamValues}
 * then {@link substituteRun}. Throws {@link ParamValueError} on a refusal.
 */
export function buildRun(
  command: { run: string; params?: readonly ProjectCommandParam[] },
  values?: ParamValues,
): string {
  return substituteRun(command.run, command.params, resolveParamValues(command.params, values));
}
