/**
 * M33 — runtime plugin manifest contract.
 *
 * A plugin is an npm package that default-exports (or named-exports as
 * `manifest`) a {@link PluginManifest}. The host loader (`loadWorkspacePlugins`)
 * dynamic-imports each workspace-declared package, validates `hostApiVersion`
 * / `engines`, then fans `contributes.entities` out to `registerEntityModule`.
 *
 * This lives in `shared/` (not `server/`) because the external `c4s-reader`
 * and plugin authors need the contract without pulling in express /
 * better-sqlite3. Server-only payloads (the express Router, the M47 payload chain)
 * are typed `unknown` here and narrowed server-side.
 */

import type { EntityModuleManifest, SystemPromptContribution } from './types.js';

/**
 * The Host API version this build advertises. Bumped on a breaking change to
 * any surface counted into the contract: the manifest / EntityModule
 * signatures, the `mountBackend(app, mcpHost, db, cwd)` mount-context shape,
 * the chip/card/row prop shapes, the L8 editor registration contract, the
 * prop contracts of the `stable` Host UI Kit components (M34/L12;
 * `@c4s/plugin-runtime/ui`), and — since 0.1.133 — the MCP builder FACADE:
 * the opaque `McpServerFactory` handle (return type of the `backend.mcpServer`
 * slot) plus the `createMcpServer` / `mcpTool` signatures re-exported from
 * `@c4s/plugin-runtime`. The vendor types behind that facade
 * (`@inharness-ai/agent-adapters`' `McpServerConfig` / `McpServerInstance`) are
 * deliberately NOT part of the surface. See `UI_KIT_STABLE_COMPONENTS` in
 * `ui-kit-surface.ts`; `experimental` kit components are deliberately NOT part
 * of this surface.
 *
 * A plugin whose `hostApiVersion` range does not satisfy this version is
 * skipped with a warning (never crashed over) — on the backend during load and
 * independently on the frontend during manifest consumption.
 *
 * Versioning rule — only a breaking slot-shape change bumps the version, and it
 * bumps the MAJOR (with a descriptor in the changelog — see `host-api.ts`); the
 * loader gate compares majors only. A plugin built against a different major is
 * reported `incompatible` with a migration descriptor (vs the environment-level
 * `skipped` for an `engines` miss).
 *
 * `1.0.0` baseline — the Host UI Kit catalog + `stable` prop contracts
 * (`@c4s/plugin-runtime/ui`, M34/L12) shipped WITHIN this major, so they are
 * folded into the `1.0.0` versioned surface rather than bumping it; no major has
 * been crossed, so the changelog stays empty.
 *
 * M13 (0.1.113) — the declarative backend surface (`service`/`crud`/`routes`/
 * `mcpServer` slots, `EntityCrudService`/`BaseEntityCrudService`,
 * `SystemPromptContribution.mcpToolsLine` becoming optional) is an additive
 * extension of the `1.0.0` contract: new optional slots, no shape change to
 * anything a plugin already depended on (the `mount` escape hatch is
 * unchanged). Per the qualification rule above, additive-within-baseline
 * during stabilization (no published third-party plugins yet) does not bump
 * the version — it is simply folded into what `1.0.0` now covers, same as the
 * Host UI Kit precedent.
 *
 * MCP facade (0.1.133) — the qualification rule applies as follows:
 *   - ADDING the facade (re-exporting the `createMcpServer` / `mcpTool` values +
 *     defining the opaque `McpServerFactory` handle) is additive within the
 *     `1.0.0` baseline — no bump (same stabilization precedent as M13).
 *   - Bumping the vendor `@inharness-ai/agent-adapters` behind the facade is NOT
 *     a Host API surface change and does NOT bump `hostApiVersion`, as long as
 *     the facade shape (the `createMcpServer` / `mcpTool` signatures and the
 *     `McpServerFactory` contract) is preserved. This is the whole point of the
 *     facade: it decouples the Host API major from vendor dependency churn.
 *   - A `hostApiVersion` MAJOR bumps only when the facade shape itself changes.
 *
 * 0.2.4 — three changes, none of which bumps the version:
 *   - The COMPOSITION DESCRIPTOR (`EntityModuleManifest.composition`) is a new
 *     optional slot beside the old `table` field; a manifest without one gets an
 *     equivalent descriptor synthesized from `table` + `backend.auxTables`.
 *     Additive within the baseline, same precedent as M13.
 *   - `SystemPromptContribution.countStat` goes from REQUIRED to optional and
 *     its `sqlQuery` is no longer executed. Required→optional is an additive
 *     relaxation: no plugin stops compiling or loading. The behaviour change
 *     (who counts, and under what label) belongs to M05, not to this contract.
 *   - REMOVING `backend.crud.searchableFields` and `EntityCrudService.search?`
 *     is the one genuine removal of the round. Formally a breaking shape
 *     change; factually not, since both were optional and had zero producers.
 *     It does NOT bump the major during stabilization — but it DOES carry a
 *     mandatory changelog entry (see `HOST_API_CHANGELOG` in `host-api.ts`),
 *     because an unrecorded removal is worse than a recorded breaking change.
 *
 * Why the descriptor in particular stays additive rather than bumping: the
 * semver gate `continue`s BEFORE `registerPlugin`, so raising the major would
 * reject every external package wholesale — including ones that never touched
 * any of these slots. The cost is asymmetric, and it favours the additive form.
 *
 * 0.2.19 — three changes, none of which bumps the version (all three carry a
 * `HOST_API_UNVERSIONED_CHANGES` entry — see `host-api.ts`):
 *   - `contributes.skills` joins `entities` / `writingStyles` / `settings` /
 *     `commands` on the versioned surface — the fifth manifest slot, additive.
 *   - the `contentBearing` field flag joins the closed `FieldFlags` dictionary;
 *     adding a flag is a Host API change precisely because the host must learn
 *     to honour it, but it is additive to the declaration shape.
 *   - `injection` is REMOVED from the skill vocabulary. Formally breaking, and
 *     absorbed into the baseline under the same stabilization rule as the 0.2.4
 *     removal above: zero published plugins, so nothing can break. Once a first
 *     third-party plugin is published, removals go back under the major rule.
 *
 * 0.2.22 / 0.2.23 — the baseline STAYS at `2.0.0`, and this is the correction.
 *
 * 0.2.22 raised it to `3.0.0` on the reasoning that two of its changes were not
 * additive by any reading: `title` became a required field (a manifest without
 * one stops loading) and `contentBearing` was REDEFINED rather than extended.
 * Both readings are right about the shape and wrong about the conclusion. The
 * stabilisation rule that absorbed 0.2.4's and 0.2.19's removals applies here
 * unchanged: `2.0.0` is not published and has not one external plugin consumer,
 * so a major bump protects nobody and only rejects the packages in this repo.
 * The specification names `2.0.0` as the current baseline in every place it
 * mentions one; the bump was implementation invention, and it is reverted.
 *
 * Absorbed into the baseline, therefore, rather than raising it: the reserved
 * `title`; the redefined `contentBearing` (and the lifted ban on a type
 * declaring its own views beside the flag, which 0.2.23 makes moot by removing
 * views entirely); the `select` projection in place of the `view` axis; the
 * VALUE CONSTRAINT vocabulary (`enum` + `values`, `maxLength`); the
 * `slugPattern` grammar being SHARED with `computedDefault`, minus `nanoid(n)`;
 * and the removal of the `views?` slot itself.
 *
 * Once a first third-party plugin is published, all of this goes back under the
 * major rule — that is the condition the stabilisation window depends on, not a
 * property of the changes.
 *
 * 0.2.50 — `SystemPromptContribution.promptBlocks` joins the slot, and the
 * baseline stays at `2.0.0`. This is the plain additive case the rule was
 * written for: a new OPTIONAL field on an existing contribution, read only when
 * present, with every existing manifest continuing to load and render exactly as
 * before. No shape a plugin already depended on changes.
 *
 * Note what did NOT happen in the same round, because it is the more instructive
 * half: `mcpToolsLine` was a candidate for REMOVAL (the prompt's `<tooling>`
 * block stopped reading it, which was its original purpose). It stays, because
 * "the prompt no longer reads it" turned out not to mean "nothing reads it" —
 * five other subsystems consume it as a declaration of the type's custom
 * operations. A slot is retired when its last consumer goes, not when its first
 * one does; the doc comment on the field now says which consumers remain.
 *
 * 0.2.79 — `MountContext` gains the M39 read core's five-operation plugin
 * surface (`getEntities`, `listEntities`, `searchEntities`, `describeTypes`,
 * `resolveIdentity`), and the baseline stays at `2.0.0`. This is the fourth
 * additive-within-baseline change, beside the `contributes.skills` slot, the
 * `contentBearing` flag in `data.schema` and the named-validator registry
 * (`kind: <name>`, whose only entry is `sql-identifier`).
 *
 * It is a surface change on BOTH sides, not only M39's: the binding goes through
 * `MountContext`, and `mountBackend(ctx: MountContext)` is itself a versioned
 * signature, so widening the context widens M13's surface too. The five
 * signatures — together with the shape of the record they issue — are versioned
 * from here on, which is what makes "widen later, never narrow" the rule that
 * governs them.
 *
 * Additive, and no bump: nothing that existed changes signature or semantics,
 * and there is no published external plugin that could break. Note what this is
 * NOT — the operations are BOUND, not CONTRIBUTED, so the envelope declares
 * nothing about them and the loader gains no new check.
 *
 * 0.2.95 — `searchEntities` NARROWS, which the rule one paragraph up says a
 * versioned surface may not do: `SearchEntitiesResult` loses `score`, and the
 * default `mode` moves from `hits` to `map`, so a caller that passed no mode and
 * read a row's `score` gets neither. The baseline is deliberately left at
 * `2.0.0` and the narrowing recorded here instead, for two reasons — no bundled
 * envelope calls the operation (checked), and the release brief that mandates
 * the change says nothing about the host surface, so choosing a major bump here
 * would ripple through nine plugin manifests on this file's own initiative.
 * Raised as a patch against the brief: the decision is the spec author's.
 *
 * 2.1.0 (brief 2.1.1 → 2.1.2, M51) — the registration point of an XML tag is
 * host-only (a loaded plugin never calls it), so the old
 * `registerExtensionReferenceType` export leaves the plugin runtime — no bundled
 * plugin imported it (checked). The constant stands at `2.1.0`; that removal
 * allowed the minor bump but did not require it.
 *
 * 2.1.57 (M51 `klprfawm`) — the XML tag registration shape (name, attribute
 * order, optional `validate`, optional `form`) is NOT part of this surface: it
 * is an internal host contract, only host modules register, and no plugin sees
 * the shape, so changing it never moves `HOST_API_VERSION`. Render assignment
 * is not part of the surface either.
 *
 * 2.2.0 (brief 2.1.83 → 2.1.84, M33) — the end of the stabilisation phase. The
 * minor guarantees every surface member logged "within the current baseline"
 * after the 2.1.0 entry — in particular `refLookup` / `useRefLookup` and
 * `operationClass` — so a plugin needing one can declare `^2.2.0` instead of
 * only guarding against breakage. From here on every additive extension bumps
 * the minor (rule 2); "within the baseline, no bump" is kept only for changes
 * that do not alter what a plugin may require. The load gate is unchanged: a
 * caret range `^2.0.0` / `^2.1.0` still loads, a tilde/exact `2.1.x` range is
 * skipped with `PLUGIN_HOST_API_MISMATCH`.
 *
 * 2.3.0 (brief 2.1.88 → 2.1.89, M33 `tdap83ol`) — one item: the `ContextType`
 * set gains `code_reader` (the value the code root module, M62, brings). A new
 * value in the set a plugin may name in `contextTypes` is additive, so rule (2)
 * bumps the minor. A plugin whose `hostApiVersion` lower bound is at least
 * `2.3.0` may name `code_reader`; below it the value is outside its declared set
 * (the entry is skipped with a warning) and an omitted `contextTypes` does not
 * reach it. Caret `^2.0.0` / `^2.1.0` / `^2.2.0` still load; tilde/exact `2.2.x`
 * ranges are skipped with `PLUGIN_HOST_API_MISMATCH`.
 *
 * 2.4.0 (brief 2.2.20 → 2.2.26, M33 `3wlhpmel`) — one item: the `stable`
 * catalogue component `FieldRow` gains the optional prop `layout` with a
 * default. A new optional prop is additive, so rule (2) bumps the minor. A
 * plugin whose lower bound is at least `2.4.0` may pass `layout`. Caret
 * `^2.0.0` … `^2.3.0` still load; tilde/exact `2.3.x` ranges are skipped with
 * `PLUGIN_HOST_API_MISMATCH`. The `ContextType` set is unchanged from 2.3.0.
 *
 * 2.5.0 (brief 2.2.30 → 2.2.33, M33 `zzyzt6zn`) — one item: the named-validator
 * registry behind the field constraint `kind` gains `kebab-slug` and
 * `pascal-case`. A registry entry is a surface member and a new name is
 * additive, so rule (2) bumps the minor. A plugin declaring either `kind`
 * declares `^2.5.0`: with a lower bound below it, it registers on a 2.5.0 host
 * but is rejected at registration on an older one (unknown `kind`). Caret
 * `^2.0.0` … `^2.4.0` still load; tilde/exact `2.4.x` ranges are skipped with
 * `PLUGIN_HOST_API_MISMATCH`. The `ContextType` set is unchanged from 2.4.0.
 * The release also guarantees every change logged "within the current
 * baseline" while the baseline was 2.4.0 — in particular the plugin tool class
 * read from the effective cell (M33 `9uq3kui1`), which stays an unversioned
 * entry and is not listed in the 2.5.0 release.
 *
 * 2.6.0 (brief 2.2.40 → 2.2.41, M33 `0fpbj1cl`) — one item: `startSeededThread`
 * of `@c4s/plugin-runtime` accepts the optional `planMode` start state of the
 * first turn. A new optional parameter is additive, so rule (2) bumps the
 * minor. A plugin that needs the parameter declares `^2.6.0`; with a lower
 * bound below it the parameter is not guaranteed to work. Caret `^2.0.0` …
 * `^2.5.0` still load; tilde/exact `2.5.x` ranges are skipped with
 * `PLUGIN_HOST_API_MISMATCH`. The `ContextType` set is unchanged from 2.5.0.
 */
