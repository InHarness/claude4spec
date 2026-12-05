/**
 * 2.1.117 — M68 (Project Commands): the project's command registry, key
 * `commands` of `.claude4spec/config.json` (M68 `v38b9gxj`, `eifuhn0u`).
 *
 * | Klucz | Typ | Default | Walidacja | Klasa efektu | Blokada wznowienia | Zapis przez API | Wymaga możliwości |
 * |---|---|---|---|---|---|---|---|
 * | `commands` | lista obiektów `{ id, kind, run, timeoutSeconds }` | `[]` | `id` niepuste, unikalne, w kebab-case; `kind` ∈ `check` \| `setup` \| `other`; `run` niepuste; `timeoutSeconds` od 1 do 3600 | `per-operacja` | nie | nie | |
 *
 * A command is `id`, a kind and `run` with its time limit. It has no text
 * description: the exact `run` says what it does. `run` carries no secrets — it
 * is copied into the `settings` of a workflow run file, which goes into the git
 * history; a secret reaches the command through the environment variables of
 * the process. The registry changes only by hand-editing the file.
 *
 * Shared by the server (the file's validation and the `4 → 5` migration) and
 * the client (the read-only `#commands` settings card).
 */

/**
 * The kinds of a command (M68 `eifuhn0u`):
 *  - `check` — a fast check of the whole project, without parameters and
 *    without effects outside the tree (compilation, types, lint);
 *  - `setup` — preparing the environment (installing dependencies, generating);
 *  - `other` — a command that is neither a check nor an environment setup.
 */
export const PROJECT_COMMAND_KINDS = ['check', 'setup', 'other'] as const;
export type ProjectCommandKind = (typeof PROJECT_COMMAND_KINDS)[number];

/** One entry of `commands`. */
export interface ProjectCommand {
  id: string;
  kind: ProjectCommandKind;
  run: string;
  timeoutSeconds: number;
}

/** The config key of the registry. */
export const PROJECT_COMMANDS_KEY = 'commands';

/** The bounds of a command's `timeoutSeconds`. */
export const COMMAND_TIMEOUT_MIN_SECONDS = 1;
export const COMMAND_TIMEOUT_MAX_SECONDS = 3600;

/** `id` in kebab-case: lowercase letters and digits, words joined by single hyphens. */
export const COMMAND_ID_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

/**
 * The whole rule of `commands` — shape and values: a list of objects
 * `{ id, kind, run, timeoutSeconds }`, `id` non-empty, unique and in
 * kebab-case, `kind` one of {@link PROJECT_COMMAND_KINDS}, `run` non-empty,
 * `timeoutSeconds` an integer within the bounds. Returns the first violation as
 * a message pinned to the key, or `null` when the list holds.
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
  }
  return null;
}

/** A copy of a validated list, in file order, with exactly the four fields of a command. */
export function copyProjectCommands(list: readonly ProjectCommand[]): ProjectCommand[] {
  return list.map((c) => ({ id: c.id, kind: c.kind, run: c.run, timeoutSeconds: c.timeoutSeconds }));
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
