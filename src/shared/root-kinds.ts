/**
 * 2.1.8 — the ROOT REGISTRY's vocabulary: root kinds and their declarations.
 *
 * There is one registry of roots. Every entry has a KIND, and the kind alone
 * decides how a file under that root behaves — its file map, four policy flags
 * and the reactions that run on it. Nothing is decided by a directory or by an
 * identifier: the base root is recognised by `builtin`, a system root by `kind`.
 *
 * Two sources feed the registry:
 *  - USER roots come from `config.json` → `roots[]`. 2.1.169: each entry names
 *    its kind in the mandatory `kind` field (`pages` or `sources`, see
 *    {@link UserRootKind}); a `pages` entry also carries `builtin`.
 *  - SYSTEM roots are registered here in code, at most one per kind whose
 *    declaration has `source: 'code'` — 2.2.20: only for a kind whose subject
 *    the project has ({@link codeRootsFor}) — with a fixed directory
 *    `.claude4spec/<kind>` (every such kind's address: {@link CODE_KIND_ADDRESSES}). They
 *    are never written to `config.json` and their directories cannot be moved.
 *    2.1.9: which kinds those are — and so which identifiers are reserved and
 *    which directories are system directories — follows from the declarations
 *    below (`source`), never from a list kept beside them.
 *
 * Pure data, shared by the server (registry, mounts, flags) and the client
 * (Settings overlap mirror) — no Node imports here.
 */
import {
  BRIEF_IMMUTABLE_FRONTMATTER_KEYS,
  PATCH_IMMUTABLE_FRONTMATTER_KEYS,
  PLAN_IMMUTABLE_FRONTMATTER_KEYS,
} from './entities.js';
import { hasDotSegment } from './page-files.js';
import {
  BRIEFS_SUBJECT,
  ENTITIES_SUBJECT,
  MULTI_ROOT_SWITCH,
  PAGES_SUBJECT,
  PATCHES_SUBJECT,
  PLANS_SUBJECT,
  RELEASES_SUBJECT,
  SKILLS_SUBJECT,
  SOURCES_SUBJECT,
  WORKFLOW_RUNS_SUBJECT,
  WORKFLOW_SUBJECT,
} from './subjects.js';

/**
 * Kinds contributed by the modules: M02 (pages), M10 (plans), M21 (briefs), M23
 * (patches), M29 (entities), M17 (releases), M52 (skills — 2.1.9, `i5frb6it`),
 * M62 (sources — 2.1.89, `fxwttx2v`), M66 (workflow-runs — `quedwol5`,
 * `zqxu0hmm`), M70 (workflow — 2.1.129, `bl2pozns`). 2.1.115: M65's
 * `implementations` kind is gone.
 */
export type RootKind =
  | 'pages'
  | 'plans'
  | 'briefs'
  | 'patches'
  | 'entities'
  | 'releases'
  | 'skills'
  | 'sources'
  | 'workflow-runs'
  | 'workflow';

/** The kind of the base root and of every page root of `config.roots[]`. */
export const PAGES_KIND = 'pages' as const;

/**
 * 2.1.169 (M01 `nai0sy86`, `m01rootsval` pt 8) — the kinds a `config.roots[]`
 * entry may carry in its mandatory `kind` field: the dynamic kinds (source
 * „konfiguracja”) — `pages` (M02) and `sources` (M62). Each is admitted by the
 * subject of the project's type whose root kind it is (2.2.8: the subject id
 * equals the kind): `pages` by `pages`, `sources` by `sources`. Any other
 * kind, a code-source one included, is refused.
 */
export type UserRootKind = 'pages' | 'sources';

export function isUserRootKind(kind: unknown): kind is UserRootKind {
  return typeof kind === 'string' && (USER_ROOT_KINDS as readonly string[]).includes(kind);
}

/**
 * 2.2.8 (L13 `l13slice0` `przedmiot`, M01 `m01rootsval` pt 8) — the subject
 * whose root a user-root kind is: read from the kind's declaration
 * ({@link KindDeclaration.subject}), never kept beside it.
 */
export function userRootKindSubject(kind: UserRootKind): string {
  return KIND_DECLARATIONS[kind].subject;
}

/**
 * The user-root kinds a project whose Capability Model is `capabilities`
 * admits — the root kinds of its subjects with the source „konfiguracja”
 * (M01 `m01rootsval` pt 8); `undefined` (model unknown) admits every user-root
 * kind.
 */
export function admittedUserRootKinds(capabilities: ReadonlySet<string> | undefined): UserRootKind[] {
  return USER_ROOT_KINDS.filter((k) => capabilities === undefined || capabilities.has(userRootKindSubject(k)));
}

/** The `multi-root` switch (M01 `9t587fj1`) — lifts the one-root-per-kind rule. */
export const MULTI_ROOT_CAPABILITY_NAME = MULTI_ROOT_SWITCH;

/**
 * M01 `kt5gesnm`, `m01rootsval` pt 11 (`roots[]`): without `multi-root` the
 * array carries at most one root of each kind — every further entry of the
 * same kind is an error. `null` = valid. The ONE implementation of the rule:
 * the config validator (`parseRootsArray`), the bootstrap and the context build
 * all ask it.
 */
export function multiRootViolation(
  roots: readonly { id: string; kind: string }[],
  capabilities: ReadonlySet<string>,
): string | null {
  if (capabilities.has(MULTI_ROOT_CAPABILITY_NAME)) return null;
  const seen = new Set<string>();
  const extra: { id: string; kind: string }[] = [];
  for (const r of roots) {
    if (seen.has(r.kind)) extra.push(r);
    seen.add(r.kind);
  }
  if (extra.length === 0) return null;
  return `roots[] may carry at most one root of each kind in a project without the "${MULTI_ROOT_CAPABILITY_NAME}" switch (extra: ${extra
    .map((r) => `"${r.id}" (${r.kind})`)
    .join(', ')})`;
}

// 2.2.8 (brief §1.1): the former capability names `code-root`, `code-write`
// and `workflow` are gone from here. The subject ids (`sources`, `workflow`,
// …) live in `./subjects.ts`; `code-write` is replaced by the subjects
// `sources` + `commands` + `briefs`.

/**
 * 2.1.129 (M70 `bl2pozns`) — the name of the one file of the `workflow` kind's
 * file map: the project's workflow description. Consumers take it from the
 * kind's declaration ({@link workflowDescriptionFileName}), never spell it.
 */
const WORKFLOW_DESCRIPTION_FILE = 'workflow.json';

/**
 * A kind whose single root is registered in code (`source: 'code'`). The list
 * of such kinds is {@link SYSTEM_ROOT_KINDS}, derived from the declarations.
 * 2.1.169: every kind outside the user-root kinds (`pages`, `sources`).
 */
export type SystemRootKind = Exclude<RootKind, UserRootKind>;

/** A registry entry. For a system root `id === kind`. */
export interface RegistryRoot {
  id: string;
  name: string;
  dir: string;
  kind: RootKind;
  builtin: boolean;
}

