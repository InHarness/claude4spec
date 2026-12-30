/**
 * 2.1.117 — M68 (Project Commands): the project's command registry, key
 * `commands` of `.claude4spec/config.json` (M68 `v38b9gxj`, `eifuhn0u`).
 *
 * | Klucz | Typ | Default | Walidacja | Klasa efektu | Blokada wznowienia | Zapis przez API | Wymaga możliwości |
 * |---|---|---|---|---|---|---|---|
 * | `commands` | lista obiektów `{ id, kind, run, timeoutSeconds, params? }`; `params` to lista obiektów `{ name, description, required, default?, multiple?, pattern? }` | `[]`; `params` domyślnie `[]` | `id` niepuste, unikalne, w kebab-case; `kind` ∈ `check` \| `setup` \| `other`; `run` niepuste; `timeoutSeconds` od 1 do 3600; `name` parametru unikalne w komendzie, w gramatyce `id`; `description` niepusty; każdy znacznik `{{nazwa}}` w `run` ma deklarację, a każda deklaracja ma znacznik; znacznik stoi jako osobne słowo poza cudzysłowem; `pattern` to poprawne wyrażenie regularne; `default` (przy `multiple` lista) zgodny z `pattern`, jawnym albo domyślnym, i bez NUL; `kind: check` nie ma parametru wymaganego bez `default`; niepuste `params` wymaga `$schemaVersion` co najmniej `7` | `per-operacja` | nie | nie | |
 *
 * A command is `id`, a kind, `run` with its time limit and its call
 * parameters (2.2.47, M68 `eifuhn0u`, `3jem3087`). It has no text description:
 * the exact `run` says what it does; only a parameter has a description,
 * because `run` does not say what value to give. `run` and the parameters'
 * `default` carry no secrets — they are copied into the `settings` of a
 * workflow run file, which goes into the git history; a secret reaches the
 * command through the environment variables of the process. The registry
 * changes only by hand-editing the file.
 *
 * Shared by the server (the file's validation and the `4 → 5` migration) and
 * the client (the read-only `#commands` settings card).
 */

/**
 * The kinds of a command (M68 `eifuhn0u`):
 *  - `check` — a fast check of the project without effects outside the tree
 *    (compilation, types, lint); runnable without values, and without values
 *    it checks the whole project — an optional param may narrow the check;
 *  - `setup` — preparing the environment (installing dependencies, generating);
 *  - `other` — a command that is neither a check nor an environment setup.
 */
export const PROJECT_COMMAND_KINDS = ['check', 'setup', 'other'] as const;
export type ProjectCommandKind = (typeof PROJECT_COMMAND_KINDS)[number];

/**
 * One call parameter of a command (M68 `v38b9gxj`). `run` points at it with
 * the marker `{{name}}`, a separate word outside quotes.
 */
export interface ProjectCommandParam {
  name: string;
  description: string;
  required: boolean;
  /** The value used when the caller gives none; a list when `multiple`. */
  default?: string | string[];
  /** The caller may give a list of values, each its own shell word. */
  multiple?: boolean;
  /** A regular expression every value must match whole; absent means {@link DEFAULT_PARAM_PATTERN}. */
  pattern?: string;
}

/** One entry of `commands`. `params` absent means `[]`. */
export interface ProjectCommand {
  id: string;
  kind: ProjectCommandKind;
  run: string;
  timeoutSeconds: number;
  params?: ProjectCommandParam[];
}

/** The config key of the registry. */
export const PROJECT_COMMANDS_KEY = 'commands';

/** The bounds of a command's `timeoutSeconds`. */
export const COMMAND_TIMEOUT_MIN_SECONDS = 1;
export const COMMAND_TIMEOUT_MAX_SECONDS = 3600;

/** `id` in kebab-case: lowercase letters and digits, words joined by single hyphens. */
export const COMMAND_ID_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

/**
 * The default `pattern` of a param (M68 `3jem3087`): a non-empty value that
 * does not start with `-` and has no control character (U+0000–U+001F,
 * U+007F).
 */
export const DEFAULT_PARAM_PATTERN = '[^\\-\\x00-\\x1F\\x7F][^\\x00-\\x1F\\x7F]*';

