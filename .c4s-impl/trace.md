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
t7xz36fk (UI L5 — query ['code-spec-projects'] and its invalidation on card save; Spec briefs view deferred) → src/client/lib/code-spec-projects-api.ts (codeSpecProjectsApi, CODE_SPEC_PROJECTS_QUERY_KEY), afterSave of the element in codeSpecProjectsSettings.tsx
hj1y7f5g (Host UI Kit L12 — FormField consumed; DŁUG checklist; catalog components of the briefs view deferred) → src/client/components/code-spec-projects/codeSpecProjectsSettings.tsx (DEBT header), tests/integration/architecture/host-local-declarations.ts (M64 debt entry)
m64-card-absent-without-code-root → test src/client/components/code-spec-projects/SpecProjectsCard.visibility.render.test.ts
m64-card-visible-with-code-root → test src/client/components/code-spec-projects/SpecProjectsCard.visibility.render.test.ts
m64-card-omits-current-project → test src/client/components/code-spec-projects/SpecProjectsCard.render.test.ts
m64-card-save-writes-key → test src/client/components/code-spec-projects/SpecProjectsCard.render.test.ts (client PATCH body); file write covered by src/server/workspace/context.code-spec-projects.route.test.ts
m64-card-save-keeps-unavailable → test src/client/components/code-spec-projects/SpecProjectsCard.render.test.ts
