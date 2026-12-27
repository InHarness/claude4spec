/**
 * 2.1.88 (L15 `6jkqb2h4`, M44 `zvy49ysg` / `7q3ny9bb` / `8rnqx0vu`) — one row of the
 * context-type registry, in the columns of the L15 module slice schema.
 *
 * The registry is no longer a closed list written in one place: each value's row
 * is contributed by the module that brings the value (`chat` M05, `brief` M21,
 * `patch` M23, `ask` M11 — 2.1.176: `pages_reader` M02 — see `rows/`), and `registry.ts` only collects them
 * into the code map (M44 `k3gkrn09`). 2.2.8 (M44 `7q3ny9bb`): a row names no
 * servers and no operation classes — a turn's tools come from the row's cells
 * through the cell filter (`services/turn-mcp-servers.ts`), and a server is
 * mounted when at least one of its tools is left.
 */

import type { ToolGroup } from '@inharness-ai/agent-adapters';
import type { ChatContextType } from '../../../shared/entities.js';
import type { CellAction } from '../../../shared/project-types.js';
import type { PromptCompositionDecl } from '../system-prompt/types.js';

/**
 * 2.1.128, 2.2.41 (L15 `6jkqb2h4`) — the only built-in groups of the agent
 * library a row may keep: `shell`, `file-read`, `file-write`, `web` and
 * `delegation`. `orchestration`, `product-surface`, `mcp-resources`, `skills`
 * and `product-files`, and any group a future library release adds, are never
 * kept by a row: in our turns they are always removed (`odebranie`), which
 * nothing gives back.
 */
export const KEEPABLE_GROUPS = ['shell', 'file-read', 'file-write', 'web', 'delegation'] as const satisfies readonly ToolGroup[];

/** One group a row may keep (see {@link KEEPABLE_GROUPS}). */
export type KeepableGroup = (typeof KEEPABLE_GROUPS)[number];

/**
 * 2.2.41 (L15 `6jkqb2h4`, external `xkyowcpq`) — a kept group with its
 * restorations (`przywrócenia`), e.g. `shell — przywraca: Bash`. `restores` are
 * single identifiers of a group the file scope HIDES (`ukrycie`; which group the
 * scope hides is said by the agent library's group catalog), each belonging, by
 * that catalog, to `group`; the turn hands them to the library in
 * `autoApproveTools`, which brings them back to the turn's catalog. A
 * restoration undoes hiding only, never removal (`odebranie`). `reason` says why
 * the row keeps the group with these restorations.
 */
export interface KeptGroupWithRestores {
  group: KeepableGroup;
  restores: readonly string[];
  reason: string;
}

/**
 * 2.2.41 (L15 `6jkqb2h4`) — one position of the `Grupy wbudowane` enumeration:
 * a kept group alone, or a kept group carrying its restorations and reason
 * ({@link KeptGroupWithRestores}).
 */
export type BuiltinGroupEntry = KeepableGroup | KeptGroupWithRestores;

/** The group a {@link BuiltinGroupEntry} keeps, whichever form it is written in. */
export function builtinGroupOf(entry: BuiltinGroupEntry): KeepableGroup {
  return typeof entry === 'string' ? entry : entry.group;
}

/**
 * One posture of the `Grupy wbudowane` column (2.1.128, 2.2.41, L15 `6jkqb2h4`):
 * `—` (`'none'`, the core only) or the positive enumeration of the groups the row
 * keeps, each position a plain group or a group with its restorations.
 */
export type BuiltinGroupsPosture = 'none' | readonly BuiltinGroupEntry[];

/**
 * `Wejście` — the ways a thread of this value comes into being (L15 `6jkqb2h4`):
 * `new-thread` (`nowy wątek`, named when a new thread is opened), `dispatch`
 * (`zlecenie`, named when a turn is delegated from inside another turn),
 * `default` (`domyślny`, the value of a thread opened and of a turn delegated
 * without naming a type — it contains `new-thread` and `dispatch`) and
 * `consultation` (`konsultacja`).
 */
export type ContextTypeEntryPoint = 'default' | 'new-thread' | 'dispatch' | 'consultation';

