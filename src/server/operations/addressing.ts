/**
 * M43 — the `explicit-addressing` rule, as code (2.1.13).
 *
 * An operation over an artifact addresses it EXPLICITLY, by a parameter, never
 * by channel state. A thread's binding to an artifact is a rendering of the
 * `internal` channel, not part of the operation contract: the internal
 * rendering takes the address from the thread, an external rendering requires
 * it outright. The rule binds an artifact read exactly as it binds a mutation.
 *
 * The SHAPE of the addressing parameter, per channel, is decided here and only
 * here:
 *
 *  - external channels (`cli`, `mcp`, `rest`) — `required`, whatever the kind
 *    declares about isolation;
 *  - `internal`, by default — `optional`, not absent: optionality protects the
 *    ergonomics of the internal channel, explicitness keeps the operation
 *    callable from outside;
 *  - `internal`, under the ISOLATION EXCEPTION — `absent`. The exception fires
 *    only when the module owning the artifact kind declares that a thread sees
 *    exclusively the artifact it is pinned to. Isolation is then carried by the
 *    ABSENCE of the parameter: an optional parameter would be a default, and a
 *    default does not isolate (the same reasoning as the connection posture's
 *    bind, which is a default of `project`, not a permission boundary — l3axes00).
 *
 * The binding matrix (M36, `chat-artifacts.ts`) only SUPPLIES the address the
 * internal rendering uses; it carries no rule about the parameter's shape.
 */

import { z } from 'zod';
import type { ZodRawShape, ZodTypeAny } from 'zod';
import type { ChannelName, OperationTarget } from './catalog.js';
import type { ArtifactKind } from '../services/chat-artifacts.js';
import type { McpToolDeclaration } from '../../shared/plugin-host/mcp.js';
import { toolError, type ToolEnvelope } from './envelope.js';

/** The rule's stable id — what a catalog row cites in its `reguły` cell. */
export const EXPLICIT_ADDRESSING_RULE = 'explicit-addressing' as const;

/** How an operation's addressing parameter appears in one channel's input schema. */
export type AddressingParamShape = 'required' | 'optional' | 'absent';

/**
 * The rule itself. `ownerDeclaresIsolation` is the owning module's declaration
 * that a thread sees only its pinned artifact; it matters to `internal` alone.
 */
export function addressingParamShape(channel: ChannelName, ownerDeclaresIsolation: boolean): AddressingParamShape {
  if (channel !== 'internal') return 'required';
  return ownerDeclaresIsolation ? 'absent' : 'optional';
}

/**
 * The owners' isolation declarations, per artifact kind — the switch of the
 * isolation exception. The value cites where the owning module makes the
 * declaration. A kind missing here has made NO declaration, and its internal
 * addressing parameter stays optional.
 *
 * Only an owning module may add its kind here (M10 plans, M21 briefs, M23
 * patches); M36 never does — its matrix supplies the address, not the shape.
 */
export const OWNER_THREAD_ISOLATION: Readonly<Partial<Record<ArtifactKind, string>>> = {
  /**
   * 2.1.14 — M21 `01ytpznn`: a brief thread (since 2.1.151 `context_type =
   * 'codebase_chat'` with `brief_path` set, M74 `t6h0l0p3`) sees only the brief
   * it is pinned to. The internal brief tools (`brief-tools`' thread
   * mount) carry NO `path`: the address is closed over from
   * `chat_thread.brief_path`, and the absence of the parameter is what isolates —
   * an optional one would be a default, and a default does not isolate. The
   * declaration covers `get_brief`, `update_brief` and both version operations
   * (2.1.26: `mark_brief_implemented` is not rendered in `internal` at all —
   * its record's `internal` is `n/a`); external channels keep `path` required.
   */
  brief: 'M21 01ytpznn — a brief thread sees only the brief it is pinned to',
  /**
   * 2.1.13 — M10 `m10mcp00`: "agent w wątku widzi wyłącznie plan przypięty do
   * swojego wątku", and pinning is the user's act alone. With an optional
   * `path` an agent could deliberately read or change another thread's plan, so
   * the internal plan tools carry NO `path` at all (`plan-tools.ts`).
   *
   * 2.1.193 — this entry is also M10's value „tak” for the fifth position of
   * the artifact read family, thread isolation (M36 `9p8nltkf`, L3
   * `vdf5esgb`): in `internal` a thread reaches only the plan bound to its work
   * (M36 `pfinrsol`), so no internal plan read takes `path` or `project`.
   */
  plan: 'M10 m10mcp00 — a thread sees only the plan pinned to it; pinning is the user\'s act alone',
  /**
   * 2.1.193 — M23 `m23mcp01`: „Izolacja wątku: tak”. A `patch` thread is by
   * construction closed on one patch, so neither `get_patch` nor
   * `mark_patch_applied` nor (2.2.47) `mark_patch_rejected` takes `path` in
   * `internal`: the address is closed over
   * from `chat_thread.patch_path`, and no patch operation there can point at a
   * patch other than the pinned one. `rest` has no thread and keeps `path`.
   */
  patch: 'M23 m23mcp01 — a patch thread sees only the patch it is pinned to',
};

