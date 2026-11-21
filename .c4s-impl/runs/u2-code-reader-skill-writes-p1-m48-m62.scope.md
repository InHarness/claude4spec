# Scope

- unit: `u2-code-reader-skill-writes`
- mode: build
- portion: `u2-code-reader-skill-writes/p1-m48-m62` — layers ['M48', 'M52', 'M62'], criteria group —
- portion slugs: opis-typu-codebase-do-promptu, szablon-interaction-context-code-reader, ac-w-turze-code-reader-poza-tura-peera-n, ac-w-turze-peera-projektu-codebase-narze, ac-blok-available-skills-w-turze-code-re, ac-blok-available-skills-w-turze-peera-c, ac-sidebar-projektu-typu-codebase-pokazu, ac-karta-skills-projektu-typu-codebase-m, ac-karta-skills-projektu-typu-codebase-n
- packet: `.c4s-impl/packets/u2-code-reader-skill-writes-p1-m48-m62.md`
- only: []
- state dir: `.c4s-impl/`

## unit
```json
{
 "id": "u2-code-reader-skill-writes",
 "goal": "Wiersz wartości `code_reader` dostaje serwer `spec-skill-tools` i klasy `read, write`. Poza turą peera agent kodu może więc zapisywać pakiety lokalnych skilli projektu w korzeniu skilli. Kodu i gita nadal nie zapisuje, a w turze peera zapis odcina bramka z `u1-peer-gate`. Inwentarz operacji w kompozycji promptu `code_reader` wynika teraz z serwerów wiersza, a nie z nazwy wpisanej na sztywno. Reguły trybu i opis typu Codebase w prompcie mówią, że jedynym dopuszczalnym zapisem jest pakiet skilla projektu. Projekt Codebase pokazuje korzeń skilli w sidebarze i kartę skilli w ustawieniach. Zakaz „niczego nie zapisuje” zostaje usunięty.",
 "recipe": {
  "pages": [
   {
    "key": "pages/modules/m62-code-root.md",
    "change": "all",
    "deferred": [
     {
      "what": "reguła trybu kierująca prośbę o skill projektu do skilla `skill-author`",
      "to": "u3-skill-author-in-code-reader",
      "why": "przed u3 skill nie jest na listingu tury `code_reader`"
     }
    ]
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
    "key": "pages/modules/m62-code-root.md",
    "context": {
     "offset": 6,
     "limit": 2,
     "anchors": [
      "z88ybqlk",
      "w0mos7e2"
     ]
    }
   },
   {
    "key": "pages/modules/m62-code-root.md",
    "context": {
     "offset": 9,
     "limit": 1,
     "anchors": [
      "k5oiyjgd"
     ]
    }
   },
   {
    "key": "pages/modules/m62-code-root.md",
    "context": {
     "offset": 22,
     "limit": 1,
     "anchors": [
      "m62ctxreg"
     ]
    }
   },
   {
    "key": "pages/modules/m62-code-root.md",
    "context": {
     "offset": 24,
     "limit": 1,
     "anchors": [
      "m62l16ic"
     ]
    }
   },
   {
    "key": "pages/modules/m62-code-root.md",
    "context": {
     "offset": 32,
     "limit": 1,
     "anchors": [
      "kerdl3xv"
     ]
    }
   },
   {
    "key": "pages/modules/m48-system-prompt-composition.md",
    "change": "all"
   },
   {
    "key": "pages/modules/m48-system-prompt-composition.md",
    "context": {
     "offset": 1,
     "limit": 1,
     "anchors": [
      "xdnw931t"
     ]
    }
   },
   {
    "key": "pages/modules/m48-system-prompt-composition.md",
    "context": {
     "offset": 19,
     "limit": 1,
     "anchors": [
      "y6n9tgta"
     ]
    }
   },
   {
    "key": "pages/modules/m52-spec-skills.md",
    "change": {
     "offset": 1,
     "limit": 1,
     "anchors": [
      "hdkx97wq"
     ]
    }
   },
   {
    "key": "pages/modules/m52-spec-skills.md",
    "context": {
     "offset": 1,
     "limit": 2,
     "anchors": [
      "q7uurue4",
      "cppnlv9z"
     ]
    }
   },
   {
    "key": "pages/modules/m52-spec-skills.md",
    "context": {
     "offset": 11,
     "limit": 1,
     "anchors": [
      "hdkx97wq"
     ]
    }
   },
   {
    "key": "pages/modules/m52-spec-skills.md",
    "context": {
     "offset": 17,
     "limit": 2,
     "anchors": [
      "i5frb6it",
      "xrpcvap9"
     ]
    }
   },
   {
    "key": "pages/modules/m52-spec-skills.md",
    "context": {
     "offset": 20,
     "limit": 1,
     "anchors": [
      "6evgp041"
     ]
    }
   },
   {
    "key": "pages/modules/m52-spec-skills.md",
    "context": {
     "offset": 24,
     "limit": 2,
     "anchors": [
      "1osy2o5r",
      "qtq9iusb"
     ]
    }
   },
   {
    "key": "pages/modules/m52-spec-skills.md",
    "context": {
     "offset": 30,
     "limit": 1,
     "anchors": [
      "8zu57gsf"
     ]
    }
   }
  ],
  "entities": [
   {
    "type": "code-snippet",
    "slugs": [
     "opis-typu-codebase-do-promptu",
     "szablon-interaction-context-code-reader"
    ],
    "deferred": [
     {
      "what": "linia szablonu kierująca prośbę o skill projektu do skilla `skill-author`",
      "to": "u3-skill-author-in-code-reader",
      "why": "jak wyżej: przed u3 skill nie jest na listingu tury `code_reader`"
     }
    ]
   },
   {
    "type": "ac",
    "slugs": [
     "ac-w-turze-code-reader-poza-tura-peera-n",
     "ac-w-turze-peera-projektu-codebase-narze",
     "ac-blok-available-skills-w-turze-code-re",
     "ac-blok-available-skills-w-turze-peera-c",
     "ac-sidebar-projektu-typu-codebase-pokazu",
     "ac-karta-skills-projektu-typu-codebase-m",
     "ac-karta-skills-projektu-typu-codebase-n"
    ]
   },
   {
    "type": "module-dependency",
    "slugs": [
     "m62-requires-m52",
     "m52-requires-m44"
    ]
   }
  ]
 },
 "jobs": [],
 "dependsOn": [
  {
   "unit": "u1-peer-gate",
   "why": "wiersz z klasą `write` dla wartości prowadzącej konsultację jest dopuszczalny tylko wtedy, gdy tura peera traci zapis przez bramkę profilu"
  }
 ]
}
```
