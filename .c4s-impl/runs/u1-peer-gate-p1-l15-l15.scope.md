# Scope

- unit: `u1-peer-gate`
- mode: build
- portion: `u1-peer-gate/p1-l15-l15` — layers ['L15'], criteria group —
- portion slugs: ac-w-turze-peera-narzedzie-klasy-plan-je, ac-w-turze-peera-narzedzie-klasy-write-j, ac-serwer-spec-skill-tools-jest-zamontow, m44-requires-m05
- packet: `.c4s-impl/packets/u1-peer-gate-p1-l15-l15.md`
- only: []
- state dir: `.c4s-impl/`

## unit
```json
{
 "id": "u1-peer-gate",
 "goal": "Bramka profilu w rejestrze kontekstów przycina w turze peera (konsultacji) klasy operacji wiersza do części wspólnej z {`read`, `plan`}. Narzędzia zapisu znikają więc z tury peera niezależnie od deklaracji wiersza, a serwer bez narzędzi nie jest montowany. Rejestr rozpoznaje turę peera po pochodzeniu wątku. Usunięta zostaje walidacja przy starcie, która odrzucała wartość `konsultacja` z klasami spoza {`read`, `plan`}.",
 "recipe": {
  "pages": [
   {
    "key": "pages/modules/m44-context-types.md",
    "change": "all"
   },
   {
    "key": "pages/modules/m44-context-types.md",
    "context": {
     "offset": 1,
     "limit": 2,
     "anchors": [
      "x91ni6uh",
      "uovohiu4"
     ]
    }
   },
   {
    "key": "pages/modules/m44-context-types.md",
    "context": {
     "offset": 6,
     "limit": 1,
     "anchors": [
      "8rnqx0vu"
     ]
    }
   },
   {
    "key": "pages/modules/m44-context-types.md",
    "context": {
     "offset": 11,
     "limit": 1,
     "anchors": [
      "3f5ej79s"
     ]
    }
   }
  ],
  "entities": [
   {
    "type": "ac",
    "slugs": [
     "ac-w-turze-peera-narzedzie-klasy-plan-je",
     "ac-w-turze-peera-narzedzie-klasy-write-j",
     "ac-serwer-spec-skill-tools-jest-zamontow"
    ]
   },
   {
    "type": "module-dependency",
    "slugs": [
     "m44-requires-m05"
    ]
   }
  ]
 },
 "jobs": [],
 "dependsOn": []
}
```
