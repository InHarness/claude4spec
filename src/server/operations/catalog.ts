/**
 * L3 — the operation catalog.
 *
 * Up to 0.2.12 the unit of the system was a "tool", and there were four of them
 * for every capability: an in-process MCP tool, an external `c4s-reader` MCP
 * tool, a `c4s` command, and (sometimes) a REST route. Each was declared
 * independently — its own zod shape, its own prose description, its own error
 * codes — so the four drifted: something reachable over MCP was unreachable over
 * REST and vice versa, and the same refusal came back under different names.
 *
 * 0.2.13 replaces that with ONE declaration per operation, RENDERED into four
 * channels. This module owns the declaration; the renderings live with their
 * transports.
 *
 * ## The hard invariant — `locus wykonania`
 *
 * Executing a catalog operation belongs to the SERVER PROCESS. Channels differ
 * only in their input adapter. Stated as a rule the code can be held to: **one
 * function per operation.** A channel adapter has no semantics of its own — it
 * maps a wire format onto a call of the owning core's function and maps the
 * result back. The moment an adapter decides something the other three adapters
 * do not, the four surfaces have started drifting again.
 *
 * ## What may enter the catalog
 *
 * The subject of an operation must be specification CONTENT (pages, sections,
 * entities, tags, references, briefs, patches, plans, releases) or an agent turn
 * over that content. Deliberately outside: `trust-plugins`, `create-plugin`,
 * `install-skills`, SSE, upload, settings, git, `remote-account`, and workspace
 * registry mutations — registry administration: `trust-plugins`,
 * `register-home` and (2.1.112, M43 `hueys3ol`) `convert-to-workspace`
 * (2.1.116: `confirm-skill-uses` is gone with the confirmations; `trust-export`
 * and `trust-import` join, their subject the registry's plugin trust), which stand behind the navigational exception's
 * boundary as well (`rddb796n`). Also outside (2.1.116, M43 `l3admit0`): the
 * workspace readiness (`wait-ready`, `GET /api/workspace/readiness`, M31
 * `m06sqld7`) — the state of the environment, like git as synchronisation:
 * it brings the projects of the home's repository to ready and reads no
 * specification content, so it has no catalog record. One conscious navigational exception is IN the catalog:
 * `list_projects` — its subject is the workspace registry rather than
 * specification content, but without it a project-scoped catalog is unreachable
 * from outside.
 *
 * 2.1.64 (M43 `l3admit0`, `hueys3ol`): an agent turn is ordered AS AN
 * OPERATION in three forms — a child turn ordered from inside a turn
 * (`run_turn`), a peer's turn in the peer's project (`ask`), and a **Run on a
 * runner host** (`run_remote`, with its reads `get_run` / `cancel_run`): an
 * agent turn over the specification of the Run's project, reading the
 * workspace composition (2.1.106; until then the whole workspace's
 * specification), executed on a remote host and ordered from inside a turn
 * or (2.1.109) from the brief-implementation action of a Codebase project
 * (`POST /api/runs`). A turn the caller holds in its own
 * top-level thread has no row. Git under a Run does not take the order out of
 * the catalog: ordering a Run pushes the current branch and may commit the
 * plan file before the Run starts (2.1.109, `7i59cujv`), but that commit and
 * push are an effect of a lower layer — the
 * subject stays the turn over the specification, so `run_remote` stays in the
 * catalog while git as such stays outside it. 2.1.110 (`7i59cujv`, M55
 * `6l3newyc`): a Run's shadow changes the Run's project AND the plan files of
 * the other workspace projects whose plans directory lies in the Run's
 * repository. `ask` still changes no peer's specification — it gives a plan
 * written at the peer: on the master the plan stays there at once, under a Run
 * it rides with the shadow and reaches the master with its acceptance (M56
 * `qiujabss`). A change of another project's pages or entities is still
 * ordered from a turn on the master and brought by a thread in that project.
 *
 * 0.2.99 adds the instruction exception: an operation whose subject is the
 * instruction governing how this specification is written — the convention its
 * content must obey, with the methodology of applying it — belongs to the catalog
 * although the instruction is not specification content (`list_skills`,
 * `load_skill_file`). Without it the write operations are unusable conventionally
 * from outside. It does NOT admit materializing instructions on a consumer's disk
 * (`install-skills`), changing what the catalog contains (`create-plugin`,
 * `trust-plugins`), or enumerating workspaces (`list-workspaces`).
 *
 * ## Naming (binding across all four channels)
 *
 * - canonical name: `verb_noun`, snake_case, plural for batches —
 *   `create_entities`, `list_entities`, `tag_entity`, `link_dto`
 * - MCP server name: kebab-case — `entity-tools`, `reference-tools`
 * - `internal` / `mcp` rendering: `mcp__{server}__{tool}`
 * - `cli` rendering: the kebab-case command 1:1 — `c4s list-entities`
 * - `rest` rendering: method + path per L4 — `POST /api/entities/:type`
 * - parameters and output fields are camelCase (`pagePath`, `pageTree`)
 *
 * The verb vocabulary for NEW names is closed — see {@link CLOSED_VERBS}. It is
 * not enforced at registration: the catalog inherited names that predate the
 * rule (`overview`, `check_consistency`, `create_patch`, `abort_turn`), and
 * renaming a shipped tool is a breaking change for every external client that
 * has it in a config. `register()` therefore validates the SHAPE (snake_case,
 * unique) and leaves verb choice to review.
 */

