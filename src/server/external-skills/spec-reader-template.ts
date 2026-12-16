import type { ExternalSkillContext } from './types.js';
import { SERVER_REQUIRED_BLOCK, skillIdentity, staleAddressBlock } from './server-required.js';

/**
 * 2.1.77 (M22 `8tvwx2ry`): the frontmatter of a project without `entities` — the
 * same skill without the entity vocabulary (no XML entity tags, no entity reads).
 */
export const SPEC_READER_FRONTMATTER_NO_ENTITIES = `---
name: c4s-spec-reader
description: Read a claude4spec specification — its pages and sections — through the c4s CLI from any repository. Use when the work needs what the specification says, or when the repository's .claude4spec/ directory exists. Navigates pages and sections and runs the specification's own diagnostics via the c4s CLI.
---
`;

export const SPEC_READER_FRONTMATTER = `---
name: c4s-spec-reader
description: Read claude4spec specification entities (endpoints, DTOs, tables, AC, UI views) referenced from markdown pages through XML tags like <inline_mention/>, <single_element/>, <tagged_list/>. Use when working in a repository whose pages/ contain these tags or whose .claude4spec/ directory exists. Resolves entity slugs to full data via the c4s CLI.
---
`;

/**
 * 2.1.14 (M22 `m22dread`, page `c4s-spec-reader.md`) — the body, emitted 1:1
 * from the spec page with `<publicUrl>` / `<id>` substituted (`ctx.workspace`
 * never reaches the text). Sections in page order: preamble (`coz7bila`),
 * Server required (`sws0pnrn`) and Stale address (`h4vfz91m`) — the shared
 * blocks of `m22dserv` — then Resolving a tag (`t8xj5140`), Expanding a whole
 * page (`foj9tbk4`), Navigating (`dw3xlkgn`), Discovery (`wy9a0mdr`), 2.1.121:
 * Reading a release delta (`cmn5o5jb`) and Reporting a deviation (`8y6vz1o7`),
 * then Asking the spec agent (`a28ukbcn`) and Errors (`zvd7wn4t`).
 *
 * ASSUMPTION:m22-dev-0001 — one line departs from the page: the
 * `c4s resolve --format json` comment names the shape the command really
 * prints (`{ format, text, resolved }`, see resolve.test.ts), not the page's
 * `{ content, resolved }` — `content` is the request body's field, and a skill
 * that names a key the output lacks sends the agent looking for it.
 */
