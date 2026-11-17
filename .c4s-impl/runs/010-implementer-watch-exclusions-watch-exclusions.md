# Scope of this run

- role: `implementer`
- state dir: `/Users/michael/Code/ctowiec/claude4spec-private/codebase/apps/claude4spec-app/.worktrees/2-1-88-to-2-1-89/codebase/apps/claude4spec-app/.c4s-impl`
- unit: `watch-exclusions` (wave 1)
- goal: Obserwacja plików respektuje wykluczenia mountu. Katalog wykluczony nie zajmuje zasobu obserwacji systemu i nie daje zdarzeń, a wykluczenia mogą pochodzić z `.gitignore` korzenia. Nic nie jest usuwane.
- recipe:
```json
{
 "pages": [
  {
   "key": "pages/modules/m40-file-watch-runtime.md",
   "change": "all"
  },
  {
   "key": "pages/modules/m40-file-watch-runtime.md",
   "context": {
    "offset": 1,
    "limit": 2,
    "anchors": [
     "21j8a8rx",
     "lezr5lgy"
    ]
   }
  },
  {
   "key": "pages/modules/m40-file-watch-runtime.md",
   "context": {
    "offset": 6,
    "limit": 4,
    "anchors": [
     "t4euqrks",
     "vfyffo9a",
     "q2hagghy",
     "tuy3l3eu"
    ]
   }
  },
  {
   "key": "pages/modules/m40-file-watch-runtime.md",
   "context": {
    "offset": 21,
    "limit": 1,
    "anchors": [
     "ab9r853x"
    ]
   }
  }
 ],
 "entities": [
  {
   "type": "ac",
   "slugs": [
    "ac-katalog-wykluczony-z-mountu-nie-zajmu",
    "ac-zmiana-pliku-w-katalogu-wykluczonym-z"
   ]
  }
 ]
}
```
- jobs: []
- portion: `watch-exclusions` — layers ['L7', 'L13']
- portion slugs: ac-katalog-wykluczony-z-mountu-nie-zajmu, ac-zmiana-pliku-w-katalogu-wykluczonym-z
- packet: `.c4s-impl/packets/watch-exclusions.md` — assemble it first if absent
- only: [] (empty = the whole portion)
