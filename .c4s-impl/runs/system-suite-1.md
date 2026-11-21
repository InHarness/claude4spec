# impl-2-1-96-suite: wyniki testów

`npm test` ma 2 czerwone testy, ale przy trzykrotnym powtórzeniu oba przechodzą. `npm run test:e2e` ma 37 czerwonych testów i dokładnie ten sam zestaw co impl-2-1-95-suite-r2 (te same 15 plików). Między 2.1.95 a 2.1.96 nie pojawiła się więc żadna nowa czerwień.

- **Kod:** apka `local`, z `impl/2-1-95-to-2-1-96@b1449da35`, katalog `codebase/apps/claude4spec-app`. Kopia źródeł jest w `envs/impl-2-1-96-suite.src` (commit `0267f0dd8`).
- **Ustawienia:** API wyłączone, dane `seed:seeds/demo-c4s/project`, bez globalnej tożsamości gita.
- **Kroki:** create, up, health, npm ci, build i typecheck przeszły (exit 0).
- **Środowisko:** działa i zostało do iteracji. Apka jest pod `http://localhost:3300` (w kontenerze `:3000`), kontener `aa85b1453e3e`, sieć `c4s-env-impl-2-1-96-suite`.

## `npm test`: exit 1

- **Test Files:** 2 failed, 746 passed (748)
- **Tests:** 2 failed, 8933 passed (8935), 0 skipped

1. **`src/server/routes/agent-env-auth.test.ts`**
   Test: `M05 — the turn authenticates from the server process env when no key is saved > a key saved in settings takes precedence over ANTHROPIC_API_KEY in the server env`
   ```
   Error: ENOTEMPTY: directory not empty, rmdir '/tmp/c4s-env-auth-Qfcq4f/claude-config'
    ❯ src/server/routes/agent-env-auth.test.ts:127:8
       127|     fs.rmSync(dir, { recursive: true, force: true });   // hook sprzątający
   ```
2. **`src/server/services/page-write.test.ts`**
   Test: `differential writes — textEdits > [ac:ac-update-page-z-textedits-podmienia-wys] substitutes over the FULL file — frontmatter and the preamble before the first heading included`
   ```
   AssertionError: expected 5 to be 4 // Object.is equality
   - Expected 4  + Received 5
    ❯ src/server/services/page-write.test.ts:2820:30
       2819|     // Frontmatter (1) + preamble (1) + two section bodies (2).
       2820|     expect(res.replacements).toBe(4);
   ```

## Sprawdzenie, czy to flaky

W tym samym kontenerze puściłem 3 razy po kolei `npx vitest run src/server/routes/agent-env-auth.test.ts src/server/services/page-write.test.ts`:

| Próba | exit | Test Files | Tests |
| --- | --- | --- | --- |
| 1 | 0 | 2 passed | 150 passed |
| 2 | 0 | 2 passed | 150 passed |
| 3 | 0 | 2 passed | 150 passed |

W izolacji oba testy przechodzą, a czerwień pojawia się tylko w pełnym przebiegu. Pasuje to do wyścigu albo zależności od kolejności testów.

## `npm run test:e2e`: exit 1

Kodu wyjścia nie widziałem bezpośrednio. Proces na hoście, który zbierał wyjście, zginął razem z poprzednią sesją, ale vitest w kontenerze dokończył przebieg. Exit 1 wynika z raportu JSON (`success: false`).

- **Test Files:** 15 failed, 25 passed (40)
- **Tests:** 37 failed, 174 passed, 17 skipped (228)

Ścieżki są względem `tests/e2e/`. Każda pozycja to nazwa testu, pierwsza linia błędu i linia w pliku testu.

**`artifact-threads-panel.test.ts`**: błąd suite w `beforeAll`, 8 testów pominiętych.
- `Error: environment has no plan to exercise — seed one first`, :48 (wywołane z :62)

**`caption-backtick.test.ts`**
- `renders both backtick-caption tags as cards, never as literal code`: `expected +0 to be 2`, :94
- `find_references over REST counts both tags`: `expected 404 to be 200`, :108
- `the sidebar counts aggregate answers and carries type names as keys`: `TypeError: actual value must be number or bigint, received "undefined"`, :118

**`code-snippet.test.ts`**
- `renders a block card and an inline chip from the generic tags`: `expected 0 to be greater than 0`, :171
- `highlights, numbers the lines and offers a copy action, from palette tokens`: `expected 0 to be greater than 0`, :196
- `collapses a snippet over the threshold, and the overlay never does`: `Error: STACK_TRACE_ERROR`, :239
- `gives one snippet two captions, and writes neither to the entity`: `expected '' to contain 'E2E CAPTION ALPHA'`, :256
- `opens the fullscreen overlay from the card without navigating, and closes it on Escape`: `locator.click: Timeout 30000ms` przy `[data-slug="e2e-manifest-shape"] button[aria-label="Open fullscreen"]`, :270
- `keeps the read-only overlay read-only, whatever gesture lands on it`: ten sam timeout, :331
- `shows a broken card and chip for a deleted snippet, leaving the page readable`: `expected 0 to be greater than 0`, :360
- `a click on a broken chip opens nothing at all`: `expected 0 to be greater than 0`, :385

**`editor-brief-2-1-1.test.ts`**
- `/element offers spreadsheet, /list does not`: `/element options: ac,database-table,diagram,dto,endpoint,ui-view: expected [...] to include 'spreadsheet'`, :110

**`editor-l8-contexts.test.ts`**
- `description: h2–h6, a list and a table pass through the blur-save`: `expected '## Two zj9ph8b…' to match /\|\s*cell 1\s*\|\s*cell 2 zj9ph8b\s*\|/`, :399

