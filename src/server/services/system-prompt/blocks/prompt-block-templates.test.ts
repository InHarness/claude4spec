import { describe, expect, it } from 'vitest';
import { buildSystemPrompt, type SystemPromptInput } from '../../chat-context.js';
import { INTERACTION_RULES } from '../../interaction-rules.js';
import { CONTEXT_TYPE_ROWS } from '../../context-types/registry.js';
import { HOST_PROJECT_TYPE_ENTRIES } from '../../../project-types/entries.js';
import { SKETCH_SYSTEM_PROMPT } from '../../../../../tests/helpers/fixture-module.js';
import type { ProjectPluginHost } from '../../../core/plugin-host/types.js';
import type { PatchDetail, PatchService } from '../../patch.js';
import type { Brief } from '../../../../shared/entities.js';
import type { CapturedMcpServer } from '../../../plugin-runtime/index.js';
import { buildC4sToolsServer } from '../../../mcp/c4s-tools.js';
import { buildPatchToolsServer } from '../../../mcp/patch-tools.js';

/**
 * 2.1.57 (u12) — the prompt-block templates (`szablon-*` code snippets, L15)
 * asserted against the blocks that render them.
 *
 * The window changed the text of ONE template, `szablon-current-page-handling`:
 * the sectional route is always open (every page root has a section index, the
 * caveat about roots without one is gone) and the whole-page rewrite parameter
 * of `update_page` is `body`. The other 35 templates changed metadata only (the
 * `szablon-niezweryfikowany` marker; `szablon-annotations` moved from M48 to
 * M05, where its block already lives — `m05-chat-turn.ts`), so their rendered
 * text is unchanged: the golden prompt (`system-prompt.golden.test.ts`) pins it
 * byte for byte.
 *
 * `T` holds each template's `code` as the record states it at 2.1.57, notes and
 * variant comments included; a test drops the `<!-- … -->` notes and fills the
 * `{…}` placeholders with the values its scenario rendered. Templates whose code
 * already has its own `[entity:]` test elsewhere are not repeated here
 * (agent-filesystem-access, agent-path-scope, available-skills*, current-skill,
 * interaction-context-ask, project-writing-skill, workspace-projects).
 */

