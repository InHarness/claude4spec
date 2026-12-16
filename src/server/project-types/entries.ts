/**
 * 2.1.77 — the `Project Type (L20)` entries of the type modules, registered
 * statically in host code (M57 `5j5aunoy`). 2.1.86: the registry order — and
 * the order of the type cards and of the type groups on project lists — is
 * each entry's `position`; the order of {@link HOST_PROJECT_TYPE_ENTRIES} does
 * not matter.
 *
 * Types are added by host code only — plugins contribute no entries (M57 `ngwtfpdd`).
 */
import type { ProjectTypeEntry } from './registry.js';
import { PROJECT_TYPE_ONBOARDING } from '../../shared/onboarding-steps.js';

/**
 * WORKFLOW_DISPATCH_TYPES_NOTE — 2.1.193 (M66 `qys4shys`) gates on
 * `workflow-dispatch` both the new `dispatch-tools` server with
 * `<workflow_dispatch>` and the `run-tools` server of M55 with
 * `<remote_runs>`, which before 2.1.193 mounted in a top-level thread of every
 * type. The release names no type carrying the capability (the `Możliwości`
 * sections of M58–M61 and M69 are unchanged), so the code gives it to every
 * host type except Specification: M55 `ac-watek-chat-najwyzszego-poziomu-projek`
 * says a top-level `chat` thread of a Spec project has no `run-tools`, so Spec
 * carries no `workflow-dispatch` (and, per M66 `qys4shys`, no `dispatch-tools`
 * and no `<workflow_dispatch>` either). A patch to the spec asks the type
 * modules to list it.
 */

/** M58 `zs0xo5cw` — code-snippet `opis-typu-spec-do-promptu`, verbatim. */
export const SPEC_PROMPT_DESCRIPTION =
  'This project is a Specification: it describes a system in markdown pages and structured entities, so that people and agents can build and change that system from one source of truth. Pages carry the prose; entities carry the shapes that other pages reference. Changes to the specification are released; codebase projects that declare this specification read the released changes and write and implement briefs on their side. What comes back here are patches: proposals to change the specification, each tied to the release it was raised against.';

/** M59 `2qss50k7` — code-snippet `opis-typu-skill-do-promptu`, verbatim. */
export const SKILL_PROMPT_DESCRIPTION =
  'This project is a Skill: its pages are, as a whole, one package of instructions for agents, exposed to the other projects of the workspace. The entry page is what an agent reads first when the skill is loaded; every other page is a subfile of the package that the entry page may point to. Write each page for the agent that will follow it, not for a human reader of a specification. The project has no entities and no briefs.';

/** M60 `yroe6cwl` — code-snippet `opis-typu-writing-style-do-promptu`, verbatim. */
export const WRITING_STYLE_PROMPT_DESCRIPTION =
  "This project is a Writing Style: its pages are, as a whole, one writing style that other projects of the workspace can select as binding on everything their agent writes. The entry page is what an agent reads first when the style is active; every other page is a subfile of the style — a workflow, a template, a checklist — that the entry page routes to. Write each page as a rule an agent will follow in someone else's specification. The project has no entities and no briefs.";

/** M61 `noxcjuor` — code-snippet `opis-typu-codebase-do-promptu`, verbatim. */
export const CODEBASE_PROMPT_DESCRIPTION =
  "This project is a Codebase: its content is one or more code roots. It has no pages and no entities. Its agent reads the code, its git history, and the released changes of the specification projects it declares, and answers; it changes no code. It may write a package of this project's own skills, and it turns a request for a code-only change into a brief. Briefs live in this project; code changes come only from a brief implementation a person starts, which commits step by step on the current branch. Releases of this project carry the code.";

/** M69 `z9pcgm2n` — code-snippet `opis-typu-workflow-do-promptu`, verbatim. */
export const WORKFLOW_PROMPT_DESCRIPTION =
  "This project is a Workflow: its content is one workflow description, a JSON graph of agent steps kept in a single file. It has no pages, no entities and no plans. Its agent edits the description on the author's request, and the author sees it as a read-only graph that lists the errors the workflow registry would reject. Other projects of this workspace run only the description from this project's latest release, never the working copy, and a release is created only with a person's consent. Editing the description changes nothing that runs until the next release.";

/**
 * M58 `14wn8bnf` — code-snippet `welcome-template-index` (`pages/index.md`),
 * verbatim: the Specification's starter page. No placeholders.
 */