export const HOST_API_VERSION = '2.6.0';

/** Node/host engine constraints — checked by the loader before registration. */
export interface PluginEngines {
  /** semver range matched against `process.versions.node`. */
  node?: string;
  [key: string]: string | undefined;
}

/**
 * Authoring shape for one contributed entity type. A superset of the shared
 * {@link EntityModuleManifest} carrying the slots the host needs to lower it
 * into a server `BackendModule`. The express Router (`backend.routes`) and the
 * M47 payload chain are typed `unknown` here so the shared bundle stays dep-free;
 * the registry narrows them at registration time. It carries no frontend slot:
 * a type's frontend is a separate browser-entry module (M13 `z7l89jhf`).
 */
export interface EntityContribution extends EntityModuleManifest {
  /**
   * M47 — ordered payload migration chain (server
   * `SerializationContribution['payloadUpgrades']`).
   *
   * 0.2.24 — this is declared DIRECTLY on the type. The `serializer` object that
   * used to hold it is gone: with `snapshot`, `restore`, `views`, `schema` and
   * `version` all derived, the container had nothing left to group. 0.2.31 took
   * the last of its company, the `diff` slot — a manifest still carrying that
   * key is now REJECTED at registration rather than ignored.
   */
  payloadUpgrades?: unknown;

