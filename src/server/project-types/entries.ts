/**
 * 2.1.77 — the `Project Type (L20)` entries of the type modules, registered
 * statically in host code (M57 `5j5aunoy`). 2.1.86: the registry order — and
 * the order of the type cards and of the type groups on project lists — is
 * each entry's `position`; the order of {@link HOST_PROJECT_TYPE_ENTRIES} does
 * not matter.
 *
 * Types are added by host code only — plugins contribute no entries (M57 `ngwtfpdd`).
 */
import type { CellMode, PluginActivationFilter, ProjectTypeEntry } from './registry.js';
import { PROJECT_TYPE_ONBOARDING } from '../../shared/onboarding-steps.js';

/*
 * 2.2.8 (brief §1.1, §1.4, L20 `0ws3sjd4`): a type's capabilities are three
 * fields — `subjects` (never a subject in every type), `switches` and `others`,
 * the modes of its cells towards other projects (a cell not listed has
 * `none`). `code-root` is now the subject `sources`, and the capabilities
 * `code-write` and `workflow-dispatch` are gone: brief implementation needs
 * `sources` + `commands` + `briefs`, and dispatching runs is the cell
 * `workflow:dispatch`.
 */

/**
 * The modes towards others every type carries (M58 `5ylk3vu8`, M59 `fewej42u`,
 * M60 `wygqnjx3`, M61 `ed29txvc`, M69 `0pcdt4br`). 2.2.30 (M66 `7w38upm7`):
 * `workflow-run-states:read` is `open` — a run's state is workspace operational
 * metadata, not project content; a relation's `deny` entry still turns it off
 * towards a chosen target. `workflow-runs:read` (diff, input) keeps its modes.
 */
const COMMON_OTHERS: Readonly<Record<string, CellMode>> = {
  'consultations:dispatch': 'open',
  'workflow:dispatch': 'open',
  'workflow-run-states:read': 'open',
  'skills:read': 'pick',
};

/** `promptDescription` of the `project-type-entry` record `spec`, verbatim. */
export const SPEC_PROMPT_DESCRIPTION =
  'You are the agent of this Specification project: you answer for this specification — what it says, and how it changes. A Specification describes a system in markdown pages and structured entities, so that people and agents can build and change that system from one source of truth. Pages carry the prose; entities carry the shapes that pages reference. Changes to the specification are released; codebase projects that declare it read the released changes and write and implement briefs on their side. What comes back here are patches: proposals to change the specification, each tied to the release it was raised against.';

/** `promptDescription` of the `project-type-entry` record `skill`, verbatim. */
export const SKILL_PROMPT_DESCRIPTION =
  'You are the agent of this Skill project: you answer for one package of instructions that agents of other projects in this workspace load and follow. The pages of this project, as a whole, are that package. The entry page is what an agent reads first when the skill is loaded; every other page is a subfile the entry page may point to. Every page is written for the agent that will follow it, not for a human reader of a specification.';

/** `promptDescription` of the `project-type-entry` record `writing-style`, verbatim. */
export const WRITING_STYLE_PROMPT_DESCRIPTION =
  "You are the agent of this Writing Style project: you answer for one writing style that other projects of this workspace can select as binding on everything their agent writes. The pages of this project, as a whole, are that style. The entry page is what an agent reads first when the style is active; every other page is a subfile — a workflow, a template, a checklist — that the entry page routes to. Every page is a rule an agent will follow in someone else's specification.";

/** `promptDescription` of the `project-type-entry` record `codebase`, verbatim. */
export const CODEBASE_PROMPT_DESCRIPTION =
  'You are the agent of this Codebase project: you work with its code and with the specifications it declares. Its content is one or more code roots and the git history of their repository. The specifications it follows live in other projects, and its code is held to their released changes. Code changes here come only from implementing a brief: briefs live in this project, and a brief implementation run a person starts commits step by step on the current branch. Releases of this project carry the code.';

/** `promptDescription` of the `project-type-entry` record `workflow`, verbatim. */
export const WORKFLOW_PROMPT_DESCRIPTION =
  "You are the agent of this Workflow project: you work on one workflow description, a JSON graph of agent steps kept in a single file. Other projects of this workspace run only the description from this project's latest release, never the working copy, so an edit changes nothing that runs until the next release. A release is created only with a person's consent.";

/** `promptDescription` of the `project-type-entry` record `agent`, verbatim. */
export const AGENT_PROMPT_DESCRIPTION =
  "You are the agent of this Agent project: an orchestrator of the projects its user connected to it. The pages of this project hold your instructions, and it may keep entities and plans of its own. You read the pages and entities of a connected project by passing that project's id as `project`, and you change another project only by dispatching work there: a turn, or a workflow run. That project's own agent does the work, in that project's style, and the change waits there for that project's release. You release a connected project by dispatching a turn there that quotes the person's consent; that project's agent chooses the name and the description. You never accept or reject a shadow and never change which projects you are connected to; both belong to a person.";

