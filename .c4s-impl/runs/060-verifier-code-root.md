# Scope of this run

- role: `verifier`
- state dir: `/Users/michael/Code/ctowiec/claude4spec-private/codebase/apps/claude4spec-app/.worktrees/2-1-88-to-2-1-89/codebase/apps/claude4spec-app/.c4s-impl`
- unit: `code-root` (wave 4)
- goal: Pojawia się moduł korzenia kodu z serwerem `code-tools`: osiem operacji tylko do odczytu (drzewo, plik, wyszukiwanie, refy, commity, commit, diff, blame) nad katalogiem kodu. Operacje pilnują granic korzenia (`..`, symlinki, ścieżki wykluczone), czytają plik z innego refa bez ruszania drzewa roboczego i stronicują długie pliki. Działają też bez repozytorium, a wtedy odmawiają tylko operacji historii. Drzewo pomija `node_modules`, ścieżki z `.gitignore` i zagnieżdżone `.claude4spec`, pokazuje `.github` i przelicza się po zmianie `.gitignore`. Nic nie jest usuwane.
- recipe:
```json
{
 "pages": [
  {
   "key": "pages/modules/m62-code-root.md",
   "change": {
    "offset": 0,
    "limit": 6,
    "anchors": [
     "qz0la92c",
     "w6hgtxu0",
     "perniqpr",
     "n6p5vxcx",
     "bo0doz5l",
     "56jbdmmg"
    ]
   }
  },
  {
   "key": "pages/modules/m62-code-root.md",
   "change": {
    "offset": 8,
    "limit": 4,
    "anchors": [
     "hi30kf0r",
     "k5oiyjgd",
     "yb90lftd",
     "m62l3ops"
    ]
   }
  },
  {
   "key": "pages/modules/m62-code-root.md",
   "change": {
    "offset": 15,
    "limit": 3,
    "anchors": [
     "bl4nyc3v",
     "tu2ab39p",
     "axrou8bs"
    ]
   }
  },
  {
   "key": "pages/modules/m62-code-root.md",
   "change": {
    "offset": 20,
    "limit": 2,
    "anchors": [
     "dntcorie",
     "5mcfclob"
    ]
   }
  },
  {
   "key": "pages/modules/m62-code-root.md",
   "change": {
    "offset": 26,
    "limit": 6,
    "anchors": [
     "nkofx20w",
     "j7nknjc9",
     "7ll5juzi",
     "61fgtw04",
     "1giw9mje",
     "dz0n7aoi"
    ]
   }
  },
  {
   "key": "pages/modules/m43-spec-operations-core.md",
   "change": "all"
  },
  {
   "key": "pages/modules/m43-spec-operations-core.md",
   "context": {
    "offset": 1,
    "limit": 2,
    "anchors": [
     "zpvxirvp",
     "gkugsry5"
    ]
   }
  },
  {
   "key": "pages/modules/m43-spec-operations-core.md",
   "context": {
    "offset": 4,
    "limit": 6,
    "anchors": [
     "l3admit0",
     "rddb796n",
     "hueys3ol",
     "7i59cujv",
     "zau5ksd1",
     "qjs6xw1o"
    ]
   }
  },
  {
   "key": "pages/modules/m43-spec-operations-core.md",
   "context": {
    "offset": 25,
    "limit": 1,
    "anchors": [
     "k0ddfllq"
    ]
   }
  },
  {
   "key": "pages/modules/m43-spec-operations-core.md",
   "context": {
    "offset": 31,
    "limit": 2,
    "anchors": [
     "l3route0",
     "p3th8bt4"
    ]
   }
  }
 ],
 "entities": [
  {
   "type": "spec-operation",
   "slugs": [
    "list-code-tree",
    "get-code-file",
    "search-code",
    "list-code-refs",
    "list-code-commits",
    "get-code-commit",
    "get-code-diff",
    "get-code-blame"
   ]
  },
  {
   "type": "mcp-tool",
   "slugs": [
    "code-tools-list-code-tree",
    "code-tools-get-code-file",
    "code-tools-search-code",
    "code-tools-list-code-refs",
    "code-tools-list-code-commits",
    "code-tools-get-code-commit",
    "code-tools-get-code-diff",
    "code-tools-get-code-blame"
   ]
  },
  {
   "type": "module-dependency",
   "slugs": [
    "m62-requires-m02",
    "m62-requires-m28",
    "m62-requires-m43"
   ]
  },
  {
   "type": "ac",
   "slugs": [
    "ac-get-code-file-dla-pliku-dluzszego-niz",
    "ac-get-code-file-dla-sciezki-wykluczonej",
    "ac-get-code-file-dla-symlinku-prowadzace",
    "ac-get-code-file-ze-sciezka-zawierajaca",
    "ac-get-code-file-z-nieznanym-ref-odmawia",
    "ac-get-code-file-z-ref-innej-galezi-zwra",
    "ac-get-code-file-z-ref-nie-zmienia-drzew",
    "ac-w-katalogu-kodu-bez-repozytorium-git",
    "ac-w-katalogu-kodu-bez-repozytorium-git-2",
    "ac-katalog-claude4spec-lezacy-w-podkatal",
    "ac-drzewo-korzenia-kodu-nie-pokazuje-kat",
    "ac-drzewo-korzenia-kodu-nie-pokazuje-sci",
    "ac-drzewo-korzenia-kodu-pokazuje-katalog",
    "ac-po-dopisaniu-wzorca-do-gitignore-pasu",
    "ac-zmiana-pliku-gitignore-korzenia-ktore"
   ]
  }
 ]
}
```
- jobs: []
- scope: **unit** — the whole unit; all its portions are implemented. Packets for each portion: `.c4s-impl/packets/code-root.md`
- portions: [{"name": "code-root", "slugs": ["list-code-tree", "get-code-file", "search-code", "list-code-refs", "list-code-commits", "get-code-commit", "get-code-diff", "get-code-blame", "code-tools-list-code-tree", "code-tools-get-code-file", "code-tools-search-code", "code-tools-list-code-refs", "code-tools-list-code-commits", "code-tools-get-code-commit", "code-tools-get-code-diff", "code-tools-get-code-blame", "m62-requires-m02", "m62-requires-m28", "m62-requires-m43", "ac-get-code-file-dla-pliku-dluzszego-niz", "ac-get-code-file-dla-sciezki-wykluczonej", "ac-get-code-file-dla-symlinku-prowadzace", "ac-get-code-file-ze-sciezka-zawierajaca", "ac-get-code-file-z-nieznanym-ref-odmawia", "ac-get-code-file-z-ref-innej-galezi-zwra", "ac-get-code-file-z-ref-nie-zmienia-drzew", "ac-w-katalogu-kodu-bez-repozytorium-git", "ac-w-katalogu-kodu-bez-repozytorium-git-2", "ac-katalog-claude4spec-lezacy-w-podkatal", "ac-drzewo-korzenia-kodu-nie-pokazuje-kat", "ac-drzewo-korzenia-kodu-nie-pokazuje-sci", "ac-drzewo-korzenia-kodu-pokazuje-katalog", "ac-po-dopisaniu-wzorca-do-gitignore-pasu", "ac-zmiana-pliku-gitignore-korzenia-ktore"], "layers": ["L3", "L13", "L19"]}]