  /** M05 — system prompt contribution composed by buildSystemPrompt. */
  systemPrompt: SystemPromptContribution;

  backend?: {
    /**
     * ESCAPE HATCH — full-power imperative mount hook (server `PluginMountFn`).
     * A typical plugin does not write this; declare `service`/`routes`/
     * `mcpServer` instead and the host synthesizes an equivalent mount. When
     * present, `mount` takes precedence over the declarative slots below (they
     * are ignored).
     */
    mount?: unknown;
    /**
     * M13 — L2 service factory (server `(ctx: MountContext) => EntityCrudService`).
     * Instantiated by the host EXACTLY ONCE per `ProjectContext`; the same
     * instance is then visible in DI (`ctx.registerEntityService`), in the
     * generic `entity-tools` CRUD registry, and as the argument passed to the
     * `routes`/`mcpServer` factories below (referential identity).
     */
    service?: unknown;
    /*
     * 2.0.0 — `crud` was REMOVED. Every active type has CRUD by construction and
     * its input schemas are generated from `data.schema` (create omits
     * `systemManaged`/`localSurrogate`, update is partial and tri-state). The
     * slot outlived its handling by two releases: the server stopped copying it
     * into the lowered module, so a manifest still declaring one was silently
     * ignored while this type went on advertising it to plugin authors.
     */
    /**
     * A factory receiving the SAME service instance as `mcpServer`
     * (server `(service, ctx) => Router`), mounted at `pathPrefix`. ALWAYS a
     * factory — never a bare Router (express's `Router` type is itself
     * callable, so a `Router | (fn)` union can't be discriminated at
     * runtime). A plugin with no service dependency just ignores the args.
     */
    routes?: {
      router: unknown;
    };
    /**
     * M13 — factory for a CUSTOM MCP server carrying ONLY this type's
     * non-standard tools (e.g. `link_dto`/`unlink_dto`); CRUD tools belong
     * exclusively to `entity-tools`, never to a per-type server. Registered as
     * `${type}-tools`. Omit when the type has no custom tools — no server is
     * mounted in that case. 0.1.133: the slot returns the MCP server HANDLE
     * directly — the result of `createMcpServer(...)`, published as the opaque
     * C4S facade `McpServerFactory` — NOT a `() => instance` thunk; per-turn
     * freshness is host-owned. Typed `unknown` here (like `service`/`crud`/
     * `routes`) so the dep-free shared bundle carries no vendor type; the
     * server registry narrows it to `(service, ctx) => McpServerFactory`.
     */
    mcpServer?: unknown;
    /*
     * 2.0.0 — `auxTables` was REMOVED along with `table`. Junctions and side
     * indexes are derived from `data.schema` (a collection with `keyFields`
     * projects to its own table), so there is nothing left for a module to
     * declare. Unlike `crud` this one is REJECTED at registration, and the
     * declaration surviving here made the published type contradict the loader.
     */
    /*
     * 2.0.0 — `onEntityRenamed` was REMOVED. Declare `ref: '<type>'` on the
     * field that holds the reference and the host repoints it; see the
     * `HOST_API_CHANGELOG` entry.
     */
  };

