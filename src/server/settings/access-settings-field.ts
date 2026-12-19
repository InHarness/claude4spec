import type { FieldDeclaration } from './field-registry.js';
import {
  ACCESS_ALL_TARGETS,
  checkAccessConfig,
  configKeyAdmitsNull,
  mergeConfigPatch,
  parseAccessConfig,
  type AccessConfig,
} from '../config.js';

/**
 * 2.2.8 (M77 `m5rt1n64`, brief §2.2) — `access`, the project's access relation:
 *
 * | Klucz | Typ | Default | Walidacja | Klasa efektu | Blokada wznowienia | Zapis przez API | Wymaga |
 * |---|---|---|---|---|---|---|---|
 * | `access.<id celu>` | `{ allow?, deny? }` | `{}` | M77 `m5rt1n64` | `per-operacja` / `nowy-wątek` | nie | tak | |
 *
 * Present in every project type (no requirement). The rule refuses (`400`) a
 * key equal to the project's own id, a `none` cell in `allow`, an unknown
 * subject or action, a cell of the host subject and an unknown context type in
 * the attachment map; an `allow` of an effectively `open` cell or a `deny` of
 * a cell that is not effectively `open` saves with a warning (the PATCH
 * response's `warnings`, shown on the card) and changes no access. The
 * effective mode counts the `"*"` entry — the request's own, else the stored
 * one. Only the user changes the key (cards and `PATCH /api/config`); no agent
 * operation writes it.
 *
 * 2.2.8 (M26 `hozcm4w5`, DTO `patch-config-request`): the value is a merge
 * patch over the stored relation — `Record<target, { allow?, deny? } | null>`.
 * An entry of one target leaves the others alone, a new target goes last, a
 * changed one keeps its place, `allow`/`deny` lists replace whole, `null`
 * deletes the target's entry. The shape is checked on the merged relation;
 * the rules on the entries the request carries, with the effective `"*"`
 * entry. The accepted value stays a patch — `writeConfig` merges it.
 */
export const ACCESS_SETTINGS_FIELDS: FieldDeclaration[] = [
  {
    key: 'access',
    owner: 'M77',
    type: 'object',
    default: {},
    validate: (value, ctx) => {
      if (value === null || typeof value !== 'object' || Array.isArray(value)) {
        return { ok: false, error: 'access must be an object' };
      }
      const patch = value as Record<string, unknown>;
      const stored = (ctx.current.access ?? {}) as unknown as Record<string, unknown>;
      let effective: AccessConfig;
      try {
        effective = parseAccessConfig(mergeConfigPatch(stored, patch, configKeyAdmitsNull, ['access']));
      } catch (err) {
        return { ok: false, error: (err as Error).message };
      }
      const has = (o: object, k: string) => Object.prototype.hasOwnProperty.call(o, k);
      // The rules count the entries this request writes, in their merged form.
      const carried: AccessConfig = {};
      for (const target of Object.keys(patch)) {
        if (patch[target] === null || !has(effective, target)) continue;
        Object.defineProperty(carried, target, {
          value: effective[target],
          enumerable: true,
          writable: true,
          configurable: true,
        });
      }
      const others = ctx.others;
      const { errors, warnings } = checkAccessConfig(carried, {
        ...(ctx.projectId !== undefined ? { ownId: ctx.projectId } : {}),
        ...(others ? { others } : {}),
        ...(ctx.contextTypes ? { contextTypes: ctx.contextTypes } : {}),
        ...(has(effective, ACCESS_ALL_TARGETS) ? { starEntry: effective[ACCESS_ALL_TARGETS] } : {}),
      });
      if (errors.length > 0) return { ok: false, error: errors.join('; ') };
      return { ok: true, value: patch, ...(warnings.length > 0 ? { warnings } : {}) };
    },
    effect: 'per-operation',
    resumeLock: false,
    apiWritable: true,
  },
];
