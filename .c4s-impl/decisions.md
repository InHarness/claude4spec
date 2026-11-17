# Decisions

## Setup — entity parts (per-entity classification, confirmed with the plan)

- `moduly-feature` (spreadsheet): context — all rows, key column `#`. The specification's module index; a new M61/M62 row has no counterpart in code — the modules themselves are built by their units.
- `warstwy` (spreadsheet): context — all rows, key column `Warstwa`. The specification's layer index; layers are built through the modules that fill them.

## Setup — gates

- `build.gates = []`: the loop runs to the end without wave gates (the user's standing preference); always-on stops still apply.

## root-kinds — the `sources` root and the capability seam

- The `sources` kind (M62 `fxwttx2v`) is declared in `KIND_DECLARATIONS` with `capability: 'code-root'` and `dir: '.'`. Its root is outside `SYSTEM_ROOTS` (the roots every project has) and enters the registry only through `new RootRegistry(userRoots, { capabilities })` / `codeRootsFor(capabilities)` — `c4s ask` at 2.1.89: the root exists only in a project whose type carries `code-root` (M62 `61fgtw04`), today only Codebase. Bootstrap passes the type's capabilities; the context build and the other registry constructions do not yet — no type carries `code-root` until the `code-root` / `codebase-type` units, which wire it.
- The kind's `exclusions` are declaration data only: applying them to the mount, the walker and the tree is `watch-exclusions` / `code-root`.
- The flag is named `zapis` in code, as the spec names it (like the other four flags).
- `ROOT_NOT_WRITABLE` is checked right after the empty-path check (before the path-safety check, whose markdown-only rule would otherwise answer INVALID_ARGUMENT for a file of a read-only root), and first in `move_page`; `PagesService.write`/`remove` check it too.
- Commit staging (`GitService.resolveStagingTargets`) filters the system roots by `zapis` (L13 zapis row, consumer M01/M28).

## root-kinds round 2 — namespace exclusions applied (supersedes "declaration data only" above)

- The verifier reopened `page-root-runtime-construction`: the recipe defers no part of the snippet, so `namespaceExclusions(kind, root)` is built here (`src/server/roots/namespace.ts`) and passed to the M40 mount and to `MarkdownFileStore` (walker, `servesPath`, and the facade's tree).
- Mount predicate: a kind WITH `exclusions` gets exactly its namespace predicate; a dot-rule kind keeps `isExcludedSubtree` (dot rule + heavy dirs, ASSUMPTION:dev-0001), so nothing changes for the existing roots.
- The `.gitignore` re-mount: a subscription `m02-namespace-remount` (phase `reload`, filter `.gitignore`) on the root's source; on an event it re-reads the file and, when the patterns changed, `unmountSource` + `mountSource` and binds the root again (the unmount drops the source's subscriptions). Run via `setImmediate`, outside the dispatch that delivered the event. ASSUMPTION:dev-0892 — root-level `.gitignore` only, no negations.

## Orchestrator — first review reads the whole unit

- A reopen after a unit-verifier round (not after a review) does not narrow the first review: until a unit has had a review round, the reviewer's diff starts at `baseCommit`. Only a reopen from blocking review findings moves `startCommit`, so a later review reads just the fix.

## watch-exclusions — exclusions of the mount

- The mechanism was already in place (2.1.60 `exclude` predicate of `mountSource`, `DirWatch` skipping excluded children; root-kinds round 2 wiring `namespaceExclusions` + the `.gitignore` re-mount). This unit adds the criterion tests and one seam: `DirWatchOptions.mode` (`recursive` | `per-directory`, default = the system's), so the directory variant — the one where "an excluded dir holds no observation" is observable — is tested on every system, macOS included.
- Resource measure: `process.getActiveResourcesInfo()` `FSEventWrap` handles (as the 2.1.60 1000-files test). In the directory variant the delta is exactly one per non-excluded dir; in the recursive variant an excluded dir that grows adds none.

## host-api-2-3 — Host API 2.3.0, `code_reader` in `ContextType`

- `HOST_API_VERSION = '2.3.0'`, `HOST_API_CONTEXT_TYPES` gains `code_reader`, and the release registry gets a `2.3.0` minor (one `slot-added` item, `contextTypes` = 2.2.0 set + `code_reader`). The declared-version machinery (`hostApiContextTypesFor`, `minVersion` of the range) was already in place from 2.1.88; nothing else in the loader changes.
- The host's own `ChatContextType` union and context-type registry rows are NOT extended here: the `code_reader` row (prompt composition, capabilities) is M62's, a later unit. The criteria tests therefore pass a project registry with a `code_reader` value straight to `SkillResolver` (cast) and read the resolver's listing for `code_reader`; a full `<available_skills>` prompt render is only possible for values the host already has rows for.
- Tests that pinned the running constant at `2.2.0` as "the current version" now say `2.3.0`; the 2.1.84 gate test that is about the 2.1.0 → 2.2.0 crossing mocks a `2.2.0` host instead of reading the real constant.

## sandbox-required — base on the deny-list needs the hard sandbox

- `baseOnDenyList(disallowedPaths, cwd)` (an entry equal to `cwd` or an ancestor of it) is read from the turn's resolved scope (the session's own on resume), never from the context type. `claude_sandbox.enabled` was already `true` on every turn since 0.1.130, so "the turn switches on the hard sandbox" needed no change.
- Two gates, one predicate (`sandboxRequiredRefusal`): `POST /api/chat` answers `400 SANDBOX_REQUIRED` before `setupSse` and before a thread is created. `runAgentTurn` repeats the check before `execute` as the backstop for `ask`, bubbles and MCP-tool turns, so no entry has its own branch. That one is thrown, so the stream there is `error` + `done`.
- In-turn: on a sandbox-degradation `warning` (ASSUMPTION:dev-0893) the warning is persisted, forwarded and replayed as before. Then the host records `SANDBOX_REQUIRED`, calls `adapter.abort()` and stops reading the run. The recorded error is re-raised like any delivered error, so the stream closes with it and not with `ABORTED`.
- `SANDBOX_REQUIRED` is in `STATUS_FOR_TURN_ERROR` as 400. The message constant lives in `src/shared/agent-turn.ts` and is shared by the host error, the composer and the settings element.
- The client shows `composerNotice` in the composer box for a terminal `error` with that code, with no generic toast. The next send or a thread switch clears it. The pre-stream 400 cannot be read through the chat library (ASSUMPTION:dev-0894).
- Settings `File access enforcement` (`5xehv8t2`): `/api/config` `agent.hardSandbox: { required, refused }` (refused = no static capability or the host probe is not `hard`). The element shows the sentence and the `Turns are refused (SANDBOX_REQUIRED)` badge whatever the toggle.
- Round 2 (`ac-tura-zakonczona-bledem-sandbox-requir`): the pre-stream `400 SANDBOX_REQUIRED` now reaches the composer too. The chat library takes no fetch of its own, so `useChat.sendMessage` wraps `fetch` for its one `startStream` (`captureChatRefusal`). It steps aside once the chat POST is sent, and reads a non-2xx answer's `{ error: { code, message } }` from a clone. `onError` then shows the composer message for `SANDBOX_REQUIRED` with no "stream disconnected" toast. Other codes keep the generic toast. The server body shape (`restError`) is unchanged. This closes the gap ASSUMPTION:dev-0894 described: the code no longer carries that marker, and the patch already sent stays as feedback on the library limitation.

## pages-capability — the `pages` capability (M02) as a module requirement

- `pages` (owner M02, no dependencies) is the first host declaration. `entities`, `briefs`, `multi-root` and `skill-exposure` now depend on it (M13 `btrsmaos`, M21 `dcagtfpe`, M01 `9t587fj1`, M52 `0ay8qh6u`). All three host types list it first (M58/M59/M60). Tests that built a capability set by hand with `entities`/`briefs` and no `pages` now add `pages`, because without it the set is not closed under dependencies.
- The type registry (M57 `91ci7cqx`) refuses an entry without `pages` that has a template, and an entry with `pages` that has none (`— brak` = `starterContent: null`). Placeholders are checked only for a template.
- Bootstrap (M01 `hbib9dy0`, steps 4–6): `loadOrCreateConfig(cwd, type, { pages })` leaves `roots` out of a fresh file when the set has no `pages`. The activation then has no base dir, so no starter content, and `createRegistryRootDirs` skips roots of kind `pages`. The normalized in-memory config still carries the default base root, and `RootRegistry` still lists it. Removing roots of kind `pages` from the registry (M02 `6h6zkenb` "w całości", the landing fallback in `rmykknrt`) is not done here. It would change `registryList` for the capability sets the root-kinds tests use (`code-root` with no `pages`). No host type lacks `pages` in this window, so nothing observable depends on it yet.
- Onboarding (M16 `wkpeiwtx`): the common steps declare `requires` (`Writing style`, `Pages directory` → `pages`) and `writesRequire` (`Languages.language` → `pages`). `composeWizardSteps(onboarding, common, capabilities)` filters them. Without capabilities (config not read yet) it keeps every step, as before. Without `pages` the final write carries only `name`, `agent.conversationalLanguage` and `onboardingCompleted`, and no rename is sent.
- Module requirements: `src/server/project-types/module-requirements.ts` holds the `Moduł wymaga` lists of this window (M06, M08, M10, M12, M14, M15, M19, M22, M36, M46, M56 → `pages`). `moduleMounted` is read once in the project-context build. Its gates: `/sections` (M06), `/todos` (M08), `/page-links` (M14), `/plans` (M10), `/external-skills` (M22), `/shadow-diff` and `/shadow-accept` (M56), `/artifacts` (M36). `pages` itself gates `reference-tools` and `release-tools` (M13 `pmm7cm4c`) and `/releases` (M17 `tutwwt5x`). M19's routes already sit under `entities`, which now depends on `pages`. M12, M15 and M46 have no separate mount point in the context build that this portion gates: their row in the table is the seam.
- Round 2 (goal row: M12, M15, M46 unchecked). Every module in `MODULE_REQUIREMENTS` now reads the set before it mounts. M12: `/_meta/mcp-config` and the project-bound `/mcp` are mounted only when `moduleMounted(capabilities, 'M12')` (the dispose releases the router's surfaces only if it exists). The workspace-bound mount reads `ProjectContext.capabilities` and never reaches a project without M12 (ASSUMPTION:dev-0895). M15: `configRouter` registers `GET /writing-styles` only for M15. `/config` stays, because it belongs to M26. M46: `agentDeps.capabilities` goes into `TurnMountContext`, and `transagentToolsMountCondition` is false without M46. So no turn mounts `transagent-tools`, and `TransagentDispatcher` is never built, since it is built from the same `turnServerNames`. Proven on a real context of a mocked no-`pages` type (`src/server/workspace/context.pages-capability.route.test.ts`), in `turn-mcp-servers.test.ts`, and in `tests/integration/api/mcp-workspace-mount.pages-capability.test.ts`.
- Round 3 (goal row: M15 still mounted through its settings field). Audit of every surface of every module in `MODULE_REQUIREMENTS`, each gate with a `[goal:pages-capability]` test:
  - Settings fields: `writingStyle` has `requires: MODULE_REQUIREMENTS.M15` (GET /config leaves it out, with `writingStyleUnavailable`, and PATCH skips it). `consistency.*` (M19) requires `entities` plus `pages`. A fresh no-`pages` config file gets no `writingStyle` key, as it gets no `roots`.
  - Start check: `initialWritingStyle` is `null` without M15, so `checkWritingStyleAtStart` has nothing to refuse and no style meta is in force. A hand-edited slug no longer stops the start of such a project.
  - Prompt blocks (agent-turn): without M15 the resolver gets `writingStyle: null`, so there is no `<project_writing_skill>`. Without M10 the plan is not read, so there is no `<current_plan>`.
  - MCP: `plan-tools` (M10) gets an owner mount condition (`planToolsMountCondition`) in `SERVER_MOUNT_CONDITIONS`. `page-tools` (M02's write path plus M06's `update_sections`) is registered only with `pages`, like `reference-tools`/`release-tools`.
  - File-change reactions and services: `moduleGatedBinder` drops reactions whose `m<NN>-` owner is not mounted (M06 anchor injection and section index, M08 TODOs, M10 plan-updated, M14 links and rename sync). The M06/M08/M14 indexers get empty root maps.
  - CLI: `c4s install-skills` (M22) refuses with `INVALID_ARGS` and writes nothing when the type lacks `pages`.
  - Client: the OTHERS items Plans/Releases/TODOs/Links and the settings elements `writing-style` (M15), `agent-skills` (M22) and `mcp-connection` (M12) declare `requires: ['pages']`.
  - Test harness: `createPluginTestApp` takes `beforeBuild(cwd)` for a hand edit before the context is built.