/** Does the owner of this kind declare thread isolation? */
export function ownerDeclaresThreadIsolation(
  kind: ArtifactKind,
  declarations: Readonly<Partial<Record<ArtifactKind, string>>> = OWNER_THREAD_ISOLATION,
): boolean {
  return typeof declarations[kind] === 'string' && declarations[kind] !== '';
}

/** The rule applied to an artifact kind: its owner's declaration plus the channel. */
export function artifactAddressingShape(
  kind: ArtifactKind,
  channel: ChannelName,
  declarations: Readonly<Partial<Record<ArtifactKind, string>>> = OWNER_THREAD_ISOLATION,
): AddressingParamShape {
  return addressingParamShape(channel, ownerDeclaresThreadIsolation(kind, declarations));
}

/**
 * Render the addressing parameter into a zod raw shape for one channel:
 * `{ [name]: schema }`, `{ [name]: schema.optional() }`, or `{}`. Spread it into
 * a tool's input shape so the rendering cannot disagree with the rule.
 */
export function addressingParam<T extends ZodTypeAny>(
  name: string,
  shape: AddressingParamShape,
  schema: T,
): ZodRawShape {
  switch (shape) {
    case 'required':
      return { [name]: schema };
    case 'optional':
      return { [name]: schema.optional() };
    case 'absent':
      return {};
  }
}

// ── `project-addressing` in the `internal` channel (M43 `r7tzdg5b`) ──────────

/**
 * 2.2.8 — M43 `r7tzdg5b` (rule `project-addressing`), M77 `n9aokqj2`, M19
 * `m19mcp00`, M13 `m13mcp00`, brief §5.1.
 *
 * The `project` parameter of a read is a TARGET parameter: the operation's
 * record assigns it a cell in `cele` (`pages:read` for the five page reads of
 * `reference-tools`, `entities:read` for `find_references`, `list_tags` and
 * the six reads of `entity-tools`). Whether it is in the tool's declaration in
 * the `internal` channel is decided by PRESENCE evaluation — its cell toward
 * others passes levels 1, 4 and 5 (the type's mode, the row's `others` and
 * `except`, the turn modifiers; `targetParamDeclared` in
 * `access/evaluate.ts`). None of those levels depends on the relation, so the
 * declaration is constant for the whole thread.
 *
 * Where it is not declared, the tool's declaration is its record without
 * `project`, and a `project` passed anyway is REFUSED — never read silently as
 * the current project. The declaration then is a LOOSE object: a bare shape
 * would let the SDK strip the undeclared key before the handler ran, and the
 * call would read the current project.
 *
 * Write tools never have `project` (M43 `5vowp88b`). The external MCP channel
 * is outside this rule's presence: it takes `project` on every read regardless
 * of the modes (M77 `nwxg2305`, `mcp/surface.ts`).
 */
export const PROJECT_ADDRESSING_RULE = 'project-addressing' as const;

/** The addressing parameter of the rule. */
export const PROJECT_PARAM = 'project' as const;

/**
 * The servers whose reads render `project` under the rule in `internal`: the
 * seven reads of `reference-tools` (M19 `m19mcp00`) and the six of
 * `entity-tools` (M13 `gpp6cy0t`). A dispatching tool's `project` (the work
 * dispatch variant, M43 `cvxpoeqm`) is decided by its own owner.
 */
export const PROJECT_ADDRESSED_READ_SERVERS: ReadonlySet<string> = new Set(['reference-tools', 'entity-tools']);

/**
 * Exclusions of the rule in `internal`: operations whose record carries the
 * target `project`, but whose internal rendering never declares it.
 * `check_consistency` is diagnostics of the own project; repairing another
 * project's violations is its author's (M19 `m19mcp00`).
 */
export const INTERNAL_PROJECT_ADDRESSING_EXCLUSIONS: ReadonlySet<string> = new Set(['check_consistency']);

/**
 * The target element of the rule in an operation's record: the `project`
 * element of `cele` of a READ, unless the operation is excluded. `undefined`
 * when the rule does not govern the operation (a write, a dispatch, no
 * `project` target).
 */
export function projectReadTarget(
  operation: string,
  rec: { readonly dzialanie: string; readonly cele: readonly OperationTarget[] },
): OperationTarget | undefined {
  if (rec.dzialanie !== 'read' || INTERNAL_PROJECT_ADDRESSING_EXCLUSIONS.has(operation)) return undefined;
  return rec.cele.find((t) => t.parametr === PROJECT_PARAM);
}

/** Did the call pass `project` at all (any value but `undefined` / `null`)? */
export function projectPassed(args: Readonly<Record<string, unknown>> | undefined): boolean {
  const value = args?.[PROJECT_PARAM];
  return value !== undefined && value !== null;
}

/** Does the call carry the `project` key at all (any value but `undefined`, `null` included)? */
export function projectKeyPresent(args: Readonly<Record<string, unknown>> | undefined): boolean {
  return args !== undefined && args !== null && args[PROJECT_PARAM] !== undefined;
}