export function specReaderBody(ctx: ExternalSkillContext): string {
  // `--server '<publicUrl>' --project '<id>'` in every command (m22dserv).
  const identity = skillIdentity(ctx);
  // 2.1.77 (M22 `8tvwx2ry`): without `entities` the text has no "Resolving a tag"
  // section and no entity read command; discovery stays with `catalog`, page and
  // section navigation and `check-consistency`.
  if (!ctx.capabilities.has('entities')) return specReaderBodyNoEntities(ctx, identity);
  return `# c4s-spec-reader

This skill is bound to one claude4spec specification project — every \`c4s\`
command below carries its identity (\`${identity}\`), so it works from any cwd,
including a foreign code repo whose pages reference this spec's entities. Do
NOT \`cd\` into the spec repo; the identity is baked in, not derived from cwd.

**CLI-only — no filesystem fallback.** Every command below goes through
\`c4s\`. If \`c4s\` isn't installed, STOP and ask the user to install it —
never read the spec repo's pages or entity files directly.

${SERVER_REQUIRED_BLOCK}

${staleAddressBlock(ctx)}

## Resolving a tag

Install \`claude4spec\` (Node 20+) and use the \`c4s\` CLI. Subcommand names match
XML tag names 1:1 — append \`${identity}\` to every command below.

| XML tag | CLI equivalent |
|---------|----------------|
| \`<inline_mention type="endpoint" slug="X"/>\` | \`c4s inline_mention --type endpoint --slug X ${identity}\` |
| \`<single_element type="dto" slug="X"/>\` | \`c4s single_element --type dto --slug X ${identity}\` |
| \`<element_list type="endpoint" slugs="a,b,c"/>\` | \`c4s element_list --type endpoint --slugs a,b,c ${identity}\` |
| \`<tagged_list type="dto" tags="auth" filter="and"/>\` | \`c4s tagged_list --type dto --tags auth --filter and ${identity}\` |
| \`<tagged_list_mixed tags="public"/>\` | \`c4s tagged_list_mixed --tags public ${identity}\` |

## Expanding a whole page

\`\`\`sh
c4s resolve some-page.md ${identity}                # writes markdown with tags expanded inline
c4s resolve some-page.md --format json ${identity}   # writes { format, text, resolved: [...] } — the original text plus what each tag resolved to
\`\`\`

This is a RENDER convenience, and the only surface that still offers it. It takes a path to a markdown file **you already have** — a page in the repo you are working in, for instance. It is not how you read the specification's own pages, and there is no MCP equivalent: expanding a tag pastes the entity's payload over the reference, and the reference is the more useful half. To read a spec page, ask for it with \`get-page\` (tags stay unexpanded) and follow the embeds you care about by slug (\`c4s single_element --type <t> --slug <s>\`).

## Navigating pages and sections

A whole page is often more than you need. Pages are addressed by the full key
\`(rootId, path)\` — the same relative path can exist in several roots, so
\`--root-id\` is required and there is no silent fallback. Sections are addressed
by \`anchor\` alone (globally unique), so section commands take no root.

The normal path from "I have a phrase" to "I have the text" is TWO commands,
not three — a search hit already carries the anchor, so there is nothing to look
up in between:

\`\`\`sh
c4s search-pages --query "<phrase>" ${identity}   # hits carry an anchor
c4s get-sections --anchors a,b,c ${identity}      # bodies of several sections in ONE call
\`\`\`

Fetch sections in **batches** — \`get-sections\` takes a comma-separated list and
returns \`{ results: [...] }\` in input order. An unknown anchor comes back as an
error **inside its own item**, so one bad anchor does not lose the other
sections. Asking anchor-by-anchor costs one command per section for no benefit.

To see what a page contains before pulling any of it, ask for its outline. It
comes back as a tree in document order — a table of contents — and every node
carries the section's anchor, its heading, its level and the size of its own
body, so you can pick exactly the anchors worth fetching:

\`\`\`sh
c4s get-page-outline --root-id pages --path some/page.md ${identity}
c4s list-pages --root-id pages [--prefix modules/] ${identity}
\`\`\`

Whole page, when you really want all of it:

\`\`\`sh
c4s get-page --root-id pages --path some/page.md ${identity}
\`\`\`

The page comes back as **structure**, not as one text: \`{ rootId, path, hash, frontmatter?, preamble?, results[] }\`. Each item of \`results\` is one section — \`anchor\`, \`heading_text\`, \`heading_level\`, \`body\` — in document order. The anchor is a field, so you pass it straight to \`get-sections\`; \`body\` holds neither the anchor line nor the heading line. \`frontmatter.raw\` is the frontmatter verbatim and \`frontmatter.fields\` its parsed keys (absent when the YAML does not parse); \`preamble\` is the text above the first heading. \`hash\` is what a write expects. Add \`--format text\` to get the page assembled back into markdown for reading.

XML tags in \`body\` are left untouched — the tag is the edge to another entity, so expanding it would replace a link with a payload. Resolve the tags you care about with the commands above. On a page over the response budget, some items come back with \`truncated: true\` and no \`body\`, and \`message\` names their anchors — fetch those with \`get-sections\`. There is no line window on \`get-page\`: to continue a cut read, go through \`get-page-outline\` and \`get-sections\`.

## Discovery

- \`c4s catalog ${identity}\` — the ENTRY POINT: page roots (\`id\`, \`name\`, \`dir\`, \`builtin\`, \`pageCount\`), active entity types with counts + version + description + roleNoun + mcpToolsLine per type, tag count. Start here; it is cheap and it tells you what else is worth asking.
- \`c4s describe --type <t> ${identity}\` — what a type IS: JSON Schemas, the value \`constraints\` a write must satisfy, \`selectableFields\` (the names \`--select\` accepts), \`contentFields\` (fields no generic read carries, each with the operation that issues them) and \`searchableFields\`. Worth calling before a READ, not just before a write.
- \`c4s list-tags [--with-counts] [--min-count <n>] [--co-occurring-with <slug>] ${identity}\` — the project tags. Counts are OFF by default (they are a product of tags by types); \`--co-occurring-with\` returns the tags sharing entities with one you name, which is how you discover a taxonomy without already knowing it.
- \`c4s list-entities --type endpoint [--tags auth] [--tag-filter and|or] [--sort createdAt|title|slug] [--dir asc|desc] [--mode items|count] ${identity}\` — full paginated traversal of one type. Rows are \`{ slug, title }\`: discovery answers with keys, and you follow up with \`get-entities\` for content. \`--mode count\` answers "how many" without listing. Only the default \`createdAt\` order has a write-stable offset window.
- \`c4s get-entities --type dto --slugs a,b,c [--select <f1,f2>] ${identity}\` — several entities in one call. \`--select\` names top-level fields (\`slug\`, \`title\` and \`tags\` always come back); omit it for every field except content-bearing ones, or pass \`--select=\` for the identity skeleton alone.
- \`c4s get-field-content --type diagram --slug <s> --field source ${identity}\` — the content of ONE content-bearing field. Such a field is carried by no generic read (you get \`has<Field>\` / \`<field>Bytes\` instead), so this is the only way to read one.
- \`c4s search-entities --type ac --query "<phrase>" [--fields <f1,f2>] ${identity}\` — text search inside one type (the type is required); the output always declares \`searchedFields\`, so an empty result is distinguishable from an unsearched field.
- \`c4s resolve-identity --query "<fragment>" [--types endpoint,dto] ${identity}\` — the only cross-type command: "what is this called?" from a fragment of a name.
- \`c4s check-consistency [--severity <s>] [--rule <r>] ${identity}\` — the spec's own diagnostics (broken references, drift between disk and index).

Every list command accepts \`--limit\` / \`--offset\` and reports \`total\` +
\`hasMore\` — measure before you fetch.

Every command above is one of the fifteen read-only **discovery operations**
under a CLI name. The operation owns the behaviour — pagination, response
budget, sort order, and what an error suggests you do next; the command is a
transport over it. The mapping, when you need to read the operation's contract:

| CLI command | Operation |
|-------------|-----------|
| \`c4s catalog\` | \`overview\` |
| \`c4s describe\` | \`describe_types\` |
| \`c4s list-tags\` | \`list_tags\` |
| \`c4s inline_mention\` / \`single_element\` / \`element_list\` / \`detail\` | \`get_entities\` (one projection each) |
| \`c4s get-field-content\` | \`get_field_content\` |
| \`c4s tagged_list\` / \`tagged_list_mixed\` | \`list_entities\` (tag-filtered) |
| \`c4s get-entities\` / \`c4s list-entities\` | \`get_entities\` / \`list_entities\` (the canonical surface the aliases above sit on) |
| \`c4s list-pages\` / \`c4s get-page\` | \`list_pages\` / \`get_page\` |
| \`c4s get-page-outline\` / \`c4s get-sections\` | \`get_page_outline\` / \`get_sections\` |
| \`c4s search-pages\` / \`c4s search-entities\` | \`search_pages\` / \`search_entities\` |
| \`c4s check-consistency\` / \`c4s resolve-identity\` | \`check_consistency\` / \`resolve_identity\` |
| \`c4s find-references\` | \`find_references\` |
| \`c4s release-list\` / \`c4s release-diff\` | \`release_list\` / \`release_diff\` (see "Reading a release delta" below) |

All output is JSON (pretty) by default. Use \`--compact\` for pipelines and
\`--format text\` for terminal-friendly output. Errors go to stderr as JSON with
an exit code > 0, and an error is navigable rather than merely a refusal: a
\`*_NOT_FOUND\` names the alternatives it knows about, and an
\`INVALID_ARGUMENT\` names the call that would have worked. Read the \`hint\`
before guessing again.

None of these commands mutates the project: they render read operations of the specification, and \`c4s\` opens no database of its own.

${releaseDeltaSections(identity)}

## Asking the spec agent

When a question goes beyond resolving entities or pages, \`c4s ask\` runs a
synchronous agent turn against the specification:

\`\`\`sh
c4s ask "<question>" ${identity}
\`\`\`

It needs the same running server every other command here needs — see "Server
required" above. What is different about it is the cost, not the requirement:
it runs a full agent turn rather than answering from the index, so it can also
come back \`AGENT_UNAVAILABLE\` or \`TIMEOUT\`.

## Errors

If \`c4s\` reports \`PROJECT_NOT_IN_WORKSPACE\` or \`PROJECT_ID_NOT_FOUND\`, this
skill's baked-in address (\`${identity}\`) is stale — stop and ask the user to
regenerate the skill (see "Stale address" above). If \`c4s ask\` reports the server isn't recognized
as a claude4spec server, or that the project failed to build
(\`PROJECT_BUILD_FAILED\`), that's a problem on the spec repo/server side —
report it to the user; don't try to fix the spec repo from here.

If \`c4s\` reports \`WORKSPACE_NOT_REGISTERED\`, the project lives in a workspace
home directory that is not registered on this machine. Do not start the server
yourself: tell the user to run \`claude4spec\` in the workspace home directory (the directory
holding \`.claude4spec/workspace.json\`), then retry.
`;
}