/**
 * `Postura` — whether `chat_thread.plan_mode` binds. `pinned` forces the given
 * plan-mode value every turn whatever the flag says; `unavailable` means the
 * value does not know plan mode at all (the flag never binds, plan mode is off).
 */
export type ContextTypePosture =
  | { kind: 'follow-thread' }
  | { kind: 'pinned'; planMode: boolean; reason: string }
  | { kind: 'unavailable'; reason: string };

/**
 * 2.1.121 (L15 `6jkqb2h4`, M44 `3f5ej79s`) — `Wiążący skill`: where a turn of this
 * value takes the skill the prompt tells it to open before its first tool call and
 * treat as binding. The column chooses only the SOURCE; the block that points at
 * the skill is one for every source (`<binding_skill>`, framed by the M37
 * registry), and the skill it names is not a listing entry in that turn.
 *
 * - `writing-style` — the project's active writing style (`styl pisania
 *   projektu`), only when its own emission condition holds
 *   (`config.writingStyle != null` and the style resolves);
 * - `host-skill` — an entry of the host package (`skill hosta <slug>`) the
 *   module contributing the value registers;
 * - `none` — `—`, with its reason.
 *
 * A mandatory declaration: the value does not follow from the other columns.
 */
export type ContextTypeBindingSkill =
  | { kind: 'writing-style' }
  | { kind: 'host-skill'; slug: string }
  | { kind: 'none'; reason: string };

/**
 * 2.2.8 (M77 `z276dp6r`) — a cell `subject:action`, written as its literal
 * (`pages:read`). Wildcards: `subject:*`, `*:action` and `*:*`; the more
 * specific entry wins (cell, `subject:*`, `*:action`, `*:*`).
 */
export type Cell = `${string}:${CellAction | '*'}`;

/**
 * 2.2.8 (brief §3.1, M44 `3f5ej79s`) — one `except` position: an operation of
 * the host catalog, by the name the catalog registers it under (snake_case),
 * that the row removes although its cell passes, with the reason.
 */
export interface RowCellException {
  operation: string;
  reason: string;
}

/**
 * 2.2.8 (brief §3.1) — the cells of a row: `self` (towards this project),
 * `others` (a target parameter towards another project) and `except`.
 */
export interface RowCells {
  self: readonly Cell[];
  others: readonly Cell[];
  except: readonly RowCellException[];
}

/**
 * 2.2.8 (M44 `7q3ny9bb`) — the base cells the registry adds to every value with
 * no declaration in its row: `skills:read` in `self` and in `others`,
 * `projects:read` and `host:read` in `self`. `skills:read` is here because of
 * the turn's binding skill (M44 `3f5ej79s`): no row, not even the narrowest,
 * may leave the read channel of skills out.
 */
export const BASE_CELLS: { readonly self: readonly Cell[]; readonly others: readonly Cell[] } = {
  self: ['skills:read', 'projects:read', 'host:read'],
  others: ['skills:read'],
};

/** A row's `self` and `others` with the {@link BASE_CELLS} merged in (no duplicates); `except` as declared. */
export function rowCells(row: Pick<ContextTypeRow, 'cells'>): RowCells {
  return {
    self: [...new Set<Cell>([...BASE_CELLS.self, ...row.cells.self])],
    others: [...new Set<Cell>([...BASE_CELLS.others, ...row.cells.others])],
    except: row.cells.except,
  };
}