/** Header contract of a markdown file-map entry (the artifact frontmatter guard reads it). */
export interface HeaderContract {
  /**
   * `frontmatter.type` that identifies the file. Absent for a contract whose
   * files are not identified by a `type` key (2.1.9: the skill-registry header of
   * the `skills` kind's `SKILL.md`).
   */
  type?: string;
  /** Keys set by the file's creator; never mutated by the app. */
  immutable: readonly string[];
  /** Keys mutable through `PATCH /api/artifacts/:kind/:path/frontmatter`. */
  mutable: readonly string[];
  /**
   * 2.1.102 (L13 `l13slice0`, `nagłówek w osi wersji: tak | nie`, omitted = yes) —
   * whether the header belongs to the file's version axis. `false`: a change of
   * the header fields alone is no change of the file on its axis (M17 `66ad6psh`,
   * the content axis) — `FileVersionService.recordVersion` compares only the
   * body after the frontmatter block. For files whose header declares a state
   * rather than carrying content (plans, briefs, patches).
   */
  inVersionAxis?: boolean;
  /**
   * 2.2.47 (L13 `l13slice0` „Pole zmienne”, brief §1.3) — the optional per-field
   * contract of the mutable fields, keyed by field name. A mutable field absent
   * here declares nothing: no domain, so any value is accepted. Every key names a
   * field of {@link HeaderContract.mutable}. Read by the helpers below
   * ({@link fieldInDomain}, {@link executionStateFieldOf},
   * {@link resolveExecutionState}, {@link derivedPredecessor},
   * {@link requiredCompanion}); the route and the services never repeat them.
   */
  fields?: Readonly<Record<string, HeaderFieldContract>>;
}

/** A value a header field with a domain may carry. */
export type HeaderFieldValue = string | boolean;

/**
 * 2.2.47 (L13 `l13slice0`) — the predecessor of a field: an older header field
 * that carried the same fact before the field existed, with a two-way mapping.
 * The predecessor is never mutable itself; a write of the field writes it,
 * derived through {@link HeaderFieldPredecessor.fromField}.
 */
export interface HeaderFieldPredecessor {
  /** The older header key. */
  field: string;
  /** Field value → the predecessor value derived from it (the reverse mapping a write uses). */
  fromField(value: HeaderFieldValue): unknown;
  /** Predecessor value → the field value; `undefined` for a value the mapping does not know (counts as absent). */
  toField(value: unknown): HeaderFieldValue | undefined;
}

/** 2.2.47 (L13 `l13slice0`) — another header field required when the field carries the value `at`. */
export interface HeaderFieldCompanion {
  field: string;
  at: HeaderFieldValue;
}

/**
 * 2.2.47 (L13 `l13slice0` „Pole zmienne”) — the properties a mutable field may
 * declare; each optional. `default` is required with a `domain`;
 * `executionState`, `predecessor` and `companion` need a domain (and
 * `executionState` a default). Checked when a contract is built
 * ({@link defineHeaderContract}).
 */
export interface HeaderFieldContract {
  /** `boolean`, or the list of allowed values. Omitted: any value is accepted. */
  domain?: 'boolean' | readonly string[];
  /** The field's value in a file that does not carry it; required with a domain. */
  default?: HeaderFieldValue;
  /** The artifact's execution state: at most one per contract. */
  executionState?: true;
  predecessor?: HeaderFieldPredecessor;
  companion?: HeaderFieldCompanion;
}

/** The declared contract of one header field, if any. */
export function headerFieldContract(contract: HeaderContract, field: string): HeaderFieldContract | undefined {
  return contract.fields?.[field];
}

/**
 * Is `value` inside the field's domain? A field without a domain (or without a
 * declaration) accepts any value.
 */
export function fieldInDomain(contract: HeaderContract, field: string, value: unknown): boolean {
  const domain = headerFieldContract(contract, field)?.domain;
  if (domain === undefined) return true;
  if (domain === 'boolean') return typeof value === 'boolean';
  return typeof value === 'string' && domain.includes(value);
}

/** The values of a field's domain, as a list (`[true, false]` for `boolean`); `undefined` without a domain. */
export function fieldDomainValues(contract: HeaderContract, field: string): readonly HeaderFieldValue[] | undefined {
  const domain = headerFieldContract(contract, field)?.domain;
  if (domain === undefined) return undefined;
  return domain === 'boolean' ? [true, false] : domain;
}

/** The name of the field marked as the execution state, if the contract declares one. */
export function executionStateFieldOf(contract: HeaderContract): string | undefined {
  const fields = contract.fields;
  if (!fields) return undefined;
  return Object.keys(fields).find((name) => fields[name]!.executionState === true);
}

/**
 * The resolved value of a field with a domain in a parsed header (brief §1.3,
 * read resolution order):
 *  1. a predecessor that disagrees with the value derived from the field wins;
 *  2. otherwise the field;
 *  3. otherwise the predecessor, when the field is absent;
 *  4. otherwise the default.
 * A field value outside the domain counts as absent; so does a predecessor
 * value its mapping does not know. `undefined` for a field without a domain.
 */
export function resolveFieldValue(
  contract: HeaderContract,
  field: string,
  frontmatter: Readonly<Record<string, unknown>> | null | undefined,
): HeaderFieldValue | undefined {
  const decl = headerFieldContract(contract, field);
  if (!decl || decl.domain === undefined) return undefined;
  const fm = frontmatter ?? {};
  const raw = Object.prototype.hasOwnProperty.call(fm, field) ? fm[field] : undefined;
  const own = raw !== undefined && fieldInDomain(contract, field, raw) ? (raw as HeaderFieldValue) : undefined;
  const pred = decl.predecessor;
  if (pred && Object.prototype.hasOwnProperty.call(fm, pred.field)) {
    const predRaw = fm[pred.field];
    const fromPred = pred.toField(predRaw);
    const predKnown = fromPred !== undefined && fieldInDomain(contract, field, fromPred);
    if (predKnown) {
      if (own === undefined) return fromPred; // 3.
      if (pred.fromField(own) !== predRaw) return fromPred; // 1.
    }
  }
  if (own !== undefined) return own; // 2.
  return decl.default; // 4.
}

/** The execution state of a header, resolved ({@link resolveFieldValue}); `undefined` when the contract declares none. */
export function resolveExecutionState(
  contract: HeaderContract,
  frontmatter: Readonly<Record<string, unknown>> | null | undefined,
): { field: string; value: HeaderFieldValue } | undefined {
  const field = executionStateFieldOf(contract);
  if (field === undefined) return undefined;
  return { field, value: resolveFieldValue(contract, field, frontmatter)! };
}

/**
 * A copy of the header carrying the resolved execution state under its field's
 * name — what list and detail return in `frontmatter`. The header itself is
 * returned untouched when the contract declares no execution state.
 */
export function withResolvedExecutionState<T extends Record<string, unknown>>(contract: HeaderContract, frontmatter: T): T {
  const resolved = resolveExecutionState(contract, frontmatter);
  if (!resolved) return frontmatter;
  return { ...frontmatter, [resolved.field]: resolved.value };
}

/**
 * The predecessor write that goes with writing `value` to `field`: the
 * predecessor key and the value derived through the reverse mapping.
 * `undefined` when the field declares no predecessor.
 */
export function derivedPredecessor(
  contract: HeaderContract,
  field: string,
  value: HeaderFieldValue,
): { field: string; value: unknown } | undefined {
  const pred = headerFieldContract(contract, field)?.predecessor;
  if (!pred) return undefined;
  return { field: pred.field, value: pred.fromField(value) };
}

/** Every predecessor key the contract declares (none of them is mutable). */
export function predecessorFieldsOf(contract: HeaderContract): string[] {
  return Object.values(contract.fields ?? {}).flatMap((d) => (d.predecessor ? [d.predecessor.field] : []));
}

/** The companion field `field` requires at `value`, if it requires one there. */
export function requiredCompanion(contract: HeaderContract, field: string, value: unknown): string | undefined {
  const companion = headerFieldContract(contract, field)?.companion;
  return companion && companion.at === value ? companion.field : undefined;
}

/** The field (and the value) whose companion `companionField` is, if any. */
export function companionOwnerOf(
  contract: HeaderContract,
  companionField: string,
): { field: string; at: HeaderFieldValue } | undefined {
  const fields = contract.fields ?? {};
  for (const name of Object.keys(fields)) {
    const c = fields[name]!.companion;
    if (c && c.field === companionField) return { field: name, at: c.at };
  }
  return undefined;
}

