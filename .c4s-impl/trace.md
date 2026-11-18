list-code-spec-projects → src/server/operations/core-operations.ts (registerCodeSpecProjectsOperations), src/server/operations/operation-rules.ts; owning core src/server/code-spec-projects/list-code-spec-projects.ts; test src/server/operations/catalog.test.ts
get-api-code-spec-projects → src/server/routes/code-spec-projects.ts (mounted in src/server/workspace/project-context.ts under /code-spec-projects, M64 gate); test src/server/routes/code-spec-projects.test.ts, src/server/workspace/context.code-spec-projects.route.test.ts
code-spec-project-row → src/shared/code-spec-projects.ts (CodeSpecProjectRow); test src/server/routes/code-spec-projects.test.ts
code-spec-projects-response → src/shared/code-spec-projects.ts (CodeSpecProjectsResponse); test src/server/routes/code-spec-projects.test.ts
m64-requires-m31 → context only (workspace composition, ProjectContextCache.peekStates/getLive via ProjectContextDeps.projectStates in src/server/index.ts)
m64-requires-m43 → context only (catalog row in src/server/operations/core-operations.ts)
m64-requires-m57 → context only (ProjectTypeRegistry.capabilitiesOfCopy in src/server/project-types/registry.ts)
m64-requires-m62 → context only (MODULE_REQUIREMENTS.M64 = ['code-root'] in src/server/project-types/module-requirements.ts)
55smxc9f (code.specProjects) → src/server/code-spec-projects/code-spec-projects-settings-fields.ts, src/server/config.ts (CodeConfig, normalizeCodeConfig), src/server/routes/config.ts
mj4u0rz8 (Moduł wymaga code-root) → src/server/project-types/module-requirements.ts
nom564wa (Odczyt bez skutków) → src/server/workspace/context-cache.ts (peekStates)
y7od19e7 (M57 Udostępnianie wpisu) → src/server/project-types/registry.ts (capabilitiesOfCopy)
sgayj9tv (Strona ustawień — card #spec-projects, element "Spec projects", card note) → src/client/components/code-spec-projects/codeSpecProjectsSettings.tsx (CODE_SPEC_PROJECTS_SETTINGS), registered in src/client/components/settings/SettingsPage.tsx; test src/client/components/code-spec-projects/SpecProjectsCard.visibility.render.test.ts, src/client/components/settings/catalog.test.ts
5ckbmtvt (Spec projects — #spec-projects, own element) → src/client/components/code-spec-projects/codeSpecProjectsSettings.tsx (SpecProjectsElement, SpecProjectsChecklist, specProjectChoices, toggleSpecProject, specProjectsForSave, statusMarker); test src/client/components/code-spec-projects/SpecProjectsCard.render.test.ts
t7xz36fk (UI L5 — query ['code-spec-projects'] and its invalidation on card save; Spec briefs view, route /spec-briefs (trasa bezpośrednia), query ['spec-project-briefs', projectId, implemented] with the spec project's explicit prefix, ready only, refresh rules; OTHERS slot deferred to m50-others-spec-briefs) → src/client/lib/code-spec-projects-api.ts (codeSpecProjectsApi, CODE_SPEC_PROJECTS_QUERY_KEY, specProjectBriefsApi, specProjectBriefsQueryKey, specProjectApiBase, specBriefUrl, specProjectUrl), afterSave of the element in codeSpecProjectsSettings.tsx, src/client/components/code-spec-projects/SpecBriefsList.tsx, src/client/router.tsx (specBriefsRoute); test src/client/components/code-spec-projects/SpecBriefsList.render.test.ts
hj1y7f5g (Host UI Kit L12 — FormField consumed; DŁUG checklist; briefs view consumes GroupedEntityList, EntityListRow, SegmentedControlTabs, Badge, ActionButton, EmptyState, LoadingState in src/client/components/code-spec-projects/SpecBriefsList.tsx) → src/client/components/code-spec-projects/codeSpecProjectsSettings.tsx (DEBT header), tests/integration/architecture/host-local-declarations.ts (M64 debt entry)
m64-card-absent-without-code-root → test src/client/components/code-spec-projects/SpecProjectsCard.visibility.render.test.ts
m64-card-visible-with-code-root → test src/client/components/code-spec-projects/SpecProjectsCard.visibility.render.test.ts
m64-card-omits-current-project → test src/client/components/code-spec-projects/SpecProjectsCard.render.test.ts
m64-card-save-writes-key → test src/client/components/code-spec-projects/SpecProjectsCard.render.test.ts (client PATCH body); file write covered by src/server/workspace/context.code-spec-projects.route.test.ts
m64-card-save-keeps-unavailable → test src/client/components/code-spec-projects/SpecProjectsCard.render.test.ts
spec-briefs-list → src/client/components/code-spec-projects/SpecBriefsList.tsx (SpecBriefsList), route /spec-briefs in src/client/router.tsx (specBriefsRoute, gated on code-root); test src/client/components/code-spec-projects/SpecBriefsList.render.test.ts
m64-requires-m21 → context only (brief list order/filter of the spec project via get-api-artifacts-kind; brief page /briefs/$path opened by specBriefUrl)
m64-requires-m36 → context only (GET /api/projects/<id>/artifacts/brief read by specProjectBriefsApi)
m64-view-section-per-project → test src/client/components/code-spec-projects/SpecBriefsList.render.test.ts
m64-view-filter-done → test src/client/components/code-spec-projects/SpecBriefsList.render.test.ts
m64-view-filter-pending → test src/client/components/code-spec-projects/SpecBriefsList.render.test.ts
m64-view-show-more → test src/client/components/code-spec-projects/SpecBriefsList.render.test.ts
m64-view-click-new-window → test src/client/components/code-spec-projects/SpecBriefsList.render.test.ts
m64-view-window-brief-page → test src/client/components/code-spec-projects/SpecBriefsList.render.test.ts
m64-view-empty-state → test src/client/components/code-spec-projects/SpecBriefsList.render.test.ts
m64-view-empty-links-card → test src/client/components/code-spec-projects/SpecBriefsList.render.test.ts
m64-view-error-state → test src/client/components/code-spec-projects/SpecBriefsList.render.test.ts
m64-edge-briefs-route-error → test src/client/components/code-spec-projects/SpecBriefsList.render.test.ts
m64-edge-building-loading → test src/client/components/code-spec-projects/SpecBriefsList.render.test.ts
m64-edge-header-without-name → test src/client/components/code-spec-projects/SpecBriefsList.render.test.ts
m64-edge-needs-activation-open → test src/client/components/code-spec-projects/SpecBriefsList.render.test.ts
m64-edge-section-isolation → test src/client/components/code-spec-projects/SpecBriefsList.render.test.ts
8h2a734u (M50 Szkielet powłoki — OTHERS: closed list of 7, Plans → Releases → TODOs → Tags → Links → Briefs → Spec briefs) → src/client/components/Sidebar.tsx (OTHERS_ITEMS, othersItemsFor, OthersMenu); test src/client/components/Sidebar.others-capabilities.test.ts, src/client/components/Sidebar.elements-derivation.render.test.ts
0p15a2js (M50 Odczyt możliwości — Briefs sixth, Spec briefs last gated on `code-root`, absent from menu and route list without it) → src/client/components/Sidebar.tsx (OTHERS_ITEMS `requires: ['code-root']`, othersItemsFor); test src/client/components/Sidebar.others-capabilities.test.ts
t7xz36fk (M64 UI L5 — slot OTHERS: "Spec briefs" → spec-briefs-list, completes m64-spec-briefs-view) → src/client/components/Sidebar.tsx (OTHERS_ITEMS entry `/spec-briefs`); test src/client/components/Sidebar.codebase.render.test.ts, src/client/components/Sidebar.others-capabilities.test.ts
m50-others-only-spec-briefs-in-codebase → test src/client/components/Sidebar.codebase.render.test.ts
m50-requires-m64 → context only (the OTHERS item leads to the route /spec-briefs of M64 in src/client/router.tsx)
m64-list-file-order → test src/server/routes/code-spec-projects.test.ts
m64-edge-duplicate-id → test src/server/routes/code-spec-projects.test.ts
m64-edge-current-id → test src/server/routes/code-spec-projects.test.ts
m64-edge-not-in-workspace → test src/server/routes/code-spec-projects.test.ts
m64-edge-no-briefs → test src/server/routes/code-spec-projects.test.ts
m64-candidates-only-briefs → test src/server/routes/code-spec-projects.test.ts
m64-read-no-activation → test src/server/routes/code-spec-projects.test.ts
m64-read-keeps-build-queue → test src/server/routes/code-spec-projects.test.ts
ac-pasek-boczny-projektu-codebase-nie-ma → removed (deprecated at 2.1.93): no test carries the slug; the Codebase no-OTHERS rule is gone from src/client/components/Sidebar.tsx and src/client/components/Sidebar.codebase.render.test.ts
moduly-feature → context only (module index; the window adds the M64 row, built by the M64 units)
