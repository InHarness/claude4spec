/**
 * 2.1.26 — each catalog row's `rules`, from its `spec-operation` record's
 * `reguly` (identifiers of the M43 vocabulary; an exclusion carries the
 * record's `wykluczenie` verbatim). Keyed by canonical name and attached by
 * `registerCoreOperations()`; `register()` validates every list against
 * `rules.ts`. One entry per record of the window — 77 (2.1.46 adds `shadow_diff`, 2.1.47 `accept_shadow`, 2.1.55 drops the three M25 release-push rows; 80 since 2.1.64 adds `run_remote`, `get_run`, `cancel_run`; 88 since 2.1.89 adds the eight M62 code-root reads; 89 since 2.1.93 adds M64's `list_code_spec_projects`; 92 since 2.1.95 adds M64's three agent reads; 93 since 2.1.97 adds M56's `reject_shadow`; 94 since 2.1.98 adds M56's `shadow_conflict`; 2.1.106 adds M56's `shadow_file_diff`; 2.1.124 adds M55's `list_runs`; 2.1.134 adds M65's four code writes; 2.1.149 adds M66's `list_workflow_node_types`) — and none for the plugin
 * rows the window has no record for.
 *
 * 2.2.8 (brief §4.1, M43 `2pqs0xky`, `izpfwu3d`) — every updated record cites
 * `reachable-error-code` and `error-navigation` next to `error-code-once`.
 */

import type { RuleCitation } from './rules.js';

/**
 * 2.1.193 (M36 `pfinrsol`) — the `wykluczenie` the records of the artifact
 * reads carry verbatim: in `internal` a thread reaches only the artifact bound
 * to its work, and an artifact of another project is never bound to it.
 */
const ARTIFACT_READ_PROJECT_EXCLUSION =
  'odczyt artefaktu związanego z pracą wątku; artefakt innego projektu nie jest z nią związany (M36)';

/** The `wykluczenie` of the artifact lists (`list_plans`, `list_briefs`, `list_patches`). */
const ARTIFACT_LIST_PROJECT_EXCLUSION =
  'lista wybiera adres do przypięcia w tym projekcie; w innym projekcie przypięcie niesie zlecenie tury z project (M46)';

