# u3-accept-entry-plan-flag — non-blocking findings

- rev-0001 `src/server/services/release-shadow-diff.ts:279`: `splitHeader` uses its own frontmatter regex instead of `frontmatterEnd`/`fileBodyOf`, so it rejects a BOM or a `...` closer. The refusal is safe but inconsistent with the rest of the code.