/**
 * M76 — `startTemplate` of the `project-type-entry` record `agent` (`pages/index.md`),
 * verbatim. No placeholders.
 */
export const AGENT_ENTRY_TEMPLATE = `---
title: Agent
order: 0
---

# Agent

This page holds the instructions of this Agent. Rewrite it: say which projects it works with and what it should do for them.

## Working with connected projects

- **Read** the pages and entities of a connected project with the reading tools and its id as \`project\`.
- **Plans of a connected project** are known here only as addresses from \`list_plans\`. To read or correct one, dispatch a turn in that project.
- **Change another project** only by dispatching a turn there with \`runTransagent\` and \`project\`:
  - ask for a plan with \`planMode: true\`;
  - have a plan executed with \`planPath\`;
  - correct a plan by continuing the same dispatched thread with its \`threadId\`.
- **Run a workflow** of a connected project with \`run_workflow\`: the description comes from a Workflow project (\`workflowProject\`), and the run happens in the connected project (\`project\`). Answer each \`waiting\` it sends back.

## Code

- Ask a code project first, with \`ask\`.
- When the answer says \`code-fix\`, dispatch a turn in the code project without \`contextType\` and ask for the brief directly — or, after it proposes one, continue that thread with its \`threadId\` and confirm.
- When the answer says \`spec-fix\`, dispatch a turn in the specification project and ask for a plan.

## When something is refused or fails

- \`ACCESS_DENIED\`: tell the user in one sentence which project and which cell is missing, and at which level; point to where projects are connected, as the hint says. Never try to change the connection yourself.
- A failed dispatch: when the error carries a \`threadId\`, continue that thread, or tell the user what is waiting in the other project.

## Releases

- **A release is the person's decision.** Never release on your own initiative; at most end a reply by asking. The consent rules are in the description of \`release_create\`.
- **Own project:** release after the person consents; when the consent does not give a name and a description, choose them yourself, covering everything unreleased (\`release_diff\`).
- **Connected project:** dispatch one turn there with \`runTransagent\` and \`project\`, without \`planMode\` and without \`contextType\`, quoting the consent: the project, the operation, and "choose the name and the description yourself, covering the whole unreleased change". That project's agent releases in that turn.
- You may add hints for the name and the description, such as a semver class or a code version the person mentioned; label them as hints, not as the accepted name or description.
- **Report back** to the person what the dispatched turn returns: the name, the description and the scope of the release; or "nothing to release"; or that the code roots have uncommitted changes, so it did not release. When the release commit failed, the person repairs it in that project.
- **In plan mode** do not dispatch a release.
- **\`RELEASE_WORKFLOW_RUNNING\`:** tell the person which run blocks it. Dispatch the release again after that run ends only when you started the run yourself and read its state, or when the person asks. Do not retry in a loop.

## What this Agent does not do

- It does not accept or reject shadows, and it does not change which projects it is connected to; a person does both.
`;

/**
 * M58 — `startTemplate` of the `project-type-entry` record `spec` (`pages/index.md`),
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
 * M59 — `startTemplate` of the `project-type-entry` record `skill` (`pages/index.md`),
 * verbatim (2.2.36). Placeholders `{skill.name}`, `{skill.description}` (type keys).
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
 * M60 — `startTemplate` of the `project-type-entry` record `writing-style` (`pages/index.md`),
 * verbatim (2.2.36). Placeholders `{skill.name}`, `{skill.description}` (type keys).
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

/**
 * 2.2.26 — M58 `d4zumign`: the Specification's plugin activation filter. Key
 * `writingStyle` (M15). A plugin contributing at least one writing style is
 * rejected with `Writing style not selected` when none of its styles is the
 * value of `writingStyle`; a plugin with no writing style passes. Reads only
 * `contributes.*`, never the package name.
 */
