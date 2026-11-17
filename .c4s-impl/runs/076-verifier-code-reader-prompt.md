# Scope of this run

- role: `verifier`
- state dir: `/Users/michael/Code/ctowiec/claude4spec-private/codebase/apps/claude4spec-app/.worktrees/2-1-88-to-2-1-89/codebase/apps/claude4spec-app/.c4s-impl`
- unit: `code-reader-prompt` (wave 6)
- goal: Prompt wątku `code_reader` ma własną kompozycję. Zaczyna się od `<interaction_context type="code_reader">` z regułami trybu, niesie linię `code-tools` w `<tooling>` oraz blok `<project_type>`, a pomija tożsamość claude4spec, `<discovery_and_impact>` i `<agent_path_scope>`. Nic nie jest usuwane z kompozycji innych wartości.
- recipe:
```json
{
 "pages": [
  {
   "key": "pages/modules/m48-system-prompt-composition.md",
   "change": "all"
  },
  {
   "key": "pages/modules/m48-system-prompt-composition.md",
   "context": {
    "offset": 1,
    "limit": 2,
    "anchors": [
     "xdnw931t",
     "603o6bq9"
    ]
   }
  },
  {
   "key": "pages/modules/m48-system-prompt-composition.md",
   "context": {
    "offset": 4,
    "limit": 1,
    "anchors": [
     "kxlokl31"
    ]
   }
  },
  {
   "key": "pages/modules/m48-system-prompt-composition.md",
   "context": {
    "offset": 12,
    "limit": 8,
    "anchors": [
     "qkyoa82c",
     "wpgmam5d",
     "mfh3nr8c",
     "qmgir386",
     "mn7vdy4a",
     "4lu5119g",
     "dkw9n1cn",
     "y6n9tgta"
    ]
   }
  },
  {
   "key": "pages/modules/m62-code-root.md",
   "change": {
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
   "change": {
    "offset": 23,
    "limit": 3,
    "anchors": [
     "m62l16pc",
     "m62l16ic",
     "fquip4c8"
    ]
   }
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
  }
 ],
 "entities": [
  {
   "type": "code-snippet",
   "slugs": [
    "szablon-interaction-context-code-reader",
    "szablon-tooling-code-tools"
   ]
  },
  {
   "type": "module-dependency",
   "slugs": [
    "m62-requires-m48"
   ]
  },
  {
   "type": "ac",
   "slugs": [
    "ac-prompt-watku-code-reader-zaczyna-sie",
    "ac-prompt-watku-code-reader-zawiera-blok",
    "ac-prompt-watku-code-reader-nie-zawiera",
    "ac-prompt-watku-code-reader-nie-zawiera-2",
    "ac-prompt-watku-code-reader-nie-zawiera-3"
   ]
  }
 ]
}
```
- jobs: []
- scope: **unit** — the whole unit; all its portions are implemented. Packets for each portion: `.c4s-impl/packets/code-reader-prompt.md`
- portions: [{"name": "code-reader-prompt", "slugs": ["szablon-interaction-context-code-reader", "szablon-tooling-code-tools", "m62-requires-m48", "ac-prompt-watku-code-reader-zaczyna-sie", "ac-prompt-watku-code-reader-zawiera-blok", "ac-prompt-watku-code-reader-nie-zawiera", "ac-prompt-watku-code-reader-nie-zawiera-2", "ac-prompt-watku-code-reader-nie-zawiera-3"], "layers": ["L15", "L16", "L19"]}]
