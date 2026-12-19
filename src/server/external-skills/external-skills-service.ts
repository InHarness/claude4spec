import fs from 'node:fs';
import path from 'node:path';
import type { ProjectRecord } from '../workspace/types.js';
import { effectivePublicUrl, type WorkspaceNetwork } from '../../core/workspace/network.js';
import type { ExternalSkillContext, ExternalSkillSummary, FileSet, SkillSlug } from './types.js';
import { hostProjectTypeRegistry, typeItemsOf } from '../project-types/registry.js';
import { projectCapabilitySet } from '../project-types/capabilities.js';
import { DEFAULT_PROJECT_TYPE } from '../config.js';
import { SPEC_PROJECT_TYPE } from '../project-types/entries.js';
import {
  SPEC_READER_FRONTMATTER,
  SPEC_READER_FRONTMATTER_NO_ENTITIES,
  specReaderBody,
} from './spec-reader-template.js';
import {
  BRIEF_IMPLEMENTER_FRONTMATTER,
  briefImplementerBody,
} from './brief-implementer-template.js';
import {
  refactorFrontmatter,
  refactorBody,
} from './refactor-template.js';
import {
  WORKFLOW_IMPLEMENTER_FRONTMATTER,
  workflowImplementerBody,
} from './workflow-implementer-template.js';

export type { ExternalSkillContext, ExternalSkillSummary, FileSet, SkillSlug } from './types.js';

/**
 * 0.1.103 M22 — assembles the injected identity the renderers below bake into
 * each generated SKILL.md. 2.1.0: `{ id, workspace, publicUrl }` — the registry
 * id and the workspace's effective `publicUrl` (never a directory, never a
 * request header). `publicUrl` overrides it when the address is already known
 * (`c4s install-skills --server <url>`).
 *
 * 2.1.121 (M22 `s5l2ulpz`): `codebase` is the id of the CURRENT project when it
 * has `briefs` — the project the brief commands address. The server passes it;
 * `c4s install-skills` never does (its set has no implementers).
 */
/**
 * The capability set of a Specification (`spec`) — the full texts. 2.1.121:
 * without `briefs`, which moved to the `codebase` type (M21). 2.1.176: derived
 * from the registry entry, so it never drifts from it (`plans` included).
 */
export const SPEC_CAPABILITIES: ReadonlySet<string> = projectCapabilitySet(typeItemsOf(SPEC_PROJECT_TYPE));

/** 2.1.121 (M22 `8tvwx2ry`): the capability of the CURRENT project that brings the implementers and `codebase`. */
export const BRIEFS_CAPABILITY_NAME = 'briefs';

export function buildExternalSkillContext(
  project: Pick<ProjectRecord, 'id'>,
  workspace: WorkspaceNetwork & { name: string },
  publicUrl?: string,
  /** 2.1.77 (M22 `m22dserv`): the source project's capability set; absent = a Specification's. */
  capabilities: ReadonlySet<string> = SPEC_CAPABILITIES,
  /** 2.1.121 (M22 `s5l2ulpz`): the current project's id when it has `briefs`; absent = no `codebase`. */
  codebase?: string,
): ExternalSkillContext {
  const ctx: ExternalSkillContext = {
    id: project.id,
    workspace: workspace.name,
    publicUrl: (publicUrl ?? effectivePublicUrl(workspace)).replace(/\/+$/, ''),
    capabilities,
  };
  if (codebase !== undefined) ctx.codebase = codebase;
  return ctx;
}

/**
 * 2.1.121 (M22 `s5l2ulpz`): the `codebase` field for a current project — its id
 * when it has `briefs`, otherwise `undefined` (the field is absent).
 */
export function codebaseOf(
  currentProjectId: string,
  currentCapabilities: { has(name: string): boolean } | undefined,
): string | undefined {
  return currentCapabilities?.has(BRIEFS_CAPABILITY_NAME) ? currentProjectId : undefined;
}

