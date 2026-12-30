// M51 — host modules register their XML tags at process start.
import '../shared/xml-markup/host-tags.js';
import express, { type Express } from 'express';
import { createServer as createHttpServer, type Server as HttpServer } from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import fs from 'node:fs';
import { WsGateway } from './ws/gateway.js';
import { createRoomBroadcaster } from './ws/watch-broadcaster.js';
import { FileWatchRuntime } from './fs/watcher.js';
import { PLUGINS_BASE_SOURCE } from './fs/sources.js';
import { isExcludedSubtree } from './fs/watch-ignore.js';
import { type WorkspaceRegistry, DEFAULT_WORKSPACE_PORT } from './workspace/registry.js';
import { ActivatedProjects, activatingBuild, backgroundBuild, bootstrapProject } from './workspace/bootstrap.js';
import { readPeerConfigSummary } from './workspace/peer-config.js';
import { checkRequest, hostOriginGuard } from './http/host-origin-guard.js';
import { effectiveBindHost, localServerUrl } from '../core/workspace/network.js';
import { buildProjectContext } from './workspace/project-context.js';
import { ProjectContextCache } from './workspace/context-cache.js';
import { projectDispatchMiddleware } from './workspace/middleware.js';
import { projectTypesRouter, workspaceRouter } from './workspace/routes.js';
import type { ProjectRecord, WorkspaceRecord } from './workspace/types.js';
import { resolveSpaRoute, spaDocument, type SpaResolution } from './workspace/spa-route.js';
import { PluginRegistryImpl } from './core/plugin-host/registry.js';
import { hostCapabilityRegistry, hostSubjectRegistry } from './project-types/capabilities.js';
import { cleanOrphanedOutputDirs } from './project-commands/output-store.js';
import { assertHostRootKindSubjects } from './roots/kind-subjects.js';
import { hostProjectTypeRegistry, type ProjectTypeRegistry } from './project-types/registry.js';
import { DEFAULT_PROJECT_TYPE } from './config.js';
import { CONTEXT_TYPE_ROWS, validateContextTypeRegistry } from './services/context-types/registry.js';
import { assertRequirementDeclarations } from './project-types/module-requirements.js';
import { validateWorkflowNodeTypeRegistry } from './workflows/node-types.js';
import { BUILTIN_SUBAGENTS } from './services/chat-context.js';
import { CATALOG } from './operations/catalog.js';
import { registerCoreOperations } from './operations/core-operations.js';
import { installInactiveConfigKeys } from './settings/inactive-config-keys.js';
import { logRefRegistrationWarnings, refRegistrationWarnings } from './core/plugin-host/ref-warnings.js';
import { loadBuiltinEnvelopes, loadWorkspacePlugins } from './core/plugin-host/loader.js';
import { reloadBasePackages } from './core/plugin-host/base-reload.js';
import { basePackageLocator, workspaceNodeModulesDir } from './core/plugin-host/workspace-packages.js';
import { PREDEFINED_PLUGINS, resolvePluginPackages } from './workspace/registry.js';
import { invalidateOnConsentChange } from './workspace/consent-invalidation.js';
import { pluginsRouter } from './routes/plugins.js';
import type { FrontendBaseTier } from './core/plugin-host/frontend-assets.js';
import { errorHandler } from './routes/errors.js';
import { buildImportMap } from './core/plugin-host/runtime-shims.js';
import { discoverBuiltinEnvelopes, servableEnvelopes } from './core/plugin-host/builtin-envelopes.js';
import { RunnerHostStore, runnerHostRecordsOf } from './runner-hosts/host-records.js';
import { RunnerHostSupervisor } from './runner-hosts/supervisor.js';
import { runnerHostsRouter } from './routes/runner-hosts.js';
import { NO_REPOSITORY_RUN_GIT, workspaceRunsRouter } from './routes/workspace-runs.js';
import { workspaceProjectsRouter } from './routes/workspace-projects.js';
import {
  lazyWorkflowRunsReader,
  readRunsInContext,
  readRunsWithoutContext,
  workspaceWorkflowRunsRouter,
} from './routes/workspace-workflow-runs.js';
import { listRuns, type RunListDeps } from './runs/run-list.js';
import { isValidWorkflowRunId, readWorkflowRunFile, workflowRunAbsPath, workflowRunsRoot } from './workflows/run-file.js';
import { isLoopLockHeldBy } from './workflows/run-state.js';
import { WorkflowRunDispatch, readRunUpdateWithResumeEntry } from './workflows/run-dispatch.js';
import { WorkflowRunQueue } from './workflows/run-queue.js';
import { WorkflowRunDequeue } from './workflows/run-dequeue.js';
import { workflowRunDispatcherAdmission, workspaceAccessSourceOf } from './workflows/run-dequeue-checks.js';
import { gitToplevelSync } from './workspace/project-repo.js';
import { runUpdateFromFile } from './workflows/run-agent-channel.js';
import { deliverToDispatcher } from './services/dispatch-delivery.js';
import { SYSTEM_ROOTS } from '../shared/root-kinds.js';
import { remoteRunRegistry } from './runs/remote-run-registry.js';
import { RemoteRunWakeObserver } from './runs/remote-run-wake.js';
import { getRun } from './runs/run-read.js';
import { openWorkspaceDb } from './db/workspace-db.js';
import { gitRouter, gitShadowsRouter, reloadProjectsOfRepo, workspaceRepoRootOf } from './routes/git.js';
import { shadowDiffRouter } from './routes/shadow-diff.js';
import { workflowNodeTypesRouter } from './routes/workflow-node-types.js';
import { shadowConflictRouter } from './routes/shadow-conflict.js';
import { shadowFileDiffRouter } from './routes/shadow-file-diff.js';
import { shadowRejectRouter } from './routes/shadow-reject.js';
import { shadowAcceptRouter } from './routes/shadow-accept.js';
import { workspaceShadowRepos } from './routes/shadow-repo.js';
import {
  setWorkspaceGitServices,
  setWorkspaceRepoProjects,
  workspaceRepoProjectRoots,
  type GitService,
} from './services/git.js';
import { runHostsFromSupervisor } from './runs/run-remote.js';
import { RemoteAuthService } from './services/remote-auth.js';
import { remoteAccountRouter } from './routes/remote-account.js';
import { workspaceAgentCredentialRouter } from './routes/agent-credential.js';
import { RemoteSessionStore } from './services/remote-session-store.js';
import { WorkspaceAgentCredentialStore } from './services/workspace-agent-credential.js';
import { RemoteHttpClient, effectiveRemoteUrl } from './services/remote-http-client.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

export interface StartOptions {
  /**
   * The directory the launcher was run in (never a project: the start
   * registers none). Only the fallback of the package-root lookup for assets.
   */
  cwd: string;
  /**
   * The launcher's registry (migrated, `src/bin/launch.ts` `prepareStart`).
   * The server serves through it and never opens a second one, so the view's
   * read of a home's `workspace.json` is not repeated.
   */
  registry: WorkspaceRegistry;
  /**
   * 2.1.58 (M31 `ssn335r8`): the workspace VIEW, opened by `registry.openView`
   * before listen — `.claude4spec/.gitignore` ensured, `workspace.json` read
   * and validated once (a WorkspaceFileError refused the start already).
   * Process-lifetime: an outside change to the file applies from the next
   * start, this registry's own writes update it at once.
   */
  workspace: WorkspaceRecord;
  port?: number;
  /**
   * 2.1.0: listen address. Absent ⇒ the workspace's `bindHost` (loopback when
   * unset) — never "all interfaces" by accident.
   */
  host?: string;
  mode?: 'dev' | 'prod';
  /**
   * 2.1.58 (M01 `3ebblo1q`): the `--remote-url` start flag — the effective
   * remote address of the process for its lifetime, for every project of the
   * workspace, never written to a file. Absent ⇒ the M24 prod constant
   * (`effectiveRemoteUrl`, services/remote-http-client.ts). 2.1.142 (M24
   * `o65ffoym`): the remote-account service is one per process, so no
   * project's `config.json` takes part.
   */
  remoteApiUrl?: string;
}