  /*
   * 2.1.20 (M13 `z7l89jhf`) — the `frontend` slot was WITHDRAWN from the type
   * contribution. The host never read it: a type's frontend enters the client
   * registry only through the plugin's own browser entry
   * (`registerFrontendModule` from `@c4s/plugin-runtime`, imported from the
   * frontend manifest). A contribution still carrying the key is rejected at
   * registration (`manifest-adapter.ts`), naming that successor. Recorded in
   * `HOST_API_UNVERSIONED_CHANGES` — inside the baseline, no bump.
   */
}

/**
 * 2.1.88 (M13 `irsmg4jn`) — the set of context-type values the RUNNING Host API
 * version ({@link HOST_API_VERSION}) announces. A Host API value set, not the
 * list of a project's context-type registry rows: a project may have fewer rows
 * (its capabilities decide), and a later Host API version may announce more
 * values. Every Host API release records its own set (`HOST_API_RELEASES[].
 * contextTypes` in `host-api.ts`); a plugin's contribution scope is checked
 * against the set of the version IT declared, frozen there — never against this
 * one when it declared an older version.
 *
 * 2.3.0 (M33 `tdap83ol`) — `code_reader` joins the set.
 * 2.1.151 (M33 `rr72s1tg`) — inside the 2.3.0 baseline, `codebase_chat` joins
 * the set and `brief` leaves it; `code_reader` is from now on the light value
 * of workflow nodes, the code chat is `codebase_chat`.
 * 2.1.176 (M33 `adfgortd`) — inside the 2.3.0 baseline, `ask` is renamed
 * `pages_reader`, without an alias.
 */