/**
 * Builds a header contract, refusing an invalid per-field declaration: a field
 * contract for a key that is not mutable; a domain without a default or a
 * default outside the domain; `executionState`, `predecessor` or `companion`
 * without a domain (and `executionState` without a default); two execution-state
 * fields; a predecessor that is mutable or immutable; a companion value outside
 * the domain or a companion that is not mutable.
 */
export function defineHeaderContract<C extends HeaderContract>(contract: C): C {
  const label = contract.type ?? '(untyped)';
  const fail = (msg: string): never => {
    throw new Error(`header contract '${label}': ${msg}`);
  };
  const fields = contract.fields ?? {};
  let executionStates = 0;
  for (const name of Object.keys(fields)) {
    const d = fields[name]!;
    if (!contract.mutable.includes(name)) fail(`field '${name}' declares a contract but is not mutable`);
    if (d.domain !== undefined && d.default === undefined) fail(`field '${name}' has a domain but no default`);
    if (d.default !== undefined) {
      if (d.domain === undefined) fail(`field '${name}' has a default but no domain`);
      if (!fieldInDomain(contract, name, d.default)) fail(`field '${name}': default ${JSON.stringify(d.default)} is outside its domain`);
    }
    if (d.executionState === true) {
      executionStates += 1;
      if (d.domain === undefined || d.default === undefined) fail(`field '${name}' is the execution state but lacks a domain or a default`);
    }
    if (d.predecessor) {
      if (d.domain === undefined) fail(`field '${name}' has a predecessor but no domain`);
      const p = d.predecessor.field;
      if (p === name || contract.mutable.includes(p) || contract.immutable.includes(p)) {
        fail(`field '${name}': predecessor '${p}' must be neither mutable nor immutable`);
      }
    }
    if (d.companion) {
      if (d.domain === undefined) fail(`field '${name}' has a companion but no domain`);
      if (!fieldInDomain(contract, name, d.companion.at)) fail(`field '${name}': companion value ${JSON.stringify(d.companion.at)} is outside its domain`);
      if (!contract.mutable.includes(d.companion.field) || d.companion.field === name) {
        fail(`field '${name}': companion '${d.companion.field}' must be another mutable field`);
      }
    }
  }
  if (executionStates > 1) fail('declares more than one execution-state field');
  return contract;
}

/**
 * 2.1.89 (L13 `l13slice0`): `text` — a text file read by lines, with no parser
 * and no change contract (the `sources` kind's catch-all entry). A tree node of
 * a `text` entry is `fileType: 'code'` (M02 `e16qvg1n`).
 */
export type FileFormat = 'markdown' | 'json' | 'raw' | 'text';
export type VersionTrack = 'file_version' | 'entity_version' | 'HEAD' | 'none';

/** One `pattern → format` line of a kind's ordered file map (first match wins). */
export interface FileMapEntry {
  /** Glob on the path relative to the root's dir. */
  pattern: string;
  format: FileFormat;
  track: VersionTrack;
  header?: HeaderContract;
}

export interface KindFlags {
  /** Files enter a release through their version track (only entries whose track is not `none`). */
  release: boolean;
  /** Markdown entries belong to the entity/section reference graph (validated, searched, rewritten). */
  references: boolean;
  /** `false` excludes the root's dir from the agent's direct file access (Read/Write/Edit/Bash). */
  agentDirectFs: boolean;
  /**
   * 2.1.89 (L13 `zapis`, M02 `m02l13001`) — the root's files accept writes through
   * the generic content operations of roots. `false` makes the root's facade
   * read-only: every page write (`create_page`, `update_page`, `delete_page`,
   * `move_page`) refuses `ROOT_NOT_WRITABLE` before it touches a file, in every
   * channel, and the commit staging set covers only the roots of kinds with
   * `zapis = true` (plus those with `release`). Named as the spec names it, like
   * the other three flags. 2.1.111: the `gitignore` flag is gone — every root's
   * files are subject to git unconditionally. 2.1.134 (L13 `l13slice0`): the flag
   * gates the generic content operations only — the M42 write primitive does not
   * read it, and a write outside them (the code writes of `brief_implementation`)
   * is admitted by the context type row that mounts its tools and named, with
   * its reason, in the `Gated behavior` of the module that contributes it.
   */
  zapis: boolean;
}

/**
 * 2.1.9 (L13 „Pole sidebar”) — one element of a root's accordion array: `key`
 * is stable and unique within the root's array (it keys the UI's expanded
 * state), `label` is shown, `path` is the subtree relative to the root's dir
 * (`''` = the whole root). The array's order is the accordions' order.
 */
export interface SidebarAccordionItem {
  key: string;
  label: string;
  path: string;
}

/**
 * The reducer's input: the paths of every file of the root (every file-map
 * entry, root-relative) and the parsed frontmatter of the markdown files that
 * match the reducer's `glob`. File content never enters the input.
 */
export interface SidebarReducerInput {
  paths: readonly string[];
  frontmatter: ReadonlyMap<string, Record<string, unknown>>;
}

/**
 * The general form of the `sidebar` field: a rule computing the root's ordered
 * accordion array from its content alone. `glob` (root-relative, the syntax of
 * {@link globToRegExp}) names the files whose frontmatter enters the input.
 */
export interface SidebarReducer {
  glob: string;
  reduce(input: SidebarReducerInput): SidebarAccordionItem[];
}

/** `hidden` and `accordion` are the reducer's special cases and declare no rule. */
export type SidebarDeclaration = 'hidden' | 'accordion' | SidebarReducer;

export interface KindDeclaration {
  kind: RootKind;
  /**
   * `config` = N user roots from `config.roots[]`; `code` = exactly one root at
   * the kind's fixed directory ({@link KindDeclaration.dir}).
   */
  source: 'config' | 'code';
  /**
   * 2.1.89 (M02 `l13model0`) — the fixed directory of a `code` kind's root:
   * `.claude4spec/<kind>` when omitted, or `.` — the whole project directory
   * (the `sources` kind). Never read for a `config` kind.
   */
  dir?: '.';
  /**
   * 2.1.89 (M62 `fxwttx2v`: „jeden akordeon `Code` z drzewem”) — the display
   * name of a `code` kind's root, which is also the label of its `accordion`
   * case (L13: `label` = the root's name). The kind capitalised when omitted.
   */
  name?: string;
  /**
   * 2.2.8 (L13 `l13slice0` `przedmiot`, brief §1.3) — MANDATORY: the id of the
   * subject of the subject registry (L24) whose root this kind is. The subject
   * entry has a root and points back at this declaration; one kind belongs to
   * exactly one subject (for a subject with a root its id equals the kind).
   * The root registry refuses a declaration without it, with an id outside the
   * subject registry, or naming a subject another kind already names
   * (`assertRootKindSubjects`, `server/roots/kind-subjects.ts`).
   */
  subject: string;
  /**
   * 2.2.8 — for a `code` kind: its root exists only in a project whose
   * Capability Model holds {@link KindDeclaration.subject} (M70: without the
   * subject `workflow` the `workflow` kind and root disappear). Such a kind is
   * outside {@link SYSTEM_ROOTS}; its root enters the registry only through
   * {@link codeRootsFor}. 2.2.20: with a Capability Model EVERY `code` kind is
   * gated by its subject; the field now only keeps the kind out of the list a
   * caller without a project gets ({@link registryList} without
   * `capabilities`). It never removes the kind from {@link CODE_KIND_ADDRESSES}.
   */
  onlyWithSubject?: true;
  /**
   * 2.1.89 (M02 `l13model0`, L13 `wykluczenia`) — path patterns relative to
   * `dir` excluded from the namespace of the kind's roots; `.gitignore` adds the
   * patterns of the root's `.gitignore` files. Omitted = the dot rule. Applied
   * by the registry loop (`namespaceExclusions` in `server/roots/namespace.ts`)
   * to the M40 mount, the root's store (walker, content operations) and its tree.
   */
  exclusions?: readonly string[];
  /**
   * How the kind's roots enter the sidebar's page tree. Any value other than
   * `hidden` also gives every root of the kind a `PagesService` facade.
   */
  sidebar: SidebarDeclaration;
  fileMap: readonly FileMapEntry[];
  flags: KindFlags;
  /** Stable reaction ids bound on every root of this kind (plus the base `m02-file-changed`). */
  reactions: readonly string[];
}