**`frontend-mockups-envelope.test.ts`**
- `design-system list renders from the envelope bundle`: `expected 'demo-c4s\n/workspace/project\nLog in…' to match /Design Systems/`, :79
- `a ui-view detail offers its design-system relation`: `POST /design-systems: expected 404 to be 201`, :189

**`generated-projection.test.ts`**
- `design-system: a create lands in the generated table and reads back`: `create design-system failed: expected undefined to be defined`, :129
- `a diagram reports its body's size, never the body`: `expected 'graph TD; A-->B;' to be undefined`, :147
- `the content route hands the body over`: `expected 404 to be 200`, :156
- `counts every active type without a missing table`: `TypeError: actual value must be number or bigint, received "undefined"`, :195
- `reports every contributed type as ACTIVE, not merely loaded`: `expected [ 'ac', 'database-table', …(4) ] to include 'design-system'`, :200
- `design-system: list and detail pages render real content`: `TypeError: Cannot read properties of undefined (reading 'prefix')`, :205
- `produced no console errors and no responses >= 400`: `expected [ Array(1) ] to deeply equal []`, :219

**`generic-entity-embed.test.ts`**
- `round-trips a caption-less single_element without inventing an empty caption`: `expected '<!-- anchor: c3lkl78z -->…' to contain 'Tail paragraph. touched'`, :252

**`hoisted-entity-routes.test.ts`**
- `serves the design-system list and detail from the module fragment`: `expected 'demo-c4s…' to contain 'E2E HOISTED ROUTE DS'`, :136
- `keeps all three types in the sidebar — a hoisted route does not move the tab`: `expected 'demo-c4s…' to contain 'Design Systems'`, :149
- `logged no console errors and no failed same-origin responses`: `expected [ …(2) ] to deeply equal []`, :155

**`keyed-collection-routes.test.ts`**: błąd suite w `beforeAll`; 6 testów przeszło, 5 pominiętych.
- `AssertionError: expected [ 200, 201 ] to include 404`, :154 (`expect([200, 201]).toContain(created.status)` przy tworzeniu siatki)

**`module-dependency.test.ts`**
- `renders the tagged list as ROWS, not as the no-list-view block`: `expected 0 to be greater than 0`, :151
- `shows only OUTGOING edges — the reverse edge is tagged elsewhere`: `expected 404 to be 200`, :180
- `derives the slug from the pair and the title from both parties`: `expected 404 to be 200`, :189
- `opens the overlay from a row click, without navigating away`: `locator.click: Timeout 30000ms` przy `[data-testid="module-dependency-row"]`, :203
- `renders a card and an inline chip, and marks a broken reference`: `expected 0 to be greater than 0`, :222

**`plan-footer.test.ts`**: błąd suite w `beforeAll`, 4 testy pominięte.
- `Error: no plan with a non-empty body in this environment (0 listed) — seed one first`, :61 (wywołane z :74)

**`rename-propagation.test.ts`**
- `a design-system rename repoints ui-view.designSystemSlug`: `expected 404 to be less than 400`, :80

**`title-and-select.test.ts`**
- `an embedded diagram renders a body no generic read carries`: `expected 'graph TD;\n  Browser-->Route;…' to be undefined`, :177

**`ui-view-mockup-document.test.ts`**
- `renders the mockup as a real page, with the design system inlined`: `expected 'rgb(0, 0, 0)' to be 'rgb(37, 99, 235)'`, :140
- `switches DETAILS → PREVIEW → HISTORY from the topbar`: `expected [ …(2) ] to deeply equal []`, :231
- `opens the preview tab directly by URL`: `expected [ …(2) ] to deeply equal []`, :276
- `drives the frame from the variant box, and keeps the choice in the URL`: `expected +0 to be 1`, :367

Treść trzech błędów suite (artifact-threads-panel, keyed-collection-routes, plan-footer) pochodzi z osobnego przebiegu tylko tych 3 plików. Raport JSON zostawił ją pustą. Ten przebieg dał 3 failed suites oraz 6 passed i 17 skipped testów.

Większość czerwonych testów e2e szuka typów encji, których to środowisko nie ma (`design-system`, `spreadsheet`, `code-snippet`, `module-dependency`), albo planów, których nie ma w seedzie. Środowisko jest postawione bez pluginów, tak jak r2.

## Iteracja i sprzątanie

- **Logi:** `codebase/tools/env-runner/envs/impl-2-1-96-suite.verify/`. Są tam `test.log`, `unit.json`, `e2e.json`, `e2e.log` (urwany o 12:26), `flaky-{1,2,3}.log` i `e2e-suite-errors.log`. Podsumowanie jest w `impl-2-1-96-suite.DONE`, które uzupełniłem ręcznie, bo skrypt nie dobiegł do końca.
- **Kolejne testy w kontenerze:** `docker exec -u 1000 -e HOME=/tmp/home -w /tmp/mono/codebase/apps/claude4spec-app aa85b1453e3e sh -c '<komenda>'`.
- **Po pushu na ten branch:** trzeba od nowa zrobić `.src` z nowego sha, potem `envr destroy impl-2-1-96-suite` i `envr create impl-2-1-96-suite -f envs/impl-2-1-96-suite.manifest.yml`.
- **Sprzątanie na koniec:** `envr destroy impl-2-1-96-suite`.
- **threadId:** nie mam go w tej turze. Kontynuuj w tym samym wątku `c4s agent`.

Konektory claude.ai Atlassian Rovo i Google Drive wymagają autoryzacji w ustawieniach konektorów claude.ai. Do tego zadania nie były potrzebne.