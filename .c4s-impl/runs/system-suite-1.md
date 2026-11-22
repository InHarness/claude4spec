# impl-2-1-97-suite — env-runner reports

## Run 1 — impl/2-1-96-to-2-1-97@aa21744ad (npm test + npm run test:e2e)
```
finished=2026-11-22 13:00:39
container=e15f625351b9
app_url=http://localhost:3300	(kontener
mono_sha=aa21744adce9a6f7f50d04d2dac5e37fefdc2704
src_sha= (want aa44891db0a07bbdeb927e61b59809d35fc0e761)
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
Test Files  1 failed | 750 passed (751)
Tests  1 failed | 8987 passed (8988)
--- e2e exit=exit=1
Test Files  15 failed | 25 passed (40)
Tests  37 failed | 174 passed | 17 skipped (228)
--- czerwone (unit):
  - /releases Shadows tab (M17 releases-list, 2.1.46) [entity:releases-list] params: the route validates `tab` (list | compare | shadow) and `ref`, and hands them to the screen
    plik: src/client/components/ReleasesPage.shadows.render.test.ts
    błąd: AssertionError: expected 'import { useEffect, useMemo, useState…' to match /<ReleasesPage tab=\{tab\} shadowRef=…/>
    linia: src/client/components/ReleasesPage.shadows.render.test.ts:454
  razem czerwonych: 1 w 1 plikach
--- czerwone (e2e):
  - (błąd pliku / suite)
    plik: tests/e2e/artifact-threads-panel.test.ts
    błąd: 
    linia: ?
  - caption with backticks — chip, not code [ac:m20-caption-backtick-chip] renders both backtick-caption tags as cards, never as literal code
    plik: tests/e2e/caption-backtick.test.ts
    błąd: Error: expected +0 to be 2 // Object.is equality
    linia: tests/e2e/caption-backtick.test.ts:94
  - caption with backticks — chip, not code [ac:m19-caption-backtick-pair-resolved] find_references over REST counts both tags
    plik: tests/e2e/caption-backtick.test.ts
    błąd: AssertionError: expected 404 to be 200 // Object.is equality
    linia: tests/e2e/caption-backtick.test.ts:108
  - caption with backticks — chip, not code the sidebar counts aggregate answers and carries type names as keys
    plik: tests/e2e/caption-backtick.test.ts
    błąd: TypeError: actual value must be number or bigint, received "undefined"
    linia: tests/e2e/caption-backtick.test.ts:118
  - code-snippet — card, chip, overlay and broken state [ac:ac-dwie-wspierane-sciezki-osadzenia-kart] renders a block card and an inline chip from the generic tags
    plik: tests/e2e/code-snippet.test.ts
    błąd: Error: expected 0 to be greater than 0
    linia: tests/e2e/code-snippet.test.ts:171
  - code-snippet — card, chip, overlay and broken state [ac:ac-karta-snippetu-daje-podswietlanie-num] highlights, numbers the lines and offers a copy action, from palette tokens
    plik: tests/e2e/code-snippet.test.ts
    błąd: Error: expected 0 to be greater than 0
    linia: tests/e2e/code-snippet.test.ts:196
  - code-snippet — card, chip, overlay and broken state [ac:ac-snippet-ponad-prog-zwijania-renderuje] collapses a snippet over the threshold, and the overlay never does
    plik: tests/e2e/code-snippet.test.ts
    błąd: Error: STACK_TRACE_ERROR
    linia: tests/e2e/code-snippet.test.ts:239
  - code-snippet — card, chip, overlay and broken state [ac:ac-caption-jest-atrybutem-referencji-nie] gives one snippet two captions, and writes neither to the entity
    plik: tests/e2e/code-snippet.test.ts
    błąd: AssertionError: expected '' to contain 'E2E CAPTION ALPHA'
    linia: tests/e2e/code-snippet.test.ts:256
  - code-snippet — card, chip, overlay and broken state opens the fullscreen overlay from the card without navigating, and closes it on Escape
    plik: tests/e2e/code-snippet.test.ts
    błąd: locator.click: Timeout 30000ms exceeded.
    linia: tests/e2e/code-snippet.test.ts:270
  - code-snippet — card, chip, overlay and broken state keeps the read-only overlay read-only, whatever gesture lands on it
    plik: tests/e2e/code-snippet.test.ts
    błąd: locator.click: Timeout 30000ms exceeded.
    linia: tests/e2e/code-snippet.test.ts:331
  - code-snippet — card, chip, overlay and broken state [ac:ac-usuniecie-snippetu-daje-broken-card-i] shows a broken card and chip for a deleted snippet, leaving the page readable
    plik: tests/e2e/code-snippet.test.ts
    błąd: AssertionError: expected 0 to be greater than 0
    linia: tests/e2e/code-snippet.test.ts:360
  - code-snippet — card, chip, overlay and broken state [ac:ac-klik-na-broken-chipie-nie-otwiera-ful] a click on a broken chip opens nothing at all
    plik: tests/e2e/code-snippet.test.ts
    błąd: AssertionError: expected 0 to be greater than 0
    linia: tests/e2e/code-snippet.test.ts:385
  - editor — brief 2.1.1 [ac:m20-picker-element-typ-ukryty-dostepny] [ac:m20-picker-list-typ-bez-wiersza-niedostepny] /element offers spreadsheet, /list does not
    plik: tests/e2e/editor-brief-2-1-1.test.ts
    błąd: AssertionError: /element options: ac,database-table,diagram,dto,endpoint,ui-view: expected [ 'ac', 'database-table', …(4) ] to include 'spreadsheet'
    linia: tests/e2e/editor-brief-2-1-1.test.ts:110
  - editor L8 contexts [ac:ac-opis-encji-zawierajacy-naglowki-h2-h6] description: h2–h6, a list and a table pass through the blur-save
    plik: tests/e2e/editor-l8-contexts.test.ts
    błąd: AssertionError: expected '## Two z3zz5y8\n\n### Three\n\n#### F…' to match /\|\s*cell 1\s*\|\s*cell 2 z3zz5y8\s*\|/
    linia: tests/e2e/editor-l8-contexts.test.ts:399
  - c4s-plugin-frontend-mockups envelope [ac:ac-pilotowa-koperta-wbudowana-c4s-plugin-a] design-system list renders from the envelope bundle
    plik: tests/e2e/frontend-mockups-envelope.test.ts
    błąd: Error: expected 'demo-c4s\n/workspace/project\nLog in\…' to match /Design Systems/
    linia: tests/e2e/frontend-mockups-envelope.test.ts:79
  - c4s-plugin-frontend-mockups envelope [ac:ac-pilotowa-koperta-wbudowana-c4s-plugin-a] a ui-view detail offers its design-system relation
    plik: tests/e2e/frontend-mockups-envelope.test.ts
    błąd: AssertionError: POST /design-systems: expected 404 to be 201 // Object.is equality
    linia: tests/e2e/frontend-mockups-envelope.test.ts:189
  - generated SQLite projection — end to end design-system: a create lands in the generated table and reads back
    plik: tests/e2e/generated-projection.test.ts
    błąd: AssertionError: create design-system failed: expected undefined to be defined
    linia: tests/e2e/generated-projection.test.ts:129
  - generated SQLite projection — end to end [ac:ac-pole-z-flaga-contentbearing-nie-jest] a diagram reports its body’s size, never the body
    plik: tests/e2e/generated-projection.test.ts
    błąd: AssertionError: expected 'graph TD; A-->B;' to be undefined
    linia: tests/e2e/generated-projection.test.ts:147
  - generated SQLite projection — end to end [ac:ac-host-generuje-domyslna-operacje-wydaj] the content route hands the body over
    plik: tests/e2e/generated-projection.test.ts
    błąd: AssertionError: expected 404 to be 200 // Object.is equality
    linia: tests/e2e/generated-projection.test.ts:156
  - generated SQLite projection — end to end counts every active type without a missing table
    plik: tests/e2e/generated-projection.test.ts
    błąd: TypeError: actual value must be number or bigint, received "undefined"
    linia: tests/e2e/generated-projection.test.ts:195
  - generated SQLite projection — end to end reports every contributed type as ACTIVE, not merely loaded
    plik: tests/e2e/generated-projection.test.ts
    błąd: AssertionError: expected [ 'ac', 'database-table', …(4) ] to include 'design-system'
    linia: tests/e2e/generated-projection.test.ts:200
  - generated SQLite projection — end to end design-system: list and detail pages render real content
    plik: tests/e2e/generated-projection.test.ts
    błąd: TypeError: Cannot read properties of undefined (reading 'prefix')
    linia: tests/e2e/generated-projection.test.ts:205
  - generated SQLite projection — end to end produced no console errors and no responses >= 400
    plik: tests/e2e/generated-projection.test.ts
    błąd: AssertionError: expected [ Array(1) ] to deeply equal []
    linia: tests/e2e/generated-projection.test.ts:219
  - generic entity embed — a hidden type renders and opens an overlay round-trips a caption-less single_element without inventing an empty caption
    plik: tests/e2e/generic-entity-embed.test.ts
    błąd: AssertionError: expected '<!-- anchor: ty8bql06 -->\n\n# Round …' to contain 'Tail paragraph. touched'
    linia: tests/e2e/generic-entity-embed.test.ts:252
  - hoisted entity routes — list and detail pages still resolve serves the design-system list and detail from the module fragment
    plik: tests/e2e/hoisted-entity-routes.test.ts
    błąd: AssertionError: expected 'demo-c4s\n/workspace/project\nLog in\…' to contain 'E2E HOISTED ROUTE DS'
    linia: tests/e2e/hoisted-entity-routes.test.ts:136
  - hoisted entity routes — list and detail pages still resolve keeps all three types in the sidebar — a hoisted route does not move the tab
    plik: tests/e2e/hoisted-entity-routes.test.ts
    błąd: AssertionError: expected 'demo-c4s\n/workspace/project\nLog in\…' to contain 'Design Systems'
    linia: tests/e2e/hoisted-entity-routes.test.ts:149
  - hoisted entity routes — list and detail pages still resolve logged no console errors and no failed same-origin responses
    plik: tests/e2e/hoisted-entity-routes.test.ts
    błąd: AssertionError: expected [ …(2) ] to deeply equal []
    linia: tests/e2e/hoisted-entity-routes.test.ts:155
  - (błąd pliku / suite)
    plik: tests/e2e/keyed-collection-routes.test.ts
    błąd: 
    linia: ?
  - module-dependency — a hidden type that lists renders the tagged list as ROWS, not as the no-list-view block
    plik: tests/e2e/module-dependency.test.ts
    błąd: Error: expected 0 to be greater than 0
    linia: tests/e2e/module-dependency.test.ts:151
  - module-dependency — a hidden type that lists shows only OUTGOING edges — the reverse edge is tagged elsewhere
    plik: tests/e2e/module-dependency.test.ts
    błąd: AssertionError: expected 404 to be 200 // Object.is equality
    linia: tests/e2e/module-dependency.test.ts:180
  - module-dependency — a hidden type that lists derives the slug from the pair and the title from both parties
    plik: tests/e2e/module-dependency.test.ts
    błąd: AssertionError: expected 404 to be 200 // Object.is equality
    linia: tests/e2e/module-dependency.test.ts:189
  - module-dependency — a hidden type that lists opens the overlay from a row click, without navigating away
    plik: tests/e2e/module-dependency.test.ts
    błąd: locator.click: Timeout 30000ms exceeded.
    linia: tests/e2e/module-dependency.test.ts:203
  - module-dependency — a hidden type that lists renders a card and an inline chip, and marks a broken reference
    plik: tests/e2e/module-dependency.test.ts
    błąd: Error: expected 0 to be greater than 0
    linia: tests/e2e/module-dependency.test.ts:222
  - (błąd pliku / suite)
    plik: tests/e2e/plan-footer.test.ts
    błąd: 
    linia: ?
  - rename propagation — end to end [ac:ac-rename-sluga-encji-propaguje-sie-do-wszy] a design-system rename repoints ui-view.designSystemSlug
    plik: tests/e2e/rename-propagation.test.ts
    błąd: AssertionError: expected 404 to be less than 400
    linia: tests/e2e/rename-propagation.test.ts:80
  - 0.2.22 — title on screen, select on the wire [ac:ac-komponent-frontendu-renderujacy-encje] an embedded diagram renders a body no generic read carries
    plik: tests/e2e/title-and-select.test.ts
    błąd: AssertionError: expected 'graph TD;\n  Browser-->Route;\n  Rout…' to be undefined
    linia: tests/e2e/title-and-select.test.ts:177
  - ui-view mockup document renders the mockup as a real page, with the design system inlined
    plik: tests/e2e/ui-view-mockup-document.test.ts
    błąd: AssertionError: expected 'rgb(0, 0, 0)' to be 'rgb(37, 99, 235)' // Object.is equality
    linia: tests/e2e/ui-view-mockup-document.test.ts:140
  - ui-view mockup document switches DETAILS → PREVIEW → HISTORY from the topbar
    plik: tests/e2e/ui-view-mockup-document.test.ts
    błąd: AssertionError: expected [ …(2) ] to deeply equal []
    linia: tests/e2e/ui-view-mockup-document.test.ts:231
  - ui-view mockup document opens the preview tab directly by URL
    plik: tests/e2e/ui-view-mockup-document.test.ts
    błąd: AssertionError: expected [ …(2) ] to deeply equal []
    linia: tests/e2e/ui-view-mockup-document.test.ts:276
  - ui-view mockup document drives the frame from the variant box, and keeps the choice in the URL
    plik: tests/e2e/ui-view-mockup-document.test.ts
    błąd: Error: expected +0 to be 1 // Object.is equality
    linia: tests/e2e/ui-view-mockup-document.test.ts:367
  razem czerwonych: 40 w 15 plikach
--- powtórki 3x w izolacji (unit):
  - src/client/components/ReleasesPage.shadows.render.test.ts :: [entity:releases-list] params: the route validates `tab` (list | compare | shadow) and `ref`, and hands them to the screen
    próba 1: exit=1 Tests  1 failed | 15 skipped (16)
    próba 2: exit=1 Tests  1 failed | 15 skipped (16)
    próba 3: exit=1 Tests  1 failed | 15 skipped (16)
--- e2e: porównanie plików z impl-2-1-96-suite
tylko w 2.1.97 (nowe):
tylko w 2.1.96 (naprawione):
wspólne:
tests/e2e/artifact-threads-panel.test.ts
tests/e2e/caption-backtick.test.ts
tests/e2e/code-snippet.test.ts
tests/e2e/editor-brief-2-1-1.test.ts
tests/e2e/editor-l8-contexts.test.ts
tests/e2e/frontend-mockups-envelope.test.ts
tests/e2e/generated-projection.test.ts
tests/e2e/generic-entity-embed.test.ts
tests/e2e/hoisted-entity-routes.test.ts
tests/e2e/keyed-collection-routes.test.ts
tests/e2e/module-dependency.test.ts
tests/e2e/plan-footer.test.ts
tests/e2e/rename-propagation.test.ts
tests/e2e/title-and-select.test.ts
tests/e2e/ui-view-mockup-document.test.ts
logs=/Users/michael/Code/ctowiec/claude4spec-private/codebase/tools/env-runner/envs/impl-2-1-97-suite.verify/
(-1 = nie uruchomiono)
destroy=pominięty (środowisko zostawione do iteracji)
```

## Run 2 — impl/2-1-96-to-2-1-97@c0afc6c1e (npm test only; e2e unchanged — the fix touches one unit test)
```
finished=2026-11-22 13:36:44
container=e15f625351b9
mono_sha=c0afc6c1e7be22855db7fff5abab96c25a9901fe (impl/2-1-96-to-2-1-97)
odświeżenie=overlay git archive na /tmp/mono (bez destroy/npm ci/build; diff aa21744ad..c0afc6c1e: 1 plik testu) copy=0
--- test exit=0
Test Files  751 passed (751)
Tests  8988 passed (8988)
--- czerwone (unit):
  razem czerwonych: 0 w 0 plikach
--- powtórki 3x w izolacji (rerun exit=0):
  (brak czerwonych do powtórzenia)
logs=/Users/michael/Code/ctowiec/claude4spec-private/codebase/tools/env-runner/envs/impl-2-1-97-suite.verify/iter2/
e2e=nieuruchamiane (bez zmian vs DONE)
destroy=pominięty (środowisko zostawione do iteracji)
```
