/**
 * 2.1.41 (M13) — the two registration WARNINGS a `ref` flag can earn.
 *
 * Both are "warning only", the first such entries beside the hard rejections of
 * load-time validation (no `data.schema`, no collection kind, depth limit,
 * integrity outside the dictionary, `kind: 'sql-identifier'`). The type
 * registers either way:
 *
 *   - a `ref` in a forbidden place (`collectRefFields` → `misplaced`) — the
 *     field is not a reference for anybody: no write validation, no rename
 *     propagation, no `refLookup` entry;
 *   - a `ref` naming a type no registered package contributes. Activation is per
 *     project, so at registration the host cannot know whether the type will be
 *     there; the value is kept on write and renders as broken (`unknown`).
 *
 * Computed over the WHOLE pool rather than inside `attachComposition`, because
 * "no package contributes it" is only decidable once every package of the layer
 * has registered — a plugin may load before the built-in envelope it points at.
 * The same lines go to the server log (once per bootstrap) and to
 * `/_meta/plugins` → `c4s plugins doctor`.
 */

import { collectRefFields, REF_PLACEMENT_REASONS } from '../../../shared/plugin-host/ref-fields.js';
import type { BackendModule } from './types.js';
import type { PluginLoadRecord } from './loader.js';

export interface RefRegistrationWarning {
  /** The type whose `data.schema` carries the flag. */
  type: string;
  message: string;
}

type SchemaCarrier = Pick<BackendModule, 'type' | 'data'>;

/**
 * Every placement and unknown-target warning of `modules`. `knownTypes`
 * defaults to the types of `modules` themselves — pass the whole pool when only
 * part of it is being reported on.
 */
export function refRegistrationWarnings(
  modules: Iterable<SchemaCarrier>,
  knownTypes?: ReadonlySet<string>,
): RefRegistrationWarning[] {
  const list = [...modules];
  const known = knownTypes ?? new Set(list.map((m) => m.type));
  const out: RefRegistrationWarning[] = [];
  for (const module of list) {
    const walk = collectRefFields(module.data?.schema);
    for (const site of walk.misplaced) {
      out.push({
        type: module.type,
        message:
          `${module.type}: data.schema field "${site.path}" declares ref: '${site.target}' in ` +
          `${REF_PLACEMENT_REASONS[site.issue]} — the type registers, but this field is not ` +
          `treated as a reference (no ref validation, rename propagation or refLookup entry)`,
      });
    }
    for (const site of walk.refs) {
      if (known.has(site.target)) continue;
      out.push({
        type: module.type,
        message:
          `${module.type}: data.schema field "${site.path}" declares ref: '${site.target}', ` +
          `which no registered package contributes — the type registers; values are kept on ` +
          `write and render as broken (unknown type)`,
      });
    }
  }
  return out;
}

/**
 * The overlay layer's warnings: only the overlay's own types are reported (the
 * base pool's were reported at bootstrap), judged against base ∪ overlay.
 */
export function overlayRefWarnings(
  pool: readonly SchemaCarrier[],
  overlayRecords: readonly PluginLoadRecord[],
): RefRegistrationWarning[] {
  if (!overlayRecords.length) return [];
  const overlayTypes = new Set(overlayRecords.flatMap((r) => r.contributedTypes ?? []));
  return refRegistrationWarnings(
    pool.filter((m) => overlayTypes.has(m.type)),
    new Set(pool.map((m) => m.type)),
  );
}

/** Attach each record's warnings, by the types it contributed. Records with none are returned as is. */
export function withRefWarnings(
  records: PluginLoadRecord[],
  warnings: readonly RefRegistrationWarning[],
): PluginLoadRecord[] {
  if (!warnings.length) return records;
  return records.map((r) => {
    const own = warnings.filter((w) => r.contributedTypes?.includes(w.type)).map((w) => w.message);
    return own.length ? { ...r, warnings: [...(r.warnings ?? []), ...own] } : r;
  });
}

/** Server-log channel — one line per warning, prefixed like the loader's own lines. */
export function logRefRegistrationWarnings(warnings: readonly RefRegistrationWarning[]): void {
  for (const w of warnings) console.warn(`[plugin-host] REF_WARNING ${w.message}`);
}

/**
 * 2.2.33 (M13 `g2q8gg1v`, M33 `9uq3kui1`) — the two registration WARNINGS a
 * tool of a plugin's tool server can earn when the host builds that server once
 * at plugin load (`mountBackend`):
 *
 *   - no `operationClass` — the tool's cell is `entities:write`, so it is
 *     withheld from plugin subagents and `spec-explore`;
 *   - `operationClass: 'read'` while the first `_`-segment of its name is a
 *     write verb (`MUTATING_VERBS`) — the declaration is honoured all the same.
 *
 * Neither changes the tool's cell or its availability, and neither stops the
 * build. Routed like the ref warnings: once to the server log, and onto the
 * record of the package that contributed the mounting type in the per-project
 * `/_meta/plugins` → `c4s plugins doctor`.
 */
/**
 * The write-verb vocabulary of the second warning above, read off the FIRST
 * `_`-segment of a tool name. 2.2.33 (M45 `fzhla3cc`): this is its ONLY use — the
 * subagent sanitizer no longer classifies by name (it reads the tool's effective
 * cell), so the list moved here from `plugin-subagents.ts`. A warning, never a
 * classification: it changes no cell and no availability.
 */
export const MUTATING_VERBS: ReadonlySet<string> = new Set([
  'create', 'update', 'delete', 'link', 'unlink', 'remove', 'add', 'set', 'write',
  'apply', 'applied', 'mark', 'tag', 'untag', 'patch', 'move', 'rename', 'archive',
]);

export interface ToolRegistrationWarning extends RefRegistrationWarning {
  /** The layer of the module that registered the server — picks the package record. */
  layer: 'base' | 'overlay';
  server: string;
  tool: string;
}

export function toolRegistrationWarnings(
  server: string,
  tools: readonly { readonly name: string; readonly operationClass?: unknown }[],
  owner: { type: string; layer: 'base' | 'overlay' },
): ToolRegistrationWarning[] {
  const out: ToolRegistrationWarning[] = [];
  for (const tool of tools) {
    const at = { type: owner.type, layer: owner.layer, server, tool: tool.name };
    if (tool.operationClass === undefined) {
      out.push({
        ...at,
        message: `${server}: tool "${tool.name}" declares no operationClass — it is treated as write and withheld from subagents`,
      });
    } else if (tool.operationClass === 'read' && MUTATING_VERBS.has(tool.name.split('_')[0]!)) {
      out.push({
        ...at,
        message: `${server}: tool "${tool.name}" declares operationClass 'read' but its name starts with a write verb — the declaration is honoured`,
      });
    }
  }
  return out;
}

/** Attach the tool warnings of one layer to that layer's records, by the types they contributed. */
export function withToolWarnings(
  records: PluginLoadRecord[],
  warnings: readonly ToolRegistrationWarning[],
  layer: 'base' | 'overlay',
): PluginLoadRecord[] {
  return withRefWarnings(records, warnings.filter((w) => w.layer === layer));
}

/** Server-log channel of the tool warnings — one line per warning. */
export function logToolRegistrationWarnings(warnings: readonly ToolRegistrationWarning[]): void {
  for (const w of warnings) console.warn(`[plugin-host] TOOL_WARNING ${w.message}`);
}
