/**
 * 2.1.121 (M21 `r3fozhs4`, `um2xnt25`, `m21ctxreg`; M37 `fgehgc8h`, `hobladq2`) —
 * the host skill `brief-authoring`: the ONE methodology of writing a brief.
 *
 * The brief is written in the code project, against the delta of released
 * releases of an attached specification that may use any writing style or
 * none, so the methodology belongs to the host, not to a style package. M21
 * registers it in the `host` source as the module that brings the brief
 * process — 2.1.122 (M37 `fgehgc8h`): it is the one host entry; M65 has no
 * host package and no binding skill any more. 2.1.151 (M37 `fgehgc8h`, M21
 * `r3fozhs4`): no row names it in its `Wiążący skill` column; it is an entry of
 * `<available_skills>` of a `codebase_chat` turn, loaded before the first brief
 * write by a rule of the mode, and read with `load_skill_file` like any other
 * skill. It now also carries the self-containment invariant (M21 `p0k5nej7`)
 * and the rule on sources of a brief with an origin (M21 `qiy6lsmf`) — the
 * prompt no longer does.
 *
 * What the specification fixes is the duties checkable on the content: one
 * kind of brief and one way of working (a brief from a window and a brief from
 * a conversation differ only by the input of the first turn — no genres, no
 * branches by origin); the rule "a change of the specification's format never
 * becomes a unit of work, only substance enters" with its wording (`um2xnt25`);
 * the completeness of a brief with an origin (every criterion and entity that
 * changes in the window and is substance enters, units are the implementation
 * planner's business). It names no style, layer or module of the specification
 * it reads.
 *
 * 2.1.193 (M21 `b1ocwro0`, `e9xhznyp`): an updated entity is read from the
 * `hunks` of the delta (place from `path`, before/after from the tags); the
 * full states of one entity come with `entityView: 'full'`, narrowed by
 * `entityTypes` + `slugs`, and a `truncated` entity is a fragment.
 *
 * ASSUMPTION:brief-authoring-skill-wording — the sequence of steps, the
 * delegation choreography and the narrative structure are the skill's content,
 * not fixed by the specification; the text below is the implementer's, carried
 * over from the brief workflow the writing style used to hold, with every
 * style-specific part (module path pattern, layers) removed.
 */
import type { HostSkillPackage, HostSkillSource, SkillRegistry } from './skill-registry.js';

export const BRIEF_AUTHORING_SKILL_SLUG = 'brief-authoring';

