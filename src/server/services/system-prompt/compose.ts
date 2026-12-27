import { ALL_TOOL_GROUPS } from '@inharness-ai/agent-adapters';
import { DIRECT_FILESYSTEM_DENY_GROUPS, turnCallableBuiltins } from '../agent-tool-posture.js';
import { joinBlocks } from './glue.js';
import { PROMPT_BLOCKS } from './registry.js';
import type { CompositionEntry, PromptContext, SystemPromptInput } from './types.js';

/**
 * M48 — the composer. Takes a composition (which blocks, in which order, with
 * which per-position options), looks each block up by name among the modules'
 * declarations, renders it against the turn's context and glues the result.
 *
 * It reads none of the text it glues: a block's content is opaque here, and a
 * block whose emission condition does not hold renders `null` and leaves no gap.
 * A composition naming a block nobody declares is a programming error, not an
 * empty block.
 */
export function composeSystemPrompt(
  composition: readonly CompositionEntry[],
  input: SystemPromptInput,
): string {
  const planMode = input.planMode ?? false;
  /**
   * 2.1.128 (M48 `kaasgyj8`): the groups the turn keeps. A caller without a
   * policy (the hand-rolled rigs) gets the posture its other fields describe:
   * every library group, minus the direct filesystem groups unless
   * `agentFilesystemAccess` is enabled.
   */
  const keepToolGroups =
    input.keepToolGroups ??
    ALL_TOOL_GROUPS.filter(
      (g) => input.agentFilesystemAccess?.enabled === true || !DIRECT_FILESYSTEM_DENY_GROUPS.includes(g),
    );
  const ctx: PromptContext = {
    ...input,
    contextType: input.contextType ?? 'chat',
    annotations: input.annotations ?? [],
    availableSkills: input.availableSkills ?? [],
    mcpInventory: input.mcpInventory ?? [],
    workspaceProjects: input.workspaceProjects ?? [],
    runnerHostCount: input.runnerHostCount ?? 0,
    // 0.2.101: no literal fallback — with no page attached the base root of THIS
    // project answers, and its identifier is the author's to choose.
    currentPageRootId: input.currentPageRootId ?? input.roots.find((r) => r.builtin)?.id ?? '',
    planMode,
    // Computed once per turn: `<tooling>` and `<claude4spec_plan_mode>` both read it.
    // 2.2.41 (M48 `kaasgyj8`): the turn's actual catalog — core + kept groups −
    // removed (`odebranie`) − hidden by the file scope (`ukrycie`) + restored
    // (`przywrócenie`). No restorations passed = none.
    callableBuiltins: turnCallableBuiltins({
      keepToolGroups: [...keepToolGroups],
      planMode,
      restoredTools: input.restoredTools ?? [],
    }),
    currentPlan: input.currentPlan ?? null,
    bindingSkill: input.bindingSkill ?? null,
    brief: input.brief ?? null,
    patch: input.patch ?? null,
  };
  return joinBlocks(
    composition.map((entry) => {
      const block = PROMPT_BLOCKS.get(entry.block);
      if (!block) throw new Error(`composition names an undeclared prompt block <${entry.block}>`);
      return block.render(ctx, entry.options);
    }),
  );
}
