# Scope of this run

- role: `implementer`
- state dir: `/Users/michael/Code/ctowiec/claude4spec-private/codebase/apps/claude4spec-app/.worktrees/2-1-88-to-2-1-89/codebase/apps/claude4spec-app/.c4s-impl`
- unit: `codebase-ui` (wave 8)
- goal: Pasek boczny projektu Codebase ma akordeon `Code` z drzewem katalogu kodu, bez sekcji ELEMENTS i bez linku OTHERS. Landing projektu bez `pages` otwiera ostatnio otwarty plik korzenia z fasadą. Podgląd kodu jest tylko do odczytu, pokazuje stan `binary` dla plików binarnych i ładuje plik przez endpoint plików kodu. Po przełączeniu gałęzi poza C4S drzewo i otwarty podgląd pokazują stan gałęzi docelowej bez przeładowania strony. Nic nie jest usuwane.
- recipe:
```json
{
 "pages": [
  {
   "key": "pages/modules/m50-app-shell.md",
   "change": "all"
  },
  {
   "key": "pages/modules/m50-app-shell.md",
   "context": {
    "offset": 1,
    "limit": 5,
    "anchors": [
     "2gxohenh",
     "bdmt5qsw",
     "pqxnmscd",
     "sn7eu7b8",
     "8h2a734u"
    ]
   }
  },
  {
   "key": "pages/modules/m50-app-shell.md",
   "context": {
    "offset": 9,
    "limit": 1,
    "anchors": [
     "l5editor"
    ]
   }
  },
  {
   "key": "pages/modules/m50-app-shell.md",
   "context": {
    "offset": 30,
    "limit": 2,
    "anchors": [
     "t11w5n3i",
     "0p15a2js"
    ]
   }
  },
  {
   "key": "pages/modules/m62-code-root.md",
   "change": {
    "offset": 12,
    "limit": 3,
    "anchors": [
     "o8822o99",
     "uyjyjg68",
     "ppy5esvs"
    ]
   }
  },
  {
   "key": "pages/modules/m62-code-root.md",
   "change": {
    "offset": 32,
    "limit": 1,
    "anchors": [
     "kerdl3xv"
    ]
   }
  },
  {
   "key": "pages/modules/m62-code-root.md",
   "context": {
    "offset": 1,
    "limit": 2,
    "anchors": [
     "w6hgtxu0",
     "perniqpr"
    ]
   }
  },
  {
   "key": "pages/modules/m02-pages.md",
   "context": {
    "offset": 8,
    "limit": 1,
    "anchors": [
     "4dcvgivu"
    ]
   }
  }
 ],
 "entities": [
  {
   "type": "endpoint",
   "slugs": [
    "get-api-code-files"
   ]
  },
  {
   "type": "dto",
   "slugs": [
    "code-file-response"
   ]
  },
  {
   "type": "ui-view",
   "slugs": [
    "code-viewer",
    "page-editor",
    "home-redirect-empty-state"
   ]
  },
  {
   "type": "spreadsheet",
   "slugs": [
    "moduly-feature",
    "warstwy"
   ]
  },
  {
   "type": "module-dependency",
   "slugs": [
    "m50-requires-m62",
    "m62-requires-m30"
   ]
  },
  {
   "type": "ac",
   "slugs": [
    "ac-pasek-boczny-projektu-codebase-ma-ako",
    "ac-pasek-boczny-projektu-codebase-nie-ma",
    "ac-pasek-boczny-projektu-codebase-nie-ma-2",
    "ac-landing-w-projekcie-bez-mozliwosci-pa",
    "ac-otwarcie-pliku-binarnego-korzenia-kod",
    "ac-podglad-kodu-nie-ma-zadnej-kontrolki",
    "ac-po-przelaczeniu-galezi-poza-c4s-drzew",
    "ac-po-przelaczeniu-galezi-poza-c4s-otwar"
   ]
  }
 ]
}
```
- jobs: []
- portion: `codebase-ui` — layers ['L4', 'L5', 'L7', 'L13', 'L19', 'L20']
- portion slugs: get-api-code-files, code-file-response, code-viewer, page-editor, home-redirect-empty-state, moduly-feature, warstwy, m50-requires-m62, m62-requires-m30, ac-pasek-boczny-projektu-codebase-ma-ako, ac-pasek-boczny-projektu-codebase-nie-ma, ac-pasek-boczny-projektu-codebase-nie-ma-2, ac-landing-w-projekcie-bez-mozliwosci-pa, ac-otwarcie-pliku-binarnego-korzenia-kod, ac-podglad-kodu-nie-ma-zadnej-kontrolki, ac-po-przelaczeniu-galezi-poza-c4s-drzew, ac-po-przelaczeniu-galezi-poza-c4s-otwar
- packet: `.c4s-impl/packets/codebase-ui.md` — assemble it first if absent
- only: [{"finding": "rev-0001"}] (empty = the whole portion)
- review findings: `.c4s-impl/review/codebase-ui.json`
