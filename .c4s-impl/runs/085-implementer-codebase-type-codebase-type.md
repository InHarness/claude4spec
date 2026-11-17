# Scope of this run

- role: `implementer`
- state dir: `/Users/michael/Code/ctowiec/claude4spec-private/codebase/apps/claude4spec-app/.worktrees/2-1-88-to-2-1-89/codebase/apps/claude4spec-app/.c4s-impl`
- unit: `codebase-type` (wave 7)
- goal: Rejestr typów dostaje typ `codebase` (bez `pages`, bez zawartości startowej), na liście bezpośrednio za typem `skill`. Strona tworzenia projektu go oferuje, a aktywacja nie zapisuje strony startowej. Rejestr kontekstów takiego projektu ma jedną wartość, `code_reader`, i ją dostaje każdy wątek założony bez typu kontekstu. Prompt niesie opis typu Codebase w `<project_type>`. Indeks modułów zyskuje M61 i M62. Nic nie jest usuwane.
- recipe:
```json
{
 "pages": [
  {
   "key": "pages/modules/m61-project-type-codebase.md",
   "change": "all"
  },
  {
   "key": "pages/SKILL.md",
   "change": {
    "offset": 0,
    "limit": 1,
    "anchors": [
     "45yst8co"
    ]
   }
  },
  {
   "key": "pages/SKILL.md",
   "context": {
    "offset": 12,
    "limit": 2,
    "anchors": [
     "45yst8co",
     "oq23nb0j"
    ]
   }
  }
 ],
 "entities": [
  {
   "type": "code-snippet",
   "slugs": [
    "opis-typu-codebase-do-promptu"
   ]
  },
  {
   "type": "ui-view",
   "slugs": [
    "create-project-page"
   ]
  },
  {
   "type": "module-dependency",
   "slugs": [
    "m61-requires-m62"
   ]
  },
  {
   "type": "ac",
   "slugs": [
    "ac-typ-codebase-stoi-na-liscie-typow-pro",
    "ac-aktywacja-projektu-typu-codebase-nie",
    "ac-rejestr-projektu-typu-codebase-ma-dok",
    "ac-watek-zalozony-bez-wskazania-typu-kon",
    "ac-blok-project-type-w-prompcie-projektu"
   ]
  }
 ]
}
```
- jobs: []
- portion: `codebase-type` — layers ['L19', 'L20']
- portion slugs: opis-typu-codebase-do-promptu, create-project-page, m61-requires-m62, moduly-feature, ac-typ-codebase-stoi-na-liscie-typow-pro, ac-aktywacja-projektu-typu-codebase-nie, ac-rejestr-projektu-typu-codebase-ma-dok, ac-watek-zalozony-bez-wskazania-typu-kon, ac-blok-project-type-w-prompcie-projektu
- packet: `.c4s-impl/packets/codebase-type.md` — assemble it first if absent
- only: [{"finding": "rev-0001"}] (empty = the whole portion)
- review findings: `.c4s-impl/review/codebase-type.json`
