import { attrs, selfClose } from '../glue.js';
import type { PromptBlock, PromptContext } from '../types.js';
import { M52_AVAILABLE_SKILLS_LINES } from './m52-spec-skills.js';
import { M15_BINDING_SKILL_SCOPE } from './m15-writing-style.js';
import type { BindingSkill } from '../../skill-registry.js';

/* M37 — Internal Skills Registry: the skill listing and its only channel. */

/**
 * `<available_skills>` — the listing, plus the channel rule that governs all of it.
 *
 * ## Always emitted, empty or not
 *
 * A project with no skills still gets the block, carrying only the instruction. An
 * ABSENT block is indistinguishable from a host that has no concept of skills,
 * which is a different and wronger thing to tell the model than "this project has
 * none": the first invites it to look for skills some other way, the second closes
 * the question.
 *
 * ## Why the instruction is here and not in the tool description
 *
 * The two prohibitions — never `Skill()`, never `Read` — are about tools this
 * block does not own, so they cannot live in `load_skill_file`'s own description.
 * The native `Skill` tool stays in the toolset and the SDK discovers skills of its
 * own through `settingSources` (`~/.claude/skills`), so without this line the
 * model has two channels to one concept, one of which reaches a different set of
 * documents.
 *
 * ## This soft block is PERMANENT (0.2.50)
 *
 * It used to be described as layer 1 of three, with layer 2 waiting on a
 * `disallowedTools: ['Skill']` field that `@inharness-ai/agent-adapters` would
 * eventually expose. That wait is over and the answer was no: 0.9.6 REJECTED
 * per-name `disallowedTools` permanently in favour of semantic
 * `disallowedToolGroups`. The condition "when the dependency exposes the field"
 * will never be met, so do not build a watch or a TODO on it.
 *
 * Outside plan mode there is therefore no hard block on native `Skill()`, and
 * there will not be one — this prompt line is the whole mechanism. Inside plan
 * mode `Skill` IS silenced, but only incidentally: it belongs to the `shell`
 * group, which `planMode` denies, so it disappears from the model's tool
 * catalog entirely. That is a reversal of the old behaviour, where `Skill` sat
 * in the read-only class and plan mode preserved it.
 *
 * The remaining layer is the `SubagentDefinition.tools` allow-lists, which name
 * no `Skill` and must not start to.
 *
 * The builder knows nothing about how a package is laid out — it renders slugs,
 * descriptions, the winner's origin (and, for a `project-exposed` winner, the
 * provider's `project` id), the lines other modules contribute, and a fixed rule.
 *
 * ## Frame and own body (2.1.9, template `szablon-available-skills`)
 *
 * M37 contributes the frame and its own body. The body carries a slot for lines
 * OTHER modules add to this block with their own prompt contribution
 * (`AVAILABLE_SKILLS_LINES`); their wording is theirs and is not repeated here.
 */
function buildAvailableSkills(ctx: PromptContext, onlySlugs?: readonly string[]): string {
  // 2.1.103 (M65 `8042q158`): a composition may narrow the listing to named
  // slugs; the channel rule below stays whole.
  const entries = onlySlugs ? ctx.availableSkills.filter((e) => onlySlugs.includes(e.slug)) : ctx.availableSkills;
  const lines = [`<available_skills>`];
  for (const e of entries) {
    lines.push(
      `  ${selfClose(
        'skill',
        attrs({
          slug: e.slug,
          description: e.description,
          origin: e.origin,
          // M37 `ixkjxpua`: `project` only beside origin `project-exposed`.
          project: e.origin === 'project-exposed' ? e.project : undefined,
        }),
      )}`,
    );
  }
  for (const contribution of AVAILABLE_SKILLS_LINES) {
    for (const line of contribution.render(ctx) ?? []) lines.push(`  ${line}`);
  }
  lines.push(
    `  Open a skill with load_skill_file(slug) — it returns the skill body plus a manifest of its package files.`,
    `  Read a subfile the skill points you to with load_skill_file(slug, file), e.g. load_skill_file("${entries[0]?.slug ?? 'some-skill'}", "workflows/patch.md").`,
    `  Never open a skill with the native Skill() tool and never read one with Read — skills are not files you can reach; load_skill_file is the only channel.`,
    `</available_skills>`,
  );
  return lines.join('\n');
}