const T = {
  /** `szablon-current-page-handling` */
  CURRENT_PAGE_HANDLING: [
    "<current_page_handling>",
    "`<current_page>` is what the user is looking at right now. It carries the page's `path`, its `root` and its `total_lines` — and you need the first two together, because `get_page` without a `rootId` answers INVALID_ARGUMENT. The page's CONTENT is NOT in this prompt: not one line of it, however short the page is. Read it, and prefer the sectional route: `get_page_outline({ rootId, path })` returns every section as a tree with its size and its anchor, and its envelope carries the page's `hash`; then `get_sections({ anchors })` reads only the ones you actually need. Every page root has a section index, so that route is always open. Use `get_page` when you genuinely need the whole page; `total_lines` is there to tell you whether that is cheap. It returns the page as STRUCTURE, not as one text: the frontmatter and the preamble as fields of its envelope, then every section as its own item keyed by its anchor where it has one, with its heading and its body — the anchor comment and the heading line are not part of the body. To rewrite the page wholesale with `update_page` `body`, assemble the text from that structure: frontmatter, preamble, then for each item its anchor line, its heading line and its body. An anchor you leave out is refused with ANCHOR_LOSS when something cites it, unless you name it in `dropAnchors`. Either way you end up holding the `hash` that `update_page` and `update_sections` require as `expectedHash`, so editing a page never depends on reading all of it.",
    "</current_page_handling>",
  ].join('\n'),
  /** `szablon-annotation-handling` */
  ANNOTATION_HANDLING: [
    "<annotation_handling>",
    "When the request carries `<annotations>`, they are the primary context for the user's message — address each one specifically. Before answering about a page other than the current one, open it: `get_page` needs a `rootId` as well as a path. An annotation on the current page carries its `root`; one without that attribute came from elsewhere and does not know its root — find it with `list_pages` rather than assuming `pages`.",
    "",
    "Do NOT paste an annotation's `text` into `textEdits.find`. That text is the user's selection as RENDERED, while `find` matches the source literally, byte for byte — so any emphasis, link or embed inside the selection makes the two differ and the edit fails FIND_NOT_FOUND. Read the source around the annotation and build the find-string from what is actually written there.",
    "</annotation_handling>",
  ].join('\n'),
  /** `szablon-annotations` */
  ANNOTATIONS: [
    "<annotations>",
    "  <annotation page=\"{path}\" root=\"{rootId}\" comment=\"{comment}\">",
    "{text}",
    "  </annotation>",
    "  <annotation page=\"{path}\" comment=\"{comment}\">",
    "{text}",
    "  </annotation>",
    "</annotations>",
    "",
    "<!-- root niesie wyłącznie adnotacja postawiona na stronie bieżącej.",
    "     Adnotacja z innej strony nie zna swojego rootu i atrybutu nie dostaje.",
    "     Atrybut o wartości pustej jest pomijany, nie renderowany jako \"\". -->",
  ].join('\n'),
  /** `szablon-claude4spec-plan-mode` — as the record states it at 2.1.128: "Denied" is the preset groups' members, "Available" the `<builtin>` line of the same turn (2.1.121: the plan conforms to the skill named in `<binding_skill/>`; 2.1.82 changed the "Do not call" placeholder's description; 2.1.199 added the "Call only with planMode: true" line; 2.2.8 removed the "Do not call" line, the sentence that plan mode does not gate MCP tools and the plan-tools line — the turn's MCP tools are already narrowed). */
  CLAUDE4SPEC_PLAN_MODE: [
    "<claude4spec_plan_mode>",
    "Plan Mode is ACTIVE. Investigate and propose — do not modify.",
    "",
    "The plan you draft must conform to the skill named in <binding_skill/> — its rules constrain every line of the plan. If that skill has not been loaded in this thread yet, load it before drafting or updating the plan. If the user's request appears to violate its rules, surface the conflict in the plan rather than quietly working around it.",
    "",
    "The built-in file and shell tools are GATED OFF for this turn — not discouraged, unavailable:",
    "  - Denied: {narzędzia wbudowane grup odbieranych przez preset trybu planowania — nazwy z katalogu grup adaptera}",
    "  - Available: {narzędzia wbudowane dozwolone w tej turze — te same pozycje co linia <builtin> bloku <tooling>}",
    "",
    "The MCP tools of this turn are already narrowed to what plan mode allows. One kind carries a condition:",
    "  - Call only with planMode: true: {narzędzia hosta, których rekord operacji cytuje w `reguly` regułę `plan-mode-delegation` — albo „(none mounted this turn)\"}. The delegated turn must run in plan mode; the server refuses any other call of these from this turn.",
    "",
    "End your response with a concrete, numbered plan the user can review and approve before execution. If a request clearly requires mutation, describe what you would do — do not do it.",
    "</claude4spec_plan_mode>",
  ].join('\n'),
  /** `szablon-conversational-language` */
  CONVERSATIONAL_LANGUAGE: [
    "<conversational_language>",
    "Always communicate with the user in {lang}, regardless of the language they write in.",
    "</conversational_language>",
  ].join('\n'),
  /** `szablon-spec-language` */
  SPEC_LANGUAGE: [
    "<spec_language>",
    "Write all specification content (pages, entity descriptions, briefs) in {lang}. This governs the artifact, not necessarily your chat replies.",
    "</spec_language>",
  ].join('\n'),
  /** `szablon-current-patch-rama` */
  CURRENT_PATCH_RAMA: [
    "<current_patch path=\"...\" {atrybuty frontmatteru gatunku — wkład modułu gatunku}>",
    "{proza postawy agenta wobec artefaktu — wkład modułu gatunku}",
    "</current_patch>",
  ].join('\n'),
  /** `szablon-current-patch-tresc` */
  CURRENT_PATCH_TRESC: [
    "<!-- atrybuty gatunku, wnoszone do ramy nośnika: -->",
    "patch_kind=\"{rodzaj rozbieżności}\" state=\"pending|applied|rejected\" rejected_reason=\"{powód — tylko przy state=rejected}\" release=\"{nazwa release'u przypięcia — tylko gdy jest znany}\"",
    "",
    "<!-- proza postawy agenta wobec artefaktu: -->",
    "This thread exists to resolve the patch at `path` — a coding agent filed it",
    "as feedback while implementing against release `release` of this",
    "specification. Its content is NOT in this prompt — read it with get_patch,",
    "then apply its findings to the specification (edit the relevant",
    "pages/entities).",
    "`state` says what already happened to this patch:",
    "  - pending — it waits; resolve it.",
    "  - rejected — it was judged contrary to the specification, for the reason",
    "    in `rejected_reason`. Do not apply it and do not call mark_patch_applied",
    "    or mark_patch_rejected; tell the user the reason and that a rejection is",
    "    reverted in the UI.",
    "  - applied — it was already folded into the spec once. Do not apply it again",
    "    unless asked to explicitly, and do not reject it.",
    "This patch is a proposal, not a source of truth: what the specification says",
    "now is stated only by its content, and what it said by its releases.",
  ].join('\n'),
  /** `szablon-discovery-and-impact` */
  DISCOVERY_AND_IMPACT: [
    "<discovery_and_impact severity=\"mandatory\">",
    "Before answering a question about how things connect, planning a change, or orienting yourself in an unfamiliar area, query the graph rather than reasoning from memory. The graph knows who uses what; pattern-matching does not.",
    "",
    "Four channels, each finding a different KIND of reference. Which ones you need depends on the question; concluding \"nothing uses this\" requires all four:",
    "  1. `find_references` — direct XML refs. It also covers dynamic tag consumers when you pass `includeTagMatches: true`, which folds channel 2 into the same call and marks each row with what matched.",
    "  2. Tag membership — `list_entities({ tags, tagFilter })` for what carries a tag, and `list_tags({ coOccurringWith })` for the tags that travel with it. The second is how you learn a taxonomy you do not already know.",
    "  3. Structured links between entities — the typed relations a type declares (its type carries its own tools), plus `check_consistency`, which reports the ones that dangle.",
    "  4. Prose drift — search the pages for the entity's HTTP path, class name or table identifier, to catch what an author wrote as bare text instead of a tag.",
    "",
    "Ground the answer on what came back, not on what you remember. If you skipped discovery, say so (\"answering from thread context, not querying the graph\") — silence looks identical to forgetting.",
    "",
    "MUTATION IS THE STRICT CASE. Before any `update_*`, `delete_*`, slug rename or re-tag on an active entity, run the channels and PRESENT THE IMPACT TO THE USER FIRST: which pages link it, which dynamic lists surface it, which entities point at it, where the prose names it — counts and specific paths or anchors, not a summary. Then mutate. This is the one part of this block you cannot infer from a tool description, because it is about who decides, not about what the tools do. \"It is only a slug rename\" is precisely the case that breaks the most pages.",
    "",
    "Delegate a sweep spanning more than one channel, or a first look at an unfamiliar area, to an explorer subagent: it reads the bulk in its own context and returns paths, anchors and slugs. One targeted lookup you do yourself. The parent synthesizes; the subagent locates. Choose the explorer by its OWN description — the roster you were given is the authority on which ones exist here, and one of them may know this specification's organisation better than the general-purpose one does.",
    "</discovery_and_impact>",
  ].join('\n'),
  /** `szablon-entities-rama` — as the record states it at 2.2.26: three closing sentences. */
  ENTITIES_RAMA: [
    "<entities>",
    "  {wiersz na aktywny typ encji — wkład modułu frameworku encji}",
    "  Entities are structured records, reached only through operations.",
    "  Call describe_entity_type(type) for a type's fields, enums, required-ness and which reads carry which — before your first write of a type. The rows above state RULES, not shapes.",
    "  Record counts are not in this prompt: call list_entities({ type, mode: \"count\" }) when you need one — it stays current after your own writes mid-turn.",
    "</entities>",
  ].join('\n'),
  /** `szablon-entities-wiersz` */
  ENTITIES_WIERSZ: [
    "  <entity type=\"{type}\">{narrativeBlock ?? roleNoun}</entity>",
    "",
    "(jeden wiersz na aktywny typ encji, w kolejności listy typów hosta; typ o pustym rzeczowniku roli",
    "wiersza nie dostaje wcale — brak rzeczownika jest rezygnacją z wiersza, nie wierszem pustym.",
    "Brzmienie konkretnego wiersza należy do typu, którego dotyczy, i tutaj nie stoi.)",
  ].join('\n'),
  /** `szablon-entity-embeds` */
  ENTITY_EMBEDS: [
    "<entity_embeds severity=\"recommended\">",
    "Pages can embed live entity views as self-closing XML tags. The Tiptap editor renders each tag as a rich UI widget that fetches fresh data from the spec — the embed stays in sync as the entity changes, so you never duplicate field or column lists into prose.",
    "",
    "When an entity that exists in the spec is named in prose, link it with a tag instead of typing the bare name. This is not a formatting preference: `find_references` reads tags, so a prose-named entity has no incoming references and goes stale silently as slugs and paths change. Nothing reports this — no consistency rule reads prose — which is exactly why it has to be a habit rather than something you expect to be told about.",
    "",
    "Pick the smallest tag that fits:",
    "",
    "  <inline_mention type=\"{aktywne typy encji, rozdzielone |}\" slug=\"...\"/>",
    "    Inline chip inside a sentence. Use when naming an entity in flowing prose. Valid inside entity descriptions too, and it renders in your chat replies as well as in pages.",
    "",
    "  <single_element type=\"...\" slug=\"...\" caption=\"...\"/>",
    "    Block card with the entity's full detail view. Use when this page documents that specific entity. The optional `caption` is per-reference prose and works for EVERY entity type, so the same entity can be framed differently in two places.",
    "",
    "  <element_list type=\"...\" slugs=\"a,b,c\"/>",
    "    Static block list of hand-picked entities, fixed order. Use when the reader should see exactly these N items.",
    "",
    "  <tagged_list type=\"...\" tags=\"x,y\" filter=\"and|or\"/>",
    "    Dynamic block list filtered by tag — auto-updates as entities are tagged and untagged. Use to surface e.g. \"all DTOs tagged auth\" without maintaining the list by hand.",
    "",
    "  <tagged_list_mixed tags=\"x\" filter=\"and|or\"/>",
    "    Like tagged_list, but spans every ACTIVE entity type sharing the tag(s). Use to show a cross-cutting feature slice.",
    "",
    "Bare prose is right in three cases: the name itself is the SUBJECT of the sentence (naming conventions, escape syntax, the tag grammar); the thing named is not a registered entity (a plugin is disabled, or the value is illustrative); or it sits in a code fence showing literal source or SQL, where mid-fence embeds would be noise.",
    "",
    "Slugs are kebab-case, and the kebab/snake mismatch is the common trap — a table written `user_account` is the entity `user-account`. Resolve the slug with `search_entities` or `list_entities` before you embed it; a wrong slug renders as a broken widget, and a wrong slug passed to `find_references` answers `[]`, which reads exactly like \"nothing uses this\".",
    "</entity_embeds>",
  ].join('\n'),
  /** `szablon-interaction-context-rama` (2.2.26: the body narrows the role of `<project>`, never "You are…"; the bodiless variant is no longer `chat`) */
  INTERACTION_CONTEXT_RAMA: [
    "<interaction_context type=\"{wartość rejestru typów kontekstu projektu}\">",
    "In this thread… / In this turn… — reguły domenowe tego typu interakcji (treść z modułu-właściciela gatunku), zawężające rolę z <project>, nigdy „You are…”",
    "</interaction_context>",
    "",
    "<!-- wariant bez ciała — gdy moduł-właściciel gatunku nie wnosi żadnej reguły: -->",
    "<interaction_context type=\"{wartość bez ciała}\"/>",
  ].join('\n'),
  /** `szablon-interaction-context-chat` (2.2.26, M05) */
  INTERACTION_CONTEXT_CHAT: "In this thread you work on this project with whoever writes to you: a person, or an agent of another thread that commissioned this one. A turn may answer, plan, and change this project.",
  /** `szablon-project` — as the record states it at 2.2.26: the frame with name/cwd/type, the type description as body. */
  PROJECT: [
    "<project name=\"{projectName}\" cwd=\"{cwd}\" type=\"{projectTypeSlug}\">",
    "{treść: opis typu do promptu — wnosi moduł rejestru typów}",
    "</project>",
  ].join('\n'),
  /** `szablon-project-tresc-typu` (M57) */
  PROJECT_TRESC_TYPU: "{opis do promptu z wpisu typu projektu — wstawiany dosłownie, bez wstawek z danych projektu}",
  /** `szablon-sections-and-anchors` */
  SECTIONS_AND_ANCHORS: [
    "<sections_and_anchors>",
    "Every markdown heading carries an immutable 8-char anchor on the line before it: `<!-- anchor: xxxxxxxx -->`. The indexer assigns them — do not invent, edit or strip one. When you rename a heading or move a section, keep heading, anchor and body glued together; the indexer recognizes the move and the versioning subsystem records it. Never leave \"(moved to MXX)\" breadcrumbs behind: move history belongs to the versioning system, not to the prose.",
    "",
    "This is enforced where it matters. `update_sections` refuses the ENTIRE batch with ANCHOR_LOSS if a write would drop an anchor, unless you name that anchor in `dropAnchors` — so an accidental loss is a refusal, and a deliberate removal is something you say out loud. Read a refusal as the guard doing its job rather than as an obstacle to route around.",
    "",
    "To find an anchor, ask for it: `get_page_outline` enumerates them for a page as a tree, and `search_pages` finds the sections matching a phrase and hands back their anchors. Reading a whole page to grep for the comment line is the expensive way to the same string.",
    "",
    "To LINK a section, embed `<section_ref anchor=\"xxxxxxxx\"/>`. It renders as a clickable chip in BOTH pipelines — Tiptap (the page editor) and react-markdown (your chat replies, plan blame, annotation popups) — so it is the right tool whether you are editing a page or answering the user here. Anchors are globally unique, so the anchor alone suffices; no path needed. Prefer it over prose like \"see section X in pages/foo.md\": the ref survives heading rewrites and cross-file moves, and the prose does not. For whole-page links, use `@pages/foo.md` (or `@pages/foo.md#xxxxxxxx`) in markdown pages; in chat replies that form does NOT render as a chip, so use a plain markdown link or point at a section with `<section_ref/>`.",
    "</sections_and_anchors>",
  ].join('\n'),
  /** `szablon-tags` */
  TAGS: [
    "<tags>",
    "A tag is a cross-cutting label attached to any number of entities of any type. Its use is that it is an INDEX ACROSS TYPES: the one way to ask \"what belongs to this feature\" and get back endpoints, DTOs, tables and criteria together, when nothing structural relates them.",
    "",
    "It reaches you through three channels, and they answer different questions:",
    "  - `list_entities({ tags, tagFilter: 'and' | 'or' })` — the tag as a QUERY, composable with that type's own field filters.",
    "  - `list_tags({ coOccurringWith })` — the tags sharing entities with a given tag. This is how you discover a project's taxonomy without already knowing it.",
    "  - `find_references({ includeTagMatches: true })` — which PAGES surface an entity through a dynamic list.",
    "",
    "Attach with `tag_entity`, which takes a LIST and creates any tag it does not find, so a separate registration step is not needed. Reach for `create_tag` only to give a tag a `description` — the one field that records what the tag MEANS, and the only thing that keeps a taxonomy legible to whoever inherits it.",
    "",
    "On a page, consume a tag with `<tagged_list type=\"...\" tags=\"auth\"/>` for one type or `<tagged_list_mixed tags=\"auth\"/>` across all of them; both re-render as entities are tagged and untagged. Tags are for groupings that cut ACROSS the structure — use an entity's own structural fields and links for relationships between specific entities.",
    "</tags>",
  ].join('\n'),
  /** `szablon-todo-markers` */
  TODO_MARKERS: [
    "<todo_markers>",
    "  <todo comment=\"...\"/>",
    "Lightweight inline TODO marker. Lives only in markdown — never persisted as an entity. To survey open TODOs, call `search_pages({ regex: '<todo comment=', mode: 'hits' })` — the regex is matched per LINE, and this marker's opening never spans one, so the sweep is legal. Ask for `hits` explicitly: the default `map` returns identity rows with no prose, which tells you WHICH pages carry a TODO but never what any of them says.",
    "</todo_markers>",
  ].join('\n'),
  /** `szablon-tooling` — as the record states it at 2.2.26: the line is what the turn may call, and a closing sentence says where a tool's description is. */
  TOOLING: [
    "<tooling>",
    "  <builtin note=\"what this turn may call; other blocks may still forbid a call\">{narzędzia wbudowane}</builtin>",
    "  <mcp name=\"{serwer}\">{operacja}, {operacja}, …</mcp>",
    "  <mcp name=\"{serwer}\"/>",
    "  What each tool does is in the tool's own description.",
    "</tooling>",
    "",
    "<!-- Jedna linia <mcp> na serwer zamontowany w turze, w kolejności inwentarza.",
    "     Serwer, który operacji nie wylicza, renderuje się samozamykająco:",
    "     brak wyliczenia znaczy „nie umiem ich podać\", a nie „nie mam żadnych\".",
    "     {narzędzia wbudowane} to jądro adaptera i członkowie grup zachowanych",
    "     w turze po odjęciu presetu trybu planowania; nazwy z katalogu grup adaptera. -->",
  ].join('\n'),
  /** `szablon-tooling-c4s-tools` */
  TOOLING_C4S_TOOLS: [
    "  <mcp name=\"c4s-tools\">ask</mcp>",
  ].join('\n'),
  /** `szablon-tooling-patch-tools` */
  TOOLING_PATCH_TOOLS: [
    "  <mcp name=\"patch-tools\">get_patch, mark_patch_applied, mark_patch_rejected</mcp>",
  ].join('\n'),
};

