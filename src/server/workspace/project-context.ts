import { Router } from 'express';
import path from 'node:path';
import fs from 'node:fs';
import {
  builtinRoot,
  configMigrationPending,
  migrateConfigToV4,
  migrateConfigToV5,
  migrateConfigToV6,
  normalizeCommandsConfig,
  normalizeSkillConfig,
  readConfig,
  validateRootDirs,
} from '../config.js';
import { readRenameJournal, recoverPendingRootRename, rootIdChain, readRootRenames } from '../root-renames.js';
import { accessDenied } from '../access/access-denied.js';
import type { ContextInvalidation, Root } from '../../shared/types.js';
import { resolveAgentTurnScope } from '../services/agent-execution-scope.js';
import type { PageRootRuntime } from '../routes/pages.js';
import type { SectionIndexRoot } from '../services/section-indexer.js';
import { openDb, type Db } from '../db/index.js';
import { applyProjection } from '../db/projection.js';
import { MarkdownFileStore } from '../services/markdown-file-store.js';
import { crossRootPagesRouter, pagesRouter } from '../routes/pages.js';
import { sidebarAccordionsRouter } from '../routes/sidebar-accordions.js';
import { SidebarAccordionsService } from '../services/sidebar-accordions.js';
import { StaticHtmlService } from '../services/static-html.js';
import { staticRouter } from '../routes/static.js';
import { tagsRouter } from '../routes/tags.js';
import { entitiesRouter } from '../core/plugin-host/entities-router.js';
import { generatedCrudRouter } from '../core/plugin-host/generated-crud-router.js';
import { registerRefRewriteListeners } from '../core/plugin-host/manifest-adapter.js';
import {
  genericCreate,
  genericDelete,
  genericMutateCollectionAxis,
  genericUpdate,
  genericWriteCollectionWindow,
  propagateRename,
} from '../core/plugin-host/generic-crud.js';
import type { CrudFacade } from '../core/plugin-host/types.js';
import { referencesRouter } from '../routes/references.js';
import { TagsService } from '../services/tags.js';
import { VersionService } from '../services/versions.js';
import { ReferencesService } from '../services/references.js';
import { ChatService } from '../services/chat.js';
import { ThreadAttention } from '../services/thread-attention.js';
import { WorkspaceAgentCredentialStore } from '../services/workspace-agent-credential.js';
import { adoptProjectAgentCredential } from '../services/agent-credential-adoption.js';
import { SectionsService } from '../services/sections.js';
// M51 — the host modules' XML tags (M19 entity tags, M06 `section_ref`, M08
// `todo`) are registered once per process, before any project context parses.
import '../../shared/xml-markup/host-tags.js';
import { SUPPORTED_LANGUAGES, isSupportedLanguage } from '../../shared/languages.js';
import { PlanService } from '../services/plan.js';
import { artifactAnchorInjectionSubscriber } from '../services/anchor-injection.js';
import { plansRouter } from '../routes/plans.js';
import { skillsRouter } from '../routes/skills.js';
import { backfillPlansToFilesystem, legacyPlanRowsPending } from './plan-migration.js';
import { backfillEntityTimestamps, entityTimestampsPending } from './entity-timestamp-backfill.js';
import { BriefService } from '../services/brief.js';
import { briefsRouter } from '../routes/briefs.js';
import { patchesRouter } from '../routes/patches.js';
import { metaRouter } from '../routes/meta.js';
import { createExpansionContext } from '../discovery/expansion-context.js';
import { rootRenameRouter } from '../routes/config-rename.js';
import { mcpConfigRouter } from '../routes/mcp-config.js';
import { PROJECTION_IDS, ProjectionStatusRegistry, type ProjectionId } from '../services/projection-status.js';
import { listProjects } from './list-projects.js';
import { readPeerConfigSummary, workspacePeers } from './peer-config.js';
import { PatchService } from '../services/patch.js';
import { artifactsRouter } from '../routes/artifacts.js';
import { projectAgentCredentialRouter } from '../routes/agent-credential.js';
import { PagesFrontmatterIndexer } from '../services/pages-frontmatter-indexer.js';
import { SectionIndexerService } from '../services/section-indexer.js';
import { TodosIndexerService } from '../services/todos-indexer.js';
import { PagesLinkIndexerService } from '../services/pages-link-indexer.js';
import { FileSerializer } from '../services/file-serializer.js';
import { FileVersionService } from '../services/file-version.js';
import {
  ARTIFACT_CHANGED_EVENT,
  ARTIFACT_KIND_OF_ROOT_KIND,
  artifactKindsInProject,
  type ArtifactRootKind,
} from '../services/chat-artifacts.js';
import { RawEntityReader } from '../discovery/raw-entity-reader.js';
import { createDiscoveryCore, findReferencesAll } from '../discovery/index.js';
import type { DiscoveryCore } from '../discovery/types.js';
import { applyPagesOverride } from '../discovery/pages-override.js';
import { readPackageVersion } from '../../bin/c4s/package-version.js';
import { projectMcpRouter } from '../routes/mcp.js';
import type { ExternalSurfaceDeps } from '../mcp/surface.js';
import type { ChatContextType } from '../../shared/entities.js';
import { ReleaseService } from '../services/release.js';
import { releasesRouter } from '../routes/releases.js';
import { createReleaseToolsServer } from '../mcp/release-tools/index.js';
import { GitService } from '../services/git.js';
import type { WsGateway } from '../ws/gateway.js';
import type { WatchScope, WatchSubscriber, FileWatchRuntime } from '../fs/watcher.js';
import {
  boundSuppress,
  ENTITIES_SOURCE,
  RELEASES_SOURCE,
  PLUGINS_OVERLAY_SOURCE,
  rootIdFromSource,
} from '../fs/sources.js';
import { ReactionBinder, type ReactionHandler } from '../fs/reactions.js';
import { registerCoreReactions, type CoreReactionContext } from './core-reactions.js';
import {
  mountRegistryRoots,
  bindRegistryReactions,
  artifactServiceSide,
  captureSerializersOf,
} from './root-registry-runtime.js';
import { RootRegistry, rootDirAbs } from '../roots/registry.js';
import { headChangeOriginMarker } from '../fs/head-change-origin.js';
import { isExcludedSubtree } from '../fs/watch-ignore.js';
import { mountRelPaths } from '../fs/mount-paths.js';
import {
  codeKindAddress,
  kindSelects,
  PAGES_KIND,
  SYSTEM_ROOTS,
  type RegistryRoot,
  type RootKind,
  type SystemRootKind,
} from '../../shared/root-kinds.js';
import { FileVersionCapture } from '../services/file-version-capture.js';
import { EntityStore } from '../services/entity-store.js';
import { EntityIndexerService } from '../services/entity-indexer.js';
import { ReleaseFileStore, type ReleaseFileData } from '../services/release-store.js';
import { backfillReleaseFiles } from '../services/release-backfill.js';
import { RecordStore } from '../fs/record-store.js';
import type { SnapshotData } from '../serialization/types.js';
import {
  jsonAdapter,
  type RecordFormatAdapter,
} from '../fs/record-adapters.js';
import { ReleaseIndexerService } from '../services/release-indexer.js';
import { createReferenceToolsServer } from '../mcp/reference-tools.js';
import { createPageToolsServer } from '../mcp/page-tools.js';
import type { SectionWriteDeps } from '../services/page-write.js';
import { createEntityToolsServer, type EntityReadSide } from '../mcp/entity-tools.js';
import { SkillRegistry, SkillResolver } from '../services/skill-registry.js';
import { registerProjectRootedSkills, SKILLS_ROOT_KIND } from '../services/project-rooted-skills.js';
import { SpecSkillTools } from '../mcp/spec-skill-tools.js';
import { buildRunToolsServer, type RunToolsFactory, type RunToolsTurn } from '../mcp/run-tools.js';
import { buildDispatchToolsServer, type DispatchToolsFactory, type DispatchToolsTurn } from '../mcp/dispatch-tools.js';
import { buildWorkflowToolsServer, type WorkflowToolsFactory } from '../mcp/workflow-tools.js';
import { buildCodeToolsServer, type CodeToolsFactory } from '../mcp/code-tools.js';
import { buildImplementationToolsServer, implementationSources, type ImplementationToolsFactory } from '../mcp/implementation-tools.js';
import { registerBriefAuthoringSkill } from '../services/brief-authoring-skill.js';
import { registerBriefImplementationSpec } from '../implementations/brief-spec.js';
import { briefImplementationSpec } from '../implementations/brief-spec-reads.js';
import { createPatch as createPatchOperation } from '../services/patch-write.js';
import { workflowRunsRouter, type LocalWorkflowRunsSource, type WorkflowRunQueueRowsStore } from '../routes/workflow-runs.js';
import { workflowRunLocksRouter } from '../routes/workflow-run-locks.js';
import { startWorkflowRun, type WorkflowLoopDeps } from '../workflows/loop.js';
import type { WorkflowRunDispatch } from '../workflows/run-dispatch.js';
import { createWorkflowRunsAgentChannel, type WorkflowRunsAgentChannel } from '../workflows/run-agent-channel.js';
import { workflowRunsRoot, type WorkflowRunFileStoreResolver } from '../workflows/run-file.js';
import { workflowInputKinds } from '../workflows/workflow-list.js';
import type { WorkflowStartProject, WorkflowStartQueueStore } from '../workflows/start.js';
import type { WorkflowDequeueContext } from '../workflows/run-dequeue.js';
import type { LoopLockQueueReader, RunQueueReader, RunStopQueueStore } from '../workflows/run-state.js';
import { getPath } from '../settings/field-registry.js';
import { gitToplevelSync } from './project-repo.js';
import {
  createWorkflowThread,
  markWorkflowThreadSettled,
  openThreadAndRunTurn,
  type OpenThreadAndRunTurnInput,
  type OpenThreadAndRunTurnResult,
} from '../services/server-turn.js';
import {
  deliverDispatchMessage,
  type DeliverDispatchInput,
  type DispatchDeliveryResult,
  type Dispatcher,
} from '../services/dispatch-delivery.js';
import { codeRouter } from '../routes/code.js';
import { workflowDescriptionRouter } from '../routes/workflow-description.js';
import {
  workflowDescriptionReader,
  workflowDescriptionWriter,
  type WorkflowDescriptionReader,
} from '../workflow-description/workflow-description.js';
import { buildWorkflowDescriptionToolsServer, type WorkflowDescriptionToolsFactory } from '../mcp/workflow-description-tools.js';
import { workflowsRouter } from '../routes/workflows.js';
import { workflowTemplatesRouter } from '../routes/workflow-templates.js';
import { workflowTemplates } from '../workflow-templates/workflow-templates.js';
import {
  admitWorkflowDispatch,
  workflowCandidates,
  workflowDescriptionSource,
  type WorkflowCandidateSourceDeps,
} from '../workflows/workflow-candidates.js';
import { resolveResumedRunDescription } from '../workflows/run-description.js';
import { codeSpecProjectsRouter } from '../routes/code-spec-projects.js';
import { runsRouter } from '../routes/runs.js';
import { hostProjectTypeRegistry } from '../project-types/registry.js';
import { createCrossProjectReader, type CrossProjectReader } from './project-addressing.js';
import type { BuildEndOutcome, ProjectBuildState, ReleasedCall } from './context-cache.js';
import {
  currentPageSections,
  SpecProjectReadError,
  validateBriefOrigin,
  type SpecProjectReadSource,
  type SpecProjectReadsDeps,
} from '../code-spec-projects/spec-project-reads.js';
import { CodeRootReader } from '../code-root/code-root-reader.js';
import { CodeRoots } from '../code-root/code-roots.js';
import type { RunRemoteDeps, RunRemoteHost } from '../runs/run-remote.js';
import { pluginTrustExportOf } from './trust-transfer.js';
import { runConsentNeedsOf } from '../runs/run-consent-needs.js';
import { getRunState, type RunReadDeps } from '../runs/run-read.js';
import { listWorkflowInputRuns, type WorkflowInputRunState } from '../runs/workflow-input-runs.js';
import { remoteRunRegistry } from '../runs/remote-run-registry.js';
import { openWorkspaceDb } from '../db/workspace-db.js';
import {
  ProjectExposedSkillSource,
  exposedReadOnlyReason,
  readExposedPackage,
  workspaceExposedSkillAccess,
  type ExposedSkillPackage,
} from '../services/project-exposed-skills.js';
import { listExposedProjectRows } from '../services/exposed-projects.js';
import { v6MigrationInput } from './config-v6-input.js';
import { specSkillsRouter } from '../routes/spec-skills.js';
import { forkWritingStyle } from '../services/style-fork.js';
import { checkWritingStyleAtStart } from '../services/writing-style-start.js';
import { disabledStyleCarrier, fanPluginSkills, loadOverlayLayer } from './project-skills.js';
import { DISABLED_PLUGINS_KEY } from '../core/plugin-host/disabled-plugins.js';
import { chatRouter } from '../routes/chat.js';
import { threadsRouter } from '../routes/threads.js';
import { sectionsRouter } from '../routes/sections.js';
import { todosRouter } from '../routes/todos.js';
import { pageLinksRouter } from '../routes/page-links.js';
import { errorHandler } from '../routes/errors.js';
import { configRouter } from '../routes/config.js';
import { externalSkillsRouter } from '../routes/external-skills.js';
import { sourceProjectResolver } from '../external-skills/source-project.js';
import { contextTypesFor, type PeerProject } from '../services/chat-context.js';
import { planCarrierContextType } from '../services/context-types/registry.js';
import type { PluginRegistry, ProjectPluginHost, ProjectPluginOverlay } from '../core/plugin-host/types.js';
import { SerializationEngine } from '../core/plugin-host/serialization-engine.js';
import { pluginHostRouter } from '../core/plugin-host/cross-cutting.js';
import { projectPluginsDir, untrustedOverlayDeclaredNames, type PluginImporter } from '../core/plugin-host/overlay-loader.js';
import { buildBasePluginPackages } from '../routes/plugins.js';
import { logRefRegistrationWarnings, overlayRefWarnings } from '../core/plugin-host/ref-warnings.js';
import { projectPluginsFrontendRouter } from '../routes/plugins-project.js';
import type { FrontendBaseTier } from '../core/plugin-host/frontend-assets.js';
import type { PluginLoadRecord } from '../core/plugin-host/loader.js';
import type { ActiveAdapter, AgentTurnDeps, PendingInput } from '../routes/agent-turn.js';
import { abortAllTurns, abortChildTurns, turnRemainingMs } from '../routes/agent-turn.js';
import { ProjectWsEmitter } from '../ws/project-emitter.js';
import { writeStarterContent, ProjectNeedsActivationError, settleProjectType } from './bootstrap.js';
import { BRIEFS, ENTITIES, PAGES, multiRootViolation, userRootsFor } from '../project-types/resolve.js';
import { PATCHES_SUBJECT, SOURCES_SUBJECT, WORKFLOW_SUBJECT } from '../../shared/subjects.js';
import type { ProjectCapabilities } from '../project-types/capabilities.js';
import { moduleGatedBinder, moduleMounted } from '../project-types/module-requirements.js';
import type { WorkspaceRegistry } from './registry.js';
import { homeRunsDir } from './home-workspace.js';
import type { WorkspaceRecord } from './types.js';


/**
 * M29: one-time best-effort backup of the derived SQLite before a DB→text
 * export / divergent-rebuild, so the prior index is recoverable. Idempotent —
 * skips if the `.pre-migration.bak` already exists. M31: follows the workspace
 * slot path (the DB no longer lives in the project dir). Exported (0.1.127) so
 * `workspace/plan-migration.ts`'s boot-time cutover can reuse it ahead of its
 * own destructive DROP TABLE plan/plan_version.
 */
export function backupDbBeforeMigration(slotDir: string): void {
  const src = path.join(slotDir, 'db.sqlite');
  const bak = path.join(slotDir, 'db.sqlite.pre-migration.bak');
  try {
    if (fs.existsSync(src) && !fs.existsSync(bak)) fs.copyFileSync(src, bak);
  } catch (err) {
    console.warn('[m29] db backup failed:', (err as Error).message);
  }
}

/**
 * 2.1.177 (M66 `wkck84tf`): `WorkflowStartProject.repoRootFor` of one project context.
 * `spec`: the toplevel of the project directory; `code`: the one of the `sources`
 * root (`null` without it). The value is the key of the loop lock, the same as an
 * unremembered `gitToplevelSync` gives; each kind is resolved at most once per
 * context, and only a non-null toplevel is remembered — a directory outside any work
 * tree is asked again, so a later `git init` gives its root.
 */
export function memoizedRepoRootFor(
  cwd: string,
  sourcesDir: string | null,
  toplevel: (dir: string) => string | null = gitToplevelSync,
): WorkflowStartProject['repoRootFor'] {
  const known = new Map<'spec' | 'code', string>();
  return (repository) => {
    const kind = repository === 'code' ? 'code' : 'spec';
    const hit = known.get(kind);
    if (hit !== undefined) return hit;
    if (kind === 'code' && sourcesDir === null) return null;
    const root = toplevel(kind === 'code' ? path.resolve(cwd, sourcesDir as string) : cwd);
    if (root !== null) known.set(kind, root);
    return root;
  };
}

/**
 * M33 phase 3: map changed overlay paths back to the package dir name(s) under
 * `<cwd>/.claude4spec/plugins/`. A change anywhere inside `plugins/<pkg>/...`
 * (or to the dir itself) attributes to `<pkg>`.
 */
function affectedOverlayPackages(pluginsDir: string, changedPaths: string[]): string[] {
  const pkgs = new Set<string>();
  for (const p of changedPaths) {
    const rel = path.relative(pluginsDir, p);
    if (rel === '' || rel.startsWith('..') || path.isAbsolute(rel)) continue;
    const seg = rel.split(path.sep)[0];
    if (seg) pkgs.add(seg);
  }
  return [...pkgs];
}

export interface ProjectContextDeps {
  registry: WorkspaceRegistry;
  /** Process-immutable plugin catalog — consolidated per context. */
  pluginRegistry: PluginRegistry;
  /**
   * M33: base-layer (envelope + workspace/npm) loader records, for per-project
   * /_meta/plugins and the project's frontend manifest (read per request — a base
   * hot reload keeps the array current).
   */
  pluginRecords: PluginLoadRecord[];
  /**
   * M33 (2.1.22): the rest of the process's base frontend tier the project's
   * manifest announces — the resolved workspace package list, the servable
   * built-in envelopes and how a workspace package's root is found (the base
   * locator's `packageRoot`, 2.1.58). Required, resolver included: the same
   * object `startServer` hands the process-global asset route, so the manifest
   * never announces what that route cannot serve.
   */
  frontendBase: FrontendBaseTier;
  /**
   * Test seam: how a TRUSTED overlay package's entry is imported (default: a
   * dynamic `import()`). The trust gate itself is not bypassable through it —
   * an untrusted overlay is never imported at all.
   */
  overlayImporter?: PluginImporter;
  workspace: WorkspaceRecord;
  /** Stable, stored `ProjectRecord.id` — the DB slot / ws-room key. Never re-derived from cwd. */
  projectId: string;
  cwd: string;
  gateway: WsGateway;
  /** M40: the process-wide file-watch runtime. Mounts made here carry `scope: 'context:<id>'`. */
  watchRuntime: FileWatchRuntime;
  mode: 'dev' | 'prod';
  /**
   * 2.1.60 (M01 `dsh8ezbz`): `'none'` — the background build, which writes
   * nothing into the project directory except the missing directories of its
   * registry roots: a step that would write (a config migration, the migration
   * to text) throws {@link ProjectNeedsActivationError} before any boot work
   * starts, and the boot passes skip their write-backs (anchor injection, the
   * rewrite of an upgraded entity payload). `'allowed'` (default) — the build
   * that follows an activation. ASSUMPTION:dev-0003 — legacy plan/release rows
   * and unstamped entity files count as the migration to text; anchor injection
   * and the upgraded-payload rewrite are skipped, not «needs activation».
   */
  projectWrites?: 'allowed' | 'none';
  /**
   * 2.1.60 (M31 `m31ctx001`): the build queue's abort — the process shutdown
   * interrupts the build in progress. The build checks it between its awaited
   * steps (and stops the entity rebuild between slices); an aborted build
   * releases its partial resources in reverse acquisition order and rejects
   * with the signal's reason.
   */
  signal?: AbortSignal;
  /** M31: pinged when an agent turn finishes — context-cache idle-retry hook. */
  onTurnFinished?: () => void;
  /**
   * M31: a context-defining change (PATCH /config, a trust answer, an overlay
   * reload, a HEAD change) → cache.invalidate(projectId), which rebuilds the
   * context at once (2.1.60).
   * 2.1.16: `opts.reason` travels to this context's `project:disposed`.
   */
  onContextConfigChanged?: (opts?: ContextInvalidation) => void;
  /**
   * 2.1.9 (M52 `1v62dbhb`): the layer's implementor hands out ANOTHER project's
   * context on request (the M31 cache — built in the background, a request
   * waits for its build; its lifetime is the cache's). The `project-exposed` source asks for its provider's
   * context on every read and keeps no handle. Absent ⇒ no provider is readable
   * (attachments still list; their reads refuse as unreachable).
   */
  providerContext?: (projectId: string) => Promise<ProjectContext>;
  /**
   * 2.1.134 (M66 `vhzwphy5`, M31 `m31ctx001`): the READY context of a project
   * now, without waiting (`ProjectContextCache.getLive`), `null` while none is
   * ready. The workflow loop outlives the context its run started in, so its
   * write of the run file takes the record store of THIS project's current
   * context through it. Absent — hand-built rigs: the context's own store.
   */
  liveContext?: (projectId: string) => ProjectContext | null;
  /**
   * 2.1.193 (M66 `1o5r047d`, `0inanmbo`): the workspace's dispatch index of
   * workflow runs — the dispatcher of a run started by `dispatch-tools`, and
   * the delivery of its every `waiting` and end to that dispatcher. Absent —
   * hand-built rigs: no `dispatch-tools`, and a run notifies no one.
   */
  workflowDispatch?: WorkflowRunDispatch;
  /**
   * 2.2.43 (M66 `be15nmos`, `cghmo2ps`, `vzidc3ls`): the workspace's start
   * queue — its store, for the admission of a start at a busy repository and
   * the busy test, and the hand-over of the loop lock to the head of the
   * repository queue on every release (`WorkflowRunDequeue.handOver`). Absent —
   * hand-built rigs: nothing is queued and every release is plain. 2.2.43 (M66
   * `ewp8o2w6`): also the cancel of a live entry by `stop_workflow` in every
   * channel, and the read of a trace.
   */
  workflowQueue?: {
    store: WorkflowStartQueueStore & RunQueueReader & RunStopQueueStore & WorkflowRunQueueRowsStore & LoopLockQueueReader;
    handOverLock: (repoRoot: string, runId: string) => void;
  };
  /**
   * 2.1.64 (M55 `7bo43wak`): the process-level source of `run-tools` — the
   * runner hosts (the M54 supervisor's in-process read, with names), read per
   * call. 2.1.121 (M28 `dadc3w49`): `get_run` reads the repository's one
   * shadow list through this context's git service, so no per-project source;
   * `gitServiceOf` gives the git service of another built project of the
   * workspace, for the start commit of a Remote Run ordered for it (M55
   * `co15xdon` step 3), `null` when it is not built.
   * Absent ⇒ the context hands the turn no `run-tools` (hand-built rigs).
   */
  runs?: { hosts(): RunRemoteHost[]; gitServiceOf?(projectId: string): GitService | null };
  /**
   * 2.1.158 (M05 `lvstwefd`, L10 `m05l10001`): the process's store of the
   * workspace's own Anthropic API key (`agentCredential` of the registry
   * entry) — one for every project of the workspace; the turns of this context
   * read their key through it. Absent — hand-built rigs: a store over this
   * context's registry and workspace view.
   */
  agentCredentials?: WorkspaceAgentCredentialStore;
  /**
   * 2.1.121 (M28 `88mvpxhp`, `m28l13rt`): the registry roots (absolute dirs,
   * each with its kind) of the workspace's projects whose context is built —
   * the shadow list reads the release-flag roots of every project of its
   * repository, so every project of one repository sees the same list. Read
   * per call. Absent ⇒ this project's own roots only (hand-built rigs).
   */
  repoProjectRoots?: () => ReadonlyArray<{ dir: string; kind: RootKind }>;
  /**
   * 2.1.158 (M28 `bd8ffw6w`, `qq85qs6g`, `ux3u0yhz`): the git services of the
   * workspace's projects whose context is built — an operation of the GIT page
   * tells the room of every project of its repository (`git:status-changed`)
   * and refuses on a disk-mutating turn of any of them. Read per call.
   * Absent ⇒ this project alone (hand-built rigs).
   */
  repoGitServices?: () => readonly GitService[];
  /**
   * 2.1.121 (M17 `wh8x023p`, `g4rsukyw`): the release services of the
   * workspace's projects whose context is built — the projects a shadow
   * acceptance releases in besides this one, when the shadow changes their
   * release-flag roots. Read per call. Absent ⇒ the acceptance is this
   * project's alone (hand-built rigs).
   */
  repoReleaseServices?: () => readonly ReleaseService[];
  /**
   * 2.1.95 (M64 `nom564wa`, M31 `m31ctx001`): the workspace's project states —
   * the read of the workspace's project states (`readStates`: the queue order
   * kept, a failed build past its window put back at its end) — and the name
   * of a READY project, from its context, without waiting (`null` for any
   * other state). Read per request by the list of specification projects.
   * Absent ⇒ no state is known (every listed project reads as `building`) and
   * no name.
   */
  projectStates?: {
    states(): ReadonlyMap<string, ProjectBuildState>;
    readyName(projectId: string): string | null;
    /**
     * 2.1.121 (M64 `nom564wa`): the number of releases of a READY project, from
     * its context, without waiting (`null` for any other state, or a context
     * without releases) — the condition of the `no-releases` status.
     */
    readyReleaseCount?(projectId: string): number | null;
  };
  /**
   * 2.1.95 (M31 `bblc0pf2`, M64 `ygpbjnpf`): another project's context for one
   * call, without waiting (`ProjectContextCache.withReleasedContext`) — what the
   * code project's agent reads a declared spec project's briefs and release
   * delta through. Absent ⇒ no spec project's content is reachable (every read
   * of one answers its build state).
   */
  withReleasedContext?: <T>(
    projectId: string,
    call: (ctx: ProjectContext, signal: AbortSignal) => Promise<T>,
  ) => Promise<ReleasedCall<T>>;
  /**
   * 2.1.193 (M31 `bblc0pf2`, the work-dispatch variant of the admissibility
   * step): wait for the end of another project's build, without moving it in
   * the queue (`ProjectContextCache.awaitBuildEnd`). Absent ⇒ a dispatch to a
   * project in build answers `PROJECT_NOT_READY` with `building`.
   */
  awaitBuildEnd?: (projectId: string) => Promise<BuildEndOutcome>;
}

