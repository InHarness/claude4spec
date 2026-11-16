# Scope of this run

- role: `verifier`
- state dir: `/Users/michael/Code/ctowiec/claude4spec-private/codebase/apps/claude4spec-app/.worktrees/2-1-88-to-2-1-89/codebase/apps/claude4spec-app/.c4s-impl`
- unit: `root-kinds` (wave 1)
- goal: Rejestr korzeni rozróżnia rodzaje po źródle katalogu i po tym, czy wolno do nich pisać. Zapis do korzenia rodzaju tylko do odczytu zostaje odrzucony, a plik się nie zmienia. Świeży bootstrap tworzy stałe katalogi korzeni ze źródłem w kodzie, z wyjątkiem korzenia, którego katalogiem jest katalog projektu. Pojawia się deklaracja rodzaju `sources`, a drzewo stron oznacza wpisy tekstowe jako pliki kodu. Nic nie jest usuwane.
- recipe:
```json
{
 "pages": [
  {
   "key": "pages/modules/m02-pages.md",
   "change": {
    "offset": 2,
    "limit": 1,
    "anchors": [
     "e16qvg1n"
    ]
   }
  },
  {
   "key": "pages/modules/m02-pages.md",
   "change": {
    "offset": 4,
    "limit": 4,
    "anchors": [
     "m02l13001",
     "fjkog8wx",
     "l13model0",
     "m02multidir"
    ]
   }
  },
  {
   "key": "pages/modules/m02-pages.md",
   "context": {
    "offset": 1,
    "limit": 3,
    "anchors": [
     "487vmesk",
     "lzt9r2fu",
     "6o9jy3sm"
    ]
   }
  },
  {
   "key": "pages/modules/m02-pages.md",
   "context": {
    "offset": 41,
    "limit": 4,
    "anchors": [
     "m02l13001",
     "fjkog8wx",
     "l13model0",
     "m02multidir"
    ]
   }
  },
  {
   "key": "pages/modules/m62-code-root.md",
   "change": {
    "offset": 18,
    "limit": 2,
    "anchors": [
     "m62l13rt",
     "fxwttx2v"
    ]
   }
  },
  {
   "key": "pages/modules/m10-plans.md",
   "change": {
    "offset": 2,
    "limit": 1,
    "anchors": [
     "q1txzrf0"
    ]
   }
  },
  {
   "key": "pages/modules/m17-snapshots-releases/m17-snapshots-releases.md",
   "change": {
    "offset": 0,
    "limit": 1,
    "anchors": [
     "1dufnk2n"
    ]
   }
  },
  {
   "key": "pages/modules/m21-briefs.md",
   "change": {
    "offset": 0,
    "limit": 1,
    "anchors": [
     "bcpvtk7p"
    ]
   }
  },
  {
   "key": "pages/modules/m23-patches.md",
   "change": "all"
  },
  {
   "key": "pages/modules/m29-entity-store.md",
   "change": "all"
  },
  {
   "key": "pages/modules/m52-spec-skills.md",
   "change": {
    "offset": 0,
    "limit": 1,
    "anchors": [
     "i5frb6it"
    ]
   }
  }
 ],
 "entities": [
  {
   "type": "code-snippet",
   "slugs": [
    "page-root-runtime-construction"
   ]
  },
  {
   "type": "dto",
   "slugs": [
    "page-node"
   ]
  },
  {
   "type": "spec-operation",
   "slugs": [
    "create-page",
    "update-page",
    "move-page",
    "delete-page"
   ]
  },
  {
   "type": "module-dependency",
   "slugs": [
    "m02-requires-m62"
   ]
  },
  {
   "type": "ac",
   "slugs": [
    "ac-zapis-do-korzenia-rodzaju-z-flaga-zap",
    "ac-swiezy-bootstrap-tworzy-katalogi-wszy",
    "ac-wezel-drzewa-dla-wpisu-mapy-w-formaci"
   ]
  }
 ]
}
```
- jobs: []
- scope: **unit** — the whole unit; all its portions are implemented. Packets for each portion: `.c4s-impl/packets/root-kinds.md`
- portions: [{"name": "root-kinds", "slugs": ["page-root-runtime-construction", "page-node", "create-page", "update-page", "move-page", "delete-page", "m02-requires-m62", "ac-zapis-do-korzenia-rodzaju-z-flaga-zap", "ac-swiezy-bootstrap-tworzy-katalogi-wszy", "ac-wezel-drzewa-dla-wpisu-mapy-w-formaci"], "layers": ["L13"]}]