import type { ZodRawShape } from 'zod';
import type { SubjectId } from '../../shared/subjects.js';
import { companionProblem, rulesProblem, type RuleCitation } from './rules.js';

/** The four rendering channels. A declaration must answer for all of them. */
export type ChannelName = 'internal' | 'cli' | 'mcp' | 'rest';

/**
 * One cell of the operation × channel matrix.
 *
 * An ABSENT cell is a declaration error, not a default — `register()` rejects
 * it. Channel parity is the expectation; `na` is the exception and has to carry
 * its reason in writing, because "this channel doesn't have it" is exactly the
 * kind of gap that used to go unnoticed for a release at a time.
 *
 * ## One operation MAY render onto two REST routes (0.2.37)
 *
 * A `direct` cell says the channel renders the operation itself; it does not say
 * the rendering is a single route. Where two input modes have disjoint HTTP
 * semantics — `PUT` sets a target state, `PATCH` modifies an existing one,
 * `POST` performs an act — one operation may legitimately be reachable at both,
 * as `update_page` is since 0.2.37.
 *
 * The conditions are strict, and they are what keeps this from being a hole in
 * "one function per operation": both routes must call the SAME core function and
 * answer the SAME response shape, differing only in how the request body
 * describes the new content. That is one entity in two renderings, not two
 * operations — and the moment either route decides something the other does not,
 * the claim is false and the drift is back.
 */
export type ChannelCell =
  /** The channel renders this operation itself. */
  | { readonly kind: 'direct' }
  /** Reachable, but through another catalog operation (e.g. a generic proxy). */
  | { readonly kind: 'via'; readonly operation: string; readonly reason: string }
  /** Deliberately not rendered here. */
  | { readonly kind: 'na'; readonly reason: string };

export const direct = (): ChannelCell => ({ kind: 'direct' });
export const via = (operation: string, reason: string): ChannelCell => ({ kind: 'via', operation, reason });
export const na = (reason: string): ChannelCell => ({ kind: 'na', reason });

/**
 * How the caller describes the new content of a write — declared once, honoured
 * by every channel.
 *
 * 0.2.37 makes this MANDATORY for any operation that writes a file (enforced in
 * {@link OperationCatalog.register}), and the enforcement is the point.
 * Differential writing arrived on two operations and not on the other five, and
 * before this field the other five said nothing at all — leaving a caller to
 * infer "no diff mode" from an absence, which is indistinguishable from an
 * oversight. Silence here is a specification error, exactly as an absent channel
 * cell is, and for the same reason: the gaps that go unnoticed for a release at
 * a time are always the ones nobody had to write down.
 *
 *  - `literal`       — full new text of the addressed range, and only that.
 *  - `diff`          — substitutions only.
 *  - `literal+diff`  — both offered, mutually exclusive per call.
 *  - `n/a`           — the operation writes a file but takes no content from the
 *                      caller (a delete, a frontmatter flag, a spawned turn).
 */
export type ContentInputMode = 'literal' | 'diff' | 'literal+diff' | 'n/a';

