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