/** The lowest `$schemaVersion` of `config.json` that may carry non-empty `params`. */
export const COMMAND_PARAMS_MIN_SCHEMA_VERSION = 7;

/**
 * The marker of a param in `run`: `{{name}}` with `name` in the grammar of
 * {@link COMMAND_ID_RE}. Other text in double braces (e.g. a Go template
 * `{{.Names}}`, `{{json .}}`) is not a marker and is left as it is.
 */
const PARAM_MARKER_RE = new RegExp(`\\{\\{(${COMMAND_ID_RE.source.slice(1, -1)})\\}\\}`, 'g');

/** Characters that end an unquoted shell word besides whitespace. */
const SHELL_WORD_DELIMITERS = new Set([';', '&', '|', '(', ')', '<', '>']);

/**
 * The param's pattern compiled to match a value whole (the explicit `pattern`,
 * else {@link DEFAULT_PARAM_PATTERN}). Throws on an invalid explicit pattern.
 */
export function compileParamPattern(pattern: string | undefined): RegExp {
  return new RegExp(`^(?:${pattern ?? DEFAULT_PARAM_PATTERN})$`);
}

/**
 * Whether `value` passes the character rules of the param: no NUL, ever, and a
 * whole match of the explicit or default pattern.
 */
export function paramValueAllowed(param: Pick<ProjectCommandParam, 'pattern'>, value: string): boolean {
  if (value.includes('\u0000')) return false;
  return compileParamPattern(param.pattern).test(value);
}

/** Whether a param holds a default that is a value (a non-empty list when a list). */
function hasDefaultValue(p: Pick<ProjectCommandParam, 'default'>): boolean {
  if (p.default === undefined) return false;
  return Array.isArray(p.default) ? p.default.length > 0 : true;
}

/**
 * Whether the command is runnable without values (M68 `eifuhn0u`): every
 * required param has a `default`. A command without params always is.
 */
export function isRunnableWithoutValues(command: Pick<ProjectCommand, 'params'>): boolean {
  return (command.params ?? []).every((p) => !p.required || hasDefaultValue(p));
}

/**
 * For each index of `run`: whether it lies inside quotes, and whether it is
 * escaped by a backslash — a POSIX shell reading of single quotes, double
 * quotes and backslash escapes.
 */
function quoteMap(run: string): { quoted: boolean[]; escaped: boolean[] } {
  const quoted: boolean[] = new Array(run.length).fill(false);
  const escaped: boolean[] = new Array(run.length).fill(false);
  let state: 'none' | 'single' | 'double' = 'none';
  for (let i = 0; i < run.length; i++) {
    const ch = run[i];
    quoted[i] = state !== 'none';
    if (state === 'single') {
      if (ch === "'") state = 'none';
      continue;
    }
    if (ch === '\\') {
      if (i + 1 < run.length) {
        escaped[i + 1] = true;
        quoted[i + 1] = state !== 'none';
        i++;
      }
      continue;
    }
    if (state === 'double') {
      if (ch === '"') state = 'none';
      continue;
    }
    if (ch === "'") state = 'single';
    else if (ch === '"') state = 'double';
  }
  return { quoted, escaped };
}

/** Whether the character at `i` ends an unquoted shell word (or `i` is past either end). */
function isWordBoundary(run: string, i: number, map: { quoted: boolean[]; escaped: boolean[] }): boolean {
  if (i < 0 || i >= run.length) return true;
  if (map.quoted[i] || map.escaped[i]) return false;
  const ch = run.charAt(i);
  return /\s/.test(ch) || SHELL_WORD_DELIMITERS.has(ch);
}

/** The markers of `run` with their names and positions, in order. */
function paramMarkers(run: string): { name: string; start: number; end: number }[] {
  const out: { name: string; start: number; end: number }[] = [];
  for (const m of run.matchAll(PARAM_MARKER_RE)) {
    const start = m.index ?? 0;
    out.push({ name: m[1] ?? '', start, end: start + m[0].length });
  }
  return out;
}

/** One marker of `run`: the param's name and its position `[start, end)` in `run`. */
export interface ParamMarker {
  name: string;
  start: number;
  end: number;
}