/**
 * 2.1.77 (M22 `8tvwx2ry`, row "Odczyt encji w treści `c4s-spec-reader`", no
 * `entities`): the body of the full text with the entity half taken out — no
 * "Resolving a tag", no `describe` / `list-tags` / `list-entities` /
 * `get-entities` / `get-field-content` / `search-entities` / `resolve-identity`
 * (nor the tag-name aliases or `find-references`), and the command → operation
 * table without entity rows. The rest is the full text's wording.
 */
function specReaderBodyNoEntities(ctx: ExternalSkillContext, identity: string): string {
  return `# c4s-spec-reader

This skill is bound to one claude4spec specification project — every \`c4s\`
command below carries its identity (\`${identity}\`), so it works from any cwd,
including a foreign code repo. Do NOT \`cd\` into the spec repo; the identity is
baked in, not derived from cwd.

**CLI-only — no filesystem fallback.** Every command below goes through
\`c4s\`. If \`c4s\` isn't installed, STOP and ask the user to install it —
never read the spec repo's pages directly.

${SERVER_REQUIRED_BLOCK}

${staleAddressBlock(ctx)}

## Expanding a whole page

\`\`\`sh
c4s resolve some-page.md ${identity}                # writes markdown with tags expanded inline
c4s resolve some-page.md --format json ${identity}   # writes { format, text, resolved: [...] } — the original text plus what each tag resolved to
\`\`\`

This is a RENDER convenience, and the only surface that still offers it. It takes a path to a markdown file **you already have** — a page in the repo you are working in, for instance. It is not how you read the specification's own pages: to read a spec page, ask for it with \`get-page\` or pull its sections with \`get-sections\`.

## Navigating pages and sections

A whole page is often more than you need. Pages are addressed by the full key
\`(rootId, path)\` — the same relative path can exist in several roots, so
\`--root-id\` is required and there is no silent fallback. Sections are addressed
by \`anchor\` alone (globally unique), so section commands take no root.

The normal path from "I have a phrase" to "I have the text" is TWO commands,
not three — a search hit already carries the anchor, so there is nothing to look
up in between:

\`\`\`sh
c4s search-pages --query "<phrase>" ${identity}   # hits carry an anchor
c4s get-sections --anchors a,b,c ${identity}      # bodies of several sections in ONE call
\`\`\`

Fetch sections in **batches** — \`get-sections\` takes a comma-separated list and
returns \`{ results: [...] }\` in input order. An unknown anchor comes back as an
error **inside its own item**, so one bad anchor does not lose the other
sections. Asking anchor-by-anchor costs one command per section for no benefit.

To see what a page contains before pulling any of it, ask for its outline. It
comes back as a tree in document order — a table of contents — and every node
carries the section's anchor, its heading, its level and the size of its own
body, so you can pick exactly the anchors worth fetching:

\`\`\`sh
c4s get-page-outline --root-id pages --path some/page.md ${identity}
c4s list-pages --root-id pages [--prefix modules/] ${identity}
\`\`\`

Whole page, when you really want all of it:

\`\`\`sh
c4s get-page --root-id pages --path some/page.md ${identity}
\`\`\`

The page comes back as **structure**, not as one text: \`{ rootId, path, hash, frontmatter?, preamble?, results[] }\`. Each item of \`results\` is one section — \`anchor\`, \`heading_text\`, \`heading_level\`, \`body\` — in document order. The anchor is a field, so you pass it straight to \`get-sections\`; \`body\` holds neither the anchor line nor the heading line. \`frontmatter.raw\` is the frontmatter verbatim and \`frontmatter.fields\` its parsed keys (absent when the YAML does not parse); \`preamble\` is the text above the first heading. \`hash\` is what a write expects. Add \`--format text\` to get the page assembled back into markdown for reading.

On a page over the response budget, some items come back with \`truncated: true\` and no \`body\`, and \`message\` names their anchors — fetch those with \`get-sections\`. There is no line window on \`get-page\`: to continue a cut read, go through \`get-page-outline\` and \`get-sections\`.

## Discovery

- \`c4s catalog ${identity}\` — the ENTRY POINT: page roots (\`id\`, \`name\`, \`dir\`, \`builtin\`, \`pageCount\`). Start here; it is cheap and it tells you what else is worth asking.
- \`c4s check-consistency [--severity <s>] [--rule <r>] ${identity}\` — the spec's own diagnostics (unanchored headings, broken section refs, duplicate anchors, drift between disk and index).

Every list command accepts \`--limit\` / \`--offset\` and reports \`total\` +
\`hasMore\` — measure before you fetch.

Every command above is one of the seven read-only **discovery operations**
under a CLI name. The operation owns the behaviour — pagination, response
budget, sort order, and what an error suggests you do next; the command is a
transport over it. The mapping, when you need to read the operation's contract:

| CLI command | Operation |
|-------------|-----------|
| \`c4s catalog\` | \`overview\` |
| \`c4s list-pages\` / \`c4s get-page\` | \`list_pages\` / \`get_page\` |
| \`c4s get-page-outline\` / \`c4s get-sections\` | \`get_page_outline\` / \`get_sections\` |
| \`c4s search-pages\` | \`search_pages\` |
| \`c4s check-consistency\` | \`check_consistency\` |
| \`c4s release-list\` / \`c4s release-diff\` | \`release_list\` / \`release_diff\` (see "Reading a release delta" below) |

All output is JSON (pretty) by default. Use \`--compact\` for pipelines and
\`--format text\` for terminal-friendly output. Errors go to stderr as JSON with
an exit code > 0, and an error is navigable rather than merely a refusal: a
\`*_NOT_FOUND\` names the alternatives it knows about, and an
\`INVALID_ARGUMENT\` names the call that would have worked. Read the \`hint\`
before guessing again.

None of these commands mutates the project: they render read operations of the specification, and \`c4s\` opens no database of its own.

${releaseDeltaSections(identity)}

## Asking the spec agent

When a question goes beyond reading pages and sections, \`c4s ask\` runs a
synchronous agent turn against the specification:

\`\`\`sh
c4s ask "<question>" ${identity}
\`\`\`

It needs the same running server every other command here needs — see "Server
required" above. What is different about it is the cost, not the requirement:
it runs a full agent turn rather than answering from the index, so it can also
come back \`AGENT_UNAVAILABLE\` or \`TIMEOUT\`.

## Errors

If \`c4s\` reports \`PROJECT_NOT_IN_WORKSPACE\` or \`PROJECT_ID_NOT_FOUND\`, this
skill's baked-in address (\`${identity}\`) is stale — stop and ask the user to
regenerate the skill (see "Stale address" above). If \`c4s ask\` reports the server isn't recognized
as a claude4spec server, or that the project failed to build
(\`PROJECT_BUILD_FAILED\`), that's a problem on the spec repo/server side —
report it to the user; don't try to fix the spec repo from here.

If \`c4s\` reports \`WORKSPACE_NOT_REGISTERED\`, the project lives in a workspace
home directory that is not registered on this machine. Do not start the server
yourself: tell the user to run \`claude4spec\` in the workspace home directory (the directory
holding \`.claude4spec/workspace.json\`), then retry.
`;
}

