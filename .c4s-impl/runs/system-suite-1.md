# impl-2-1-106-suite — env-runner reports

## Run 1 — impl/2-1-103-to-2-1-106@9511c01ce (npm test + npm run test:e2e)
```
finished=2026-11-26 03:44:52
container=24e5be4133c4
app_url=http://localhost:3600	(kontener
mono_sha=9511c01ce08cb87761bfc437652ec70a9e759251 (impl/2-1-103-to-2-1-106)
data=empty
src_sha=ae858cd6cf29dbc008fcc8c7518d763e4e3abc34 (want ae858cd6cf29dbc008fcc8c7518d763e4e3abc34)
create=0
create_fallback=skip
up=0
health=0
copy=0
git_version=0
git_identity=0
npm_ci=0
build=0
test=1
unit_rerun=0
dns=0
pw_deps=0
pw_browser=0
e2e=1
--- test exit=exit=1
Test Files  5 failed | 773 passed (778)
Tests  5 failed | 9414 passed (9419)
--- e2e exit=exit=1
Test Files  8 failed | 32 passed (40)
Tests  11 failed | 192 passed | 25 skipped (228)
--- czerwone (unit):
  - 2.1.40 — Tag from the root of @c4s/plugin-runtime (M18) and the row slot's tagLookup (M13) EntityRowProps requires a read-only tagLookup the slot passes on to EntityListRow
    plik: src/plugin-types/tag-type.test.ts
    błąd: Error: STACK_TRACE_ERROR
    linia: src/plugin-types/tag-type.test.ts:165
  - database-table — the shipped type is registered from the package manifest through the host registration point
    plik: plugins/c4s-plugin-database-tables/test/live-type.test.ts
    błąd: Error: STACK_TRACE_ERROR
    linia: plugins/c4s-plugin-database-tables/test/live-type.test.ts:37
  - M65 implementation loop — deviations and the brief flag [ac:ac-odchylenie-ktore-petla-implementacji] a deviation already filed is not filed again after a resume of an interrupted unit commit, because its path is already in deviations
    plik: src/server/implementations/implementation-loop.test.ts
    błąd: AssertionError: expected 'done' to be 'interrupted' // Object.is equality
    linia: src/server/implementations/implementation-loop.test.ts:416
  - GET /api/chat/stream/:threadId — live-join replay [ac:ac-live-join-replay-bufora-iteracji-popr] replays connected → turn_start → buffer → queue_updated before the first live event
    plik: src/server/routes/chat.live-join.test.ts
    błąd: Error: STACK_TRACE_ERROR
    linia: src/server/routes/chat.live-join.test.ts:101
  - endpoint ↔ dto links (generic collection writes) [entity:unlink-dto] omitting statusCode removes every link for that dto and relation
    plik: tests/integration/api/endpoint-link-dto.test.ts
    błąd: Error: STACK_TRACE_ERROR
    linia: tests/integration/api/endpoint-link-dto.test.ts:18
  razem czerwonych: 5 w 5 plikach
--- czerwone (e2e):
  - c4s-plugin-ac envelope an ac detail offers a verifies group per active type
    plik: tests/e2e/ac-envelope.test.ts
    błąd: Error: expected 'project\n/workspace/project\nLog in\n…' to match /diagram/i
    linia: tests/e2e/ac-envelope.test.ts:229
  - (błąd pliku / suite)
    plik: tests/e2e/artifact-threads-panel.test.ts
    błąd: 
    linia: ?
  - (błąd pliku / suite)
    plik: tests/e2e/entity-version-history.test.ts
    błąd: 
    linia: ?
  - envelope-contributed entity pages [ac:ac-pilotowa-koperta-wbudowana-c4s-plugin-a] a detail deep link survives a hard refresh
    plik: tests/e2e/envelope-entity-pages.test.ts
    błąd: Error: environment has no endpoint to exercise — seed one first
    linia: tests/e2e/envelope-entity-pages.test.ts:159
  - envelope-contributed entity pages [ac:ac-pilotowa-koperta-wbudowana-c4s-plugin-a] the detail body scrolls under a pinned breadcrumb bar
    plik: tests/e2e/envelope-entity-pages.test.ts
    błąd: Error: environment has no endpoint to exercise — seed one first
    linia: tests/e2e/envelope-entity-pages.test.ts:200
  - generated SQLite projection — end to end diagram: a create lands in the generated table and reads back
    plik: tests/e2e/generated-projection.test.ts
    błąd: AssertionError: create diagram failed: expected undefined to be defined
    linia: tests/e2e/generated-projection.test.ts:129
  - generated SQLite projection — end to end [ac:ac-pole-z-flaga-contentbearing-nie-jest] a diagram reports its body’s size, never the body
    plik: tests/e2e/generated-projection.test.ts
    błąd: TypeError: Cannot read properties of undefined (reading 'slug')
    linia: tests/e2e/generated-projection.test.ts:146
  - generated SQLite projection — end to end [ac:ac-host-generuje-domyslna-operacje-wydaj] the content route hands the body over
    plik: tests/e2e/generated-projection.test.ts
    błąd: TypeError: Cannot read properties of undefined (reading 'slug')
    linia: tests/e2e/generated-projection.test.ts:155
  - generated SQLite projection — end to end a field that is not content-bearing is a 404 on that route, not a 200 with nothing
    plik: tests/e2e/generated-projection.test.ts
    błąd: TypeError: Cannot read properties of undefined (reading 'slug')
    linia: tests/e2e/generated-projection.test.ts:163
  - generated SQLite projection — end to end counts every active type without a missing table
    plik: tests/e2e/generated-projection.test.ts
    błąd: TypeError: actual value must be number or bigint, received "undefined"
    linia: tests/e2e/generated-projection.test.ts:195
  - generated SQLite projection — end to end reports every contributed type as ACTIVE, not merely loaded
    plik: tests/e2e/generated-projection.test.ts
    błąd: AssertionError: expected [ 'ac', 'code-snippet', …(8) ] to include 'diagram'
    linia: tests/e2e/generated-projection.test.ts:200
  - generic entity embed — a hidden type renders and opens an overlay dispatches the hidden type through the generic tags — no per-type tag survives as text
    plik: tests/e2e/generic-entity-embed.test.ts
    błąd: locator.waitFor: Timeout 10000ms exceeded.
    linia: tests/e2e/generic-entity-embed.test.ts:174
  - generic entity embed — a hidden type renders and opens an overlay [ac:ac-5-generycznych-node-w-m19-deleguje-re] delegates rows for a visible type, and refuses them for a hidden one
    plik: tests/e2e/generic-entity-embed.test.ts
    błąd: AssertionError: expected 'project\n/workspace/project\nLog in\n…' to contain 'has no list view'
    linia: tests/e2e/generic-entity-embed.test.ts:200
  - (błąd pliku / suite)
    plik: tests/e2e/plan-footer.test.ts
    błąd: 
    linia: ?
  - (błąd pliku / suite)
    plik: tests/e2e/title-and-select.test.ts
    błąd: 
    linia: ?
  razem czerwonych: 15 w 8 plikach
--- powtórki 3x w izolacji (unit):
  - src/plugin-types/tag-type.test.ts :: EntityRowProps requires a read-only tagLookup the slot passes on to EntityListRow
    próba 1: exit=0 Tests  1 passed | 5 skipped (6)
    próba 2: exit=0 Tests  1 passed | 5 skipped (6)
    próba 3: exit=0 Tests  1 passed | 5 skipped (6)
  - plugins/c4s-plugin-database-tables/test/live-type.test.ts :: is registered from the package manifest through the host registration point
    próba 1: exit=0 Tests  1 passed | 14 skipped (15)
    próba 2: exit=0 Tests  1 passed | 14 skipped (15)
    próba 3: exit=0 Tests  1 passed | 14 skipped (15)
  - src/server/implementations/implementation-loop.test.ts :: [ac:ac-odchylenie-ktore-petla-implementacji] a deviation already filed is not filed again after a resume of an interrupted unit commit, because its path is already in deviations
    próba 1: exit=1 Tests  1 failed | 33 skipped (34)
    próba 2: exit=1 Tests  1 failed | 33 skipped (34)
    próba 3: exit=1 Tests  1 failed | 33 skipped (34)
  - src/server/routes/chat.live-join.test.ts :: [ac:ac-live-join-replay-bufora-iteracji-popr] replays connected → turn_start → buffer → queue_updated before the first live event
    próba 1: exit=0 Tests  1 passed | 8 skipped (9)
    próba 2: exit=0 Tests  1 passed | 8 skipped (9)
    próba 3: exit=0 Tests  1 passed | 8 skipped (9)
  - tests/integration/api/endpoint-link-dto.test.ts :: [entity:unlink-dto] omitting statusCode removes every link for that dto and relation
    próba 1: exit=0 Tests  1 passed | 9 skipped (10)
    próba 2: exit=0 Tests  1 passed | 9 skipped (10)
    próba 3: exit=0 Tests  1 passed | 9 skipped (10)
--- e2e: porównanie plików z impl-2-1-97-suite (baseline 2.1.97)
tylko w 2.1.106 (nowe):
tests/e2e/ac-envelope.test.ts
tests/e2e/entity-version-history.test.ts
tests/e2e/envelope-entity-pages.test.ts
tylko w 2.1.97 (naprawione):
tests/e2e/caption-backtick.test.ts
tests/e2e/code-snippet.test.ts
tests/e2e/editor-brief-2-1-1.test.ts
tests/e2e/editor-l8-contexts.test.ts
tests/e2e/frontend-mockups-envelope.test.ts
tests/e2e/hoisted-entity-routes.test.ts
tests/e2e/keyed-collection-routes.test.ts
tests/e2e/module-dependency.test.ts
tests/e2e/rename-propagation.test.ts
tests/e2e/ui-view-mockup-document.test.ts
wspólne:
tests/e2e/artifact-threads-panel.test.ts
tests/e2e/generated-projection.test.ts
tests/e2e/generic-entity-embed.test.ts
tests/e2e/plan-footer.test.ts
tests/e2e/title-and-select.test.ts
logs=/Users/michael/Code/ctowiec/claude4spec-private/codebase/tools/env-runner/envs/impl-2-1-106-suite.verify/
(-1 = nie uruchomiono)
destroy=pominięty (środowisko zostawione do iteracji)
```