/** The base reaction — bound on EVERY registry root; a kind cannot opt out. */
export const BASE_REACTION_ID = 'm02-file-changed';

/**
 * 2.1.9 — M02's sidebar-reducer reaction (`x6avfb5q`): bound by the implementor,
 * on top of the kind's own list, on every root whose kind's `sidebar` declares a
 * reducer. A kind never lists it.
 */
export const SIDEBAR_REDUCER_ID = 'm02-sidebar-reducer';

// 2.2.47 (brief §1.3) — the per-field declarations: plan `title` (no domain)
// and `applied` (boolean, default false, execution state); brief `implemented`
// (boolean, default false, execution state); patch `state`
// (pending|applied|rejected, default pending, execution state, predecessor
// `applied` with `applied = (state == applied)`, companion `rejected_reason`
// at `rejected`) and `rejected_reason` (no domain).
export const PLAN_HEADER: HeaderContract = defineHeaderContract({
  type: 'plan',
  immutable: PLAN_IMMUTABLE_FRONTMATTER_KEYS,
  mutable: ['title', 'applied'],
  // 2.1.102 — `nagłówek w osi wersji: nie`.
  inVersionAxis: false,
  fields: {
    title: {},
    applied: { domain: 'boolean', default: false, executionState: true },
  },
});
export const BRIEF_HEADER: HeaderContract = defineHeaderContract({
  type: 'brief',
  immutable: BRIEF_IMMUTABLE_FRONTMATTER_KEYS,
  mutable: ['implemented'],
  // 2.1.102 — `nagłówek w osi wersji: nie`.
  inVersionAxis: false,
  fields: {
    implemented: { domain: 'boolean', default: false, executionState: true },
  },
});

/** 2.2.47 — the domain of the patch `state` field. */
export const PATCH_STATES = ['pending', 'applied', 'rejected'] as const;
export type PatchState = (typeof PATCH_STATES)[number];

export const PATCH_HEADER: HeaderContract = defineHeaderContract({
  type: 'patch',
  immutable: PATCH_IMMUTABLE_FRONTMATTER_KEYS,
  // 2.2.47: `state` replaces the boolean `applied`, which stays in the file as
  // its predecessor (derived, never mutable); `rejected_reason` is the
  // companion of `state: rejected`.
  mutable: ['state', 'rejected_reason'],
  // 2.1.102 — `nagłówek w osi wersji: nie`.
  inVersionAxis: false,
  fields: {
    state: {
      domain: PATCH_STATES,
      default: 'pending',
      executionState: true,
      predecessor: {
        field: 'applied',
        fromField: (state) => state === 'applied',
        toField: (applied) => (applied === true ? 'applied' : applied === false ? 'pending' : undefined),
      },
      companion: { field: 'rejected_reason', at: 'rejected' },
    },
    rejected_reason: {},
  },
});

/**
 * 2.1.9 (M52 `i5frb6it`) — the change contract of a skill package's `SKILL.md`:
 * the header contract of the skill registry (M37 `2k3yrou1`), every field
 * mutable. A contract, not a write gate: a `SKILL.md` breaking it still saves —
 * validity gates only the package's presence in the registry.
 */
export const SKILL_HEADER: HeaderContract = {
  immutable: [],
  mutable: ['title', 'description', 'compatVersion', 'language', 'scope', 'contextTypes'],
};

/**
 * 2.1.9 (M52 `i5frb6it`) — the `skills` kind's sidebar reducer: one accordion
 * per first-level subdirectory of the root that holds any file; `key` = `path` =
 * the directory name; `label` = the `title` of that directory's `SKILL.md`
 * frontmatter, else the directory name; ordered alphabetically by `label`. A
 * file lying loose in the root is outside every package and gets no accordion.
 * The rule computes its result from its input alone.
 */
export const SKILLS_SIDEBAR_REDUCER: SidebarReducer = {
  glob: '*/SKILL.md',
  reduce: ({ paths, frontmatter }) => {
    const dirs = new Set<string>();
    for (const p of paths) {
      const slash = p.indexOf('/');
      if (slash > 0) dirs.add(p.slice(0, slash));
    }
    return [...dirs]
      .map((dir) => {
        const title = frontmatter.get(`${dir}/SKILL.md`)?.title;
        const label = typeof title === 'string' && title.trim() !== '' ? title : dir;
        return { key: dir, label, path: dir };
      })
      .sort((a, b) => a.label.localeCompare(b.label) || a.key.localeCompare(b.key));
  },
};