/**
 * 2.1.77 (M22 `8tvwx2ry`): the capability set of a project TYPE, read from the
 * host's type registry — for a consumer that has the type's slug but no live
 * context (`c4s install-skills`). Absent slug = `spec`; a slug the registry does
 * not know = `null`.
 */
export function capabilitiesOfProjectType(slug: string | undefined): ReadonlySet<string> | null {
  const entry = hostProjectTypeRegistry().get(slug ?? DEFAULT_PROJECT_TYPE);
  return entry ? projectCapabilitySet(typeItemsOf(entry)) : null;
}

export function renderSpecReaderSkill(ctx: ExternalSkillContext): string {
  // 2.1.77 (M22 `8tvwx2ry`): the frontmatter follows `entities` too.
  const frontmatter = ctx.capabilities.has('entities') ? SPEC_READER_FRONTMATTER : SPEC_READER_FRONTMATTER_NO_ENTITIES;
  return frontmatter + '\n' + specReaderBody(ctx);
}

export function renderBriefImplementerSkill(ctx: ExternalSkillContext): string {
  return BRIEF_IMPLEMENTER_FRONTMATTER + '\n' + briefImplementerBody(ctx);
}

export function renderRefactorSkill(ctx: ExternalSkillContext): string {
  return refactorFrontmatter(ctx) + '\n' + refactorBody(ctx);
}

/**
 * 2.1.99 (M22 `xu6wkpw8`, `pky5t1o1`): the fourth renderer — `c4s-workflow-implementer`.
 * 2.1.121: in the set with `briefs` of the current project (`8tvwx2ry`), i.e.
 * only for a context with `codebase` — its brief commands carry
 * `--project <codebase>`, its specification commands `--project <id>`; it
 * takes every brief and implements it in waves.
 */
export function renderWorkflowImplementerSkill(ctx: ExternalSkillContext): string {
  return WORKFLOW_IMPLEMENTER_FRONTMATTER + '\n' + workflowImplementerBody(ctx);
}

interface SkillMeta {
  slug: SkillSlug;
  dirName: string;
  name: string;
  description: string;
  render: (ctx: ExternalSkillContext) => string;
  /**
   * 2.1.121 (M22 `8tvwx2ry`): the skill exists only with `briefs` of the CURRENT
   * project — in the render, only when the context has `codebase`.
   */
  requiresBriefs: boolean;
}

// 0.1.104 M22 — short, UI-facing descriptions (distinct from each SKILL.md's
// own long frontmatter `description:`, which is written for Claude's own
// skill-discovery, not for a Settings-page card).
const SKILL_META: SkillMeta[] = [
  {
    slug: 'spec-reader',
    dirName: 'c4s-spec-reader',
    name: 'c4s-spec-reader',
    description: 'Read spec entities (XML tags, c4s CLI/MCP) from a foreign code repo.',
    render: renderSpecReaderSkill,
    requiresBriefs: false,
  },
  {
    slug: 'brief-implementer',
    dirName: 'c4s-brief-implementer',
    name: 'c4s-brief-implementer',
    description: 'Implement M21 briefs in a code repo with a patches feedback loop.',
    render: renderBriefImplementerSkill,
    requiresBriefs: true,
  },
  {
    slug: 'refactor',
    dirName: 'c4s-refactor',
    name: 'c4s-refactor',
    description: 'Drift-router spec↔code for a given topic (hard dependency on c4s + running server).',
    render: renderRefactorSkill,
    requiresBriefs: false,
  },
  // 2.1.99 (M22 `8tvwx2ry`): the fourth skill — like `brief-implementer`, only
  // with `briefs` (2.1.121: of the current project).
  {
    slug: 'workflow-implementer',
    dirName: 'c4s-workflow-implementer',
    name: 'c4s-workflow-implementer',
    description: 'Implement any brief in a code repo in waves, with the work divided among agents the way the brief-implementation run divides it among its nodes.',
    render: renderWorkflowImplementerSkill,
    requiresBriefs: true,
  },
];

export const ALL_SKILL_SLUGS: SkillSlug[] = SKILL_META.map((m) => m.slug);

