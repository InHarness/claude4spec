/**
 * 2.2.8 (L3 `g8adono9`, M43 `l3route0`, brief §4.2) — each host catalog row's
 * cell and targets, from its `spec-operation` record: `przedmiot`, `dzialanie`,
 * `cele` and `towarzyszy`. Keyed by canonical name and attached by
 * `registerCoreOperations()` (`registerRow`), as `operation-rules.ts` attaches
 * `reguly`: the four fields are one table because a row states them nowhere
 * else, so they cannot drift from a second copy.
 *
 * Every host row has an entry, and `registerRow` refuses a host row without
 * one. A plugin row (`contributedBy: 'plugin'`) is not in this table: a plugin
 * operation declares its action itself, and its subject is the entities.
 *
 * `cele` names one element per project-pointing parameter (`project`,
 * `specProject`, `origin.spec`, …) with the cell the access evaluation checks
 * in that project; `[]` when the operation acts only on its own project. A
 * target parameter is never a root id, an artifact path, a host or a filter.
 * `towarzyszy` is the canonical name of the dispatching operation this read or
 * list serves (rule `companion-operation`, M43 `1bym2p10`), or `null`.
 */

import type { SubjectId } from '../../shared/subjects.js';
import type { OperationAction, OperationTarget } from './catalog.js';

export interface OperationCell {
  readonly przedmiot: SubjectId;
  readonly dzialanie: OperationAction;
  readonly cele: readonly OperationTarget[];
  readonly towarzyszy: string | null;
}

const cell = (
  przedmiot: SubjectId,
  dzialanie: OperationAction,
  cele: readonly OperationTarget[] = [],
  towarzyszy: string | null = null,
): OperationCell => ({ przedmiot, dzialanie, cele, towarzyszy });

const target = (parametr: string, przedmiot: SubjectId, dzialanie: OperationAction): OperationTarget => ({
  dzialanie,
  parametr,
  przedmiot,
});

/** `project → pages:read` — the project-addressed page reads. */
const PAGES_READ_PROJECT = [target('project', 'pages', 'read')];
/** `project → entities:read` — the project-addressed entity reads. */
const ENTITIES_READ_PROJECT = [target('project', 'entities', 'read')];
/** `specProject → releases:read` — the code project's reads over a spec project. */
const RELEASES_READ_SPEC_PROJECT = [target('specProject', 'releases', 'read')];