export const KIND_DECLARATIONS: Readonly<Record<RootKind, KindDeclaration>> = {
  // M02
  pages: {
    kind: 'pages',
    subject: PAGES_SUBJECT,
    source: 'config',
    sidebar: 'accordion',
    fileMap: [
      { pattern: '**/*.{md,mdx}', format: 'markdown', track: 'file_version' },
      { pattern: '**/*.html', format: 'raw', track: 'none' },
    ],
    flags: { release: true, references: true, agentDirectFs: true, zapis: true },
    reactions: [
      'm06-anchor-injection',
      'm06-section-indexer',
      'm02-frontmatter-indexer',
      'm08-todos-indexer',
      'm14-link-indexer',
      'm14-rename-sync',
      'm17-capture',
    ],
  },
  // M10
  plans: {
    kind: 'plans',
    subject: PLANS_SUBJECT,
    source: 'code',
    sidebar: 'hidden',
    fileMap: [{ pattern: '*.md', format: 'markdown', track: 'file_version', header: PLAN_HEADER }],
    flags: { release: false, references: false, agentDirectFs: false, zapis: true },
    reactions: ['m06-anchor-injection', 'm02-frontmatter-indexer', 'm17-capture', 'm10-plan-updated'],
  },
  // M21 (bcpvtk7p) — one root, reserved id `briefs`, fixed dir `.claude4spec/briefs`
  // (no config key). Map `*.md` → markdown with the brief header contract
  // (2.1.121: immutable type/origin/generated_at, mutable `implemented`),
  // track `file_version`. Neither `m06-anchor-injection` nor
  // `m06-section-indexer`: a brief has no injected anchors and no section index.
  // The root exists in a project whose type has the `briefs` capability — a
  // Codebase project (M61).
  briefs: {
    kind: 'briefs',
    subject: BRIEFS_SUBJECT,
    source: 'code',
    sidebar: 'hidden',
    fileMap: [{ pattern: '*.md', format: 'markdown', track: 'file_version', header: BRIEF_HEADER }],
    flags: { release: false, references: false, agentDirectFs: false, zapis: true },
    reactions: ['m02-frontmatter-indexer', 'm17-capture'],
  },
  // M23 (yp20j51v) — one root, reserved id `patches`, fixed dir
  // `.claude4spec/patches` (no config key). Map `*.md` → markdown with the patch
  // header contract (immutable type/brief/patch_kind/created_at/created_by,
  // mutable `applied`), track `file_version`. No anchors, no section index.
  patches: {
    kind: 'patches',
    subject: PATCHES_SUBJECT,
    source: 'code',
    sidebar: 'hidden',
    fileMap: [{ pattern: '*.md', format: 'markdown', track: 'file_version', header: PATCH_HEADER }],
    flags: { release: false, references: false, agentDirectFs: false, zapis: true },
    reactions: ['m02-frontmatter-indexer', 'm17-capture'],
  },
  // M29 (f952122v) — two entries, first match wins: `tags.json` (tag
  // definitions, M18's semantics) travels on the `HEAD` track — a release
  // carries the copy from HEAD; `<type>/<slug>.json` entity snapshots on
  // `entity_version`, written by the entity write primitive. `release` = yes;
  // `references` = no does not gate slug-rename propagation into entity files
  // (a separate mechanism over this root, M19).
  entities: {
    kind: 'entities',
    subject: ENTITIES_SUBJECT,
    source: 'code',
    sidebar: 'hidden',
    fileMap: [
      { pattern: 'tags.json', format: 'json', track: 'HEAD' },
      { pattern: '*/*.json', format: 'json', track: 'entity_version' },
    ],
    flags: { release: true, references: false, agentDirectFs: false, zapis: true },
    reactions: ['m29-entity-indexer'],
  },
  // M17 (1dufnk2n) — exactly one root, reserved id `releases`, fixed dir
  // `.claude4spec/releases` (no config key). One entry: `*.json` — the release
  // metadata record (`name`, `slug`, `description`, `createdAt`, `createdBy`,
  // `roots`), immutable once created except for an edit of the latest release;
  // track `none`. Flags: only `zapis`. Reaction: `m29-release-cache`. The
  // root is not in the `release` flag set, but the git-anchored release diff
  // always adds it to its pathspecs beside the release-flag roots (m17reldiff).
  releases: {
    kind: 'releases',
    subject: RELEASES_SUBJECT,
    source: 'code',
    sidebar: 'hidden',
    fileMap: [{ pattern: '*.json', format: 'json', track: 'none' }],
    flags: { release: false, references: false, agentDirectFs: false, zapis: true },
    reactions: ['m29-release-cache'],
  },
  // M52 (i5frb6it) — one root, reserved id `skills`, fixed dir
  // `.claude4spec/skills` (no config key). A skill package is a first-level
  // subdirectory; its `SKILL.md` carries the skill-registry header contract
  // (all fields mutable), other markdown is versioned without a contract,
  // anything else is raw and unversioned — including a file loose in the root.
  // Only `m17-capture`: no `m06-*`, so package files get no anchors and no
  // section index; `references` puts the root in the reference graph.
  skills: {
    kind: 'skills',
    subject: SKILLS_SUBJECT,
    source: 'code',
    sidebar: SKILLS_SIDEBAR_REDUCER,
    fileMap: [
      { pattern: '*/SKILL.md', format: 'markdown', track: 'file_version', header: SKILL_HEADER },
      { pattern: '*/**/*.{md,mdx}', format: 'markdown', track: 'file_version' },
      { pattern: '*/**/*', format: 'raw', track: 'none' },
      { pattern: '*', format: 'raw', track: 'none' },
    ],
    flags: { release: false, references: true, agentDirectFs: true, zapis: true },
    reactions: ['m17-capture'],
  },
  // M62 (fxwttx2v) — 2.1.169: a kind with the source „konfiguracja” — N user
  // roots, the `config.roots[]` entries with `kind: sources` (`id`, `name`,
  // `dir`, `kind`); no reserved id, no fixed dir (`.` is admissible). The kind
  // is admitted by its subject `sources` (`userRootKindSubject`).
  // One accordion per root, labelled with the entry's `name`. Images are raw (the raw preview), everything else is text (the
  // code preview); both on the version track `HEAD` (2.1.121). Flags: `release`
  // tak (2.1.121 — the code files are content of the project's releases and of
  // a shadow acceptance, so the root is in the release commit's staging set,
  // M28 `svbcdiz8`), every other flag `nie` — `zapis = nie` makes the facade
  // read-only, which (with the `.claude4spec` exclusion) is what lets a root at
  // `.` stay disjoint from the other roots (L13 `l13slice0`). No reactions; the
  // implementor adds the base one.
  sources: {
    kind: 'sources',
    subject: SOURCES_SUBJECT,
    source: 'config',
    sidebar: 'accordion',
    fileMap: [
      { pattern: '**/*.{png,jpg,jpeg,gif,webp,ico,svg}', format: 'raw', track: 'HEAD' },
      { pattern: '**/*', format: 'text', track: 'HEAD' },
    ],
    // `.git` at any depth (2.1.134, M62 `fxwttx2v`): a nested repository is not
    // the project's code.
    exclusions: ['**/.git/**', '**/.claude4spec/**', '**/node_modules/**', '.gitignore'],
    flags: { release: true, references: false, agentDirectFs: false, zapis: false },
    reactions: [],
  },
  // M66 (zqxu0hmm) — one root, reserved id `workflow-runs`, fixed dir
  // `.claude4spec/workflow-runs` (no config key), in every project (no
  // capability). Hidden in the sidebar, so no facade. One entry: `*.json` — the
  // workflow run file (code-snippet `plik-przebiegu-workflow`), track `none`.
  // Exclusions omitted (the dot rule). Every flag `nie`: `zapis = nie` keeps
  // every content write off the run file (the loop is its single writer, outside
  // the facade, and commits it only in the run's commits) and the root out of
  // the release commit's staging set; `agentDirectFs = nie` puts the dir on the
  // turn's deny-list (roles touch the file only through `workflow-tools`).
  // No reactions; the implementor adds the base one.
  'workflow-runs': {
    kind: 'workflow-runs',
    subject: WORKFLOW_RUNS_SUBJECT,
    source: 'code',
    name: 'Workflow runs',
    sidebar: 'hidden',
    fileMap: [{ pattern: '*.json', format: 'json', track: 'none' }],
    flags: { release: false, references: false, agentDirectFs: false, zapis: false },
    reactions: [],
  },
  // M70 (bl2pozns) — one root, reserved id `workflow`, fixed dir
  // `.claude4spec/workflow` (no config key), only with the `workflow`
  // capability. Hidden in the sidebar (the description is seen on the graph),
  // so no facade. One entry: `workflow.json` — the workflow description
  // (code-snippet `schemat-opisu-workflow`), json, track `HEAD`. Flags:
  // `release` tak (the description file enters the release's `files`
  // dimension, M17 `sst7382i`), `references` nie, `agentDirectFs` nie (the dir
  // is on every turn's deny-list — only the write operation changes the file),
  // `zapis` tak (that operation writes through the root's store, and the root
  // is in the release commit's staging set). No reactions; the implementor adds
  // the base one.
  workflow: {
    kind: 'workflow',
    source: 'code',
    name: 'Workflow',
    subject: WORKFLOW_SUBJECT,
    onlyWithSubject: true,
    sidebar: 'hidden',
    fileMap: [{ pattern: WORKFLOW_DESCRIPTION_FILE, format: 'json', track: 'HEAD' }],
    flags: { release: true, references: false, agentDirectFs: false, zapis: true },
    reactions: [],
  },
};

/**
 * The user-root kinds, in declaration order — every declaration with
 * `source: 'config'` (2.2.8: derived from the declarations, never kept beside
 * them). The {@link UserRootKind} type names the same set; a test
 * (`root-kinds.test.ts`) keeps the two in step.
 */
export const USER_ROOT_KINDS: readonly UserRootKind[] = (Object.keys(KIND_DECLARATIONS) as RootKind[]).filter(
  (kind): kind is UserRootKind => KIND_DECLARATIONS[kind].source === 'config',
);

/**
 * 2.1.129 (M70 `glixc8kp`, No-hardcode assert) — the name of the workflow
 * description file, read from the file map of the `workflow` kind's
 * declaration (its one entry).
 */