/**
 * Lines another module contributes to the body of `<available_skills>` — its own
 * L16 contribution, placed in the frame's slot between the skill rows and the
 * channel rule. `render` returns the lines (no indentation) or `null` when the
 * contribution does not apply to this turn.
 */
export interface AvailableSkillsLineContribution {
  /** The contributing module, e.g. `M52`. */
  module: string;
  render(ctx: PromptContext): readonly string[] | null;
}

/**
 * The slot's contributions, in order. 2.1.9: M52's lines (`skill_ref`, a
 * read-only exposed project, `update_skill_file`, hits in the `skills` root) —
 * their wording and their conditions are M52's (`blocks/m52-spec-skills.ts`).
 */
export const AVAILABLE_SKILLS_LINES: readonly AvailableSkillsLineContribution[] = [M52_AVAILABLE_SKILLS_LINES];

/**
 * The scope sentence of `<binding_skill>` — what the binding skill binds. It is
 * the SOURCE module's contribution, not M37's (M37 `hobladq2`, `km3u513k`): the
 * writing style's comes from M15; a host-package skill's from the module that
 * registers it and names it in a row's `Wiążący skill` column (2.1.151: no row
 * does, so no such contribution exists). `matches`
 * picks the contribution for the turn's binding skill (its `source`, and for a
 * host skill its slug); `lines` are the sentence, unindented.
 */
export interface BindingSkillScopeContribution {
  /** The contributing module, e.g. `M15`. */
  module: string;
  matches(skill: BindingSkill): boolean;
  lines: readonly string[];
}

/**
 * 2.1.121 (M37 `hobladq2`, template `szablon-binding-skill`) — the frame of
 * `<binding_skill>`, M37's own contribution: one block for every source. It names
 * the skill by slug and title, orders it opened with `load_skill_file` before
 * the thread's first tool call and treated as authoritative, and has a conflict
 * surfaced rather than settled quietly. The only part that differs by source is
 * the scope sentence, taken from the first matching contribution of `scopes`.
 * The block name does not say where the skill comes from: the source is a value
 * of the row's column, not a kind of block.
 *
 * It points at the skill and does not summarise it, and it renders no
 * `description` — a description serves the decision "open it or not", and here
 * there is no decision left.
 */
export function buildBindingSkill(skill: BindingSkill, scopes: readonly BindingSkillScopeContribution[]): string {
  const scope = scopes.find((s) => s.matches(skill));
  return [
    `<binding_skill ${attrs({ slug: skill.slug, title: skill.title })}>`,
    ...(scope && scope.lines.length > 0 ? [...scope.lines, ``] : []),
    `You do not know its content yet, and this block does not summarise it.`,
    `  1. Before your first tool call in this thread, call load_skill_file("${skill.slug}") and read it.`,
    `  2. Treat its content as authoritative. If a request seems to contradict it, surface the conflict rather than quietly overriding it.`,
    `</binding_skill>`,
  ].join('\n');
}

/**
 * The scope sentences of `<binding_skill>`, one per source module (2.1.121):
 * M15 for the project's writing style. 2.1.151 (M37 `hobladq2`, template
 * `szablon-binding-skill`): M21's sentence for `skill hosta brief-authoring` is
 * gone — no row names a host skill in its `Wiążący skill` column; the
 * `codebase_chat` turn lists `brief-authoring` in `<available_skills>` instead.
 */
export const BINDING_SKILL_SCOPES: readonly BindingSkillScopeContribution[] = [M15_BINDING_SKILL_SCOPE];

export const M37_PROMPT_BLOCKS: readonly PromptBlock[] = [
  {
    name: 'available_skills',
    render: (c, options) =>
      buildAvailableSkills(
        c,
        Array.isArray(options?.onlySlugs) ? (options.onlySlugs as unknown[]).filter((s): s is string => typeof s === 'string') : undefined,
      ),
  },
  /**
   * 2.1.121 — the turn's binding skill, zero or one; it replaces
   * `<project_writing_skill>`. Emitted only when the resolver answered a
   * `bindingSkill` for the turn (the row's `Wiążący skill` source resolved).
   */
  {
    name: 'binding_skill',
    render: (c) => (c.bindingSkill ? buildBindingSkill(c.bindingSkill, BINDING_SKILL_SCOPES) : null),
  },
];