export function isSkillSlug(x: string): x is SkillSlug {
  return (ALL_SKILL_SLUGS as string[]).includes(x);
}

const availableMeta = (withBriefs: boolean) => SKILL_META.filter((m) => withBriefs || !m.requiresBriefs);

/**
 * 2.1.77 (M22 `8tvwx2ry`): the skill slugs of a project with these capabilities —
 * 2.1.99: four with `briefs`, two (`spec-reader`, `refactor`) without. 2.1.121:
 * the capabilities are the CURRENT project's (`briefs` lives in the codebase
 * project), not the source project's. A slug outside this list is, for a
 * selection (`--skills`, `?skills=`), an unknown slug.
 */
export function skillSlugsFor(currentCapabilities: { has(name: string): boolean }): SkillSlug[] {
  return availableMeta(currentCapabilities.has(BRIEFS_CAPABILITY_NAME)).map((m) => m.slug);
}

/**
 * 2.1.121 (M22 `s5l2ulpz`, `8tvwx2ry`): the skill slugs a context renders —
 * four when it has `codebase`, two without.
 */
export function skillSlugsOfContext(ctx: ExternalSkillContext): SkillSlug[] {
  return availableMeta(ctx.codebase !== undefined).map((m) => m.slug);
}

/**
 * 2.1.99 (M22 `ix972143`): the package directory of a selection slug — the first
 * path segment of its FileSet entries (`spec-reader` → `c4s-spec-reader`).
 */
export function skillPackageDir(slug: SkillSlug): string {
  const meta = SKILL_META.find((m) => m.slug === slug);
  if (!meta) throw new Error(`unknown external skill slug '${slug}'`);
  return meta.dirName;
}

/**
 * Metadata for `GET /api/external-skills` — no SKILL.md content; the project's
 * skills only (2.1.121: by `briefs` of the CURRENT project).
 */
export function externalSkillsMetadata(currentCapabilities: { has(name: string): boolean }): ExternalSkillSummary[] {
  return availableMeta(currentCapabilities.has(BRIEFS_CAPABILITY_NAME)).map(({ slug, name, description }) => ({
    slug,
    name,
    description,
  }));
}

/**
 * 0.1.104 M22 — pure content builder shared by `c4s install-skills` (CLI,
 * writes to disk), `GET /api/external-skills/bundle` (HTTP, packs into a
 * ZIP in memory) and — 2.1.99 (M22 `xu6wkpw8`) — the local save
 * `POST /api/external-skills/local` (writes it into the project's `skills`
 * root through the M52 facade, `local-save.ts`). No disk writes, no side effects — replaces the old
 * `ensureExternalSkills` bootstrap hook, which wrote unconditionally into
 * `.claude4spec/skills/` on every project activation/config change.
 */
export function buildExternalSkillsBundle(ctx: ExternalSkillContext, selection?: SkillSlug[]): FileSet {
  const wanted = selection && selection.length > 0 ? new Set(selection) : new Set(ALL_SKILL_SLUGS);
  const files: FileSet = new Map();
  // 2.1.121 (M22 `8tvwx2ry`, `s5l2ulpz`): the implementers are rendered only when
  // the context has `codebase` — the project their brief commands address.
  for (const meta of availableMeta(ctx.codebase !== undefined)) {
    if (!wanted.has(meta.slug)) continue;
    files.set(`${meta.dirName}/SKILL.md`, meta.render(ctx));
  }
  return files;
}

/**
 * Writes a `FileSet` to disk under `targetDir`, overwriting unconditionally
 * (no hash-diff, no managed-zone markers — `c4s install-skills` is a one-shot
 * on-demand export, not a bootstrap-time sync). Creates `targetDir` lazily.
 * Returns the absolute paths written.
 */
export function writeFileSet(targetDir: string, files: FileSet): string[] {
  const written: string[] = [];
  for (const [relPath, content] of files) {
    const abs = path.join(targetDir, relPath);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, content, 'utf8');
    written.push(abs);
  }
  return written;
}