export function workflowDescriptionFileName(): string {
  return KIND_DECLARATIONS.workflow.fileMap[0]!.pattern;
}

/**
 * Every kind whose single root is registered in code — every declaration with
 * `source: 'code'`, in the order the kinds are declared (registration order),
 * the subject-gated ones ({@link KindDeclaration.onlyWithSubject}) included.
 */
export const CODE_ROOT_KINDS: readonly SystemRootKind[] = (Object.keys(KIND_DECLARATIONS) as RootKind[]).filter(
  (kind): kind is SystemRootKind => KIND_DECLARATIONS[kind].source === 'code',
);

/**
 * The `code` kinds not marked {@link KindDeclaration.onlyWithSubject} (2.2.8:
 * all but `workflow`). 2.2.20: no longer "in every project" — a project's
 * registry holds the root of a `code` kind only with its subject
 * ({@link codeRootsFor}); this list is what a caller without a project (no
 * Capability Model) gets. Derived from the declarations.
 */
export const SYSTEM_ROOT_KINDS: readonly SystemRootKind[] = CODE_ROOT_KINDS.filter(
  (kind) => KIND_DECLARATIONS[kind].onlyWithSubject !== true,
);

/**
 * The fixed directory of a system root, relative to the project — the kind
 * declaration's (2.1.89: `.` for `sources`), `.claude4spec/<kind>` by default.
 */
export function systemRootDir(kind: SystemRootKind): string {
  return KIND_DECLARATIONS[kind].dir ?? `.claude4spec/${kind}`;
}

function codeRootOf(kind: SystemRootKind): RegistryRoot {
  return {
    id: kind,
    name: KIND_DECLARATIONS[kind].name ?? kind.charAt(0).toUpperCase() + kind.slice(1),
    dir: systemRootDir(kind),
    kind,
    builtin: false,
  };
}

/**
 * 2.2.20 (brief §1.1, M01 `dklcl4nf`, L13 `l13slice0`) — the ENUM of every
 * kind with source `code`: one fixed address `{ id = kind, dir }` per
 * declaration with `source: 'code'`, in registration order, `workflow`
 * included. It is NOT the set of roots a project has (that is
 * {@link codeRootsFor}): a kind's identifier stays reserved and its fixed
 * directory stays a system directory whether or not the project has the kind's
 * subject — the address of a `code` kind is fixed, only the root's presence
 * follows the subject. Consumers that need the reserved ids or the fixed dirs
 * of every `code` kind read this enum, never the registry of one project.
 */
export const CODE_KIND_ADDRESSES: readonly RegistryRoot[] = CODE_ROOT_KINDS.map(codeRootOf);

/** The fixed address (`id = kind`, fixed `dir`) of one `code` kind, from {@link CODE_KIND_ADDRESSES}. */
export function codeKindAddress(kind: SystemRootKind): RegistryRoot {
  return CODE_KIND_ADDRESSES.find((r) => r.kind === kind)!;
}

/**
 * 2.2.20 (M05 `nn4361ab`, `lr7b5blv`) — the FIXED directories of every kind with
 * source `code` whose `agentDirectFs` flag is `nie`, read from the enum
 * ({@link CODE_KIND_ADDRESSES}), in registration order, `workflow` included.
 * Never the roots one project has: the reservation of a `code` kind's directory
 * follows the kind, so `.claude4spec/plans` is denied also in a project without
 * the subject `plans`. Cwd-relative. Never empty — it is what keeps the agent's
 * deny-list non-empty in every project.
 */
export function codeKindDeniedDirs(): string[] {
  return CODE_KIND_ADDRESSES.filter((r) => !KIND_DECLARATIONS[r.kind].flags.agentDirectFs).map((r) => r.dir);
}

/** The system roots — one per kind with source `code` not gated by its subject, `id = kind`, `name` = the kind capitalised. */
export const SYSTEM_ROOTS: readonly RegistryRoot[] = SYSTEM_ROOT_KINDS.map(codeRootOf);

/**
 * The code-source roots PRESENT in a project whose Capability Model is
 * `capabilities` (the type's subjects plus every `inEveryType` subject):
 * 2.2.20 (brief §1.1, M02 `l13model0`) — the root of EVERY kind with source
 * `code` whose `subject` is in the model, in registration order. A `code` kind
 * whose subject the project lacks has no root: no registry entry, no dir, no
 * source, no share in any set computed from the registry.
 *
 * `undefined` (no project, so no Capability Model — tools and tests that build
 * a list without a project) yields {@link SYSTEM_ROOTS}: the roots of the
 * `code` kinds not gated by {@link KindDeclaration.onlyWithSubject}, the set
 * such callers have always seen. A project context always passes its model.
 */
export function codeRootsFor(capabilities: ReadonlySet<string> | undefined): RegistryRoot[] {
  if (capabilities === undefined) return [...SYSTEM_ROOTS];
  return CODE_ROOT_KINDS.filter((kind) => capabilities.has(KIND_DECLARATIONS[kind].subject)).map(codeRootOf);
}

/** A `config.roots[]` entry as the registry reads it: its kind comes from its own `kind` field. */
export interface UserRootEntry {
  id: string;
  name: string;
  dir: string;
  kind: UserRootKind;
  builtin?: boolean;
}

/**
 * The registry list: the user roots (`roots[]` order), each of the kind its
 * entry's `kind` field names — never inferred from its `id` or `dir` (2.1.169,
 * M02 `l13model0`); `builtin` only on a `pages` root. Then the code-source
 * roots present in the project ({@link codeRootsFor}): 2.2.20 — with the
 * project's `capabilities`, the root of every `code` kind whose subject is in
 * them and of no other. Without `capabilities` (a call with no project: tools,
 * tests) the list carries {@link SYSTEM_ROOTS} — no Capability Model is
 * assumed, so no subject is taken away, and the subject-gated kinds
 * ({@link KindDeclaration.onlyWithSubject}) stay out as they always have.
 * Shared by the server's `RootRegistry` and the client.
 */
export function registryList(userRoots: ReadonlyArray<UserRootEntry>, capabilities?: ReadonlySet<string>): RegistryRoot[] {
  return [
    ...userRoots.map(
      (r): RegistryRoot => ({
        id: r.id,
        name: r.name,
        dir: r.dir,
        kind: r.kind,
        builtin: r.kind === PAGES_KIND && r.builtin === true,
      }),
    ),
    ...codeRootsFor(capabilities),
  ];
}

/**
 * The agent's implicit deny-set, cwd-relative (Settings → Agent "Always
 * excluded", M05 `8lk6hpxp`, `nn4361ab`). 2.2.20: the dirs of the user roots
 * whose kind has `agentDirectFs = false` (`roots[]` order) followed by the
 * FIXED dirs of every `code` kind with `agentDirectFs = false`, read from the
 * enum ({@link codeKindDeniedDirs}) — never from {@link registryList} without
 * capabilities, which leaves the subject-gated `workflow` out. So the list
 * carries `.claude4spec/workflow` and `.claude4spec/plans` whatever the
 * project's type. No duplicates, first occurrence kept, stable order.
 */
export function agentDeniedDirs(userRoots: ReadonlyArray<UserRootEntry>): string[] {
  const userDenied = userRoots.filter((r) => !KIND_DECLARATIONS[r.kind].flags.agentDirectFs).map((r) => r.dir);
  return [...new Set([...userDenied, ...codeKindDeniedDirs()])];
}

/**
 * Directories the app WRITES to besides the registry roots — part of the D4
 * collision set, shared by the server's `validateRootDirs` and the client
 * mirror. 0.1.104: `.claude4spec/skills` dropped — nothing writes there anymore.
 */