export interface ServerHandle {
  url: string;
  port: number;
  shutdown: () => Promise<void>;
}

// M49: the process's default listening port — the same 4500 the workspace
// registry seeds (`DEFAULT_WORKSPACE_PORT`), so a caller that omits `port`
// lands where `c4s` looks for the server.
const DEFAULT_PORT = DEFAULT_WORKSPACE_PORT;

// M01: deterministyczny port. Przy zajetym porcie serwer NIE wskakuje juz na
// `port+1` — failuje z czytelnym bledem i niezerowym exit code. Powod: stały
// port workspace'u jest warunkiem discovery serwera przez `c4s ask`.
async function listenOrExit(server: HttpServer, port: number, host: string): Promise<number> {
  try {
    await new Promise<void>((resolve, reject) => {
      const onError = (err: NodeJS.ErrnoException) => {
        server.off('listening', onListening);
        reject(err);
      };
      const onListening = () => {
        server.off('error', onError);
        resolve();
      };
      server.once('error', onError);
      server.once('listening', onListening);
      server.listen(port, host);
    });
    // The port actually bound — the requested one, or the ephemeral port the OS
    // picked for `port: 0`.
    const address = server.address();
    return typeof address === 'object' && address ? address.port : port;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'EADDRINUSE') {
      console.error(
        `${host}:${port} is in use — stop the other instance or change the workspace port / pass --port`,
      );
      process.exit(1);
    }
    // 2.1.0: `--host` persists in the registry, so an address this machine
    // cannot bind (a typo, a DHCP address that moved) fails EVERY later start
    // too — say how to get back to loopback instead of dumping a stack.
    const code = (err as NodeJS.ErrnoException).code;
    if (code === 'EADDRNOTAVAIL' || code === 'ENOTFOUND' || code === 'EAI_AGAIN') {
      console.error(
        `cannot listen on ${host}:${port} (${code}) — the workspace's listen address is stored in ~/.claude4spec/workspaces.json; pass --host=<addr> to change it, or --host= to return to loopback`,
      );
      process.exit(1);
    }
    throw err;
  }
}

// M33 "Option B": inject the plugin import map into <head> statically (before any
// module script resolves), so a runtime plugin's bare imports (`react`, …) resolve
// to the host's singleton shims. Applied to every SPA page (workspace + project routes).
const IMPORT_MAP_SCRIPT = `<script type="importmap">${JSON.stringify({
  imports: buildImportMap(),
}).replace(/</g, '\\u003c')}</script>`;
function injectImportMap(html: string): string {
  return html.replace('<head>', `<head>${IMPORT_MAP_SCRIPT}`);
}

/**
 * The project identity (`{ id, name, type }`) a served document carries: the project of a `/p/<id>/…`
 * route (opening it records the workspace's last opened project and, for a
 * type the project-type registry knows, the last opened project of that type —
 * M31 `yj7fa9ph`), `null` on a workspace route, which has no project (M50
 * `1bd92aq2`).
 */
function documentIdentity(deps: SpaDeps, resolution: Exclude<SpaResolution, { kind: 'redirect' }>) {
  if (resolution.kind === 'workspace') return null;
  const { project } = resolution;
  const type = project.projectType ?? DEFAULT_PROJECT_TYPE;
  deps.registry.touchLastOpened(deps.workspace.name, project.id, deps.projectTypes.has(type) ? type : undefined);
  // M01 `c4sprjid`: `type` is the slug of the record's type copy, written
  // verbatim — an unknown slug too (M01 `u6mmds6k`).
  return { id: project.id, name: readPeerConfigSummary(project.cwd).name ?? project.id, type };
}

interface SpaDeps {
  registry: WorkspaceRegistry;
  workspace: WorkspaceRecord;
  /**
   * The project-type registry: only a known type gets its last-opened key, and
   * only a known slug has a `/type/<slug>` target (M31 `so413fxj`).
   */
  projectTypes: ProjectTypeRegistry;
  /** Only used to locate the repo root (vite config / dist assets). */
  startCwd: string;
}

async function mountDevVite(app: Express, deps: SpaDeps) {
  const { createServer } = await import('vite');
  const repoRoot = findRepoRoot(deps.startCwd);
  const vite = await createServer({
    configFile: path.join(repoRoot, 'vite.config.ts'),
    root: path.join(repoRoot, 'src/client'),
    server: { middlewareMode: true },
    appType: 'custom',
  });
  app.use(vite.middlewares);
  app.use('*', async (req, res, next) => {
    if (req.originalUrl.startsWith('/api') || req.originalUrl.startsWith('/ws')) return next();
    try {
      // req.path inside app.use('*') is the stripped mount path ('/') — the
      // route lives in originalUrl.
      const urlPath = (req.originalUrl ?? '/').split('?')[0]!;
      const resolution = resolveSpaRoute(deps.registry, deps.workspace, urlPath, deps.projectTypes);
      if (resolution.kind === 'redirect') return res.redirect(302, resolution.to);
      const htmlPath = path.join(repoRoot, 'src/client/index.html');
      let html = await fs.promises.readFile(htmlPath, 'utf-8');
      html = await vite.transformIndexHtml(req.originalUrl, html);
      html = injectImportMap(html);
      res
        .status(200)
        .set({ 'Content-Type': 'text/html' })
        .end(spaDocument(html, documentIdentity(deps, resolution)));
    } catch (err) {
      vite.ssrFixStacktrace(err as Error);
      next(err);
    }
  });
  return async () => { await vite.close(); };
}

function mountProd(app: Express, deps: SpaDeps) {
  const repoRoot = findRepoRoot(deps.startCwd);
  const clientDist = path.join(repoRoot, 'dist/client');
  // index:false — '/' must reach the catch-all (302 → /welcome), never a raw un-injected index.html.
  app.use(express.static(clientDist, { index: false }));
  app.use('*', (req, res, next) => {
    if (req.originalUrl.startsWith('/api') || req.originalUrl.startsWith('/ws')) return next();
    try {
      const urlPath = (req.originalUrl ?? '/').split('?')[0]!;
      const resolution = resolveSpaRoute(deps.registry, deps.workspace, urlPath, deps.projectTypes);
      if (resolution.kind === 'redirect') return res.redirect(302, resolution.to);
      const raw = injectImportMap(fs.readFileSync(path.join(clientDist, 'index.html'), 'utf-8'));
      res
        .status(200)
        .set({ 'Content-Type': 'text/html' })
        .end(spaDocument(raw, documentIdentity(deps, resolution)));
    } catch (err) {
      next(err);
    }
  });
  return async () => {};
}

function findRepoRoot(startFrom: string): string {
  let cur = __dirname;
  for (let i = 0; i < 8; i++) {
    if (fs.existsSync(path.join(cur, 'package.json'))) return cur;
    cur = path.dirname(cur);
  }
  return startFrom;
}

