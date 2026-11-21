# Scope

- unit: `u4-codebase-without-writing-style`
- mode: build
- portion: `u4-codebase-without-writing-style/p1-m01-m15` — layers ['M01', 'M15'], criteria group —
- portion slugs: ac-projekt-typu-codebase-z-nierozwiazywa, ac-get-api-config-w-projekcie-typu-codeb-2, ac-patch-api-config-z-kluczem-writingsty, ac-patch-api-config-z-kluczem-writingsty-2, ac-strona-ustawien-projektu-typu-codebas, ac-prompt-tury-code-reader-w-projekcie-z, m01-requires-m26
- packet: `.c4s-impl/packets/u4-codebase-without-writing-style-p1-m01-m15.md`
- only: []
- state dir: `.c4s-impl/`

## unit
```json
{
 "id": "u4-codebase-without-writing-style",
 "goal": "Klucz stylu pisania w pliku konfiguracyjnym projektu bez możliwości `pages` (typ Codebase) nie należy do projektu. Start go nie sprawdza, więc nierozwiązywalny slug nie blokuje uruchomienia. Odczyt konfiguracji przez API go nie zwraca, zapis przez API kończy się sukcesem, ale wartości nie zmienia. Strona ustawień nie pokazuje wyboru stylu, a prompt tury nie dostaje bloku stylu pisania.",
 "recipe": {
  "pages": [
   {
    "key": "pages/modules/m01-project.md",
    "change": "all"
   },
   {
    "key": "pages/modules/m01-project.md",
    "context": {
     "offset": 1,
     "limit": 2,
     "anchors": [
      "85hp4f2v",
      "cri3lyli"
     ]
    }
   },
   {
    "key": "pages/modules/m01-project.md",
    "context": {
     "offset": 6,
     "limit": 1,
     "anchors": [
      "c0nf1g4a"
     ]
    }
   },
   {
    "key": "pages/modules/m01-project.md",
    "context": {
     "offset": 10,
     "limit": 1,
     "anchors": [
      "7yzu5k8u"
     ]
    }
   },
   {
    "key": "pages/modules/m01-project.md",
    "context": {
     "offset": 38,
     "limit": 2,
     "anchors": [
      "hbib9dy0",
      "u6mmds6k"
     ]
    }
   },
   {
    "key": "pages/modules/m15-writing-styles.md",
    "change": "all"
   },
   {
    "key": "pages/modules/m15-writing-styles.md",
    "context": {
     "offset": 1,
     "limit": 2,
     "anchors": [
      "17wo7eba",
      "7j0i6cqq"
     ]
    }
   },
   {
    "key": "pages/modules/m15-writing-styles.md",
    "context": {
     "offset": 4,
     "limit": 1,
     "anchors": [
      "iki28xmv"
     ]
    }
   },
   {
    "key": "pages/modules/m15-writing-styles.md",
    "context": {
     "offset": 17,
     "limit": 1,
     "anchors": [
      "zabga4p4"
     ]
    }
   },
   {
    "key": "pages/modules/m15-writing-styles.md",
    "context": {
     "offset": 22,
     "limit": 1,
     "anchors": [
      "fviol01i"
     ]
    }
   },
   {
    "key": "pages/modules/m15-writing-styles.md",
    "context": {
     "offset": 24,
     "limit": 2,
     "anchors": [
      "u8umzmas",
      "m6ukdbsc"
     ]
    }
   },
   {
    "key": "pages/modules/m15-writing-styles.md",
    "context": {
     "offset": 28,
     "limit": 3,
     "anchors": [
      "ponc12lm",
      "2oha8chk",
      "m15edg001"
     ]
    }
   }
  ],
  "entities": [
   {
    "type": "ac",
    "slugs": [
     "ac-projekt-typu-codebase-z-nierozwiazywa",
     "ac-get-api-config-w-projekcie-typu-codeb-2",
     "ac-patch-api-config-z-kluczem-writingsty",
     "ac-patch-api-config-z-kluczem-writingsty-2",
     "ac-strona-ustawien-projektu-typu-codebas",
     "ac-prompt-tury-code-reader-w-projekcie-z"
    ]
   },
   {
    "type": "module-dependency",
    "slugs": [
     "m01-requires-m26"
    ]
   }
  ]
 },
 "jobs": [],
 "dependsOn": []
}
```