export const RESERVED_WRITE_TARGETS = ['.claude4spec/plugins'] as const;

/**
 * 2.2.20 (M01 `m01rootsval` pt 3, `dklcl4nf`) — the FIXED part of the D4
 * collision set every user root is checked against: the fixed directory of
 * EVERY kind with source `code`, read from the enum ({@link CODE_KIND_ADDRESSES}),
 * plus {@link RESERVED_WRITE_TARGETS}. Never the roots one project has: a root
 * at or under `.claude4spec/plans` is refused also in a project without the
 * subject `plans` — the address of a `code` kind is fixed, only the root's
 * presence follows the subject. The set is the fixed directories of the `code`
 * kinds plus `.claude4spec/plugins`; the pairwise write-target rule completes it
 * with the user roots (`validateRootDirs`).
 * Shared by the server's validator and the client mirror.
 */
export const FIXED_COLLISION_TARGETS: readonly { id: string; dir: string }[] = [
  ...CODE_KIND_ADDRESSES.map((r) => ({ id: r.id, dir: r.dir })),
  ...RESERVED_WRITE_TARGETS.map((d) => ({ id: d, dir: d })),
];

/**
 * The id of the single system root of `kind` — looked up BY KIND in the enum of
 * `code` kinds ({@link CODE_KIND_ADDRESSES}). Consumers that address a system
 * root (the briefs root a patch resolves its `brief:` against, …) ask this,
 * never spell the id. 2.2.20: the address is fixed whether or not a project
 * has the kind's subject, so every `code` kind (`workflow` included) has one.
 */
export function systemRootId(kind: SystemRootKind): string {
  return codeKindAddress(kind).id;
}

/**
 * The identifiers a user root may never take — each would be a second root under
 * one address. 2.2.20 (M01 `m01rootsval` pt 6, `m01l13rt` No-hardcode assert):
 * the ids of EVERY kind with source `code`, read from the enum
 * ({@link CODE_KIND_ADDRESSES}), never from the roots one project has — `plans`
 * stays reserved in a project without the subject `plans`. The kinds with the
 * source „konfiguracja” (`pages`, `sources`) reserve no identifier.
 */
export const RESERVED_SYSTEM_ROOT_IDS: readonly string[] = CODE_KIND_ADDRESSES.map((r) => r.id);

export function isSystemRootId(id: string): boolean {
  return RESERVED_SYSTEM_ROOT_IDS.includes(id);
}

/**
 * The kind of the root registered under `rootId` in the registry of a project
 * with these user roots and `capabilities` — the same list the server's
 * `RootRegistry` holds ({@link registryList}): a user root is of its entry's
 * `kind` (it wins over a code root of the same id, as the user roots come
 * first), a code root its kind; `undefined` for an id the registry does not hold.
 */
export function registryRootKindOf(
  rootId: string,
  userRoots: ReadonlyArray<UserRootEntry>,
  capabilities?: ReadonlySet<string>,
): RootKind | undefined {
  return registryList(userRoots, capabilities).find((r) => r.id === rootId)?.kind;
}

export function kindDeclaration(kind: RootKind): KindDeclaration {
  return KIND_DECLARATIONS[kind];
}

/** The header contract of a kind's markdown entry, if it declares one. */
export function headerContractOf(kind: RootKind): HeaderContract | undefined {
  return KIND_DECLARATIONS[kind].fileMap.find((e) => e.format === 'markdown' && e.header)?.header;
}

/** Does this kind's file map carry any markdown entry? */
export function kindHasMarkdown(kind: RootKind): boolean {
  return KIND_DECLARATIONS[kind].fileMap.some((e) => e.format === 'markdown');
}

/**
 * 2.1.9 — does every root of this kind get a `PagesService` facade? Exactly the
 * kinds whose `sidebar` is not `hidden` (M02 `m02multidir`).
 */
export function kindHasFacade(kind: RootKind): boolean {
  return KIND_DECLARATIONS[kind].sidebar !== 'hidden';
}

/**
 * 2.1.89 — does a root of this kind accept writes through the generic content
 * operations (the kind's `zapis` flag)? `false` = a read-only facade. 2.1.134
 * (M02 `m02l13001`): read by the facade only, never by the write primitive.
 */
export function kindIsWritable(kind: RootKind): boolean {
  return KIND_DECLARATIONS[kind].flags.zapis;
}

/** The kind's sidebar reducer, when its `sidebar` field declares one (not `hidden` / `accordion`). */
export function sidebarReducerOf(kind: RootKind): SidebarReducer | undefined {
  const sidebar = KIND_DECLARATIONS[kind].sidebar;
  return typeof sidebar === 'object' ? sidebar : undefined;
}

/**
 * The accordion array of the special cases, computed straight from the
 * declaration: `hidden` → `[]`, `accordion` (and the fallback of a failing
 * reducer) → one element `{ key: root id, label: root name, path: '' }`.
 */
export function accordionCase(root: Pick<RegistryRoot, 'id' | 'name'>, sidebar: 'hidden' | 'accordion'): SidebarAccordionItem[] {
  return sidebar === 'hidden' ? [] : [{ key: root.id, label: root.name, path: '' }];
}

/** `''` for the whole root; slash-separated, no leading `./`, no trailing slash. */
function normSubtree(p: string): string | null {
  const out: string[] = [];
  const raw = p.trim().replace(/\\/g, '/');
  if (raw.startsWith('/') || /^[A-Za-z]:/.test(raw)) return null;
  for (const seg of raw.split('/')) {
    if (seg === '' || seg === '.') continue;
    if (seg === '..') return null;
    out.push(seg);
  }
  return out.join('/');
}

function subtreesOverlap(a: string, b: string): boolean {
  return a === b || a === '' || b === '' || a.startsWith(b + '/') || b.startsWith(a + '/');
}

/**
 * L13 result rules, enforced by the implementor on a reducer's output: `path`
 * lies within the root, `key` is unique in the array, subtrees are disjoint. An
 * element breaking a rule is skipped with a warning (`warn`); of two overlapping
 * subtrees the LATER element is skipped. Malformed elements (non-string fields)
 * are skipped the same way. Order of the surviving elements is kept.
 */
export function enforceAccordionRules(
  items: readonly unknown[],
  warn: (message: string) => void = () => {},
): SidebarAccordionItem[] {
  const out: SidebarAccordionItem[] = [];
  const keys = new Set<string>();
  for (const raw of items) {
    const item = raw as Partial<SidebarAccordionItem> | null;
    if (!item || typeof item.key !== 'string' || typeof item.label !== 'string' || typeof item.path !== 'string') {
      warn(`sidebar accordion skipped — not a { key, label, path } element: ${JSON.stringify(raw)}`);
      continue;
    }
    const p = normSubtree(item.path);
    if (p === null) {
      warn(`sidebar accordion '${item.key}' skipped — path '${item.path}' is outside the root`);
      continue;
    }
    if (keys.has(item.key)) {
      warn(`sidebar accordion '${item.key}' skipped — duplicate key`);
      continue;
    }
    const clash = out.find((o) => subtreesOverlap(o.path, p));
    if (clash) {
      warn(`sidebar accordion '${item.key}' skipped — subtree '${p}' overlaps '${clash.key}' ('${clash.path}')`);
      continue;
    }
    keys.add(item.key);
    out.push({ key: item.key, label: item.label, path: p });
  }
  return out;
}

/** Does the kind select the given reaction id? */
export function kindSelects(kind: RootKind, reactionId: string): boolean {
  return KIND_DECLARATIONS[kind].reactions.includes(reactionId);
}

/** An inclusive range of markdown heading levels (`#` = 1 … `######` = 6). */
export interface HeadingLevelRange {
  readonly min: 1 | 2 | 3 | 4 | 5 | 6;
  readonly max: 1 | 2 | 3 | 4 | 5 | 6;
}

