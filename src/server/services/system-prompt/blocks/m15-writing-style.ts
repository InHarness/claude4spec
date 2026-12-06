import type { BindingSkillScopeContribution } from './m37-skills.js';

/* M15 — Writing Styles: the scope sentence of `<binding_skill>` when the turn's
 * binding skill is the project's active writing style. */

/**
 * 2.1.121 (template `szablon-binding-skill`, M37 `hobladq2`) — M15 no longer owns
 * a prompt block. The slot that used to be `<project_writing_skill>` is now
 * `<binding_skill>`, one block for every source, framed by the M37 registry
 * (`blocks/m37-skills.ts`). What stays M15's is the SCOPE SENTENCE for the
 * source `styl pisania projektu`: what the active writing style binds.
 *
 * History worth keeping, because it shaped the wording: 0.2.50 stopped the block
 * from describing what is inside the style (an agent told what a document
 * contains has a reason not to open it) and from rendering the style's own
 * `description` (a description serves the decision "open it or not", and here
 * there is no decision left). What this sentence says is generic and true of
 * every writing style: one exists, and it binds everything you produce.
 *
 * 2.1.9 (M15 `u7b1qhr1`, M52 `9j9cxrsr`): the style binds the specification,
 * not instructions for the agent — skill packages are written by the
 * skill-author methodology, so the sentence excludes them outright.
 * 2.1.15 (M15 `fviol01i`): a package that is itself a writing style is authored
 * by writing-style-author; every other genre stays with skill-author.
 * 2.1.77 (M15 `u7b1qhr1`, `fviol01i`, M52 `9j9cxrsr`): the exclusion is the
 * packages of THIS project's `skills` root only — the boundary runs by the kind
 * of root, not by the project type: the project's pages are always bound, also
 * in a Skill or Writing Style project.
 */
export const M15_BINDING_SKILL_SCOPE: BindingSkillScopeContribution = {
  module: 'M15',
  matches: (skill) => skill.source === 'writing-style',
  lines: [
    `This project has an active writing style, and it is BINDING on everything you produce: pages, plans, entity content, and the structure of your answers all follow it.`,
    `Skill packages in this project's skills root are outside this binding: when you write or edit one, follow the skill-author skill instead — or writing-style-author when the package is a writing style. The project's pages are always bound, even when the project is itself exposed as a skill or a writing style.`,
  ],
};