/** `workspace` operations address the registry; everything else addresses one project. */
export type OperationScope = 'project' | 'workspace';

/**
 * How much it costs to invoke, declared once per operation:
 * - `direct` — the caller shapes the call. Cheap, deterministic, batchable.
 * - `agent-mediated` — costs a turn of the built-in agent.
 * - `human-mediated` — needs a person in the UI.
 */
export type OperationMediation = 'direct' | 'agent-mediated' | 'human-mediated';

/** Closed vocabulary, declared once per operation, identical in every channel. */
export type SideEffect = 'none' | 'file' | 'db' | 'ui-notify';

/**
 * 2.2.8 (M43 `l3route0`, L3 `g8adono9`) — the record's `dzialanie`:
 * - `read` — changes nothing; its effects are `none` or a DB write marked as a
 *   derived index (`db`) only, which {@link OperationCatalog.register} enforces;
 * - `write` — changes the subject;
 * - `dispatch` — starts or steers work another agent or engine performs; the
 *   performer does the writing.
 *
 * The pair `przedmiot:dzialanie` is the operation's single cell for every
 * channel, and a turn picks the operation's membership by it. It replaces the
 * record's former `klasa` (`read`, `write`, `plan`, `brief`, `transagent`,
 * `runs`, `peer`), which the record no longer carries; until the turn gating
 * moves to cells, `profiles.ts` derives the old class from the cell
 * (`operationClassOf`).
 */
export type OperationAction = 'read' | 'write' | 'dispatch';

/**
 * 2.2.8 (L3 `g8adono9`, M43 `l3route0`) — one element of the record's `cele`:
 * for a parameter that points at a project, the cell the access evaluation
 * checks in that project. A target parameter is never a root id, an artifact
 * path, a host or a filter.
 */
export interface OperationTarget {
  readonly dzialanie: OperationAction;
  /** The parameter naming the target project (`project`, `specProject`, `origin.spec`, …). */
  readonly parametr: string;
  readonly przedmiot: SubjectId;
}

/** The verb vocabulary for names coined from 0.2.13 on. Not retroactive. */
export const CLOSED_VERBS = [
  'get',
  'list',
  'search',
  'create',
  'update',
  'delete',
  'add',
  'find',
] as const;