export interface ProjectContext {
  projectId: string;
  cwd: string;
  workspace: WorkspaceRecord;
  /**
   * 2.1.77 (M31 `ssn335r8`, `m31ctx001`; M57 `rdztxzb8`): the project's type
   * slug and its capability set — read from `config.json` and the type registry
   * at build time, fixed for the life of the context, never a reason to invalidate.
   */
  projectType: string;
  capabilities: ProjectCapabilities;
  /**
   * 2.1.77 (M44 `1j39ajh8`): the context-type registry of this project —
   * `chat`, `brief`, `patch`, `ask` with the capability `briefs`, `chat` and
   * `ask` without it (`contextTypesFor(capabilities)`).
   */
  contextTypes: readonly ChatContextType[];
  /** Per-context Express Router — dispatch middleware mounts it under /api/projects/:id. */
  router: Router;
  db: Db;
  pluginHost: ProjectPluginHost;
  /**
   * 2.1.20 (M33 L11) — this context's project-local overlay load records (empty
   * when untrusted or absent). 2.1.22: the project's own frontend manifest and
   * overlay asset route (on this context's router) admit only overlay plugins
   * whose backend is `loaded` here. Optional so hand-built test contexts need not
   * supply it.
   */
  overlayRecords?: readonly PluginLoadRecord[];
  /**
   * 2.1.17 (M33 L11) — the entity write door this context hands every plugin's
   * `MountContext.crud`: the generic CRUD verbs plus their rename fan-out and
   * `entity:changed` broadcast. Exposed so the plugin test harness gives a test
   * author the SAME door the plugin under test writes through, not a copy.
   */
  crud: CrudFacade;
  /** M13 dispatch bound to this context's host. */
  serialization: SerializationEngine;
  /** Per-project room emitter (all services broadcast through it). */
  ws: ProjectWsEmitter;
  /** M31: per-project agent-turn registries (chat/threads routers + cache guard). */
  activeAdapters: Map<string, ActiveAdapter>;
  pendingInputs: Map<string, PendingInput>;
  writingStyle: { slug: string; title: string } | null;
  /** True while any agent turn runs in this project (guards the dispose of a retired context). */
  hasInFlightTurn: () => boolean;
  /**
   * 0.2.13: everything the external MCP surface needs, for one profile.
   *
   * Exposed on the context rather than assembled by the caller because the
   * services it names (`planService`, `briefService`, the discovery core…) are
   * locals of `buildInner` and belong to THIS context's lifetime. The workspace
   * mount reaches a project through the cache and calls this; the project-bound
   * mount uses the same function through the per-context router.
   *
   * Calling it does not make the connection a turn: it hands back services, it
   * does not touch `hasInFlightTurn` or pin the context.
   */
  mcpSurfaceDeps: (profile: ChatContextType) => ExternalSurfaceDeps;
  /**
   * 2.1.9 (M52 `ybbal0vf`) — this project as a skill package, read NOW in this
   * context: the `skill.entry` page as content, the other pages of the base root
   * as subfiles, without frontmatter and anchor lines, expanded inline by the M19
   * core here. Called by a CONSUMER's `project-exposed` source; refuses when this
   * project is not exposed (any more). Writes nothing.
   */
  readExposedSkill: () => Promise<ExposedSkillPackage>;
  /**
   * 2.1.103 (M05 `nue74ncb`) — "open thread and run turn": founds (or takes) a
   * thread and runs one turn in it on the headless runtime, with no HTTP route
   * and no client. Called by a process running in the server (the brief
   * implementation loop, M65); the CLI never calls it. Optional so hand-built
   * test contexts need not supply it.
   */
  openThreadAndRunTurn?: (input: OpenThreadAndRunTurnInput) => Promise<OpenThreadAndRunTurnResult>;
  /**
   * 2.1.193 (M46 `4sbakmtp`, `tr4ndisp`) — the turn deps of this project: the
   * magazine and runtime a turn delegated INTO this project with
   * `runTransagent({ project })` runs on (the delegated thread lies here).
   * Optional so hand-built test contexts need not supply it.
   */
  agentTurnDeps?: AgentTurnDeps;
  /**
   * M05 (`7eom6hnt`) — the delivery of a dispatch message to a thread of this
   * project: starts a turn, queues, holds after the wake limit, or answers
   * `duplicate` / `thread-gone`. Called by the owners of dispatched objects
   * (through `deliverToDispatcher`, which answers `not-ready` for a project
   * without a ready context), with no HTTP route and no client. Optional so
   * hand-built test contexts need not supply it.
   */
  deliverDispatchMessage?: (input: DeliverDispatchInput) => DispatchDeliveryResult;
  /**
   * 2.1.17 (M33 L11) — resolves once the context's fire-and-forget boot work
   * (sidebar rebuild, section/todos/link indexers' initial passes, file-version
   * and frontmatter baselines) has finished, successfully or not. Never rejects.
   * The server does not wait on it; the plugin test harness does, so its
   * `cleanup()` never removes a directory a boot pass is still reading.
   */
  bootSettled: Promise<void>;
  /**
   * 2.1.121 (M28 `dadc3w49`, `qdgstq7n`): this context's git service — read by
   * the process-level shadow list route (`GET /api/git/shadows?repoRoot=`) and
   * by the other projects of the repository for their registry roots.
   * Optional so hand-built test contexts need not supply it.
   */
  gitService?: GitService;
  /**
   * 2.1.121 (M17 `wh8x023p`): this context's release service — read by the
   * shadow acceptance of another project of the repository, which releases in
   * this one too when the shadow changes its release-flag roots. Optional so
   * hand-built test contexts need not supply it.
   */
  releaseService?: ReleaseService;
  /**
   * 2.1.149 (M55 `7afo6tc0`, endpoint `post-api-workspace-runs-run-id-continue`):
   * the dependencies of `run_remote` over this context's repository — read by
   * the process-level continuation route of the workspace, which takes the
   * project of the continuation from the parent's `task`. Absent without the
   * process's run sources; optional so hand-built test contexts need not supply it.
   */
  runRemoteDeps?: RunRemoteDeps;
  /**
   * 2.1.110 (M56 `spu71m1a`, M40 `j37qjvvh` / `kmsqgpvd`): label ABSOLUTE
   * paths lying on THIS context instance's mounts (its registry roots) as
   * caused by the server, actor `agent`, so the late echo opens no "changed
   * externally" dialog. Paths off the mounts are ignored. 2.1.121: the shadow
   * acceptance labels its paths through the release service's runtime
   * (`setAcceptShadowRuntime`), on the same marker. Optional so hand-built test
   * contexts need not supply it.
   */
  markOrigin?: (absPaths: string[]) => void;
  /**
   * 2.1.134 (M66 `vhzwphy5`, M42 `544jcpq5`): the record store of a root of
   * the `workflow-runs` kind of THIS context, by root id — `undefined` once the
   * context is being disposed. A workflow run started in an earlier context of
   * the project writes its run file through the store of the current one.
   * Optional so hand-built test contexts need not supply it.
   */
  runFileStoreFor?: WorkflowRunFileStoreResolver;
  /**
   * 2.1.139 (endpoint `get-api-workflow-run-locks`): the workflow thread of a
   * run of THIS project by its run file path (its run pin), or `null` — read by
   * a sibling project of the repository for the run holding the loop lock.
   * Optional so hand-built test contexts need not supply it.
   */
  workflowThreadOf?: (runPath: string) => string | null;
  /**
   * 2.1.193 (M66 `vk0kul02`): THIS project's workflow runs as `dispatch-tools`
   * acts on them — start, resume, answer, stop, read — for a turn of this or
   * of another project of the workspace (`project`, the dispatch variant of
   * rule `project-addressing`), and the update of a run for its dispatcher.
   * Absent without a root of the `workflow-runs` kind or without a dispatch index.
   */
  workflowRunsAgentChannel?: WorkflowRunsAgentChannel;
  /**
   * 2.2.43 (M66 `4x1gaif3`, `vzidc3ls`): the context a head of the start
   * queue of THIS project starts in — the project of its run and the loop's
   * deps of a start here (the dequeue sets its own hand-over). Read by the
   * workspace's dequeue only from a READY context. Absent without a root of
   * the `workflow-runs` kind.
   */
  workflowDequeueContext?: () => WorkflowDequeueContext;
  /**
   * 2.1.161 (M66 `stke4n4t`, endpoint `get-api-workspace-workflow-runs`): where
   * the local runs of THIS project are read — its root of the `workflow-runs`
   * kind, its description reader and commit repositories, its thread store —
   * for the workspace's list of workflow runs. Absent without such a root.
   */
  workflowRunsSource?: LocalWorkflowRunsSource;
  /**
   * 2.1.95 (M64 `ygpbjnpf`): what a code project's agent reads of THIS project
   * over its released context — its briefs and its release delta; 2.1.118 also
   * its current state of pages and entities. Present only with `briefs`.
   */
  specProjectReads?: SpecProjectReadSource;
  /**
   * 2.1.167 (M31 `bblc0pf2`, M43 `r7tzdg5b`): the executor every read tool of
   * this project's turns shares for `project` — the admissibility step of
   * reading another project, then that project's context released for the one
   * call. `project` equal to this project is the same as none. Optional so
   * hand-built test contexts need not supply it.
   */
  crossProjectReader?: CrossProjectReader;
  /**
   * 2.1.167 (M13 `gpp6cy0t`): what the reads of another project's `entity-tools`
   * need of THIS project when it is the target of `project` — its plugin host
   * (its set of active types) and its discovery core (its entity projection).
   * Present only with `entities`.
   */
  entityReads?: EntityReadSide;
  /** 2.1.16: `opts.reason` (from the invalidation) rides on the room's `project:disposed`. */
  dispose: (opts?: ContextInvalidation) => Promise<void>;
}

/**
 * M31: builds one fully-wired project — DB, services, watchers, indexers and
 * the per-context router. Mechanical carve of the former startServer body;
 * handlers are byte-identical, only the mount prefixes lost their `/api`.
 * Await cost ≈ entityIndexer.indexAll() (<1s budget); section/todos/link
 * indexers stay fire-and-forget.
 */
/** Monotonic per-process counter making each ProjectContext's watch scope unique. */
let contextInstanceSeq = 0;
function nextContextInstance(): number {
  return ++contextInstanceSeq;
}

/** 2.1.60 (M01 `dsh8ezbz` step 8): the migrations to text, as a build error names them. */
const MIGRATION_DB_ONLY_ENTITIES = 'entities held only in the database';
const MIGRATION_RELEASES_WITHOUT_SLUG = 'releases without a slug';
const MIGRATION_RELEASES_WITHOUT_FILE = 'releases without a release file';
const MIGRATION_UNSTAMPED_ENTITIES = 'entity files without createdAt/updatedAt';

export async function buildProjectContext(deps: ProjectContextDeps): Promise<ProjectContext> {
  // Partial-build cleanup: resources acquired before a build failure (db
  // handle, watcher fds) are released in reverse order — a failed build is
  // cached as a 500 for THIS project only and must leak nothing.
  const cleanup: Array<() => unknown> = [];
  try {
    deps.signal?.throwIfAborted();
    return await buildInner(deps, cleanup);
  } catch (err) {
    for (const fn of cleanup.reverse()) {
      try {
        await fn();
      } catch {
        /* best-effort */
      }
    }
    throw err;
  }
}

