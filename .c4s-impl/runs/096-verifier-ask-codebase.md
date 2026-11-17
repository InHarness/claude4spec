# Scope of this run

- role: `verifier`
- state dir: `/Users/michael/Code/ctowiec/claude4spec-private/codebase/apps/claude4spec-app/.worktrees/2-1-88-to-2-1-89/codebase/apps/claude4spec-app/.c4s-impl`
- unit: `ask-codebase` (wave 8)
- goal: Konsultacja `ask` projektu Codebase biegnie w wartości `code_reader` i zwraca odpowiedź bez linii planu. Gdy tura peera kończy się błędem wymaganego sandboxa, `c4s ask` zwraca ten kod zamiast odpowiedzi. Komenda agenta w CLI idzie za tymi regułami. Nic nie jest usuwane.
- recipe:
```json
{
 "pages": [
  {
   "key": "pages/modules/m11-c4s/m11-c4s.md",
   "change": "all"
  },
  {
   "key": "pages/modules/m11-c4s/m11-c4s.md",
   "context": {
    "offset": 1,
    "limit": 2,
    "anchors": [
     "m11cel00",
     "m11dep00"
    ]
   }
  },
  {
   "key": "pages/modules/m11-c4s/m11-c4s.md",
   "context": {
    "offset": 10,
    "limit": 3,
    "anchors": [
     "m11askrul",
     "onjle434",
     "af4wppr1"
    ]
   }
  },
  {
   "key": "pages/modules/m11-c4s/m11-c4s.md",
   "context": {
    "offset": 28,
    "limit": 2,
    "anchors": [
     "bt2ma9hn",
     "3ka5h2zq"
    ]
   }
  },
  {
   "key": "pages/modules/m11-c4s/m11-c4s.md",
   "context": {
    "offset": 37,
    "limit": 4,
    "anchors": [
     "6exnmup9",
     "oq1fie8m",
     "er527xn7",
     "a7zic53k"
    ]
   }
  }
 ],
 "entities": [
  {
   "type": "mcp-tool",
   "slugs": [
    "c4s-tools-ask"
   ]
  },
  {
   "type": "cli-command",
   "slugs": [
    "agent"
   ]
  },
  {
   "type": "ac",
   "slugs": [
    "ac-konsultacja-projektu-codebase-biegnie",
    "ac-konsultacja-projektu-typu-codebase-zw",
    "ac-gdy-tura-peera-konczy-sie-bledem-sand"
   ]
  }
 ]
}
```
- jobs: []
- scope: **unit** — the whole unit; all its portions are implemented. Packets for each portion: `.c4s-impl/packets/ask-codebase.md`
- portions: [{"name": "ask-codebase", "slugs": ["c4s-tools-ask", "agent", "ac-konsultacja-projektu-codebase-biegnie", "ac-konsultacja-projektu-typu-codebase-zw", "ac-gdy-tura-peera-konczy-sie-bledem-sand"], "layers": ["L15", "L19"]}]