export interface OperationDeclaration {
  /** Canonical name — `verb_noun`, snake_case, plural for batches. */
  readonly name: string;
  /** One line, LLM-facing. Reused verbatim by every channel that needs a description. */
  readonly summary: string;
  readonly scope: OperationScope;
  readonly mediation: OperationMediation;
  /**
   * 2.2.8 — the record's `przedmiot` (L3 `g8adono9`): the subject id the
   * operation addresses, from the subject registry (`shared/subjects.ts`). An
   * effect in another subject of the same project does not change it.
   *
   * OPTIONAL, as the field is in the record's type schema: a host row without
   * it is accepted by `register()` and reported by {@link auditCatalog} as
   * `missing-przedmiot`.
   */
  readonly przedmiot?: SubjectId;
  /**
   * 2.2.8 — the record's `dzialanie` ({@link OperationAction}). OPTIONAL like
   * `przedmiot`: a host row without it is reported as `missing-dzialanie`, and
   * the profile gate treats such a host tool as one without a cell.
   */
  readonly dzialanie?: OperationAction;
  /**
   * 2.2.8 — the record's `cele`: one element per project-pointing parameter,
   * `[]` when the operation acts only on its own project.
   */
  readonly cele: readonly OperationTarget[];
  /**
   * 2.2.8 — the record's `towarzyszy` (M43 `1bym2p10`, rule
   * `companion-operation`): the name of the dispatching operation this read or
   * list serves, or `null`. A non-null value names a registered operation with
   * `dzialanie: 'dispatch'`, which {@link auditCatalog} checks.
   */
  readonly towarzyszy: string | null;
  /**
   * Zod RAW SHAPE, not `z.object(...)` — the third argument of
   * `mcpTool(name, description, zodShape, handler)`. Keeping the raw shape is
   * what lets a rendering wrap it however its channel needs: `z.object(shape)`
   * for REST body validation, the shape itself for MCP.
   */
  readonly inputSchema: ZodRawShape;
  /** Every code this operation can answer with, in ANY channel. */
  readonly errorCodes: readonly string[];
  readonly sideEffects: readonly SideEffect[];
  /**
   * Whether repeating the call with the same input leaves the same state.
   * Batch operations additionally document partial-success/per-item semantics
   * in their `summary` — they are not transactional.
   *
   * 2.1.26 — the record's `idempotencja` has three values, and `'conditional'`
   * is its `warunkowa`: idempotent in one input mode and not in another
   * (`update_page`: literal yes, differential no), the condition stated in the
   * record's `powody.idempotencja`. Before, such a row had to pick a boolean
   * and repair the half-truth in its summary.
   */
  readonly idempotent: boolean | 'conditional';
  /**
   * REQUIRED of every operation whose `sideEffects` include `'file'`. See
   * {@link ContentInputMode} — an omission is a declaration error, not a
   * default of "no differential mode".
   */
  readonly contentInput?: ContentInputMode;
  /** All four cells required. */
  readonly channels: Readonly<Record<ChannelName, ChannelCell>>;
  /**
   * 2.1.26 — the record's `narzedzia`: per agentic channel, the tools that render
   * this operation there, each as `<server>.<tool>` (`entity-tools.describe_entity_type`).
   *
   * A `direct` cell in `internal` or `mcp` holds only with a pointable rendering
   * (L3 `g8adono9`), and this is where the row points. One operation may have
   * more than one rendering in a channel, under different names — `describe_types`
   * renders in `mcp` both as `c4s-reader.describe_types` and as
   * `entity-tools.describe_entity_type`. Absent on rows whose record this window
   * does not carry, and on rows whose record names no tool (`narzedzia: []`);
   * `cli` and `rest` have no entry because their renderings are not MCP tools.
   */
  readonly renderings?: Readonly<Partial<Record<'internal' | 'mcp', readonly string[]>>>;
  /**
   * 2.1.26 — the record's `reguly`: the shared M43 rules that bind this
   * operation, CITED by identifier (`echo-free`, `error-code-once`, …), an
   * excluded one with its reason, or exactly one `{ id: 'n/d' }` when none of the
   * rules no field closes binds it. Never a sentence describing a rule — that is
   * a second source of truth (M43 `hdqhc8xp`). Validated by `register()` against
   * the closed vocabulary in `rules.ts`. Every row with a `spec-operation` record
   * carries it; a plugin row the window has no record for does not.
   */
  readonly rules?: readonly RuleCitation[];
  /**
   * Who contributes the implementation behind this name.
   *
   * `'host'` (the default) — this repo owns the operation. `'plugin'` — the name
   * belongs to an entity plugin's `${type}-tools` server and is declared here
   * because the window carries a `spec-operation` record for it.
   *
   * 2.1.78 (M44) — the profile gate no longer classifies a plugin's tool from a
   * row: it reads the plugin's own `operationClass` declaration (base layer
   * only). The marker still matters the other way round: a `'plugin'` row may
   * not classify a HOST tool that happens to share its name, and a host row may
   * not vouch for someone else's code — the gate never consults the catalog for
   * a plugin server's tool, so a plugin shipping `update_plan` is not read as
   * class `plan`.
   */
  readonly contributedBy?: 'host' | 'plugin';
  /**
   * 2.1.67 (L3 `g8adono9`, M43 `rp99fpc1`) — the record's tags beyond its one
   * owner tag (see {@link ownerTagProblem}). The only one the catalog knows is {@link HUMAN_DECISION_TAG}:
   * the operation is in the catalog of human decisions, because triggering it
   * is itself a human's decision. An axis apart from `mediation` — a tagged
   * operation may be `direct` and rendered in an agentic channel; the tag takes
   * no tool away (only a profile's operation set does), it says an agent does
   * not use or approve it without a human. Absent on an untagged row.
   */
  readonly tags?: readonly OperationTag[];
}

/** 2.1.67 — the tag of the human-decision catalog (M43 `rp99fpc1`). */
export const HUMAN_DECISION_TAG = 'decyzja-czlowieka';

/** The closed vocabulary of non-owner tags a catalog row may carry. */
export const OPERATION_TAGS = [HUMAN_DECISION_TAG] as const;
export type OperationTag = (typeof OPERATION_TAGS)[number];