export const OPERATION_RULES: Readonly<Record<string, readonly RuleCitation[]>> = {
  // 2.1.93 (M64 `ygpbjnpf`) — the list of a code project's specification projects.
  list_code_spec_projects: [{ id: 'error-code-once' }, { id: 'reachable-error-code' }, { id: 'error-navigation' }, { id: 'echo-free', exclusion: 'nie mutuje' }],
  // 2.1.95 (M64 `ygpbjnpf`) — the reads of the code project's agent over its spec projects;
  // 2.1.121 adds `get_spec_project_scope` and drops `list_spec_project_briefs` / `get_spec_project_brief`.
  get_spec_project_scope: [{ id: 'echo-free', exclusion: 'nie mutuje' }, { id: 'error-code-once' }, { id: 'reachable-error-code' }, { id: 'error-navigation' }, { id: 'explicit-addressing' }],
  spec_project_release_diff: [{ id: 'echo-free', exclusion: 'nie mutuje' }, { id: 'error-code-once' }, { id: 'reachable-error-code' }, { id: 'error-navigation' }, { id: 'explicit-addressing' }],
  // 2.1.118 (M64 `ygpbjnpf`) — the fourth agent read.
  spec_project_release_show: [{ id: 'echo-free', exclusion: 'nie mutuje' }, { id: 'error-code-once' }, { id: 'reachable-error-code' }, { id: 'error-navigation' }, { id: 'explicit-addressing' }],
  // 2.1.89 (M62 `m62l3ops`) — the eight code-root reads.
  list_code_tree: [{ id: 'error-code-once' }, { id: 'reachable-error-code' }, { id: 'error-navigation' }, { id: 'echo-free', exclusion: 'nie mutuje' }],
  get_code_file: [{ id: 'error-code-once' }, { id: 'reachable-error-code' }, { id: 'error-navigation' }, { id: 'echo-free', exclusion: 'nie mutuje' }],
  search_code: [{ id: 'error-code-once' }, { id: 'reachable-error-code' }, { id: 'error-navigation' }, { id: 'echo-free', exclusion: 'nie mutuje' }],
  list_code_refs: [{ id: 'error-code-once' }, { id: 'reachable-error-code' }, { id: 'error-navigation' }, { id: 'echo-free', exclusion: 'nie mutuje' }],
  list_code_commits: [{ id: 'error-code-once' }, { id: 'reachable-error-code' }, { id: 'error-navigation' }, { id: 'echo-free', exclusion: 'nie mutuje' }],
  get_code_commit: [{ id: 'error-code-once' }, { id: 'reachable-error-code' }, { id: 'error-navigation' }, { id: 'echo-free', exclusion: 'nie mutuje' }],
  get_code_diff: [{ id: 'error-code-once' }, { id: 'reachable-error-code' }, { id: 'error-navigation' }, { id: 'echo-free', exclusion: 'nie mutuje' }],
  get_code_blame: [{ id: 'error-code-once' }, { id: 'reachable-error-code' }, { id: 'error-navigation' }, { id: 'echo-free', exclusion: 'nie mutuje' }],
  // 2.1.134 (M65 `g6kq8zug`) — the four code write operations.
  write_code_file: [{ id: 'error-code-once' }, { id: 'reachable-error-code' }, { id: 'error-navigation' }, { id: 'echo-free' }],
  smart_replace: [
    { id: 'error-code-once' },
    { id: 'reachable-error-code' },
    { id: 'error-navigation' },
    { id: 'diff-field-names' },
    { id: 'match-count-declared', exclusion: 'częściowe: trafienie wskazuje numer linii zamiast kotwicy, bo pliki kodu nie mają kotwic' },
    { id: 'edit-set-not-procedure' },
    { id: 'replacements-returned' },
    {
      id: 'literal-match',
      exclusion:
        'agent bez powłoki poprawia nietrafiony `find` tylko ponownym odczytem, a w kodzie nietrafienie najczęściej wynika z wcięcia i białych znaków; weryfikowalność trzymają poziomy, krotność i `matchedText`',
    },
    {
      id: 'echo-free',
      exclusion: '`matchedText` jest jedynym echem treści, bo tylko z niego agent wyczyta, że dopasowanie tolerancyjne trafiło to, co miał na myśli',
    },
  ],
  move_code_file: [{ id: 'error-code-once' }, { id: 'reachable-error-code' }, { id: 'error-navigation' }, { id: 'echo-free' }, { id: 'destructive-declared' }],
  delete_code_file: [{ id: 'error-code-once' }, { id: 'reachable-error-code' }, { id: 'error-navigation' }, { id: 'echo-free' }, { id: 'destructive-declared' }],
  // 2.1.129 (M70 `robuufo2`) — the read of the workflow description.
  get_workflow_description: [{ id: 'echo-free', exclusion: 'nie mutuje' }],
  // 2.1.129 (M70 `robuufo2`) — the write of the workflow description.
  update_workflow_description: [{ id: 'echo-free' }, { id: 'error-code-once' }, { id: 'reachable-error-code' }, { id: 'error-navigation' }, { id: 'destructive-declared' }, { id: 'operation-only-write' }],
  // 2.1.198 (M70 `robuufo2`) — the partial read and the point edit of the workflow description.
  get_workflow_overview: [{ id: 'echo-free', exclusion: 'nie mutuje' }],
  get_workflow_nodes: [{ id: 'echo-free', exclusion: 'nie mutuje' }],
  edit_workflow_description: [{ id: 'echo-free' }, { id: 'error-code-once' }, { id: 'reachable-error-code' }, { id: 'error-navigation' }, { id: 'destructive-declared' }, { id: 'operation-only-write' }],
  // 2.1.129 (M66 `j50xaclv`) — the list of the workspace's workflows.
  list_workflows: [{ id: 'echo-free' }, { id: 'explicit-addressing' }],
  // 2.1.129 (M69 `30fesxaa`) — the workflow template catalog and the import.
  list_workflow_templates: [{ id: 'echo-free', exclusion: 'nie mutuje' }],
  // 2.1.149 (M66 vk0kul02) — the client projection of the node-type registry.
  list_workflow_node_types: [{ id: 'n/d' }],
  import_workflow_template: [{ id: 'echo-free' }, { id: 'error-code-once' }, { id: 'reachable-error-code' }, { id: 'error-navigation' }, { id: 'operation-only-write' }],
  abort_turn: [{ id: 'echo-free' }, { id: 'error-code-once' }, { id: 'reachable-error-code' }, { id: 'error-navigation' }, { id: 'explicit-addressing' }],
  accept_shadow: [
    { id: 'destructive-declared' },
    { id: 'operation-only-write', exclusion: 'pliki zmienia scalenie gita, nie zapis operacji; capture i reindeks domyka sekwencja in-band' },
    { id: 'error-code-once' },
    { id: 'reachable-error-code' },
    { id: 'error-navigation' },
    { id: 'echo-free' },
  ],
  ask: [{ id: 'echo-free' }, { id: 'error-code-once' }, { id: 'reachable-error-code' }, { id: 'error-navigation' }, { id: 'explicit-addressing' }],
  // 2.1.166 (M43 `r7tzdg5b`) — the fifteen project-scoped reads cite `project-addressing`;
  // `check_consistency` as an exclusion with the record's reason.
  check_consistency: [
    { id: 'echo-free' },
    { id: 'error-code-once' },
    { id: 'reachable-error-code' },
    { id: 'error-navigation' },
    {
      id: 'project-addressing',
      exclusion:
        'Kanał `internal` nie przyjmuje `project`: to diagnostyka własnego projektu, a naprawa naruszeń innego projektu należy do jego autora.',
    },
  ],
  create_brief: [{ id: 'echo-free' }, { id: 'error-code-once' }, { id: 'reachable-error-code' }, { id: 'error-navigation' }],
  create_entities: [{ id: 'echo-free' }, { id: 'error-code-once' }, { id: 'reachable-error-code' }, { id: 'error-navigation' }, { id: 'explicit-addressing' }, { id: 'operation-only-write' }],
  create_page: [{ id: 'echo-free' }, { id: 'error-code-once' }, { id: 'reachable-error-code' }, { id: 'error-navigation' }, { id: 'operation-only-write' }],
  create_patch: [{ id: 'echo-free' }, { id: 'error-code-once' }, { id: 'reachable-error-code' }, { id: 'error-navigation' }, { id: 'operation-only-write' }],
  create_plan: [{ id: 'echo-free' }, { id: 'error-code-once' }, { id: 'reachable-error-code' }, { id: 'error-navigation' }, { id: 'operation-only-write' }],
  create_tag: [{ id: 'echo-free' }, { id: 'error-code-once' }, { id: 'reachable-error-code' }, { id: 'error-navigation' }, { id: 'explicit-addressing' }, { id: 'operation-only-write' }],
  create_thread: [{ id: 'echo-free' }, { id: 'error-code-once' }, { id: 'reachable-error-code' }, { id: 'error-navigation' }],
  delete_entities: [{ id: 'echo-free' }, { id: 'error-code-once' }, { id: 'reachable-error-code' }, { id: 'error-navigation' }, { id: 'explicit-addressing' }, { id: 'destructive-declared' }, { id: 'operation-only-write' }],
  delete_page: [{ id: 'echo-free' }, { id: 'error-code-once' }, { id: 'reachable-error-code' }, { id: 'error-navigation' }, { id: 'destructive-declared' }, { id: 'operation-only-write' }],
  delete_tag: [{ id: 'echo-free' }, { id: 'error-code-once' }, { id: 'reachable-error-code' }, { id: 'error-navigation' }, { id: 'explicit-addressing' }, { id: 'destructive-declared' }, { id: 'operation-only-write' }],
  delete_thread: [{ id: 'echo-free' }, { id: 'error-code-once' }, { id: 'reachable-error-code' }, { id: 'error-navigation' }, { id: 'destructive-declared' }],
  describe_types: [{ id: 'error-code-once' }, { id: 'reachable-error-code' }, { id: 'error-navigation' }, { id: 'echo-free', exclusion: 'nie mutuje' }, { id: 'project-addressing' }],
  execute_plan: [{ id: 'echo-free' }, { id: 'error-code-once' }, { id: 'reachable-error-code' }, { id: 'error-navigation' }],
  find_references: [{ id: 'echo-free' }, { id: 'error-code-once' }, { id: 'reachable-error-code' }, { id: 'error-navigation' }, { id: 'explicit-addressing' }, { id: 'project-addressing' }],
  fork_writing_style: [{ id: 'echo-free' }, { id: 'error-code-once' }, { id: 'reachable-error-code' }, { id: 'error-navigation' }],
  // 2.1.193 (M21 `01ytpznn`, M23 `m23mcp01`, M36 `pfinrsol`) — the brief and patch
  // reads cite `project-addressing` excluded, as the plan reads do.
  get_brief: [{ id: 'echo-free' }, { id: 'error-code-once' }, { id: 'reachable-error-code' }, { id: 'error-navigation' }, { id: 'explicit-addressing' }, { id: 'project-addressing', exclusion: ARTIFACT_READ_PROJECT_EXCLUSION }],
  get_brief_version: [{ id: 'echo-free' }, { id: 'error-code-once' }, { id: 'reachable-error-code' }, { id: 'error-navigation' }, { id: 'explicit-addressing' }, { id: 'project-addressing', exclusion: ARTIFACT_READ_PROJECT_EXCLUSION }],
  get_entities: [{ id: 'error-code-once' }, { id: 'reachable-error-code' }, { id: 'error-navigation' }, { id: 'echo-free', exclusion: 'nie mutuje' }, { id: 'project-addressing' }],
  get_field_content: [{ id: 'error-code-once' }, { id: 'reachable-error-code' }, { id: 'error-navigation' }, { id: 'echo-free', exclusion: 'nie mutuje' }, { id: 'project-addressing' }],
  get_page: [{ id: 'error-code-once' }, { id: 'reachable-error-code' }, { id: 'error-navigation' }, { id: 'echo-free', exclusion: 'nie mutuje' }, { id: 'project-addressing' }],
  get_page_link_counts: [{ id: 'echo-free' }, { id: 'error-code-once' }, { id: 'reachable-error-code' }, { id: 'error-navigation' }],
  get_page_outline: [{ id: 'error-code-once' }, { id: 'reachable-error-code' }, { id: 'error-navigation' }, { id: 'echo-free', exclusion: 'nie mutuje' }, { id: 'project-addressing' }],
  get_patch: [{ id: 'echo-free' }, { id: 'error-code-once' }, { id: 'reachable-error-code' }, { id: 'error-navigation' }, { id: 'explicit-addressing' }, { id: 'project-addressing', exclusion: ARTIFACT_READ_PROJECT_EXCLUSION }],
  // 2.1.193 (M36 `pfinrsol`, `9p8nltkf`) — the plan reads cite `project-addressing`
  // as an exclusion: the internal channel reaches only the plan bound to the thread's work.
  get_plan: [{ id: 'echo-free' }, { id: 'error-code-once' }, { id: 'reachable-error-code' }, { id: 'error-navigation' }, { id: 'explicit-addressing' }, { id: 'project-addressing', exclusion: ARTIFACT_READ_PROJECT_EXCLUSION }],
  get_plan_version: [{ id: 'echo-free' }, { id: 'error-code-once' }, { id: 'reachable-error-code' }, { id: 'error-navigation' }, { id: 'explicit-addressing' }, { id: 'project-addressing', exclusion: ARTIFACT_READ_PROJECT_EXCLUSION }],
  get_sections: [{ id: 'error-code-once' }, { id: 'reachable-error-code' }, { id: 'error-navigation' }, { id: 'echo-free', exclusion: 'nie mutuje' }, { id: 'project-addressing' }],
  get_static_file: [{ id: 'echo-free' }, { id: 'error-code-once' }, { id: 'reachable-error-code' }, { id: 'error-navigation' }, { id: 'explicit-addressing' }],
  get_todo_counts: [{ id: 'echo-free' }, { id: 'error-code-once' }, { id: 'reachable-error-code' }, { id: 'error-navigation' }, { id: 'explicit-addressing' }],
  link_dto: [{ id: 'echo-free' }, { id: 'error-code-once' }, { id: 'reachable-error-code' }, { id: 'error-navigation' }, { id: 'explicit-addressing' }, { id: 'operation-only-write' }],
  list_brief_versions: [{ id: 'echo-free' }, { id: 'error-code-once' }, { id: 'reachable-error-code' }, { id: 'error-navigation' }, { id: 'explicit-addressing' }, { id: 'project-addressing', exclusion: ARTIFACT_READ_PROJECT_EXCLUSION }],
  list_briefs: [{ id: 'echo-free' }, { id: 'error-code-once' }, { id: 'reachable-error-code' }, { id: 'error-navigation' }, { id: 'project-addressing', exclusion: ARTIFACT_LIST_PROJECT_EXCLUSION }],
  list_entities: [{ id: 'error-code-once' }, { id: 'reachable-error-code' }, { id: 'error-navigation' }, { id: 'echo-free', exclusion: 'nie mutuje' }, { id: 'project-addressing' }],
  list_exposed_projects: [{ id: 'echo-free' }, { id: 'error-code-once' }, { id: 'reachable-error-code' }, { id: 'error-navigation' }],
  list_page_links: [{ id: 'echo-free' }, { id: 'error-code-once' }, { id: 'reachable-error-code' }, { id: 'error-navigation' }, { id: 'explicit-addressing' }],
  list_pages: [{ id: 'error-code-once' }, { id: 'reachable-error-code' }, { id: 'error-navigation' }, { id: 'echo-free', exclusion: 'nie mutuje' }, { id: 'project-addressing' }],
  list_patches: [{ id: 'echo-free' }, { id: 'error-code-once' }, { id: 'reachable-error-code' }, { id: 'error-navigation' }, { id: 'project-addressing', exclusion: ARTIFACT_LIST_PROJECT_EXCLUSION }],
  list_plan_versions: [{ id: 'echo-free' }, { id: 'error-code-once' }, { id: 'reachable-error-code' }, { id: 'error-navigation' }, { id: 'explicit-addressing' }, { id: 'project-addressing', exclusion: ARTIFACT_READ_PROJECT_EXCLUSION }],
  list_plans: [
    { id: 'echo-free' },
    { id: 'error-code-once' },
    { id: 'reachable-error-code' },
    { id: 'error-navigation' },
    { id: 'project-addressing', exclusion: ARTIFACT_LIST_PROJECT_EXCLUSION },
  ],
  list_projects: [{ id: 'echo-free' }, { id: 'error-code-once' }, { id: 'reachable-error-code' }, { id: 'error-navigation' }],
  list_skills: [{ id: 'error-code-once' }, { id: 'reachable-error-code' }, { id: 'error-navigation' }, { id: 'echo-free', exclusion: 'nie mutuje' }],
  list_tags: [{ id: 'error-code-once' }, { id: 'reachable-error-code' }, { id: 'error-navigation' }, { id: 'echo-free', exclusion: 'nie mutuje' }, { id: 'project-addressing' }],
  list_threads: [{ id: 'echo-free' }, { id: 'error-code-once' }, { id: 'reachable-error-code' }, { id: 'error-navigation' }],
  list_todos: [{ id: 'echo-free' }, { id: 'error-code-once' }, { id: 'reachable-error-code' }, { id: 'error-navigation' }, { id: 'explicit-addressing' }],
  load_skill_file: [{ id: 'error-code-once' }, { id: 'reachable-error-code' }, { id: 'error-navigation' }, { id: 'echo-free', exclusion: 'nie mutuje' }],
  mark_brief_implemented: [{ id: 'echo-free' }, { id: 'error-code-once' }, { id: 'reachable-error-code' }, { id: 'error-navigation' }, { id: 'explicit-addressing' }, { id: 'operation-only-write' }],
  mark_patch_applied: [{ id: 'echo-free' }, { id: 'error-code-once' }, { id: 'reachable-error-code' }, { id: 'error-navigation' }, { id: 'explicit-addressing' }, { id: 'operation-only-write' }],
  // 2.2.47 — the `mark-patch-rejected` record's `reguly`.
  mark_patch_rejected: [{ id: 'echo-free' }, { id: 'error-code-once' }, { id: 'reachable-error-code' }, { id: 'error-navigation' }, { id: 'explicit-addressing' }, { id: 'operation-only-write' }],
  mark_plan_applied: [{ id: 'echo-free' }, { id: 'error-code-once' }, { id: 'reachable-error-code' }, { id: 'error-navigation' }, { id: 'explicit-addressing' }, { id: 'operation-only-write' }],
  move_page: [{ id: 'echo-free' }, { id: 'error-code-once' }, { id: 'reachable-error-code' }, { id: 'error-navigation' }, { id: 'destructive-declared' }, { id: 'operation-only-write' }],
  overview: [{ id: 'error-code-once' }, { id: 'reachable-error-code' }, { id: 'error-navigation' }, { id: 'echo-free', exclusion: 'nie mutuje' }, { id: 'project-addressing' }],
  release_create: [{ id: 'error-code-once' }, { id: 'reachable-error-code' }, { id: 'error-navigation' }, { id: 'echo-free' }],
  release_diff: [{ id: 'error-code-once' }, { id: 'reachable-error-code' }, { id: 'error-navigation' }, { id: 'echo-free', exclusion: 'nie mutuje' }],
  release_list: [{ id: 'error-code-once' }, { id: 'reachable-error-code' }, { id: 'error-navigation' }, { id: 'echo-free', exclusion: 'nie mutuje' }],
  release_restore: [{ id: 'destructive-declared' }, { id: 'operation-only-write' }, { id: 'error-code-once' }, { id: 'reachable-error-code' }, { id: 'error-navigation' }, { id: 'echo-free' }],
  release_show: [{ id: 'error-code-once' }, { id: 'reachable-error-code' }, { id: 'error-navigation' }, { id: 'echo-free', exclusion: 'nie mutuje' }],
  release_update: [{ id: 'error-code-once' }, { id: 'reachable-error-code' }, { id: 'error-navigation' }, { id: 'echo-free' }],
  // 2.1.97 (M56 `a6jfkb91`) — the shadow rejection.
  reject_shadow: [{ id: 'destructive-declared' }, { id: 'error-code-once' }, { id: 'reachable-error-code' }, { id: 'error-navigation' }, { id: 'echo-free' }],
  resolve_identity: [{ id: 'error-code-once' }, { id: 'reachable-error-code' }, { id: 'error-navigation' }, { id: 'echo-free', exclusion: 'nie mutuje' }, { id: 'project-addressing' }],
  restore_entity_version: [{ id: 'echo-free' }, { id: 'error-code-once' }, { id: 'reachable-error-code' }, { id: 'error-navigation' }, { id: 'explicit-addressing' }, { id: 'destructive-declared' }, { id: 'operation-only-write' }],
  run_remote: [{ id: 'error-code-once' }, { id: 'reachable-error-code' }, { id: 'error-navigation' }, { id: 'echo-free' }, { id: 'explicit-addressing' }],
  get_run: [{ id: 'error-code-once' }, { id: 'reachable-error-code' }, { id: 'error-navigation' }, { id: 'echo-free' }, { id: 'explicit-addressing' }],
  cancel_run: [{ id: 'error-code-once' }, { id: 'reachable-error-code' }, { id: 'error-navigation' }, { id: 'echo-free' }, { id: 'explicit-addressing' }],
  // 2.1.124 (M55) — the window of the workspace's Remote Runs.
  list_runs: [{ id: 'error-code-once' }, { id: 'reachable-error-code' }, { id: 'error-navigation' }, { id: 'echo-free', exclusion: 'nie mutuje' }],
  // 2.1.114 (M66 `vk0kul02`) — the start and the stop of a workflow run.
  // 2.1.193 (spec-operations `run-workflow`, `stop-workflow`): the `internal` channel of
  // `dispatch-tools` takes `project` — the dispatch variant of `project-addressing`.
  run_workflow: [{ id: 'error-code-once' }, { id: 'reachable-error-code' }, { id: 'error-navigation' }, { id: 'echo-free' }, { id: 'explicit-addressing' }, { id: 'project-addressing' }],
  stop_workflow: [{ id: 'error-code-once' }, { id: 'reachable-error-code' }, { id: 'error-navigation' }, { id: 'echo-free' }, { id: 'explicit-addressing' }, { id: 'project-addressing' }],
  // 2.1.198 (M66 `vk0kul02`) — the two reads of a workflow run, class `read`.
  get_run_overview: [
    { id: 'error-code-once' },
    { id: 'reachable-error-code' },
    { id: 'error-navigation' },
    { id: 'echo-free' },
    {
      id: 'explicit-addressing',
      exclusion:
        'narzędzie workflow-tools bierze przebieg z przypięcia kroku wątku, bo agent kontekstowy węzła pracuje dokładnie w jednym przebiegu; narzędzie dispatch-tools adresuje przebieg jawnie',
    },
    { id: 'project-addressing' },
  ],
  get_run_diff: [
    { id: 'error-code-once' },
    { id: 'reachable-error-code' },
    { id: 'error-navigation' },
    { id: 'echo-free' },
    {
      id: 'explicit-addressing',
      exclusion: 'kanał internal bierze przebieg z przypięcia kroku wątku, bo agent kontekstowy węzła pracuje dokładnie w jednym przebiegu',
    },
  ],
  // 2.2.10 (spec-operation `get-run-input`, M66 `vk0kul02`) — the read of the run's input.
  get_run_input: [
    { id: 'echo-free' },
    { id: 'error-code-once' },
    { id: 'reachable-error-code' },
    { id: 'error-navigation' },
    {
      id: 'explicit-addressing',
      exclusion:
        'przebieg i jego wejście bierze z przypięcia kroku wątku, bo agent kontekstowy węzła pracuje dokładnie w jednym przebiegu o jednym wejściu',
    },
    { id: 'project-addressing', exclusion: 'projekt wejścia zapisał start przebiegu w jego pliku; wołający go nie wskazuje' },
  ],
  // 2.2.10 (spec-operation `get-my-step`, M66 `vk0kul02`) — the node's read of its instance.
  get_my_step: [
    { id: 'echo-free' },
    { id: 'error-code-once' },
    { id: 'reachable-error-code' },
    { id: 'error-navigation' },
    {
      id: 'explicit-addressing',
      exclusion: 'instancję bierze z przypięcia kroku wątku, bo agent kontekstowy węzła wykonuje dokładnie jedną instancję',
    },
  ],
  // 2.2.10 (spec-operation `submit-result`, M66 `vk0kul02`) — the node's hand-over of its result.
  // `echo-free` is not cited: the record does not cite it.
  submit_result: [
    { id: 'error-code-once' },
    { id: 'reachable-error-code' },
    { id: 'error-navigation' },
    {
      id: 'explicit-addressing',
      exclusion: 'instancję bierze z przypięcia kroku wątku, bo agent kontekstowy węzła oddaje wynik dokładnie jednej instancji',
    },
  ],
  // 2.2.10 (spec-operation `validate-result`, M66 `vk0kul02`) — the node's check of a draft
  // result, the same schema as `submit_result`, without handing it over.
  validate_result: [
    { id: 'error-code-once' },
    { id: 'reachable-error-code' },
    { id: 'error-navigation' },
    { id: 'echo-free', exclusion: 'nie mutuje' },
  ],
  // 2.2.8 (brief §4.3; spec-operations `get-dependencies`, `list-commands`, `run-command`) —
  // the implementation tools of a brief_implementation node.
  get_dependencies: [{ id: 'error-code-once' }, { id: 'reachable-error-code' }, { id: 'error-navigation' }, { id: 'echo-free', exclusion: 'nie mutuje' }],
  list_commands: [{ id: 'error-code-once' }, { id: 'reachable-error-code' }, { id: 'error-navigation' }, { id: 'echo-free', exclusion: 'nie mutuje' }],
  // 2.2.47 (spec-operation `run-command`): `run` is the only echo of input.
  run_command: [
    { id: 'error-code-once' },
    { id: 'reachable-error-code' },
    { id: 'error-navigation' },
    {
      id: 'echo-free',
      exclusion:
        '`run` jest jedynym echem wejścia: tylko z niego agent wyczyta, jakie słowa faktycznie biegły po cytowaniu i pominięciu parametrów bez wartości',
    },
  ],
  // 2.2.47 (spec-operation `get-command-output`): the read of run_command's retained output.
  get_command_output: [{ id: 'echo-free' }, { id: 'error-code-once' }, { id: 'reachable-error-code' }, { id: 'error-navigation' }],
  run_turn: [{ id: 'echo-free' }, { id: 'error-code-once' }, { id: 'reachable-error-code' }, { id: 'error-navigation' }, { id: 'explicit-addressing' }],
  search_entities: [{ id: 'error-code-once' }, { id: 'reachable-error-code' }, { id: 'error-navigation' }, { id: 'echo-free', exclusion: 'nie mutuje' }, { id: 'project-addressing' }],
  search_link_targets: [{ id: 'echo-free' }, { id: 'error-code-once' }, { id: 'reachable-error-code' }, { id: 'error-navigation' }, { id: 'explicit-addressing' }],
  search_pages: [{ id: 'error-code-once' }, { id: 'reachable-error-code' }, { id: 'error-navigation' }, { id: 'echo-free', exclusion: 'nie mutuje' }, { id: 'project-addressing' }],
  // 2.1.98 (M56 `m3ygqn8g`) — the conflict preview.
  shadow_conflict: [{ id: 'error-code-once' }, { id: 'reachable-error-code' }, { id: 'error-navigation' }, { id: 'echo-free', exclusion: 'nie mutuje' }],
  shadow_diff: [{ id: 'error-code-once' }, { id: 'reachable-error-code' }, { id: 'error-navigation' }, { id: 'echo-free', exclusion: 'nie mutuje' }],
  // 2.1.106 (M56) — the preview of a file outside the specification.
  shadow_file_diff: [{ id: 'error-code-once' }, { id: 'reachable-error-code' }, { id: 'error-navigation' }, { id: 'echo-free', exclusion: 'nie mutuje' }],
  // 2.1.193 (M46 `4sbakmtp`) — the delegation takes `project`; the record cites
  // `project-addressing` excluded: the target project settles the context release (M31).
  spawn_child_turn: [
    { id: 'echo-free' },
    { id: 'error-code-once' },
    { id: 'reachable-error-code' },
    { id: 'error-navigation' },
    { id: 'explicit-addressing' },
    {
      id: 'project-addressing',
      exclusion:
        'operacja tury, nie odczytu; projekt celu rozstrzyga wydanie kontekstu dla zlecenia (M31), bez kroku dopuszczalności odczytu',
    },
    // 2.1.199 (M43 `j9aeyfam`) — the delegation is refused from a turn in effective plan mode.
    { id: 'plan-mode-delegation' },
  ],
  tag_entity: [{ id: 'echo-free' }, { id: 'error-code-once' }, { id: 'reachable-error-code' }, { id: 'error-navigation' }, { id: 'explicit-addressing' }, { id: 'operation-only-write' }],
  unlink_dto: [{ id: 'echo-free' }, { id: 'error-code-once' }, { id: 'reachable-error-code' }, { id: 'error-navigation' }, { id: 'explicit-addressing' }, { id: 'operation-only-write' }],
  untag_entity: [{ id: 'echo-free' }, { id: 'error-code-once' }, { id: 'reachable-error-code' }, { id: 'error-navigation' }, { id: 'explicit-addressing' }, { id: 'operation-only-write' }],
  update_brief: [{ id: 'echo-free' }, { id: 'error-code-once' }, { id: 'reachable-error-code' }, { id: 'error-navigation' }, { id: 'explicit-addressing' }, { id: 'destructive-declared' }, { id: 'operation-only-write' }],
  update_entities: [{ id: 'echo-free' }, { id: 'error-code-once' }, { id: 'reachable-error-code' }, { id: 'error-navigation' }, { id: 'explicit-addressing' }, { id: 'operation-only-write' }],
  update_page: [{ id: 'echo-free' }, { id: 'error-code-once' }, { id: 'reachable-error-code' }, { id: 'error-navigation' }, { id: 'destructive-declared' }, { id: 'operation-only-write' }, { id: 'literal-match' }, { id: 'match-count-declared' }, { id: 'edit-set-not-procedure' }, { id: 'replacements-returned' }, { id: 'diff-field-names' }],
  update_plan: [{ id: 'echo-free' }, { id: 'error-code-once' }, { id: 'reachable-error-code' }, { id: 'error-navigation' }, { id: 'explicit-addressing' }, { id: 'destructive-declared' }, { id: 'operation-only-write' }, { id: 'literal-match' }, { id: 'match-count-declared' }, { id: 'edit-set-not-procedure' }, { id: 'replacements-returned' }, { id: 'diff-field-names' }, { id: 'rename-heading-only' }, { id: 'claimed-spans-disjoint' }, { id: 'insertion-order' }, { id: 'delete-exclusive' }, { id: 'one-action-per-anchor' }],
  update_sections: [{ id: 'echo-free' }, { id: 'destructive-declared' }, { id: 'error-code-once' }, { id: 'reachable-error-code' }, { id: 'error-navigation' }, { id: 'operation-only-write' }, { id: 'literal-match' }, { id: 'match-count-declared' }, { id: 'edit-set-not-procedure' }, { id: 'replacements-returned' }, { id: 'diff-field-names' }, { id: 'rename-heading-only' }, { id: 'claimed-spans-disjoint' }, { id: 'insertion-order' }, { id: 'delete-exclusive' }, { id: 'one-action-per-anchor' }],
  update_skill_file: [{ id: 'echo-free' }, { id: 'error-code-once' }, { id: 'reachable-error-code' }, { id: 'error-navigation' }, { id: 'literal-match' }, { id: 'match-count-declared' }, { id: 'edit-set-not-procedure' }, { id: 'diff-field-names' }, { id: 'replacements-returned', exclusion: 'zwrotka niesie adres i hash pliku, liczby podmian nie' }, { id: 'operation-only-write', exclusion: 'zapis wbudowanym narzędziem do korzenia `skills` jest akceptowany' }],
  update_tag: [{ id: 'echo-free' }, { id: 'error-code-once' }, { id: 'reachable-error-code' }, { id: 'error-navigation' }, { id: 'explicit-addressing' }, { id: 'operation-only-write' }],
};
