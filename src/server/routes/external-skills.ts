import { Router } from 'express';
import archiver from 'archiver';
import {
  buildExternalSkillContext,
  buildExternalSkillsBundle,
  codebaseOf,
  externalSkillsMetadata,
  skillSlugsFor,
  SPEC_CAPABILITIES,
  type SkillSlug,
} from '../external-skills/external-skills-service.js';
import type { ExternalSkillsListResponse } from '../external-skills/types.js';
import { resolveSourceProject, type SourceProject } from '../external-skills/source-project.js';
import { readPeerConfigSummary } from '../workspace/peer-config.js';
import type { WorkspaceRegistry } from '../workspace/registry.js';
import type { WorkspaceRecord } from '../workspace/types.js';
import { errorHandler } from './errors.js';

export interface ExternalSkillsRouterDeps {
  registry: WorkspaceRegistry;
  workspace: WorkspaceRecord;
  projectId: string;
  /**
   * 2.1.77 (M22 `8tvwx2ry`): the current project's capability set. Absent (rigs)
   * = `spec`'s. Read by the default {@link sourceProject} and — 2.1.121 — for
   * the set: with `briefs` the implementers are in it and the context gets
   * `codebase` = {@link projectId}.
   */
  capabilities?: ReadonlySet<string>;
  /**
   * 2.1.99 (M22 `r1fh1q44`, `8tvwx2ry`): the source project of the
   * specification, resolved per request — the set, the selection and the
   * identity baked into the skills are ITS, never the requesting project's.
   * The project context wires the full rule (`code-root` → the assigned
   * specifications); absent, the current project is the source when it has
   * `pages`.
   */
  sourceProject?: () => SourceProject | null;
}

/** The default source: the current project itself (no `code-root` read). */
function currentProjectSource(deps: ExternalSkillsRouterDeps): () => SourceProject | null {
  const capabilities = deps.capabilities ?? SPEC_CAPABILITIES;
  return () => {
    // `deps.workspace` is a snapshot captured at server-start time (before
    // this project may have been registered) — `registry.getProject` re-reads
    // fresh from disk by id instead of trusting that stale `.projects` array.
    const project = deps.registry.getProject(deps.workspace, deps.projectId);
    return resolveSourceProject({
      current: {
        id: project ? project.id : null,
        name: (project && readPeerConfigSummary(project.cwd).name) || deps.projectId,
        capabilities,
      },
      specProjects: () => [],
      capabilitiesOfCopy: () => null,
      nameOf: () => null,
    });
  };
}

/**
 * Parses `?skills=a,b,c` into a validated `SkillSlug[]`; empty/absent → [] (all).
 * Also accepts a repeated key (`?skills=a&skills=b`), which Express's query
 * parser turns into a string[] rather than a comma-joined string — every
 * value (and every comma-split token within it) is still validated, so an
 * invalid slug can't slip through via that shape.
 */
function parseSelection(raw: unknown, available: readonly SkillSlug[]): SkillSlug[] | { error: string } {
  if (raw === undefined) return [];
  const values = Array.isArray(raw) ? raw : [raw];
  const tokens: string[] = [];
  for (const value of values) {
    if (typeof value !== 'string') {
      return { error: '?skills= must be a comma-separated string' };
    }
    tokens.push(...value.split(',').map((s) => s.trim()).filter(Boolean));
  }
  for (const t of tokens) {
    if (!(available as readonly string[]).includes(t)) {
      const expected = available.length > 0 ? available.join(', ') : 'none (the project has no source project of a specification)';
      return { error: `unknown skill '${t}' in ?skills= — expected one of ${expected}` };
    }
  }
  return tokens as SkillSlug[];
}

/**
 * 0.1.104 M22 — on-demand external skills, replacing the removed
 * `ensureExternalSkills` bootstrap hook. `GET /` is metadata (no SKILL.md
 * content); `GET /bundle` streams a ZIP built in memory via
 * `buildExternalSkillsBundle` — no server-side FS write.
 *
 * 2.1.99 (M22 `r1fh1q44`): both routes read the source project per request.
 * Without one the set is empty: the list answers `{ skills: [], sourceProject:
 * null }`, every `?skills=` slug is unknown (400), and the bundle without a
 * selection is an archive with no package.
 *
 * 2.2.43 (M22 `m22api00`): the local save (`POST /local`) is gone — the two
 * roads are the ZIP here and `c4s install-skills`; `POST /local` is a 404.
 */
export function externalSkillsRouter(deps: ExternalSkillsRouterDeps): Router {
  const router = Router();
  const sourceProject = deps.sourceProject ?? currentProjectSource(deps);
  // 2.1.121 (M22 `8tvwx2ry`, `s5l2ulpz`): the set follows `briefs` of the CURRENT
  // project, and with it the context gets `codebase` = this project's id.
  const currentCapabilities = deps.capabilities ?? SPEC_CAPABILITIES;
  const codebase = codebaseOf(deps.projectId, currentCapabilities);
  const contextFor = (source: SourceProject) =>
    buildExternalSkillContext(
      { id: source.id },
      // Live workspace record: `publicUrl` may have changed since server start.
      deps.registry.getWorkspace(deps.workspace.name) ?? deps.workspace,
      undefined,
      source.capabilities,
      codebase,
    );

  router.get('/', (_req, res, next) => {
    try {
      const source = sourceProject();
      const body: ExternalSkillsListResponse = {
        skills: source ? externalSkillsMetadata(currentCapabilities) : [],
        sourceProject: source ? { id: source.id, name: source.name } : null,
      };
      res.json(body);
    } catch (err) {
      next(err);
    }
  });

  router.get('/bundle', (req, res, next) => {
    try {
      const source = sourceProject();
      const selection = parseSelection(req.query.skills, source ? skillSlugsFor(currentCapabilities) : []);
      if (!Array.isArray(selection)) {
        return res.status(400).json({ error: { code: 'VALIDATION', message: selection.error } });
      }

      // The identity is the SOURCE project's (`s5l2ulpz`), plus `codebase`.
      const files = source
        ? buildExternalSkillsBundle(contextFor(source), selection.length > 0 ? selection : undefined)
        : new Map<string, string>();

      res.setHeader('Content-Type', 'application/zip');
      res.setHeader('Content-Disposition', 'attachment; filename="external-skills.zip"');
      const archive = archiver('zip', { zlib: { level: 9 } });
      archive.on('error', (err) => next(err));
      archive.pipe(res);
      for (const [relPath, content] of files) {
        archive.append(content, { name: relPath });
      }
      void archive.finalize();
    } catch (err) {
      next(err);
    }
  });

  router.use(errorHandler);
  return router;
}