/**
 * 2.2.18 (L3 `g8adono9`, M43 `p3th8bt4`) — the shape of an owner tag: `mNN`
 * for a host module's record, `srv-{server}` for the record of a plugin type
 * page, whose server coincides with the page 1:1.
 */
export const HOST_OWNER_TAG = /^m\d{2}$/;
export const PLUGIN_OWNER_TAG = /^srv-[a-z0-9]+(?:-[a-z0-9]+)*$/;

/** Whether a tag is an owner tag — `mNN` or `srv-{server}`. */
export function isOwnerTag(tag: string): boolean {
  return HOST_OWNER_TAG.test(tag) || PLUGIN_OWNER_TAG.test(tag);
}

/**
 * 2.2.18 (L3 `g8adono9`) — the audit's owner-tag check on a `spec-operation`
 * record's tags: exactly one owner tag, `mNN` for a host record and
 * `srv-{server}` for a plugin record, never both. `decyzja-czlowieka` is not an
 * owner tag and does not count. Returns the problem, or `null` when the tags
 * hold. The former check counted module tags only, so a plugin record (tagged
 * `srv-{server}`) read as tagless and a record tagged `m43` + `srv-x` passed.
 */
export function ownerTagProblem(tags: readonly string[]): string | null {
  const owners = tags.filter(isOwnerTag);
  if (owners.length > 1) return `więcej niż jeden tag właściciela: ${owners.join(', ')}`;
  if (owners.length === 0) return 'brak tagu właściciela (mNN dla modułu hosta, srv-{server} dla strony typu pluginu)';
  return null;
}

const CHANNELS: readonly ChannelName[] = ['internal', 'cli', 'mcp', 'rest'];

/** `verb_noun`, snake_case, no leading/trailing/double underscores. */
const NAME_SHAPE = /^[a-z][a-z0-9]*(?:_[a-z0-9]+)*$/;

export class OperationCatalogError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'OperationCatalogError';
  }
}

/**
 * The registry. An instance rather than a module-level singleton so tests can
 * build an isolated catalog without leaking registrations between cases; the
 * process-wide one is {@link CATALOG}.
 */
export class OperationCatalog {
  private readonly byName = new Map<string, OperationDeclaration>();

  register(op: OperationDeclaration): OperationDeclaration {
    if (!NAME_SHAPE.test(op.name)) {
      throw new OperationCatalogError(
        `operation name '${op.name}' is not snake_case verb_noun — see CLOSED_VERBS in catalog.ts`,
      );
    }
    if (this.byName.has(op.name)) {
      throw new OperationCatalogError(`operation '${op.name}' is already registered`);
    }
    // An empty cell is a declaration error, never a default. TypeScript already
    // requires all four on a literal; this catches a declaration assembled at
    // runtime (a plugin's, in particular) before it can reach a channel.
    for (const channel of CHANNELS) {
      if (!op.channels[channel]) {
        throw new OperationCatalogError(
          `operation '${op.name}' has no '${channel}' cell — declare 'direct', 'via' or 'na' with a reason`,
        );
      }
    }
    /**
     * The same class of check as the channel cells above, on the same grounds:
     * a write that does not say how its content is described is a row a reader
     * cannot answer a question from. Keyed on the `'file'` side effect rather
     * than on `dzialanie`, because that is what "writes content somewhere" means
     * here and it needs no second list to be kept in sync with this one.
     */
    if (op.sideEffects.includes('file') && op.contentInput === undefined) {
      throw new OperationCatalogError(
        `operation '${op.name}' writes a file but does not declare 'contentInput' — say 'literal', 'diff', 'literal+diff' or 'n/a'`,
      );
    }
    /**
     * 2.2.8 (L3 `g8adono9`, M43 `l3route0`) — the read-effect rule: `read`
     * admits the effect `none`, or a DB write marked as a derived index (`db`,
     * L3 `mzk6gtao`); any other effect beside `read` is a record error.
     */
    if (op.dzialanie === 'read') {
      const foreign = op.sideEffects.filter((e) => e !== 'none' && e !== 'db');
      if (foreign.length > 0) {
        throw new OperationCatalogError(
          `operation '${op.name}' has dzialanie 'read' but declares ${foreign.map((e) => `'${e}'`).join(', ')} — a read admits only 'none' or a derived-index 'db'`,
        );
      }
    }
    for (const target of op.cele) {
      if (target.parametr.trim().length === 0) {
        throw new OperationCatalogError(`operation '${op.name}' has a 'cele' element without 'parametr'`);
      }
    }
    if (op.towarzyszy !== null && op.towarzyszy === op.name) {
      throw new OperationCatalogError(`operation '${op.name}' names itself in 'towarzyszy'`);
    }
    if (op.rules !== undefined) {
      const problem = rulesProblem(op.rules);
      if (problem) throw new OperationCatalogError(`operation '${op.name}': ${problem}`);
    }
    if (op.tags !== undefined) {
      for (const tag of op.tags) {
        if (!(OPERATION_TAGS as readonly string[]).includes(tag)) {
          throw new OperationCatalogError(`operation '${op.name}' carries unknown tag '${tag}'`);
        }
      }
      if (new Set(op.tags).size !== op.tags.length) {
        throw new OperationCatalogError(`operation '${op.name}' carries a tag twice`);
      }
    }
    this.byName.set(op.name, op);
    return op;
  }

