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
