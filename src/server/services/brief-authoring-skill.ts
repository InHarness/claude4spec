/**
 * 2.1.121 (M21 `r3fozhs4`, `um2xnt25`, `m21ctxreg`; M37 `fgehgc8h`, `hobladq2`) —
 * the host skill `brief-authoring`: the ONE methodology of writing a brief.
 *
 * The brief is written in the code project, against the delta of released
 * releases of an attached specification that may use any writing style or
 * none, so the methodology belongs to the host, not to a style package. M21
 * registers it in the `host` source as the module that brings the brief
 * process — 2.1.122 (M37 `fgehgc8h`): it is the one host entry; M65 has no
 * host package and no binding skill any more; the `brief` row of the
 * context-type registry names it in its `Wiążący skill` column, so a brief turn
 * gets it through `<binding_skill>` and reads it with `load_skill_file` like
 * any other skill.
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

The posture of a brief thread — the tools you have, the sources you may read, the self-containment invariant, the rules for reading a delta — is already in your window as \`<interaction_context type="brief">\`. This skill adds how you work: how you read the delta, what enters the brief, and how the findings become a narrative.

There is one kind of brief and one way of writing it. A brief with an \`origin\` (written from a window of released releases of an attached specification) and a brief without one (written from a conversation about the code) differ only in what the first turn is given; the method below is the same for both.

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
4. **Cover everything.** Every path and every slug of the map — deletions included — lands in exactly one slice. A slice never handed out is a silently incomplete brief, and nothing downstream catches it.

A brief without an origin starts from the parent's message and the code. Read released releases of an attached specification only when the change needs it, and never its current state.

Whatever the origin, read the code where the brief points: every path, symbol and place of change you name exists in this repository.

## 4. Narrative order

1. Open with 2–4 sentences on the **intent** — the user job the change enables. The reader learns *why* in the first paragraph.
2. Group by user-visible theme (new capabilities, breaking changes, internal refactors), not by entity type or by specification page.
3. Per theme: what the system now does, in plain prose, with the content of the change written in. Entities are never embedded — write their shape (fields and their meaning); a shape is either complete or marked \`(fragment — unchanged fields omitted)\`, and every removed field is named as a breaking change in its own sentence.
4. Close with \`## For implementers\` — the places of change in this repository, ordered roughly by dependency (migrations before the code that uses them, types before their consumers), each with the path or symbol the agent acts on.

Literal user-visible strings (labels, toasts, dialog text, empty states) are written in English.

## 5. Editing an existing brief

"Shorter" tightens prose and never drops an inlined shape, path or signature. "Add X" is an insertion after the section it belongs to. "Reframe for another audience" changes only the register. A fix to an inlined shape is a re-read of the delta for that entity, never a paraphrase from memory. An empty delta (\`from === to\`) is a fact to report, not a prompt to invent changes.
`;

/** The package as M21 declares it: `contextTypes: [brief]` from code. */
export const BRIEF_AUTHORING_SKILL: HostSkillPackage = {
  slug: BRIEF_AUTHORING_SKILL_SLUG,
  title: 'Brief authoring',
  description: 'The methodology of writing a brief: substance versus format, reading the delta, completeness and the narrative.',
  version: 1,
  language: 'en',
  contextTypes: ['brief'],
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