## Run 2 — iteration 2 (npm test only)
```
=== iteracja 2 ===
finished=2026-11-26 03:54:42
container=24e5be4133c4
mono_sha=ccc4bfc3d5e6793071adb7feab9f609e39f1a70c (impl/2-1-103-to-2-1-106)
odświeżenie=overlay git archive na /tmp/mono (bez destroy/npm ci/build; diff 9511c01ce..ccc4bfc3d: 1 plik testu + .c4s-impl) copy=0
--- test exit=1
Test Files  1 failed | 777 passed (778)
Tests  1 failed | 9418 passed (9419)
--- czerwone (unit):
  - M65 implementation loop — deviations and the brief flag [ac:ac-odchylenie-ktore-petla-implementacji] a deviation already filed is not filed again after a resume of an interrupted unit commit, because its path is already in deviations
    plik: src/server/implementations/implementation-loop.test.ts
    błąd: DomainError: implementation '2-1-102-to-2-1-103' is not waiting
    linia: src/server/implementations/implementation-loop.test.ts:284
  razem czerwonych: 1 w 1 plikach
--- powtórki 3x w izolacji (rerun exit=0):
  - src/server/implementations/implementation-loop.test.ts :: [ac:ac-odchylenie-ktore-petla-implementacji] a deviation already filed is not filed again after a resume of an interrupted unit commit, because its path is already in deviations
    próba 1: exit=1 Tests  1 failed | 33 skipped (34)
    próba 2: exit=1 Tests  1 failed | 33 skipped (34)
    próba 3: exit=1 Tests  1 failed | 33 skipped (34)
logs=/Users/michael/Code/ctowiec/claude4spec-private/codebase/tools/env-runner/envs/impl-2-1-106-suite.verify/iter2/
e2e=nieuruchamiane (zmienił się tylko 1 test unit; wynik e2e jak w iteracji 1)
destroy=pominięty (środowisko zostawione do iteracji)
```

## Run 3 — iteration 3 (npm test only)
```
=== iteracja 3 ===
finished=2026-11-26 04:03:23
container=24e5be4133c4
mono_sha=b2c5af92e4be230603d68f80b733e4ebb756921b (impl/2-1-103-to-2-1-106)
odświeżenie=overlay git archive na /tmp/mono (bez destroy/npm ci/build; diff ccc4bfc3d..b2c5af92e: implementation-loop.ts + implementation-loop.test.ts) copy=0
--- test exit=0
Test Files  778 passed (778)
Tests  9419 passed (9419)
--- czerwone (unit):
  razem czerwonych: 0 w 0 plikach
--- powtórki 3x w izolacji (rerun exit=0):
  (brak czerwonych do powtórzenia)
logs=/Users/michael/Code/ctowiec/claude4spec-private/codebase/tools/env-runner/envs/impl-2-1-106-suite.verify/iter3/
e2e=nieuruchamiane (zmiana tylko w implementation-loop.ts + test unit; wynik e2e jak w iteracji 1)
destroy=pominięty (środowisko zostawione do iteracji)
```
