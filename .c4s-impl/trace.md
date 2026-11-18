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