/** The code of the refusal of an undeclared `project` — a validation error of the call. */
export const UNDECLARED_PROJECT_CODE = 'VALIDATION' as const;

/** The message of the refusal of an undeclared `project`. */
export function undeclaredProjectMessage(tool: string): string {
  return `${tool} declares no \`project\` parameter in this thread: it reads only the current project`;
}

/** The hint of the refusal of an undeclared `project`. */
export const UNDECLARED_PROJECT_HINT = 'omit `project` to read the current project; this thread cannot read another project with this tool';

/** The tool envelope refusing an undeclared `project`. */
export function undeclaredProjectRefusal(tool: string): ToolEnvelope {
  return toolError(UNDECLARED_PROJECT_CODE, undeclaredProjectMessage(tool), UNDECLARED_PROJECT_HINT);
}

/**
 * A declaration's input as a RAW shape: a raw shape as is, a zod v4 object by
 * its shape. `null` for anything else (a zod v3 schema, a non-object schema) —
 * such an input is left as declared.
 */
function rawShapeOf(input: Record<string, unknown>): Record<string, unknown> | null {
  const v4 = (input as { _zod?: { def?: { shape?: unknown } } })._zod;
  if (v4) {
    const shape = v4.def?.shape;
    return typeof shape === 'object' && shape !== null ? (shape as Record<string, unknown>) : null;
  }
  if ((input as { _def?: unknown })._def !== undefined) return null;
  return input;
}

/** Does the declaration's input list the parameter `name`? */
export function declaresParam(input: Record<string, unknown>, name: string = PROJECT_PARAM): boolean {
  const shape = rawShapeOf(input);
  return shape !== null && Object.prototype.hasOwnProperty.call(shape, name);
}

/**
 * The declaration of a read whose `project` is NOT declared in this turn: its
 * input without `project`, as a LOOSE object (so a `project` passed anyway
 * reaches the handler instead of being stripped by the SDK), and a handler
 * that refuses such a call with {@link undeclaredProjectRefusal} before the
 * read runs. A declaration without `project` is returned unchanged.
 */
export function withoutProjectParam(tool: McpToolDeclaration): McpToolDeclaration {
  const shape = rawShapeOf(tool.inputSchema);
  if (shape === null || !Object.prototype.hasOwnProperty.call(shape, PROJECT_PARAM)) return tool;
  return refusingProjectOver(tool, shape);
}

/**
 * 2.2.8 — M43 `r7tzdg5b`, M10 `m10mcp00`, M21 `01ytpznn`, criterion 5.6-04:
 * the plan, brief and patch reads whose `internal` rendering never declares
 * `project`, in any value or mode. Each record cites `project-addressing`
 * EXCLUDED (an artifact bound to the thread's work, or a list choosing an
 * address to pin in THIS project; `operation-rules.ts`), and none has a
 * `project` target in `cele`, so presence evaluation never adds it. The
 * plan reads of `plan-tools` (`get_plan`, `list_plan_versions`,
 * `get_plan_version`), `list_plans` and `list_patches` on `transagent-tools`,
 * the brief reads of `brief-tools` and `get_patch` of `patch-tools`.
 */
export const INTERNAL_ARTIFACT_READS_WITHOUT_PROJECT: ReadonlySet<string> = new Set([
  'get_plan',
  'list_plans',
  'list_plan_versions',
  'get_plan_version',
  'get_brief',
  'list_briefs',
  'list_brief_versions',
  'get_brief_version',
  'get_patch',
  'list_patches',
]);

/**
 * 2.2.8 (M43 `r7tzdg5b`, criterion 5.6-04) — the declaration of a read that
 * NEVER declares `project` in `internal` ({@link INTERNAL_ARTIFACT_READS_WITHOUT_PROJECT}):
 * its input without `project`, as a LOOSE object, and a handler refusing any
 * `project` key with {@link undeclaredProjectRefusal} — a bare shape would let
 * the SDK strip the key and the call would read the thread's own artifact as
 * if nothing were passed. A declaration whose input is not a raw shape or a
 * zod v4 object is returned unchanged.
 */
export function refusingProjectParam(tool: McpToolDeclaration): McpToolDeclaration {
  const shape = rawShapeOf(tool.inputSchema);
  if (shape === null) return tool;
  return refusingProjectOver(tool, shape);
}

/** The shared rendering of {@link withoutProjectParam} and {@link refusingProjectParam}. */
function refusingProjectOver(tool: McpToolDeclaration, shape: Record<string, unknown>): McpToolDeclaration {
  const rest: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(shape)) if (key !== PROJECT_PARAM) rest[key] = value;
  const original = tool.handler;
  return {
    ...tool,
    inputSchema: z.object(rest as ZodRawShape).loose() as unknown as Record<string, unknown>,
    // Any `project` key present — `null` included — is refused: an undeclared
    // `project` is never silently read as the current project.
    handler: async (args, extra) =>
      projectKeyPresent(args) ? undeclaredProjectRefusal(tool.name) : original(args, extra),
  };
}
