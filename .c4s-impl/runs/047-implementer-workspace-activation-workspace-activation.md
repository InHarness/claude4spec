# Scope of this run

- role: `implementer`
- state dir: `/Users/michael/Code/ctowiec/claude4spec-private/codebase/apps/claude4spec-app/.worktrees/2-1-88-to-2-1-89/codebase/apps/claude4spec-app/.c4s-impl`
- unit: `workspace-activation` (wave 3)
- goal: Rejestr workspace'u odrzuca projekt zagnieżdżony w katalogu innego projektu albo taki, który katalog innego projektu zawiera, także przy aktywacji wpisu dodanego ręcznie. Projekt bez pliku konfiguracyjnego, np. na gałęzi bez tego pliku, dostaje przy aktywacji typ z kopii w rekordzie rejestru zamiast typu domyślnego. Walidacja korzeni i model projektu uwzględniają nowe rodzaje korzeni. Nic nie jest usuwane.
- recipe:
```json
{
 "pages": [
  {
   "key": "pages/modules/m01-project.md",
   "change": {
    "offset": 0,
    "limit": 7,
    "anchors": [
     "7yzhxgmw",
     "dklcl4nf",
     "cfg0gitw",
     "dsh8ezbz",
     "kt5gesnm",
     "m26psec",
     "m01rootsval"
    ]
   }
  },
  {
   "key": "pages/modules/m01-project.md",
   "context": {
    "offset": 1,
    "limit": 4,
    "anchors": [
     "85hp4f2v",
     "cri3lyli",
     "cjx6s5bd",
     "7yzhxgmw"
    ]
   }
  },
  {
   "key": "pages/modules/m01-project.md",
   "context": {
    "offset": 14,
    "limit": 2,
    "anchors": [
     "dsh8ezbz",
     "qi8w2tmj"
    ]
   }
  },
  {
   "key": "pages/modules/m01-project.md",
   "context": {
    "offset": 30,
    "limit": 2,
    "anchors": [
     "m01l13rt",
     "m01rootsval"
    ]
   }
  },
  {
   "key": "pages/modules/m31-workspace.md",
   "change": "all"
  },
  {
   "key": "pages/modules/m31-workspace.md",
   "context": {
    "offset": 1,
    "limit": 2,
    "anchors": [
     "m31purp01",
     "m31deps01"
    ]
   }
  },
  {
   "key": "pages/modules/m31-workspace.md",
   "context": {
    "offset": 11,
    "limit": 1,
    "anchors": [
     "4y64rsxf"
    ]
   }
  },
  {
   "key": "pages/modules/m31-workspace.md",
   "context": {
    "offset": 20,
    "limit": 2,
    "anchors": [
     "zovs1ohc",
     "bzgfftsf"
    ]
   }
  },
  {
   "key": "pages/modules/m31-workspace.md",
   "context": {
    "offset": 33,
    "limit": 1,
    "anchors": [
     "m31boot01"
    ]
   }
  },
  {
   "key": "pages/modules/m31-workspace.md",
   "context": {
    "offset": 38,
    "limit": 2,
    "anchors": [
     "ssn335r8",
     "m31ctx001"
    ]
   }
  }
 ],
 "entities": [
  {
   "type": "endpoint",
   "slugs": [
    "post-api-workspace-projects"
   ]
  },
  {
   "type": "module-dependency",
   "slugs": [
    "m01-requires-m31"
   ]
  },
  {
   "type": "ac",
   "slugs": [
    "ac-aktywacja-projektu-wpisanego-recznie",
    "ac-rejestracja-katalogu-ktory-zawiera-ka",
    "ac-rejestracja-katalogu-lezacego-wewnatr",
    "ac-projekt-zarejestrowany-ktory-nie-ma-c"
   ]
  }
 ]
}
```
- jobs: []
- portion: `workspace-activation` — layers ['L10', 'L13']
- portion slugs: post-api-workspace-projects, m01-requires-m31, ac-aktywacja-projektu-wpisanego-recznie, ac-rejestracja-katalogu-ktory-zawiera-ka, ac-rejestracja-katalogu-lezacego-wewnatr, ac-projekt-zarejestrowany-ktory-nie-ma-c
- packet: `.c4s-impl/packets/workspace-activation.md` — assemble it first if absent
- only: [{"finding": "rev-0001"}, {"finding": "rev-0002"}] (empty = the whole portion)
- review findings: `.c4s-impl/review/workspace-activation.json`
