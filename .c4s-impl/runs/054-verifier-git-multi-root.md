# Scope of this run

- role: `verifier`
- state dir: `/Users/michael/Code/ctowiec/claude4spec-private/codebase/apps/claude4spec-app/.worktrees/2-1-88-to-2-1-89/codebase/apps/claude4spec-app/.c4s-impl`
- unit: `git-multi-root` (wave 3)
- goal: Wykrywanie repozytorium obejmuje każdy korzeń objęty `detect()`, także rodzaju `sources`, a status gita mówi, czy którykolwiek z nich leży w worktree. Prymitywy odczytu historii działają przy wyłączonej integracji git, o ile repozytorium jest wykryte. Przełącznik gałęzi w slocie Nagłówek w projekcie bez `pages` działa niezależnie od przełącznika integracji, a w projekcie z `pages` znika, gdy integracja jest wyłączona albo repozytorium niewykryte. Nic nie jest usuwane.
- recipe:
```json
{
 "pages": [
  {
   "key": "pages/modules/m28-git-sync.md",
   "change": "all"
  },
  {
   "key": "pages/modules/m28-git-sync.md",
   "context": {
    "offset": 1,
    "limit": 5,
    "anchors": [
     "incf3qhp",
     "dj6r1sam",
     "snn15dck",
     "eu1rffp6",
     "43k2laa1"
    ]
   }
  },
  {
   "key": "pages/modules/m28-git-sync.md",
   "context": {
    "offset": 23,
    "limit": 1,
    "anchors": [
     "ja538czb"
    ]
   }
  },
  {
   "key": "pages/modules/m28-git-sync.md",
   "context": {
    "offset": 44,
    "limit": 1,
    "anchors": [
     "8i5qf0xx"
    ]
   }
  }
 ],
 "entities": [
  {
   "type": "code-snippet",
   "slugs": [
    "git-service-contract"
   ]
  },
  {
   "type": "module-dependency",
   "slugs": [
    "m28-requires-m62"
   ]
  },
  {
   "type": "ac",
   "slugs": [
    "ac-detect-wykrywa-repozytorium-gdy-w-wor",
    "ac-gdy-pagesdir-le-y-w-worktree-git-get-a",
    "ac-gdy-zaden-korzen-objety-detect-nie-le",
    "ac-prymitywy-odczytu-historii-log-showco",
    "ac-gitstatusbadge-w-naglowku-sidebara-widoc",
    "ac-interaktywny-gitstatusbadge-po-kliknie",
    "ac-w-projekcie-bez-mozliwosci-pages-badg",
    "ac-w-projekcie-bez-pages-przy-git-enable"
   ]
  }
 ]
}
```
- jobs: []
- scope: **unit** — the whole unit; all its portions are implemented. Packets for each portion: `.c4s-impl/packets/git-multi-root.md`
- portions: [{"name": "git-multi-root", "slugs": ["git-service-contract", "m28-requires-m62", "ac-detect-wykrywa-repozytorium-gdy-w-wor", "ac-gdy-pagesdir-le-y-w-worktree-git-get-a", "ac-gdy-zaden-korzen-objety-detect-nie-le", "ac-prymitywy-odczytu-historii-log-showco", "ac-gitstatusbadge-w-naglowku-sidebara-widoc", "ac-interaktywny-gitstatusbadge-po-kliknie", "ac-w-projekcie-bez-mozliwosci-pages-badg", "ac-w-projekcie-bez-pages-przy-git-enable"], "layers": ["L5", "L13", "L17", "L19"]}]
