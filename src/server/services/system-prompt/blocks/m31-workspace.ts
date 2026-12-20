import { attrs, hasServer, selfClose } from '../glue.js';
import type { PeerProject, PromptBlock } from '../types.js';

/* M31 — Workspace: the peers `ask` can consult, with the address to pass. */

/**
 * 2.2.8 (M31 `qtqqqwfp`, brief §5.3): the peers `<workspace_projects>` lists —
 * only those toward which the turn has some cell (levels 1, 2, 4 and 5 of the
 * access evaluation, `cellsToward`). A peer without one is left out; with none
 * left the list is empty and the block is not emitted. Which cells pass is the
 * project type's modes toward others (level 1) and the relation (level 2): an
 * `open` cell passes toward every peer the relation does not deny, a `pick`
 * cell (e.g. the Agent type's reads and dispatches) only toward a peer an
 * access entry connects, a `none` cell toward no peer.
 */
export function connectedPeers(
  peers: readonly PeerProject[],
  cellsToward: (projectId: string) => readonly string[],
): PeerProject[] {
  return peers.filter((p) => cellsToward(p.id).length > 0);
}

/**
 * 0.1.58: discovery block listing workspace peers the agent may consult via
 * `c4s-tools.ask`. The current project is excluded upstream.
 *
 * This is the prompt's model block: it carries exactly what a parameter
 * requires and nothing that is obtainable some other way.
 *
 * 2.1.0 — `id` is the project's ONLY address: the readable registry id, unique
 * in the workspace, which `ask({ project })` resolves and nothing else does.
 * `name` is the peer's own label and never a selector. The `path` attribute and
 * the path-based disambiguation of peers sharing a name are gone: ids cannot
 * collide inside a workspace, and a directory must never reach the agent.
 *
 * 2.1.77 (template `szablon-workspace-projects`, M31 `gofah0an`): every peer
 * carries `type="…"` — the slug of its project type from the copy in its
 * registry record, written verbatim (an unknown slug too: the peer stays, since
 * consultation serves every type). The 2.1.9 `skill="exposed"` marker is gone;
 * one line says a peer of type skill or writing-style can be attached in project
 * settings by its skill name, which is not its id.
 */
function buildWorkspaceProjects(workspaceName: string, peers: PeerProject[]): string {
  const lines = [`<workspace_projects ${attrs({ workspace: workspaceName })}>`];
  for (const p of peers) {
    lines.push(
      `  ${selfClose(
        'peer',
        attrs({ id: p.id, name: p.name, description: p.description, type: p.type }),
      )}`,
    );
  }
  lines.push(
    `  Pass a peer's \`id\` as the \`project\` argument of \`ask\` — it is the only address of a project. \`name\` is the peer's own label for itself and is NOT an address. A peer of type skill or writing-style can also be connected as a skill in project settings; its skill name is not its id.`,
    `</workspace_projects>`,
  );
  return lines.join('\n');
}

export const M31_PROMPT_BLOCKS: readonly PromptBlock[] = [
  {
    name: 'workspace_projects',
    // Gated on the SERVER being mounted rather than on a flag beside it: the
    // block exists to make `ask`'s `project` argument constructible, so it is
    // wanted exactly when `ask` is reachable.
    render: (c) =>
      hasServer(c.mcpInventory, 'c4s-tools') && c.workspaceProjects.length > 0
        ? buildWorkspaceProjects(c.workspaceName ?? '', c.workspaceProjects)
        : null,
  },
];
