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