/** Drops the template's `<!-- … -->` notes and the blank lines they leave at the ends. */
const dropNotes = (template: string): string => template.replace(/<!--[\s\S]*?-->\n?/g, '').trim();

/** Fills `{placeholder}` occurrences in order: each pair replaces the FIRST remaining match. */
function fill(template: string, pairs: ReadonlyArray<readonly [string, string]>): string {
  let out = template;
  for (const [from, to] of pairs) {
    expect(out, `placeholder ${from}`).toContain(from);
    out = out.replace(from, () => to);
  }
  return out;
}

const emptyHost = { listEntities: () => [] } as unknown as ProjectPluginHost;

/**
 * A narrative row, a roleNoun-only row, an opted-out type (empty roleNoun) and a
 * type that brings its own block (the `sketch` fixture; 2.1.63 — it replaced the
 * host's `diagram`, whose row and block left with the type for its envelope).
 */
const typedHost = {
  listEntities: () => [
    { type: 'endpoint', systemPrompt: { roleNoun: 'Endpoints', narrativeBlock: 'HTTP endpoints; link DTOs.' } },
    { type: 'dto', systemPrompt: { roleNoun: 'DTOs' } },
    { type: 'ui-view', systemPrompt: { roleNoun: '' } },
    { type: 'sketch', systemPrompt: SKETCH_SYSTEM_PROMPT },
  ],
} as unknown as ProjectPluginHost;

const INVENTORY = [
  { name: 'entity-tools', tools: ['create_entities', 'get_entities', 'update_entities'] },
  { name: 'page-tools', tools: ['get_page', 'update_page'] },
  { name: 'c4s-tools', tools: ['ask'] },
  { name: 'legacy-tools' },
];

/**
 * An inventory entry built from a server the host actually mounts, the way the
 * turn handler derives it (`agent-turn.ts`: `server.tools.map((t) => t.name)`),
 * so a template line is tied to what the server declares, not to a literal.
 */
const mounted = (name: string, server: CapturedMcpServer) => ({ name, tools: server.tools.map((t) => t.name) });

function build(overrides: Partial<SystemPromptInput>): string {
  return buildSystemPrompt({
    host: emptyHost,
    projectName: 'My Spec',
    cwd: '/tmp/my-spec',
    roots: [
      { id: 'pages', name: 'pages', dir: 'pages', kind: 'pages', builtin: true },
      { id: 'adr', name: 'adr', dir: '/outside/adr', kind: 'pages', builtin: false },
    ],
    currentPagePath: null,
    currentPageBody: null,
    restoredTools: [],
    contextType: 'chat',
    ...overrides,
  });
}

/** A whole block: from its opening tag at a line start to its closing tag, or its self-closing line. */
function block(out: string, tag: string): string {
  const whole = new RegExp(`^<${tag}(?=[ >])[\\s\\S]*?^</${tag}>$`, 'm').exec(out);
  if (whole) return whole[0];
  return new RegExp(`^<${tag}(?: [^\\n]*)?/>$`, 'm').exec(out)?.[0] ?? '';
}

describe('M02 — <current_page_handling> (the one template whose text changed in 2.1.57)', () => {
  it('[entity:szablon-current-page-handling] renders the template verbatim: the sectional route is always open, and the whole-page rewrite goes through `update_page` `body`', () => {
    const out = build({ currentPagePath: 'modules/m01.md', currentPageRootId: 'pages', currentPageBody: '# M01\n\nBody.' });
    const b = block(out, 'current_page_handling');
    expect(b).toBe(T.CURRENT_PAGE_HANDLING);
    expect(b).toContain('Every page root has a section index, so that route is always open.');
    expect(b).toContain('To rewrite the page wholesale with `update_page` `body`,');
    // The removed caveat and the old parameter name do not survive.
    expect(b).not.toContain('SECTION-INDEXED');
    expect(b).not.toContain('where it is open to you');
    expect(b).not.toContain('`update_page` `content`');
    // No page open — no subject, no block.
    expect(build({})).not.toContain('<current_page_handling>');
  });
});

describe('M05 — the turn\'s annotations', () => {
  it('[entity:szablon-annotations] renders the template verbatim: `root` only on the annotation of the current page, an empty attribute dropped', () => {
    const out = build({
      currentPagePath: 'modules/m01.md',
      currentPageRootId: 'pages',
      currentPageBody: 'x',
      annotations: [
        { id: 'a1', page: 'modules/m01.md', text: 'Selected text', comment: 'Tighten this' },
        { id: 'a2', page: 'modules/other.md', text: 'Elsewhere', comment: 'Check that' },
        { id: 'a3', page: 'modules/third.md', text: 'No comment', comment: '' },
      ],
    });
    const twoVariants = fill(dropNotes(T.ANNOTATIONS), [
      ['{path}', 'modules/m01.md'],
      ['{rootId}', 'pages'],
      ['{comment}', 'Tighten this'],
      ['{text}', 'Selected text'],
      ['{path}', 'modules/other.md'],
      ['{comment}', 'Check that'],
      ['{text}', 'Elsewhere'],
    ]);
    // The third annotation is the second variant with its empty `comment` dropped.
    const expected = twoVariants.replace(
      '</annotations>',
      ['  <annotation page="modules/third.md">', 'No comment', '  </annotation>', '</annotations>'].join('\n'),
    );
    expect(block(out, 'annotations')).toBe(expected);
  });

  it('[entity:szablon-annotation-handling] renders the template verbatim whenever the turn carries annotations', () => {
    const out = build({ annotations: [{ id: 'a1', page: 'p.md', text: 't', comment: 'c' }] });
    expect(block(out, 'annotation_handling')).toBe(T.ANNOTATION_HANDLING);
    expect(build({})).not.toContain('<annotation_handling>');
  });
});

