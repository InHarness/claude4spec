import { beforeAll, describe, expect, it } from 'vitest';
import { SkillRegistry } from '../../../src/server/services/skill-registry.js';
import { validateWritingStyle } from '../../../src/server/core/plugin-host/manifest-adapter.js';
import { manifest } from '../../../plugins/c4s-plugin-layered-vertical-slices/src/manifest.js';

/**
 * 2.1.121 — the writing style carries no brief methodology.
 *
 * The binding skill of a turn is declared per context type (M44, column
 * `Wiążący skill`), and a brief thread's is not the project's writing style. So
 * the reference style dropped both brief genres: no route for the `brief`
 * thread in `SKILL.md`, and no `workflows/brief.md`, `workflows/brief-workflow.md`
 * or `templates/brief-workflow.md` in its package.
 *
 * Read through the registry — the manifest `load_skill_file('layered-vertical-slices')`
 * serves — not off the path: the package travels as `?raw` literals compiled
 * into its module (see `cel-section-contract`).
 */
describe('the layered-vertical-slices package carries no brief workflows', () => {
  const SLUG = 'layered-vertical-slices';
  let paths: string[];
  let content: string;

  beforeAll(() => {
    const registry = SkillRegistry.load([]);
    for (const style of manifest.contributes.writingStyles ?? []) {
      registry.addPluginSkill(validateWritingStyle(style));
    }
    const resolved = registry.resolve(SLUG);
    paths = Object.keys(resolved.files ?? {}).sort();
    content = resolved.content;
  });

  it('[ac:ac-load-skill-file-layered-vertical-slic-20] the package manifest has no workflows/brief.md, workflows/brief-workflow.md or templates/brief-workflow.md', () => {
    // The package itself is still there — the absence below is not an empty map.
    expect(paths).toContain('workflows/patch.md');
    expect(paths).toContain('templates/module.md');
    for (const file of ['workflows/brief.md', 'workflows/brief-workflow.md', 'templates/brief-workflow.md']) {
      expect({ file, present: paths.includes(file) }).toEqual({ file, present: false });
    }
  });

  it('[section:x4imgq6m] SKILL.md has no route for a brief thread', () => {
    const route = content.slice(content.indexOf('## Route'));
    expect(route).not.toContain('`type="brief"`');
    expect(content).not.toMatch(/workflows\/brief/);
  });
});