async function buildInner(
  deps: ProjectContextDeps,
  cleanup: Array<() => unknown>,
): Promise<ProjectContext> {
  const { registry, workspace, projectId, cwd, gateway, mode } = deps;
  /** 2.1.60 (M01 `dsh8ezbz`): the background build — no write into the project directory. */
  const noProjectWrites = deps.projectWrites === 'none';
  const router = Router();
  const onContextConfigChanged = (opts?: ContextInvalidation): void => {
    deps.onContextConfigChanged?.(opts);
  };
  // M31: every former WsGateway consumer now broadcasts into this project's
  // room only — the emitter is signature-compatible (`broadcast(event)`).
  const ws = new ProjectWsEmitter(gateway, projectId);
  // M31: per-project agent-turn registries (was module-global in agent-turn.ts).
  const activeAdapters = new Map<string, ActiveAdapter>();
  const pendingInputs = new Map<string, PendingInput>();

  // M37 `m15disc1`: the registry scans no directory — its own source is `plugin`;
  // `project-rooted`, `project-exposed` and `host` register themselves below.
  const skillRegistry = SkillRegistry.load();
  // 0.2.8: config migrations belong to project ACTIVATION. The server's cache
  // runs the activation (`activateProject`) right before this build; the build
  // keeps its own idempotent pass so a context built by any other caller never
  // reads a shape that no longer loads. Writes only when something changed.
  // 0.2.101: finish or undo a rename interrupted between its two writes, before
  // anything reads `roots[]` (see `root-renames.ts`). Idempotent and a no-op
  // without a journal.
  // 2.1.60: the background build migrates nothing — a pending rewrite is the
  // activation's (M26 `hozcm4w5`), checked here before anything is acquired.
  // 2.1.77 (M31 `m31ctx001`, «Zestaw serwisów według typu»): the type from
  // `config.json`, checked against the registry and the copy in the project's
  // record — an unknown type or a mismatch fails the build with that cause
  // (`PROJECT_TYPE_UNKNOWN` / `PROJECT_TYPE_MISMATCH`). The capability set is
  // fixed for this context's life. 2.1.89: settled before the migrations — the
  // v4 one synthesizes `roots[]` only with `pages` (M61 `2zv0u219`).
  const projectRecord = registry.getProject(workspace, projectId);
  const projectTypeResolved = settleProjectType(
    cwd,
    undefined,
    projectRecord ? (projectRecord.projectType ?? null) : undefined,
  );
  const capabilities = projectTypeResolved.capabilities;
  const migrateV4 = { pages: capabilities.has(PAGES) };
  if (noProjectWrites) {
    if (readRenameJournal(cwd) !== null || configMigrationPending(cwd, migrateV4)) {
      throw new ProjectNeedsActivationError(['config-migration']);
    }
  } else {
    recoverPendingRootRename(cwd);
    migrateConfigToV4(cwd, migrateV4);
    // 2.1.117 (M26 `hozcm4w5`): the step `4 → 5` (`implementation.checks` → `commands`).
    migrateConfigToV5(cwd);
    // 2.2.8 (M77 `m5rt1n64`): the step `5 → 6` (`code.specProjects`, `skill.uses`
    // → `access`), before the file is validated by the read below.
    migrateConfigToV6(cwd, v6MigrationInput(projectId, () => registry.getWorkspace(workspace.name)?.projects ?? []));
  }
  const bootConfig = readConfig(cwd);
  // 0.1.96: page roots come from config.roots[] — the file and the defaults
  // alone (2.1.58: no start flag names a root's directory). 2.1.89 (M61
  // `9uti5l4s`): none without `pages` — the loader's default base root never
  // reaches the registry of a Codebase project.
  // 2.1.169 (M02 `l13model0`): every `roots[]` entry the type admits, each of
  // the kind its own `kind` field names (`pages`, `sources`) — the registry's
  // configuration source. `effectiveRoots` are its `pages` roots: the page
  // spaces discovery, the prompt and the page consumers address.
  const userRoots: Root[] = userRootsFor(bootConfig.roots, capabilities);
  const effectiveRoots: Root[] = userRoots.filter((root) => root.kind === PAGES_KIND);
  {
    const violation = multiRootViolation(userRoots, capabilities);
    if (violation) throw new Error(violation);
  }
  // 2.1.8: the ROOT REGISTRY — the user roots above (kind `pages`) plus the five
  // system roots registered in code (plans, briefs, patches, entities, releases),
  // each at its fixed `.claude4spec/<kind>`. No directory is read from a config key.
  // 2.1.89 (M62 `m62ctxreg`, rev-0001): the capability-gated system roots
  // (`sources` with `code-root`) join the registry only with the project's
  // capability set — without it a Codebase project has no `sources` root and no
  // `code-tools` factory below.
  registerCoreReactions();
  const rootRegistry = new RootRegistry(userRoots, { capabilities });
  // 2.1.9 (M52 `1v62dbhb`): the `project-rooted` skill source — per context
  // instance, over the root of kind `skills`, registered before anything reads
  // the registry (the writing-style check at start included: a project-rooted
  // style ranks first in its chain).
  const projectRootedSkills = registerProjectRootedSkills(skillRegistry, rootRegistry, cwd);
  // 2.1.9 (M52 `ybbal0vf`, `1v62dbhb`): the `project-exposed` source — 2.2.8:
  // this project's connections (`access` entries whose `skills:read` passes the
  // access evaluation, keyed by the provider's id) resolved live against the
  // projects of the workspace exposed as a skill. It keeps no provider context:
  // it asks the M31 cache (`deps.providerContext`) for one on every read.
  const workspaceProjects = () => registry.getWorkspace(workspace.name)?.projects ?? [];
  // 2.1.167 (M31 `bblc0pf2`): capabilities of another project from its record's type copy, never its context.
  // Built here, before the tool servers, because `reference-tools` (M19, M39) reads `project` through it.
  const crossProjectReader = createCrossProjectReader({
    currentProjectId: projectId,
    currentCapabilities: capabilities,
    // 2.2.8 (M31 `bblc0pf2`, M77 `v11xnvt3`): step 1 is one access evaluation — the
    // type's modes toward others (level 1) and the relation read anew per call (level 2).
    currentOthers: projectTypeResolved.entry.capabilities.others,
    readAccess: () => readConfig(cwd).access,
    workspaceProjects,
    capabilitiesOfCopy: (copy) => hostProjectTypeRegistry().capabilitiesOfCopy(copy),
    ...(deps.withReleasedContext ? { withReleasedContext: deps.withReleasedContext } : {}),
    // 2.1.193 (M31 `bblc0pf2`, M43 `cvxpoeqm`): the dispatch variant waits for the target's build.
    ...(deps.awaitBuildEnd ? { awaitBuildEnd: deps.awaitBuildEnd } : {}),
  });
  const readOwnSkillConfig = () => {
    try {
      return normalizeSkillConfig(readConfig(cwd));
    } catch {
      return normalizeSkillConfig({});
    }
  };
  // The relation as committed (M52 `ybbal0vf`): an entry appended by a commit
  // works from the next query, without confirmation or API call.
  const readOwnAccess = () => {
    try {
      return readConfig(cwd).access;
    } catch {
      return undefined;
    }
  };
  const exposedSkillAccess = workspaceExposedSkillAccess({
    consumerId: projectId,
    readOwnAccess,
    others: projectTypeResolved.entry.capabilities.others,
    readWorkspaceProjects: () => workspaceProjects(),
    readProvider: async (providerId) => {
      if (!deps.providerContext) throw new Error('no provider context is reachable from this process');
      const provider = await deps.providerContext(providerId);
      return provider.readExposedSkill();
    },
  });
  skillRegistry.registerSource(new ProjectExposedSkillSource(projectId, exposedSkillAccess));
  // 2.2.20 (brief §1.1, M02 `l13model0`): a `code` kind whose subject the
  // project lacks has no registry entry, so `system(kind)` would throw. The
  // stores built over these dirs regardless of the subject (the entity store,
  // the patch write deps) take the registry's root when it is present and the
  // kind's FIXED address otherwise — the dir is the same either way; what the
  // absent kind lacks is the registry entry, its mount and its reactions.
  // `releases` is a subject of every type (`inEveryType`), so its root is
  // always present.
  const codeKindDir = (kind: SystemRootKind): string =>
    rootRegistry.byKind(kind)[0]?.dir ?? codeKindAddress(kind).dir;
  const patchesRootDir = codeKindDir('patches');
  const entitiesRootDir = codeKindDir('entities');
  const releasesRootDir = rootRegistry.system('releases').dir;

  // D4: namespace overlap between a user root and any other registry root (or
  // `.claude4spec/plugins`) aborts the build — mirrors the PATCH /api/config guard.
  {
    const { errors } = validateRootDirs(userRoots, capabilities);
    if (errors.length > 0) throw new Error(errors[0]);
  }
  // M33 phase 2: project-local plugin overlay, behind the machine-local
  // `trustProjectPlugins` gate (see `loadOverlayLayer`). The trust prompt surfaces
  // on the client when `localPluginsPresent && trust === undefined`.
  const trust = registry.getProjectTrust(workspace, projectId);
  const overlayLayer = await loadOverlayLayer(cwd, trust, deps.overlayImporter);
  deps.signal?.throwIfAborted();
  const { localPluginsPresent, overlayResult } = overlayLayer;
  const overlay: ProjectPluginOverlay | undefined = overlayResult?.overlay;
  const overlayRecords: PluginLoadRecord[] = overlayLayer.records;

  // 2.1.122 (M37 `zscui1qz`, `fgehgc8h`): the `host` source and its entries are
  // brought by the modules of the processes the skills serve; M65 has no host
  // package any more (no `brief-implementation` skill), so the one entry is
  // M21's. 2.1.121 (M21 `r3fozhs4`): the `brief-authoring` package — the one
  // brief methodology, the binding skill of the `brief` row — registered by
  // M21, so only where M21 exists (capability `briefs`); pushed once, at the
  // context's start.
  if (capabilities.has(BRIEFS)) registerBriefAuthoringSkill(skillRegistry);

  // 2.1.77 (M13 L19 `pmm7cm4c`, M31 m31ctx001): without the capability
  // `entities` the set of active types is EMPTY without reading the key — no
  // type of the effective pool is active, whatever `config.entities` says.
  // Non-entity envelope contributions (commands, subagents, skills, writing
  // styles) are not part of a type and stay (`m13plset`).
  const hasEntities = capabilities.has(ENTITIES);
  // 2.1.77 (M21 `msujcqhu`): M21 exists only with the capability `briefs`.
  // 2.1.121 (M23 `iifnvhtu`): M23 requires `pages`, not `briefs`; 2.2.20: its `/patches`
  // route and the loop's `create-patch` follow the subject `patches` (`hasPatches`).
  const hasBriefs = capabilities.has(BRIEFS);
  // 2.1.89 (L19 `Moduł wymaga`, M02 `6h6zkenb`): the modules requiring `pages`
  // are mounted only when the project has it; read once, at build.
  const mounted = (module: string) => moduleMounted(capabilities, module);
  const hasPages = capabilities.has(PAGES);
  // 2.2.20 (M23 `m23mcp01`, `yp20j51v`): the `patches` root, the `/patches` route and
  // the loop's `create-patch` exist only with the subject `patches` (which requires `pages`).
  const hasPatches = capabilities.has(PATCHES_SUBJECT);
  const contextTypes = contextTypesFor(capabilities);
  // 2.2.26 (M13 `yhb005so` step 2, `m13pool0`, `m13actv0`): pool → offer →
  // active per plugin. The host reads the project's plugin blacklist and the
  // values of the keys the type's activation filter reads off the config
  // itself, and empties the active types of a type without `entities`.
  // The base package records are built once: the host reads the axis-B status
  // of a blacklisted plugin name outside the pool off them (`m13actv0`), and
  // `GET /_meta/plugins` reports the same list.
  const basePackages = buildBasePluginPackages(deps.pluginRegistry, deps.pluginRecords);
  const pluginHost: ProjectPluginHost = deps.pluginRegistry.consolidate(
    { ...bootConfig },
    projectTypeResolved.entry,
    overlay,
    // 2.2.26 (M13 `m13actv0`): the overlay's refused records name their
    // packages by directory id only; the names their `package.json` declares
    // (read as data, no code runs) let a blacklisted overlay plugin named
    // before consent be reported `untrusted`.
    {
      base: basePackages,
      overlay: overlayRecords,
      overlayDeclaredNames: untrustedOverlayDeclaredNames(cwd, overlayRecords),
    },
  );
  // 2.1.12 (M31 L10): the context's MCP servers live exactly as long as this
  // context instance — released by `dispose`, and by the partial-build cleanup
  // (reverse acquisition order) when the build fails after this point.
  cleanup.push(() => pluginHost.clearMcpFactories());
  // M15 phase 2 / M37 (+ 2.1.9 M33 → M37): plugin skills — and the slugs of
  // envelopes that did not load — into this project's SkillRegistry. Overlay
  // skills only on the trusted path (see `fanPluginSkills`). 2.2.26 (M13
  // `m13plset`, `f4sm0v9h`): after the host is consolidated, because the host
  // decides which entries enter — skills of the active plugins only, writing
  // styles of the offer — before anything reads the registry (the style check
  // at start below).
  fanPluginSkills(skillRegistry, deps.pluginRegistry, overlayResult, pluginHost);
  // 2.1.41 (M13) — the overlay's ref warnings (the base pool's were logged at
  // bootstrap), judged against base ∪ overlay.
  logRefRegistrationWarnings(overlayRefWarnings(pluginHost.listAvailable(), overlayRecords));
  // 2.2.26 (M13 `m13actv0`): a blacklisted plugin name outside the pool is
  // logged with its axis-B status (`unknown` when the workspace does not know it).
  const { plugins: pluginPart } = pluginHost.partition();
  console.log(
    `[plugin-host] active: [${pluginPart.active.join(', ') || '∅'}]` +
      (pluginPart.disabled.length ? `, disabled: [${pluginPart.disabled.join(', ')}]` : '') +
      (pluginPart.filtered.length
        ? `, filtered: [${pluginPart.filtered.map((f) => `${f.name} (${f.reason})`).join(', ')}]`
        : '') +
      (pluginPart.unknown.length
        ? `, unknown: [${pluginPart.unknown.map((u) => `${u.name} (${u.status})`).join(', ')}]`
        : ''),
  );
  // 2.1.9 (M01 `7yzu5k8u`): an unresolvable writing style STOPS the start, and
  // the message tells the cause apart — a slug outside the selectable styles
  // (typo / nonexistent / a contextual skill) versus a slug known to an envelope
  // that did not load (missing carrier). ASSUMPTION:dev-0401 — this replaces the
  // earlier soft-fail (warn + treat as unset), see the deviation.
  // 2.1.89 (M15 `ponc12lm`): without the module (no `pages`) the key is not the
  // project's — no style is in force, so the start check has nothing to refuse.
  const initialWritingStyle = mounted('M15') ? bootConfig.writingStyle : null;
  let styleVerdict = checkWritingStyleAtStart(skillRegistry, initialWritingStyle);
  // 2.2.26 (M13 `m13actv0`, M15 `m15edg001`): a selected style whose carrier the
  // project lists in its plugin blacklist does not stop the start — the style left
  // the catalogue with its plugin; the project starts with a warning and its
  // turns get no `<binding_skill/>` (the resolver finds no such style). Any
  // other unresolvable slug keeps the hard stop.
  if (!styleVerdict.ok && initialWritingStyle !== null) {
    const carrier = disabledStyleCarrier(initialWritingStyle, deps.pluginRegistry, overlayResult, pluginHost);
    if (carrier !== null) {
      styleVerdict = {
        ok: true,
        warning:
          `config.json: writingStyle "${initialWritingStyle}" is contributed by plugin "${carrier}", ` +
          `which ${DISABLED_PLUGINS_KEY} switches off in this project. The project starts without a writing style.`,
      };
    }
  }
  if (!styleVerdict.ok) throw new Error(styleVerdict.message);
  // 2.1.9: a style of an attached project whose provider is unreachable starts
  // with a warning and is treated as absent (no `<binding_skill/>`); 2.2.26: so
  // does a style whose carrier is on the plugin blacklist.
  if (styleVerdict.warning) console.warn(`[skill] ${styleVerdict.warning}`);
  // 0.1.51: fail fast on a hand-edited language value outside SUPPORTED_LANGUAGES so
  // a bogus display name never reaches the system prompt. PATCH /config enforces
  // the same membership at runtime.
  if (bootConfig.language !== null && !isSupportedLanguage(bootConfig.language)) {
    console.warn(
      `config.json: language "${bootConfig.language}" not supported. Available: ${SUPPORTED_LANGUAGES.join(', ')}`,
    );
  }
  const initialConvLang = bootConfig.agent?.conversationalLanguage ?? null;
  if (initialConvLang !== null && !isSupportedLanguage(initialConvLang)) {
    console.warn(
      `config.json: agent.conversationalLanguage "${initialConvLang}" not supported. Available: ${SUPPORTED_LANGUAGES.join(', ')}`,
    );
  }
  const skillResolver = new SkillResolver(skillRegistry, cwd, contextTypes);

  // 2.1.58 (M31 `vzkw903j`, M41 `yffftxih`): M31 names the slot — in THIS
  // registry's slots directory (the plugin test harness builds contexts over a
  // throwaway registry home) — and checks its continuity before the database
  // opens: a hand-edited `cwd` re-points the marker of a registry workspace's
  // slot; in a workspace with a home a slot recorded for another directory is
  // quarantined and the project starts on an empty one. M41 opens `db.sqlite`
  // in the directory it is handed.
  const dbSlotDir = registry.prepareSlot(workspace, projectId, cwd);
  // M05 (`woc2expg`): the slot's identity reaches the migration that writes
  // `<workspace>/<project>/<threadId>` markers onto the old delegations.
  const db: Db = openDb(dbSlotDir, { workspace: workspace.name, project: projectId });
  cleanup.push(() => db.close());
  // 2.1.158 (M05 `lvstwefd`): the user's own Anthropic API key is the workspace's
  // `agentCredential` record — one store per process, shared by every project of
  // the workspace; the slot database's `agent_credential` table is no longer read
  // for turns.
  const agentCredentialService =
    deps.agentCredentials ?? new WorkspaceAgentCredentialStore(registry, workspace, workspace.agentCredential);
  // 2.1.158 (M05 `mq4qiekq`, M31 `m31boot01`): migration D of the per-project
  // hook — adopt the slot database's transitional `agent_credential` row into the
  // workspace entry. After migration A (the database move, run by the
  // activation before this build) and in the background build too: it writes
  // only the registry entry and the slot database, never the project directory.
  // A failure leaves the row for the next build and does not fail this one.
  try {
    const adopted = adoptProjectAgentCredential(db.handle, agentCredentialService);
    if (adopted !== 'none') console.log(`[agent-credential] project ${projectId}: project API key ${adopted}`);
  } catch (err) {
    console.warn(`[agent-credential] project ${projectId}: adoption of the project API key failed:`, (err as Error).message);
  }

  // ── M40 phase A: MOUNTS ────────────────────────────────────────────────────
  // Mount → bind is a contract per source, not a preference: binding a reaction
  // to an unmounted source throws. The root-registry build hook (M02 as the L13
  // implementor) mounts every registry root's source here and binds its
  // reactions further down, after the services exist; M33's `plugins:overlay`
  // follows it.
  // Scope is this context: dispose unmounts exactly these, and leaves
  // `scope: 'process'` mounts (the base plugin pool) alone.
  // Scope is per CONTEXT INSTANCE, not per project. A retired-but-not-yet-disposed
  // context (one with an in-flight turn) still owns its mounts, so keying on the
  // projectId alone made the replacement collide with it on `mountSource` — the
  // rebuild threw, and its cleanup then unmounted the LIVE context's watchers.
  // The instance suffix is stripped when routing WS, so the room is still the project.
  const watchScope: WatchScope = `context:${projectId}#${nextContextInstance()}`;
  const w = deps.watchRuntime.scoped(watchScope);
  cleanup.push(() => w.dispose());

  // ── 2.1.8: the root-registry loop (M02 is its implementor) ─────────────────
  // ONE loop over every registry root — user roots and system roots alike
  // (`root-registry-runtime.ts`): the kind's acceptance requirements (a
  // violation stops the build), the dir + its source mount, a `MarkdownFileStore`
  // primitive for every kind whose file map has a markdown entry, and the
  // `PagesService` FACADE over it (tree, static html, editor) for every kind whose
  // `sidebar` is not `hidden` (2.1.9 — "roots with a facade"; `rootById` below
  // holds exactly them, so the page routes and page-tools address only them).
  // Reactions are bound further down (`bindRegistryReactions`), once the
  // services exist: mount → bind is a contract per source.
  const {
    rootRuntimes,
    artifactMounts,
    sourceByRootId,
    storeByRootId,
    writerByRootId,
    serializerByRootId,
    namespaceByRootId,
    byteStoreByRootId,
    runFileStoreByRootId,
  } = await mountRegistryRoots({ cwd, registry: rootRegistry, userRoots, w });
  deps.signal?.throwIfAborted();
  const rootById = new Map(rootRuntimes.map((rt) => [rt.root.id, rt]));
  // The BASE root's runtime backs the many single-root consumers that still take
  // one PagesService/FileSerializer (release restore, entity reference-tools,
  // current-page fetch, etc.). Selected by the `builtin` flag, never by id.
  // 2.1.89 (M61 `9uti5l4s`): a project without `pages` has no user root, so no
  // base root either — every consumer below takes `null` as «no pages».
  const baseRoot = effectiveRoots.length > 0 ? builtinRoot(effectiveRoots) : null;
  const pagesRuntime = baseRoot ? rootById.get(baseRoot.id)! : null;
  const pages = pagesRuntime?.pages ?? null;
  const pagesWriter = pagesRuntime?.writer ?? null;
  const pageSerializer = pagesRuntime?.serializer ?? new FileSerializer(null);
  // 2.2.20 (brief §1.1, §1.7): the loop mounts — and builds a `MarkdownFileStore`
  // for — only the artifact roots PRESENT in the registry. The services of an
  // absent kind get their detached file side further down
  // (`artifactServiceSide`), once `pageVersions` exists.
  const presentPlansMount = artifactMounts.get('plan');
  const plansRootPresent = presentPlansMount !== undefined;
  // 0.1.127: one-time boot cutover of legacy SQLite plan rows to
  // the `plans` root (`.claude4spec/plans/*.md`) — must run before the initial-sync IIFE below (~line
  // 962) so its file_version capture picks up these files, and before
  // PlanService is constructed since it reads exclusively through plansMount now.
  // 2.1.60: legacy plan ROWS would be written as files into the project — the
  // background build leaves that migration to text to the activation. (An
  // empty legacy table is dropped in the slot alone.)
  // 2.2.20: only into a `plans` root present in the registry — a project
  // without the subject gets no `.claude4spec/plans` written by the migration.
  if (plansRootPresent && noProjectWrites && legacyPlanRowsPending(db.handle)) {
    throw new ProjectNeedsActivationError(['text-migration']);
  }
  if (presentPlansMount) {
    await backfillPlansToFilesystem({
      db: db.handle,
      plansPages: presentPlansMount.store,
      backupDb: () => backupDbBeforeMigration(dbSlotDir),
    });
  }
  deps.signal?.throwIfAborted();

  const tagsService = new TagsService(db.handle);
  tagsService.setHost(pluginHost);
  const versionService = new VersionService(db.handle);
  const rawReader = new RawEntityReader(db.handle, pluginHost);
  // 2.0.0: give the host the index too, so `entityExists` can answer for a type
  // that declares its data and registers no service.
  pluginHost.setRawReader(rawReader);
  // M17: wire snapshot capture deps. After this, every entity service
  // mutation captures a deterministic snapshot via host.snapshot(...).
  versionService.configureSnapshot(rawReader, pluginHost);
  // M24 `o65ffoym`, `vzzlu2qz` (2.1.142): remote-account identity is the
  // process's, not the context's — its routes stand under
  // `/api/workspace/remote-account`, mounted once by the server, not here.
  // `activeAdapters` (wyzej w tym pliku) jest jedynym zrodlem prawdy dla trzech rzeczy:
  // istnienia bufora replay, kodu odpowiedzi live-join (200 vs 404) i pola `isLive` na DTO.
  // M05 (`jipknzy0`): `awaitingInput` of a list row — a `pendingInputs` entry
  // registered for the request of the thread's live turn (`PendingInput` carries
  // the request id, not the thread id). No live turn ⇒ no pending question.
  const isThreadAwaitingInput = (threadId: string): boolean => {
    const requestId = activeAdapters.get(threadId)?.requestId;
    if (requestId === undefined) return false;
    for (const pending of pendingInputs.values()) {
      if (pending.requestIdsForRequest === requestId) return true;
    }
    return false;
  };
  const chatService = new ChatService(
    db.handle,
    (threadId) => activeAdapters.has(threadId),
    isThreadAwaitingInput,
  );
  // M05 (`h0bp59vl`), M49 (`7xmafzkd`): `thread:changed` of a top-level thread
  // (created / updated / deleted) goes to this project's room.
  chatService.setThreadAnnouncer((threadId, change) => ws.broadcast({ kind: 'thread:changed', threadId, change }));
  // M05 (`zyaxeyh8`), M49 (`7xmafzkd`): the attention rule — a grace timer per
  // settled top-level thread, kept in this context's memory, then one
  // `thread:attention` (scope `każdy pokój`) for a thread standing on a person.
  const threadAttention = new ThreadAttention({
    db: db.handle,
    projectId,
    projectName: () => readPeerConfigSummary(cwd).name ?? projectId,
    isThreadLive: (threadId) => activeAdapters.has(threadId),
    isThreadAwaitingInput,
    emit: (event) => ws.broadcast(event),
  });
  chatService.setSettleScheduler((threadId) => threadAttention.schedule(threadId));
  cleanup.push(() => threadAttention.dispose());
  // Orphan cleanup: rowsy chat_message.status='streaming' pozostale po crashu poprzedniego
  // procesu (SIGKILL/OOM) — brak aktywnego adaptera po starcie, flipujemy wszystkie na 'complete'.
  chatService.finalizeAllStreamingRows();
  // 0.2.50: same reasoning one table over. A background task whose process died
  // with the previous server will never send `background_task_completed`, so
  // without this sweep its row would render as still-running forever.
  chatService.finalizeAllRunningBackgroundTasks();
  // 0.2.109: and one more table over — a delegation cut by the restart never
  // gets `subagent_completed`.
  chatService.finalizeAllRunningSubagentTasks();

  // M33 phase 3: the project-local plugin overlay (axis B — pool composition).
  // The trust gate blocks the MOUNT, not just the subscription: without consent
  // the source does not exist at all, so an untrusted repo can never reload
  // project-committed plugin code. (Contrast the section indexer, which a root's
  // KIND selects — that decides only whether the reaction is bound on an
  // always-mounted source, never whether the source exists.) The source itself is
  // mounted further down, after the root-registry build hook (M31: L13 first, then M33).
  const overlayMounted = trust === true;
  const overlayVersionByPkg = new Map(
    overlayRecords.filter((r) => r.manifestVersion).map((r) => [r.package, r.manifestVersion!]),
  );
  const entityStore = new EntityStore(cwd, entitiesRootDir, boundSuppress(w, ENTITIES_SOURCE), rawReader, pluginHost);
  // 2.1.8: the `entities` source is mounted by the root-registry loop above
  // (after its mkdir); the store only reads and writes inside it.
  entityStore.records = new RecordStore({
    registrar: w,
    source: ENTITIES_SOURCE,
    dir: entityStore.root,
    adapter: jsonAdapter as unknown as RecordFormatAdapter<SnapshotData>,
  });
  // M34/L11: wire version-restore deps now that entityStore exists.
  versionService.configureRestore(entityStore, tagsService);
  /**
   * M29 entity store boot inputs — is there text, and does the database hold
   * entities the text lacks? Read by the entity boot below.
   */
  const readEntityBootCounts = () => ({
    fileEntityCount: entityStore.listAll().length,
    hasTagsFile: entityStore.readTags().length > 0,
    dbEntityCount: rawReader
      .listTypes()
      .filter((t) => pluginHost.getEntity(t))
      .reduce((n, t) => n + rawReader.listSlugs(t).length, 0),
  });
  /**
   * 2.1.60 (M01 `dsh8ezbz` step 8): the background build stops at «needs
   * activation» on any migration to text — BEFORE any boot work starts, so the
   * partial build releases nothing still running. Read once here and handed to
   * the entity boot below. An unreadable store is left to that boot, which
   * fails the same way before it would write.
   */
  const tryEntityBootCounts = (): ReturnType<typeof readEntityBootCounts> | undefined => {
    try {
      return readEntityBootCounts();
    } catch {
      return undefined;
    }
  };
  /**
   * W13-11 (criterion 13.3-08, M29 `m29edge1`) — the context build touches the
   * files of ACTIVE types only. A type switched off keeps its files byte for
   * byte (the rebuild does not read them, the timestamp backfill does not
   * rewrite them); the build that reactivates it stamps and indexes them.
   */
  const isActiveEntityType = (type: string): boolean => pluginHost.getEntity(type) != null;
  const releasesWithoutSlugPending = (): boolean =>
    db.handle.prepare(`SELECT 1 FROM spec_release WHERE slug IS NULL LIMIT 1`).get() !== undefined;
  // 0.1.118: the on-disk release-identity store. Constructed here (it touches
  // nothing on disk) because the pending-migration check below reads it; its
  // record store and indexer are wired with the rest of the releases triad.
  const releaseFileStore = new ReleaseFileStore(cwd, releasesRootDir, boundSuppress(w, RELEASES_SOURCE));
  /**
   * W13-14 (brief §13.4, M17 `m17reldisk`): a `spec_release` row that has a
   * slug but no `<slug>.json` in the `releases` root — the release backfill
   * writes its file, so it is a write into the project still due. A slug the
   * store refuses as a path is left to the backfill, which reports it failed.
   */
  const releasesWithoutFilePending = (): boolean => {
    const slugs = db.handle
      .prepare(`SELECT slug FROM spec_release WHERE slug IS NOT NULL`)
      .all() as Array<{ slug: string }>;
    return slugs.some(({ slug }) => {
      try {
        return !releaseFileStore.exists(slug);
      } catch {
        return false;
      }
    });
  };
  /**
   * The migrations to text still due in this project — each one a write into
   * the project directory: entities held only in the database (the DB→text
   * export), legacy releases without a slug and releases whose file is
   * missing (their files), entity files
   * without timestamps (the 0.2.4 backfill). Legacy plan rows are checked at
   * their own cutover above. Empty when none is due.
   */
  const pendingTextMigrations = (counts: ReturnType<typeof readEntityBootCounts> | undefined): string[] => {
    const pending: string[] = [];
    const { fileEntityCount = 0, hasTagsFile = false, dbEntityCount = 0 } = counts ?? {};
    if (capabilities.has(ENTITIES) && fileEntityCount === 0 && !hasTagsFile && dbEntityCount > 0) {
      pending.push(MIGRATION_DB_ONLY_ENTITIES);
    }
    if (releasesWithoutSlugPending()) pending.push(MIGRATION_RELEASES_WITHOUT_SLUG);
    if (releasesWithoutFilePending()) pending.push(MIGRATION_RELEASES_WITHOUT_FILE);
    if (capabilities.has(ENTITIES) && entityTimestampsPending(entityStore, isActiveEntityType)) pending.push(MIGRATION_UNSTAMPED_ENTITIES);
    return pending;
  };
  let entityBootCounts: ReturnType<typeof readEntityBootCounts> | undefined;
  /**
   * 2.1.60 (carried U3 rev-0001): the migrations to text the build with writes
   * left incomplete — read off the outcome of its own write steps below, never
   * by walking the store again.
   */
  const incompleteMigrations: string[] = [];
  /** The DB→text export has started and not finished. */
  let exportingToText = false;
  /** The timestamp backfill ran (to its end or to its own error). */
  let timestampBackfillRan = false;
  if (noProjectWrites) {
    entityBootCounts = tryEntityBootCounts();
    if (pendingTextMigrations(entityBootCounts).length > 0) {
      throw new ProjectNeedsActivationError(['text-migration']);
    }
  }
  /**
   * 0.2.77 — where projection freshness is kept for this project.
   *
   * Constructed before every projection owner, because each of them either marks
   * it (a failed recompute) or is driven by it (the manual rebuild button), and
   * the discovery core's read gate reads it on every gated call.
   */
  // 2.1.77 (M26 `e6k3f793`): no entity projection row without `entities`.
  const projectionStatus = new ProjectionStatusRegistry(ws, { entities: hasEntities });
  /**
   * 0.2.77 — the live half of the marking, from M40's report to the owner's decision.
   *
   * The runtime hands over a REACTION id and the artifact its chain was handling.
   * This map turns the first into a projection, and each owner's own rule turns
   * the second into a scope. That split is the whole contract: M40 knows which
   * subscriber failed, the owner knows what its failure costs.
   *
   * `m06-anchor-injection` is absent on purpose — it is a `write-back`, an
   * INCIDENTAL phase that is never retried and never marks anything. Only
   * `projection`-phase reactions reach this listener at all.
   *
   * Wired HERE, next to the registry, and not further down with the rebuild
   * entry points: mounts are live from `mountSource` and the boot rebuilds below
   * take minutes on a large project. A reaction that failed inside that window
   * with nobody listening would be broadcast to clients and dropped on the
   * server — the exact gap this release exists to close.
   */
  const PROJECTION_FOR_REACTION: Record<string, ProjectionId> = {
    'm06-section-indexer': PROJECTION_IDS.sections,
    'm14-link-indexer': PROJECTION_IDS.pageLinks,
    'm29-entity-indexer': PROJECTION_IDS.entities,
    'm29-release-cache': PROJECTION_IDS.releases,
    'm02-frontmatter-indexer': PROJECTION_IDS.frontmatter,
    'm08-todos-indexer': PROJECTION_IDS.todos,
  };
  /**
   * The scope each owner asks for, in its OWN key vocabulary — which is what the
   * read gate later matches against:
   *
   *  - the release cache does not divide into artifacts at all (list and detail
   *    are one thing), so it can only ever be global — `undefined` here;
   *  - the entity index keys on the entity TYPE, which is what every read gates
   *    on: a file path would never match a `listEntities({ type })`. `tags.json`
   *    parses to no type and so marks globally — it belongs to every type at once;
   *  - everything else keys on `rootId:path`, and `rootIdFromSource` is the one
   *    place that knows how a source name carries its root — artifact mounts
   *    included, which spell theirs `artifacts:brief`, not `pages:brief`.
   */
  const projectionScopeFor = (
    projection: ProjectionId,
    source: string,
    relPath: string,
  ): string | undefined => {
    if (projection === PROJECTION_IDS.releases) return undefined;
    if (projection === PROJECTION_IDS.entities) return entityStore.parseRelPath(relPath)?.type;
    const rootId = rootIdFromSource(source);
    return rootId ? `${rootId}:${relPath}` : undefined;
  };
  w.onProjectionStale(({ subscription, source, relPath }) => {
    const projection = PROJECTION_FOR_REACTION[subscription];
    if (!projection) return;
    projectionStatus.markStale(projection, projectionScopeFor(projection, source, relPath));
  });
  /**
   * And the way back. A marking retired only by the Settings button would
   * outlive its cause: a file briefly locked by another process fails a reaction
   * twice, the next save succeeds, the index is correct again — and the page
   * would still refuse reads until a human noticed. The reaction that fixed it
   * is the one thing that knows it is fixed, so it is what clears it.
   *
   * Only the artifact's own marking is retired; a GLOBAL marking survives, since
   * one page recomputing says nothing about the rest of the projection.
   */
  w.onProjectionFresh(({ subscription, source, relPath }) => {
    const projection = PROJECTION_FOR_REACTION[subscription];
    if (!projection) return;
    const scope = projectionScopeFor(projection, source, relPath);
    if (scope === undefined) return;
    projectionStatus.markFresh(projection, scope);
  });

  const entityIndexer = new EntityIndexerService(
    db.handle,
    entityStore,
    boundSuppress(w, ENTITIES_SOURCE),
    ws,
    pluginHost,
    tagsService,
    rawReader,
    projectionStatus,
  );
  // 2.1.60: a rebuild between its read slices ends without a commit once the
  // context is released — before the db handle closes (reverse order).
  cleanup.push(() => entityIndexer.dispose());
  // 2.1.60 (M31 `m31ctx001`): the shutdown stops the boot rebuild between its
  // slices too — the build then throws at its next checkpoint (`interrupted`).
  deps.signal?.addEventListener('abort', () => entityIndexer.dispose(), { once: true });
  // 0.1.118: sibling triad for the on-disk release-identity store — mirrors
  // the entities triad above exactly (its own registry root, atomic file store,
  // upsert-by-slug indexer keeping spec_release.id stable — see
  // ReleaseIndexerService's header comment for why it must NOT delete-all).
  releaseFileStore.records = new RecordStore({
    registrar: w,
    source: RELEASES_SOURCE,
    dir: releaseFileStore.root,
    adapter: jsonAdapter as unknown as RecordFormatAdapter<ReleaseFileData>,
  });
  // 2.1.8: mounted by the root-registry loop above, like `entities`.
  const releaseIndexer = new ReleaseIndexerService(db.handle, releaseFileStore, boundSuppress(w, RELEASES_SOURCE));
  // 2.1.8: per-behaviour root maps, gated on the root's KIND — the reactions it
  // selects and the flags it carries — never on an id or a per-root property.
  const storesOf = (roots: readonly RegistryRoot[]): Map<string, MarkdownFileStore> =>
    new Map(roots.filter((r) => storeByRootId.has(r.id)).map((r) => [r.id, storeByRootId.get(r.id)!]));
  const sectionIndexedRoots = new Map<string, SectionIndexRoot>(
    [...(mounted('M06') ? storesOf(rootRegistry.selecting('m06-section-indexer')) : new Map<string, MarkdownFileStore>())].map(([id, svc]) => [id, { pages: svc }]),
  );
  // `references = yes`: the markdown entries of these roots are the reference graph.
  const referenceValidatedServices = storesOf(rootRegistry.withFlag('references'));
  const referenceValidatedWriters = new Map(
    [...referenceValidatedServices.keys()].map((id) => [id, writerByRootId.get(id)!]),
  );
  // 2.1.89 (L19 `Moduł wymaga`): a module without its capabilities indexes no root.
  const todosRoots = mounted('M08') ? storesOf(rootRegistry.selecting('m08-todos-indexer')) : new Map<string, MarkdownFileStore>();
  const linkRoots = mounted('M14') ? storesOf(rootRegistry.selecting('m14-link-indexer')) : new Map<string, MarkdownFileStore>();

  const referencesService = new ReferencesService(referenceValidatedServices, referenceValidatedWriters);
  const sectionsService = new SectionsService(db.handle);
  // SectionsService rewrites `<section_ref/>` anchors across every section-indexed
  // root, so it needs each root's write handle as well as its PagesService.
  sectionsService.setWriteDeps(
    new Map(
      [...sectionIndexedRoots.keys()].map((rootId) => [
        rootId,
        { pages: rootById.get(rootId)!.pages, watcher: rootById.get(rootId)!.writer },
      ]),
    ),
  );

  const sectionIndexer = new SectionIndexerService(db.handle, sectionIndexedRoots, ws, pluginHost, { entities: hasEntities });
  const todosIndexer = new TodosIndexerService(todosRoots, ws);
  // 2.1.8: the link index covers every root selecting `m14-link-indexer` (today
  // every `pages` root) and resolves `@path.md` across all of them — source root,
  // then the builtin root, then `roots[]` order.
  const pagesLinkIndexer = new PagesLinkIndexerService(linkRoots, ws, projectionStatus, {
    ...(baseRoot ? { builtinRootId: baseRoot.id } : {}),
    rootDirs: new Map(rootRegistry.pages().map((r) => [r.id, r.dir])),
  });
  // M17: page versioning — shared instance; per-root serializer + rootId passed per recordVersion.
  /**
   * 0.2.101 — the identifier chain of a page space, read from the rename
   * registry once per context build. Every `file_version` read goes through it,
   * so a renamed space's history stays one timeline. Artifact markers
   * (`brief`/`patch`/`plan`) and never-renamed roots resolve to themselves.
   */
  const renameTransitions = readRootRenames(cwd).transitions;
  const resolveRootIdChain = (rootId: string): string[] => rootIdChain(renameTransitions, rootId);
  // 2.1.102 (M02 `m02l13001`): the version write takes a file's axis from the
  // whole file-map entry the root registry resolves for it.
  const pageVersions = new FileVersionService(db.handle, pageSerializer, resolveRootIdChain, (rootId, relPath) =>
    rootRegistry.fileMapEntry(rootId, relPath),
  );
  // M02: in-memory frontmatter indexer over every root selecting it (pages,
  // plans, briefs, patches).
  const frontmatterRoots = storesOf(rootRegistry.selecting('m02-frontmatter-indexer'));
  // rootId -> the domain WS event its frontmatter changes announce.
  const artifactChangedEvents = new Map(
    [...artifactMounts.values()].map((m) => [m.rootId, ARTIFACT_CHANGED_EVENT[m.kind]] as const),
  );
  const pagesFrontmatterIndexer = new PagesFrontmatterIndexer(frontmatterRoots, ws, artifactChangedEvents);
  // 2.1.9 (M02 `m02l13001`): the sidebar's accordion arrays — `hidden` /
  // `accordion` straight from the kind's declaration, a reducer root through the
  // `m02-sidebar-reducer` reaction bound below; served by `GET /sidebar-accordions`.
  const sidebarAccordions = new SidebarAccordionsService({
    cwd,
    registry: rootRegistry,
    ws,
    projectKey: projectId,
    frontmatterOf: (rootId, relPath) => pagesFrontmatterIndexer.getFrontmatter(rootId, relPath),
  });

  /**
   * Host API 2.0.0 — build the entity projection BEFORE anything mounts, reads
   * or upserts, and before `entityIndexer.indexAll()` further down.
   *
   * Over every AVAILABLE module, not just the active ones. The schema is a
   * function of what is INSTALLED, not of what is enabled: a deactivated type
   * keeps its (empty) table, which is what stops `GET /entities/counts` from
   * 500-ing the whole sidebar over one missing table. That property used to be
   * maintained by a two-pass migration loop in `mountBackend`; it is now one
   * idempotent call whose input is the same declaration the rest of the host
   * reads.
   */
  const projection = applyProjection(db.handle, pluginHost.listAvailable());
  if (projection.created.length || projection.alteredColumns.length) {
    console.log(
      `[projection] created ${projection.created.join(', ') || '—'}` +
        (projection.alteredColumns.length ? `; added ${projection.alteredColumns.join(', ')}` : ''),
    );
  }

  /**
   * 2.0.0 (A.8) — the declarative write door, built BEFORE `mountBackend` so a
   * plugin's own route can use the same one `/api/{type}s` does.
   *
   * Every ingredient already exists by here; only `discovery` (constructed
   * further down for the generated router's READ path) does not, and the write
   * functions never touch it. The generated-router deps below extend this object
   * rather than rebuild it, so the two cannot drift apart.
   */
  const crudDeps = {
    host: pluginHost,
    reader: rawReader,
    tags: tagsService,
    store: entityStore,
    references: referencesService,
    projection: { db: db.handle, store: entityStore, versions: versionService },
  };

  /**
   * The three write verbs, bound to `crudDeps` — and doing everything the
   * generated router does around them, which is the whole claim `CrudFacade`
   * makes ("the SAME write door `/api/{type}s` goes through").
   *
   * The first cut was three bare `generic*` calls, and that claim was false in
   * two ways. `propagateRename` was missing, so a plugin renaming an entity
   * through the facade moved the row and the file while leaving every
   * `<inline_mention/>` and every `ref`-flagged field pointing at the old slug —
   * the exact fan-out `PATCH /api/{type}s/:slug` performs. And the
   * `entity:changed` broadcast was missing, so no open client saw the write.
   *
   * Async because `propagateRename` is: a plugin awaiting a write it has to
   * await is the correct contract, and fire-and-forget here would reintroduce
   * the same silence one layer down.
   */
  const crudFacade: CrudFacade = {
    create: async (type, input, actor) => {
      const result = genericCreate(crudDeps, type, input, actor);
      ws.broadcast({ kind: 'entity:changed', entityType: type, slug: result.slug, action: 'create' });
      return result;
    },
    update: async (type, slug, input, actor) => {
      const result = genericUpdate(crudDeps, type, slug, input, actor);
      await propagateRename(crudDeps, type, slug, result.slug);
      ws.broadcast({ kind: 'entity:changed', entityType: type, slug: result.slug, action: 'update' });
      return result;
    },
    delete: async (type, slug, actor) => {
      const result = genericDelete(crudDeps, type, slug, actor);
      ws.broadcast({ kind: 'entity:changed', entityType: type, slug, action: 'delete' });
      return result;
    },
    writeCollectionWindow: async (type, slug, field, entries, actor) => {
      const result = genericWriteCollectionWindow(crudDeps, type, slug, field, entries, actor);
      ws.broadcast({ kind: 'entity:changed', entityType: type, slug, action: 'update' });
      return result;
    },
    mutateCollectionAxis: async (type, slug, field, axisKey, op, at, actor) => {
      const result = genericMutateCollectionAxis(crudDeps, type, slug, field, axisKey, op, at, actor);
      ws.broadcast({ kind: 'entity:changed', entityType: type, slug, action: 'update' });
      return result;
    },
  };

  // Mount all active backend modules — each plugin constructs its own domain
  // helper, mounts its router, registers its MCP server, and registers that
  // helper via the supplied MountContext. Inactive plugins are skipped
  // (config.entities).
  /**
   * Assigned right after `createDiscoveryCore` below. The core is built OVER the
   * plugin registry, and mounting is what fills the registry — so the mount
   * cannot be handed a finished core, only a way to reach one later.
   */
  let discoveryCore: DiscoveryCore | null = null;

  /**
   * The core, or a refusal naming why it is not there yet. Shared by the
   * `discovery()` thunk and by the six bound read operations below, so both
   * report the same thing when a plugin reaches for a read during mount.
   */
  const requireDiscoveryCore = (): DiscoveryCore => {
    if (!discoveryCore) {
      throw new Error('discovery core requested during mount — it does not exist until mounting finishes');
    }
    return discoveryCore;
  };

  pluginHost.mountBackend({
    app: router,
    reader: rawReader,
    crud: crudFacade,
    host: pluginHost,
    discovery: requireDiscoveryCore,
    /**
     * 0.2.79 — the M39 read operations a plugin may use to read entities of
     * a type that is not its own. Project-scoped by construction: this function
     * has already resolved the project, so the core they close over is this
     * project's. Resolved lazily, at call time — mounting runs before the core
     * exists.
     */
    getEntities: (input) => requireDiscoveryCore().getEntities(input),
    listEntities: (input) => requireDiscoveryCore().listEntities(input),
    searchEntities: (input) => requireDiscoveryCore().searchEntities(input),
    describeTypes: (input) => requireDiscoveryCore().describeTypes(input),
    resolveIdentity: (input) => requireDiscoveryCore().resolveIdentity(input),
    /**
     * The sixth: what FOLLOWS a `contentFields` descriptor. Same lazy shape and
     * same reason as the five — a record answers a content-bearing field with a
     * descriptor, and an envelope auditing another type's entities needs the
     * value the descriptor points at.
     */
    getFieldContent: (input) => requireDiscoveryCore().getFieldContent(input),
    /**
     * 0.2.79 — the resolved scope of one adapter turn, for an envelope that runs
     * an LLM turn of its own. Both halves (paths + tool groups) come back
     * together and are resolved PER CALL, so a config edit hot-reloads for the
     * envelope exactly as it does for the chat turn. `roots` is fixed at mount,
     * matching the chat turn's own boot-time `deps.roots`.
     */
    agentScope: (opts) =>
      resolveAgentTurnScope({ cwd, roots: effectiveRoots, capabilities, planMode: opts?.planMode }),
    cwd,
    roots: effectiveRoots,
    ws,
    tagsService,
    versionService,
    referencesService,
    entityStore,
    registerMcpServer: (name, server) => pluginHost.registerMcpServer(name, server),
    registerEntityService: (type, service) => pluginHost.registerEntityService(type, service),
    registerRenameListener: (fn) => pluginHost.registerRenameListener(fn),
  });

  /**
   * 2.0.0 (A.8) — rename propagation, registered from the declaration rather
   * than from each type's synthesized `mount`. One listener per module whose
   * schema carries a `ref` flag, over every registered module — including ones
   * that write `mount` by hand, which previously needed a composed closure to
   * get the same behaviour. Runs after `mountBackend` so a module's own listener
   * (if it registered one) still sees the event first.
   */
  registerRefRewriteListeners(pluginHost, db.handle, entityStore);

  // Cross-cutting MCP server — owned by the host, not a plugin (M13).
  // 2.1.57 (M13 `mbladez6` 3b, M44 `317cwhlj`): it enters the turn through the
  // POOL, registered here exactly like a plugin's server (a duplicate name is
  // refused with PLUGIN_TOOL_CONFLICT); the turn handler takes it from the pool
  // rather than appending it on its own. Same for `release-tools` below.
  // Registered as a factory: a fresh instance is built per `adapter.execute()` so
  // neither concurrent turns nor successive queries of one turn share an MCP
  // transport. See `registerMcpServer` in plugin-host/types.ts for why the unit is
  // the query rather than the turn.
  // 2.1.89 (M13 `pmm7cm4c`): `reference-tools` and `release-tools` are in the
  // pool only with `pages` — their operations belong to M19 and M17.
  if (hasPages) pluginHost.registerMcpServer('reference-tools', () =>
    createReferenceToolsServer({
      pluginHost,
      tagsService,
      referencesService,
      discovery,
      ws,
      entityStore,
      entities: hasEntities,
      // 2.1.167 (M43 `r7tzdg5b`): `project` on the read tools; 2.2.8 (M77 `n9aokqj2`): a turn
      // keeps it only where presence evaluation declares it (`gateServerByCells`).
      crossProjectReader,
    }),
  );

  /**
   * 0.2.13 item 28 — the page write path, owned by the host like reference-tools.
   *
   * Registered HERE rather than wired into the two channels by hand, and that is
   * the whole trick: `buildMcpServers()` is what both `routes/agent-turn.ts` and
   * `mcp/surface.ts` already read, so one registration reaches the internal turn
   * and the external MCP mount with no edit to either. The gating then falls out
   * of machinery that already exists — all four operations declare
   * `dzialanie: 'write'` (class `write`), so `gateServer` withholds them from `ask` and drops this
   * server once it is left empty, while `brief`'s release-only plugin pool never
   * offers it at all.
   *
   * `rootById` is captured rather than re-derived: the same map the REST router
   * resolves through, so a root reachable from one channel is reachable from the
   * other by construction.
   */
  const sectionWriteDeps: SectionWriteDeps = {
    sections: sectionsService,
    projectionStatus,
    resolveRoot: (rootId) => {
      const rt = rootById.get(rootId);
      return rt ? { pages: rt.pages, writer: rt.writer, versions: pageVersions } : undefined;
    },
    /**
     * 0.2.17 — the anchor-loss guard's one dependency.
     *
     * `discovery` is declared BELOW this object, and that is safe rather than
     * lucky: the closure is only ever called during a page write, long after the
     * const is initialised. Hoisting the core above here to avoid the shape of
     * the problem would reorder a block whose current order carries its own
     * reasons.
     *
     * `findReferencesAll` rather than one `findReferences` page: the core
     * paginates, and a guard that read only the first page would let a write
     * through for having too many referents to fit.
     */
    findSectionReferents: async (anchor) =>
      (await findReferencesAll(discovery, { target: 'section', anchor })).map((hit) => ({
        page: hit.pagePath,
        ...(hit.anchor !== undefined ? { anchor: hit.anchor } : {}),
      })),
    /**
     * 0.2.78 — `move_page`'s link propagation, wired once for both channels.
     *
     * `renameSync` landed in 0.2.77 with nothing calling it: the move primitive
     * existed, the rewrite existed, and no channel joined them. This is that
     * join, and it deliberately sits on the object BOTH the REST router and
     * `page-tools` are built from — a move over HTTP and a move from an agent
     * turn rewrite citations through the same indexer or the parity claim in
     * the catalog is false.
     *
     * Its own fail-closed guard (`assertFresh` on the page-links projection)
     * fires before the first rewrite, so a stale link index aborts the
     * propagation instead of rewriting from a list it cannot trust.
     */
    // 2.1.8: admitted only on a root whose kind bound `m14-rename-sync`.
    propagateRename: async (rootId, from, to, actor) => {
      const source = sourceByRootId.get(rootId);
      if (!source || !reactionBinder.isBound('m14-rename-sync', source)) return [];
      return pagesLinkIndexer.renameSync(rootId, from, to, actor);
    },
  };
  // 2.1.89: `page-tools` is M02's page write path plus M06's `update_sections` —
  // the server exists only with `pages`, like `reference-tools`.
  if (hasPages) pluginHost.registerMcpServer('page-tools', () =>
    createPageToolsServer({
      ...sectionWriteDeps,
      rootIds: () => [...rootById.keys()],
    }, projectId),
  );

  // M13: generic write-side CRUD server for every active entity type — the
  // single `entity-tools` server replacing the per-type CRUD servers. Owned by
  // the host (like reference-tools/release-tools), not a plugin: registered
  // exactly once per ProjectContext. Hoisted here (rather than at its prior
  // construction site near the return statement) so both this registration and
  // the final `serialization:` field below share one SerializationEngine.
  const serializationEngine = new SerializationEngine(pluginHost);
  /**
   * M39: one discovery core per project context, shared by every in-process
   * tool server. The built-in chat agent reaching the spec through the same
   * operations the CLI and the external MCP server use is the whole point —
   * the asymmetry where the internal agent read the filesystem while external
   * agents got bounded operations was a fourth, undocumented transport.
   */
  const discovery = createDiscoveryCore({
    reader: rawReader,
    db: db.handle,
    host: pluginHost,
    serialization: serializationEngine,
    roots: effectiveRoots,
    referenceRoots: rootRegistry.referenceOnly(),
    projectDir: cwd,
    packageVersion: readPackageVersion(),
    projectionStatus,
    sections: sectionsService,
    entities: hasEntities,
    // 2.1.118 (M19 rule 17): the store's register of payload-upgrade refusals.
    upgradeRefusals: entityIndexer,
  });
  discoveryCore = discovery;
  /**
   * 0.2.13 (tier C) — the same core over a re-pointed root list, for `?pages=` (2.1.8: only the builtin root's `dir` changes).
   *
   * The CLI used to build this itself: `--pages <dir>` was applied while
   * `src/bin/c4s/context.ts` assembled its own discovery core. With execution
   * moved into the server process the override has to be applied where the roots
   * are assembled, which is here.
   *
   * Cheap enough to do per request. `createDiscoveryCore` is a factory over
   * pieces that already exist — the reader, the db handle, the plugin host, the
   * serialization engine are all shared with the project's own core; only the
   * root list differs. Nothing is loaded, migrated or indexed by this call.
   */
  const discoveryForRoots = (pagesOverride: string): DiscoveryCore => {
    const { roots: overriddenRoots, unindexedRootIds } = applyPagesOverride(effectiveRoots, pagesOverride, cwd);
    return createDiscoveryCore({
      reader: rawReader,
      db: db.handle,
      host: pluginHost,
      serialization: serializationEngine,
      roots: overriddenRoots,
      referenceRoots: rootRegistry.referenceOnly(),
      unindexedRootIds,
      projectDir: cwd,
      packageVersion: readPackageVersion(),
      // Re-pointing the base root does not narrow the fail-closed rule.
      projectionStatus,
      sections: sectionsService,
      entities: hasEntities,
      upgradeRefusals: entityIndexer,
    });
  };
  // M13 `pmm7cm4c`: without `entities` the generic `entity-tools` server is not
  // registered, so the turn's factory pool has neither it nor `${type}-tools`.
  if (hasEntities) pluginHost.registerMcpServer('entity-tools', () =>
    createEntityToolsServer({
      host: pluginHost,
      reader: rawReader,
      discovery,
      db: db.handle,
      ws,
      referencesService,
      // 2.0.0 (item 28): the generic write door for a type with no service.
      tagsService,
      entityStore,
      versionService,
      // 2.1.167 (M13 `gpp6cy0t`, `pmm7cm4c`): `project` on the six reads; 2.2.8 (M77 `n9aokqj2`):
      // a turn keeps it only where presence evaluation declares it (`gateServerByCells`).
      crossProjectReader,
    }),
  );

  // M17: ReleaseService + cross-cutting `release-tools` MCP. Like
  // reference-tools, owned by the host (not a plugin) — release semantics
  // are dual-track (entities + pages), neither side is a plugin owner.
  // 0.1.96: the `pages` roots drive releases/diffs; the release-flag roots drive the git pathspecs
  // (`setReleaseFlagRootDirs`). 2.1.8: git STAGING is every registry root plus config.json, and repo
  // detection probes the roots of kind `pages` (`GitService(pagesKindRootDirs)`).
  // 2.1.8: every `pages` root takes part — no user root is left out, whatever
  // a legacy `releasable` once said. M02 m02l13001: consumers that must see PAGES only (the `assignToRelease`
  // filter, the `file_version` path filter) iterate
  // the roots of KIND `pages`, not the `release` flag — entities are released
  // too, and these lists do not cover them. Only the git pathspecs read the flag.
  const releasePageRoots = rootRegistry.pages();
  const pagesKindRootIds = releasePageRoots.map((r) => r.id);
  const pagesKindRootDirs = releasePageRoots.map((r) => rootDirAbs(cwd, r));
  const releaseFlagRootDirs = rootRegistry.withFlag('release').map((r) => rootDirAbs(cwd, r));
  const releaseService = new ReleaseService(
    db.handle,
    pluginHost,
    versionService,
    pageVersions,
    pageSerializer,
    rawReader,
    tagsService,
    pages,
    (rootId) => rootById.get(rootId)?.writer ?? null,
    cwd,
    pagesKindRootIds,
    pagesKindRootDirs,
    renameTransitions,
  );
  // M29: release restore must persist restored entities' files.
  releaseService.setEntityStore(entityStore);
  // 2.1.77 (M17 `tutwwt5x`, M56 `heqel0ut`): the entity axis of releases follows the capability.
  releaseService.setEntitiesCapability(hasEntities);
  // 2.2.20 (M01 `dklcl4nf`, M56 L13 `n8q4uesw`): the system roots present in
  // this project's registry make its share of the shadow comparison's set R —
  // the fixed dir of a `code` kind whose subject the project lacks is outside
  // every root (`ACCEPT_OUTSIDE_PROJECTS`). `workflow` reaches the comparison
  // through the release-flag file roots (`setFileRoots`), so it is not passed twice.
  releaseService.setSystemRoots(
    rootRegistry
      .codeRoots()
      .filter((root) => root.kind !== 'workflow')
      .map((root) => ({ id: root.id, kind: root.kind, dir: rootDirAbs(cwd, root) })),
  );
  // 0.1.118: release create/update writes the on-disk identity file.
  releaseService.setReleaseStore(releaseFileStore);
  // M17 m17reldiff: the git-anchored diff's pathspecs = release-flag roots + `releases`.
  releaseService.setReleaseFlagRootDirs(releaseFlagRootDirs);
  // 2.1.121 (M17 `9vwvitnu`, `87eua06x`): the roots of the delta's `files`
  // dimension — release-flag roots whose kind is neither `pages` nor
  // `entities` (by flag and kind, never by id), each with its namespace, so
  // the kind's exclusions (`.claude4spec`, `node_modules`, `.gitignore`) hold
  // inside it as the registry states them.
  releaseService.setFileRoots(
    rootRegistry
      .withFlag('release')
      .filter((r) => r.kind !== PAGES_KIND && r.kind !== 'entities')
      .map((r) => ({
        rootId: r.id,
        dir: rootDirAbs(cwd, r),
        excludes: (relPath: string) => namespaceByRootId.get(r.id)?.namespace.excludes(relPath) ?? false,
      })),
  );
  // M28 Git Sync — best-effort mirroring of release create/push into the user's
  // git repo. `detect()` probes the roots of kind `pages` for a worktree; the
  // staging set (2.1.121, M28 `svbcdiz8`) is every registry root of THIS project
  // whose kind carries `zapis` or `release` (page roots, system roots, the code
  // root), with its kind's exclusions, + config.json. Reads config per-action.
  // 0.1.123: `checkout()` hard-blocks while a turn is live, so it shares the
  // same `activeAdapters` predicate as `ProjectContext.hasInFlightTurn` below.
  // 2.1.10 (M49 7xmafzkd): `git:status-changed` goes to this project's room.
  // 2.1.10 (M40 j37qjvvh): a HEAD change made from the app (checkout, sync)
  // labels the paths it rewrites as caused by the server on THIS context
  // instance's mounts (the registry roots), before HEAD moves.
  const headChangeMounts = rootRegistry
    .list()
    .flatMap((root) => {
      const source = sourceByRootId.get(root.id);
      return source ? [{ source, dir: rootDirAbs(cwd, root), rootId: root.id }] : [];
    });
  // 2.2.8 (M28 `mm4bidri`, `9k88kd4v`): the `sources` and `workflow` branches
  // of `detect()` are readings of the project's subjects — with the subject
  // `sources`, `detect()` also probes the roots of kind `sources`; with the
  // subject `workflow`, the root of kind `workflow` (a Workflow project has no
  // `pages`). 2.1.111 (M28): every gate of the service is a detected
  // repository, with or without `pages`.
  const gitService = new GitService(
    cwd,
    pagesKindRootDirs,
    () => activeAdapters.size > 0,
    ws,
    headChangeOriginMarker(w, () => headChangeMounts),
    {
      sourceRootDirs: capabilities.has(SOURCES_SUBJECT)
        ? rootRegistry.byKind('sources').map((root) => rootDirAbs(cwd, root))
        : [],
      workflowRootDirs: capabilities.has(WORKFLOW_SUBJECT)
        ? rootRegistry.byKind('workflow').map((root) => rootDirAbs(cwd, root))
        : [],
      // 2.2.20 (M28 `jzw2t6pc`, M01 `dklcl4nf`): the system roots present in
      // this project's registry — the staging set never reaches the fixed dir
      // of a `code` kind whose subject the project lacks. `workflow` comes
      // through `workflowRootDirs` above, so it is not passed twice.
      systemRoots: rootRegistry
        .codeRoots()
        .filter((root) => root.kind !== 'workflow')
        .map((root) => ({ dir: rootDirAbs(cwd, root), kind: root.kind })),
      hasPages,
    },
  );
  // 0.1.118: needed for the git-anchored getReleaseDiff branch.
  releaseService.setGitService(gitService);
  // 2.1.64 (M17 nemiv2qh): the workspace home gates the exemption of the own
  // Run's record directory (`<home>/.claude4spec/runs/<runId>/`) — re-read per call.
  releaseService.setWorkspaceHome(() => (registry.getWorkspace(workspace.name) ?? workspace).home ?? null);
  // 2.1.110 (M28 dadc3w49 → M56): the shadow list admits a plan/prompt Run shadow of this project by
  // the plan files the acceptance admits — the rule and the plans roots are the comparison's.
  gitService.setShadowPlanAdmission((shadow, rootPath) => releaseService.shadowListAdmitsByPlans(shadow, rootPath));
  // 2.1.121 (M28 `88mvpxhp`): the shadow list's pathspecs are the release-flag roots of every project of the repository.
  if (deps.repoProjectRoots) {
    const repoProjectRoots = deps.repoProjectRoots;
    gitService.setRepoProjectRoots(() => repoProjectRoots());
  }
  // 2.1.158 (M28 `bd8ffw6w`): the git services of every built project — the GIT page's room fan-out and turn guard.
  if (deps.repoGitServices) {
    const repoGitServices = deps.repoGitServices;
    gitService.setRepoPeers(() => repoGitServices());
  }
  // 2.1.121 (M17 `wh8x023p`): the release services of the workspace's built projects —
  // an acceptance releases in each project whose release-flag roots the shadow changes.
  if (deps.repoReleaseServices) {
    const repoReleaseServices = deps.repoReleaseServices;
    releaseService.setRepoReleaseServices(() => repoReleaseServices());
  }
  // 2.1.100 (M56 → M31): the workspace's projects — where a shadow's entry `plan` may lie.
  releaseService.setWorkspaceProjects(() =>
    listProjects(registry.getWorkspace(workspace.name) ?? workspace).projects.map((p) => p.id),
  );
  // 2.1.121 (M56 `jssreefn`, `aae2vgem`): the project's id as one project of the repository
  // in a shadow comparison and acceptance (its group, its release).
  releaseService.setProjectId(projectId);
  // 2.1.106 (M56 pxj5amp1 → M31 t97gncju): the workspace's project records — the project whose
  // directory holds a previewed file outside the specification (its name from config.json, else its id).
  // 2.1.110 (M56 vtilrlp4): with the record's type — the candidates of the set E of a Run
  // shadow's plans. 2.1.111: no `git.enabled` qualifier — a project enters E when its plans
  // root lies in the Run's repository, which the shadow comparison checks itself.
  releaseService.setWorkspaceProjectDirs(() => {
    const ws = registry.getWorkspace(workspace.name) ?? workspace;
    const names = new Map(listProjects(ws).projects.map((p) => [p.id, p.name]));
    return ws.projects.map((p) => ({
      id: p.id,
      name: names.get(p.id) ?? p.id,
      dir: p.cwd,
      ...(p.projectType ? { projectType: p.projectType } : {}),
    }));
  });
  // 2.2.20 (M28 `88mvpxhp`, M31 `bblc0pf2`): another project's subjects from its record's type
  // copy, read from the project type registry — its `plans` root in the shadow list's plan
  // admission follows them; no context of that project is built.
  releaseService.setCapabilitiesOfCopy((copy) => hostProjectTypeRegistry().capabilitiesOfCopy(copy));
  // 2.1.47 (M17 aae2vgem / mghvzn0w, M40 c38qf5p5): the shadow acceptance's
  // file-watch side, on THIS context's mounts (the registry roots) — the
  // operation suppression of the merged paths, their chain run in-band as the
  // agent's write (`changed_by = 'agent'`), and the `file_version` keys of a
  // path for the rollback's clean-up. No context rebuild follows an acceptance.
  releaseService.setAcceptShadowRuntime({
    suppressOperation: (absPaths) => w.suppressOperation(absPaths),
    runChain: async (absPath, event) => {
      for (const { source, relPath } of mountRelPaths([absPath], headChangeMounts)) {
        const result = await w.runChain(source, relPath, event, 'server', 'agent');
        if (result.staleProjections.length > 0) {
          throw new Error(`the reaction chain of ${relPath} failed (${result.staleProjections.join(', ')})`);
        }
      }
    },
    pageKeys: (absPath) =>
      headChangeMounts.flatMap((mount) =>
        mountRelPaths([absPath], [mount]).map(({ relPath }) => ({ rootId: mount.rootId, relPath })),
      ),
    // 2.1.121 (M56 `spu71m1a`, M40 `j37qjvvh` / `kmsqgpvd`): the shadow paths of
    // THIS project are labelled with the server's origin on this context
    // instance in the same step as their suppression — whichever project of the
    // repository runs the acceptance — so the late echo opens no dialog.
    markOrigin: (absPaths) => headChangeOriginMarker(w, () => headChangeMounts, 'agent')([...absPaths]),
  });
  // 2.1.121 (M56 `aae2vgem`): a release this project got from a shadow acceptance
  // run for its repository is announced in this project's room.
  releaseService.setReleaseAnnouncer((release) =>
    ws.broadcast({ kind: 'release:created', releaseId: release.id, name: release.name }),
  );
  // 2.1.121 (M17 `tutwwt5x`): the release operations exist in every project type, Codebase included.
  pluginHost.registerMcpServer('release-tools', () =>
    createReleaseToolsServer({ releaseService, gitService, ws, roots: () => rootRegistry.pages() }),
  );

  // 2.2.20 (M02 `m02multidir`, M36 `m36wire01`, brief §1.7): the artifact
  // services' file side. A kind present in the registry: its mounted store and
  // the shared `FileVersionService`. An absent kind (no subject): a detached
  // store in nothing — not in `artifactMounts`, capture, the initial sync, the
  // frontmatter indexer or the reactions — and a version port refusing every
  // call, so no `file_version` row ever lands under its root id. The services
  // themselves are still built: their routes and tools are gated by
  // `artifactKindsInProject`.
  const briefsSide = artifactServiceSide(cwd, 'brief', artifactMounts, pageVersions);
  const patchesSide = artifactServiceSide(cwd, 'patch', artifactMounts, pageVersions);
  const plansSide = artifactServiceSide(cwd, 'plan', artifactMounts, pageVersions);
  const briefsMount = briefsSide.mount;
  const patchesMount = patchesSide.mount;
  const plansMount = plansSide.mount;

  // M21: BriefService — top-level (nie plugin), wzorzec analogiczny do
  // PlanService. Mountowany router /briefs poniżej.
  const briefService = new BriefService({
    briefsPages: briefsMount.store,
    briefsWatcher: briefsMount.writer,
    briefsRecords: briefsMount.store.records,
    briefsSerializer: briefsMount.serializer,
    pageVersions: briefsSide.pageVersions,
    chatService,
    // 2.1.121 (M21 `m21srvct`): an `origin` is validated against the attached
    // specification (M64) before the file is allocated. The M64 reads are built
    // further down; the validator reads them at call time.
    originValidator: (origin) => {
      if (!specProjectReads) {
        // 2.2.8 (M77 `3wkpfj2n`): a project without the M64 reads has no
        // `releases:read` toward any specification.
        throw accessDenied({
          level: 1,
          cell: 'releases:read',
          target: origin.spec,
          hint: 'a brief with an origin is created in a Codebase project connected to the specification on its #spec-projects card',
        });
      }
      return validateBriefOrigin(specProjectReads, origin);
    },
    frontmatterIndexer: pagesFrontmatterIndexer,
    ws,
  });

  // M23: PatchService — top-level (nie plugin), wzorzec analogiczny do
  // BriefService. Mountowany router /patches poniżej.
  const patchService = new PatchService({
    patchesPages: patchesMount.store,
    patchesWatcher: patchesMount.writer,
    patchesRecords: patchesMount.store.records,
    patchesSerializer: patchesMount.serializer,
    pageVersions: patchesSide.pageVersions,
    chatService,
    frontmatterIndexer: pagesFrontmatterIndexer,
    // 2.1.121 (M23 `m23rel01`): the release names a patch's `release` resolves among.
    releaseNames: () => new Set(releaseService.releaseRankByName().keys()),
  });

  // 0.1.127 M10: PlanService — filesystem-backed as of the plan -> file
  // migration (brief 0-1-126-to-0-1-127), same top-level/consumer-slice
  // pattern as BriefService/PatchService above.
  const planService = new PlanService({
    plansPages: plansMount.store,
    plansWatcher: plansMount.writer,
    plansRecords: plansMount.store.records,
    plansSerializer: plansMount.serializer,
    pageVersions: plansSide.pageVersions,
    chatService,
    frontmatterIndexer: pagesFrontmatterIndexer,
    ws,
    // 2.1.176 (M10 `85oghrzh`): the carrier value of this project's registry.
    carrierContextType: planCarrierContextType(capabilities),
    // 2.2.8 (M36 `m36bind01`): `create-thread` pins with this registry's row cells.
    contextTypes,
  });

  /**
   * 0.2.101 + 0.2.113: `POST /config/roots/:rootId/rename` — the only way a root's
   * `id` ever changes, and the one route under `/config` the PROJECT module owns.
   * Ahead of the settings router, so `/config/roots/*` never reaches it.
   *
   * A committed rename invalidates the context like any other registry mutation.
   * The successor is built on the ALREADY-switched registry — it mounts
   * `pages:<newId>` over the same directory, and its boot `indexAll()` lays down
   * `section_index` / link-index rows under the new key. Nothing is rewritten in
   * place: rows under the retired id are not an alias of the new ones, they
   * simply stop describing a mounted space.
   */
  router.use('/config', rootRenameRouter({ cwd, onRootRenamed: () => onContextConfigChanged() }));

  // Per-context config/meta/writing-styles (carved out of startServer inline
  // handlers — single response builder in routes/config.ts).
  router.use(
    configRouter({
      cwd,
      skillRegistry,
      onContextConfigChanged,
      // Validate overlaps against the roots THIS context runs on, so the route
      // cannot accept a dir the next build would reject.
      effectiveRoots,
      onOnboardingCompleted: (effectivePagesDir) =>
        writeStarterContent(cwd, effectivePagesDir, projectTypeResolved.entry),
      // 2.1.77 (M57 `rdztxzb8`): the project's set — the active keys of /config.
      capabilities,
      // 2.2.8 (M77 `m5rt1n64`): an `access` entry keyed by the own id is refused.
      projectId,
      /**
       * 0.2.77 (M26) + 0.2.113: `/_meta/index-status` is the settings module's, and
       * rides with its router — mounted here, at a LONGER path than `metaRouter`
       * further down and before it, so the two never contend for the path.
       */
      projectionStatus,
    }),
  );

  // M33 (2.1.22, L11 `9g96q3pp`): this project's frontend manifest and overlay
  // assets. The overlay condition is the live trust flag of (workspace × this
  // project) AND a backend-`loaded` overlay plugin of THIS context instance.
  router.use(
    projectPluginsFrontendRouter({
      projectId,
      cwd,
      isTrusted: () => registry.getProjectTrust(workspace, projectId) === true,
      overlayRecords,
      base: { pluginRecords: deps.pluginRecords, ...deps.frontendBase },
      // M13 `h1rio2i1` / `m13plset`: plugin activity is one gate for the backend
      // and the frontend — the manifest announces only this project's active plugins.
      activePlugins: () => new Set(pluginHost.listContributions('frontend').map((c) => c.plugin)),
    }),
  );
  router.use(
    pluginHostRouter({
      host: pluginHost,
      registry,
      workspace,
      projectId,
      basePackages,
      overlayRecords,
      localPluginsPresent,
      trust,
      onContextConfigChanged,
    }),
  );
  // 0.1.96: pages/static routers resolve a per-root runtime from the `:rootId`
  // segment; unknown id → 404 ROOT_NOT_FOUND.
  const resolveRoot = (rootId: string): PageRootRuntime | undefined => {
    const rt = rootById.get(rootId);
    return rt ? { root: rt.root, pages: rt.pages, writer: rt.writer, versions: pageVersions } : undefined;
  };
  const resolveStatic = (rootId: string): StaticHtmlService | undefined => rootById.get(rootId)?.staticHtml;
  /**
   * 0.2.13 — the `rest` rendering of four M39 core operations (`overview`,
   * `describe_types`, `resolve_identity`, `check_consistency`). Shares the
   * `/_meta` prefix with `pluginHostRouter` above, which owns activation and
   * plugin diagnostics; the paths are disjoint, so both mount.
   */
  /**
   * 0.2.77 (M26) — mounted at a LONGER path than `metaRouter` just below, and
   * before it, so the two never contend for `/_meta/index-status`. Express tries
   * mounts in registration order; `metaRouter` declares no such route and would
   * fall through anyway, but relying on that is a trap for whoever adds one.
   */
  /**
   * 0.2.93 (M12) — the MCP connection config, rendered per request. Same rule as
   * index-status: a longer path, ahead of `metaRouter`. It shares the `_meta`
   * prefix with M26's routes without sharing ownership, and it deliberately
   * lives HERE rather than next to the live `/mcp` mount further down — a
   * discovery route and a protocol mount must not be mistaken for each other.
   */
  // 2.1.89 (M12 `umup8tps`): M12 exists only with `pages` — no discovery route without it.
  if (mounted('M12')) router.use('/_meta/mcp-config', mcpConfigRouter({ registry, workspace, projectId }));
  // 2.1.9 — `POST /_meta/resolve-page` (`c4s resolve`) runs the M19 embed
  // expansion in THIS project's context: its discovery core, section index and
  // page-link index.
  router.use(
    '/_meta',
    metaRouter(
      discovery,
      createExpansionContext({ discovery, sections: sectionsService, links: pagesLinkIndexer }),
    ),
  );
  /**
   * 0.2.13 — `POST /api/patches`. A slice-specific route, deliberately outside
   * the generic `/api/artifacts/:kind/*` family: a patch's provenance is a
   * DEVIATION AGAINST A RELEASE of this specification (2.1.121, M23 `m23rel01`),
   * so the route takes the intention (which release, what class of deviation,
   * what drifted) rather than a finished file. The server writes the
   * file; the caller never composes one.
   *
   * This is the hard prerequisite for taking `fs-scoped` away from
   * `c4s create-patch` — until there was a route, the CLI had to write the file in
   * its own process, which is the last reason it needed a filesystem handle to
   * the specification.
   */
  const patchWriteDeps = {
    patchesDirAbs: path.resolve(cwd, patchesRootDir),
    // 2.1.121 (M23 `m23rel01`, `m23-requires-m17`): a patch is pinned to a release
    // of this project by name; an unknown name is `RELEASE_NOT_FOUND`.
    releaseExists: (name: string) => releaseService.releaseRankByName().has(name),
    ...(patchesMount.store.records
      ? {
          writePatchRecord: async (relPath: string, content: string): Promise<void> => {
            await patchesMount.store.records!.write(relPath, { raw: content }, { actor: 'agent' });
          },
        }
      : {}),
  };
  // 2.1.121 (M36 `ff7ootuy`): patches live in the specification. 2.2.20 (M23
  // `m23mcp01`): gated by the subject `patches`, not by `pages` — a project
  // without it (e.g. Agent) has no route, so `c4s create-patch` has none either.
  if (hasPatches) router.use('/patches', patchesRouter(patchWriteDeps));
  /**
   * 0.2.13 (tier C) — `search_pages` is project-scoped (`rootId` only NARROWS
   * it), so it mounts at `/pages` with no root segment. **Order is the
   * contract**: registered before `/pages/:rootId`, or `search` is captured as a
   * root id and the operation answers `ROOT_NOT_FOUND`.
   */
  router.use('/pages', crossRootPagesRouter(discovery));
  router.use(
    '/pages/:rootId',
    pagesRouter(resolveRoot, pageVersions, discovery, () => [...rootById.keys()], sectionWriteDeps),
  );
  router.use('/static/:rootId', staticRouter(resolveStatic, () => [...rootById.keys()]));
  // 2.1.9 — the sidebar's accordion array of every root; no `:rootId` segment.
  router.use('/sidebar-accordions', sidebarAccordionsRouter(sidebarAccordions));
  // 2.1.77 (M13 `pmm7cm4c`, M18 `rxlzqki1`, M19 `wjjr1oc0`): the modules that
  // require `entities` are not mounted without it — every route under
  // `/entities` (counts and type introspection included), `/tags` and
  // `/references` answers like a route that does not exist (404).
  if (hasEntities) {
    router.use('/tags', tagsRouter(tagsService, referencesService, discovery, ws));
    router.use('/references', referencesRouter(pluginHost, referencesService, discovery, discoveryForRoots));
    router.use('/entities', entitiesRouter(pluginHost, tagsService, versionService, entityStore, rawReader, discovery, ws));
  }

  /**
   * Host API 2.0.0 (item 31) — `/api/{type}s` for every type that declares its
   * data, generated from that declaration.
   *
   * Mounted HERE and not in `synthesizeMount` for one reason: it reads through
   * the M39 core, and `rawReader`/`discovery` do not exist yet at
   * `mountBackend` time.
   *
   * Tier K deleted the six per-type routers, so every built-in type lands here.
   * The two `endpoint` relation routes that remain are mounted ahead of this one
   * (registration order) and are not CRUD verbs, so they do not shadow anything.
   */
  const genericCrudDeps = { ...crudDeps, discovery, ws };
  for (const module of pluginHost.listEntities()) {
    if (!module.data?.schema) continue;
    router.use(module.pathPrefix, generatedCrudRouter(genericCrudDeps, module));
  }
  /**
   * 2.1.99 (M52, hoisted from `spec-skill-tools`) — the facade of this context's root of kind `skills`, and its
   * read-only refusal: a slug outside this project's `skills` root that the
   * registry resolves to an exposed project is read-only here — a
   * `project-rooted` package of that slug outranks it and is writable.
   * 2.2.43: used by `spec-skill-tools` (the M22 local save is gone).
   */
  const skillsRootFacade = () => {
    const root = rootRegistry.byKind(SKILLS_ROOT_KIND)[0];
    const rt = root ? rootById.get(root.id) : undefined;
    return rt ? { pages: rt.pages } : undefined;
  };
  const skillReadOnlyReason = (slug: string) => {
    const root = rootRegistry.byKind(SKILLS_ROOT_KIND)[0];
    const own = root ? fs.existsSync(path.join(rootDirAbs(cwd, root), slug)) : false;
    return exposedReadOnlyReason(skillRegistry.winnerOf(slug), own);
  };
  // 2.1.99 (M22 `r1fh1q44`, `8tvwx2ry`): M22 requires no capability any more —
  // the set is rendered for the SOURCE project, read per request: in a project
  // with `code-root` the first assigned specification whose M64 status is
  // neither `not-in-workspace` nor `no-releases` (2.1.121), otherwise the
  // project itself when it has `pages`. 2.1.121 (`s5l2ulpz`): with `briefs` of
  // this project the set has the implementers and the context `codebase`.
  if (mounted('M22')) {
    router.use(
      '/external-skills',
      externalSkillsRouter({
        registry,
        workspace,
        projectId,
        capabilities,
        sourceProject: sourceProjectResolver({
          registry,
          workspace,
          projectId,
          cwd,
          capabilities,
          states: () => deps.projectStates?.states() ?? new Map(),
          readyName: (id) => deps.projectStates?.readyName(id) ?? null,
          readyReleaseCount: (id) => deps.projectStates?.readyReleaseCount?.(id) ?? null,
        }),
      }),
    );
  }
  // 0.1.58: peer-discovery for the `<workspace_projects>` prompt block. For each
  // workspace project except this one, build a PeerProject. Re-read per turn so
  // peer-config edits surface on the next thread's first turn.
  //
  // 2.1.0 — the peer is addressed by its registry `id` alone (what `ask({ project })`
  // resolves). `name`/`description` come from the peer's own config.json and are
  // labels only. No directory: a path is not an address and never reaches the agent.
  const listWorkspacePeers = (): PeerProject[] => {
    const ws = registry.getWorkspace(workspace.name);
    if (!ws) return [];
    return workspacePeers(ws.projects, projectId, readPeerConfigSummary);
  };

  /**
   * 2.1.9 (M52 L10 `1v62dbhb`) — `spec-skill-tools`: one element per context
   * instance, key `projectId`, built here with the context and released
   * EXPLICITLY by its dispose (below). It writes through the facade of this
   * context's root of kind `skills`; the turn asks it for a fresh server per query.
   */
  const specSkillTools = new SpecSkillTools(
    {
      skillsRoot: skillsRootFacade,
      // 2.1.9 (M52): a slug outside this project's `skills` root that the
      // registry resolves to an exposed project is read-only here.
      readOnlyReason: skillReadOnlyReason,
    },
    projectId,
  );

  /**
   * 2.1.9 (M52 `ybbal0vf`) — this project read as an exposed skill, in THIS
   * context (pages of the base root, M19 expansion over this project's
   * discovery core, section index and page links).
   */
  const readExposedSkill = async (): Promise<ExposedSkillPackage> => {
    const own = readOwnSkillConfig();
    // 2.1.77 (M52 `ybbal0vf`): a provider by the type's `skill-exposure`, no toggle.
    if (!capabilities.has('skill-exposure') || own.name === null || !pages || !baseRoot) {
      throw new Error(`project "${projectId}" is not exposed as a skill`);
    }
    return readExposedPackage(
      {
        listPages: () => pages.listMarkdownFilesReadonly(),
        readRaw: (rel) => pages.readRaw(rel),
        rootId: baseRoot.id,
        expansion: createExpansionContext({ discovery, sections: sectionsService, links: pagesLinkIndexer }),
      },
      own.entry,
    );
  };

  /**
   * 2.1.89 (M62 `hi30kf0r`, `dntcorie`) — the `code-tools` factory over the
   * registry roots of kind `sources`, found by kind (never by id or a config
   * key). 2.1.169: those roots are the `config.roots[]` entries with
   * `kind: sources` (admitted by `code-root`); without one there is no factory
   * and no turn can mount the server.
   *
   * 2.1.169 (M62 `bo0doz5l`, `dntcorie`): one reader per code root, keyed by
   * `rootId` — `list_code_tree`, `get_code_file` and `GET /api/code/files`
   * address a file by `(rootId, path)`, each root with its own directory,
   * exclusions and `.gitignore`. The tools not yet addressed by `rootId`
   * (search, history) still read through the first code root.
   */
  const sourcesRoot = rootRegistry.byKind('sources')[0];
  const codeRoots = new CodeRoots(
    rootRegistry.byKind('sources').map((root) => new CodeRootReader({ cwd, root, git: gitService })),
  );
  const codeReader = codeRoots.all()[0];
  /**
   * 2.1.95 (M64 `ygpbjnpf`): the three reads of the declared specification
   * projects ride on the same server — every source read per call, a spec
   * project's content only over its context released for that call (M31
   * `bblc0pf2`). 2.1.116: no confirmation on the machine — the reads check
   * only the project's membership in the workspace and its state.
   */
  // 2.2.20 (M62 `m62ctxreg`): the reads are built unconditionally; the M64
  // routes and implementation-tools take them only with M64 mounted, while
  // code-tools carries them wherever a `sources` root exists (no subject gate).
  const specProjectReadsDeps: SpecProjectReadsDeps = (() => {
        const types = hostProjectTypeRegistry();
        const release = deps.withReleasedContext;
        return {
          currentProjectId: projectId,
          // 2.2.8 (M64 `ygpbjnpf`, M77 `n9aokqj2`): the relation, read at every call.
          readAccess: () => readConfig(cwd).access,
          typeOthers: projectTypeResolved.entry.capabilities.others,
          workspaceProjects,
          states: () => deps.projectStates?.states() ?? new Map(),
          readyName: (id: string) => deps.projectStates?.readyName(id) ?? null,
          readyReleaseCount: (id: string) => deps.projectStates?.readyReleaseCount?.(id) ?? null,
          capabilitiesOfCopy: (copy: string | undefined) => types.capabilitiesOfCopy(copy),
          withReleasedSource: async <T>(
            id: string,
            call: (source: SpecProjectReadSource, signal: AbortSignal) => Promise<T>,
          ): Promise<ReleasedCall<T>> => {
            if (!release) return { state: null };
            return release(id, (ctx, signal) => {
              const source = ctx.specProjectReads;
              if (!source) {
                // 2.1.121: a project without `pages` has no spec state to read.
                throw new SpecProjectReadError('SPEC_PROJECT_UNAVAILABLE', `spec project '${id}' has no pages`, 'it is not a specification project', {
                  status: 'no-releases',
                });
              }
              return call(source, signal);
            });
          },
        };
      })();
  const specProjectReads: SpecProjectReadsDeps | undefined = mounted('M64') ? specProjectReadsDeps : undefined;
  // 2.1.95 (M62 `hi30kf0r`): the server carries every `code-tools-…` rendering
  // of the catalog, the M64 reads included. 2.2.20 (M62 `hi30kf0r`, `m62ctxreg`):
  // no subject gate of its own — the factory exists exactly when a root of kind
  // `sources` exists (no root ⇒ no server), and a turn mounts it by its cells
  // (`sources:read` / `releases:read` toward others). The condition is the root
  // (`codeReader`) alone — no capability or module (M64) check of its own.
  const codeTools: CodeToolsFactory | undefined =
    codeReader
      ? { build: () => buildCodeToolsServer({ reader: codeReader, roots: codeRoots, projectId, specProjects: specProjectReadsDeps }) }
      : undefined;
  /**
   * 2.1.129 (M70 `glixc8kp`, `eaej3gkh`) — the description read over the
   * registry root of kind `workflow`, found by kind (never by id or a config
   * key). Without that root there is no reader, no `/api/workflow-description`
   * route and no `workflow-description-tools` factory.
   *
   * 2.2.20 (M70 `eaej3gkh`, `bl2pozns`): no subject gate of its own — the
   * factory follows the root's existence alone (no root ⇒ no server; the
   * registry holds the root only with its subject `workflow`), and a turn
   * mounts it by its cells `workflow:read` / `workflow:write`.
   */
  const workflowRoot = rootRegistry.byKind('workflow')[0];
  const workflowDescription: WorkflowDescriptionReader | undefined = workflowRoot
    ? workflowDescriptionReader(cwd, workflowRoot)
    : undefined;
  // 2.1.129 (M70 `kf1l3e46`): the write `update_workflow_description` rides the same server, over the same root.
  const workflowDescriptionWrite = workflowRoot ? workflowDescriptionWriter(cwd, workflowRoot) : undefined;
  const workflowDescriptionTools: WorkflowDescriptionToolsFactory | undefined = workflowDescription
    ? {
        build: () =>
          buildWorkflowDescriptionToolsServer({ reader: workflowDescription, writer: workflowDescriptionWrite, projectId }),
      }
    : undefined;
  /**
   * 2.1.103 (M65 `pj3hrslu`, completes `implementation-data`): the
   * `implementation-tools` factory — only where M65 is mounted (`code-write`).
   * The code writes resolve their `rootId` among ALL the roots of kind
   * `sources` (2.1.169, M65 `ws0n3s0l`); `codeRoot` (the first `sources`
   * root) stays only as the directory the commands run in. The patch is filed through M64's
   * consented reads (`m65-requires-m64`). One fresh server per query, built
   * from the sub-thread's pin (2.1.115, `workflow_step_pin`), with the whole
   * set whatever the node (2.1.122, M65 `1zgve19j`): the
   * run file is read from the root of the `workflow-runs` kind, resolved from
   * the registry BY KIND inside the server.
   */
  const implementationTools: (ImplementationToolsFactory & { codeRoot: string }) | undefined =
    mounted('M65') && sourcesRoot && specProjectReads
      ? (() => {
          const codeRoot = path.resolve(cwd, sourcesRoot.dir);
          // M65 `gxaj90pk`: the code writes go through the primitive — the byte
          // record store of each `sources` root, bound to this context's registrar.
          // 2.1.169 (M65 `ws0n3s0l`, `gxaj90pk`): every root of kind `sources`,
          // each with its own store — the code writes resolve `rootId` among them.
          const codeWriteRoots = rootRegistry.byKind('sources').map((root) => {
            const store = byteStoreByRootId.get(root.id);
            return { rootId: root.id, dir: path.resolve(cwd, root.dir), ...(store ? { store } : {}) };
          });
          // 2.1.122 (M65 `1zgve19j`): no brief read here (`get_run_input` of the engine); `create_patch` the declared specs.
          const sources = implementationSources({ specProjects: specProjectReads });
          return {
            codeRoot,
            build: ({ threadId, pin, signal }) =>
              buildImplementationToolsServer({
                threadId,
                pin,
                // 2.1.122: the turn's abort kills a running `run_command`'s process tree.
                ...(signal ? { signal } : {}),
                // 2.2.47 (M68 → M05): `run_command` reads the turn deadline of the thread from the active-turn registry.
                turnRemainingMs: () => turnRemainingMs(activeAdapters, threadId),
                codeRoot,
                codeRoots: codeWriteRoots,
                projectDir: cwd,
                roots: rootRegistry,
                projectId,
                sources,
                // 2.1.121: `mark_brief_implemented` sets the flag in this project's briefs.
                briefs: briefService,
              }),
          };
        })()
      : undefined;
  /**
   * 2.1.115 (M65 `kr027fcn`, `5zaq4wxl`): the workflow `brief-implementation`
   * reaches what lies outside the engine through this port, registered by the
   * project directory, where the engine's start context finds it. 2.1.121: the
   * brief from this project's briefs. 2.1.122 (M65 `u8q0d4zj`): the module's
   * plan validator is gone, so the port reads no specification project.
   */
  if (mounted('M65')) {
    registerBriefImplementationSpec(cwd, briefImplementationSpec({ briefs: briefService }));
  }
  /**
   * M66 (`8icfbtzp`): the `workflow-tools` factory — one fresh server per query,
   * built from the workflow sub-thread's `workflow_step_pin`. The run file is
   * read from the root of the `workflow-runs` kind, resolved from the registry
   * by kind inside the server; the turn mounts it only on a pinned thread.
   * 2.1.129: `get_my_step` reads the description the run executes (by the run
   * file's marker, or a draft's copy), and `get_run_input` an input artifact
   * of another project of the workspace from that project's directory.
   */
  const workflowTools: WorkflowToolsFactory = {
    build: ({ threadId, pin }) =>
      buildWorkflowToolsServer({
        threadId,
        pin,
        projectId,
        projectDir: cwd,
        roots: rootRegistry,
        describe: async (file) => {
          const resolved = await resolveResumedRunDescription(
            { read: (workflowProject, version) => workflowDescriptionSource(workflowSourceDeps).read(workflowProject, version) },
            file,
          );
          return resolved.ok ? resolved.value.description : null;
        },
        projectDirOf: (id) => workspaceProjects().find((p) => p.id === id)?.cwd ?? null,
      }),
  };
  const liveWorkspaceRecord = () => registry.getWorkspace(workspace.name) ?? workspace;
  /**
   * 2.1.64 (M55 `7bo43wak`, M44 `3f5ej79s`) — `run-tools`: a fresh server per
   * query for the calling thread. The turn mounts it only in a top-level `chat`
   * thread. The operation runs over this project's repository (the plan's and
   * the Run record's), the workspace read per call, and the Runs registry in the
   * workspace DB — opened only when a row is read or written.
   */
  const runSources = deps.runs;
  // 2.1.109 (M55 `7afo6tc0`): the operation's dependencies, shared by `run-tools` and `POST /api/runs`.
  const runRemoteDeps: RunRemoteDeps | undefined = runSources
    ? (() => {
        const runsRegistry = remoteRunRegistry(() => openWorkspaceDb(liveWorkspaceRecord()));
        return {
          workspace: liveWorkspaceRecord,
          projectId,
          // 2.1.66 (M55 `ffb3rhrs`): the workspace's projects, each with its plans directory
          // (2.1.109: and its briefs directory next to it, `<project>/.claude4spec/briefs/`).
          projects: () =>
            liveWorkspaceRecord().projects.map((p) => ({ id: p.id, plansRoot: path.join(p.cwd, '.claude4spec', 'plans') })),
          git: gitService,
          // 2.1.121 (M55 `co15xdon` step 3): the start commit of a Remote Run of another project takes that project.
          projectGit: (id: string) => runSources.gitServiceOf?.(id) ?? null,
          hosts: () => runSources.hosts(),
          registry: () => runsRegistry,
          // 2.1.116 (M55 `jlgucjnq`): the plugin-trust export of the workspace home (M31
          // `yqlkq2xm`) — the stored `projectTrust` read raw from the registry entry, not folded by
          // the view, so a trust given for another path is seen as such; sent verbatim in `private`.
          trustExport: () => pluginTrustExportOf(registry.readStoredEntry(liveWorkspaceRecord())?.projectTrust),
          consentNeeds: (id: string) => runConsentNeedsOf(liveWorkspaceRecord().projects.find((x) => x.id === id)?.cwd ?? null),
          // 2.1.129 (M55 `co15xdon` step 1, M66 `j50xaclv`): the description of a Workflow project's
          // latest release, by the same reads of the Workflow projects as the local start.
          workflowSource: {
            read: (workflowProject, version) => workflowDescriptionSource(workflowSourceDeps).read(workflowProject, version),
          },
          // 2.1.129: the Remote Run's project's capabilities — this project's set, another's from its type copy.
          capabilitiesOf: (id: string) =>
            id === projectId
              ? capabilities
              : hostProjectTypeRegistry().capabilitiesOfCopy(workspaceProjects().find((p) => p.id === id)?.projectType),
        };
      })()
    : undefined;
  // 2.1.111 (M55): the dependencies of `get_run` / `cancel_run`, shared by `run-tools` and
  // `POST /api/runs/:runId/cancel`.
  const runReadDeps: RunReadDeps | undefined = runSources && runRemoteDeps
    ? {
        workspace: liveWorkspaceRecord,
        // 2.1.121 (M28 `dadc3w49`): the repository's one shadow list — every project of the repository.
        git: gitService,
        hosts: () => runSources.hosts(),
        registry: runRemoteDeps.registry,
        // 2.1.110 (`get-run`): the input plan's file, to tell whether the shadow carried its flag.
        planFile: (id: string, planPath: string) => {
          const p = liveWorkspaceRecord().projects.find((x) => x.id === id);
          return p ? path.join(p.cwd, '.claude4spec', 'plans', planPath) : null;
        },
      }
    : undefined;
  const runTools: RunToolsFactory | undefined = runSources && runRemoteDeps && runReadDeps
    ? {
        // 2.2.8 (M55 `7bo43wak`): the turn hands its call check of `run_remote`'s target parameters.
        build: (threadId: string, turn?: RunToolsTurn) =>
          buildRunToolsServer({
            deps: runRemoteDeps,
            readDeps: runReadDeps,
            threadId,
            ...(turn?.admitCall ? { admitCall: turn.admitCall } : {}),
          }),
      }
    : undefined;
  /**
   * 2.1.193 (M66 `vk0kul02`, `8icfbtzp`): `dispatch-tools` — a fresh server per
   * top-level thread, the thread being the dispatcher of the runs it starts.
   * The runs of this project are reached through `workflowRunsAgentChannel`,
   * set below once the `workflow-runs` root is wired (read at turn time); the
   * runs of another project through its ready context (the dispatch variant).
   */
  let workflowRunsAgentChannel: WorkflowRunsAgentChannel | undefined;
  let workflowDequeueContext: (() => WorkflowDequeueContext) | undefined;
  const dispatchTools: DispatchToolsFactory | undefined = deps.workflowDispatch
    ? {
        build: (threadId: string, turnPlanMode: boolean, turn?: DispatchToolsTurn) =>
          buildDispatchToolsServer({
            projectId,
            threadId,
            // 2.1.199 (M05 `snotvxlk`): the turn's effective plan mode, fixed at its start.
            turnPlanMode,
            // 2.2.8 (M66 `drq85i8v`): the turn's call check of the target parameters.
            ...(turn?.admitCall ? { admitCall: turn.admitCall } : {}),
            dispatchIn: (project, call) => crossProjectReader.dispatch(project, call),
            ownRuns: workflowRunsAgentChannel ?? null,
          }),
      }
    : undefined;

  // Wspolne deps tury agenta — `threadsRouter` (POST /:id/ask) i `chatRouter`
  // (POST /chat, SSE) dziela ten sam runtime i rejestr `activeAdapters`.
  const agentDeps = {
    pluginHost,
    projectId,
    activeAdapters,
    pendingInputs,
    onTurnFinished: deps.onTurnFinished,
    chatService,
    agentCredentialService,
    pagesService: pages,
    // Resolve a page-root's service by id so the chat "current page" context is read
    // from the root the user is actually viewing (not always the built-in `pages`).
    resolvePagesService: (rootId: string) => rootById.get(rootId)?.pages,
    tagsService,
    sectionsService,
    planService,
    briefService,
    patchService,
    releaseService,
    pageVersions,
    skillResolver,
    skillRegistry,
    // 2.1.9 (M52): read per turn — the hit-translation line of `<available_skills>`.
    skillsRootHasFiles: () => projectRootedSkills?.hasAnyFile() ?? false,
    hasEntities,
    hasBriefs,
    // 2.1.89: the set the turn's mount conditions read. 2.1.121 (M46 `tu1lzvra`
    // removed): `transagent-tools` needs no capability; it reads `pages` only for
    // its lists of patches and plans (`qq84x14h`).
    capabilities,
    // 2.1.77 (M48 `7yqp77g8`, M57 `7ngvgv5z`): `<project type>` and, 2.2.26, the `<project>` body.
    projectType: projectTypeResolved.entry.slug,
    contextTypes,
    ws,
    cwd,
    roots: effectiveRoots,
    // 2.1.169 (M48 `y4du1cvp`): the `sources` roots, as configured — 2.2.26: `<project_roots>`, no longer a `<project>` attribute.
    codeRoots: userRoots.filter((root) => root.kind === 'sources'),
    // 2.2.26 (M02 `gkdiydfw`): the configured roots in configuration order — `<project_roots>`.
    configRoots: userRoots,
    mode,
    db,
    workspaceName: workspace.name,
    listWorkspacePeers,
    /**
     * 0.2.13 — M31's `list_projects`, rendered into the tool channel by
     * `workspace-tools`. Re-reads the registry per call rather than closing over
     * a snapshot: the whole reason this operation exists is that the
     * `<workspace_projects>` prompt block is rendered once per thread and goes
     * stale, and a captured record would have gone stale the same way.
     */
    listWorkspaceProjects: () => listProjects(registry.getWorkspace(workspace.name) ?? workspace),
    specSkillTools,
    runTools,
    dispatchTools,
    codeTools,
    workflowDescriptionTools,
    implementationTools,
    workflowTools,
    // 2.1.70 (M55): every runner-host record the supervisor tracks, connected or not.
    runnerHosts: runSources ? () => runSources.hosts() : undefined,
    // 2.1.193 (M46 `4sbakmtp`): the release of another project's context for a
    // turn delegated with `project` (M31 `bblc0pf2`).
    crossProjectReader,
  };

  /**
   * 0.2.13: the same services, handed to the EXTERNAL channel.
   *
   * Deliberately built from the identical locals `agentDeps` closes over — one
   * discovery core, one plugin host, one brief service. The whole point of the
   * release is that an external caller and the built-in agent reach the same
   * operations; two dependency sets here would have re-created the drift by
   * construction.
   */
  const mcpSurfaceDeps = (profile: ChatContextType): ExternalSurfaceDeps => ({
    profile,
    // 2.1.77 (M12 `ikg2bklu`): profiles and entity operations follow the type.
    capabilities,
    reader: {
      reader: rawReader,
      discovery,
      db: db.handle,
      projectDir: cwd,
      packageVersion: readPackageVersion(),
      // 2.1.111: `get_entities` stamps each record with its file hash.
      entityHash: (type: string, slug: string) => entityStore.hashOf(type, slug),
    },
    pluginHost,
    planService,
    pageVersions,
    briefService,
    listProjects: agentDeps.listWorkspaceProjects,
    workspaceName: workspace.name,
    skillRegistry,
    skillResolver,
    projectId,
  });
  // `project-bound`: the project parameter's default comes from the URL this
  // router is already mounted under. See `routes/mcp.ts`.
  // 2.1.89 (M12 `umup8tps`): the project-bound protocol mount exists only with `pages`.
  // 2.1.167 (M12 `np1dkobs`): a call's `project` may name another project of the
  // workspace; its context comes from the M31 cache, waiting for the build and
  // activating it (`deps.providerContext` — the cache's `get`, read per call,
  // never during a build). Absent ⇒ only this project is reachable.
  const providerContext = deps.providerContext;
  const mcpTargets = providerContext
    ? {
        workspaceName: () => workspace.name,
        projects: workspaceProjects,
        contextOf: (project: { id: string }) => providerContext(project.id),
      }
    : undefined;
  const mcpRouter = mounted('M12')
    ? projectMcpRouter(readPackageVersion(), projectId, mcpSurfaceDeps, mcpTargets)
    : null;
  if (mcpRouter) router.use('/mcp', mcpRouter);
  router.use('/threads', threadsRouter(agentDeps));
  // 2.1.121 (M06 `5w73z01e`, `7t2i8glz`): M06 also exists with `briefs` alone, for
  // the section addressing of a brief write; the page-side reads of the section
  // index go with `pages`.
  if (mounted('M06') && hasPages) router.use('/sections', sectionsRouter(sectionsService, discovery, sectionWriteDeps));
  if (mounted('M08')) router.use('/todos', todosRouter(todosIndexer));
  if (mounted('M14')) router.use('/page-links', pageLinksRouter(pagesLinkIndexer));
  if (mounted('M10')) router.use('/plans', plansRouter(planService));
  // M37 (0.2.99) — `list_skills` / `load_skill_file`, the same core functions the
  // turn's and the external surface's `skill-tools` call.
  router.use('/skills', skillsRouter({ skillRegistry, skillResolver }));
  // 2.1.9 (M52 L4): own router — `GET /spec-skills/exposed-projects`.
  router.use(
    '/spec-skills',
    specSkillsRouter({
      // 2.2.8 (M52 `qtq9iusb`, DTO `exposed-project-row`): the rows over this
      // project's relation — every exposed project of the workspace and every
      // entry with `skills:read`, unavailable ones included. A project whose
      // M31 build failed is not ready.
      listExposedProjects: () =>
        listExposedProjectRows({
          consumerId: projectId,
          access: readOwnAccess(),
          projects: workspaceProjects(),
          isReady: (id) => deps.projectStates?.states().get(id) !== 'failed',
        }),
      // 2.1.9 (M52 row 3): `fork_writing_style` over this context's registry and
      // the facade of its root of kind `skills`; `config.writingStyle` untouched.
      forkWritingStyle: (input) =>
        forkWritingStyle(
          {
            registry: skillRegistry,
            skillsRoot: () => {
              const root = rootRegistry.byKind(SKILLS_ROOT_KIND)[0];
              const rt = root ? rootById.get(root.id) : undefined;
              return rt ? { pages: rt.pages } : undefined;
            },
          },
          input,
        ),
    }),
  );
  // 2.1.121 (M17 `tutwwt5x`): the release operations' routes exist in every project type — no `pages` gate.
  router.use('/releases', releasesRouter(releaseService, ws, gitService, () => rootRegistry.pages()));
  // 2.1.121 (M56 `2obw0p2u`): the comparison, the acceptance, the rejection, the
  // conflict preview and the file preview are not here any more — the process mounts them outside the
  // project prefix, addressed by `repoRoot` (`src/server/index.ts`).
  // 2.1.158 (M28 `3buwjux7`, `qdgstq7n`): `/api/git/*` is not here any more — the
  // process mounts it once, outside the project prefix, addressed by `repoRoot`;
  // its sync reload invalidates every project of the repository (`src/server/index.ts`).
  // 2.1.89 (M62 `o8822o99`): `/api/code` — the code preview's file window, only
  // with a root of kind `sources` (the `code-root` capability).
  if (codeReader) router.use('/code', codeRouter(codeRoots));
  // 2.1.129 (M70 `3qm86zd4`, `oo6ingwv`): `/api/workflow-description` — the graph
  // view's read of the description, only with a root of kind `workflow`.
  if (workflowDescription) router.use('/workflow-description', workflowDescriptionRouter(workflowDescription));
  // 2.1.129 (M69 `73k5v6k4`): `/api/workflow-templates` — the process-wide template
  // catalog and the import into the description of the root of kind `workflow`.
  // Mounted in every project: without that root the import is `404 WORKFLOW_ROOT_MISSING`.
  router.use('/workflow-templates', workflowTemplatesRouter(workflowTemplates(cwd, workflowRoot)));
  // 2.1.129 (M66 `j50xaclv`, endpoint `get-api-workflows`): `/api/workflows` — the
  // list of the workspace's workflows, in every project: each Workflow project is
  // a candidate everywhere, read from its latest release per request (no cache),
  // with its availability against THIS project's context-type registry.
  // 2.1.129 (M66 `1rjdg8u6`): the same reads of the Workflow projects serve the start of a run.
  const workflowSourceDeps: WorkflowCandidateSourceDeps = (() => {
    const types = hostProjectTypeRegistry();
    return {
      currentProjectId: projectId,
      currentContext: { cwd, releaseService },
      workspaceProjects,
      capabilitiesOfCopy: (copy) => types.capabilitiesOfCopy(copy),
      nameOf: (ctx) => readPeerConfigSummary(ctx.cwd).name ?? null,
      ...(deps.withReleasedContext ? { withReleasedContext: deps.withReleasedContext } : {}),
      ...(deps.providerContext ? { providerContext: deps.providerContext } : {}),
      // 2.2.8 (M66 `j50xaclv`, `35o2s4hr`; brief §10.2): the list and a new start
      // keep only the Workflow projects toward which `workflow:dispatch` passes —
      // the type's modes toward others and the relation read anew per call.
      dispatchSource: () => {
        const access = readOwnAccess();
        return {
          id: projectId,
          capabilities,
          others: projectTypeResolved.entry.capabilities.others,
          ...(access ? { access } : {}),
        };
      },
    };
  })();
  router.use(
    '/workflows',
    workflowsRouter({
      capabilities,
      candidates: () => workflowCandidates(workflowSourceDeps),
    }),
  );
  // 2.1.93 (M64 `fvuiw20u`, `mj4u0rz8`): `/api/code-spec-projects` — the list
  // of specification projects, only with `code-root`. Every source is read per
  // request: the config key (`per-operacja`), the composition, the states.
  if (mounted('M64')) {
    const types = hostProjectTypeRegistry();
    router.use(
      '/code-spec-projects',
      codeSpecProjectsRouter({
        currentProjectId: projectId,
        // 2.2.8 (M64 `88s95dfu`): the list reads the `access` relation itself.
        readAccess: () => readConfig(cwd).access,
        workspaceProjects,
        states: () => deps.projectStates?.states() ?? new Map(),
        readyName: (id) => deps.projectStates?.readyName(id) ?? null,
        readyReleaseCount: (id) => deps.projectStates?.readyReleaseCount?.(id) ?? null,
        capabilitiesOfCopy: (copy) => types.capabilitiesOfCopy(copy),
        // 2.1.116 (M64): no confirmations — a row carries no `confirmed` field
        // and the confirmation write (`PUT /confirmation`) is gone.
        // 2.1.121 (M64, endpoint `get-api-code-spec-projects-scope`): the brief window's scope read.
        ...(specProjectReads ? { specProjects: specProjectReads } : {}),
      }),
    );
  }
  // 2.1.109 (M55 `7afo6tc0`, endpoint `post-api-runs`): `/api/runs` — the REST channel of
  // `run_remote`, the brief input from the `Implement` window of a Codebase project (`code-root`).
  // 2.1.111 (endpoint `post-api-runs-run-id-cancel`): `/api/runs/:runId/cancel` — the REST channel
  // of `cancel_run` for a Run implementing a brief of this Codebase project.
  // 2.1.113 (M55 `7afo6tc0`): also the plan input, from the window where the
  // workflow engine is started (M66 `k4f5501k`) — a project whose registry holds a root of the
  // `workflow-runs` kind; the Run's project is this project.
  // 2.1.115 (M55 `7afo6tc0`): the brief input too comes from that window (opened by `Implement` at a
  // brief), so it is taken where the engine starts AND the project is a Codebase project.
  // 2.1.116 (M55 `7afo6tc0`, dto `remote-run-request`): one shape of the order for every workflow, so
  // the route takes it wherever the engine starts; the cancel of a brief Run stays in a Codebase project.
  // 2.1.134 (M66 `vhzwphy5`): the run file's record store of THIS context, while it lives;
  // the loop asks for the store of the project's CURRENT context at every write — a run
  // outlives the context it started in, and the store of a disposed one would turn its
  // writes into external changes. No ready context (a rebuild in flight): this one's, if alive.
  let runFileStoresLive = true;
  const ownRunFileStoreFor: WorkflowRunFileStoreResolver = (rootId) =>
    runFileStoresLive ? runFileStoreByRootId.get(rootId) : undefined;
  const liveRunFileStoreFor: WorkflowRunFileStoreResolver = (rootId) => {
    const live = deps.liveContext?.(projectId);
    return live ? live.runFileStoreFor?.(rootId) : ownRunFileStoreFor(rootId);
  };
  const workflowRunsRootOfProject = workflowRunsRoot(cwd, rootRegistry, liveRunFileStoreFor);
  // 2.1.161 (endpoint `get-api-workspace-workflow-runs`): this project's local runs, read in its context.
  let workflowRunsSource: LocalWorkflowRunsSource | undefined;
  if (workflowRunsRootOfProject !== null && runRemoteDeps) {
    router.use('/runs', runsRouter(runRemoteDeps, mounted('M64') ? runReadDeps : undefined));
  }
  if (hasBriefs) router.use('/briefs', briefsRouter(briefService, chatService, contextTypes));
  // 2.1.113 (M66 `zr4pu38c`): `/api/workflow-runs` — the module's own router,
  // where the registry holds a root of the `workflow-runs` kind (resolved by kind).
  if (workflowRunsRootOfProject) {
    const workflowProject: WorkflowStartProject = {
      projectId,
      projectDir: cwd,
      roots: rootRegistry,
      capabilities,
      // 2.1.134 (M66 `vhzwphy5`): the loop writes the run file through the
      // record store of the `workflow-runs` root (M42 `544jcpq5`) of the
      // project's current context, resolved at every write.
      runFileStoreFor: liveRunFileStoreFor,
      // `spec`: the repository of the project directory; `code`: the one of the
      // `sources` root. The loop lock is keyed by that repository's root.
      // 2.1.177: resolved at most once per kind in this context; only a non-null root is kept.
      repoRootFor: memoizedRepoRootFor(cwd, sourcesRoot ? sourcesRoot.dir : null),
      // L17 runtime: the key's value in the project's config, read at start.
      readSetting: (key) => getPath(readConfig(cwd), key),
      // 2.1.116 (M66 `0funew1v`): the Remote Run records directory from the description of the
      // home directory (M31 `t97gncju`) — outside every commit scope and cleanliness check.
      remoteRunRecordsDir: () => {
        const home = liveWorkspaceRecord().home;
        return home ? homeRunsDir(home) : null;
      },
      // 2.1.121 (M66 `g7e2ozoz`, M28 `av612dpe`): the start commit of a new run — the scope
      // "the whole project" of this project's git service, nothing of another project.
      commitProject: (opts) => gitService.commitProject(opts),
      // 2.1.129 (M66 `1rjdg8u6`, `1pt9rpzs`): the description of a Workflow project — its latest
      // release's marker, an explicit marker, or its working tree (a draft run).
      workflowSource: workflowDescriptionSource(workflowSourceDeps),
      // 2.2.8 (M66 `35o2s4hr`): `403 ACCESS_DENIED` before the registry's availability conditions.
      admitWorkflowDispatch: (workflowProject) => admitWorkflowDispatch(workflowSourceDeps, workflowProject),
      // 2.1.129 (M66 `vhzwphy5`): the command registry (M68), frozen in `settings.commands` at start.
      // 2.2.8 (brief §1.5): M68 requires the subject `commands` — without it the
      // project has no command registry, and a run starts with none.
      readCommands: () => (mounted('M68') ? normalizeCommandsConfig(readConfig(cwd)) : []),
    };
    // 2.1.113 (`get-api-workflow-runs`): the Runs with a workflow input of this project, read in
    // process — the registry and the host's state, never the REST channel; finished ones kept.
    // 2.1.115 (M55 `x3t8r0bg`): with the Runs implementing a brief of this Codebase project, whose
    // state the badge at a brief reads here.
    const workflowInputRunFinalStates = new Map<string, WorkflowInputRunState>();
    /**
     * The loop's deps of a start of this project's run, by any channel. 2.1.193
     * (M66 `1o5r047d`, `0inanmbo`): with the dispatch index, the admitted start
     * writes the dispatcher of the agent's channel (`dispatcher`) or bumps the
     * `start_seq` of a resumed run that has a row, and every leaving of
     * `running` delivers the run's state to its dispatcher.
     */
    const workflowLoopDeps = (dispatcher?: Dispatcher): WorkflowLoopDeps => ({
      runTurn: (turn) => openThreadAndRunTurn(agentDeps, turn),
      // 2.1.114 (M66 `wkck84tf`): the run's workflow thread, found by its run pin or founded.
      workflowThreads: {
        findByRunPath: (runPath) => chatService.findWorkflowThreadByRunPath(runPath),
        create: (input) => createWorkflowThread(chatService, input),
        // The checkpoint: a deleted workflow thread ends the loop.
        exists: (threadId) => chatService.getThreadMeta(threadId) !== null,
        // M05 `64bwom2r`: the run left `running` — settle its thread and announce `turn-settled`.
        markSettled: (threadId) => markWorkflowThreadSettled(chatService, threadId),
      },
      // `stop_workflow`: the turn in progress of the run's sub-thread is aborted.
      abortSubThreadTurns: (workflowThreadId) => abortChildTurns(activeAdapters, pendingInputs, workflowThreadId),
      log: (message, err) => console.warn(`[workflow] ${message}`, err ?? ''),
      // 2.2.43 (M66 `be15nmos`, `cghmo2ps`): the start queue and the hand-over of the lock to its head.
      ...(deps.workflowQueue
        ? {
            queue: {
              store: deps.workflowQueue.store,
              ...(deps.workflowDispatch
                ? { onQueued: (queued) => deps.workflowDispatch!.onQueued(projectId, queued, dispatcher) }
                : {}),
            },
            handOverLock: deps.workflowQueue.handOverLock,
          }
        : {}),
      ...(deps.workflowDispatch
        ? {
            checkAdmitted: ({ id, start }) => deps.workflowDispatch!.checkAdmitted(projectId, id, start, dispatcher),
            onAdmitted: ({ id, start }) => deps.workflowDispatch!.onAdmitted(projectId, id, start, dispatcher),
            onLeftRunning: ({ id }) => {
              void deps.workflowDispatch!.onLeftRunning(projectId, id);
            },
          }
        : {}),
    });
    // 2.2.43 (M66 `4x1gaif3`): a head of the start queue of this project starts here, without a dispatcher.
    workflowDequeueContext = () => ({ project: workflowProject, loopDeps: workflowLoopDeps() });
    workflowRunsSource = {
      runsRoot: workflowRunsRootOfProject,
      project: workflowProject,
      workflowThreadOf: (runPath) => chatService.findWorkflowThreadByRunPath(runPath),
      // 2.2.43 (M66 `hh5isgym`): the workspace's list reads this project's queue entries in its context.
      ...(deps.workflowQueue ? { queue: { store: deps.workflowQueue.store, projectId } } : {}),
    };
    router.use(
      '/workflow-runs',
      workflowRunsRouter({
        runsRoot: workflowRunsRootOfProject,
        project: workflowProject,
        // ui-view `workflow-run-page`: the role threads, found by their step pin.
        threadsOfRun: (runPath) => chatService.listWorkflowStepThreads(runPath),
        // 2.1.114: the run's workflow thread, found by its run pin.
        workflowThreadOf: (runPath) => chatService.findWorkflowThreadByRunPath(runPath),
        ...(runSources && runRemoteDeps
          ? {
              runs: () =>
                listWorkflowInputRuns({
                  projectId,
                  // 2.1.116 (`get-api-workflow-runs`): a Remote Run whose artifact from `task` is the
                  // input of a workflow this project has (M65 `4e4yjrq8`: a brief; M63: a plan).
                  // 2.1.129 (M66 `j50xaclv`): the kinds come from the released descriptions of the
                  // Workflow projects available here, read per call — no code registry.
                  inputKinds: () => workflowInputKinds({ capabilities, candidates: () => workflowCandidates(workflowSourceDeps) }),
                  workspace: liveWorkspaceRecord,
                  registry: runRemoteDeps.registry,
                  hosts: () => runSources.hosts(),
                  read: (runId) =>
                    getRunState(
                      {
                        workspace: liveWorkspaceRecord,
                        git: gitService,
                        hosts: () => runSources.hosts(),
                        registry: runRemoteDeps.registry,
                      },
                      { runId },
                    ),
                  finalStates: workflowInputRunFinalStates,
                  log: (message, err) => console.warn(`[workflow] ${message}`, err ?? ''),
                }),
            }
          : {}),
        start: (request) => startWorkflowRun(workflowProject, request, workflowLoopDeps()),
        // 2.2.43 (M66 `ewp8o2w6`): `POST /:id/stop` cancels a live queue entry; its dispatcher hears `not-started`.
        ...(deps.workflowQueue
          ? {
              queue: {
                store: deps.workflowQueue.store,
                projectId,
                ...(deps.workflowDispatch
                  ? { onCancelled: (entry: { id: number }) => void deps.workflowDispatch!.onQueueExit(entry) }
                  : {}),
              },
            }
          : {}),
      }),
    );
    // 2.1.193 (M66 `vk0kul02`): the runs of this project as `dispatch-tools` acts on them.
    if (deps.workflowDispatch) {
      const workflowDispatch = deps.workflowDispatch;
      workflowRunsAgentChannel = createWorkflowRunsAgentChannel({
        projectId,
        runsRoot: workflowRunsRootOfProject,
        project: workflowProject,
        start: (request, dispatcher) => startWorkflowRun(workflowProject, request, workflowLoopDeps(dispatcher)),
        dispatch: workflowDispatch,
        // 2.2.43 (M66 `ewp8o2w6`): `stop_workflow` cancels a live queue entry; its dispatcher hears `not-started`.
        ...(deps.workflowQueue
          ? { queue: { store: deps.workflowQueue.store, onCancelled: (entry) => void workflowDispatch.onQueueExit(entry) } }
          : {}),
      });
    }
    // 2.1.139 (M66 `zr4pu38c`, `wkck84tf`, endpoint `get-api-workflow-run-locks`):
    // the run holding the loop lock in this project's repository — keyed as the
    // lock is (`repoRootFor`), its file found in the `workflow-runs` root of this
    // project first, then of the workspace's other projects of that repository
    // (their system root, at its fixed directory), its thread in the context of
    // the project it runs in. 2.2.43 (`wp4y2d40`): the head in dequeue without
    // a run file is read from its live entry in the start-queue store.
    router.use(
      '/workflow-run-locks',
      workflowRunLocksRouter({
        repoRoots: () => [workflowProject.repoRootFor('spec'), workflowProject.repoRootFor('code')],
        ...(deps.workflowQueue ? { queue: deps.workflowQueue.store } : {}),
        projects: () => [
          {
            projectId,
            runsRoot: workflowRunsRootOfProject,
            repoRoots: () => [workflowProject.repoRootFor('spec'), workflowProject.repoRootFor('code')],
            workflowThreadOf: (runPath) => chatService.findWorkflowThreadByRunPath(runPath),
          },
          ...workspaceProjects()
            .filter((p) => p.id !== projectId)
            .map((p) => {
              const workflowThreadOf = deps.liveContext?.(p.id)?.workflowThreadOf;
              return {
                projectId: p.id,
                runsRoot: workflowRunsRoot(p.cwd, { byKind: (kind) => SYSTEM_ROOTS.filter((r) => r.kind === kind) }),
                repoRoots: () => [gitToplevelSync(p.cwd)],
                ...(workflowThreadOf ? { workflowThreadOf } : {}),
              };
            }),
        ],
      }),
    );
  }
  // 2.2.8 (M36 `ff7ootuy`, `u2lce1e8`): the artifact kinds are the singulars of
  // the project's subjects with `artifact: yes`. A kind outside that set answers
  // `404 UNKNOWN_ARTIFACT_KIND` like any unknown kind.
  const artifactKinds = new Set(artifactKindsInProject(capabilities));
  if (artifactKinds.size > 0) router.use(
    '/artifacts',
    artifactsRouter({
      ...(artifactKinds.has('brief') ? { brief: briefService } : {}),
      ...(artifactKinds.has('patch') ? { patch: patchService } : {}),
      ...(artifactKinds.has('plan') ? { plan: planService } : {}),
      pageVersions,
      chat: chatService,
      // 2.2.8 (M36 `m36bind01`): a pin's context-type value comes from this registry's row cells.
      contextTypes,
    }),
  );
  // 2.1.158 (M05 `vazt6j8g`): the project's key from the transitional slot-DB
  // store — read, discard, adopt. The workspace key's own routes are mounted
  // once per process, outside the project prefix (`/api/workspace/agent-credentials`).
  router.use('/agent-credentials', projectAgentCredentialRouter({ db: db.handle, workspace: agentCredentialService }));
  router.use('/chat', chatRouter(agentDeps));
  router.use(errorHandler);

  // ── M40 phase B: BINDINGS ─────────────────────────────────────────────────
  // Every registry source above is mounted; now the build hook binds the
  // reactions each root's kind selected (definitions carry their phase and,
  // where it matters, an `after`). Order is enforced by the runtime at dispatch
  // time, not by the order of these lines. There are no wildcards on `source`,
  // so the registry is iterated here explicitly.
  // M17 capture — a serializer for every root selecting `m17-capture`.
  // 2.2.20 (M02 `m02multidir`): only the roots in the registry — `pages` and the
  // PRESENT `plans` / `briefs` / `patches`.
  const captureSerializers = captureSerializersOf(rootRegistry, serializerByRootId);
  const versionCapture = new FileVersionCapture(pageVersions, captureSerializers, (scope, source, relPath) =>
    deps.watchRuntime.peekActor(scope, source, relPath),
  );
  // M06 write-back per source: a root whose kind also selects the section
  // indexer mints through that indexer (global scope, checked in `section_index`); any
  // other kind selecting the reaction (plans) gets the artifact injection —
  // anchors for `edits[]` addressing, unique per file, never indexed. Decided by
  // what the KIND selects, never by an id; a kind with neither path fails the
  // build here rather than the first file event at dispatch.
  const suppressFn = (source: string, relPath: string): void => w.suppress(source, relPath);
  const pageAnchorInjection = sectionIndexer.anchorInjectionSubscriber(suppressFn);
  const anchorInjectionBySource = new Map<string, ReactionHandler>();
  for (const root of rootRegistry.selecting('m06-anchor-injection')) {
    const source = sourceByRootId.get(root.id)!;
    if (kindSelects(root.kind, 'm06-section-indexer')) {
      anchorInjectionBySource.set(source, pageAnchorInjection);
      continue;
    }
    const mount = artifactMounts.get(ARTIFACT_KIND_OF_ROOT_KIND[root.kind as ArtifactRootKind]);
    if (!mount) {
      throw new Error(`root kind '${root.kind}': m06-anchor-injection has no write-back for root '${root.id}'`);
    }
    anchorInjectionBySource.set(source, artifactAnchorInjectionSubscriber(mount.kind, mount, suppressFn));
  }

  // ── 2.1.8 step 4: bind the reactions each root's KIND selected, plus the base
  // `m02-file-changed` (bound on every root; no kind opts out). Explicit
  // iteration of the registry — there are no wildcards on `source`. An unknown
  // reaction id or an unmounted source throws (fail-fast).
  const reactionBinder = new ReactionBinder<CoreReactionContext>(w, {
    ws,
    frontmatterIndexer: pagesFrontmatterIndexer,
    anchorInjectionFor: (source) => {
      const sub = anchorInjectionBySource.get(source);
      if (!sub) throw new Error(`[m06] no anchor injection for source '${source}'`);
      return sub;
    },
    sectionIndexer,
    todosIndexer,
    linkIndexer: pagesLinkIndexer,
    versionCapture,
    entityIndexer,
    releaseIndexer,
    sidebarReducer: sidebarAccordions,
  });
  // Each binding carries the registry entry's id as the reaction's input — the
  // `rootId` the reactions key their state `(rootId, path)` on.
  // 2.1.89 (L19 `Moduł wymaga`, L7): a reaction of a module the capability set
  // does not mount (M06 / M08 / M14 without `pages`) is not bound on any root.
  bindRegistryReactions(rootRegistry, sourceByRootId, moduleGatedBinder(reactionBinder, capabilities), namespaceByRootId);
  // 2.1.9: the reducer roots' full rebuild — "budowa ProjectContext". It does not
  // block the project: until it lands, a reducer root is served the `accordion`
  // fallback; a result differing from the predecessor context's array emits
  // `sidebar:accordions-changed`.
  /**
   * 2.1.17 (M33 L11) — the context's fire-and-forget boot work (the sidebar
   * rebuild, the section/todos/link indexers' initial passes, the file-version and
   * frontmatter baselines). Nothing here awaits it — serving does not wait on
   * these — but it is collected so `bootSettled` can say when it is over: the
   * plugin test harness waits on it before it hands a project out and before it
   * removes the project's directory, so no boot pass runs (and logs) against a
   * directory that is gone.
   */
  const bootWork: Promise<unknown>[] = [];
  /**
   * 2.1.60 (M31 `m31ctx001`): a checkpoint once the boot passes run — the
   * shutdown aborted the build: the passes settle first (so the partial
   * build's cleanup closes no handle under them), then the build rejects.
   */
  const interrupted = async (): Promise<void> => {
    if (!deps.signal?.aborted) return;
    await Promise.allSettled(bootWork);
    deps.signal.throwIfAborted();
  };
  bootWork.push(sidebarAccordions.rebuildAll().catch((err) => {
    console.warn('[m02] sidebar accordions initial build failed:', (err as Error).message);
  }));

  // M33 phase 3: overlay mount + reload, AFTER the root-registry build hook
  // (M31 build order: the L13 implementor's mounts and bindings, then M33).
  // Only when the trust gate lets the mount exist at all. Invalidating THIS
  // context retires it and the rebuilt context mounts its own source, so a
  // retired-but-not-yet-disposed context (in-flight turn) cannot keep
  // re-invalidating the projectId the new context now owns — dispose unmounts
  // this source.
  if (overlayMounted) {
    // M33 declares the excluded subtrees of its source (2.1.60).
    w.mountSource({ source: PLUGINS_OVERLAY_SOURCE, dir: projectPluginsDir(cwd), exclude: isExcludedSubtree });
    let overlayFired = false;
    const onOverlayChange = (relPath: string): void => {
      // Fire ONCE. Invalidating this context retires it, and the rebuilt context
      // mounts its own overlay source — but a retired context with an in-flight
      // turn is not disposed for a while, and every further save here would keep
      // invalidating the projectId its replacement now owns, destroying the
      // context the user is actually browsing. Unmounting stops that dead.
      if (overlayFired) return;
      overlayFired = true;
      void w.unmountSource(PLUGINS_OVERLAY_SOURCE);
      const abs = path.join(projectPluginsDir(cwd), relPath);
      const pkgs = affectedOverlayPackages(projectPluginsDir(cwd), [abs]);
      deps.onContextConfigChanged?.();
      // Broadcast only for changes attributable to a package — no empty-name
      // event when a change doesn't map to a plugin dir.
      for (const pkg of pkgs) {
        ws.broadcast({
          kind: 'plugin:reloaded',
          name: pkg,
          version: overlayVersionByPkg.get(pkg) ?? '',
          tier: 'overlay',
        });
      }
    };
    w.subscribe(
      PLUGINS_OVERLAY_SOURCE,
      { onChange: (_s, _src, relPath) => onOverlayChange(relPath), onUnlink: (_s, _src, relPath) => onOverlayChange(relPath) },
      { id: 'm33-overlay-reload', phase: 'reload' },
    );
  }


  // The boot rebuild dispatches no reaction chain for these files, so the
  // `write-back` phase never runs — `indexAll(suppress)` runs `m06-anchor-injection`
  // before the indexer, file by file, or the anchors would never reach the .md files.
  /**
   * 2.0.0 — an EMPTY `section_index` at boot is not a fresh one. Migration 054
   * empties the table (every row was computed under the old boundaries), and a
   * section write that ran before the first rebuild finished would resolve its
   * anchor against nothing. So the projection starts globally stale — section
   * writes answer `INDEX_STALE` — and the boot pass below clears it, because the
   * marking predates its token. A rule over the index's state rather than a
   * special case for one migration: any empty index at boot is repaired the
   * same way, and costs nothing once the pass is done.
   */
  const indexedRows = (db.handle.prepare('SELECT COUNT(*) AS n FROM section_index').get() as { n: number }).n;
  if (indexedRows === 0) projectionStatus.markStale(PROJECTION_IDS.sections);
  const sectionsBootPass = projectionStatus.beginRebuild();
  // 2.1.60: the background build indexes the pages as they are on disk — no
  // anchor is minted into a file (`indexAll` without `suppress` writes nothing).
  bootWork.push(sectionIndexer
    .indexAll(noProjectWrites ? undefined : (source, relPath) => w.suppress(source, relPath))
    /**
     * `finishRebuild`, not `markFresh` — the boot rebuild is slow and mounts are
     * already live, so a reaction can fail on some page while it runs. Clearing
     * everything at the end would erase a failure this pass never covered; the
     * token clears only what predates it.
     */
    .then(() => projectionStatus.finishRebuild(PROJECTION_IDS.sections, sectionsBootPass))
    .catch((err) => {
    console.error('[section-indexer] initial indexAll failed:', err);
    /**
     * 0.2.77 — a boot rebuild that rejected used to be a log line and nothing
     * more, which is the worst of the three ways a projection goes stale: the
     * index is empty or half-built, and every read answers off it as if it were
     * whole. A failed FULL rebuild has no single artifact to blame, so the
     * marking is global.
     */
    projectionStatus.markStale(PROJECTION_IDS.sections);
  }));

  const todosBootPass = projectionStatus.beginRebuild();
  bootWork.push(todosIndexer
    .indexAll()
    .then(() => projectionStatus.finishRebuild(PROJECTION_IDS.todos, todosBootPass))
    .catch((err) => {
      console.error('[todos-indexer] initial indexAll failed:', err);
      // Marked, but M08 never REFUSES a read: `line`/`col`/`anchor` on a
      // `TodoHit` are navigation targets, not write addresses, so the cost of
      // staleness here is a wrong count or a wrong jump — a view, never content.
      projectionStatus.markStale(PROJECTION_IDS.todos);
    }));

  const pageLinksBootPass = projectionStatus.beginRebuild();
  bootWork.push(pagesLinkIndexer
    .indexAll()
    .then(() => projectionStatus.finishRebuild(PROJECTION_IDS.pageLinks, pageLinksBootPass))
    .catch((err) => {
      console.error('[pages-link-indexer] initial indexAll failed:', err);
      projectionStatus.markStale(PROJECTION_IDS.pageLinks);
    }));

  // M17: initial sync of file_version. For each markdown file with no captured
  // version — or whose latest captured version is a `delete` tombstone while the
  // file is back on disk — write an `op = 'create'` baseline. The latter case
  // covers delete+recreate that happened while the server wasn't watching
  // (server down, `git checkout` between restarts): without this, the phantom
  // `delete` stays the latest row and release diffs show the page as removed.
  bootWork.push((async () => {
    // 2.1.9: the facades of the roots whose kind captures `file_version` and is
    // not an artifact kind (those have their own baseline pass just below).
    const artifactRootIds = new Set([...artifactMounts.values()].map((m) => m.rootId));
    for (const rt of rootRuntimes) {
      if (!kindSelects(rt.kind, 'm17-capture') || artifactRootIds.has(rt.root.id)) continue;
      try {
        const files = await rt.pages.listMarkdownFiles();
        for (const relPath of files) {
          const latest = pageVersions.getLatestForPath(relPath, undefined, rt.root.id);
          if (latest && latest.op !== 'delete') continue;
          await pageVersions.recordVersion(relPath, 'create', 'filesystem', undefined, rt.serializer, rt.root.id);
        }
      } catch (err) {
        console.warn(`[file-version] initial sync failed for root '${rt.root.id}':`, (err as Error).message);
      }
    }
  })());

  // Initial sync of the plans/briefs/patches system roots (`m17-capture` baseline) + the frontmatter indexer.
  bootWork.push((async () => {
    for (const m of artifactMounts.values()) {
      try {
        const files = await m.store.listMarkdownFiles();
        for (const relPath of files) {
          if (pageVersions.hasAny(relPath, m.rootId)) continue;
          await pageVersions.recordVersion(relPath, 'create', 'filesystem', undefined, m.serializer, m.rootId);
        }
      } catch (err) {
        console.warn(`[file-version] ${m.rootId} initial sync failed:`, (err as Error).message);
      }
    }
    try {
      const pass = projectionStatus.beginRebuild();
      await pagesFrontmatterIndexer.indexAll();
      projectionStatus.finishRebuild(PROJECTION_IDS.frontmatter, pass);
    } catch (err) {
      console.warn('[pages-frontmatter-indexer] initial sync failed:', (err as Error).message);
      // Flagged, never refusing — a frontmatter record is `{ rootId, path,
      // frontmatter }`, whose key the WRITER supplied. It carries no coordinates
      // into the file, so there is nothing here to address a bad write with.
      projectionStatus.markStale(PROJECTION_IDS.frontmatter);
    }
  })());

  // M29: entity store boot. (1) one-time DB→text export for pre-M29 projects
  // whose entities live only in SQLite; (2) rebuild the derived index from the
  // committed files. Awaited BEFORE the context serves — the app is
  // entity-centric, so serving REST/MCP before the index is ready would 404 /
  // return empty.
  //
  // 2.1.8: "the `entities` root directory exists" is read as "the root carries
  // text" (entity files or `tags.json`) — activation mkdirs every registry root
  // (M31 bootstrap) before this runs, so the bare directory is always there.
  try {
    const { fileEntityCount, hasTagsFile, dbEntityCount } = entityBootCounts ?? readEntityBootCounts();
    const filesPresent = fileEntityCount > 0 || hasTagsFile;

    // 2.1.77 (M01 `hbib9dy0`): a project without `entities` has no step 8 —
    // no entity store is bootstrapped and nothing is exported.
    // 2.2.20 (M29 `m29mig001`): both branches of migration B — the one-time
    // export and the divergent-text backup — run only with the subject
    // `entities`; the root dir is the registry's (`entitiesRootDir`). A
    // project without it (codebase) leaves a stale `.claude4spec/entities`
    // and a non-empty legacy table alone: no export, no mkdir, no backup.
    if (!filesPresent && dbEntityCount > 0 && capabilities.has(ENTITIES)) {
      // Pre-M29 project: entities live only in SQLite → export to text once.
      console.log(`[m29] exporting ${dbEntityCount} entities DB→text into ${entitiesRootDir} ...`);
      exportingToText = true;
      backupDbBeforeMigration(dbSlotDir);
      for (const type of rawReader.listTypes()) {
        if (!pluginHost.getEntity(type)) continue;
        // 0.2.11: the extra `isRawEntityType` narrowing here is gone. It was
        // added when the M29 store laid out one directory per CORE type and
        // accepted only those; the store now derives its directories from the
        // registry (`<type>/<slug>.json` for every active type), so restricting
        // the one-time DB→text export to seven literals would silently drop a
        // plugin type's entities from the very migration meant to rescue them.
        for (const slug of rawReader.listSlugs(type)) entityStore.persist(type, slug);
      }
      entityStore.persistTags();
      exportingToText = false;
    } else if (capabilities.has(ENTITIES) && filesPresent && dbEntityCount > 0 && fileEntityCount !== dbEntityCount) {
      // Edge (brief migrt001 §3): committed files differ from a non-empty DB
      // (e.g. a git pull dropped/added entities). Files win on rebuild — back up
      // the derived DB first so the prior index is recoverable.
      console.warn(
        `[m29] entity file count (${fileEntityCount}) != DB count (${dbEntityCount}); rebuilding from files (db backed up)`,
      );
      backupDbBeforeMigration(dbSlotDir);
    }

    /**
     * 0.2.4 — before the rebuild, never after.
     *
     * The rebuild reads the files and projects their timestamps into the
     * columns. Running the backfill afterwards would mean the rebuild had
     * already minted a fresh "now" for every pre-0.2.4 entity, and the backfill
     * would then be writing files that disagree with the index it just built.
     * It also has to come after the DB→text export above, since that export is
     * what creates the files this walks.
     *
     * Idempotent by construction: a project whose files already carry both
     * fields short-circuits before any `git` spawn, so this costs one directory
     * walk per boot forever after.
     */
    // 2.1.60: skipped by the background build — it was refused above when a
    // file lacked its timestamps, so there is nothing to stamp.
    if (!noProjectWrites && capabilities.has(ENTITIES)) {
      try {
        const { unwritten } = backfillEntityTimestamps(db.handle, entityStore, cwd, entitiesRootDir, isActiveEntityType);
        if (unwritten > 0) incompleteMigrations.push(MIGRATION_UNSTAMPED_ENTITIES);
      } catch (err) {
        // Logged here; the files it left unstamped fail this build further down
        // (the migration-to-text check after the release backfill), with its cause.
        console.warn('[timestamp-backfill] skipped:', (err as Error).message);
        incompleteMigrations.push(MIGRATION_UNSTAMPED_ENTITIES);
      }
      timestampBackfillRan = true;
    }

    /**
     * The token is taken BEFORE `indexAll`, and closing the pass with it does not
     * undo what the rebuild itself marked: a rebuild that skipped a declared
     * type's table marks that TYPE stale from inside, and a blanket `markFresh`
     * here would erase the very fact it just recorded.
     */
    const pass = projectionStatus.beginRebuild();
    await entityIndexer.indexAll({ persistUpgrades: !noProjectWrites });
    projectionStatus.finishRebuild(PROJECTION_IDS.entities, pass);
  } catch (err) {
    console.error('[entity-indexer] boot indexAll failed:', err);
    projectionStatus.markStale(PROJECTION_IDS.entities);
    // The DB→text export broke off: entities are still held only in the database.
    if (exportingToText) incompleteMigrations.push(MIGRATION_DB_ONLY_ENTITIES);
  }
  await interrupted();
  // M29: enable tags.json persistence only AFTER the boot rebuild, so any
  // auto-created tag during indexAll does not write files mid-rebuild.
  tagsService.setEntityStore(entityStore);
  // M29: enable slug-rename propagation into entity files — the rename is fanned
  // out to one listener per module, generated from that module's `ref` flags.
  // After indexAll, so the index is consistent before any listener reads it.
  referencesService.setPluginHost(pluginHost);

  // W13-14 (brief §13.4; 0.1.119 Migration C before it): every spec_release row
  // without its `<slug>.json` in the `releases` root — a legacy row without a
  // slug, or a row whose file is missing — gets its file from the row
  // (`release-backfill.ts`). MUST run before releaseIndexer.indexAll() just
  // below, so a backfilled row is picked up as a normal file-backed release.
  // Idempotent (a later activation changes no file), never overwrites a file
  // that differs from its row (it warns), never touches `release_id` on
  // entity_version / file_version. The background build writes nothing into
  // the project, so it leaves this to the activation.
  /** Rows the backfill could not handle (logged); an unexpected throw counts as one. */
  let releaseBackfillFailed = false;
  if (!noProjectWrites) {
    try {
      const report = backfillReleaseFiles({
        db: db.handle,
        store: releaseFileStore,
        pagesKindRootIds,
        backupDb: () => backupDbBeforeMigration(dbSlotDir),
      });
      // Conflicts are not failures: the file exists and is kept on purpose.
      releaseBackfillFailed = report.failed.length > 0;
    } catch (err) {
      releaseBackfillFailed = true;
      console.error('[release-backfill] boot migration failed:', err);
    }
  }
  /**
   * 2.1.60 (carried U3 rev-0001): the build with writes leaves no migration to
   * text half done. The background build stops at «needs activation» on
   * {@link pendingTextMigrations}, so one the activation could not complete (a
   * release without a free slug, an entity file whose timestamps could not be
   * written, a failed DB→text export) would keep the project there forever: it
   * is this build's error instead — the error state, its cause in
   * `PROJECT_BUILD_FAILED`. Derived from the write steps' own outcomes.
   * The boot passes already running settle first, so the partial build's
   * cleanup closes no handle under them.
   */
  if (!noProjectWrites) {
    // A release row the backfill above left without a slug — one cheap SELECT.
    if (releasesWithoutSlugPending()) incompleteMigrations.push(MIGRATION_RELEASES_WITHOUT_SLUG);
    // A slugged row whose file the backfill could not write (its report), or
    // any row still without its file.
    if (
      (releaseBackfillFailed && !incompleteMigrations.includes(MIGRATION_RELEASES_WITHOUT_SLUG)) ||
      releasesWithoutFilePending()
    ) {
      incompleteMigrations.push(MIGRATION_RELEASES_WITHOUT_FILE);
    }
    // The timestamp backfill never ran (the entity boot broke off before it):
    // only then is its outcome unknown and the store walked to learn it.
    if (!timestampBackfillRan && capabilities.has(ENTITIES) && entityTimestampsPending(entityStore, isActiveEntityType)) {
      incompleteMigrations.push(MIGRATION_UNSTAMPED_ENTITIES);
    }
    if (incompleteMigrations.length > 0) {
      await Promise.allSettled(bootWork);
      throw new Error(
        `the migration to text could not complete (${incompleteMigrations.join(', ')}) — see the server log for the failed writes`,
      );
    }
  }

  // 0.1.118: boot rebuild of the spec_release derived cache from the `releases` root.
  // Order relative to the entity rebuild doesn't matter (independent tables).
  try {
    const pass = projectionStatus.beginRebuild();
    await releaseIndexer.indexAll();
    projectionStatus.finishRebuild(PROJECTION_IDS.releases, pass);
  } catch (err) {
    console.error('[release-indexer] boot indexAll failed:', err);
    // The release cache does not divide into artifacts — list and detail are one
    // thing — so its only scope is global.
    projectionStatus.markStale(PROJECTION_IDS.releases);
  }
  await interrupted();
  // 2.1.49 (M17 m17ui001): from here on the store's own writes announce
  // `file:changed` in the `releases` root, so open tabs refresh the release list
  // (M49). Wired after the boot backfill and rebuild above: nothing listens while
  // the context is being built, so those writes announce nothing.
  releaseFileStore.ws = ws;

  /**
   * 0.2.77 — the manual rebuild button's entry points: each projection's OWN full
   * recompute, the same one that runs at context build. Registered here because
   * this is the only place that holds all six owners at once.
   */
  projectionStatus.registerRebuild(PROJECTION_IDS.sections, async () => {
    await sectionIndexer.indexAll((source, relPath) => w.suppress(source, relPath));
  });
  projectionStatus.registerRebuild(PROJECTION_IDS.todos, () => todosIndexer.indexAll());
  projectionStatus.registerRebuild(PROJECTION_IDS.pageLinks, () => pagesLinkIndexer.indexAll());
  projectionStatus.registerRebuild(PROJECTION_IDS.frontmatter, () => pagesFrontmatterIndexer.indexAll());
  projectionStatus.registerRebuild(PROJECTION_IDS.entities, () => entityIndexer.indexAll());
  projectionStatus.registerRebuild(PROJECTION_IDS.releases, () => releaseIndexer.indexAll());

  // NOTE: mounts are live from the moment `mountSource` runs (M40 phase A). The
  // boot export/rebuild below therefore writes through the entity store's
  // `suppress()` primitive, which is what keeps a bulk rebuild from re-entering
  // its own indexer.

  // Metadata only — no source read (a `project-exposed` style is read live, and an
  // unreachable one is absent: no title, no style).
  const initialStyleMeta = initialWritingStyle
    ? skillRegistry.listSelectable().find((m) => m.slug === initialWritingStyle)
    : undefined;
  const writingStyle = initialStyleMeta ? { slug: initialStyleMeta.slug, title: initialStyleMeta.title } : null;

  return {
    projectId,
    projectType: projectTypeResolved.entry.slug,
    capabilities,
    contextTypes,
    cwd,
    workspace,
    router,
    db,
    pluginHost,
    overlayRecords,
    crud: crudFacade,
    serialization: serializationEngine,
    ws,
    activeAdapters,
    pendingInputs,
    writingStyle,
    hasInFlightTurn: () => activeAdapters.size > 0,
    mcpSurfaceDeps,
    readExposedSkill,
    // 2.1.103 (M05 `nue74ncb`): the server-side turn, over this context's turn deps.
    openThreadAndRunTurn: (input: OpenThreadAndRunTurnInput) => openThreadAndRunTurn(agentDeps, input),
    // 2.1.193 (M46 `4sbakmtp`): a turn delegated into this project runs on these deps.
    agentTurnDeps: agentDeps,
    // M05 (`7eom6hnt`, `8yf0ktv2`): the wake turn is a server-ordered turn in the existing thread.
    deliverDispatchMessage: (input: DeliverDispatchInput) =>
      deliverDispatchMessage(
        {
          chatService,
          activeAdapters,
          startTurn: (threadId, prompt, onTurnRegistered) =>
            openThreadAndRunTurn(agentDeps, {
              thread: { threadId },
              prompt,
              firstMessagePersisted: true,
              onTurnRegistered,
            }),
        },
        input,
      ),
    gitService,
    releaseService,
    // 2.1.149 (M55 `7afo6tc0`): `run_remote` over this repository, for the workspace's continuation route.
    ...(runRemoteDeps ? { runRemoteDeps } : {}),
    // 2.1.110 (M56 `spu71m1a`): the acceptance of another project's Run shadow labels its plan files here.
    markOrigin: headChangeOriginMarker(w, () => headChangeMounts, 'agent'),
    // 2.1.134 (M66 `vhzwphy5`): the run file's record store of this context, for a run of an earlier one.
    runFileStoreFor: ownRunFileStoreFor,
    // 2.1.139 (endpoint `get-api-workflow-run-locks`): a run's workflow thread in this project, for a sibling's read.
    workflowThreadOf: (runPath: string) => chatService.findWorkflowThreadByRunPath(runPath),
    // 2.1.193 (M66 `vk0kul02`): this project's runs, for `dispatch-tools` of any project's turn.
    ...(workflowRunsAgentChannel ? { workflowRunsAgentChannel } : {}),
    // 2.2.43 (M66 `vzidc3ls`): where a head of this project's start queue starts, for the workspace's dequeue.
    ...(workflowDequeueContext ? { workflowDequeueContext } : {}),
    // 2.1.161 (endpoint `get-api-workspace-workflow-runs`): this project's local runs, for the workspace's list.
    ...(workflowRunsSource ? { workflowRunsSource } : {}),
    // 2.1.167 (M31 `bblc0pf2`): the executor the read tools of this project's turns share.
    crossProjectReader,
    // 2.1.167 (M13 `gpp6cy0t`): this project as the target of another project's entity reads.
    ...(hasEntities ? { entityReads: { host: pluginHost, discovery } } : {}),
    // 2.1.121 (M64 `d6q5w2hz`): a project with `pages` is a specification another
    // project's agent may read at its releases; its briefs and the loop's writes
    // only with `briefs` (M65).
    ...(hasPages
      ? {
          specProjectReads: {
            ...(hasBriefs ? { briefs: briefService } : {}),
            release: { releaseService, roots: () => rootRegistry.pages() },
            // 2.1.118 (M64 `ygpbjnpf`, `m64-requires-m39`): the current state, read by
            // this project's M39 core (its freshness gate included), entity sizes from their files.
            current: {
              discovery,
              // Every section of a page, without the agent budget of `get_page_outline`,
              // through the same freshness gate (`currentPageSections`).
              pageSections: currentPageSections({ projectDir: cwd, roots: effectiveRoots, projectionStatus }),
              entityTypes: () => (hasEntities ? pluginHost.listEntities().map((m) => m.type) : []),
              entityFileSize: async (type: string, slug: string) => {
                try {
                  return (await fs.promises.stat(path.join(entityStore.root, entityStore.relPathFor(type, slug)))).size;
                } catch {
                  return null;
                }
              },
            },
            // 2.1.103 (M65 `q1eqh2kp`): the writes a Codebase project calls here.
            // 2.2.20 (M23 `m23mcp01`): `create-patch` only with the subject `patches`
            // (absent → `SPEC_PROJECT_UNAVAILABLE`); the brief's mark needs `briefs`.
            writes: {
              ...(hasPatches
                ? {
                    createPatch: (input: { release: string; desc: string; patchKind: string; body: string; createdBy: string }) =>
                      createPatchOperation(patchWriteDeps, input, input.createdBy),
                  }
                : {}),
              ...(hasBriefs
                ? {
                    markBriefImplemented: async (briefPath: string) => {
                      await briefService.updateFrontmatter({ path: briefPath, patch: { implemented: true }, changedBy: 'agent' });
                    },
                  }
                : {}),
            },
          },
        }
      : {}),
    bootSettled: Promise.allSettled(bootWork).then(() => undefined),
    // M31 dispose sequence: turn registries → this scope's mounts → MCP
    // factories → room → db handle.
    dispose: async (opts?: ContextInvalidation) => {
      // 2.1.134 (M66 `vhzwphy5`): no run writes its file through this context's store any more.
      runFileStoresLive = false;
      /**
       * The turn registries are context-lifetime state keyed by `threadId`, and
       * until now nothing released them: dispose closed the db and left every
       * entry in place. That was safe only by accident — `ProjectContextCache`
       * refuses to dispose a retired context with an in-flight turn, so the
       * leak was covered by somebody else's guard rather than by this module's
       * own cleanup. The two paths that ignore that guard, `retire()` (project
       * purge) and `disposeAll()` (process shutdown), disposed underneath a
       * running turn, whose `finally` then mutated a disposed context and wrote
       * through a closed handle.
       *
       * Aborting first is what makes the sweep safe rather than merely tidy: the
       * adapter raises AdapterAbortError, the turn's own `finally` finalizes its
       * streaming rows, and the pending user-input promises reject instead of
       * hanging forever on a project that no longer exists.
       *
       * AWAITED, because that `finally` is asynchronous: `abort()` starts the
       * unwinding and returns, so an unawaited sweep would reach `db.close()`
       * below while the finalization writes were still in flight — a narrower
       * version of the same bug, not a fix for it. The wait is bounded inside
       * `abortAllTurns`; a turn that outlives the grace window is logged and
       * disposed around, which is where this code stood before.
       */
      await abortAllTurns(activeAdapters, pendingInputs);
      // M05 (`zyaxeyh8`): the release of the context drops every pending grace
      // period — after the turns unwound, whose settles may have scheduled one.
      threadAttention.dispose();
      // 2.1.60: an entity rebuild in flight (a manual projection rebuild) ends
      // between its slices without committing through the handle closed below.
      entityIndexer.dispose();
      // One call retires every mount and subscription of THIS context —
      // pages, artifacts, entities, releases and the plugin overlay — and settles
      // its pending debounce timers. `scope: 'process'` mounts (the base plugin
      // pool) and other contexts' mounts are untouched. This also closes the
      // pre-0.2.10 gap where `releasesWatcher` was never closed on dispose.
      await w.dispose();
      // Criterion 13.3-06 (M29 `m29l10001`): the fire-and-forget boot passes
      // (sidebar rebuild, section/todos/link indexers, baselines) write through
      // the slot handle too. They settle before `db.close()` below, so no pass
      // reaches the index db after dispose — once dispose resolves, nothing of
      // this context touches the file and it (with its -wal/-shm) can be deleted.
      await Promise.allSettled(bootWork);
      pluginHost.clearMcpFactories();
      // An open MCP connection holds the surface composed from this context
      // until its next request — dropped here, so an idle session does not
      // keep the released context reachable (carried U6 rev-0001). Only the
      // sessions still on THIS context: one re-synced to the successor keeps it.
      mcpRouter?.releaseSurfaces();
      // 2.1.9 (M52 L10): the context-scoped write channel is released explicitly.
      specSkillTools.dispose();
      // M33 phase 2: drop references to dynamically imported project-local
      // modules (next rebuild re-imports), alongside the MCP factory release.
      // ASSUMPTION:dev-0005 — the overlay has no reload pipeline of its own (its
      // change IS a context rebuild), so this dispose runs the overlay plugins'
      // `onUnregister`; the base tier's records are never touched here (M13 `m13plenv`).
      overlayResult?.dispose();
      gateway.closeRoom(projectId, opts?.reason);
      db.close();
    },
  };
}
