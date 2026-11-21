# Scope

- unit: `u3-skill-author-in-code-reader`
- mode: build
- portion: `u3-skill-author-in-code-reader/p1-m52-skill-author` — layers ['M52', 'M62', 'skill-author'], criteria group —
- portion slugs: szablon-interaction-context-code-reader, ac-skill-skill-author-jest-na-listingu-w
- packet: `.c4s-impl/packets/u3-skill-author-in-code-reader-p1-m52-skill-author.md`
- only: []
- state dir: `.c4s-impl/`

## unit
```json
{
 "id": "u3-skill-author-in-code-reader",
 "goal": "Skill `skill-author` jest kontekstowo widoczny także w turach `code_reader`. Widoczność według typu kontekstu deklaruje koperta skilla, a nie lista prozą w M52. Koperta wymieniająca `code_reader` wymaga dolnej granicy `hostApiVersion` co najmniej `2.3.0`, inaczej loader pomija wpis z ostrzeżeniem. W turze peera projektu Codebase skill zapowiada, że nie zapisze, i kończy pracę. Reguła trybu `code_reader` kieruje prośbę o skill projektu do tego skilla. Wcześniejsza lista kontekstów `chat` i `patch` wpisana na sztywno zostaje usunięta.",
 "recipe": {
  "pages": [
   {
    "key": "plugins/modules/c4s-plugin-skill-author.md",
    "change": "all"
   },
   {
    "key": "plugins/modules/c4s-plugin-skill-author.md",
    "context": {
     "offset": 0,
     "limit": 1,
     "anchors": [
      "twgy6hnk"
     ]
    }
   },
   {
    "key": "plugins/modules/c4s-plugin-skill-author.md",
    "context": {
     "offset": 2,
     "limit": 4,
     "anchors": [
      "0n9pjl9k",
      "18g09snf",
      "97365qir",
      "49fbszub"
     ]
    }
   },
   {
    "key": "pages/modules/m52-spec-skills.md",
    "change": {
     "offset": 0,
     "limit": 1,
     "anchors": [
      "3nbgrss4"
     ]
    }
   },
   {
    "key": "pages/modules/m52-spec-skills.md",
    "context": {
     "offset": 9,
     "limit": 1,
     "anchors": [
      "3nbgrss4"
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
    "key": "pages/modules/m62-code-root.md",
    "change": {
     "offset": 1,
     "limit": 1,
     "anchors": [
      "z88ybqlk"
     ]
    },
    "completes": [
     {
      "what": "reguła trybu kierująca prośbę o skill projektu do skilla `skill-author`",
      "from": "u2-code-reader-skill-writes"
     }
    ]
   },
   {
    "key": "pages/modules/m62-code-root.md",
    "context": {
     "offset": 6,
     "limit": 1,
     "anchors": [
      "z88ybqlk"
     ]
    }
   }
  ],
  "entities": [
   {
    "type": "code-snippet",
    "slugs": [
     "szablon-interaction-context-code-reader"
    ],
    "completes": [
     {
      "what": "linia szablonu kierująca prośbę o skill projektu do skilla `skill-author`",
      "from": "u2-code-reader-skill-writes"
     }
    ]
   },
   {
    "type": "ac",
    "slugs": [
     "ac-skill-skill-author-jest-na-listingu-w"
    ]
   }
  ]
 },
 "jobs": [],
 "dependsOn": [
  {
   "unit": "u2-code-reader-skill-writes",
   "why": "w `code_reader` skill ma ścieżkę zapisu dopiero wtedy, gdy wiersz montuje `spec-skill-tools`"
  },
  {
   "unit": "u1-peer-gate",
   "why": "przypadek brzegowy tury peera opiera się na odcięciu narzędzia zapisu"
  }
 ]
}
```
