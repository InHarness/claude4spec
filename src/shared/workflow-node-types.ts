/**
 * 2.1.149 — M66 (Workflow Runs) — the client projection of the registry of
 * workflow node types (M66 `t7abl151`, spec-operation
 * `list-workflow-node-types`, endpoint `get-api-workflow-node-types`).
 *
 * Shared by the server and the client. Pure types, no I/O.
 */

/** The kind of a type (card field „Rodzaj”). */
export type WorkflowNodeTypeKind = 'container' | 'leaf' | 'end';

/**
 * dto `workflow-node-type-row` — one entry of the registry, in the order of the
 * index of types: its kind, the body field of a container and the fragment of
 * the card field „Pola”. The presentation is not projected.
 */
export interface WorkflowNodeTypeRow {
  /** The name of the type, as the field `type` of a description node holds it. */
  type: string;
  kind: WorkflowNodeTypeKind;
  /** The field a container holds its sub-graph in; present only for kind `container`. */
  bodyField?: string;
  /**
   * The JSON Schema fragment of the card field „Pola”, with `required` and
   * `additionalProperties: false`; its `$ref`s point at the response's `defs`.
   */
  fields: Record<string, unknown>;
}

/**
 * dto `workflow-node-types-response` — the `200` of
 * `GET /api/workflow-node-types`: the shared `$defs` of the description
 * envelope and one row per registry entry. Constant for the process, the same
 * in every project.
 */
export interface WorkflowNodeTypesResponse {
  /** The shared `$defs` of the envelope (`path`, `template`, `predicate`, `body`, `kebab`, `id`). */
  defs: Record<string, unknown>;
  /** One row per registry entry, in the order of the index of types. */
  types: WorkflowNodeTypeRow[];
}
