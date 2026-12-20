/**
 * 2.2.18 (M31 L4, DTO `list-projects-response`): the payload of
 * `GET /api/workspace/projects` (endpoint `get-api-workspace-projects`) — the
 * `rest` channel of the `list_projects` operation. The same shape as the answer
 * of `workspace-tools · list_projects` in the `mcp` channel; it rides the
 * layer's `{ data }` envelope.
 *
 * No project directory, no project type, no pagination and no turn-cells
 * field — `cells` is carried only by the `internal` channel (a turn).
 */
export interface ListProjectsResponseItem {
  /** The project's only address — the `project` argument of `ask`, the `:id` of project routes. */
  id: string;
  /** Label from the project's `config.json`; absent when that file does not carry it or cannot be read. */
  name?: string;
  /** Description from the project's `config.json`; absent when unset or unreadable. */
  description?: string;
}

export interface ListProjectsResponse {
  /** Name of the workspace this server instance serves. */
  workspace: string;
  projects: ListProjectsResponseItem[];
}