export const HOST_API_CONTEXT_TYPES = ['chat', 'patch', 'pages_reader', 'code_reader', 'codebase_chat'] as const;

/**
 * One value of the context-type set the running Host API version announces
 * ({@link HOST_API_CONTEXT_TYPES}) — the plugin-author-facing spelling of the
 * host's turn discriminator.
 *
 * Spelled out here rather than imported from `shared/entities.ts`: this module is
 * the contract a plugin author compiles against and must not drag in the host's
 * deps. Two slots select on it (`PluginSubagentContribution.contextTypes` and
 * `PluginSkillContribution.contextTypes`).
 */
export type ContextType = (typeof HOST_API_CONTEXT_TYPES)[number];

/**
 * 0.2.19 (M37) — authoring shape for one contributed SKILL, the generalisation of
 * {@link WritingStyleContribution}. A plugin carries the skill inline (body +
 * optional attached files) rather than dropping a SKILL.md dir on disk;
 * discovery is by push at load time (the loader fans these into the per-project
 * SkillRegistry as `source: "plugin"`), not by FS scan.
 *
 * `scope` is what makes this more than a rename, and the two values are NOT
 * symmetric:
 *
 *   - `'writing-style'` — offered in the M15 selector, and at most ONE of them
 *     ever reaches a prompt: the one named by `config.writingStyle`. A plugin
 *     contributing three of these shows three choices and injects zero or one.
 *   - `'contextual'` — listed in `<available_skills>` with no selector entry and
 *     no config opt-in. WHICH turns it is listed in is the package's own call
 *     since 0.2.66, declared through {@link PluginSkillContribution.contextTypes};
 *     omitting the field means the whole context-type set of the declared Host
 *     API version (2.1.88). The other brake is the
 *     `trustProjectPlugins` gate. A slug collision with an entry of another
 *     source is decided by the registry's precedence chain (M37 `aw9kcadc`):
 *     in `contextual` the plugin rung is first, in `writing-style` last, and a
 *     collision across scopes goes to the `contextual` entry.
 *
 * Either way a plugin contextual skill only ever rides the listing — it never
 * earns the `<binding_skill>` block (2.1.121; before it `<project_writing_skill>`),
 * whose source is the `Wiążący skill` column of the context-type registry.
 *
 * 2.1.9: a `scope: 'contextual'` skill enters the registry only from a source
 * whose declaration admits that scope — this slot, and the project sources M52
 * registers. The `.claude/skills` roots admit writing styles and nothing else.
 */
