git-service-contract → src/server/services/git.ts (GitService.deleteShadowRefs) + src/shared/git.ts (GitShadowDeleteResult); test src/server/services/git-delete-shadow-refs.test.ts
shadow-diff-response → src/shared/entities.ts (ShadowDiffResponse.rejectSet); test src/server/routes/shadow-diff.test.ts
shadow-diff → src/server/operations/core-operations.ts (row shadow_diff) + src/server/services/release-shadow-diff.ts (computeShadowDiff: rejectSet) + src/server/services/git.ts (resolveShadow opts.rejectSet); tests src/server/operations/catalog.test.ts, src/server/routes/shadow-diff.test.ts