/**
 * The markers of `run` that stand as markers (M68 `3jem3087`): `{{name}}` in
 * the marker grammar, outside quotes and as a separate shell word, in order.
 * Other text in double braces (`{{.Names}}`), and a marker-like text inside
 * quotes or glued to another word, is not among them. When `declared` is
 * given, only markers of those names are returned.
 */
export function paramMarkerWords(run: string, declared?: ReadonlySet<string>): ParamMarker[] {
  const map = quoteMap(run);
  return paramMarkers(run).filter(
    (m) =>
      (declared === undefined || declared.has(m.name)) &&
      !map.quoted[m.start] &&
      !map.escaped[m.start] &&
      isWordBoundary(run, m.start - 1, map) &&
      isWordBoundary(run, m.end, map),
  );
}

/**
 * The rule of one command's `params` against its `run`. Returns the first
 * violation as a message pinned to `at` (the command's path), or `null`.
 */
function commandParamsError(at: string, kind: string, run: string, value: unknown): string | null {
  const shape = '{ name, description, required, default?, multiple?, pattern? }';
  const params = value === undefined ? [] : value;
  if (!Array.isArray(params)) return `${at}.params must be a list of ${shape}`;
  const names = new Set<string>();
  for (let j = 0; j < params.length; j++) {
    const e = params[j] as unknown;
    const pat = `${at}.params[${j}]`;
    if (e === null || typeof e !== 'object' || Array.isArray(e)) return `${pat} must be an object ${shape}`;
    const p = e as Record<string, unknown>;
    if (typeof p.name !== 'string' || p.name === '') return `${pat}.name must be a non-empty string`;
    if (!COMMAND_ID_RE.test(p.name)) return `${pat}.name '${p.name}' must be in kebab-case`;
    if (names.has(p.name)) return `${pat}.name '${p.name}' is not unique within the command`;
    names.add(p.name);
    if (typeof p.description !== 'string' || p.description.trim() === '') return `${pat}.description must be a non-empty string`;
    if (typeof p.required !== 'boolean') return `${pat}.required must be a boolean`;
    if (p.multiple !== undefined && typeof p.multiple !== 'boolean') return `${pat}.multiple must be a boolean`;
    let re: RegExp;
    if (p.pattern !== undefined && typeof p.pattern !== 'string') return `${pat}.pattern must be a string`;
    try {
      re = compileParamPattern(p.pattern as string | undefined);
    } catch {
      return `${pat}.pattern '${p.pattern as string}' is not a valid regular expression`;
    }
    if (p.default !== undefined) {
      let values: unknown[];
      if (p.multiple === true) {
        if (!Array.isArray(p.default)) return `${pat}.default must be a list of strings when multiple`;
        values = p.default;
      } else {
        if (typeof p.default !== 'string') return `${pat}.default must be a string`;
        values = [p.default];
      }
      for (const v of values) {
        if (typeof v !== 'string') return `${pat}.default must hold only strings`;
        if (v.includes('\u0000')) return `${pat}.default must not contain NUL`;
        if (!re.test(v)) {
          return `${pat}.default '${v}' does not match ${p.pattern === undefined ? 'the default pattern' : `pattern '${p.pattern as string}'`}`;
        }
      }
    }
    if (kind === 'check' && p.required === true && !hasDefaultValue(p as Pick<ProjectCommandParam, 'default'>)) {
      return `${pat} '${p.name}' is required without default, which a kind 'check' command may not have`;
    }
  }
  const markers = paramMarkers(run);
  const marked = new Set<string>();
  const map = quoteMap(run);
  for (const m of markers) {
    if (!names.has(m.name)) return `${at}.run marker '{{${m.name}}}' has no declaration in params`;
    if (map.quoted[m.start] || map.escaped[m.start]) return `${at}.run marker '{{${m.name}}}' must stand outside quotes`;
    if (!isWordBoundary(run, m.start - 1, map) || !isWordBoundary(run, m.end, map)) {
      return `${at}.run marker '{{${m.name}}}' must stand as a separate word`;
    }
    marked.add(m.name);
  }
  for (const name of names) {
    if (!marked.has(name)) return `${at}.params '${name}' has no marker '{{${name}}}' in run`;
  }
  return null;
}