export interface PluginSkillContribution {
  /** Stable identifier; also the dedup key against user/other-plugin skills. */
  slug: string;
  title: string;
  description: string;
  /**
   * 2.1.127 (M37 `2k3yrou1`) — OPTIONAL version of the package-format contract
   * (the header and the anatomy), not of the content. Editing the skill never
   * changes it; only a breaking change of the header contract on the host side
   * raises it. Absent = compatible with every host. Positive integer when
   * present. Replaces the former required `version`. The plugin source does not
   * check it against the highest supported value — the loader's
   * `hostApiVersion` gate decides a plugin's compatibility.
   */
  compatVersion?: number;
  language: 'en' | 'pl';
  /** See the asymmetry note above — this is the load-bearing field. */
  scope: 'writing-style' | 'contextual';
  /**
   * 0.2.66 — which context types this skill appears in on the `<available_skills>`
   * listing: a subset of the context-type set of the Host API version this
   * package declares in `hostApiVersion`. 2.1.88 (M13 `irsmg4jn`): OMISSION
   * MEANS THAT WHOLE SET, FROZEN AT THE DECLARED VERSION — a value a later Host
   * API version adds reaches this skill only when the package names it. That is
   * the opposite default to {@link PluginSubagentContribution.contextTypes}
   * (`['chat']`); the asymmetry is priced by the cost of guessing wrong, one
   * listing line against a whole delegated turn.
   *
   * The field NARROWS DISCOVERY, NOT ACCESS. A skill absent from this turn's
   * listing stays openable by `load_skill_file(slug)` — the filter runs when the
   * listing is built and nowhere else, so the listing never becomes a permission
   * boundary.
   *
   * `contextTypes` is the host's concept (the enum, the resolver's predicate, the
   * default); the VALUE belongs to the package. That is the whole of the change:
   * the envelope says where it wants to appear, instead of the host holding a map
   * of where to pin it.
   *
   * An element outside the declared Host API version's set costs the ENTRY, not
   * the envelope: the loader warns and skips this contribution, and the
   * package's other contributions register normally. A value of that set the
   * PROJECT has no row for is not an error: the skill is simply never listed
   * there (the M37 resolver narrows, not the loader).
   */
  contextTypes?: ContextType[];
  /** The skill body markdown (the SKILL.md content without frontmatter). */
  content: string;
  /** The rest of the package keyed by rel path (e.g. `workflows/brief.md`). */
  files?: Record<string, string>;
}

/**
 * Authoring shape for one contributed writing style (M15). A plugin carries the
 * style inline (body + optional attached files) rather than dropping a SKILL.md
 * dir on disk — discovery is by push at load time (the loader fans these into
 * the per-project SkillRegistry as `source: "plugin"`), not by FS scan.
 *
 * 0.2.19: this is now SUGAR over {@link PluginSkillContribution} — the loader
 * lowers each entry to one with `scope: 'writing-style'` and routes it into the
 * same registry, so the two slots produce an identical entry and identical
 * selection behaviour.
 */
export interface WritingStyleContribution {
  /** Stable identifier; also the dedup key against user styles. */
  slug: string;
  title: string;
  description: string;
  /** Optional package-format contract version; see {@link PluginSkillContribution.compatVersion}. */
  compatVersion?: number;
  language: 'en' | 'pl';
  /** The skill body markdown (the SKILL.md content without frontmatter). */
  content: string;
  /** Optional attached files (templates/examples/workflows), keyed by rel path. */
  files?: Record<string, string>;
}

/**
 * M33 — declarative editor slash-command contributed by a plugin
 * (typically an entity-less one). The loader normalizes each entry into an
 * `EditorExtensionRegistration.slashCommand` and routes it through
 * `registerEditorExtension(...)` — the SAME path as entity-borne extensions.
 * Declarative, not imperative: the plugin declares the trigger + popover to
 * open; execution is the editor framework's popover dispatch, not plugin code.
 * Kept as a dep-free subset here (the full `EditorExtensionRegistration` lives
 * client-side); `popoverKind` is narrowed against the client `PopoverMap`.
 */