export const SPEC_WELCOME_TEMPLATE = `---
title: "Welcome"
order: 0
---

# Welcome to your specification

Start by creating pages in the sidebar, or use the chat to generate content with AI assistance.

## Quick start

1. Create pages in **Pages** sidebar
2. Define entities (Endpoints, DTOs) in **Entities** sidebar
3. Reference entities in pages using slash commands (\`/mention\`, \`/element\`)
4. Use **Chat** to get AI help writing your specification
`;

/**
 * M59 `4dvcvsa7` — code-snippet `szablon-strony-wejscia-skilla` (`pages/index.md`),
 * verbatim. Placeholders `{skill.name}`, `{skill.description}` (type keys).
 */
export const SKILL_ENTRY_TEMPLATE = `---
title: "{skill.name}"
order: 0
---

# {skill.name}

{skill.description}

This page is the entry of the skill: an agent that loads \`{skill.name}\` reads it first.

## When to use

Describe the situations in which an agent should load this skill.

## Procedure

1. Write the steps the agent follows.
2. Point to subpages for longer parts — every other page of this project is a file of the skill package.

## Files

List the subpages the procedure points to.
`;

/**
 * M60 `zw3gpb7p` — code-snippet `szablon-strony-wejscia-stylu` (`pages/index.md`),
 * verbatim. Placeholders `{skill.name}`, `{skill.description}` (type keys).
 */
export const WRITING_STYLE_ENTRY_TEMPLATE = `---
title: "{skill.name}"
order: 0
---

# {skill.name}

{skill.description}

This page is the entry of the writing style: a project that selects \`{skill.name}\` binds its agent to it, and the agent reads this page before its first write.

## Conventions

State the rules every page written in this style follows.

## Route

| The task | Workflow |
| --- | --- |
| describe the kind of task | point to the subpage that carries its rules |

## Files

List the workflows, templates and checklists the route points to.
`;

/** M58 — Project Type: Specification. Also the type of every project that wrote none. */
export const SPEC_PROJECT_TYPE: ProjectTypeEntry = {
  slug: 'spec',
  name: 'Specification',
  description:
    'Describe a system in pages and structured entities and release changes for codebase projects to implement.',
  position: 10,
  // 2.1.150 (M58 `fqvevpqo`).
  icon: 'BookOpen',
  railLabel: 'Specs',
  promptDescription: SPEC_PROMPT_DESCRIPTION,
  // M58 `5ylk3vu8` (2.1.89): `pages` (M02) first. 2.1.121: `briefs` moved to Codebase (M61).
  // 2.1.176 (M10 `sr593wes`): `plans` — plans depend on their own capability, not on `pages`.
  // 2.1.193: no `workflow-dispatch` — M55 `ac-watek-chat-najwyzszego-poziomu-projek`
  // keeps `run-tools` out of a top-level `chat` thread of a Spec project; see
  // WORKFLOW_DISPATCH_TYPES_NOTE.
  capabilities: ['pages', 'entities', 'multi-root', 'plans'],
  // M58 `7yg36c76`: `— brak` — the onboarding is the common steps only.
  onboarding: PROJECT_TYPE_ONBOARDING.spec ?? null,
  starterContent: {
    path: 'index.md',
    template: SPEC_WELCOME_TEMPLATE,
    // "Klucze wskazujące na stronę startową: brak."
    entryKeys: [],
  },
};

/**
 * M59 — Project Type: Skill. Onboarding (`wt5a7bbe`): the `Skill details` step
 * after `Project name`, writing `skill.name` and `skill.description`. Starter
 * content (`4dvcvsa7`): the skill's entry page; `skill.entry` points at it.
 */
export const SKILL_PROJECT_TYPE: ProjectTypeEntry = {
  slug: 'skill',
  name: 'Skill',
  description: 'Write one package of instructions for agents and expose it to the other projects of this workspace.',
  position: 30,
  // 2.1.150 (M59 `2zam82j1`).
  icon: 'Sparkles',
  railLabel: 'Skills',
  promptDescription: SKILL_PROMPT_DESCRIPTION,
  // M59 `fewej42u` / M60 `wygqnjx3` (2.1.89): `pages` (M02) first.
  // 2.1.176 (M10 `sr593wes`): `plans` — `create_plan` founds a `chat` carrier thread here too.
  // 2.1.193 (M66 `qys4shys`): `workflow-dispatch` — see WORKFLOW_DISPATCH_TYPES_NOTE.
  capabilities: ['pages', 'skill-exposure', 'plans', 'workflow-dispatch'],
  onboarding: PROJECT_TYPE_ONBOARDING.skill ?? null,
  starterContent: {
    path: 'index.md',
    template: SKILL_ENTRY_TEMPLATE,
    // "Klucze wskazujące na stronę startową: `skill.entry`."
    entryKeys: ['skill.entry'],
  },
};