export async function startServer(opts: StartOptions): Promise<ServerHandle> {
  const cwd = opts.cwd;
  const mode = opts.mode ?? (process.env.NODE_ENV === 'production' ? 'prod' : 'dev');
  const portRef = { current: opts.port ?? DEFAULT_PORT };

  // M31: the DB lives in the workspace slot, not the project dir. The launcher
  // migrated the registry, selected the workspace and opened its view before
  // calling here — nothing of it is read again.
  const { registry, workspace } = opts;
  // 2.2.47 (M68 `edzces61`): the retained command outputs left by server
  // processes that no longer run are removed at process start.
  cleanOrphanedOutputDirs();
  // 2.2.8 (M77 `5vfx9tqw`, `v7127atc`): the subject registry is built and
  // validated first, before the root, switch, project-type and context-type
  // registries and before anything listens; a faulty subject throws
  // `SUBJECT_REGISTRY_INVALID`. Then (M57 `wd9engvy`, `rgkqgr2b`) the switch
  // registry over it: a duplicate, a name colliding with a subject id, an
  // undeclared requirement or a cycle throws `PROJECT_TYPE_REGISTRY_INVALID`.
  // The server does not start either way.
  hostSubjectRegistry();
  // 2.2.8 (brief §1.3, L13 `l13slice0`): the root kinds against it — every
  // kind names one declared subject, never shared; `ROOT_REGISTRY_INVALID`.
  assertHostRootKindSubjects();
  hostCapabilityRegistry();
  // 2.1.77 (M57 `5j5aunoy`, `91ci7cqx`): then the project-type registry — the
  // entries of M58/M59/M60, each validated against the capability registry and
  // the settings layer. A faulty entry throws `PROJECT_TYPE_REGISTRY_INVALID`.
  const projectTypes = hostProjectTypeRegistry();
  // 2.2.8 (M57 `rgkqgr2b`, brief §1.5): the context-type values' requirements
  // name only subjects and switches (the modules' and the settings fields' were
  // checked with the type registry); 2.2.26 (L19 `5r0h4h6i`): each parses in
  // the requirement grammar (`+` groups joined by `|`). A violation throws
  // `PROJECT_TYPE_REGISTRY_INVALID` and the server does not start.
  assertRequirementDeclarations(hostCapabilityRegistry(), { contextTypeRows: CONTEXT_TYPE_ROWS });
  // 2.1.88 (M44 `8rnqx0vu`): then the context-type registry, against the capability
  // set of every project type — exactly one `default` value, at most one
  // `consultation` value (pinned or unavailable posture; 2.1.151, M74 `t6h0l0p3`:
  // it may name the consultation server — the peer-turn gate of M44 `3f5ej79s`
  // blocks the chain), every own composition naming a recipe; 2.1.128 (M45
  // `uomqh1pu`): every row's `Subagent` naming a built-in definition of the host.
  // A violation throws `CONTEXT_TYPE_REGISTRY_INVALID` and the server does not start.
  // 2.2.8 (M44 `8rnqx0vu`, brief §3.4): every cell of `self` / `others` names a
  // declared subject and an action or a wildcard, every `except` entry a catalog
  // operation with a reason, `Wymaga` only subjects and switches; two cases are
  // logged as warnings, not thrown.
  registerCoreOperations();
  validateContextTypeRegistry(projectTypes.list(), undefined, Object.keys(BUILTIN_SUBAGENTS), {
    operationNames: CATALOG.list().map((op) => op.name),
  });
  // 2.1.142 (M66 `1et8bjvv`): the registry of workflow node types — every index row
  // with an entry and back, ports unique per type and none on a type of kind end,
  // a body on containers only, fragments closed and without `type`, waiting reasons
  // and body names unique and apart from the engine's. A violation throws
  // `WORKFLOW_NODE_TYPE_REGISTRY_INVALID` and the server does not start.
  validateWorkflowNodeTypeRegistry();
  // 2.1.77 (M26 `hozcm4w5`): the type first, then the keys — config.json reads
  // skip, and writes keep untouched, the keys of a capability the type lacks.
  installInactiveConfigKeys();
  const liveWorkspace = () => {
    const ws = registry.getWorkspace(workspace.name) ?? workspace;
    // The port actually bound wins over the stored default (`port: 0` binds an ephemeral one).
    return { ...ws, defaultPort: portRef.current };
  };

  const app = express();
  // 2.1.0: Host allowlist + Origin check BEFORE every route (and before the
  // project key is read). The WS upgrade runs the same check in the gateway.
  app.use(hostOriginGuard(liveWorkspace));
  app.use(express.json({ limit: '2mb' }));

  // DIAGNOSTIC (perf): true server-side handler duration per /api request. In dev
  // the app and Vite share one origin/event loop, so DevTools "Time" conflates
  // server time with browser connection-queue/stall — this log shows the real
  // handler ms. Gated on C4S_TIMING=1 so it's silent unless explicitly enabled.
  if (process.env.C4S_TIMING === '1') {
    app.use((req, res, next) => {
      if (!req.originalUrl.startsWith('/api')) return next();
      const startedAt = performance.now();
      res.on('finish', () => {
        const ms = Math.round(performance.now() - startedAt);
        console.log(`[timing] ${req.method} ${req.originalUrl} ${res.statusCode} ${ms}ms`);
      });
      next();
    });
  }

  // M31: process-immutable plugin catalog, populated exactly once.
  // 2.1.63 (M13 `mbladez6`) — the direct-registration tier is empty: `diagram`,
  // its last type, now arrives as a prebuilt built-in envelope. Every type the
  // host carries registers through the loader below.
  const pluginRegistry = new PluginRegistryImpl();
  // M33: load workspace-declared npm plugin packages onto the same catalog,
  // before any ProjectContext consolidates against it. Per-package failures are
  // isolated (skipped/failed records) — one bad plugin never crashes bootstrap.
  // 0.2.2 — tier (b) FIRST: built-in envelopes (built from source or prebuilt,
  // `dist/plugins/*` then `<hostRoot>/plugins/*`) register before node_modules
  // and before the workspace registry, so core code claims its types first; a
  // later base package contributing one of them is PLUGIN_TYPE_CONFLICT (2.1.63),
  // only a project overlay may shadow them. They sit outside the
  // `trustProjectPlugins` gate — they ship in the host package.
  const discoveredEnvelopes = discoverBuiltinEnvelopes();
  const envelopeLoad = await loadBuiltinEnvelopes(pluginRegistry);
  // Serve an envelope's FRONTEND only if its backend actually registered — see
  // `servableEnvelopes` for why absent beats broken here.
  const envelopes = servableEnvelopes(discoveredEnvelopes, envelopeLoad.records);
  for (const e of discoveredEnvelopes) {
    if (envelopes.includes(e)) continue;
    console.warn(
      `[plugin-host] envelope '${e.name}' did not load — its frontend bundle will NOT be served`,
    );
  }
  // 2.1.58 (M33 `m33l2001` step 1 (iii), M31 `vzkw903j`): the package list is
  // the workspace VIEW's (`workspace.json` in a workspace with a home), and every
  // listed package resolves in ONE directory — `node_modules` of the workspace's
  // slots directory. One locator answers load, watch and frontend discovery; a
  // listed package missing there is skipped with PLUGIN_NOT_INSTALLED and the
  // start goes on. The server never installs a package.
  const basePackages = resolvePluginPackages(workspace);
  const baseLocator = basePackageLocator(
    workspaceNodeModulesDir(registry.slotsDir(workspace)),
    PREDEFINED_PLUGINS,
  );
  const pluginLoad = await loadWorkspacePlugins(pluginRegistry, basePackages, undefined, baseLocator);
  pluginLoad.records.unshift(...envelopeLoad.records);
  // 2.1.41 (M13) — ref placement / unknown-target warnings, once the whole base
  // pool has registered (a plugin may load before the envelope it points at).
  logRefRegistrationWarnings(refRegistrationWarnings(pluginRegistry.listAvailable()));

  const httpServer = createHttpServer(app);
  // Membership is re-read per upgrade (`getProject` re-resolves the workspace
  // from the registry file), so a project added while the process runs becomes
  // connectable without a restart — the same freshness the HTTP prefix
  // middleware already has.
  //
  // This THROWS on a registry it cannot read (invalid JSON, an unreadable
  // `~/.claude4spec`, a `$schemaVersion` from a newer build). The gateway
  // catches that and fails closed — see `WsGateway.isMember` for why the guard
  // belongs there and not here.
  const gateway = new WsGateway(
    httpServer,
    (id) => registry.getProject(workspace, id) !== null,
    (req) => checkRequest(req, liveWorkspace(), { checkOrigin: true }),
  );

  // M40: ONE file-watch runtime per PROCESS, not per ProjectContext. It has to
  // outlive context rebuilds for two reasons a context-owned watcher could never
  // solve: `plugins:base` observes a pool shared by every project (there is no
  // context it could belong to), and `plugins:overlay` observes a source whose
  // event DESTROYS its own container (reloading the pool rebuilds the
  // ProjectContext). A dispatched handler finishes inside this process-wide
  // instance even if the rebuild drops its subscription meanwhile.
  //
  // M40 owns the WS transport but never the event catalog: it routes by the
  // mount's scope, and each owner constructs the event it declares.
  // 2.1.22: a `process`-scope event reaches EVERY room of the gateway (each
  // project separately), a `context:<id>` one only that project's room — see
  // `createRoomBroadcaster`.
  const watchRuntime = new FileWatchRuntime({
    broadcaster: createRoomBroadcaster(gateway),
  });

  // M33 phase 3 / 0.2.2: the base frontend tier — workspace/npm packages (the
  // same resolved list `loadWorkspacePlugins` consumed) and the servable
  // envelopes — served ungated for every project: by the process-global asset
  // route, and announced by every project's manifest (2.1.22). ONE object for
  // both: the asset route below and every project context get the same tier,
  // workspace-root resolver included, so what a manifest announces is what the
  // route serves (L11 `9g96q3pp`).
  const frontendBase: FrontendBaseTier = {
    workspacePackages: basePackages,
    envelopes,
    resolveWorkspaceRoot: baseLocator.packageRoot,
  };

  // M31 `m31ctx001` / M01 `dsh8ezbz` (2.1.60): the cache of live contexts and
  // the background build queue. No project — none is an exception — is built
  // before listen; after it, `cache.start` queues the whole composition (the
  // last opened project first) and the contexts build one at a time in the
  // background: the activation's steps WITHOUT writes (`backgroundBuild`), then
  // the context with `projectWrites: 'none'`. A project that needs a write ends
  // in «needs activation»; the first request to it runs the activation with
  // writes (`activatingBuild`) and the build. A failure is that project's error
  // state (`500 PROJECT_BUILD_FAILED` with its cause) and the process keeps
  // serving. No start flag reaches a project except `--remote-url`, for every
  // project alike. `activated` is the process's record of activated projects,
  // shared with the registration route below: a project added through
  // POST /api/workspace/projects is not activated a second time by its build.
  // M54 L10 `i58ogfc2` (2.1.62): the runner-host supervisor — one per process,
  // created eagerly before listen from the records of the workspace VIEW (a
  // record another process adds is supervised from this process's next start).
  // Created here, before the routes that read it and before the project
  // contexts (2.1.64: `run-tools` reads it); `start()` stays right before
  // listen. Every record starts `connecting` and connects in the background:
  // listen never waits for a host.
  const runnerHosts = new RunnerHostSupervisor({
    store: new RunnerHostStore(registry, workspace),
    records: runnerHostRecordsOf(workspace.runnerHosts),
  });
  // M24 L10 `o65ffoym` (2.1.142): the remote-account service — one per process,
  // one account for every project of the workspace. Its HTTP client talks to the
  // effective address (`--remote-url` for the process lifetime, else the prod
  // constant; `ux690pt2`), and its session is the `remoteSession` record of the
  // workspace's registry entry (`yuhlv2qw`), read from the VIEW this process
  // started with and written one record at a time under the entry-write guarantee.
  const remoteAuth = new RemoteAuthService(
    new RemoteSessionStore(registry, workspace, workspace.remoteSession),
    new RemoteHttpClient(effectiveRemoteUrl(opts.remoteApiUrl)),
  );
  // 2.1.158 (M05 `lvstwefd`, L10 `m05l10001`): the agent's own Anthropic API
  // key — one store per process, one key for every project of the workspace:
  // the `agentCredential` record of the workspace's registry entry, read from
  // the VIEW this process started with and written under the entry-write
  // guarantee. Every project context reads its turns' key through it.
  const agentCredentials = new WorkspaceAgentCredentialStore(registry, workspace, workspace.agentCredential);
  // 2.1.64 (M55 `7bo43wak`): the process-level source of `run-tools` — the
  // hosts with their names. 2.1.121 (M28 `dadc3w49`): `get_run` reads the
  // repository's one shadow list through the project's own git service, and
  // `run_remote` makes the start commit of a Remote Run of another built project
  // with that project's git service (M55 `co15xdon` step 3).
  const runSources = {
    hosts: () => runHostsFromSupervisor(runnerHosts),
    gitServiceOf: (projectId: string) => cache.getLive(projectId)?.gitService ?? null,
  };
  // 2.1.121 (M28 `dadc3w49`, `qdgstq7n`): the git services of the workspace's
  // built projects — the shadow list is one per repository: its pathspecs are
  // the release-flag roots of every project of the repository, and the
  // process-level route answers it from any project lying in that repository.
  const liveGitServices = (): GitService[] =>
    (registry.getWorkspace(workspace.name) ?? workspace).projects.flatMap((p) => {
      const git = cache.getLive(p.id)?.gitService;
      return git ? [git] : [];
    });
  // 2.1.199 (M28 `7y1m7skv`, M49 `7xmafzkd`): the commit of the workspace composition tells
  // every project room of its repository by `git:status-changed`, like fetch, sync and push.
  setWorkspaceGitServices(() => liveGitServices());
  // 2.2.40 (M28 dlxy98m9): every project record of the registry, built or not, for
  // `listChanges`' groups — named as the workspace list names it.
  setWorkspaceRepoProjects(() =>
    (registry.getWorkspace(workspace.name) ?? workspace).projects.map((p) => ({
      id: p.id,
      name: readPeerConfigSummary(p.cwd).name ?? p.id,
      cwd: p.cwd,
    })),
  );
  /**
   * 2.2.20 (M28 `88mvpxhp`, M31 `bblc0pf2`): the roots of the workspace's projects for the
   * shadow list's pathspecs. The system roots (kinds with source `code`) of EVERY project
   * record, built or not, from the subjects of the record's type copy (`codeRootsFor`) —
   * the project's directory plus the kind's fixed dir, no context built; an unknown copy
   * gives none. The user roots (source `config`) from the built projects' git services, as before.
   */
  const repoProjectRoots = () =>
    workspaceRepoProjectRoots({
      projects: (registry.getWorkspace(workspace.name) ?? workspace).projects,
      capabilitiesOfCopy: (copy) => projectTypes.capabilitiesOfCopy(copy),
      liveGitServices: liveGitServices(),
    });
  /**
   * 2.1.193 (M66 `1o5r047d`, `0inanmbo`, `zy9c8p6x`; L10 `stke4n4t`): the
   * dispatch index of workflow runs — one per process, over the workspace DB.
   * A run's update is read in the run's project: its ready context, else its
   * system root of workflow runs (no loop runs there after a restart); the
   * delivery goes to the dispatcher's ready context, without waiting, building
   * or activating. Its review runs before listen; its retry queue closes at
   * shutdown.
   */
  const systemRunsRootOf = (projectId: string) => {
    const record = (registry.getWorkspace(workspace.name) ?? workspace).projects.find((p) => p.id === projectId);
    if (!record) return { record: null, runsRoot: null };
    return { record, runsRoot: workflowRunsRoot(record.cwd, { byKind: (kind) => SYSTEM_ROOTS.filter((r) => r.kind === kind) }) };
  };
  const readRunUpdateFromFile = (runProjectId: string, runId: string) => {
    const { record, runsRoot } = systemRunsRootOf(runProjectId);
    // A project gone from the workspace: its run is gone with it.
    if (!record) return { kind: 'gone' as const };
    if (!runsRoot) return null;
    return runUpdateFromFile(runProjectId, isValidWorkflowRunId(runId) ? readWorkflowRunFile(runsRoot, runId) : null);
  };
  const workflowDispatch = new WorkflowRunDispatch({
    db: () => openWorkspaceDb(registry.getWorkspace(workspace.name) ?? workspace),
    readRunUpdate: async (runProjectId, runId) => {
      const live = cache.getLive(runProjectId);
      if (live?.workflowRunsAgentChannel) {
        // 2.2.43 (M66 `zy9c8p6x`): a resume entry's run gets the state of its file (readRunUpdateWithResumeEntry).
        return readRunUpdateWithResumeEntry({
          channelRead: await live.workflowRunsAgentChannel.readUpdate(runId),
          lastEntryOf: () => workflowQueue.lastEntryOf(runProjectId, runId),
          lockHeld: () => {
            const record = (registry.getWorkspace(workspace.name) ?? workspace).projects.find((p) => p.id === runProjectId);
            const repoRoot = record ? gitToplevelSync(record.cwd) : null;
            return !repoRoot || isLoopLockHeldBy(repoRoot, runProjectId, runId);
          },
          readFromFile: () => readRunUpdateFromFile(runProjectId, runId),
        });
      }
      return readRunUpdateFromFile(runProjectId, runId);
    },
    // 2.2.43 (M66 `qwnu3zlx`, `zy9c8p6x`): the run file read before listen, without the project's context.
    runFileExists: (runProjectId, runId) => {
      const { runsRoot } = systemRunsRootOf(runProjectId);
      if (!runsRoot || !isValidWorkflowRunId(runId)) return false;
      return fs.existsSync(workflowRunAbsPath(runsRoot, runId));
    },
    deliver: (dispatcher, eventKey, content) => deliverToDispatcher((id) => cache.getLive(id), dispatcher, eventKey, content),
    // 2.2.43 (M66 `5mi1wft5`): the exits without start — the queue's register and payload.
    queue: () => workflowQueue,
    projectInWorkspace: (projectId) =>
      (registry.getWorkspace(workspace.name) ?? workspace).projects.some((p) => p.id === projectId),
    log: (message, err) => console.warn(`[workflow] ${message}`, err ?? ''),
  });
  /**
   * 2.2.43 (M66 `be15nmos`, `666gobpq`): the start queue's store — its register
   * in the workspace DB, the payload in the slot of the run's project, reached
   * only through the project's READY context (the dequeue builds, activates or
   * opens no project). The repository queue's key is the loop lock's key of
   * the project's repository.
   */
  const workflowQueue = new WorkflowRunQueue({
    workspaceDb: () => openWorkspaceDb(registry.getWorkspace(workspace.name) ?? workspace),
    projectDb: (projectId) => {
      const live = cache.getLive(projectId);
      if (!live) throw new Error(`the project ${projectId} has no ready context`);
      return live.db.handle;
    },
    repoRootOf: (projectId) => {
      const record = (registry.getWorkspace(workspace.name) ?? workspace).projects.find((p) => p.id === projectId);
      return record ? gitToplevelSync(record.cwd) : null;
    },
  });
  /**
   * 2.2.43 (M66 `cghmo2ps`, `4x1gaif3`, `vzidc3ls`; L10 `stke4n4t`): the dequeue
   * of the repositories' start queues. The head starts in its project's READY
   * context, read without waiting and without activation; a context in build
   * keeps the head waiting without the lock (its readiness, or the retry queue
   * every 60 s, triggers the take at a free lock); `needs-activation` or
   * `failed` lets it leave without start with `PROJECT_NOT_READY`.
   */
  const workflowDequeue = new WorkflowRunDequeue({
    store: workflowQueue,
    contextOf: (projectId) => {
      const record = (registry.getWorkspace(workspace.name) ?? workspace).projects.find((p) => p.id === projectId);
      if (!record) return { unavailable: 'not-in-workspace' };
      const release = cache.releaseContext(projectId);
      if (release.state === 'ready') {
        const dequeueContext = release.context.workflowDequeueContext?.();
        // A ready context that cannot start a run of the project counts as one gone from service.
        return dequeueContext ?? { unavailable: 'not-ready', message: `The project ${projectId} cannot start workflow runs (disposed).` };
      }
      if (release.state === 'needs-activation' || release.state === 'failed') {
        return { unavailable: 'not-ready', message: `The project ${projectId} is not ready (${release.state}).` };
      }
      // `building` (queued or being built) or not taken in by the cache yet: the head waits.
      return null;
    },
    admitDispatcher: workflowRunDispatcherAdmission({
      dispatchRowOf: (runProjectId, runId) => workflowDispatch.index.get(runProjectId, runId),
      sourceOf: workspaceAccessSourceOf({
        workspaceProjects: () => (registry.getWorkspace(workspace.name) ?? workspace).projects,
        typeOfCopy: (copy) => projectTypes.typeOfCopy(copy),
      }),
    }),
    // 2.2.43 (M66 `5mi1wft5`): a head left without start — its `not-started` message to the dispatcher.
    onExited: (entry, refusal) => void workflowDispatch.onQueueExit(entry, refusal),
    log: (message, err) => console.warn(`[workflow] ${message}`, err ?? ''),
  });
  const activated = new ActivatedProjects();
  const buildContext = (project: ProjectRecord, projectWrites: 'allowed' | 'none', signal?: AbortSignal) =>
    buildProjectContext({
      registry,
      pluginRegistry,
      pluginRecords: pluginLoad.records,
      frontendBase,
      workspace,
      projectId: project.id,
      cwd: project.cwd,
      gateway,
      watchRuntime,
      mode,
      projectWrites,
      signal,
      onTurnFinished: () => cache.reapIdle(),
      runs: runSources,
      agentCredentials,
      repoProjectRoots,
      // 2.1.158 (M28 `bd8ffw6w`): the GIT page's `git:status-changed` reaches every project room of
      // the repository, and its turn guard covers every project of the repository.
      repoGitServices: () => liveGitServices(),
      // 2.1.121 (M17 `wh8x023p`): the release services of the built projects — a shadow
      // acceptance releases in every project whose release-flag roots the shadow changes.
      repoReleaseServices: () =>
        (registry.getWorkspace(workspace.name) ?? workspace).projects.flatMap((p) => {
          const releases = cache.getLive(p.id)?.releaseService;
          return releases ? [releases] : [];
        }),
      // 2.1.95 (M64 `nom564wa`, M31 `m31ctx001`): the read of the workspace's
      // project states — not a request to any project: the queue order stays,
      // and a failed build past its window goes back to the END of the queue
      // (rebuilt in the background, without activation). The name of a READY
      // project only, without waiting.
      projectStates: {
        states: () => cache.readStates(),
        readyName: (id) => {
          const live = cache.getLive(id);
          return live ? (readPeerConfigSummary(live.cwd).name ?? null) : null;
        },
        // 2.1.121 (M64 `nom564wa`): the number of releases of a READY project,
        // from its context, without waiting — the condition of `no-releases`.
        readyReleaseCount: (id) => {
          const source = cache.getLive(id)?.specProjectReads;
          return source ? source.release.releaseService.listReleases().length : null;
        },
      },
      // 2.1.95 (M31 `bblc0pf2`, M64 `ygpbjnpf`): another project's READY context
      // for one call, without waiting — the code project's agent reads a declared
      // spec project's briefs and delta through it; no build, no activation.
      withReleasedContext: (id, call) => cache.withReleasedContext(id, call),
      // 2.1.193 (M31 `bblc0pf2`, M43 `cvxpoeqm`): the work-dispatch variant waits for the
      // end of the target's build — no move in the queue, no activation, no retry.
      awaitBuildEnd: (id) => cache.awaitBuildEnd(id),
      // 2.1.134 (M66 `vhzwphy5`): the READY context of a project now, without waiting — the
      // workflow loop writes its run file through the record store of the current context.
      liveContext: (id) => cache.getLive(id),
      // 2.1.193 (M66 `1o5r047d`): the workspace's dispatch index of workflow runs.
      workflowDispatch,
      // 2.2.43 (M66 `be15nmos`, `cghmo2ps`): the start queue and the hand-over of the lock to its head.
      workflowQueue: {
        store: workflowQueue,
        handOverLock: (repoRoot, runId) => {
          workflowDequeue.handOver(repoRoot, runId);
        },
      },
      onContextConfigChanged: (opts) => cache.invalidate(project.id, opts),
      // 2.1.9 (M52 `1v62dbhb`): a provider's context, on request, from this cache
      // — the `project-exposed` source of a consumer holds no handle of its own.
      // Read at a turn, never during a build (a build waiting on the queue it
      // runs in would never end).
      providerContext: async (providerId) => {
        const record = registry.getWorkspace(workspace.name)?.projects.find((p) => p.id === providerId);
        if (!record) throw new Error(`project "${providerId}" is not in workspace "${workspace.name}"`);
        return cache.get(record);
      },
    });
  const cache: ProjectContextCache = new ProjectContextCache(
    activatingBuild(registry, workspace, (project, signal) => buildContext(project, 'allowed', signal), activated),
    {
      background: backgroundBuild(registry, (project, mode) => buildContext(project, mode.projectWrites, mode.signal), workspace),
    },
  );
  // M31 `m31ctx001` (2.1.67): a machine-local consent written in THIS process —
  // `setProjectTrust` — invalidates the project's
  // context. A write from a CLI process (another registry instance) does not.
  const offConsentChanged = invalidateOnConsentChange(registry, workspace, cache);
  // 2.2.43 (M66 `cghmo2ps`, `vzidc3ls`): a project context leaving its build — ready, or a
  // state it cannot leave on its own — triggers the take at a free lock for every head that
  // waits for its context. Deferred out of the cache's own state step.
  const offDequeueOnContext = cache.onStateChange((change) => {
    if (change.state === 'queued' || change.state === 'building') return;
    queueMicrotask(() => workflowDequeue.contextChanged(change.projectId));
  });

  // M33 phase 3: process-global base (workspace/npm) plugin hot-reload watcher.
  // The base catalog is shared across projects, so a reload mutates the shared
  // `pluginRegistry` (unregister old → register new) and invalidates ALL cached
  // contexts; each live project room is told to remount.
  //
  // M33 L7 `m33l7wch` (2.1.58): discovery uses the base locator — the SAME ESM
  // resolution, counted from the SAME workspace `node_modules`, as the file the
  // bootstrap imported (the loader imports exactly `resolveEntry(pkg)`), never
  // CJS `createRequire(...).resolve`. So an ESM-only package (only an `import`
  // condition in `exports`) that loads at bootstrap is ALSO watched here — load
  // and watch can't drift. `dirname` of the resolved entry is the dist dir; a
  // package not installed resolves to null and is simply not watched.
  // ASSUMPTION:dev-0302 — only the packages resolved at start are watched; one
  // installed (or listed) later takes effect from the next start.
  const baseDirByPkg = new Map<string, string>();
  for (const pkg of basePackages) {
    const entry = baseLocator.resolveEntry(pkg);
    if (entry) baseDirByPkg.set(pkg, path.dirname(entry));
  }
  // Serialize reload runs so overlapping flushes never interleave
  // unregister/register on the shared registry.
  let baseReloadChain: Promise<void> = Promise.resolve();
  // M33: the base pool is the one `scope: 'process'` mount in the system — it
  // survives every ProjectContext rebuild, because it belongs to no project.
  for (const dir of new Set(baseDirByPkg.values())) {
    // M33 declares the excluded subtrees of its source (2.1.60).
    watchRuntime.mountSource({ source: `${PLUGINS_BASE_SOURCE}:${dir}`, dir, scope: 'process', exclude: isExcludedSubtree });
  }
  // The runtime debounces PER FILE, but a plugin rebuild rewrites a whole dist/
  // at once — without a burst-level coalesce that is one reloadPlugin() and one
  // cache.invalidateAll() per file (~30 full context rebuilds for one `npm run
  // build`, and 30 `plugin:reloaded` events at the client). The watcher this
  // replaced coalesced a burst into a single reload; keep that invariant here.
  const BURST_MS = 300;
  const burstTimers = new Map<string, NodeJS.Timeout>();
  const scheduleBaseChange = (dir: string): void => {
    const prev = burstTimers.get(dir);
    if (prev) clearTimeout(prev);
    burstTimers.set(
      dir,
      setTimeout(() => {
        burstTimers.delete(dir);
        onBaseChange(dir);
      }, BURST_MS),
    );
  };
  const onBaseChange = (dir: string): void => {
    const affected = [...baseDirByPkg.entries()].filter(([, d]) => d === dir).map(([pkg]) => pkg);
    if (affected.length === 0) return;
    // M33 L7 `m33l7pln` (2.1.60): the pipeline — reload, ONE invalidation of
    // every project's context (each rebuilt at once, in the M31 queue's order),
    // then `plugin:reloaded`. `plugins:base` is a `scope: 'process'` mount, so
    // its event goes through the M40 runtime to the room of EVERY project of
    // the process (2.1.22, M40 `kc23agex`).
    baseReloadChain = baseReloadChain
      .then(() =>
        reloadBasePackages(
          {
            pluginRegistry,
            records: pluginLoad.records,
            resolveEntry: baseLocator.resolveEntry,
            invalidateAll: () => cache.invalidateAll(),
            broadcast: (event) => watchRuntime.broadcast('process', event),
          },
          affected,
        ),
      )
      .catch((err) => console.warn('[plugin-loader] base reload failed:', err));
  };
  for (const dir of new Set(baseDirByPkg.values())) {
    watchRuntime.subscribe(
      `${PLUGINS_BASE_SOURCE}:${dir}`,
      { onChange: () => scheduleBaseChange(dir), onUnlink: () => scheduleBaseChange(dir) },
      { id: 'm33-base-reload', phase: 'reload', scope: 'process' },
    );
  }

  // Registration with activation — POST /api/workspace/projects (M01 file steps,
  // then the registration and the legacy db move); the route then appends the
  // project to the background build queue, like every other project.
  // 0.2.93: no integration artifact is written here — the MCP config is served
  // on demand by `GET /api/projects/:id/_meta/mcp-config`.
  const activateProject = async (projectCwd: string, projectType?: string) => {
    return bootstrapProject(registry, workspace, projectCwd, activated, projectType).project;
  };

  app.use('/api', workspaceRouter({ registry, workspace, cache, mode, activateProject, types: projectTypes }));
  // M31 L4 (2.2.18, endpoint `get-api-workspace-projects`): the `rest` channel of
  // `list_projects` — no project prefix; reads the registry per request, activates
  // nothing. `POST`/`DELETE` under this path stay on the workspace router above.
  app.use(
    '/api/workspace/projects',
    workspaceProjectsRouter({ workspace: () => registry.getWorkspace(workspace.name) ?? workspace }),
  );
  // M57 L4 (2.1.77): the project-type list — no project prefix, no open project.
  app.use('/api/workspace/project-types', projectTypesRouter({ types: projectTypes }));
  // M24 L4 `vzzlu2qz` (2.1.142): the workspace's remote account — no project
  // prefix, mounted once per process on the process's one service (`o65ffoym`).
  app.use('/api/workspace/remote-account', remoteAccountRouter(remoteAuth));
  // M05 L4 `vazt6j8g` (2.1.158): the workspace's own Anthropic API key — no
  // project prefix, mounted once per process on the process's one store.
  app.use('/api/workspace/agent-credentials', workspaceAgentCredentialRouter(agentCredentials));
  // M54 L4 `pyxt16pa` (2.1.62): the workspace's runner hosts — no project prefix.
  app.use('/api/workspace/runner-hosts', runnerHostsRouter({ supervisor: runnerHosts }));
  // M55 L4 `eqw9gsqt` (2.1.124): the workspace's Remote Runs — the list and the
  // cancellation of any Remote Run of the registry; no project prefix, mounted
  // once per process. The repository is the first built project's (every
  // project of the repository sees the same shadows); none built, no repository.
  const workspaceRunsRegistry = remoteRunRegistry(() => openWorkspaceDb(registry.getWorkspace(workspace.name) ?? workspace));
  const workspaceRunListDeps = (): RunListDeps => ({
    workspace: () => registry.getWorkspace(workspace.name) ?? workspace,
    git: liveGitServices()[0] ?? NO_REPOSITORY_RUN_GIT,
    hosts: () => runSources.hosts(),
    registry: () => workspaceRunsRegistry,
    hostRecords: () => runnerHosts.list().map((view) => view.record),
    // 2.2.30 (M55 `1btn7zo7`): the stages build reads Workflow descriptions through the Remote Run's
    // project context when it is built; otherwise every stage label is the node id.
    workflowSource: (projectId) => (projectId === null ? undefined : cache.getLive(projectId)?.workflowRunsSource?.project.workflowSource),
  });
  // 2.1.193 (M55 `7afo6tc0`): no continuation route here any more — a continuation goes through
  // the project route `POST /api/projects/:id/runs` with `fromRunId`.
  app.use('/api/workspace/runs', workspaceRunsRouter(workspaceRunListDeps));
  // M55 `unpryb0o`, L10 `yopfnuxs` (2.1.193): the observer of the Remote Runs ordered from a
  // thread — one per process, eager before listen, released at shutdown. It reads each Run by
  // the read path of `get_run` and delivers its end to the ordering thread's ready context.
  const remoteRunWake = new RemoteRunWakeObserver({
    registry: () => (workspaceRunListDeps().workspace().home === undefined ? null : workspaceRunsRegistry),
    readRun: (runId) => getRun(workspaceRunListDeps(), { runId }),
    deliver: (dispatcher, eventKey, content) => deliverToDispatcher((id) => cache.getLive(id), dispatcher, eventKey, content),
    log: (message, err) => console.warn(`[runs] ${message}`, err ?? ''),
  });
  // M66 L4 `zr4pu38c`, L10 `stke4n4t` (2.1.161): the workspace's workflow runs —
  // local runs of every project, each read in its own context (a project with
  // no built context: its system root, without the loop lock and threads), and
  // the Remote Runs of `list_runs`, read in process; no project prefix, mounted
  // once per process beside the Remote Run list; nothing kept between requests.
  // A project's name (its `config.json`) is read only for the rows answered.
  app.use(
    '/api/workspace/workflow-runs',
    workspaceWorkflowRunsRouter({
      projects: () =>
        (registry.getWorkspace(workspace.name) ?? workspace).projects.map((p) => ({
          projectId: p.id,
          projectName: () => readPeerConfigSummary(p.cwd).name ?? p.id,
          ...lazyWorkflowRunsReader(() => {
            const live = cache.getLive(p.id);
            if (live) return live.workflowRunsSource ? readRunsInContext(live.workflowRunsSource) : null;
            const runsRoot = workflowRunsRoot(p.cwd, { byKind: (kind) => SYSTEM_ROOTS.filter((r) => r.kind === kind) });
            // 2.2.43 (M66 `hh5isgym`): its start-queue entries from the workspace's register; the
            // payload, in the project's slot, is out of reach without a ready context.
            return runsRoot ? readRunsWithoutContext(runsRoot, { store: workflowQueue, projectId: p.id }) : null;
          }),
        })),
      // 2.1.193 (endpoint `get-api-workspace-workflow-runs`): the row carries no shadow status, so no shadow
      // list and no fetch forced for `pending` rows; the forced fetch of a row without a record stays.
      listRemoteRuns: async (input) => (await listRuns(workspaceRunListDeps(), input, { shadows: false })).runs,
      log: (message, err) => console.warn(`[workflow] ${message}`, err ?? ''),
    }),
  );
  // M28 L4 `3buwjux7` (2.1.121): the shadow list of one repository — no project
  // prefix, mounted once per process; `?repoRoot=` names the repository. The
  // first built project lying in it answers (every one gives the same list).
  app.use(
    '/api/git',
    gitShadowsRouter({
      listShadows: async (repoRoot) => {
        for (const git of liveGitServices()) {
          const listed = await git.listShadows(repoRoot);
          if (listed !== null) return listed;
        }
        return null;
      },
    }),
  );
  // M28 L4 `3buwjux7`, L10 `qdgstq7n` (2.1.158): status, fetch, sync, push and
  // log of one repository — no project prefix, mounted once per process beside
  // the shadow list. `repoRoot` (query or body) names the repository; omitted,
  // the workspace's repository (the repository root of its home directory). A
  // built project lying in the repository runs the operation.
  app.use(
    '/api/git',
    gitRouter({
      services: () => liveGitServices(),
      workspaceRepoRoot: () => workspaceRepoRootOf((registry.getWorkspace(workspace.name) ?? workspace).home),
      // M31 `ic35jwy6` / `fx7bhlre`, M28 `wyfi1e4o`: after sync `fast-forwarded`/`merged`
      // the reload contract for EVERY project of the workspace lying in the synced
      // repository — one invalidation per context (each rebuild runs one awaited
      // `indexAll()`); a context with a turn in flight ends the turn on itself.
      onHeadChanged: async (repoRoot) => {
        await reloadProjectsOfRepo(repoRoot, (registry.getWorkspace(workspace.name) ?? workspace).projects, (id) =>
          cache.invalidate(id),
        );
      },
    }),
  );
  // M56 L4 `2obw0p2u` (2.1.121): the shadow comparison, the conflict preview, the
  // file preview, the acceptance and the rejection — no project prefix, mounted once per process;
  // `repoRoot` names the repository, and a built project lying in it runs the
  // operation (every project of the repository sees the same shadows).
  const shadowRepos = workspaceShadowRepos(() =>
    (registry.getWorkspace(workspace.name) ?? workspace).projects.map((p) => ({
      dir: p.cwd,
      releases: cache.getLive(p.id)?.releaseService ?? null,
    })),
  );
  app.use('/api/shadow-diff', shadowDiffRouter(shadowRepos));
  app.use('/api/shadow-conflict', shadowConflictRouter(shadowRepos));
  app.use('/api/shadow-file-diff', shadowFileDiffRouter(shadowRepos));
  app.use('/api/shadow-accept', shadowAcceptRouter(shadowRepos));
  app.use('/api/shadow-reject', shadowRejectRouter(shadowRepos));
  // M66 L4 `zr4pu38c` (2.1.149): the client projection of the registry of node
  // types — no project prefix and no `workflow` capability gate, mounted once
  // per process: the registry is constant for the process.
  app.use('/api/workflow-node-types', workflowNodeTypesRouter());
  // M33: process-level plugin endpoints (runtime shims, BASE-tier frontend
  // assets, loader diagnostics) — before the project dispatch so they stay
  // prefix-free. 2.1.22: the frontend manifest and the overlay assets are the
  // project router's (`/api/projects/:id/plugins/…`, see `buildProjectContext`);
  // nothing here is bound to the project the process started with.
  app.use(
    '/api',
    pluginsRouter({ pluginRegistry, pluginRecords: pluginLoad.records, ...frontendBase }),
  );
  app.use('/api/projects/:id', projectDispatchMiddleware(registry, workspace, cache));
  // M49: the envelope is the layer's, not the module's. Anything a route under
  // `/api` passes to `next(err)` without an error handler of its own — the
  // workspace and plugin routers, a body that failed to parse — leaves as
  // `{ error: { code, message } }` instead of Express's HTML error page.
  app.use('/api', errorHandler);

  // 2.1.58 (M31 `m31ctx001`): no project is built before listen — fail-fast of
  // a broken project config at process start is given up deliberately.

  const spaDeps: SpaDeps = { registry, workspace, projectTypes, startCwd: cwd };
  const closeAssets = mode === 'dev' ? await mountDevVite(app, spaDeps) : mountProd(app, spaDeps);

  runnerHosts.start();
  // 2.1.193 (M66 `zy9c8p6x`): the review of the dispatch index, eager before listen —
  // a dispatcher with no ready context yet goes to the retry queue. 2.2.43 (M66 `qwnu3zlx`):
  // first the start queue is put in order (started entries, projects outside the workspace,
  // overdue exits, traces past 7 days), then the rows of the index.
  await workflowDispatch.review().catch((err) => console.warn('[workflow] the review of the dispatch index failed', err));
  // 2.1.193 (M55 `unpryb0o`): the first cycle right at the start, then every 60 s.
  remoteRunWake.start();

  const host = opts.host ?? effectiveBindHost(liveWorkspace());
  const port = await listenOrExit(httpServer, portRef.current, host);
  portRef.current = port;
  // 2.1.60 (M31 `m31ctx001`, M01 `r7ozfsa9`): after listen, the background
  // build queue gets the workspace's composition — the last opened project
  // first, whether or not the start opens a browser, then the composition order.
  const startView = registry.getWorkspace(workspace.name) ?? workspace;
  cache.start(startView.projects, startView.lastOpenedProject);
  // 2.2.43 (M66 `qwnu3zlx`, `cghmo2ps`): after listen every repository's start queue takes the
  // free lock for its head and dequeues it, without a new call. The marker of the head in
  // dequeue is not restored: after a restart no head is in dequeue.
  try {
    const queueRoots = new Set<string>();
    for (const entry of workflowQueue.liveEntries()) {
      const record = startView.projects.find((p) => p.id === entry.runProjectId);
      const root = record ? gitToplevelSync(record.cwd) : null;
      if (root) queueRoots.add(root);
    }
    workflowDequeue.dequeueAfterListen(queueRoots);
  } catch (err) {
    console.warn('[workflow] the dequeue of the start queues after listen failed', err);
  }
  // The LOCAL address (loopback, or a concrete bindHost) — what the launcher
  // opens in the browser. Never `publicUrl`.
  const url = localServerUrl({ defaultPort: port, bindHost: host });

  return {
    url,
    port,
    shutdown: async () => {
      /**
       * FIRST, before the watcher can hand out another event to reschedule one.
       *
       * These are the one set of timers in the system with no owner: the base
       * pool is the only `scope: 'process'` mount, so `disposeScope` never sees
       * it and the sole `clearTimeout` above is the RESCHEDULE path. A burst
       * timer pending at shutdown therefore held the event loop open for its
       * remaining window and then fired `onBaseChange` — `reloadPlugin`,
       * `cache.invalidateAll()`, `gateway.broadcast` — against contexts that
       * had just been disposed underneath it.
       */
      for (const timer of burstTimers.values()) clearTimeout(timer);
      burstTimers.clear();
      // Cancelling the pending timers only closes half of it. A burst that
      // ALREADY fired has queued its reload on `baseReloadChain` —
      // `reloadPlugin` → `cache.invalidateAll()` → `gateway.broadcast` — and
      // that work is not a timer, so nothing above stops it. Draining the chain
      // here is what actually establishes "no base reload runs after this
      // point"; without it the sequence described above still happens, just
      // from the queue instead of from a timer. A failed reload has already
      // been logged by the chain's own catch, so settling is enough.
      await baseReloadChain.catch(() => {});
      // M54: every runner-host stream closes, every attempt and retry is cancelled.
      await runnerHosts.close();
      // M66 `stke4n4t`: the retry queue of Run updates is released.
      workflowDispatch.close();
      // 2.2.43 (M66 `stke4n4t`): the retry queue of the heads waiting for their project context too.
      offDequeueOnContext();
      workflowDequeue.close();
      // M55 `yopfnuxs`: the observer of Remote Runs ordered from a thread is released.
      remoteRunWake.close();
      offConsentChanged();
      // M31 `m31ctx001` (2.1.60): the contexts go first — the build in progress
      // is aborted and releases its partial resources (its watch scope among
      // them) while the runtime still stands; then the process mounts close.
      await cache.disposeAll();
      await watchRuntime.close();
      await gateway.close();
      await closeAssets();
      await new Promise<void>((resolve) => httpServer.close(() => resolve()));
    },
  };
}