export interface PluginCommandContribution {
  /** Stable registration name (unique within the editor extension registry). */
  name: string;
  /** Slash trigger token, e.g. "mychart". */
  trigger: string;
  /** Menu label shown in the slash palette. */
  label: string;
  /** Popover kind dispatched on invoke (client `PopoverKind`). */
  popoverKind: string;
  /**
   * What the command does, shown beside the label in the palette. Defaults to
   * the label, which renders as the same text twice.
   *
   * 0.2.2 — added because the host's hardcoded `/endpoint` and `/dto` entries
   * carried one ("Create a new endpoint inline") and a declarative command had
   * no way to. When those two types moved into an envelope the palette row
   * degraded to `/dto  /dto  /dto`, which is not a description of anything.
   */
  description?: string;
  /** Argument hint, e.g. `METHOD /path`. Defaults to `/<trigger>`. */
  hint?: string;
  /**
   * Editor contexts the command is available in. Omitted = `page` and `plan`
   * (0.2.85; it used to mean every context, which leaked create commands into
   * entity description fields, whose L8 context spec allows `/mention` alone).
   */
  availableIn?: string[];
}

/**
 * M33/M05 — one programmatic subagent a plugin contributes to a turn.
 *
 * Deliberately NARROWER FIELD-BY-FIELD than the library's `SubagentDefinition`:
 * every field here is either the plugin's own prose or a SELECTION over a set
 * the host enumerates — never a raw permission literal. The host validates each
 * entry at fan-out, dedupes by `name`, sanitizes `tools`, and prepends its own
 * prompt frame before anything reaches `adapter.execute({ subagents })`.
 *
 * NOT sugar over `skills`: a different registry, a different consumer, and a
 * different moment of resolution. A contextual skill costs a line of listing in
 * every prompt; a subagent costs a WHOLE TURN with its own model whenever
 * auto-delegation by `description` lands on it — and that routing cannot be
 * switched off.
 */
export interface PluginSubagentContribution {
  /**
   * Agent type the model invokes. No prefix is enforced — namespacing belongs
   * to distribution, not to the envelope. The host dedupes deterministically
   * (first by discovery order wins) and reserves its own built-in names.
   */
  name: string;
  /**
   * STEERS AUTO-DELEGATION — the host does not rewrite it. This prose is the
   * whole routing surface, so it should say when to delegate, not what the
   * subagent is.
   */
  description: string;
  /**
   * BODY of the prompt. The host prepends its own frame (spec language, the
   * no-mutation rule, the findings-reporting contract, the ban on reaching for
   * another context's entry primitives); a plugin cannot skip or rewrite it.
   */
  promptBody: string;
  /**
   * Which turns this subagent is offered in. OMISSION MEANS `['chat']`, not
   * "everywhere" — a plugin that meant to reach `brief` adds one field and
   * learns so from the docs, whereas one that reached it by oversight would
   * pollute brief composition with no opt-out available to the user.
   *
   * Contrast {@link PluginSkillContribution.contextTypes}, whose omission means
   * the whole context-type set of the declared Host API version. The two defaults differ by the cost of the mistake: a subagent
   * reached by auto-delegation spends a whole turn and a model, a skill spends
   * one line of a listing.
   */
  contextTypes?: ContextType[];
  /**
   * SELECTION over the host's delegable tool set — never a grant. Passes
   * through the host's sanitizer, which subtracts the non-delegable primitives
   * (`Agent`/`Task`, `Skill`, `runTransagent`) and every mutating MCP tool. An
   * unknown or subtracted entry is dropped with a warning; the turn still
   * starts.
   */
  tools: string[];
  /** Slugs from the internal skill registry; the host verifies each exists. */
  attachInternalSkills?: string[];
  /**
   * CLOSED enum. `model` goes to the SDK verbatim, bypassing the model
   * catalogue, so an arbitrary literal is a turn-failure vector rather than
   * merely a cost one. Omitted = inherit the parent's model.
   */
  model?: 'sonnet' | 'haiku';
  effort?: 'low' | 'medium' | 'high';
  /**
   * A PROPOSAL from the envelope. OMISSION means the host's default turn budget; an excess
   * is CLAMPED to the host's ceiling rather than throwing.
   *
   * Neither number is written here on purpose. Both are decided by the M33 loader
   * (`services/plugin-subagents.ts`), and the same number living in two homes is a
   * guaranteed drift: this contract would go on promising a ceiling the loader had already
   * moved. Read them there.
   */
  maxTurns?: number;
}

