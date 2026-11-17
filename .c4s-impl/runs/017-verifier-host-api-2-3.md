# Scope of this run

- role: `verifier`
- state dir: `/Users/michael/Code/ctowiec/claude4spec-private/codebase/apps/claude4spec-app/.worktrees/2-1-88-to-2-1-89/codebase/apps/claude4spec-app/.c4s-impl`
- unit: `host-api-2-3` (wave 1)
- goal: Host zgłasza Host API `2.3.0`, którego zbiór `ContextType` zawiera `code_reader`. Skill pluginu bez jawnych `contextTypes` trafia do `code_reader` tylko wtedy, gdy plugin deklaruje wersję, która tę wartość zna. Walidacja wkładu skillowego i powierzchnia wersji pluginów idą za nową wersją. Nic nie jest usuwane.
- recipe:
```json
{
 "pages": [
  {
   "key": "pages/modules/m33-plugin-loader/m33-plugin-loader.md",
   "change": "all"
  },
  {
   "key": "pages/modules/m33-plugin-loader/m33-plugin-loader.md",
   "context": {
    "offset": 1,
    "limit": 2,
    "anchors": [
     "m33purp01",
     "m33deps01"
    ]
   }
  },
  {
   "key": "pages/modules/m33-plugin-loader/m33-plugin-loader.md",
   "context": {
    "offset": 4,
    "limit": 4,
    "anchors": [
     "m33load01",
     "b99k5iyl",
     "d8s64jvt",
     "9xb1vi8i"
    ]
   }
  },
  {
   "key": "pages/modules/m33-plugin-loader/m33-plugin-loader.md",
   "context": {
    "offset": 36,
    "limit": 1,
    "anchors": [
     "fj5caix0"
    ]
   }
  },
  {
   "key": "pages/modules/m33-plugin-loader/m33-plugin-loader.md",
   "context": {
    "offset": 57,
    "limit": 1,
    "anchors": [
     "emco4ju2"
    ]
   }
  },
  {
   "key": "pages/modules/m37-internal-skills-registry.md",
   "change": "all"
  },
  {
   "key": "pages/modules/m37-internal-skills-registry.md",
   "context": {
    "offset": 1,
    "limit": 2,
    "anchors": [
     "m37cel01",
     "m37dep01"
    ]
   }
  },
  {
   "key": "pages/modules/m37-internal-skills-registry.md",
   "context": {
    "offset": 10,
    "limit": 1,
    "anchors": [
     "ddj327uy"
    ]
   }
  },
  {
   "key": "pages/modules/m37-internal-skills-registry.md",
   "context": {
    "offset": 21,
    "limit": 3,
    "anchors": [
     "m37attach",
     "23cclkh2",
     "fs6xai8n"
    ]
   }
  },
  {
   "key": "pages/modules/m37-internal-skills-registry.md",
   "context": {
    "offset": 41,
    "limit": 1,
    "anchors": [
     "d015saim"
    ]
   }
  },
  {
   "key": "pages/modules/m13-entity-framework.md",
   "change": {
    "offset": 0,
    "limit": 2,
    "anchors": [
     "m18788k3",
     "irsmg4jn"
    ]
   }
  },
  {
   "key": "pages/modules/m13-entity-framework.md",
   "context": {
    "offset": 1,
    "limit": 2,
    "anchors": [
     "m13cel00",
     "m13dep00"
    ]
   }
  },
  {
   "key": "pages/modules/m13-entity-framework.md",
   "context": {
    "offset": 136,
    "limit": 5,
    "anchors": [
     "m13l11sc",
     "ai5gli9b",
     "06orrskb",
     "m18788k3",
     "g2q8gg1v"
    ]
   }
  },
  {
   "key": "pages/modules/m13-entity-framework.md",
   "context": {
    "offset": 143,
    "limit": 1,
    "anchors": [
     "irsmg4jn"
    ]
   }
  }
 ],
 "entities": [
  {
   "type": "ac",
   "slugs": [
    "ac-host-zglasza-host-api-version-rowne-2",
    "ac-skill-pluginu-z-hostapiversion-2-2-0",
    "ac-skill-pluginu-z-hostapiversion-2-3-0",
    "ac-skill-ui-view-mockup-generator-trafia"
   ]
  }
 ]
}
```
- jobs: []
- scope: **unit** — the whole unit; all its portions are implemented. Packets for each portion: `.c4s-impl/packets/host-api-2-3.md`
- portions: [{"name": "host-api-2-3", "slugs": ["ac-host-zglasza-host-api-version-rowne-2", "ac-skill-pluginu-z-hostapiversion-2-2-0", "ac-skill-pluginu-z-hostapiversion-2-3-0", "ac-skill-ui-view-mockup-generator-trafia"], "layers": ["L11", "L15"]}]
