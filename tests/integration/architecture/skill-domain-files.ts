/**
 * The explicit set of skill domain files of the registry ratchet.
 *
 * Shared by T4 (`registry-ratchet-skill-sources.test.ts`: the ambiguous skill
 * source names are searched only here) and T5 (context type literals in the
 * skill domain). Every test that scans this set checks first that each file
 * exists (`assertFilesExist`): a renamed file would otherwise silently drop out
 * of the scan. No tests live here, so the module can be imported.
 */

/** Server side of the skill domain. */
const SERVER: readonly string[] = [
  'src/server/services/skill-registry.ts',
  'src/server/services/skill-operations.ts',
  'src/server/services/skill-write.ts',
  'src/server/services/skill-name.ts',
  'src/server/services/project-rooted-skills.ts',
  'src/server/services/project-exposed-skills.ts',
  'src/server/services/exposed-projects.ts',
  'src/server/services/brief-authoring-skill.ts',
  'src/server/services/style-fork.ts',
  'src/server/services/system-prompt/blocks/m15-writing-style.ts',
  'src/server/services/system-prompt/blocks/m37-skills.ts',
  'src/server/services/system-prompt/blocks/m52-spec-skills.ts',
  'src/server/mcp/skill-tools.ts',
  'src/server/mcp/spec-skill-tools.ts',
  'src/server/routes/skills.ts',
  'src/server/routes/spec-skills.ts',
  'src/server/workspace/project-skills.ts',
];

/** Client side of the skill domain. */
const CLIENT: readonly string[] = [
  'src/client/skills/SkillRefChip.tsx',
  'src/client/skills/chatSkillListing.ts',
  'src/client/skills/specSkillsSource.ts',
  'src/client/lib/skills-api.ts',
  'src/client/lib/spec-skills-api.ts',
  'src/client/components/spec-skills/specSkillsSettings.tsx',
];

/** Wire types shared by both sides. */
const SHARED: readonly string[] = ['src/shared/writing-styles.ts', 'src/shared/spec-skills.ts'];

/** The skill domain files (25), as repo-relative paths. */
export const SKILL_DOMAIN_FILES: readonly string[] = [...SERVER, ...CLIENT, ...SHARED];
