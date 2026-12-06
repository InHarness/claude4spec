import type { ExternalSkillContext } from './types.js';

/**
 * 0.2.13 item 29 — the "Server required — for every step" invariant, written
 * once and rendered into all shipped skills (four since 2.1.99).
 *
 * ## Why it exists
 *
 * Until 0.2.12 every one of these skills drew the same line for its reader:
 * some `c4s` commands need a running server, and some — `list-briefs`,
 * `get-brief`, `create-patch`, `resolve`, the `list-*` readers — do not, because
 * they read the specification off disk themselves. Each skill phrased it
 * differently ("filesystem-scoped", "do not need a server", "unlike the
 * read-only commands above"), and each phrasing was load-bearing: it told the
 * agent which failures were worth stopping for.
 *
 * Item 22 deleted that line. The `c4s` bin no longer opens the database or
 * reads a specification file, so there is no server-free subset left to name.
 * A skill that still names one is not merely out of date — it instructs the
 * agent to route around a `SERVER_NOT_RUNNING` it now cannot route around, and
 * the way an agent routes around a CLI it believes should have worked is by
 * reading the spec repo's files by hand, which every one of these skills
 * forbids in its opening paragraph.
 *
 * ## Why one constant rather than three passages
 *
 * The three skills previously said this in three wordings and drifted apart in
 * exactly the way the release's operation catalog exists to stop. One
 * declaration, three renderings — same shape, one scale down.
 *
 * Skills are generated on demand (Settings → ZIP, or `c4s install-skills`);
 * nothing refreshes them on server start. The copy under a code repo's
 * `.claude/skills/` is hand-editable and deliberately NEVER overwritten, so this
 * text landing here does not reach an existing installation — see the
 * release-contract test, which holds this repo's own copies to the same
 * invariant.
 */
// 2.1.14 (M22 `m22dserv`, page section `sws0pnrn`): one of the three blocks
// shared by the renderers, emitted verbatim — 2.1.99 (`k2neuedv`): all four. 2.1.58: three neighbouring
// codes — `WORKSPACE_NOT_REGISTERED` joins the two.
// ASSUMPTION:m22-dev-0002 — the brief-implementer and refactor renderers carry
// these shared blocks (and never the workspace) although their own exact-text
// pages at 2.1.14 still show per-skill paragraphs and `<workspace>`.
export const SERVER_REQUIRED_BLOCK = `## Server required — for every step

Every \`c4s\` command in this skill talks to a running \`npx @inharness-ai/claude4spec\` server. There is no filesystem-scoped subset: since 0.2.13 the CLI opens no database and reads no specification file, so reading a brief, listing entities and running an agent turn all fail the same way when the server is down.

\`SERVER_NOT_RUNNING\` **(exit 8) from any command — stop.** Ask the user to start the server, and wait. Do not start one yourself (a CLI-spawned server is an unsupervised second process on the user's machine), and do not work around the failure by reading or writing the spec repo's files by hand — that is the thing this skill exists to prevent, and the reason it is CLI-only.

Three neighbouring codes mean something else, and starting a server will not fix any of them: \`SERVER_NOT_RECOGNIZED\` (something is listening, but it is not claude4spec), \`PROJECT_NOT_IN_WORKSPACE\` (the server is fine, but it does not serve this skill's project — see "Stale address" below) and \`WORKSPACE_NOT_REGISTERED\` (the project lies in a workspace home directory this machine has never registered). Report those as they are.`;

/**
 * 2.1.58 (M22 `m22dserv`; pages `qv83eat4`, `sa9x6lzh`, `zvd7wn4t`): what the
 * new resolver code means for an agent holding the skill — stop, and ask for
 * the one-time server start with the workspace home; never start it yourself.
 */
export const WORKSPACE_NOT_REGISTERED_STOP = `\`WORKSPACE_NOT_REGISTERED\` means the spec project lies in a workspace home directory this machine has never registered — stop and ask the user to start the server once with \`--cwd <home>\`; do not start it yourself.`;

/**
 * 2.1.0 (M22) — the address every generated skill bakes into EVERY `c4s`
 * command. 2.1.14 (`m22dserv`): one of the three blocks shared by all (since 2.1.99: four)
 * renderers — `--server '<publicUrl>' --project '<id>'`, values in apostrophes
 * so a command copied verbatim stays one argv word per value. `--workspace` is
 * not passed — the server implies its workspace.
 */
export function skillIdentity(ctx: ExternalSkillContext): string {
  return `--server '${ctx.publicUrl}' --project '${ctx.id}'`;
}

/**
 * 2.1.121 (M22 `k2neuedv`, `s5l2ulpz`): the second form of the identity string —
 * the codebase project's, `--server '<publicUrl>' --project '<codebase>'`,
 * appended to every brief command (`list-briefs`, `get-brief`,
 * `mark-brief-implemented`, `create-brief`, `agent --ct brief`). Only skills
 * whose context has `codebase` carry it; asking for it without one is a bug of
 * the renderer, not a text to emit.
 */
export function codebaseIdentity(ctx: ExternalSkillContext): string {
  if (ctx.codebase === undefined) {
    throw new Error('codebaseIdentity: the context has no `codebase` — brief commands are rendered only with `briefs` of the current project');
  }
  return `--server '${ctx.publicUrl}' --project '${ctx.codebase}'`;
}

/**
 * 2.1.0 (M22; 2.1.14 `m22dserv`, page section `h4vfz91m`) — identical hint in every skill of the set: PROJECT_NOT_IN_WORKSPACE
 * means the baked-in address is stale (the server at `publicUrl` does not serve
 * project `id`); the only repair is regenerating the skill. 2.1.99 (`k2neuedv`):
 * shared by all four renderers, and it sends the user to the External Skills
 * settings card — the old External Integrations card is gone. 2.1.121
 * (`k2neuedv`): with `codebase` in the context the block names both projects —
 * the address is stale when the server does not serve either of them.
 */
export function staleAddressBlock(ctx: ExternalSkillContext): string {
  const projects =
    ctx.codebase === undefined
      ? `the project \`${ctx.id}\``
      : `the project \`${ctx.codebase}\` or the project \`${ctx.id}\``;
  return `## Stale address — \`PROJECT_NOT_IN_WORKSPACE\`

\`PROJECT_NOT_IN_WORKSPACE\` means the server at \`${ctx.publicUrl}\` does not serve ${projects} — the address baked into this skill is stale. **Stop and ask the user to regenerate this skill** (Settings → External Skills, or \`c4s install-skills\`). Do not guess another \`--project\` or \`--server\` value.`;
}
