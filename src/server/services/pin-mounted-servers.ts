/**
 * 2.1.176 (M66 `8icfbtzp`, M44 `7q3ny9bb`) — the servers a turn gets from its
 * thread's pin, not from the row: `workflow-tools` is part of the workflow
 * sub-thread's base set, mounted in every value of the registry, under its
 * owner's only condition — the thread has `workflow_step_pin`.
 *
 * 2.2.10 (M44 `7q3ny9bb`): the pin mounts them OUTSIDE the row's cells — the
 * exemption covers every tool of such a server, though each has an operation
 * record (`submit_result` of class `write`, cell `workflow-runs:write`). So the
 * profile gate of the turn does not filter their tools: they are outside the
 * cell filter, so plan mode does not narrow them, and `<claude4spec_plan_mode>`
 * (M48) skips them when it builds the "Call only with planMode: true" line. A
 * node in plan mode hands its result with `submit_result`. The guarantee that an engine tool writes
 * nothing but the run is its owner's (M66 `8icfbtzp`).
 *
 * Its own leaf module (the name, no imports) so the prompt composition can read
 * it without importing the turn assembly and the engine behind it. The literal
 * is the value of `WORKFLOW_TOOLS_SERVER` (`../mcp/workflow-tools.ts`); a test
 * holds the two equal.
 */
export const PIN_MOUNTED_SERVERS: readonly string[] = ['workflow-tools'];

/** Is `server` mounted by the step pin, outside the row's cells? */
export function isPinMountedServer(server: string): boolean {
  return PIN_MOUNTED_SERVERS.includes(server);
}