/**
 * The whole rule of `commands` — shape and values: a list of objects
 * `{ id, kind, run, timeoutSeconds, params? }`, `id` non-empty, unique and in
 * kebab-case, `kind` one of {@link PROJECT_COMMAND_KINDS}, `run` non-empty,
 * `timeoutSeconds` an integer within the bounds, and `params` by the rules of
 * M68 `v38b9gxj` (name, description, markers, pattern, default, the `check`
 * rule). The version gate of `params` is the loader's
 * ({@link commandParamsVersionError}). Returns the first violation as a message
 * pinned to the key, or `null` when the list holds.
 */
export function projectCommandsError(value: unknown): string | null {
  const key = PROJECT_COMMANDS_KEY;
  if (!Array.isArray(value)) return `${key} must be a list of { id, kind, run, timeoutSeconds }`;
  const ids = new Set<string>();
  for (let i = 0; i < value.length; i++) {
    const e = value[i] as unknown;
    const at = `${key}[${i}]`;
    if (e === null || typeof e !== 'object' || Array.isArray(e)) return `${at} must be an object { id, kind, run, timeoutSeconds }`;
    const c = e as Record<string, unknown>;
    if (typeof c.id !== 'string' || c.id === '') return `${at}.id must be a non-empty string`;
    if (!COMMAND_ID_RE.test(c.id)) return `${at}.id '${c.id}' must be in kebab-case`;
    if (ids.has(c.id)) return `${at}.id '${c.id}' is not unique`;
    ids.add(c.id);
    if (typeof c.kind !== 'string' || !(PROJECT_COMMAND_KINDS as readonly string[]).includes(c.kind)) {
      return `${at}.kind must be one of ${PROJECT_COMMAND_KINDS.map((k) => `'${k}'`).join(' | ')}`;
    }
    if (typeof c.run !== 'string' || c.run.trim() === '') return `${at}.run must be a non-empty string`;
    if (
      !Number.isInteger(c.timeoutSeconds) ||
      (c.timeoutSeconds as number) < COMMAND_TIMEOUT_MIN_SECONDS ||
      (c.timeoutSeconds as number) > COMMAND_TIMEOUT_MAX_SECONDS
    ) {
      return `${at}.timeoutSeconds must be an integer from ${COMMAND_TIMEOUT_MIN_SECONDS} to ${COMMAND_TIMEOUT_MAX_SECONDS}`;
    }
    const paramsError = commandParamsError(at, c.kind, c.run, c.params);
    if (paramsError) return paramsError;
  }
  return null;
}

/** A deep copy of one validated param, with exactly its declared fields. */
function copyParam(p: ProjectCommandParam): ProjectCommandParam {
  const out: ProjectCommandParam = { name: p.name, description: p.description, required: p.required };
  if (p.default !== undefined) out.default = Array.isArray(p.default) ? [...p.default] : p.default;
  if (p.multiple !== undefined) out.multiple = p.multiple;
  if (p.pattern !== undefined) out.pattern = p.pattern;
  return out;
}

/**
 * A copy of a validated list, in file order, with exactly the fields of a
 * command; `params`, when the entry has it, is copied deeply.
 */
export function copyProjectCommands(list: readonly ProjectCommand[]): ProjectCommand[] {
  return list.map((c) => {
    const out: ProjectCommand = { id: c.id, kind: c.kind, run: c.run, timeoutSeconds: c.timeoutSeconds };
    if (c.params !== undefined) out.params = c.params.map(copyParam);
    return out;
  });
}

/**
 * Whether a command set needs `config.json` version 7 (M68 `v38b9gxj`): some
 * entry has non-empty `params`.
 */
export function commandsNeedParamsVersion(list: unknown): boolean {
  return firstCommandWithParams(list) !== null;
}

