# Review — m22-local-save (round 1, non-blocking)

- rev-0001 `routes/external-skills.ts:166`: the route had its own `express.json()` parser, a duplicate of the global one. **Fixed by the orchestrator**: removed it, along with the `express` import it was the only user of. The test harness app (`tests/helpers/plugin-test-setup.ts:217`) mounts the global parser, which every `POST /local` test goes through.
- rev-0002 `project-context.ts:1690`: the M22 source-project comment was separated from its `if (mounted('M22'))`. **Fixed by the orchestrator**: moved the comment back next to that code and relabelled the facade docblock as 2.1.99.