/** Every heading level: a kind with the section indexer indexes each of them. */
export const ALL_HEADING_LEVELS: HeadingLevelRange = { min: 1, max: 6 };

/**
 * `##`–`####`: a kind with injection alone anchors only what an edit-batch
 * element addresses inside the file — never the file title (`#`) nor the detail
 * inside a section (`#####`, `######`).
 */
export const INJECTION_ONLY_HEADING_LEVELS: HeadingLevelRange = { min: 2, max: 4 };

/**
 * M06 `v9zrytp8` (2.1.14) — which heading levels `m06-anchor-injection` anchors
 * on the roots of a kind. Read from whether the kind selects
 * `m06-section-indexer`, never from the kind's name: an anchor is minted where
 * someone resolves it. Shared by both triggers of the reaction (the service's
 * own write path and the write-back of a file written on disk).
 */
export function anchorHeadingLevels(kind: RootKind): HeadingLevelRange {
  return kindSelects(kind, 'm06-section-indexer') ? ALL_HEADING_LEVELS : INJECTION_ONLY_HEADING_LEVELS;
}

/**
 * Minimal glob → RegExp over a slash-separated relative path: `**\/` (zero or
 * more leading segments), `**`, `*` and `?` (within one segment), `{a,b}`
 * alternation (each alternative is itself a glob, no nesting). Shared by the
 * file-map lookup below and M40's mechanical subscription filter, so a kind's
 * entry and the filter derived from it match the same paths. Deliberately not a
 * general glob engine.
 */
export function globToRegExp(glob: string): RegExp {
  return new RegExp(`^${globBody(glob)}$`);
}

function globBody(glob: string): string {
  let out = '';
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i]!;
    if (c === '{') {
      const close = glob.indexOf('}', i);
      if (close !== -1) {
        const alts = glob.slice(i + 1, close).split(',');
        out += `(?:${alts.map(globBody).join('|')})`;
        i = close;
        continue;
      }
      out += '\\{';
    } else if (c === '*') {
      if (glob[i + 1] === '*') {
        if (glob[i + 2] === '/') {
          out += '(?:[^/]*/)*';
          i += 2;
        } else {
          out += '.*';
          i += 1;
        }
      } else {
        out += '[^/]*';
      }
    } else if (c === '?') {
      out += '[^/]';
    } else {
      out += c.replace(/[.+^${}()|[\]\\]/g, '\\$&');
    }
  }
  return out;
}

/**
 * The kind's file-map entry a root-relative path falls under — first match wins,
 * as the map is ordered. `undefined` = the path is not an entry of the kind (the
 * root's tree does not show it). Patterns are the globs {@link globToRegExp}
 * understands (`**\/*.{a,b}`, `*.x`, `tags.json`, `*\/*.json`, …).
 */
export function fileMapEntryOf(kind: RootKind, relPath: string): FileMapEntry | undefined {
  const p = relPath.replace(/\\/g, '/');
  return KIND_DECLARATIONS[kind].fileMap.find((e) => globToRegExp(e.pattern).test(p));
}

/**
 * 2.1.102 (L13 `l13slice0`, M02 `m02l13001`) — whether a matched file-map entry
 * puts the file's header on its version axis: the entry's change contract
 * `nagłówek w osi wersji`, omitted = yes. Read from the WHOLE matched entry, never
 * from a root's identifier or kind. No entry (a path outside the map) = yes, the
 * whole-file axis.
 */
export function headerInVersionAxis(entry: FileMapEntry | undefined): boolean {
  return entry?.header?.inVersionAxis !== false;
}

/**
 * The single glob that matches a kind's file-map entries of the given formats —
 * and, when `tracks` is given, of those version tracks only (M17's `m17-capture`
 * accepts `file_version` entries in any format). Extension-shaped patterns
 * (`**\/*.{a,b}` / `**\/*.x` / `*.x`) of one depth are merged by their
 * extensions; any other set of entries becomes a `{p1,p2}` alternation of the
 * patterns themselves (e.g. the `entities` kind: `{tags.json,*\/*.json}`), which
 * matches exactly the paths the entries match. A brace pattern cannot be nested
 * in such an alternation, so that combination is refused rather than widened.
 */
export function fileMapFilter(
  kind: RootKind,
  formats: readonly FileFormat[],
  tracks?: readonly VersionTrack[],
): string | undefined {
  const entries = KIND_DECLARATIONS[kind].fileMap.filter(
    (e) => formats.includes(e.format) && (tracks === undefined || tracks.includes(e.track)),
  );
  if (entries.length === 0) return undefined;
  if (entries.length === 1) return entries[0]!.pattern;
  const shapes = entries.map((e) => /^(\*\*\/)?\*\.(?:\{([^}]+)\}|([A-Za-z0-9]+))$/.exec(e.pattern));
  const depths = new Set(shapes.map((m) => (m ? m[1] !== undefined : null)));
  if (shapes.every((m) => m !== null) && depths.size === 1) {
    const exts = shapes.flatMap((m) => (m![2] ? m![2].split(',') : [m![3]!]));
    return `${shapes[0]![1] !== undefined ? '**/' : ''}*.{${exts.join(',')}}`;
  }
  // A brace pattern cannot be nested in the alternation, so it is first expanded
  // into its alternatives (2.1.9: the `skills` kind's `*/**/*.{md,mdx}`) — the
  // union matches exactly the paths the entries match.
  const alternatives = entries.flatMap((e) => expandBraces(e.pattern));
  if (alternatives.some((p) => /[{}]/.test(p))) {
    throw new Error(`root kind '${kind}': file-map patterns cannot be merged into one filter`);
  }
  return `{${alternatives.join(',')}}`;
}

/** `a{x,y}b` → `['axb', 'ayb']`, every group expanded; no nesting (a nested group is left in place). */
function expandBraces(pattern: string): string[] {
  const m = /\{([^{}]*)\}/.exec(pattern);
  if (!m) return [pattern];
  const head = pattern.slice(0, m.index);
  const tail = pattern.slice(m.index + m[0].length);
  return m[1]!.split(',').flatMap((alt) => expandBraces(`${head}${alt}${tail}`));
}

/**
 * Normalised ("" for the project dir), slash-separated, no trailing slash, with
 * `.` / empty segments dropped and `..` resolved — so `pages/../.claude4spec/plans`
 * and `.claude4spec//plans` compare equal to the system root they alias. (Pure
 * string work: this module is shared with the client and imports nothing from Node.)
 */
function normDir(dir: string): string {
  const out: string[] = [];
  for (const seg of dir.trim().replace(/\\/g, '/').split('/')) {
    if (seg === '' || seg === '.') continue;
    if (seg === '..') out.pop();
    else out.push(seg);
  }
  return out.join('/');
}

function isUnder(parent: string, child: string): boolean {
  if (parent === child) return true;
  if (parent === '') return true;
  return child.startsWith(parent + '/');
}

/**
 * Does root A's NAMESPACE reach B's directory? A namespace is the files under a
 * root's `dir`, excluding every subtree that passes through a dot-segment — so a
 * root at `.` never reaches `.claude4spec/*`.
 */
function namespaceReaches(container: string, child: string): boolean {
  if (!isUnder(container, child)) return false;
  const rel = container === '' ? child : child.slice(container.length + 1);
  if (rel === '') return true;
  return !hasDotSegment(rel);
}

/** Do two namespaces overlap? Symmetric; the dot-subtree exclusion holds both ways. */
export function namespacesOverlap(aDir: string, bDir: string): boolean {
  const a = normDir(aDir);
  const b = normDir(bDir);
  if (a === b) return true;
  return namespaceReaches(a, b) || namespaceReaches(b, a);
}