const SKILL_BODY = `# Brief authoring — the methodology of a brief

You are writing a brief in a code project. A brief is the one artifact an implementation works from: a coding agent — the builder of an implementation run, or an agent in a terminal without this application — reads only the brief and the code of this repository, and acts. Everything below serves that reader.

The posture of the thread — the tools you have, the rules for reading a delta, when a brief is written at all — is already in your window as \`<interaction_context type="codebase_chat">\`. This skill adds how you work: what enters the brief, how you read the delta, where the content may come from, how the findings become a narrative, and the self-containment invariant every brief write must keep. The skill is the same whatever writing style the attached specification uses, and when none is selected.

There is one kind of brief and one way of writing it. A brief with an \`origin\` (written from a window of released releases of an attached specification), a brief from a conversation about the code and a brief from a consultation differ only in their input; the method below is the same for all of them — except the rule on sources of a brief with an origin (section 4).

## 1. Substance, never format

Judge each entry of the delta by **what it talks about**, not by the file it lives in.

- **System substance enters the brief**, translated into the system's behaviour: what the system does, stores, exposes and forbids — behaviour, data, contracts, screens, acceptance criteria, edge cases, the runtime stack.
- **Specification format drops out**: the rules of writing the specification itself — section schemas and templates, names and order of headings, slots, the grammar of references and embeds, anchors, tag taxonomy, orientation prose for readers of the specification, open questions and workshop notes.
- **Exception:** a change of format that brings new system behaviour enters as that consequence, without the text of the format — e.g. a field the system must now validate.
- **A relation between parts of the specification** enters only when the system gained or lost a coupling the implementer has to wire.
- **One question decides:** can a coding agent, given only this brief and the code, do something concrete in response? If not, the entry drops out.
- **A delta without substance:** the brief says so plainly ("specification housekeeping only, no change of system behaviour") and adds nothing.

A change of the specification's format never becomes a unit of work of the implementation. The rule knows no names of styles, layers or modules of the specification you read: it works the same for every style and for a specification with none.

## 2. Completeness of a brief with an origin

Every acceptance criterion and every entity that changes in the window of the brief and is system substance enters the brief. Do not assign them to units of work: the implementation planner splits the brief into units and gives each criterion and entity to exactly one of them.

## 3. Reading the delta: map, partition, fan out

1. **Probe** the window with one delta read with \`summaryOnly\` — the complete map of the delta with the size of every page and entity. Pass the brief's \`origin.roots\` to every delta read when it is non-empty.
2. **Partition** the map into disjoint slices, each one small enough to be read whole. Keep what belongs together in one slice: a page with its subpages (the pages under the same directory), entities by their type, a deleted entity with its type. A page that alone outgrows a slice is cut along its sections: take its section map (\`summaryOnly\` with that one path) and hand out consecutive section windows (\`sectionOffset\` / \`sectionLimit\`) covering every position up to \`total.sections\`.
3. **Fan out** the slices to \`diff-explore\` subagents, in parallel, each with the window, the slice and the \`roots\`. Ask each for a distillate: what the system now does, with every changed shape inlined in full.
4. **Cover everything.** Every path and every slug of the map — deletions included — lands in exactly one slice. A page cut along its sections is covered once its windows reach every position up to \`total.sections\`. The \`size\` of the map plans the slices; it never justifies skipping a page. A slice never handed out is a silently incomplete brief, and nothing downstream catches it.
5. **Degrade openly.** An element over the budget comes back with its identity and \`truncated: true\`, and the envelope carries a \`truncationHint\`: the slice is incomplete, so go lower as the hint says — a section window, down to \`summaryOnly\` as the guaranteed floor. A smaller slice is the only way to the content.

The bulk of the delta — entity \`hunks\` and section \`content\` — is read by the \`diff-explore\` subagents, not by you: your own context keeps the map and the distillates. A subagent reads only the delta of released releases, never the current state of the specification. Optional \`include\` / \`entityTypes\` filters narrow the probe and the slices when the brief is narrow in topic. The view \`entityView: 'full'\` is a subagent's way to the full states of one entity, not the default mode of a slice.

Whatever the origin, read the code where the brief points: every path, symbol and place of change you name exists in this repository.

## 4. Sources

- **A brief with an \`origin\`** is a function of the delta of released releases and of the code. Your source of the specification is the delta tool \`spec_project_release_diff\`, with the specification and both releases of the \`origin\` window as its arguments. To compose the brief you never call \`spec_project_release_show\`, the read of the state of a release: the map comes from a delta read with \`summaryOnly\`, never from that state, which knows no \`from\` and loses deletions.
- **The current state of the specification is discouraged for a brief with an \`origin\`.** Reach for it only when the delta leaves something unresolved, and only by asking the specification project with \`ask\`. Mark in the brief, explicitly, every piece of content taken from the current state rather than from the window.
- **A brief without an \`origin\`** starts from the conversation and the code. Read released releases of an attached specification when the change needs it; ask the specification project with \`ask\` about its current state.

## 5. Reading an entry of the delta

The delta comes in the projection of the operation: read it as it is, not a structural \`line_diff\` (that is a UI render format) and not a raw delta.

- **A created entity** (\`op: 'create'\`): write the shape of the new entity — its fields and their meaning — into the narrative.
- **An updated entity** (\`op: 'update'\`): describe the change from the \`hunks\` of the delta, as for a section: take the place in the entity from \`path\`, and "before" and "after" from the \`<before_change>\` / \`<after_change>\` tags (e.g. "DTO X gained the fields a, b, c"). When the narrative needs the full shape "before" / "after", ask for \`entityView: 'full'\` for that one entity, narrowing the read with \`entityTypes\` + \`slugs\`. That is still the delta of the releases, frozen in them: never read the current state of the specification to fill it in.
- **A changed page section**: read its \`content\`, where the changed lines carry inline \`<before_change>old</before_change>\` / \`<after_change>new</after_change>\` markers — the line-level diff is already done; do not compare two strings yourself. A section that only moved has \`moved: true\` and no \`content\`.
- **Shapes "before" and "after" are complete or marked partial.** A listed shape (DTO fields, an item a tool returns) is either complete or carries \`(fragment — unchanged fields omitted)\`. An entity with \`truncated: true\` in the \`changes\` view is partial: mark its shape as a fragment or fetch it with the \`full\` view. Every removed field is named as a breaking change in its own sentence.
- **\`frontmatter\` and \`xmlRefs\`** (\`before\` / \`after\`): read them straight from the delta when they matter to the narrative (a page changing its type, a page gaining three embedded shapes); ignore them otherwise.

## 6. The self-containment invariant (binding on every brief write)

The brief has two audiences: a human reading it in this application, and a coding agent — the builder of an implementation run, or an agent in some other terminal — that has the raw bytes of the brief and this repository, and no entity graph of the specification. The brief must therefore stand on its own:

- Every path, file, function and place of change you name EXISTS in this repository — you checked it with the code-reading tools.
- The content of every specification change is WRITTEN IN, never replaced by a pointer: field names, types, before/after fragments. Never write "see the release diff" — quote the fragment.
- Do not embed specification entities and do not use the reference grammar of the specification (\`<single_element>\`, \`<inline_mention>\`, \`<element_list>\`, \`<tagged_list>\`, \`@page.md\`): it carries no content here. Write the shape of an entity (fields and their meaning) into the narrative.
- Describe the SYSTEM, not the edits of the specification: how the system behaves now versus before, not which pages gained or lost sections.
- Self-containment is about the SOURCE — the brief is a function of the delta of released releases and of the code, and the current state of the specification enters it only marked as such. It is not a ban on delegation: subagents still read the slices of the delta for you.
- Literal user-visible strings are written in English.

When this invariant conflicts with brevity, choose self-containment.

## 7. Narrative order

1. Open with 2–4 sentences on the **intent** — the user job the change enables. The reader learns *why* in the first paragraph.
2. Group by user-visible theme (new capabilities, breaking changes, internal refactors), not by entity type or by specification page.
3. Per theme: what the system now does, in plain prose, with the content of the change written in. Entities are never embedded — write their shape (fields and their meaning); a shape is either complete or marked \`(fragment — unchanged fields omitted)\`, and every removed field is named as a breaking change in its own sentence.
4. Close with \`## For implementers\` — the places of change in this repository, ordered roughly by dependency (migrations before the code that uses them, types before their consumers), each with the path or symbol the agent acts on.

Literal user-visible strings (labels, toasts, dialog text, empty states) are written in English.

## 8. Writing and editing the brief

**Initial generation.** The first write of a fresh brief — only its heading so far — is ONE \`update_brief({ action: 'replace', content })\` carrying the whole narrative; for a brief with an \`origin\`, built from the delta of its window and from the code.

**Editorial mode.** A new thread attached to an existing brief starts from its current content (\`get_brief\`), the delta of its \`origin\` window (\`spec_project_release_diff\`, when the brief has an \`origin\`) and its version history (\`list_brief_versions\` / \`get_brief_version\`), and applies changes incrementally through \`update_brief\` (\`replace\` / \`append\` / \`insert_after_section\`, or \`textEdits\`), with the hash of the last read.

"Shorter" tightens prose and never drops an inlined shape, path or signature. "Add X" is an insertion after the section it belongs to. "Reframe for another audience" changes only the register. A fix to an inlined shape is a re-read of the delta for that entity (\`entityView: 'full'\` when the whole shape is needed), never a paraphrase from memory. An empty delta (\`from === to\`) is a fact to report, not a prompt to invent changes.
`;

/**
 * The package as M21 declares it, from code. 2.1.151 (M74 `t6h0l0p3`): the value
 * `brief` is retired; the skill is an entry of the skill catalog of a
 * `codebase_chat` turn (the row has no binding skill), loaded by a rule of the mode.
 */
export const BRIEF_AUTHORING_SKILL: HostSkillPackage = {
  slug: BRIEF_AUTHORING_SKILL_SLUG,
  title: 'Brief authoring',
  description: 'The methodology of writing a brief: substance versus format, reading the delta, completeness and the narrative.',
  language: 'en',
  contextTypes: ['codebase_chat'],
  content: SKILL_BODY,
  files: {},
};

/**
 * Pushes the M21 package into the `host` source of one project's registry.
 * Called by the project context where M21 is mounted (capability `briefs`).
 */
export function registerBriefAuthoringSkill(registry: SkillRegistry): HostSkillSource {
  return registry.registerHostPackages([BRIEF_AUTHORING_SKILL]);
}