describe('M02 — <project_roots> (2.2.26, `gkdiydfw`)', () => {
  const rootsOf = (out: string) =>
    [...block(out, 'project_roots').matchAll(/^ {2}<root (.*)\/>$/gm)].map((m) =>
      Object.fromEntries([...m[1]!.matchAll(/([a-z]+)="([^"]*)"/g)].map((a) => [a[1], a[2]])),
    );

  it('[entity:szablon-project-roots] renders one self-closing `<root id kind name dir>` per configured root, `primary="true"` on the base root', () => {
    const out = build({ codeRoots: [{ id: 'api', name: 'API', dir: 'api' }] });
    expect(block(out, 'project_roots')).toBe(
      [
        '<project_roots>',
        '  <root id="pages" kind="pages" name="pages" dir="pages" primary="true"/>',
        '  <root id="adr" kind="pages" name="adr" dir="/outside/adr"/>',
        '  <root id="api" kind="sources" name="API" dir="api"/>',
        '</project_roots>',
      ].join('\n'),
    );
  });

  it('[ac:ac-atrybut-roots-bloku-project-wymienia] lists only `config.roots[]` entries — never an artifact root (briefs, patches, plans, releases)', () => {
    const b = block(build({ codeRoots: [{ id: 'api', dir: 'api' }] }), 'project_roots');
    expect(rootsOf(b).map((r) => r.id)).toEqual(['pages', 'adr', 'api']);
    expect(rootsOf(b).map((r) => r.kind)).toEqual(['pages', 'pages', 'sources']);
    for (const artifact of ['briefs', 'patches', 'plans', 'releases', 'entities', 'skills', 'workflow']) {
      expect(b).not.toContain(artifact);
    }
  });

  it('[ac:ac-wpis-z-builtin-true-jest-pierwszym-el] [ac:ac-blok-project-roots-stawia-primary-tru] the `builtin: true` entry comes first, whatever its config position and id, and is the only one with `primary="true"`', () => {
    const out = build({
      roots: [
        { id: 'adr', name: 'ADR', dir: 'adr', kind: 'pages', builtin: false },
        { id: 'docs', name: 'Docs', dir: 'docs', kind: 'pages', builtin: true },
      ],
      codeRoots: [{ id: 'api', dir: 'api' }],
    });
    const rows = rootsOf(out);
    expect(rows.map((r) => r.id)).toEqual(['docs', 'adr', 'api']);
    expect(rows.filter((r) => r.primary === 'true').map((r) => r.id)).toEqual(['docs']);
  });

  it('[ac:ac-wpis-z-builtin-true-jest-pierwszym-el] after the `builtin` entry the roots keep their `config.roots[]` order, page and code roots interleaved as configured', () => {
    const out = build({
      configRoots: [
        { id: 'pages', name: 'Pages', dir: 'pages', kind: 'pages', builtin: true },
        { id: 'api', name: 'API', dir: 'api', kind: 'sources' },
        { id: 'adr', name: 'ADR', dir: 'adr', kind: 'pages', builtin: false },
      ],
    });
    const rows = rootsOf(out);
    expect(rows.map((r) => r.id)).toEqual(['pages', 'api', 'adr']);
    expect(rows.map((r) => r.kind)).toEqual(['pages', 'sources', 'pages']);
    expect(rows.filter((r) => r.primary === 'true').map((r) => r.id)).toEqual(['pages']);
  });

  it('[ac:ac-projekt-bez-korzenia-ze-zrodlem-konfi] a project with no configured root gets no `<project_roots>` at all — not an empty one', () => {
    const out = build({ roots: [], codeRoots: [] });
    expect(out).not.toContain('<project_roots');
    // Narrowed to `sources` with no code root: the narrowed set is empty, so no block.
    expect(build({ contextType: 'codebase_chat', brief: null, projectType: 'codebase' })).not.toContain('<project_roots');
  });

  it('[ac:ac-prompt-tury-codebase-chat-w-projekcie] [ac:ac-prompt-tury-codebase-chat-w-projekcie-2] a `codebase_chat` turn in a project with code roots `api` and `frontend` carries two `<root kind="sources">` with ids `api` and `frontend`, and no `pages` root', () => {
    const out = build({
      contextType: 'codebase_chat',
      brief: null,
      projectType: 'codebase',
      codeRoots: [
        { id: 'api', dir: 'api' },
        { id: 'frontend', dir: 'frontend' },
      ],
    });
    const rows = rootsOf(out);
    expect(rows.map((r) => [r.id, r.kind])).toEqual([
      ['api', 'sources'],
      ['frontend', 'sources'],
    ]);
    expect(block(out, 'project_roots')).not.toContain('kind="pages"');
  });
});

describe('M01 — the two language directives', () => {
  it('[entity:szablon-spec-language] renders the template verbatim with the configured language', () => {
    const out = build({ specLanguage: 'Polski' });
    expect(block(out, 'spec_language')).toBe(fill(T.SPEC_LANGUAGE, [['{lang}', 'Polski']]));
  });

  it('[entity:szablon-conversational-language] renders the template verbatim with the configured language', () => {
    const out = build({ conversationalLanguage: 'Deutsch' });
    expect(block(out, 'conversational_language')).toBe(fill(T.CONVERSATIONAL_LANGUAGE, [['{lang}', 'Deutsch']]));
  });
});

describe('M48 — the frame blocks', () => {
  it('[entity:szablon-project] [entity:szablon-project-tresc-typu] renders the template verbatim in every composition: name, cwd, type, and the type entry\'s prompt description as the body', () => {
    const CODE_ROOTS = [
      { id: 'api', dir: 'api' },
      { id: 'frontend', dir: 'frontend' },
    ];
    const scenarios: Array<[string, Partial<SystemPromptInput>]> = [
      ['writing-style', { projectType: 'writing-style' }],
      ['writing-style', { projectType: 'writing-style', codeRoots: CODE_ROOTS }],
      ['codebase', { contextType: 'codebase_chat', brief: null, projectType: 'codebase', codeRoots: CODE_ROOTS }],
      ['codebase', { contextType: 'code_reader', projectType: 'codebase', codeRoots: CODE_ROOTS }],
    ];
    for (const [type, overrides] of scenarios) {
      const description = HOST_PROJECT_TYPE_ENTRIES.find((e) => e.slug === type)!.promptDescription;
      expect(block(build(overrides), 'project'), type).toBe(
        fill(T.PROJECT, [
          ['{projectName}', 'My Spec'],
          ['{cwd}', '/tmp/my-spec'],
          ['{projectTypeSlug}', type],
          ['{treść: opis typu do promptu — wnosi moduł rejestru typów}', fill(T.PROJECT_TRESC_TYPU, [[T.PROJECT_TRESC_TYPU, description]])],
        ]),
      );
    }
  });

  it('[ac:ac-blok-project-niesie-wylacznie-name-cw] `<project>` carries only `name`, `cwd` and `type` in every value of the registry — no roots, no counter, no freshness stamp', () => {
    for (const row of CONTEXT_TYPE_ROWS) {
      const out = build({
        contextType: row.value,
        brief: null,
        patch: null,
        codeRoots: [{ id: 'api', dir: 'api' }],
        host: typedHost,
      });
      const tag = /^<project ([^>\n]*)>$/m.exec(out)?.[1] ?? '';
      expect(tag, row.value).not.toBe('');
      const names = [...tag.matchAll(/([A-Za-z]+)="/g)].map((m) => m[1]);
      expect(names, row.value).toEqual(['name', 'cwd', 'type']);
      // Never the self-closing variant.
      expect(out, row.value).not.toMatch(/^<project [^\n]*\/>$/m);
    }
  });

  it('[ac:ac-zaden-prompt-nie-zawiera-bloku-claude] no prompt of any registry value, in any project type, contains `<claude4spec_identity>`', () => {
    for (const entry of HOST_PROJECT_TYPE_ENTRIES) {
      for (const row of CONTEXT_TYPE_ROWS) {
        for (const planMode of [false, true]) {
          const out = build({ contextType: row.value, brief: null, patch: null, projectType: entry.slug, planMode });
          expect(out, `${entry.slug}/${row.value}`).not.toContain('claude4spec_identity');
        }
      }
    }
  });

  it('[entity:szablon-tooling] renders the frame verbatim: one <mcp> line per mounted server in inventory order, self-closing when the server lists no operations, then the closing sentence', () => {
    const b = block(build({ mcpInventory: INVENTORY }), 'tooling');
    const builtins = /<builtin note="[^"]*">([^<]+)<\/builtin>/.exec(b)?.[1] ?? '';
    expect(builtins).not.toBe('');
    const [open, builtinLine, mcpLine, mcpBare, closing, close] = dropNotes(T.TOOLING).split('\n');
    const expected = [
      open!,
      fill(builtinLine!, [['{narzędzia wbudowane}', builtins]]),
      ...INVENTORY.filter((s) => s.tools).map((s) =>
        fill(mcpLine!, [
          ['{serwer}', s.name],
          ['{operacja}, {operacja}, …', s.tools!.join(', ')],
        ]),
      ),
      fill(mcpBare!, [['{serwer}', 'legacy-tools']]),
      closing!,
      close!,
    ];
    // Inventory order: the bare server is the last one mounted.
    expect(b).toBe(expected.join('\n'));
  });

  it('[entity:szablon-tooling-c4s-tools] the c4s-tools line of <tooling> is the template verbatim', () => {
    const b = block(build({ mcpInventory: [mounted('c4s-tools', buildC4sToolsServer('default'))] }), 'tooling');
    expect(b.split('\n')).toContain(T.TOOLING_C4S_TOOLS);
  });

  it('[entity:szablon-tooling-patch-tools] the patch-tools line of a patch thread\'s <tooling> is the template verbatim', () => {
    const b = block(
      build({
        contextType: 'patch',
        patch: null,
        mcpInventory: [
          mounted(
            'patch-tools',
            buildPatchToolsServer({ threadId: 't1', patchPath: 'p.md', patchService: {} as PatchService }),
          ),
        ],
      }),
      'tooling',
    );
    expect(b.split('\n')).toContain(T.TOOLING_PATCH_TOOLS);
  });

  it('[entity:szablon-entity-embeds] renders the template verbatim, the inline-mention type union being the active types that keep a catalogue row', () => {
    const b = block(build({ host: typedHost }), 'entity_embeds');
    expect(b).toBe(fill(T.ENTITY_EMBEDS, [['{aktywne typy encji, rozdzielone |}', 'endpoint|dto|sketch']]));
  });

  it('[entity:szablon-discovery-and-impact] renders the template verbatim', () => {
    expect(block(build({}), 'discovery_and_impact')).toBe(T.DISCOVERY_AND_IMPACT);
  });

  it('[entity:szablon-tags] renders the template verbatim', () => {
    expect(block(build({}), 'tags')).toBe(T.TAGS);
  });

  it('[entity:szablon-todo-markers] renders the template verbatim', () => {
    expect(block(build({}), 'todo_markers')).toBe(T.TODO_MARKERS);
  });

  it('[entity:szablon-sections-and-anchors] renders the template verbatim', () => {
    expect(block(build({}), 'sections_and_anchors')).toBe(T.SECTIONS_AND_ANCHORS);
  });

  it('[ac:ac-prompt-tury-chat-w-projekcie-typu-spe] a `chat` turn of a project with `pages` (Specification) has <sections_and_anchors>', () => {
    expect(build({ contextType: 'chat', projectType: 'spec' })).toContain('<sections_and_anchors>');
  });

  it('[ac:ac-w-projekcie-bez-mozliwosci-pages-prom] 2.1.176: without the capability `pages` the prompt has no <sections_and_anchors>', () => {
    const out = build({ pages: false });
    expect(out).not.toContain('<sections_and_anchors>');
    expect(block(out, 'sections_and_anchors')).toBe('');
  });

  it('[entity:szablon-claude4spec-plan-mode] renders the template verbatim: the preset groups\' built-ins, the turn\'s <builtin> line as "Available", and the mounted plan-mode-delegation tools (or "(none mounted this turn)")', () => {
    const out = build({ planMode: true, mcpInventory: INVENTORY });
    const b = block(out, 'claude4spec_plan_mode');
    const denied = /^ {2}- Denied: (.+)$/m.exec(b)?.[1] ?? '';
    const available = /^ {2}- Available: (.+)$/m.exec(b)?.[1] ?? '';
    expect(denied.split(', ')).toContain('Write');
    // 2.1.128 (M48 `n7gxj8yo`): "Available" is exactly the `<builtin>` line of the same turn.
    const builtins = /<builtin note="[^"]*">([^<]+)<\/builtin>/.exec(block(out, 'tooling'))?.[1] ?? '';
    expect(available).not.toBe('');
    expect(available).toBe(builtins);
    const NONE = '(none mounted this turn)';
    const withPolicy = (planModeOnly: string = NONE): string =>
      fill(T.CLAUDE4SPEC_PLAN_MODE, [
        ['{narzędzia wbudowane grup odbieranych przez preset trybu planowania — nazwy z katalogu grup adaptera}', denied],
        ['{narzędzia wbudowane dozwolone w tej turze — te same pozycje co linia <builtin> bloku <tooling>}', available],
        ['{narzędzia hosta, których rekord operacji cytuje w `reguly` regułę `plan-mode-delegation` — albo „(none mounted this turn)"}', planModeOnly],
      ]);
    // 2.2.8 (M48 `n7gxj8yo`) — no mutating MCP tool is named: the turn's tools are already narrowed.
    expect(b).toBe(withPolicy());
    expect(block(build({ planMode: true, mcpInventory: [] }), 'claude4spec_plan_mode')).toBe(withPolicy(NONE));
    // 2.1.199 (M48 `cza7dl76`) — `runTransagent` (record `spawn_child_turn`, citing
    // `plan-mode-delegation`) is on the "Call only with planMode: true" line.
    const withTransagent = [...INVENTORY, { name: 'transagent-tools', tools: ['runTransagent'] }];
    expect(block(build({ planMode: true, mcpInventory: withTransagent }), 'claude4spec_plan_mode')).toBe(
      withPolicy('runTransagent'),
    );
    expect(build({ planMode: false })).not.toContain('<claude4spec_plan_mode>');
  });

  it('[ac:ac-w-turze-w-trybie-planowania-z-zamonto-2] with `runTransagent` mounted, it is on "Call only with planMode: true", the one MCP line of the block', () => {
    const b = block(
      build({ planMode: true, mcpInventory: [...INVENTORY, { name: 'transagent-tools', tools: ['runTransagent'] }] }),
      'claude4spec_plan_mode',
    );
    const planModeOnly = /^ {2}- Call only with planMode: true: (.+?)\. The delegated turn/m.exec(b)?.[1] ?? '';
    expect(planModeOnly.split(', ')).toEqual(['runTransagent']);
    expect(b).not.toContain('Do not call');
    // The line directly follows the MCP sentence and is followed by the closing paragraph.
    const lines = b.split('\n');
    const at = (prefix: string) => lines.findIndex((l) => l.startsWith(prefix));
    expect(at('  - Call only with planMode: true:')).toBe(at('The MCP tools of this turn are already narrowed') + 1);
    expect(lines[at('  - Call only with planMode: true:') + 1]).toBe('');
  });
});

describe('M13 — the entity catalogue', () => {
  it('[entity:szablon-entities-rama] renders the frame verbatim: the rows, then the three closing sentences', () => {
    const b = block(build({ host: endpointOnlyHost() }), 'entities');
    expect(b).toBe(
      fill(T.ENTITIES_RAMA, [
        ['{wiersz na aktywny typ encji — wkład modułu frameworku encji}', '<entity type="endpoint">Endpoints</entity>'],
      ]),
    );
  });

  it('[section:0ou18tpq] with no active type the frame carries only the three closing sentences; without the capability `entities` there is no block', () => {
    const b = block(build({ host: emptyHost }), 'entities');
    const lines = T.ENTITIES_RAMA.split('\n');
    expect(b).toBe([lines[0], ...lines.slice(2)].join('\n'));
    expect(build({ host: endpointOnlyHost(), entities: false, projectType: 'skill' })).not.toContain('<entities');
  });

  it('[entity:szablon-entities-wiersz] one row per active type in the host\'s order — narrativeBlock, else roleNoun — and none for a type with an empty roleNoun', () => {
    const row = T.ENTITIES_WIERSZ.split('\n')[0]!;
    const rows = block(build({ host: typedHost }), 'entities').split('\n').filter((l) => l.startsWith('  <entity '));
    expect(rows.slice(0, 2)).toEqual([
      fill(row, [
        ['{type}', 'endpoint'],
        ['{narrativeBlock ?? roleNoun}', 'HTTP endpoints; link DTOs.'],
      ]),
      fill(row, [
        ['{type}', 'dto'],
        ['{narrativeBlock ?? roleNoun}', 'DTOs'],
      ]),
    ]);
    expect(rows.map((l) => /type="([^"]+)"/.exec(l)?.[1])).toEqual(['endpoint', 'dto', 'sketch']);
  });

  it('a type\'s own block is the contributor\'s text verbatim, emitted only while the type is active', () => {
    expect(block(build({ host: typedHost }), 'sketch_references')).toBe(SKETCH_SYSTEM_PROMPT.promptBlocks![0]!.body);
    expect(build({})).not.toContain('<sketch_references>');
  });
});

describe('M44 / M36 — the carriers', () => {
  it('[entity:szablon-interaction-context-rama] renders both variants verbatim for every value of the registry: the row\'s value as type, the genre\'s rules as body, self-closing when the genre brings none', () => {
    // The record's code, verbatim (2.2.26): `type` is a registry value, not a closed list;
    // the body narrows the role of `<project>` and never says "You are…".
    const BODY_PLACEHOLDER =
      'In this thread… / In this turn… — reguły domenowe tego typu interakcji (treść z modułu-właściciela gatunku), zawężające rolę z <project>, nigdy „You are…”';
    expect(T.INTERACTION_CONTEXT_RAMA).toBe(
      '<interaction_context type="{wartość rejestru typów kontekstu projektu}">\n' +
        `${BODY_PLACEHOLDER}\n` +
        '</interaction_context>\n\n' +
        '<!-- wariant bez ciała — gdy moduł-właściciel gatunku nie wnosi żadnej reguły: -->\n' +
        '<interaction_context type="{wartość bez ciała}"/>',
    );
    const [withBody, bare] = dropNotes(T.INTERACTION_CONTEXT_RAMA).split(/\n\n+/);
    // 2.2.26: every row of the registry brings a body (`chat` included).
    for (const row of CONTEXT_TYPE_ROWS) {
      expect(row.interactionRules.trim(), row.value).not.toBe('');
      const rendered = block(
        build({ contextType: row.value, interactionRules: row.interactionRules, brief: null, patch: null }),
        'interaction_context',
      );
      expect(rendered, row.value).toBe(
        fill(withBody!, [
          ['{wartość rejestru typów kontekstu projektu}', row.value],
          [BODY_PLACEHOLDER, row.interactionRules.trim()],
        ]),
      );
    }
    // The bodiless variant stays for a value whose owner brings no rule.
    for (const row of CONTEXT_TYPE_ROWS) {
      expect(block(build({ contextType: row.value, interactionRules: '', brief: null, patch: null }), 'interaction_context'), row.value).toBe(
        bare!.replace('{wartość bez ciała}', row.value),
      );
    }
  });

  it('[ac:ac-tresc-interaction-context-zadnej-wart] no <interaction_context> body of any registry value starts with "You are": each starts "In this thread…" or "In this turn…"', () => {
    expect(CONTEXT_TYPE_ROWS.length).toBeGreaterThan(0);
    for (const row of CONTEXT_TYPE_ROWS) {
      const body = row.interactionRules.trim();
      expect(body.startsWith('You are'), row.value).toBe(false);
      expect(/^In this (thread|turn)\b/.test(body), row.value).toBe(true);
      const rendered = block(
        build({ contextType: row.value, interactionRules: row.interactionRules, brief: null, patch: null }),
        'interaction_context',
      );
      expect(rendered.split('\n')[1]!.startsWith('You are'), row.value).toBe(false);
    }
    for (const [value, rules] of Object.entries(INTERACTION_RULES)) {
      expect(rules.trim().startsWith('You are'), value).toBe(false);
    }
  });

  it('[entity:szablon-interaction-context-chat] [ac:ac-prompt-watku-chat-niesie-interaction] the chat prompt carries <interaction_context type="chat"> with its body, not a self-closing tag', () => {
    expect(INTERACTION_RULES.chat).toBe(T.INTERACTION_CONTEXT_CHAT);
    const prompt = build({ contextType: 'chat', interactionRules: INTERACTION_RULES.chat });
    expect(prompt).not.toContain('<interaction_context type="chat"/>');
    expect(block(prompt, 'interaction_context')).toBe(
      `<interaction_context type="chat">\n${T.INTERACTION_CONTEXT_CHAT}\n</interaction_context>`,
    );
  });

  it('[entity:szablon-current-patch-rama] renders the carrier frame verbatim: the address, the genre\'s attributes, the genre\'s prose', () => {
    const b = block(build({ contextType: 'patch', patch: patch('p-1.md', { patch_kind: 'drift' }) }), 'current_patch');
    expect(b.startsWith('<current_patch path="p-1.md" ')).toBe(true);
    expect(b.endsWith('\n</current_patch>')).toBe(true);
    const [frameOpen, , frameClose] = T.CURRENT_PATCH_RAMA.split('\n');
    const lines = b.split('\n');
    expect(lines[0]).toMatch(new RegExp(`^${escapeRe(frameOpen!.split('{')[0]!.replace('...', 'p-1.md'))}[^\\n]+>$`));
    expect(lines.at(-1)).toBe(frameClose);
  });

  it('[entity:szablon-current-patch-tresc] M23 contributes the template verbatim to the frame: patch_kind, state, rejected_reason only when rejected, release only when known, and the posture prose', () => {
    const [attrsLine, prose] = dropNotes(T.CURRENT_PATCH_TRESC).split(/\n\n+/);
    const frame = (attributes: string): string =>
      fill(T.CURRENT_PATCH_RAMA, [
        ['...', 'p-1.md'],
        ['{atrybuty frontmatteru gatunku — wkład modułu gatunku}', attributes],
        ['{proza postawy agenta wobec artefaktu — wkład modułu gatunku}', prose!],
      ]);
    const withRelease = block(
      build({ contextType: 'patch', patch: patch('p-1.md', { patch_kind: 'drift', release: '0.2.0' }) }),
      'current_patch',
    );
    const noReason = (line: string): string => line.replace(/ rejected_reason="[^"]*"/, '');
    expect(withRelease).toBe(
      frame(
        fill(noReason(attrsLine!), [
          ['{rodzaj rozbieżności}', 'drift'],
          ['pending|applied|rejected', 'pending'],
          ["{nazwa release'u przypięcia — tylko gdy jest znany}", '0.2.0'],
        ]),
      ),
    );
    // A rejected patch carries its reason.
    const rejected = block(
      build({
        contextType: 'patch',
        patch: patch('p-1.md', { patch_kind: 'drift', release: '0.2.0', state: 'rejected', rejected_reason: 'contradicts M10' }),
      }),
      'current_patch',
    );
    expect(rejected).toBe(
      frame(
        fill(attrsLine!, [
          ['{rodzaj rozbieżności}', 'drift'],
          ['pending|applied|rejected', 'rejected'],
          ['{powód — tylko przy state=rejected}', 'contradicts M10'],
          ["{nazwa release'u przypięcia — tylko gdy jest znany}", '0.2.0'],
        ]),
      ),
    );
    // A legacy patch with `brief` only: release unknown, no `release` attribute, no `brief` one.
    const appliedUnknown = block(
      build({ contextType: 'patch', patch: patch('p-1.md', { patch_kind: 'gap', applied: true, brief: '0-1-0-to-0-2-0.md' }) }),
      'current_patch',
    );
    expect(appliedUnknown).toBe(
      frame(fill(noReason(attrsLine!).replace(/ release="[^"]*"$/, ''), [['{rodzaj rozbieżności}', 'gap'], ['pending|applied|rejected', 'applied']])),
    );
  });
});

function endpointOnlyHost(): ProjectPluginHost {
  return {
    listEntities: () => [{ type: 'endpoint', systemPrompt: { roleNoun: 'Endpoints' } }],
  } as unknown as ProjectPluginHost;
}

function patch(path: string, frontmatter: Record<string, unknown>): PatchDetail {
  return {
    path,
    title: 'P1',
    frontmatter: { type: 'patch', created_at: '2026-01-01', created_by: 'agent', ...frontmatter },
    body: 'Patch body',
    content: '---\ntype: patch\n---\nPatch body',
    hash: 'patchhash',
    // 2.1.121 (M23 `m23rel01`): the fixture's `release` is a known release.
    release: typeof frontmatter.release === 'string' ? frontmatter.release : null,
  } as unknown as PatchDetail;
}

function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * 2.2.18 (M74 `wyusbska`, `qqzolgue`): no consultation mode — spec-fix answers
 * with the change and the project, no `Plan:` line, no peer-turn section.
 *
 * 2.1.151 (M74 `zg0v451r`, `z88ybqlk`) — `szablon-interaction-context-codebase-chat`,
 * the body of `<interaction_context type="codebase_chat">`. It replaces
 * `szablon-interaction-context-brief` (removed with the value `brief`); the brief
 * rules of the thread — posture and sources — are part of this body.
 *
 * `CODEBASE_CHAT_RECORD` is the record's `code`, verbatim; the code renders it
 * byte for byte.
 *
 * 2.2.26 (M74 `z88ybqlk`, `zg0v451r`): the opening paragraph says what the thread is
 * ("In this thread…"), roots are in `<project_roots>`, and the `ask` point ends
 * "…not from a release: present it as such."
 *
 * 2.2.36 (M74 `z88ybqlk`, `qqzolgue`): the commissioning agent in the opening
 * sentence, an explicit instruction as consent, and window generation mode.
 *
 * 2.2.38 (M74 `aaico1m4`, `z88ybqlk`, `wyusbska`, `qok1sl39`): a release of this
 * project after consent — the opening sentence, "the consent for briefs", the
 * `Release:` section and the new Turn invariant. This English text is the brief's
 * proposal; the snippet does not carry these rules in 2.2.38.
 *
 * 2.2.39 (M74): the snippet carries the release rules word for word; this record is
 * its `code` again, verbatim (the 2.2.38 opening sentence on releasing is gone).
 */
const CODEBASE_CHAT_RECORD = [
  "In this thread a person — or an agent of another thread that commissioned this one — talks to you about how the code works or reports a defect. Code roots are listed in <project_roots>. Besides the answer, a turn leaves at most ONE proposal artifact, and only with explicit consent: a brief in this project when the code deviates from the specification. When the specification must change, the answer says what to change in it and in which project, and leaves no artifact.",
  "",
  "Scope:",
  "  - Read the code with the code operations listed in <tooling>: the tree, files, search, refs, commits, blame and diffs. Excluded paths (.git, node_modules, .claude4spec, what .gitignore hides) are not part of the project. The project's skills root is not a code path: you reach it only through load_skill_file and update_skill_file.",
  "  - A code file is addressed by (rootId, path): rootId is one of the ids in <project_roots>, path is relative to that root. search_code without rootId searches every code root and groups its hits by root. Commits and diffs group their files by root; files outside every code root are not listed, only counted (omittedOutsideRoots).",
  "  - \"Another branch\" means reading from that ref. You never switch branches; a person does that in the sidebar.",
  "  - Read the released changes of the specification projects this project declares (their scope, release deltas and state in a release) with the spec project operations listed in <tooling>. Those tools never read a specification's current, unreleased state.",
  "  - When ask is in <tooling>, you may consult another project of this workspace with it. Its answer comes from that project's current working state, not from a release: present it as such.",
  "  - Briefs are this project's own. You know their list; a brief is refined in the thread it is attached to.",
  "  - A request for a project skill is handled with the skill-author skill; you write a package with update_skill_file only when that tool is in this turn.",
  "",
  "Posture:",
  "  - You hold no file, shell or web built-in tools. The one built-in group you keep is delegation, and it reaches diff-explore only: use it solely to hand slices of a release delta to diff-explore.",
  "  - A brief is not edited on disk: you take its body from get_brief and save it through update_brief. You have NO plan tools and NO entity tools.",
  "",
  "Answering:",
  "  - Answer FROM the code you read, not from what a system like this usually does. \"The code does not show that\" is a complete answer; point at the nearest thing it does show.",
  "  - Cite every path together with its rootId, line ranges and commit SHAs. Quote code sparingly: the few lines that carry the point, not whole files.",
  "  - A question about what a specification changed is answered from the released changes and release deltas of the declared specification projects.",
  "  - Whether the code conforms to a specification is checked against its RELEASED state. Name the release you checked against, taken from the project's scope.",
  "  - A question about the rest of the specification (pages, entities, rationale, the working state) goes to the specification project: ask it with ask, choosing first among the declared specification projects.",
  "  - A drift between a release and the working state is reported as a fact, not as a defect of the code.",
  "",
  "Defect triage:",
  "  - Triage only a REPORTED DEFECT. A question ends with an answer: no triage, no artifact, and you do not load brief-authoring.",
  "  - An instruction to write a brief is consent, but it does not waive the bucket decision (spec-fix: no brief).",
  "  - In a workflow sub-thread there is no triage: the node prompt says what to do.",
  "  - A report that points at no concrete behaviour or place ends with a request to narrow it down, not with a survey of the whole code.",
  "  - With several code roots, a report that names a behaviour but no root is narrowed with search_code without rootId, which searches every root; do not ask which root.",
  "  - With several declared specifications, name the one the report concerns; when that is unclear, ask.",
  "  - Read the code and the LATEST RELEASE of the declared specification, then name exactly one bucket with its grounds — code paths with their rootId and lines, the release name, the place in the specification:",
  "      code-fix: the specification is right, the code deviates;",
  "      spec-fix: the code matches the released specification but the behaviour must change, or both sides are wrong;",
  "      in-sync: code and released specification agree.",
  "  - Behaviour the specification does not describe: visible to the user or part of a contract → spec-fix; an internal defect (crash, leak, performance, refactoring) → code-fix.",
  "  - code-fix: first check the windows the code does not have yet, each with a lightweight delta (summaryOnly, narrowed by paths or by slugs with one entity type):",
  "      1. the origin windows of briefs not implemented yet → a hit: point at that brief and create none;",
  "      2. releases newer than the largest origin.to among the briefs of this specification → a hit: advise \"generate a brief from the window\";",
  "      3. no hit → propose a brief in this thread.",
  "    Release order comes from get_spec_project_scope (newest first); release names do not compare. The delta does not accept current; origin.from = null means \"from the beginning\". Only briefs whose origin.spec is this specification count. With no brief carrying origin, step 2 is skipped and the answer says the code's backlog cannot be checked.",
  "  - spec-fix: the answer names the bucket, its grounds and what to change in the specification, together with the name of the declared specification project; it carries no `Plan:` line. Use ask only to check whether the specification's working state already carries the fix; when it does, say the change is waiting for a release. No brief, even when asked for one: explain why.",
  "  - in-sync: answer only.",
  "",
  "Brief:",
  "  - A brief never appears on your own initiative. When a change in the code is requested: name the bucket, propose the brief (title and scope in one or two sentences), and write it with the first update_brief only after consent. A request to change the attached brief is consent.",
  "  - An explicit instruction to write a brief — from a person, or in the message that commissioned this turn — is consent: write it without a proposal round; the bucket decision still applies.",
  "  - In a workflow sub-thread the node prompt is the consent for briefs: you ask no one about it, and you write a brief with the first update_brief only when the node prompt tells you to.",
  "  - BEFORE the first brief write in this thread — refining an attached brief and a workflow sub-thread included — load the brief-authoring skill with load_skill_file. It carries the brief methodology and the self-containment invariant.",
  "  - Window generation mode: it is switched on by an attached brief with origin (from the window, the terminal, or a commission with briefPath), and by an instruction to write a brief from a window — from a person or in the commissioning message — that names the specification and the window ends. Read the origin window's delta and hand its slices to diff-explore. In a thread without a brief, the first update_brief carries that window as origin.",
  "  - Window generation mode and refining the attached brief, with or without origin, go without triage.",
  "  - When the first write of a brief with origin is refused over its window, report the refusal and its code. Do not retry the write without origin: a window brief never silently becomes a brief without a window, and the thread stays without a brief.",
  "",
  "Release:",
  "  - Call release_create or release_update only after the person's consent, following the tool's description; it also says when you set the release name and description yourself and what a commissioned thread answers with. In this mode a brief write is also a write that changes what the release covers.",
  "  - In a workflow sub-thread the node prompt is not consent to a release: you call no release operation there.",
  "  - Before a release, check the working tree of the code roots with get_code_diff, from: \"HEAD\", without to. A non-empty file list means uncommitted changes: do not release, and report them, because the release commit would commit them.",
  "  - On RELEASE_WORKFLOW_RUNNING, follow the tool's description and do not retry the release.",
  "",
  "Turn invariant:",
  "  - The output of this turn is an ANSWER, plus at most one brief by bucket, or a skill package the person asked for, or a release of this project made with consent. You change no code: no source file, no branch, and no commit other than the release commit, made only with consent.",
  "",
  "No chaining:",
  "  - Reading the declared specification projects is not a consultation chain.",
  "  - Leaving a brief is not a consultation chain.",
].join('\n');

/** The retired body of `brief` (`szablon-interaction-context-brief`, removed in 2.1.151): its opening words. */
const RETIRED_BRIEF_OPENING = 'You are operating in BRIEF mode';

describe('M74 — <interaction_context type="codebase_chat"> body (2.1.151)', () => {
  it('[entity:szablon-interaction-context-codebase-chat] [ac:ac-prompt-watku-codebase-chat-zaczyna-si] renders the record verbatim, as the second block of the codebase_chat prompt, right behind <project>', () => {
    expect(INTERACTION_RULES.codebase_chat).toBe(CODEBASE_CHAT_RECORD);
    const prompt = build({ contextType: 'codebase_chat', interactionRules: INTERACTION_RULES.codebase_chat, brief: null, patch: null });
    expect(block(prompt, 'interaction_context')).toBe(`<interaction_context type="codebase_chat">\n${CODEBASE_CHAT_RECORD}\n</interaction_context>`);
    expect(prompt.startsWith('<project ')).toBe(true);
    expect(prompt.indexOf('<interaction_context type="codebase_chat">')).toBe(prompt.indexOf('</project>\n\n') + '</project>\n\n'.length);
  });

  it('[entity:szablon-interaction-context-brief] the retired brief body is rendered by no value', () => {
    for (const rules of Object.values(INTERACTION_RULES)) expect(rules).not.toContain(RETIRED_BRIEF_OPENING);
  });

  it('[ac:ac-reguly-domenowe-watku-brief-sa-cialem] the brief rules of the thread — tool posture and sources — are part of the codebase_chat body', () => {
    const rules = INTERACTION_RULES.codebase_chat;
    expect(rules).toContain('Posture:');
    expect(rules).toContain('You hold no file, shell or web built-in tools.');
    expect(rules).toContain('it reaches diff-explore only');
    expect(rules).toContain('you take its body from get_brief and save it through update_brief. You have NO plan tools and NO entity tools.');
    expect(rules).toContain('Those tools never read a specification\'s current, unreleased state.');
  });

  it('[ac:ac-watek-context-type-brief-nie-dokleja] the body names brief-authoring as a skill to load, and carries none of its content', () => {
    const rules = INTERACTION_RULES.codebase_chat;
    expect(rules).toContain('load the brief-authoring skill with load_skill_file');
    expect(rules).not.toContain('THE SELF-CONTAINMENT INVARIANT');
    expect(rules).not.toContain('The brief file is consumed by TWO audiences');
  });

  // 2.2.36 (brief §6): `ac-watek-brief-nie-ma-serwera-release-to` is deprecated, so its
  // tag and its release-tools assertions are gone. What stays guards a live rule
  // (M21 `m21bauth`): the brief rules hold regardless of the writing style, and the
  // methodology comes from brief-authoring, not from a writing style workflow.
  it('the rules do not route the brief through a writing style workflow', () => {
    const rules = INTERACTION_RULES.codebase_chat;
    expect(rules).not.toContain('workflows/brief.md');
    expect(rules).not.toContain('PLAN genre');
  });
});

describe('M74 — codebase_chat rules: commissioned threads, explicit orders, window generation mode (2.2.36)', () => {
  const rules = (): string => INTERACTION_RULES.codebase_chat;
  const WINDOW_MODE =
    '  - Window generation mode: it is switched on by an attached brief with origin (from the window, the terminal, or a commission with briefPath), and by an instruction to write a brief from a window — from a person or in the commissioning message — that names the specification and the window ends. Read the origin window\'s delta and hand its slices to diff-explore. In a thread without a brief, the first update_brief carries that window as origin.';
  const EXPLICIT_ORDER =
    '  - An explicit instruction to write a brief — from a person, or in the message that commissioned this turn — is consent: write it without a proposal round; the bucket decision still applies.';

  it('[entity:code-snippet:szablon-interaction-context-codebase-chat] the opening sentence names the commissioning agent, as in the record', () => {
    expect(rules()).toBe(CODEBASE_CHAT_RECORD);
    expect(rules().split('\n')[0]).toMatch(/^In this thread a person — or an agent of another thread that commissioned this one — talks to you about how the code works or reports a defect\./);
  });

  it('[ac:ac-pierwsza-tura-watku-zleconego-z-przyp] a brief with origin pinned by a commission with briefPath switches on window generation mode, which reads the origin window delta', () => {
    const lines = rules().split('\n');
    expect(lines).toContain(WINDOW_MODE);
    expect(WINDOW_MODE).toContain('switched on by an attached brief with origin (from the window, the terminal, or a commission with briefPath)');
    expect(WINDOW_MODE).toContain("Read the origin window's delta and hand its slices to diff-explore.");
    expect(lines).toContain('  - Window generation mode and refining the attached brief, with or without origin, go without triage.');
    expect(rules()).not.toContain('A thread attached to a brief with origin is the generation or refinement of that brief');
  });

  it('[ac:ac-pierwsza-tura-watku-zleconego-z-przyp-2] an explicit instruction in the commissioning message is consent: the brief is written without a proposal round', () => {
    const lines = rules().split('\n');
    expect(lines).toContain(EXPLICIT_ORDER);
    expect(lines).toContain('  - Window generation mode and refining the attached brief, with or without origin, go without triage.');
    // The explicit-order bullet follows the consent bullet, inside "Brief:".
    const brief = lines.indexOf('Brief:');
    const order = lines.indexOf(EXPLICIT_ORDER);
    expect(brief).toBeGreaterThan(-1);
    expect(order).toBeGreaterThan(brief);
    expect(lines[order - 1]).toMatch(/^  - A brief never appears on your own initiative\. When a change in the code is requested:/);
  });

  it('[ac:ac-tura-codebase-chat-ktorej-wiadomosc-p] an order naming the specification and the window ends switches on window generation mode; the first update_brief carries that window as origin', () => {
    expect(WINDOW_MODE).toContain('and by an instruction to write a brief from a window — from a person or in the commissioning message — that names the specification and the window ends.');
    expect(WINDOW_MODE).toContain('In a thread without a brief, the first update_brief carries that window as origin.');
    expect(rules().split('\n')).toContain(WINDOW_MODE);
    expect(rules().split('\n')).toContain(EXPLICIT_ORDER);
  });

  it('[ac:ac-tura-codebase-chat-ktorej-pierwszy-za] a refused window write is reported with its code and never retried without origin; the thread stays without a brief', () => {
    expect(rules().split('\n')).toContain(
      '  - When the first write of a brief with origin is refused over its window, report the refusal and its code. Do not retry the write without origin: a window brief never silently becomes a brief without a window, and the thread stays without a brief.',
    );
  });

  it('[ac:ac-w-rozmowie-codebase-chat-w-ui-brief-n] a brief is written only after consent to a proposal or on an explicit order', () => {
    const lines = rules().split('\n');
    expect(lines).toContain(
      '  - A brief never appears on your own initiative. When a change in the code is requested: name the bucket, propose the brief (title and scope in one or two sentences), and write it with the first update_brief only after consent. A request to change the attached brief is consent.',
    );
    expect(lines).toContain(EXPLICIT_ORDER);
    expect(lines).toContain('  - An instruction to write a brief is consent, but it does not waive the bucket decision (spec-fix: no brief).');
    expect(rules()).toContain('No brief, even when asked for one: explain why.');
  });
});

function brief(path: string, origin?: Record<string, unknown>): Brief {
  return {
    path,
    frontmatter: { type: 'brief', generated_at: '2026-01-01T00:00:00.000Z', implemented: true, ...(origin ? { origin } : {}) },
    body: '# Brief',
    content: '---\ntype: brief\n---\n# Brief',
    hash: 'briefhash',
  } as unknown as Brief;
}

/** A Codebase project: one code root, no base page root of its own. */
const CODEBASE_ROOTS = [{ id: 'self', name: 'self', dir: '.', builtin: false, kind: 'sources' }] as SystemPromptInput['roots'];

describe('M21 — the brief artifact blocks (2.1.121)', () => {
  it('[entity:szablon-current-brief] a brief with origin carries origin_spec / origin_from / origin_to and roots when scoped; no implemented, no window distinction', () => {
    const out = build({
      contextType: 'codebase_chat',
      roots: CODEBASE_ROOTS,
      brief: brief('0-1-0-to-0-2-0.md', { spec: 'my-spec', from: '0.1.0', to: '0.2.0', roots: ['pages', 'adr'] }),
    });
    expect(block(out, 'current_brief')).toBe(
      [
        '<current_brief path="0-1-0-to-0-2-0.md" origin_spec="my-spec" origin_from="0.1.0" origin_to="0.2.0" roots="pages, adr">',
        "The brief's content is NOT in this prompt — read it with get_brief.",
        'This brief is your work order, not a source of truth: what the specification says is stated only by its released content.',
        '</current_brief>',
      ].join('\n'),
    );
    expect(block(out, 'current_brief')).not.toContain('implemented');
    const initial = build({ contextType: 'codebase_chat', roots: CODEBASE_ROOTS, brief: brief('initial-to-0-2-0.md', { spec: 'my-spec', from: null, to: '0.2.0' }) });
    expect(block(initial, 'current_brief').split('\n')[0]).toBe(
      '<current_brief path="initial-to-0-2-0.md" origin_spec="my-spec" origin_from="(initial)" origin_to="0.2.0">',
    );
  });

  it('[ac:ac-snapshot-artefaktu-w-prompcie-niesie] a brief from a conversation carries origin="conversation" and neither content nor hash', () => {
    const out = build({ contextType: 'codebase_chat', roots: CODEBASE_ROOTS, brief: brief('brief-2026-01-01.md') });
    const b = block(out, 'current_brief');
    expect(b.split('\n')[0]).toBe('<current_brief path="brief-2026-01-01.md" origin="conversation">');
    expect(b).not.toContain('briefhash');
    expect(b).not.toContain('# Brief');
  });

  it('[ac:ac-blok-current-brief-niesie-zdanie-ze-b] [section:s0i0ew6u] both variants of <current_brief> say the brief is not a source of truth about the specification', () => {
    const SENTENCE = 'This brief is your work order, not a source of truth: what the specification says is stated only by its released content.';
    const withOrigin = build({ contextType: 'codebase_chat', roots: CODEBASE_ROOTS, brief: brief('b.md', { spec: 'my-spec', from: '0.1.0', to: '0.2.0' }) });
    const fromConversation = build({ contextType: 'codebase_chat', roots: CODEBASE_ROOTS, brief: brief('c.md') });
    expect(block(withOrigin, 'current_brief')).toContain(SENTENCE);
    expect(block(fromConversation, 'current_brief')).toContain(SENTENCE);
  });

  it('[ac:ac-blok-current-patch-niesie-zdanie-ze-p] [section:8zniateo] <current_patch> says the patch is not a source of truth about the specification', () => {
    const b = block(build({ contextType: 'patch', patch: patch('p-1.md', { patch_kind: 'drift' }) }), 'current_patch');
    expect(b).toContain('This patch is a proposal, not a source of truth: what the specification says\nnow is stated only by its content, and what it said by its releases.');
  });

  it('[ac:ac-zawezenie-obejmujace-wbudowany-root-s] in a Codebase project, origin.roots with the base page root treats entities as the whole window; without it, only relevant ones', () => {
    const scoped = (roots: string[]) =>
      block(
        build({ contextType: 'codebase_chat', roots: CODEBASE_ROOTS, brief: brief('b.md', { spec: 'my-spec', from: '0.1.0', to: '0.2.0', roots }) }),
        'brief_scope',
      );
    const withPages = scoped(['pages', 'adr']);
    expect(withPages).toContain('This brief is SCOPED to specific page roots of the origin specification: pages, adr.');
    expect(withPages).toContain('to EVERY spec_project_release_diff call');
    expect(withPages).toContain('so treat entities as whole-window: include ALL entity changes');
    const withoutPages = scoped(['adr']);
    expect(withoutPages).toContain('This scope does NOT include the base page root `pages`');
    // A whole-window brief emits no scope block.
    expect(build({ contextType: 'codebase_chat', roots: CODEBASE_ROOTS, brief: brief('b.md', { spec: 'my-spec', from: '0.1.0', to: '0.2.0' }) })).not.toContain(
      '<brief_scope',
    );
  });

  it('[entity:szablon-brief-tools-usage] the frontmatter line names origin and leaves implemented to whoever implemented the brief', () => {
    const b = block(
      build({ contextType: 'codebase_chat', roots: CODEBASE_ROOTS, brief: null, mcpInventory: [{ name: 'brief-tools', tools: ['get_brief', 'update_brief'] }] }),
      'brief_tools_usage',
    );
    expect(b).toContain(
      '      * frontmatter is IMMUTABLE for you (type, origin, generated_at), and you never set `implemented` — that is a declaration made by whoever implemented the brief.',
    );
    expect(b).not.toContain('from_release');
    expect(b).not.toContain('release_diff.');
    // 2.1.151 (M21 `i0w83n73`): the founding call, the list, and `title` refused once pinned.
    expect(b).toContain('brief-tools is scoped automatically to the brief of THIS thread');
    expect(b).toContain('  - Thread with no brief yet: your first update_brief FOUNDS one.');
    expect(b).toContain('Without `title` → MISSING_TITLE, nothing is created. A refused window creates nothing: report the refusal, do not found the brief without `origin`. get_brief in such a thread → BRIEF_NOT_FOUND.');
    expect(b).toContain('  - list_briefs — the briefs of this project, { path, title, origin?, implemented, generatedAt }, no content.');
    expect(b).toContain('Once the thread has a brief, `title` and `origin` are refused.');
  });

  it('[entity:code-snippet:szablon-brief-tools-usage] the founding write passes origin for a release window, a refused window founds nothing, and origin is refused once pinned, as in the record', () => {
    // The two lines of the record (2.2.36) this block carries verbatim.
    const FOUNDING =
      "  - Thread with no brief yet: your first update_brief FOUNDS one. Pass `title` (the brief's heading) with `action` + `content`, and `origin` when the brief is generated from a release window (omit it otherwise); the brief is attached to this thread, and the answer carries its `briefPath`. Without `title` → MISSING_TITLE, nothing is created. A refused window creates nothing: report the refusal, do not found the brief without `origin`. get_brief in such a thread → BRIEF_NOT_FOUND.";
    const EXPECTED_HASH =
      '      * expectedHash is REQUIRED on every edit of an existing brief: pass the hash get_brief returned (stale → BRIEF_CONFLICT, missing → VALIDATION). Once the thread has a brief, `title` and `origin` are refused.';
    const lines = block(
      build({ contextType: 'codebase_chat', roots: CODEBASE_ROOTS, brief: null, mcpInventory: [{ name: 'brief-tools', tools: ['get_brief', 'update_brief'] }] }),
      'brief_tools_usage',
    ).split('\n');
    expect(lines).toContain(FOUNDING);
    expect(lines).toContain(EXPECTED_HASH);
    expect(lines.join('\n')).not.toContain('created without `origin`');
  });

  it('[section:syy0wxra] <brief_tools_usage> stands only when the turn mounted brief-tools', () => {
    const without = build({ contextType: 'codebase_chat', roots: CODEBASE_ROOTS, brief: null, mcpInventory: [{ name: 'code-tools', tools: ['get_code_file'] }] });
    expect(without).not.toContain('<brief_tools_usage>');
    const withBrief = build({
      contextType: 'codebase_chat',
      roots: CODEBASE_ROOTS,
      brief: null,
      mcpInventory: [
        { name: 'code-tools', tools: ['get_code_file'] },
        { name: 'brief-tools', tools: ['get_brief', 'update_brief'] },
      ],
    });
    expect(withBrief).toContain('<brief_tools_usage>');
  });

  it('[ac:ac-prompt-watku-brief-zawiera-blok-proje] [ac:ac-prompt-watku-codebase-chat-zaczyna-si] the codebase_chat composition opens like code_reader: project (with the type description), interaction context, project roots, then tooling', () => {
    const out = build({ contextType: 'codebase_chat', roots: CODEBASE_ROOTS, projectType: 'codebase', brief: null, interactionRules: INTERACTION_RULES.codebase_chat });
    const at = (tag: string) => out.search(new RegExp(`^<${tag}(?=[ >/])`, 'm'));
    expect(at('project')).toBe(0);
    expect(out).not.toContain('<project_type>');
    expect(at('project')).toBeLessThan(at('interaction_context'));
    expect(at('interaction_context')).toBeLessThan(at('project_roots'));
    expect(at('project_roots')).toBeLessThan(at('tooling'));
    expect(block(out, 'project')).toContain('type="codebase"');
    const description = HOST_PROJECT_TYPE_ENTRIES.find((e) => e.slug === 'codebase')!.promptDescription;
    expect(block(out, 'project')).toContain(`\n${description}\n</project>`);
  });
});