export interface ContextTypeRow {
  /** `Wartość` — the discriminator literal. */
  value: ChatContextType;
  /** The module that contributes the row (its sole owner). */
  owner: string;
  /**
   * The requirements of the contributing module (L19 `Moduł wymaga`). An empty
   * `requires` cell inherits these; a filled one adds to them.
   */
  moduleRequires: readonly string[];
  /**
   * `Wymaga` (2.2.8, M44 `tug9fzdn`) — subjects and switches required ON TOP of
   * the module's. Never a cell nor a relation entry, so a value's existence does
   * not depend on configuration changed on the fly.
   */
  requires: readonly string[];
  /** 2.2.8 (brief §3.1) — the row's cells; see {@link rowCells} for the base cells merged in. */
  cells: RowCells;
  /** `Wejście` — `[]` stands for `—` (artifact- or child-only). */
  entry: readonly ContextTypeEntryPoint[];
  /** `Powłoka` — the chrome variant (the frontend switches on it). */
  uiChrome: 'overlay' | 'brief-detail';
  /** `Postura`. */
  posture: ContextTypePosture;
  /**
   * `Grupy wbudowane` (2.1.128, 2.2.41, L15 `6jkqb2h4`) — the built-in groups this
   * row KEEPS, a positive enumeration over {@link KEEPABLE_GROUPS}, or `'none'`
   * (`—`): the core only, the library's tools outside any group, which no policy
   * removes. A group the row does not name is removed (`odebranie`); nothing
   * undoes a removal. A group the file scope hides (`ukrycie`) the row keeps only
   * together with its restorations (`przywrócenia`, single identifiers of that
   * group, each belonging to it by the library's group catalog) and a reason —
   * the {@link KeptGroupWithRestores} form; a restoration undoes hiding only.
   * The row enumerates its groups regardless of the removals the project's
   * file-access setting and plan mode add on top of it (M05 `tpyeltwu`); the
   * row gives nothing back to them. The strength of a removal is the group's
   * strength in the agent library; the column promises no more. A row whose `subagent` is not null keeps
   * `delegation`; a row with `subagent: null` does not (M44 `8rnqx0vu`).
   * Subagents added to the turn from outside the registry do not change it.
   * One value per row: no row branches on anything else (2.1.106, M44 `k3gkrn09`).
   */
  builtinGroups: BuiltinGroupsPosture;
  /**
   * `Subagent` — the NAME of the built-in definition injected into turns of this
   * value, or `null` (`—`) when the value brings none. A name absent from the map
   * of built-in definitions (M45, `BUILTIN_SUBAGENTS`) is a program error: the
   * start-up check stops the host on it (2.1.128, M45 `uomqh1pu`). The turn
   * branches on this column, never on the value.
   */
  subagent: string | null;
  /**
   * `Subagenci pluginów` (M45 `uomqh1pu`) — whether a `contributes.subagents`
   * contribution may enter turns of this value: `accepts` (`przyjmuje`) or
   * `rejects` (`nie przyjmuje`). A contribution whose `contextTypes` names a value
   * that rejects is skipped there with a warning ("the row does not accept plugin
   * subagents"). A row with `subagent: null` always rejects — the start-up check
   * holds `accepts` to a row that brings a subagent, so a turn that takes plugin
   * subagents always has the spawning tool (M44 `8rnqx0vu`). A mandatory
   * declaration: it does not follow from `subagent` (`pages_reader` and
   * `codebase_chat` bring a built-in and still reject).
   */
  pluginSubagents: 'accepts' | 'rejects';
  /** `Zadania w tle` — whether the row admits background tasks (a turn may still refuse them by origin). */
  backgroundTasks: 'allowed' | 'disabled';
  /** `Reguły domenowe` — the body rendered into `<interaction_context>` (owned by the contributor). */
  interactionRules: string;
  /** `Kompozycja` — `'default'` or the contributor's own recipe. */
  promptComposition: PromptCompositionDecl;
  /** `Wiążący skill` — the source of the turn's binding skill (2.1.121, L15 `6jkqb2h4`). */
  bindingSkill: ContextTypeBindingSkill;
  /** `Wątek` — the thread column carrying the artifact reference, or `null` (`—`). */
  threadArtifact: 'plan_path' | 'brief_path' | 'patch_path' | null;
  /**
   * 2.1.176 (L15 `6jkqb2h4`) — the anchoring `Wątek` declares next to a named
   * column: `required` (no thread of this value without its artifact) or
   * `optional` (a thread without the artifact is complete). With `—` the row
   * declares nothing more: `null`. A mandatory declaration — it does not follow
   * from the other columns; the start-up check holds it to `threadArtifact`.
   */
  threadAnchoring: 'required' | 'optional' | null;
}

/** Every subject and switch the row needs to exist in a project: the module's plus its own `requires`. */
export function rowRequires(row: Pick<ContextTypeRow, 'moduleRequires' | 'requires'>): readonly string[] {
  return [...new Set([...row.moduleRequires, ...row.requires])];
}