/**
 * 2.1.193 (`cmn5o5jb`): a changed entity arrives as `hunks` with `path`; the
 * full states of one entity come with `--entity-view full`.
 * 2.1.121 (M22 `m22dread`; page sections `cmn5o5jb` "Reading a release delta"
 * and `8y6vz1o7` "Reporting a deviation"): the release delta and the one write
 * of the skill — a patch pinned to the release the agent read
 * (`c4s create-patch --release`, never `--brief`). Rendered in both bodies, with
 * and without `entities`: neither section depends on entities. Every command
 * carries the specification's identity (`--project <id>`).
 */
function releaseDeltaSections(identity: string): string {
  return `## Reading a release delta

The specification is published in named releases. When your work is pinned to releases — a brief names them, or you are catching up on what changed — read the change between two releases instead of the whole current state:

\`\`\`sh
c4s release-list ${identity}                                                 # releases, newest first
c4s release-diff --from <a> --to <b> --summary-only ${identity}              # the map of the delta, no bodies
c4s release-diff --from <a> --to <b> --paths <page> --section-limit 20 ${identity}   # one window of section changes
\`\`\`

\`--from\` takes a release name or \`initial\`; \`--to\` takes a release name or \`current\` (the unreleased working state — ask for it only when you deliberately want what is not released yet). Start with \`--summary-only\`, then narrow with \`--paths\`, \`--roots\`, \`--entity-types\` or \`--slugs\` and page through sections with \`--section-offset\` / \`--section-limit\`. A cut answer carries \`truncated\` and a \`truncationHint\` — a ready-to-run command for the next window; run it rather than guessing flags. Remember which release you read: a deviation is reported against it.

A changed entity (\`op: 'update'\`) arrives as its changed lines, not as two full states: \`hunks\`, each with a \`path\` to the field where the hunk's first change sits, and a \`content\` that marks what was before and what is after with \`<before_change>\` / \`<after_change>\` tags — read them like a changed section. A created entity carries \`after\`, a deleted one \`before\`. When the changed lines are not enough and you need the whole shape before and after, ask for the full states of that one entity, narrowed so it comes first:
\`\`\`sh
c4s release-diff --from <a> --to <b> --entity-types <type> --slugs <slug> --entity-view full ${identity}
\`\`\`
This is still the delta between the two releases, not the current state. An entity marked \`truncated\` in the default view has lost trailing hunks that no further window brings back — narrow to it or use \`--entity-view full\`.

## Reporting a deviation

If what you read in a release is wrong — silent on something the code needs, contradicting the code or itself, ambiguous, or infeasible — report it to the spec author as a patch pinned to the release you read. Something the code simply has not done yet is not a patch:

\`\`\`sh
printf '%s\\n' "$PATCH_BODY" | c4s create-patch \\
  --release <release-you-read> --desc "<short-desc>" --kind drift \\
  ${identity}
\`\`\`

The body (stdin, or \`--body-file <f>\`) goes below an auto-generated \`# Patch — <short-desc>\` heading. Structure it as two sections: \`## What I found\` (the drift / missing detail / incorrect assumption) and \`## Suggestion\` (what the spec author should consider). \`--kind\` is \`drift\` (default), \`missing\`, \`incorrect\` or \`clarification\`. \`RELEASE_NOT_FOUND\` means the release name is wrong — check it with \`c4s release-list\`; do not guess another one.

This is the only write this skill makes, and it goes through the server. **Never write the specification's files** — not pages, not entities, not patch files by hand.`;
}