export const OPERATION_CELLS: Readonly<Record<string, OperationCell>> = {
  // ── threads ─────────────────────────────────────────────────────────────
  abort_turn: cell('threads', 'dispatch'),
  run_turn: cell('threads', 'dispatch'),
  spawn_child_turn: cell('threads', 'dispatch', [target('project', 'threads', 'dispatch')]),
  create_thread: cell('threads', 'write'),
  delete_thread: cell('threads', 'write'),
  execute_plan: cell('threads', 'write'),
  list_threads: cell('threads', 'read'),

  // ── shadows ─────────────────────────────────────────────────────────────
  accept_shadow: cell('shadows', 'write'),
  reject_shadow: cell('shadows', 'write'),
  shadow_conflict: cell('shadows', 'read'),
  shadow_diff: cell('shadows', 'read'),
  shadow_file_diff: cell('shadows', 'read'),

  // ── consultations ───────────────────────────────────────────────────────
  ask: cell('consultations', 'dispatch', [target('project', 'consultations', 'dispatch')]),

  // ── remote-runs ─────────────────────────────────────────────────────────
  cancel_run: cell('remote-runs', 'dispatch'),
  run_remote: cell('remote-runs', 'dispatch', [
    target('workflow', 'workflow', 'dispatch'),
    target('projectId', 'workflow-runs', 'dispatch'),
  ]),
  /**
   * Brief §4.2, record `get-run`: the companion read of `run_remote`
   * (`remote-runs:read`). Its effect `db` is the derived index the read-effect
   * rule admits. As a read it passes plan mode's cell modifier (M44
   * `sf7rtxwi`): a companion stays in plan mode (brief §10.1). `run-tools` is mounted by
   * `chat` alone, which admits both `read` and `runs`, so no profile's tool
   * set changes.
   */
  get_run: cell('remote-runs', 'read', [], 'run_remote'),
  list_runs: cell('remote-runs', 'read'),

  // ── pages ───────────────────────────────────────────────────────────────
  check_consistency: cell('pages', 'read', PAGES_READ_PROJECT),
  get_page: cell('pages', 'read', PAGES_READ_PROJECT),
  get_page_outline: cell('pages', 'read', PAGES_READ_PROJECT),
  get_sections: cell('pages', 'read', PAGES_READ_PROJECT),
  list_pages: cell('pages', 'read', PAGES_READ_PROJECT),
  overview: cell('pages', 'read', PAGES_READ_PROJECT),
  search_pages: cell('pages', 'read', PAGES_READ_PROJECT),
  get_page_link_counts: cell('pages', 'read'),
  get_static_file: cell('pages', 'read'),
  get_todo_counts: cell('pages', 'read'),
  list_page_links: cell('pages', 'read'),
  list_todos: cell('pages', 'read'),
  search_link_targets: cell('pages', 'read'),
  create_page: cell('pages', 'write'),
  delete_page: cell('pages', 'write'),
  move_page: cell('pages', 'write'),
  update_page: cell('pages', 'write'),
  update_sections: cell('pages', 'write'),

  // ── entities ────────────────────────────────────────────────────────────
  describe_types: cell('entities', 'read', ENTITIES_READ_PROJECT),
  find_references: cell('entities', 'read', ENTITIES_READ_PROJECT),
  get_entities: cell('entities', 'read', ENTITIES_READ_PROJECT),
  get_field_content: cell('entities', 'read', ENTITIES_READ_PROJECT),
  list_entities: cell('entities', 'read', ENTITIES_READ_PROJECT),
  list_tags: cell('entities', 'read', ENTITIES_READ_PROJECT),
  resolve_identity: cell('entities', 'read', ENTITIES_READ_PROJECT),
  search_entities: cell('entities', 'read', ENTITIES_READ_PROJECT),
  create_entities: cell('entities', 'write'),
  update_entities: cell('entities', 'write'),
  delete_entities: cell('entities', 'write'),
  create_tag: cell('entities', 'write'),
  update_tag: cell('entities', 'write'),
  delete_tag: cell('entities', 'write'),
  tag_entity: cell('entities', 'write'),
  untag_entity: cell('entities', 'write'),
  restore_entity_version: cell('entities', 'write'),

  // ── briefs ──────────────────────────────────────────────────────────────
  get_brief: cell('briefs', 'read'),
  get_brief_version: cell('briefs', 'read'),
  list_briefs: cell('briefs', 'read'),
  list_brief_versions: cell('briefs', 'read'),
  create_brief: cell('briefs', 'write', [target('origin.spec', 'releases', 'read')]),
  // 2.2.36 (spec-operation `update-brief`): the founding call's optional origin
  // reads the releases of the specification named in `origin.spec`.
  update_brief: cell('briefs', 'write', [target('origin.spec', 'releases', 'read')]),
  mark_brief_implemented: cell('briefs', 'write'),

  // ── patches ─────────────────────────────────────────────────────────────
  get_patch: cell('patches', 'read'),
  list_patches: cell('patches', 'read', [], 'spawn_child_turn'),
  create_patch: cell('patches', 'write', [target('specProject', 'patches', 'write')]),
  mark_patch_applied: cell('patches', 'write'),
  // 2.2.47 (spec-operation `mark-patch-rejected`).
  mark_patch_rejected: cell('patches', 'write'),

  // ── plans ───────────────────────────────────────────────────────────────
  get_plan: cell('plans', 'read'),
  get_plan_version: cell('plans', 'read'),
  list_plan_versions: cell('plans', 'read'),
  list_plans: cell('plans', 'read', [], 'spawn_child_turn'),
  create_plan: cell('plans', 'write'),
  update_plan: cell('plans', 'write'),
  mark_plan_applied: cell('plans', 'write'),

  // ── sources ─────────────────────────────────────────────────────────────
  get_code_file: cell('sources', 'read'),
  get_code_blame: cell('sources', 'read'),
  get_code_commit: cell('sources', 'read'),
  get_code_diff: cell('sources', 'read'),
  list_code_commits: cell('sources', 'read'),
  list_code_refs: cell('sources', 'read'),
  list_code_tree: cell('sources', 'read'),
  search_code: cell('sources', 'read'),
  get_dependencies: cell('sources', 'read'),
  write_code_file: cell('sources', 'write'),
  smart_replace: cell('sources', 'write'),
  move_code_file: cell('sources', 'write'),
  delete_code_file: cell('sources', 'write'),

  // ── commands ────────────────────────────────────────────────────────────
  list_commands: cell('commands', 'read'),
  run_command: cell('commands', 'dispatch'),
  /** 2.2.47 (record `get-command-output`): the companion read of `run_command`'s retained output. */
  get_command_output: cell('commands', 'read', [], 'run_command'),

  // ── releases ────────────────────────────────────────────────────────────
  release_list: cell('releases', 'read'),
  release_show: cell('releases', 'read'),
  release_diff: cell('releases', 'read'),
  release_create: cell('releases', 'write'),
  release_update: cell('releases', 'write'),
  release_restore: cell('releases', 'write'),
  get_spec_project_scope: cell('releases', 'read', RELEASES_READ_SPEC_PROJECT),
  spec_project_release_diff: cell('releases', 'read', RELEASES_READ_SPEC_PROJECT),
  spec_project_release_show: cell('releases', 'read', RELEASES_READ_SPEC_PROJECT),

  // ── skills ──────────────────────────────────────────────────────────────
  list_skills: cell('skills', 'read'),
  load_skill_file: cell('skills', 'read', [target('slug', 'skills', 'read')]),
  update_skill_file: cell('skills', 'write'),
  fork_writing_style: cell('skills', 'write'),

  // ── workflow ────────────────────────────────────────────────────────────
  get_workflow_description: cell('workflow', 'read'),
  get_workflow_nodes: cell('workflow', 'read'),
  get_workflow_overview: cell('workflow', 'read'),
  edit_workflow_description: cell('workflow', 'write'),
  update_workflow_description: cell('workflow', 'write'),
  import_workflow_template: cell('workflow', 'write'),

  // ── workflow-runs ───────────────────────────────────────────────────────
  get_run_diff: cell('workflow-runs', 'read'),
  /**
   * 2.2.30 (M66 `7w38upm7`, `drq85i8v`): the overview reads a run's state —
   * workspace operational metadata — so its subject is `workflow-run-states`,
   * `open` in every project type; a relation `deny` turns it off toward one
   * target. Still a companion of `run_workflow`. The diff and the input show
   * project content and stay on `workflow-runs:read`.
   */
  get_run_overview: cell(
    'workflow-run-states',
    'read',
    [target('project', 'workflow-run-states', 'read')],
    'run_workflow',
  ),
  run_workflow: cell('workflow-runs', 'dispatch', [
    target('workflowProject', 'workflow', 'dispatch'),
    target('project', 'workflow-runs', 'dispatch'),
  ]),
  stop_workflow: cell('workflow-runs', 'dispatch', [target('project', 'workflow-runs', 'dispatch')]),
  /**
   * DECISION — the brief's §4.2 table does not list the node's own reads and
   * hand-over of a workflow run (`get_run_input`, `get_my_step`,
   * `submit_result`). Their subject is the run the node works in; the action
   * keeps the class the rows had (`read`, `read`, `write`), so no profile's
   * tool set changes.
   */
  get_run_input: cell('workflow-runs', 'read'),
  get_my_step: cell('workflow-runs', 'read'),
  submit_result: cell('workflow-runs', 'write'),

  // ── projects ────────────────────────────────────────────────────────────
  list_code_spec_projects: cell('projects', 'read'),
  list_exposed_projects: cell('projects', 'read'),
  list_projects: cell('projects', 'read'),
  list_workflows: cell('projects', 'read'),

  // ── host ────────────────────────────────────────────────────────────────
  list_workflow_node_types: cell('host', 'read'),
  list_workflow_templates: cell('host', 'read'),
  validate_result: cell('host', 'read'),
};
