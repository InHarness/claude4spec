# u5a-spec-project-read-ops — non-blocking review findings

- rev-0001 `src/server/code-spec-projects/spec-project-reads.ts:295` — a ready source answering with a status (`no-briefs`) failed the whole list. **Fixed by the orchestrator**: such an error becomes a bare group with that status; test `[section:ygpbjnpf] a ready source that answers with a status …` in spec-project-reads.test.ts.
- rev-0002 `src/server/workspace/project-context.ts:1757` — **open, for the human**: the deps of the agent's read gate repeat, field for field, the deps of `codeSpecProjectsRouter` (~line 1998). Behaviour is the same today; a shared builder of the ListCodeSpecProjects sources would stop them drifting. Left as is (a refactor across two wirings, no observable change).
