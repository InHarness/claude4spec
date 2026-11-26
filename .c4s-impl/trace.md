code-tools-get-code-file → src/server/mcp/code-tools.ts (get_code_file; returns from src/server/code-root/code-root-reader.ts `CodeFileResult.hash`)
code-file-response → src/shared/code-files.ts (`CodeFileResponse.hash`; answered by src/server/routes/code.ts)
get-code-file → src/server/operations/core-operations.ts (row `get_code_file`; behaviour in src/server/code-root/code-root-reader.ts `getFile`)
ac-get-code-file-zwraca-ten-sam-hash-prz → src/server/mcp/code-tools.test.ts
run-tools-run-remote → src/server/mcp/run-tools.ts (run_remote; description in src/server/runs/run-remote-schema.ts `RUN_REMOTE_DESCRIPTION`)
run-remote → src/server/operations/core-operations.ts (row `run_remote`; summary in src/server/runs/run-remote-schema.ts `RUN_REMOTE_SUMMARY`)
ac-get-run-runu-z-propozycjami-planow-w → src/server/mcp/run-tools.test.ts (behaviour in src/server/runs/run-read.ts `pickPlanProposals`)
ac-tresc-definicji-plan-execution-kaze-w-2 → src/server/runs/plan-execution-agent.test.ts (content in src/server/runs/plan-execution-agent.ts, v9)
ac-tresc-definicji-plan-execution-pozwal → src/server/runs/plan-execution-agent.test.ts
ac-tresc-definicji-plan-execution-zabran-4 → src/server/runs/plan-execution-agent.test.ts
ac-tresc-definicji-plan-execution-zabran-5 → src/server/runs/plan-execution-agent.test.ts
ac-tresc-definicji-plan-execution-zabran-6 → src/server/runs/plan-execution-agent.test.ts
ac-tresc-definicji-plan-execution-zabran-7 → src/server/runs/plan-execution-agent.test.ts
ac-tresc-definicji-plan-execution-zabran-8 → src/server/runs/plan-execution-agent.test.ts
ac-tresc-definicji-plan-execution-zabran-9 → src/server/runs/plan-execution-agent.test.ts
ac-tresc-definicji-plan-execution-zabran-10 → src/server/runs/plan-execution-agent.test.ts
ac-podsumowanie-handoffu-runu-z-wstrzyma → src/server/runs/plan-execution-agent.test.ts
shadow-diff-response → src/shared/entities.ts (`ShadowDiffResponse.outsideSpecFiles` — outside the set B without the plans roots and outside the exemptions; computed in src/server/services/release-shadow-diff.ts `acceptanceFlags` + `entryPlanFlagPaths`)
accept-shadow → src/server/operations/core-operations.ts (row `accept_shadow`, summary: the entry plan's flag rides a Run's shadow; behaviour in src/server/services/release-accept-shadow.ts guard ACCEPT_OUTSIDE_SPEC with `entryPlanFlagPaths`)
ac-cien-ustawiajacy-applied-true-w-plani-6 → src/server/routes/shadow-accept.test.ts
ac-cien-ustawiajacy-applied-true-w-plani-2 → src/server/routes/shadow-accept.test.ts
ac-cien-ustawiajacy-applied-true-w-plani-3 → src/server/routes/shadow-accept.test.ts
ac-cien-ustawiajacy-applied-true-w-plani-7 → src/server/routes/shadow-accept.test.ts
ac-cien-kontynuacji-z-wejsciem-prompt-us → src/server/routes/shadow-accept.test.ts (behaviour in src/server/services/release-shadow-diff.ts `chainEntryPlan`)
ac-drugi-z-dwoch-cieni-ustawiajacych-app → src/server/routes/shadow-accept.test.ts
ac-cien-ustawiajacy-applied-true-w-plani → src/server/routes/shadow-accept.test.ts
ac-cien-ustawiajacy-applied-true-w-plani-8 → src/server/routes/shadow-accept.test.ts
ac-cien-ustawiajacy-applied-true-w-plani-4 → src/server/routes/shadow-accept.test.ts
ac-cien-ustawiajacy-applied-true-w-plani-5 → src/server/routes/shadow-accept.test.ts
ac-cien-ustawiajacy-applied-false-w-plan → src/server/routes/shadow-accept.test.ts
ac-cien-zmieniajacy-cialo-planu-wejscia → src/server/routes/shadow-accept.test.ts
ac-cien-usuwajacy-plik-planu-wejscia-kon → src/server/routes/shadow-accept.test.ts
ac-cien-przenoszacy-plik-planu-wejscia-k → src/server/routes/shadow-accept.test.ts
ac-cien-zmieniajacy-tresc-planu-projektu → src/server/routes/shadow-accept.test.ts
ac-cien-dodajacy-plik-planu-w-projekcie → src/server/routes/shadow-accept.test.ts
ac-cien-dodajacy-plik-planu-w-innym-proj → src/server/routes/shadow-accept.test.ts
ac-cien-runu-ktorego-lancuch-nie-niesie → src/server/routes/shadow-accept.test.ts
shadow-file-diff → src/server/operations/core-operations.ts (row `shadow_file_diff`; behaviour in src/server/services/release-shadow-file-diff.ts `computeShadowFileDiff`, via `ReleaseService.shadowFileDiff`)
get-api-shadow-file-diff → src/server/routes/shadow-file-diff.ts (`shadowFileDiffRouter`, mounted at /api/shadow-file-diff in src/server/workspace/project-context.ts)
shadow-file-diff-response → src/shared/entities.ts (`ShadowFileDiffResponse`, `ShadowFileDiffHunk`)
ac-get-api-shadow-file-diff-dla-sciezki → src/server/routes/shadow-file-diff.test.ts
ac-get-api-shadow-file-diff-dla-sciezki-2 → src/server/routes/shadow-file-diff.test.ts (project from `ReleaseService.setWorkspaceProjectDirs`)
ac-get-api-shadow-file-diff-dla-usuniete → src/server/routes/shadow-file-diff.test.ts
ac-get-api-shadow-file-diff-dla-przenies → src/server/routes/shadow-file-diff.test.ts (rename via src/server/services/git.ts `shadowFileChange`)
ac-get-api-shadow-file-diff-dla-pliku-bi → src/server/routes/shadow-file-diff.test.ts
ac-get-api-shadow-file-diff-ze-sciezka-s → src/server/routes/shadow-file-diff.test.ts (outsideSpecFiles from src/server/services/release-shadow-diff.ts `shadowContentFlags`)
ac-get-api-shadow-file-diff-z-nieznanym → src/server/routes/shadow-file-diff.test.ts
ac-get-api-shadow-file-diff-bez-path-zwr → src/server/routes/shadow-file-diff.test.ts
ac-get-api-shadow-file-diff-bez-dostepu → src/server/routes/shadow-file-diff.test.ts
ac-baner-outsidespecfiles-zakladki-shado → src/client/components/ReleasesPage.shadow-file-diff.render.test.ts (banner in src/client/components/ReleasesShadowsTab.tsx)
ac-podpowiedz-nieaktywnego-accept-przy-n → src/client/components/ReleasesPage.shadow-file-diff.render.test.ts (hint in ReleasesShadowsTab.tsx `acceptBlockedReason`)
ac-rozwinieta-pozycja-banera-outsidespec → src/client/components/ReleasesPage.shadow-file-diff.render.test.ts (entry in src/client/components/release/ShadowFileDiffEntry.tsx)
ac-rozwinieta-pozycja-banera-outsidespec-2 → src/client/components/ReleasesPage.shadow-file-diff.render.test.ts (entry in src/client/components/release/ShadowFileDiffEntry.tsx)
implementation-tools-write-code-file → src/server/mcp/implementation-tools.ts (`write_code_file`, mounted for the builder; behaviour in src/server/implementations/code-write.ts `CodeWriter.writeFile`)
implementation-tools-move-code-file → src/server/mcp/implementation-tools.ts (`move_code_file`; behaviour in src/server/implementations/code-write.ts `CodeWriter.moveFile`)
implementation-tools-delete-code-file → src/server/mcp/implementation-tools.ts (`delete_code_file`; behaviour in src/server/implementations/code-write.ts `CodeWriter.deleteFile`)
m65-requires-m62 → src/server/implementations/code-write.ts (context: the `sources` kind's exclusions and the code-file hash of get_code_file)
ac-write-code-file-na-istniejacym-pliku → src/server/mcp/implementation-tools.test.ts
ac-write-code-file-na-istniejacym-pliku-2 → src/server/mcp/implementation-tools.test.ts
ac-write-code-file-z-nieaktualnym-expect → src/server/mcp/implementation-tools.test.ts
ac-write-code-file-z-trescia-identyczna → src/server/mcp/implementation-tools.test.ts
ac-write-code-file-odrzucony-za-sciezke → src/server/mcp/implementation-tools.test.ts
ac-write-code-file-przez-symlink-wskazuj → src/server/mcp/implementation-tools.test.ts
ac-write-code-file-ze-sciezka-absolutna → src/server/mcp/implementation-tools.test.ts
ac-write-code-file-tworzy-plik-pasujacy → src/server/mcp/implementation-tools.test.ts
ac-write-code-file-ze-sciezka-git-hooks → src/server/mcp/implementation-tools.test.ts
ac-write-code-file-ze-sciezka-w-claude4s → src/server/mcp/implementation-tools.test.ts
ac-odmowa-hash-required-z-write-code-fil → src/server/mcp/implementation-tools.test.ts
ac-move-code-file-na-istniejacy-cel-odma → src/server/mcp/implementation-tools.test.ts
ac-move-code-file-zwraca-w-references-pl → src/server/mcp/implementation-tools.test.ts
ac-delete-code-file-na-nieistniejacej-sc → src/server/mcp/implementation-tools.test.ts
shadow-diff → src/server/services/release-shadow-diff.ts (`computeShadowDiff`, 2.1.106 `shadowPlanProposals` / `shadowRunRecord`; catalog row src/server/operations/core-operations.ts `shadow_diff`, fields unchanged)
shadow-diff-response → src/shared/entities.ts (`ShadowDiffResponse.planProposals`)
m28-requires-m56 → src/server/services/git.ts (context: the list filter reads the own Run's record on the conditions of the entry plan, `shadowCarriesPlanProposals`)
ac-porownanie-cienia-runu-z-propozycja-p → src/server/routes/shadow-diff.test.ts
ac-propozycja-planu-w-handoffie-nie-zmie → src/server/routes/shadow-diff.test.ts
ac-propozycja-update-wskazujaca-plan-wej → src/server/routes/shadow-diff.test.ts
ac-propozycja-z-projektem-spoza-workspac → src/server/routes/shadow-diff.test.ts
ac-cien-runu-ktorego-jedyna-zmiana-jest → src/server/routes/git.test.ts (filter in src/server/services/git.ts `filteredShadowsAt` / `shadowCarriesPlanProposals`)
implementation-tools-smart-replace → src/server/mcp/implementation-tools.ts (`smart_replace`, mounted for the builder after write_code_file; behaviour in src/server/implementations/code-write.ts `CodeWriter.smartReplace`, matching in src/server/implementations/smart-replace.ts `smartReplaceText`)
m65-requires-m43 → src/server/implementations/smart-replace.ts (context: M43's diff-mode shape and count rules taken over, `literal-match` / `echo-free` / anchor positions departed from; M43's normalisation diagnosis `whitespaceNormalizedMatches` of src/server/services/text-edits.ts)
ac-smart-replace-z-find-wcietym-inaczej → src/server/mcp/implementation-tools.test.ts
ac-smart-replace-trafiajace-na-poziomie → src/server/mcp/implementation-tools.test.ts
ac-smart-replace-trafiajace-na-poziomie-2 → src/server/mcp/implementation-tools.test.ts
ac-smart-replace-trafiajace-na-poziomie-3 → src/server/mcp/implementation-tools.test.ts
ac-smart-replace-z-dwoma-trafieniami-na → src/server/mcp/implementation-tools.test.ts
ac-smart-replace-ktorego-find-trafia-raz → src/server/mcp/implementation-tools.test.ts
ac-smart-replace-z-expectedmatches-all-k → src/server/mcp/implementation-tools.test.ts
ac-smart-replace-z-find-rozniacym-sie-od → src/server/mcp/implementation-tools.test.ts
ac-smart-replace-z-match-literal-i-find → src/server/mcp/implementation-tools.test.ts
ac-smart-replace-na-pliku-z-koncami-lini → src/server/mcp/implementation-tools.test.ts
ac-smart-replace-na-pliku-z-bom-zostawia → src/server/mcp/implementation-tools.test.ts
ac-smart-replace-z-dwiema-podmianami-z-k → src/server/mcp/implementation-tools.test.ts
ac-smart-replace-na-nieistniejacej-sciez → src/server/mcp/implementation-tools.test.ts
ac-find-not-found-z-smart-replace-podaje → src/server/mcp/implementation-tools.test.ts
ac-sekcja-proposed-plans-przed-przyjecie → src/client/components/ReleasesPage.shadow-plan-proposals.render.test.ts (section src/client/components/release/ShadowPlanProposals.tsx)
ac-przycisk-create-plan-wysyla-title-i-c → src/client/components/ReleasesPage.shadow-plan-proposals.render.test.ts (window src/client/ui/modals/PlanProposalsApply.tsx, requests src/client/lib/plan-proposals-api.ts)
ac-przycisk-update-plan-wysyla-expectedh → src/client/components/ReleasesPage.shadow-plan-proposals.render.test.ts
ac-przycisk-update-plan-przy-propozycji → src/client/components/ReleasesPage.shadow-plan-proposals.render.test.ts
ac-przy-sukcesie-przyjecia-z-bledem-push → src/client/components/ReleasesPage.shadow-plan-proposals.render.test.ts (order in src/client/components/ReleasesShadowsTab.tsx `useAcceptShadow` onSuccess)
ac-odmowa-plan-already-exists-przy-creat → src/client/components/ReleasesPage.shadow-plan-proposals.render.test.ts
ac-odmowa-plan-conflict-przy-update-plan → src/client/components/ReleasesPage.shadow-plan-proposals.render.test.ts
m56-requires-m10 → src/client/lib/plan-proposals-api.ts (context: the proposals are brought in only through create_plan / update_plan with the hash guard of the proposal's project; no server path writes plans from a Run or a merge)
m56-requires-m31 → src/client/lib/plan-proposals-api.ts (context: the write goes to the proposal's project through `specProjectApiBase` = `/api/projects/:id/…`)
implementation-tools-get-unit-diff → src/server/mcp/implementation-tools.ts (`get_unit_diff`: `stat`, `fromPath`; mounted for builder, verifier, reviewer; diff in src/server/implementations/unit-diff.ts `unitDiff`: `renamed` + `from` also for untracked moves, `additions`/`deletions`, `truncated` + `nextPath`)
implementation-tools-get-dependencies → src/server/mcp/implementation-tools.ts (`get_dependencies`: `commit` per unit, from src/server/implementations/code-git.ts `unitCommitShas`)
implementation-tools-submit-result → src/server/mcp/implementation-tools.ts (`submit_result`: `confirmNoChanges`, refusal `NO_CHANGES` against the loop's snapshot — src/server/implementations/role-results.ts `setSnapshot`/`snapshotOf`/`roleThreadKey`, taken in src/server/implementations/implementation-loop.ts `oneThread`, compared by code-git.ts `treeUnchangedSince`)
implementation-tools-get-brief → src/server/mcp/implementation-tools.ts (`get_brief`, planner only; record text unchanged apart from `logic`)
szablon-interaction-context-brief-implementation → src/server/services/interaction-rules.ts (`BRIEF_IMPLEMENTATION_RULES_TEMPLATE`, slot `BRIEF_IMPLEMENTATION_ROLE_WRITE_RULE_SLOT`, variants `BRIEF_IMPLEMENTATION_ROLE_WRITE_RULES`)
szablon-tooling-implementation-tools → src/server/mcp/implementation-tools.ts (`IMPLEMENTATION_TOOLS_BY_ROLE`, the line composed by the `<tooling>` block; test src/server/services/system-prompt/compositions/brief-implementation.test.ts)
m65-requires-m05 → src/server/routes/agent-turn.ts (context: the turn's path scope is the resolved one for every role — no builder scope; the built-in groups come from the row alone, `rowBuiltinGroups(ctx)`)
ac-builder-przy-wlaczonym-block-direct-f → src/server/routes/agent-turn.test.ts
ac-katalog-narzedzi-watku-roli-builder-n → src/server/routes/agent-turn.test.ts
ac-katalog-narzedzi-watku-roli-builder-n-2 → src/server/routes/agent-turn.test.ts
ac-commit-unitu-nie-uruchamia-hooka-pre → src/server/implementations/implementation-loop.test.ts (hooks off in src/server/implementations/code-git.ts `commitFiles`)
ac-plik-pasujacy-do-wzorca-z-gitignore-u → src/server/implementations/implementation-loop.test.ts
ac-plik-trybu-buildera-skilla-brief-impl → src/server/services/skill-registry.host.test.ts (mode file in src/server/implementations/brief-implementation-skill.ts)
ac-watek-roli-planner-verifier-albo-revi → src/server/mcp/implementation-tools.test.ts
ac-get-dependencies-zwraca-sha-commitu-k → src/server/mcp/implementation-tools.test.ts
ac-get-unit-diff-wolane-w-watku-roli-bui → src/server/mcp/implementation-tools.test.ts
ac-get-unit-diff-z-stat-true-zwraca-file → src/server/mcp/implementation-tools.test.ts
ac-get-unit-diff-po-move-code-file-pokaz → src/server/mcp/implementation-tools.test.ts
ac-get-unit-diff-ponad-budzet-zwraca-tru → src/server/mcp/implementation-tools.test.ts
ac-submit-result-buildera-bez-zmian-drze → src/server/mcp/implementation-tools.test.ts
ac-submit-result-buildera-bez-zmian-drze-2 → src/server/mcp/implementation-tools.test.ts