export const WRITING_STYLE_NOT_SELECTED = 'Writing style not selected';
export const SPEC_PLUGIN_ACTIVATION_FILTER: PluginActivationFilter = {
  keys: ['writingStyle'],
  predicate(manifest, keyValues) {
    const styles = manifest.contributes?.writingStyles ?? [];
    if (styles.length === 0) return { pass: true };
    const selected = keyValues.writingStyle;
    return styles.some((s) => s.slug === selected)
      ? { pass: true }
      : { pass: false, reason: WRITING_STYLE_NOT_SELECTED };
  },
};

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
  // M58 `5ylk3vu8`.
  capabilities: {
    subjects: ['pages', 'entities', 'plans', 'patches'],
    switches: ['multi-root'],
    others: { ...COMMON_OTHERS },
  },
  // 2.2.26 (M58 `d4zumign`).
  pluginActivationFilter: SPEC_PLUGIN_ACTIVATION_FILTER,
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
 * content (record `skill`, `startTemplate` / `startPageKeys`): the skill's entry
 * page; `skill.entry` points at it.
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
  // M59 `fewej42u`.
  capabilities: {
    subjects: ['pages', 'plans', 'patches'],
    switches: ['skill-exposure'],
    others: { ...COMMON_OTHERS },
  },
  // 2.2.26: plugin activation filter `— brak`.
  pluginActivationFilter: null,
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
 * Starter content (record `writing-style`, `startTemplate` / `startPageKeys`): the
 * style's entry page; `skill.entry` points at it.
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
  // M60 `wygqnjx3`.
  capabilities: {
    subjects: ['pages', 'plans', 'patches'],
    switches: ['skill-exposure'],
    others: { ...COMMON_OTHERS },
  },
  // 2.2.26: plugin activation filter `— brak`.
  pluginActivationFilter: null,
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
 * 2.2.8 (`ed29txvc`): subjects `sources` (M62), `briefs` (M21) and `commands`
 * (M68) — together they admit brief implementation (M65) — and the switch
 * `multi-root` (M01) — one or more code roots.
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
  capabilities: {
    subjects: ['sources', 'briefs', 'commands'],
    switches: ['multi-root'],
    others: { ...COMMON_OTHERS, 'releases:read': 'pick', 'patches:write': 'pick' },
  },
  // 2.2.26: plugin activation filter `— brak`.
  pluginActivationFilter: null,
  onboarding: PROJECT_TYPE_ONBOARDING.codebase ?? null,
  starterContent: null,
};

/**
 * 2.1.129 — M69 — Project Type: Workflow (`xpel2z6r`): one workflow
 * description. Position 50: right after Writing Style (40). One subject,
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
  // M69 `0pcdt4br`: no switches.
  capabilities: {
    subjects: ['workflow'],
    switches: [],
    others: { ...COMMON_OTHERS },
  },
  // 2.2.26 (M69 `8dofdqrb`): plugin activation filter `— brak`.
  pluginActivationFilter: null,
  onboarding: PROJECT_TYPE_ONBOARDING.workflow ?? null,
  starterContent: null,
};

/**
 * 2.2.18 — M76 — Project Type: Agent (`19o25t3k`): an orchestrator of the
 * projects its user connects to it. Position 60: right after Workflow (50).
 * Subjects `pages`, `entities`, `plans`, no switches (`1ktdyl10`); its modes
 * towards others are its own — reading and dispatching to connected projects
 * is `pick`, consultations and workflow descriptions are `open`, and every
 * other cell (`sources:read`, `plans:read`, `workflow-runs:read`, every
 * `write`) is `none`; 2.2.30: the state of another project's run is read by
 * `workflow-run-states:read`, `open` (M66 `7w38upm7`). A change
 * in another project comes from that project's own thread, dispatched by a
 * turn. No onboarding steps of its own (`mfl64wcc`); the starter content is
 * the Agent's entry page, with no placeholders and no entry keys (`9dzeprhi`).
 * A thread opened without a context type gets `chat` — the row with
 * `Wejście: domyślny` its subjects admit.
 */
export const AGENT_PROJECT_TYPE: ProjectTypeEntry = {
  slug: 'agent',
  name: 'Agent',
  description:
    'Orchestrate the projects you connect to it: its agent reads them and dispatches turns and workflow runs to them.',
  position: 60,
  icon: 'Bot',
  railLabel: 'Agents',
  promptDescription: AGENT_PROMPT_DESCRIPTION,
  capabilities: {
    subjects: ['pages', 'entities', 'plans'],
    switches: [],
    others: {
      'pages:read': 'pick',
      'entities:read': 'pick',
      'threads:dispatch': 'pick',
      'workflow-runs:dispatch': 'pick',
      'skills:read': 'pick',
      'consultations:dispatch': 'open',
      'workflow:dispatch': 'open',
      'workflow-run-states:read': 'open',
    },
  },
  // 2.2.26: plugin activation filter `— brak`.
  pluginActivationFilter: null,
  onboarding: PROJECT_TYPE_ONBOARDING.agent ?? null,
  starterContent: {
    path: 'index.md',
    template: AGENT_ENTRY_TEMPLATE,
    // "Klucze wskazujące na stronę startową: brak."
    entryKeys: [],
  },
};

/** The host's entries; the registry orders them by `position`, not by this list. */
export const HOST_PROJECT_TYPE_ENTRIES: readonly ProjectTypeEntry[] = [
  SPEC_PROJECT_TYPE,
  SKILL_PROJECT_TYPE,
  WRITING_STYLE_PROJECT_TYPE,
  CODEBASE_PROJECT_TYPE,
  WORKFLOW_PROJECT_TYPE,
  AGENT_PROJECT_TYPE,
];
