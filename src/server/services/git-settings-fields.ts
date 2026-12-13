import type { FieldDeclaration } from '../settings/field-registry.js';

/**
 * 0.2.113 — the `git.*` leaves, declared by the git-sync module. All of them are
 * `per-operation`: git settings are read per action, so a save acts on the next
 * release, pull or push.
 *
 * 2.1.111 (M28 `vlxf9jw8`): no `git.enabled` — git sync has no switch; a
 * detected repository is the gate. A legacy key in `config.json` is no field:
 * PATCH drops it without an error, and the file keeps it untouched.
 *
 * 2.1.121 (M28 `vlxf9jw8`, `Wymaga możliwości` empty): the keys exist in every
 * project type — a project without `pages` commits on release too.
 *
 * 2.1.131 (M28 `vlxf9jw8`, `fxcropku`): no `git.commitTarget.*` nor
 * `git.switchAfterRelease` — the release commit always lands on the current
 * HEAD. Like `git.enabled`, the retired keys are no fields: PATCH drops them
 * without an error and without a cross-field check.
 *
 * 2.1.158 (M28): no `git.syncPushOnRelease` either — a push follows every
 * committed release, so the module declares no config keys. A legacy key in
 * `config.json` has no registry row: loading it logs a warning and leaves the
 * file untouched; PATCH drops it without an error.
 */
export const GIT_SETTINGS_FIELDS: FieldDeclaration[] = [];
