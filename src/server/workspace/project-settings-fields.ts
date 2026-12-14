import { capabilitiesOfConfigType, parseRootsArray, validateRootDirs } from '../config.js';
import { retiredRootIds } from '../root-renames.js';
import { SUPPORTED_LANGUAGES, isSupportedLanguage } from '../../shared/languages.js';
import type { Root } from '../../shared/types.js';
import type { CrossFieldRule, FieldDeclaration } from '../settings/field-registry.js';

/**
 * 0.2.113 — config fields the PROJECT module answers for: its identity (name,
 * description, spec language), its page roots, and the onboarding flag.
 *
 * `roots[]` is a full-array replace: a write is a delete+create, never a rename —
 * the only way an `id` changes is `POST /config/roots/:rootId/rename`.
 */
export const PROJECT_SETTINGS_FIELDS: FieldDeclaration[] = [
  {
    key: 'name',
    owner: 'project',
    type: 'string',
    default: '',
    // 0.1.91 — name is display-only (the project id is minted from it ONCE at
    // registration and never follows later edits — M31 #13), so full Unicode is
    // allowed; reject only C0/DEL/C1 control chars + newline/tab.
    validate: (value) => {
      const trimmed = (value as string).trim();
      if (trimmed.length < 1 || trimmed.length > 80 || /[\u0000-\u001F\u007F-\u009F]/.test(trimmed)) {
        return { ok: false, error: 'name: 1-80 chars, no line breaks or control characters' };
      }
      return { ok: true, value: trimmed };
    },
    effect: 'new-thread',
    resumeLock: false,
    apiWritable: true,
  },
  {
    key: 'description',
    owner: 'project',
    type: 'string|null',
    default: null,
    // 0.1.58: local "elevator pitch" (0–200). `null` or an empty/whitespace string
    // clears it. Distinct from the remote project.description (no sync).
    validate: (value) => {
      if (typeof value === 'string' && value.length > 200) {
        return { ok: false, error: 'description must be at most 200 characters' };
      }
      const trimmed = typeof value === 'string' ? value.trim() : null;
      return { ok: true, value: trimmed ? value : null };
    },
    effect: 'new-thread',
    resumeLock: false,
    apiWritable: true,
  },
  {
    key: 'language',
    owner: 'project',
    // 2.1.89 (M01 `kt5gesnm`, `Wymaga możliwości`): without `pages` GET /config
    // does not return the key and PATCH skips it.
    requires: ['pages'],
    type: 'string|null',
    default: null,
    validate: (value) =>
      value !== null && !isSupportedLanguage(value)
        ? {
            ok: false,
            error: `language "${String(value)}" not supported. Available: ${SUPPORTED_LANGUAGES.join(', ')}`,
          }
        : { ok: true },
    effect: 'new-thread',
    resumeLock: false,
    apiWritable: true,
  },
  {
    key: 'roots',
    owner: 'project',
    // 2.1.169 (M01 `kt5gesnm`, `Wymaga możliwości` empty): `roots[]` holds the
    // roots of every dynamic kind — `pages` and `sources` — so the key needs no
    // capability; which kinds an entry may carry is the rule's question.
    type: 'object',
    default: [],
    // Structural validation (types, path safety, the mandatory and admitted
    // `kind`, unique and non-reserved ids, exactly one built-in `pages` root,
    // a `sources` root with `code-root`, one root per kind without
    // `multi-root`). Rule 7: an identifier an earlier rename retired must not
    // come back through a full-array write either. Rule 9: an id the saved
    // config holds keeps its kind. M26 `ournm78e`: the write never completes
    // `kind` — neither from a default nor from the stored entry of the same id.
    validate: (value, ctx) => {
      try {
        return {
          ok: true,
          value: parseRootsArray(value, {
            retiredIds: retiredRootIds(ctx.cwd),
            capabilities: ctx.capabilities ?? capabilitiesOfConfigType(ctx.current.projectType),
            previous: ctx.current.roots,
          }),
        };
      } catch (err) {
        return { ok: false, error: (err as Error).message };
      }
    },
    effect: 'context-rebuild',
    resumeLock: false,
    apiWritable: true,
  },
  {
    key: 'onboardingCompleted',
    owner: 'project',
    type: 'boolean',
    // A fresh project gets `false` from the bootstrap; a file without the key is an
    // existing project and counts as onboarded.
    default: true,
    effect: 'per-operation',
    resumeLock: false,
    apiWritable: true,
  },
];

/**
 * D4 (2.1.8): a user root's namespace must not overlap another registry root
 * (user or system) nor `.claude4spec/plugins`. Only a request carrying `roots`
 * can introduce an overlap — the system roots are fixed — so it is the only
 * request this rule refuses.
 */
export const ROOTS_OVERLAP_RULE: CrossFieldRule = {
  owner: 'project',
  id: 'roots-namespace-overlap',
  touches: ['roots'],
  check: (effective, ctx) => {
    if (!ctx.touched.has('roots')) return { ok: true };
    const capabilities = ctx.capabilities ?? capabilitiesOfConfigType(ctx.current.projectType);
    const { errors } = validateRootDirs(effective('roots') as Root[], capabilities);
    return errors.length > 0 ? { ok: false, key: 'roots', error: errors[0]! } : { ok: true };
  },
};