/**
 * The default export of a plugin package. `contributes` is the capability
 * bundle: `contributes.entities`, `contributes.skills` and its sugar
 * `contributes.writingStyles` (both pushed into the SkillRegistry as
 * `source: "plugin"`), `contributes.commands` and `contributes.subagents`.
 */
export interface PluginManifest {
  /** npm package name. */
  name: string;
  /** plugin semver. */
  version: string;
  /** semver range — which Host API the plugin targets, e.g. "^1.0.0". */
  hostApiVersion: string;
  /** node/host engine constraints. */
  engines?: PluginEngines;
  /**
   * OPTIONAL teardown hook — for the plugin's OWN resources only: a timer, a
   * watcher, an open connection. Those can be allocated in exactly one place,
   * the imperative `backend.mount`, which is invisible to the host and so is
   * reachable by nothing else. A package using only declarative slots does not
   * declare this at all.
   *
   * It is NOT how a plugin's capability comes down. Entity types, commands,
   * subagents and skills are unwired by the HOST — `registry.unregisterPlugin(name)`
   * fanning out over the envelope's `contributedTypes[]`, plus the
   * `ProjectContext` rebuild for the mounted side (Express routes, MCP
   * factories, DI services). An `onUnregister` that tries to unwire any of that
   * is a BUG: it duplicates the host's work.
   *
   * The hot-reload pipeline calls it on the OLD version, before the host-owned
   * `unregisterPlugin`. Should be idempotent; a throw is logged as a warning and
   * never blocks the reload — in particular it cannot hold up the host's step.
   *
   * 0.2.29: degraded from required to optional. Additive, so `HOST_API_VERSION`
   * stays `2.0.0` and there is no `migrations[]` entry.
   */
  onUnregister?(): void;
  contributes: {
    /**
     * Capability "entity" — N `EntityContribution`s (flat identity + server
     * slots typed `unknown`, NO frontend slot; M13 `m13plenv`). Fan-out
     * `registerPlugin` → `registerEntityModule`. A type's frontend is a separate
     * module the plugin registers from its browser entry.
     */
    entities?: EntityContribution[];
    /**
     * 0.2.19 (M37) — skills contributed by this plugin, of either scope. The
     * fifth slot; `writingStyles` below is sugar over it.
     */
    skills?: PluginSkillContribution[];
    /** M15 — writing styles contributed by this plugin (sugar for `skills` with `scope: 'writing-style'`). */
    writingStyles?: WritingStyleContribution[];
    /*
     * 2.1.21 (M13 `m13plenv`) — the `settings` slot is GONE, together with
     * `PluginSettingsModule` / `PluginSettingField` and
     * `ProjectPluginHost.listSettings()`. Plugins no longer contribute fields
     * to the project Settings page. Recorded in `HOST_API_UNVERSIONED_CHANGES`
     * — inside the baseline, no bump, no `migrations[]` descriptor.
     */
    /** M33 — declarative editor slash-commands (entity-less plugins). */
    commands?: PluginCommandContribution[];
    /**
     * M33/M05 — programmatic subagents contributed to a turn. Read by PULL at
     * turn-build time via `subagentsFor(contextType)`, after validation and
     * sanitizing; there is no push and therefore no teardown step — dropping
     * the source is enough, and the contribution is gone from the NEXT turn
     * without a session restart.
     */
    subagents?: PluginSubagentContribution[];
    /**
     * 0.2.15 — `referenceTypes` is GONE. A plugin envelope no longer contributes
     * XML reference tags at all; the enumeration of envelope capabilities is
     * `entities` plus the three above. An entity is embedded through the generic
     * M19 tags dispatched on `type=`, and brings its appearance through the
     * `renderChip` / `renderCard` / `renderRow` render slots instead.
     *
     * Deliberately NOT a `HOST_API_VERSION` bump: a 2.x plugin that still
     * declares the field keeps loading, and the declaration is simply inert.
     */
  };
}

/**
 * Parse the major component of a clean semver string (e.g. "1.4.0" -> 1).
 * Used for the cheap major-mismatch gate on the frontend, mirroring the
 * backend's `semver.satisfies` check. Returns `null` for unparseable input.
 */
export function parseMajor(version: string): number | null {
  const match = /^\s*v?(\d+)\./.exec(version);
  if (!match) return null;
  const major = Number(match[1]);
  return Number.isFinite(major) ? major : null;
}