/** The index and `id` of the first entry with non-empty `params`, or `null`. */
function firstCommandWithParams(list: unknown): { index: number; id: string } | null {
  if (!Array.isArray(list)) return null;
  for (let i = 0; i < list.length; i++) {
    const c = list[i] as unknown;
    if (c === null || typeof c !== 'object' || Array.isArray(c)) continue;
    const params = (c as { params?: unknown }).params;
    if (Array.isArray(params) && params.length > 0) {
      const id = (c as { id?: unknown }).id;
      return { index: i, id: typeof id === 'string' ? id : '' };
    }
  }
  return null;
}

/**
 * The message of the version gate of `params`, e.g.
 * `config.json: commands[2].params (id "test-files") requires "$schemaVersion": 7, file has 6`.
 */
export function commandParamsVersionMessage(index: number, id: string, fileVersion: number): string {
  return `config.json: ${PROJECT_COMMANDS_KEY}[${index}].params (id ${JSON.stringify(id)}) requires "$schemaVersion": ${COMMAND_PARAMS_MIN_SCHEMA_VERSION}, file has ${fileVersion}`;
}

/**
 * The version gate of `params` on read: a file below version 7 whose
 * `commands` has an entry with non-empty `params` gets the message of
 * {@link commandParamsVersionMessage} for the first such entry; otherwise `null`.
 */
export function commandParamsVersionError(list: unknown, fileVersion: number): string | null {
  if (fileVersion >= COMMAND_PARAMS_MIN_SCHEMA_VERSION) return null;
  const first = firstCommandWithParams(list);
  return first === null ? null : commandParamsVersionMessage(first.index, first.id, fileVersion);
}

/**
 * A name in kebab-case: lowercase, diacritics dropped, every run of other
 * characters one hyphen, no hyphen at either end. A name with nothing left
 * becomes `check`.
 */
export function kebabCaseId(name: string): string {
  const id = name
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return id === '' ? 'check' : id;
}

/**
 * An id not in `taken`: `base`, else `base-2`, `base-3`… The returned id is
 * added to `taken`.
 */
export function uniqueCommandId(base: string, taken: Set<string>): string {
  let id = base;
  for (let n = 2; taken.has(id); n++) id = `${base}-${n}`;
  taken.add(id);
  return id;
}

/**
 * The migration step `4 → 5` of the file (M68 `v38b9gxj`), on the parsed
 * object, in place: every entry of `implementation.checks` moves to `commands`
 * (appended after the entries already there) with `id` equal to its `name` in
 * kebab-case (on a collision with the suffix `-2`, `-3`…), `kind: check` and the
 * same `run` and `timeoutSeconds`; the key `implementation.checks` leaves the
 * file (and `implementation` with it when nothing else is left in it). Returns
 * whether anything moved. Values are carried as they are — the loader validates
 * the result.
 */
export function moveChecksToCommands(raw: Record<string, unknown>): boolean {
  const impl = raw.implementation;
  if (impl === null || typeof impl !== 'object' || Array.isArray(impl) || !('checks' in impl)) return false;
  const implementation = impl as Record<string, unknown>;
  const checks = implementation.checks;
  // A `commands` that is not a list is the loader's refusal, not ours to repair:
  // nothing moves, and the migration's validation refuses the file untouched.
  if ('commands' in raw && !Array.isArray(raw.commands)) return false;
  const existing = Array.isArray(raw.commands) ? (raw.commands as unknown[]) : [];
  const taken = new Set<string>();
  for (const c of existing) {
    if (c !== null && typeof c === 'object' && typeof (c as { id?: unknown }).id === 'string') taken.add((c as { id: string }).id);
  }
  const moved: unknown[] = [];
  if (Array.isArray(checks)) {
    for (const c of checks as unknown[]) {
      if (c === null || typeof c !== 'object' || Array.isArray(c)) {
        moved.push(c);
        continue;
      }
      const check = c as Record<string, unknown>;
      const name = typeof check.name === 'string' ? check.name : '';
      moved.push({ id: uniqueCommandId(kebabCaseId(name), taken), kind: 'check', run: check.run, timeoutSeconds: check.timeoutSeconds });
    }
  }
  raw.commands = [...existing, ...moved];
  delete implementation.checks;
  if (Object.keys(implementation).length === 0) delete raw.implementation;
  return true;
}