  get(name: string): OperationDeclaration | undefined {
    return this.byName.get(name);
  }

  /** Throws rather than returning undefined — for renderings that cannot proceed without it. */
  require(name: string): OperationDeclaration {
    const op = this.byName.get(name);
    if (!op) throw new OperationCatalogError(`operation '${name}' is not in the catalog`);
    return op;
  }

  list(): OperationDeclaration[] {
    return [...this.byName.values()];
  }

  /** Every operation the given channel renders itself. */
  listForChannel(channel: ChannelName): OperationDeclaration[] {
    return this.list().filter((op) => op.channels[channel].kind === 'direct');
  }

  /** Every operation carrying the tag — `listTagged(HUMAN_DECISION_TAG)` is the human-decision catalog. */
  listTagged(tag: OperationTag): OperationDeclaration[] {
    return this.list().filter((op) => op.tags?.includes(tag) === true);
  }

  has(name: string): boolean {
    return this.byName.has(name);
  }
}

/**
 * 2.2.8 (L3 `g8adono9`) — a finding of the catalog audit. The record's type
 * schema leaves `przedmiot` and `dzialanie` optional, but a host row without
 * them is a specification gap: the series of record writes does not end
 * without findings while either is missing. `companion-not-dispatch` is the
 * `companion-operation` rule (M43 `1bym2p10`): a non-null `towarzyszy` names a
 * registered operation whose `dzialanie` is `dispatch`. The other record codes
 * (`direct-without-tool`, `dangling-via`, …) are checked by
 * `audit_spec_operations` on the records themselves. (The former
 * `missing-klasa` is gone with the record's `klasa`.)
 */
export interface CatalogAuditFinding {
  readonly code: 'missing-przedmiot' | 'missing-dzialanie' | 'companion-not-dispatch';
  readonly operation: string;
  /** For `companion-not-dispatch`: why the named operation does not qualify. */
  readonly detail?: string;
}

/**
 * Audit the catalog's rows for the gaps the type schema lets through. A row a
 * plugin contributed is not audited for `przedmiot` / `dzialanie`: a plugin
 * operation declares its action itself (its tool's `operationClass`), and its
 * subject is the entities. The companion check holds for every row, because
 * the order of registration lets a row name a dispatcher registered after it.
 */
export function auditCatalog(catalog: OperationCatalog): CatalogAuditFinding[] {
  const findings: CatalogAuditFinding[] = [];
  for (const op of catalog.list()) {
    if (op.contributedBy !== 'plugin') {
      if (op.przedmiot === undefined) findings.push({ code: 'missing-przedmiot', operation: op.name });
      if (op.dzialanie === undefined) findings.push({ code: 'missing-dzialanie', operation: op.name });
    }
    const companion = companionProblem(op.towarzyszy, (name) => catalog.get(name));
    if (companion) findings.push({ code: 'companion-not-dispatch', operation: op.name, detail: companion });
  }
  return findings;
}

/** The process-wide catalog. Seeded by `registerCoreOperations()` in `core-operations.ts`. */
export const CATALOG = new OperationCatalog();