/**
 * M60 — Project Type: Writing Style. Onboarding (`usl75l6i`): the `Style details`
 * step after `Project name`, writing `skill.name` and `skill.description`.
 * Starter content (`zw3gpb7p`): the style's entry page; `skill.entry` points at it.
 * 2.1.150 (`ycxv72ar`): position 40, right after Skill (30).
 */
export const WRITING_STYLE_PROJECT_TYPE: ProjectTypeEntry = {
  slug: 'writing-style',
  name: 'Writing Style',
  description: 'Write a writing style that other projects of this workspace can select for their agent.',
  position: 40,
  icon: 'PenLine',
  railLabel: 'Styles',
  promptDescription: WRITING_STYLE_PROMPT_DESCRIPTION,
  // M59 `fewej42u` / M60 `wygqnjx3` (2.1.89): `pages` (M02) first.
  // 2.1.176 (M10 `sr593wes`): `plans` — `create_plan` founds a `chat` carrier thread here too.
  // 2.1.193 (M66 `qys4shys`): `workflow-dispatch` — see WORKFLOW_DISPATCH_TYPES_NOTE.
  capabilities: ['pages', 'skill-exposure', 'plans', 'workflow-dispatch'],
  onboarding: PROJECT_TYPE_ONBOARDING['writing-style'] ?? null,
  starterContent: {
    path: 'index.md',
    template: WRITING_STYLE_ENTRY_TEMPLATE,
    // "Klucze wskazujące na stronę startową: `skill.entry`."
    entryKeys: ['skill.entry'],
  },
};

/**
 * 2.1.89 — M61 — Project Type: Codebase (`lirtv2ee`): one code directory. No
 * `pages`, so the starter content is `— brak` (`04pej948`) and the onboarding
 * is the common steps only (`wxblih36`). 2.1.150: position 20, right after
 * Specification (10).
 * 2.1.103 (`ed29txvc`): two capabilities — `code-root` (M62) and `code-write`
 * (M65, brief implementation), the latter depending on the former.
 * 2.1.121 (`ed29txvc`): `briefs` (M21) — briefs live in the Codebase project.
 * 2.1.169 (`ed29txvc`, `lirtv2ee`): `multi-root` (M01) — one or more code roots.
 */
export const CODEBASE_PROJECT_TYPE: ProjectTypeEntry = {
  slug: 'codebase',
  name: 'Codebase',
  description:
    'Browse one or more code directories, let agents of other projects ask about it, write briefs from released specification changes or from a conversation, and implement them.',
  position: 20,
  icon: 'Code',
  railLabel: 'Code',
  promptDescription: CODEBASE_PROMPT_DESCRIPTION,
  // 2.1.193 (M66 `qys4shys`): `workflow-dispatch` — see WORKFLOW_DISPATCH_TYPES_NOTE.
  capabilities: ['code-root', 'code-write', 'briefs', 'multi-root', 'workflow-dispatch'],
  onboarding: PROJECT_TYPE_ONBOARDING.codebase ?? null,
  starterContent: null,
};

/**
 * 2.1.129 — M69 — Project Type: Workflow (`xpel2z6r`): one workflow
 * description. Position 50: right after Writing Style (40). One capability,
 * `workflow` (M70, `0pcdt4br`); no onboarding steps of its own (`pqt09yfa`)
 * and no starter content (`w79qzbm0`) — activation writes no page.
 */
export const WORKFLOW_PROJECT_TYPE: ProjectTypeEntry = {
  slug: 'workflow',
  name: 'Workflow',
  description: 'Author one workflow: a graph of agent steps that other projects in the workspace can run.',
  position: 50,
  // 2.1.150 (M69 `xpel2z6r`).
  icon: 'Workflow',
  railLabel: 'Workflows',
  promptDescription: WORKFLOW_PROMPT_DESCRIPTION,
  // 2.1.193 (M66 `qys4shys`): `workflow-dispatch` — see WORKFLOW_DISPATCH_TYPES_NOTE.
  capabilities: ['workflow', 'workflow-dispatch'],
  onboarding: PROJECT_TYPE_ONBOARDING.workflow ?? null,
  starterContent: null,
};

/** The host's entries; the registry orders them by `position`, not by this list. */
export const HOST_PROJECT_TYPE_ENTRIES: readonly ProjectTypeEntry[] = [
  SPEC_PROJECT_TYPE,
  SKILL_PROJECT_TYPE,
  WRITING_STYLE_PROJECT_TYPE,
  CODEBASE_PROJECT_TYPE,
  WORKFLOW_PROJECT_TYPE,
];
