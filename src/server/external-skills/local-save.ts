/**
 * 2.1.99 — M22 local save (`ix972143`, `fgpzee6h`, operation
 * `save-external-skills-locally`, endpoint `post-api-external-skills-local`).
 *
 * The third consumer of `buildExternalSkillsBundle` (`xu6wkpw8`): the rendered
 * set of the SOURCE project is written as packages `<package>/` of the CURRENT
 * project's `skills` root, through the facade of that root's owner (M52) — never
 * a direct disk write — so every file is labelled, serialized per path and lands
 * on the root's `file_version` track (M52 `i5frb6it`: the FileSet is Markdown
 * only, so every saved file has a history).
 *
 * Process (`ix972143`):
 *  1. render the bundle for the source project;
 *  2. add the skill registry's header fields (M37 `2k3yrou1`) to every
 *     `SKILL.md`: `title`, `version: 1`, `language: en`, `scope: contextual`,
 *     no `contextTypes` (`description` is already in the render, `name` the
 *     registry ignores);
 *  3. write through the `skills` root facade;
 *  4. the package is on the agent's skill listing from the next thread (M52
 *     `9j9cxrsr`) — nothing here, the registry reads the root like any other.
 *
 * Behaviour (the record's `zachowanie`): the whole call is validated before the
 * first write — a slug outside the current project's set, or an empty `skills`
 * array, refuses the call (`INVALID_ARGUMENT`); omitted `skills` = the whole set;
 * an empty set (no source project) answers `skills: []` with nothing written.
 * Every FileSet file is overwritten unconditionally (no hash guard — deliberate
 * last-write-wins, the previous version stays in the file's history); a file
 * outside the FileSet in the package directory stays; nothing is deleted;
 * `.claude/skills` is neither read nor written. Skill by skill: a facade refusal
 * mid-way ends the call with its code, the packages written before stay — a
 * retry is safe, the operation is idempotent. M22 does not track the copy.
 */
import type { PagesService } from '../services/pages.js';
import { DomainError } from '../services/tags.js';
import { buildExternalSkillsBundle, skillPackageDir, skillSlugsFor } from './external-skills-service.js';
import type { SourceProject } from './source-project.js';
import type {
  ExternalSkillContext,
  SaveExternalSkillsLocallyResponse,
  SavedExternalSkill,
  SkillSlug,
} from './types.js';

/** `ix972143` point 2: the sidebar label (`title`) of each saved package. */
export const LOCAL_SKILL_TITLES: Readonly<Record<SkillSlug, string>> = {
  'spec-reader': 'C4S Spec Reader',
  'brief-implementer': 'C4S Brief Implementer',
  refactor: 'C4S Refactor',
  'workflow-implementer': 'C4S Workflow Implementer',
};

const SKILL_ENTRY = 'SKILL.md';

export interface SaveExternalSkillsLocallyDeps {
  /** The source project, resolved per request (`source-project.ts`); `null` = none. */
  sourceProject: () => SourceProject | null;
  /** The render context of the source project (identity + effective `publicUrl`). */
  contextFor: (source: SourceProject) => ExternalSkillContext;
  /** The facade of the CURRENT project's root of kind `skills` (M52). */
  skillsRoot: () => { pages: PagesService } | undefined;
  /**
   * The facade's read-only refusal (`SKILL_READ_ONLY`) for a package slug — the
   * same seam `update_skill_file` uses (`SkillWriteDeps.readOnlyReason`).
   */
  readOnlyReason?: (packageSlug: string) => string | null;
}

function invalid(message: string, hint?: string): DomainError {
  return new DomainError('INVALID_ARGUMENT', message, hint);
}

/**
 * `ix972143` point 2 — the registry's header fields added to the rendered
 * frontmatter. Inserted as lines before the closing `---`, so the render's own
 * fields (`name`, `description`) stay byte-identical.
 */
export function withRegistryHeader(skillMd: string, title: string): string {
  const match = /^---\r?\n[\s\S]*?\r?\n---\r?\n/.exec(skillMd);
  const fields = [`title: ${JSON.stringify(title)}`, 'version: 1', 'language: en', 'scope: contextual'];
  if (!match) return `---\n${fields.join('\n')}\n---\n${skillMd}`;
  const block = match[0];
  const close = block.lastIndexOf('---');
  const head = block.slice(0, close);
  return head + fields.join('\n') + '\n' + block.slice(close) + skillMd.slice(block.length);
}

/** Validates the whole selection before anything is written. */
function parseSelection(raw: unknown, available: readonly SkillSlug[]): SkillSlug[] | undefined {
  if (raw === undefined) return undefined;
  if (!Array.isArray(raw)) {
    throw invalid('`skills` must be an array of skill slugs', 'omit `skills` to save the whole set');
  }
  if (raw.length === 0) {
    throw invalid('`skills` must not be empty', 'omit `skills` to save the whole set, or name at least one skill');
  }
  const expected = available.length > 0 ? available.join(', ') : 'none (the project has no source project of a specification)';
  const out: SkillSlug[] = [];
  for (const slug of raw) {
    if (typeof slug !== 'string' || !(available as readonly string[]).includes(slug)) {
      throw invalid(`unknown skill '${String(slug)}' in \`skills\` — expected one of ${expected}`);
    }
    if (!out.includes(slug as SkillSlug)) out.push(slug as SkillSlug);
  }
  return out;
}

export async function saveExternalSkillsLocally(
  deps: SaveExternalSkillsLocallyDeps,
  input: unknown,
): Promise<SaveExternalSkillsLocallyResponse> {
  if (input !== undefined && (input === null || typeof input !== 'object' || Array.isArray(input))) {
    throw invalid('the request body must be an object', 'send {} to save the whole set');
  }
  const body = (input ?? {}) as { skills?: unknown };
  const source = deps.sourceProject();
  const available = source ? skillSlugsFor(source.capabilities) : [];
  const selection = parseSelection(body.skills, available);

  // No source project → an empty set: nothing to write, the root untouched.
  if (!source) return { skills: [] };
  const slugs = selection ?? available;
  if (slugs.length === 0) return { skills: [] };

  const files = buildExternalSkillsBundle(deps.contextFor(source), slugs);

  const root = deps.skillsRoot();
  if (!root) throw new DomainError('INTERNAL', 'this project has no `skills` root mounted');
  const records = root.pages.records;
  if (!records) {
    throw new DomainError('INTERNAL', 'the `skills` root has no record store — skill files are only written through it');
  }

  const saved: SavedExternalSkill[] = [];
  // In the set's order, skill by skill: a refusal mid-way keeps what was written before.
  for (const slug of available.filter((s) => slugs.includes(s))) {
    const dir = skillPackageDir(slug);
    const readOnly = deps.readOnlyReason?.(dir) ?? null;
    if (readOnly !== null) throw new DomainError('SKILL_READ_ONLY', readOnly);
    const written: string[] = [];
    for (const [relPath, content] of files) {
      if (!relPath.startsWith(`${dir}/`)) continue;
      const raw = relPath === `${dir}/${SKILL_ENTRY}` ? withRegistryHeader(content, LOCAL_SKILL_TITLES[slug]) : content;
      // No `expectedHash`: an unconditional overwrite (last-write-wins); the
      // store versions the previous state on the root's `file_version` track.
      await records.write(relPath, { raw }, { actor: 'user' });
      written.push(relPath);
    }
    saved.push({ slug, files: written });
  }
  return { skills: saved };
}
