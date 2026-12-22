import type {
  PageContent,
  PageNode,
  PageSearchHit,
  PageMoveAck,
  PageWriteAck,
  Root,
  SidebarAccordion,
  TodoCounts,
  TodoHit,
} from '../../shared/types.js';
import type { EntityPartitionResponse } from '../../shared/plugin-host/types.js';
import type { ContextTypeShellRow } from '../../shared/context-type-shell.js';
import type { ElementsMenuEntry } from '../../shared/elements-menu.js';
import type { ProjectCommand } from '../../shared/project-commands.js';
import type { CellMode } from '../../shared/project-types.js';
import type { AppConfigAccessEntry, AppConfigResponse } from '../../shared/app-config.js';
import type { DisabledPluginsPatch, DisabledPluginsResponse } from '../../server/core/plugin-host/disabled-plugins.js';
import type { PluginMigrationInfo } from '../../shared/plugin-host/host-api.js';
import type { FrontendManifestResponse } from '../../shared/plugin-host/frontend-manifest.js';
import type {
  PluginCommandContribution,
} from '../../shared/plugin-host/manifest.js';
import type {
  PageLinksAutocompleteResponse,
  PageLinksCounts,
  PageLinksListResponse,
} from '../../shared/page-links.js';
import type {
  EntityType,
  RawDeltaEntityChange,
  ReferenceHit,
  SectionIndexEntry,
  Tag,
  TagCreateInput,
  TagUpdateInput,
  VersionDetail,
  VersionListItem,
  ChatPlanPosture,
} from '../../shared/entities.js';
import type {
  DeviceLoginPollResponse,
  DeviceLoginStartResponse,
  RemoteAccountResponse,
} from '../../shared/remote-account.js';
import type {
  AgentCredentialResponse,
  SetAgentCredentialRequest,
} from '../../shared/agent-credential.js';
import { ApiError, handle, apiFetch, unwrap, PROJECT_ID } from './api-core.js';

export { ApiError, handle };

// 0.2.18: the last two per-entity re-exports (`uiViewsApi`, `designSystemsApi`)
// are gone with the types themselves. Every entity's HTTP surface now belongs to
// the package contributing it — `plugins/<name>/src/entity/<type>/frontend/api.ts`
// — and this barrel carries only the cross-cutting families below.

// 0.1.96 multiroot: every page primitive is keyed by `(rootId, path)`. The
// server mounts the pages router under `/api/pages/:rootId`, so `rootId` is the
// first path segment for the tree/read/write/remove/search calls.
export const api = {
  async tree(rootId: string): Promise<PageNode[]> {
    const res = await apiFetch(`/api/pages/${encodeURIComponent(rootId)}`);
    const data = await handle<{ tree: PageNode[] }>(res);
    return data.tree;
  },

  async search(rootId: string, q: string, limit = 50): Promise<PageSearchHit[]> {
    const params = new URLSearchParams({ q });
    if (limit !== 50) params.set('limit', String(limit));
    const res = await apiFetch(`/api/pages/${encodeURIComponent(rootId)}/search?${params.toString()}`);
    const data = await handle<{ hits: PageSearchHit[] }>(res);
    return data.hits;
  },

  async read(rootId: string, path: string): Promise<PageContent> {
    const res = await apiFetch(`/api/pages/${encodeURIComponent(rootId)}/${encodePath(path)}`);
    return handle<PageContent>(res);
  },

  /**
   * A write answers with what changed, not with the page — see the echo-free
   * rule in `services/page-write.ts`. Whoever needs the page after a save reads
   * it back; `useWritePage` does exactly that by invalidating the page query.
   */
  /**
   * Explicit creation — `POST /api/pages/:rootId`, the channel's rendering of
   * `create_page`.
   *
   * 0.2.15: `update_page` REQUIRES `expectedHash`, and a page that does not
   * exist yet has no hash to send. Creation is therefore its own call rather
   * than a write with the guard left blank — which is also what makes
   * "create a page that already exists" a refusal (`PAGE_EXISTS`) instead of a
   * silent overwrite.
   */
  async create(
    rootId: string,
    path: string,
    content: string,
  ): Promise<{ rootId: string; path: string; hash: string; version: number; anchors: string[] }> {
    const res = await apiFetch(`/api/pages/${encodeURIComponent(rootId)}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ path, content }),
    });
    // 2.1.23 — `CreatePageResponse` in the `{ data }` envelope.
    return unwrap<{ rootId: string; path: string; hash: string; version: number; anchors: string[] }>(res);
  },

  async write(
    rootId: string,
    path: string,
    body: string,
    frontmatter: Record<string, unknown> | undefined,
    /**
     * 0.2.15 — REQUIRED by the server. The hash of the file as this client last
     * saw it: from `read()`, or from the previous write's ack (see
     * `applyPageWriteToCache`, which keeps it current without a re-read).
     */
    expectedHash: string,
  ): Promise<PageWriteAck> {
    const res = await apiFetch(`/api/pages/${encodeURIComponent(rootId)}/${encodePath(path)}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ body, frontmatter, expectedHash }),
    });
    return handle<PageWriteAck>(res);
  },

  /**
   * 0.2.78 — move a page WITHIN one root; renaming and re-filing are the same call.
   *
   * Both paths go in the body, not the URL, because this family addresses pages
   * with a splat: `…/foo.md/move` would be a legal address for a page named
   * `move`, so a verb cannot live at the end of the path. The server puts the
   * verb on the root collection instead, exactly as `search` already is.
   *
   * `expectedHash` is required, and unusually so — a move never reads the
   * content it relocates, so without it the client could move a file it has
   * never seen. The caller passes the hash it last read or last wrote.
   */
  async move(rootId: string, from: string, to: string, expectedHash: string): Promise<PageMoveAck> {
    const res = await apiFetch(`/api/pages/${encodeURIComponent(rootId)}/move`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ from, to, expectedHash }),
    });
    return handle<PageMoveAck>(res);
  },

  /**
   * 2.1.9 — `GET /api/sidebar-accordions` (M02, DTO `sidebar-accordion`): the
   * ordered accordion array of every root, in `{ data }`. No `:rootId` segment.
   */
  async sidebarAccordions(): Promise<SidebarAccordion[]> {
    return unwrap<SidebarAccordion[]>(await apiFetch('/api/sidebar-accordions'));
  },

  async remove(rootId: string, path: string): Promise<void> {
    const res = await apiFetch(`/api/pages/${encodeURIComponent(rootId)}/${encodePath(path)}`, {
      method: 'DELETE',
    });
    await handle<{ ok: true }>(res);
  },
};

function encodePath(p: string): string {
  return p.split('/').map(encodeURIComponent).join('/');
}

/**
 * 2.2.26 (M13 `o4ju2d7m`, `no8witqs`): the plugin blacklist is the plugin host's
 * slice ({@link DisabledPluginsResponse}) — package names of the plugins this
 * project disables; `[]` when the file has no such key.
 */
export interface ConfigResponse extends DisabledPluginsResponse {
  /** M01: display name — default the project directory's name (written at first activation; no start flag sets it). */
  name: string;
  /** 2.1.77 (M57 `y47yl4xt`): the project's fixed type slug — `spec` when the file has none. No settings control. */
  projectType: string;
  /**
   * 2.1.77 (M57 `rdztxzb8`, M26 `7f76eszm`): the project's capability set, derived
   * from its type by the context factory. The settings page assembles only the
   * cards and elements whose requirements it meets. Absent ⇒ nothing is filtered.
   */
  capabilities?: string[];
  /**
   * 2.2.18 (M76 `k2coadcb`, M77 `9ck78djl`): the modes the project's type gives
   * its cells toward other projects (`subject:action` → `open`/`pick`/`none`,
   * wildcards allowed). Derived, never a file key. A card writing an `access`
   * package is shown only when every cell of the package has `pick`.
   */
  others?: Record<string, CellMode>;
  /**
   * 2.1.88: the values of the project's context-type registry, in registry
   * order. Derived. 2.2.8 (M52 `qtq9iusb`): the options of the `Attach in`
   * multiselect of a ticked row of "Used skill projects".
   */
  contextTypes?: string[];
  /**
   * 2.1.88 (M53 `64xb1u7b`): the same rows in the two columns the chat shell
   * branches on — `Wątek` (thread column + artifact kind, or `null`) and `Powłoka`.
   */
  contextTypeRows?: ContextTypeShellRow[];
  /**
   * 0.1.96 multiroot: replaces the single `pagesDir`.
   *
   * 0.2.101: exactly one entry carries `builtin: true` and THAT is the base page
   * root, whatever its `id` — a response with no entry named `pages` is correct,
   * and nothing may look the base root up by that literal.
   *
   * 2.1.8: the USER roots only (kind `pages`, `{ id, name, dir, builtin }`). The
   * system roots (plans, briefs, patches, entities, releases) are fixed in code
   * (`src/shared/root-kinds.ts`) and never part of this response.
   *
   * 2.1.89: absent on the wire without `pages`; `configApi` fills `[]` (`withRoots`).
   */
  roots: Root[];
  writingStyle: string | null;
  /**
   * 2.1.9 (M52): `skill.*` as the file holds it (absent keys stay absent — the
   * settings elements carry the defaults as their baselines). 2.1.77 (M52
   * `wqvq1esb`): `name`, `description` and `entry` exist only in a project
   * whose type has `skill-exposure` — elsewhere GET leaves them out. 2.2.8
   * (file v6): no `contextTypes`, no `uses` — the used skill projects are the
   * `access` entries with `skills:read`, the attachment their map.
   */
  skill?: {
    name?: string | null;
    description?: string | null;
    entry?: string | null;
  };
  // 2.2.8 (file v6, M64 `88s95dfu`): no `code.specProjects` — the spec projects
  // of a code project are the `access` entries holding the `#spec-projects` package.
  /**
   * 2.1.117 (M68 `v38b9gxj`): the project's command registry as the file holds
   * it (file order), default `[]`. Hand-edited only — the `#commands` card
   * lists it read-only.
   */
  commands?: ProjectCommand[];
  /** Non-fatal degraded-state signal: `writingStyle` was skipped this session because it no longer resolves. */
  writingStyleUnavailable: { reason: string } | null;
  /** 0.1.51: spec-authoring language (display name from SUPPORTED_LANGUAGES) or null. */
  language: string | null;
  /** 0.1.58: local one-line "elevator pitch" (0–200); surfaced to peer agents. */
  description: string | null;
  onboarding: { completed: boolean };
  /**
   * 2.1.50 (M13): the ELEMENTS menu layout as `config.json` holds it (save rules
   * are not re-applied on read); absent ⇒ flat list in `sidebarTab.order`.
   */
  elementsMenu?: ElementsMenuEntry[];
  /** M26: hot-reload Claude agent flags. 0.1.51 adds conversationalLanguage; 0.1.90 adds FS path scope. */
  agent: {
    claudeUsePreset: boolean;
    conversationalLanguage: string | null;
    allowedPaths: string[];
    disallowedPaths: string[];
    // 2.1.167 (M05 `5xehv8t2`, dto `app-config-response`): no `pathScopeStrength`,
    // no `hardSandboxRequired` — the file-scope badge reads `toolGating.pathScope`.
    /**
     * 0.2.53: `true` (the default, including for projects whose config.json
     * predates the field) means the agent runs with NO built-in filesystem or
     * shell tools — the spec is reached only through core operations.
     */
    disableDirectFilesystemAccess: boolean;
    /**
     * 0.2.53: what the project setting's groups (`file-read`, `file-write`,
     * `shell`) actually buy on this host, probed server-side. `strength` is
     * never 'hard' on claude-code — the tools are removed from the model's
     * catalog, which is a model-behaviour gate, not a sandbox — and
     * `escapeSurfaces` names the bypasses the library reports for those groups.
     * Empty when the flag is off, since nothing is being gated.
     *
     * 2.1.128 (M05 `tpyeltwu`): the badge of the setting, not of a turn. Each
     * turn probes every group it takes away before dispatch and is refused
     * (TOOL_POLICY_REFUSED) when one is unenforceable; no turn runs a native
     * subagent with the full tool set, since delegation is kept only with
     * `subagentsExclusive`.
     */
    toolGating: {
      enforceable: boolean;
      strength: 'hard' | 'soft' | 'none';
      escapeSurfaces: string[];
      /**
       * 2.1.167 (M05 `5xehv8t2`): `architectureCapabilities(TURN_ARCHITECTURE).pathScope`
       * — whether the turn architecture has a native file scope (permission
       * rules). Static; it never makes the file-scope badge "hard".
       */
      pathScope: boolean;
    };
  };
  // 2.1.158 (M28, dto `app-config-response`): no `git` — git sync has no settings.
  /**
   * 2.2.8 (M77 `m5rt1n64`, dto `app-config-response`): the access relation —
   * target id (or `"*"`) → entry, in append order; `{}` when empty. In every
   * project type. An entry for a project outside the workspace is kept as stored.
   */
  access: AppConfigResponse['access'];
  /** M01: config schema version (0.1.96 bumped to 4 — pagesDir → roots[]; 2.2.8: 6). */
  $schemaVersion: number;
  /** 0.2.113: the running app's version (About card). */
  appVersion?: string;
  /**
   * 0.2.113: PATCH only — validation warnings that did not block the save (an
   * artifact dir overlapping a page root).
   */
  warnings?: string[];
  /**
   * 0.2.101 — sha256 of `config.json` as read. Response-only (never sent in a
   * PATCH body); hand it back as `expectedConfigHash` when renaming a root, the
   * way a page write hands back `expectedHash`.
   */
  configHash: string;
}

/**
 * 0.2.113: the spec's name for the `GET /api/config` shape. 2.1.90: the wire
 * contract lives in `src/shared/app-config.ts` (shared with the server);
 * `ConfigResponse` is the client's view of it after `withRoots`.
 */
export type { AppConfigResponse };

/**
 * 2.2.26 (M13 `o4ju2d7m`): the plugin host's slice ({@link DisabledPluginsPatch})
 * replaces the whole list of disabled plugin package names.
 */
export interface ConfigPatch extends DisabledPluginsPatch {
  name?: string;
  /**
   * A full roots array replaces the whole set server-side. 0.2.101: replacing
   * the set is NOT a rename — a body without an existing `id` but with a new one
   * deletes one space and creates another (its pages and history do not
   * travel). Use `configApi.renameRoot` to change an identifier. Each entry
   * needs `{ id, name, dir, kind }` (+ `builtin` on a `pages` entry, 2.1.169);
   * a missing `kind` is a 400, never completed server-side.
   */
  roots?: Root[];
  writingStyle?: string | null;
  /** 0.1.51: spec-authoring language; null or a SUPPORTED_LANGUAGES member. */
  language?: string | null;
  /** 0.1.58: local "elevator pitch" (0–200); null or empty clears it. */
  description?: string | null;
  onboardingCompleted?: boolean;
  /**
   * 2.1.77 (M52 L17): the `skill.*` keys — written by the Skill / Writing Style
   * onboarding steps in the final write; skipped server-side without `skill-exposure`.
   * 2.2.8 (file v6): no `contextTypes`, no `uses` — connections are `access` entries.
   */
  skill?: {
    name?: string | null;
    description?: string | null;
    entry?: string | null;
  };
  /**
   * 2.2.8 (M77 `m5rt1n64`, M26 `hozcm4w5`): entries of the access relation,
   * merged per target — a target's `allow` / `deny` array replaces the stored
   * one whole, `null` deletes the entry, a new target is appended at the end,
   * and targets the body does not name stay untouched.
   */
  access?: Record<string, ConfigPatchAccessEntry | null>;
  /**
   * 2.1.50 (M13): replaces the whole layout (last save wins); a broken rule is a
   * 400 on `elementsMenu`. `null` removes the key — Reset to default order.
   */
  elementsMenu?: ElementsMenuEntry[] | null;
  /** 0.1.51: agent.* deep-merged server-side (preserves untouched fields). 0.1.90 adds FS path scope. */
  agent?: {
    claudeUsePreset?: boolean;
    conversationalLanguage?: string | null;
    allowedPaths?: string[];
    disallowedPaths?: string[];
    disableDirectFilesystemAccess?: boolean;
  };
  // 2.1.158 (M28, dto `patch-config-request`): no `git` — git sync has no
  // settings; the server drops a legacy `git` from a body without an error.
}

/**
 * One target of `ConfigPatch.access` — the fields named replace the stored ones:
 * a list or `"*"` whole; an attachment map merges per cell (JSON Merge Patch),
 * where a cell set to `null` is deleted.
 */
export interface ConfigPatchAccessEntry {
  allow?: AppConfigAccessEntry['allow'] | Record<string, string[] | '*' | null>;
  deny?: string[];
}

export interface RenameRootRequest {
  newId: string;
  /** `configHash` from the last `GET /api/config` — optimistic concurrency. */
  expectedConfigHash: string;
}

export interface RenameRootResponse {
  rootId: string;
  previousRootId: string;
  dir: string;
  name: string;
  /** 2.1.169: unchanged by a rename — page roots and code roots both rename. */
  kind: Root['kind'];
  /** Present for a `kind: 'pages'` root only. */
  builtin?: boolean;
  alreadyApplied: boolean;
  configHash: string;
}

/** Keys of the response that depend on `pages` — optional in `AppConfigResponse`. */
type PagesGatedKey = 'roots' | 'writingStyle' | 'writingStyleUnavailable' | 'language';

/**
 * `ConfigResponse` as the server sends it (2.1.90, `AppConfigResponse`): the
 * `pages`-gated keys are stripped without `pages`.
 */
type WireConfigResponse = Omit<ConfigResponse, PagesGatedKey> & Pick<AppConfigResponse, PagesGatedKey>;

/**
 * 2.1.89: a project without `pages` (e.g. `codebase`) gets no `roots` key — the
 * server strips it as inactive. The client reads it as "no user roots", so every
 * consumer keeps the `Root[]` contract. 2.1.90 (M26 `ournm78e`): the same holds
 * for `writingStyle` and `language` (and the style's degraded-state signal) —
 * absent reads as `null`, "no style" / "no language".
 */
export function withRoots(body: WireConfigResponse): ConfigResponse {
  return {
    ...body,
    roots: body.roots ?? [],
    writingStyle: body.writingStyle ?? null,
    writingStyleUnavailable: body.writingStyleUnavailable ?? null,
    language: body.language ?? null,
  };
}

export const configApi = {
  async get(): Promise<ConfigResponse> {
    return withRoots(await handle<WireConfigResponse>(await apiFetch('/api/config')));
  },
  async patch(input: ConfigPatch): Promise<ConfigResponse> {
    return withRoots(
      await handle<WireConfigResponse>(
        await apiFetch('/api/config', {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(input),
        }),
      ),
    );
  },
  /**
   * 0.2.101 — change a page space's identifier. Deliberately NOT a field of
   * `patch()` above: a full `roots[]` write with a different `id` is a delete
   * plus a create, which drops the space's pages and history; this keeps them.
   */
  async renameRoot(rootId: string, input: RenameRootRequest): Promise<RenameRootResponse> {
    const res = await apiFetch(`/api/config/roots/${encodeURIComponent(rootId)}/rename`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(input),
    });
    if (!res.ok) {
      // `RenameRootError` is FLAT — `{ error: <message>, code, rootId?, newId? }` —
      // unlike the `{ error: { code, message } }` envelope `handle()` reads. Read
      // it as specified, or every refusal would surface as a bare status text and
      // "taken by another root" would be indistinguishable from "retired".
      const body = (await res.json().catch(() => null)) as Record<string, unknown> | null;
      const message = typeof body?.error === 'string' ? body.error : res.statusText;
      const code = typeof body?.code === 'string' ? body.code : 'HTTP_ERROR';
      throw new ApiError(code, message, res.status, body ?? undefined, body ?? undefined);
    }
    return (await res.json()) as RenameRootResponse;
  },
};

/**
 * 2.1.158 (M05 `1fhu2eb8`, `i7e1bell`) — the workspace's own ANTHROPIC API key,
 * one for every project of the workspace. A workspace route outside the project
 * prefix (`/api/workspace/agent-credentials`), so plain `fetch`, never
 * `apiFetch`. Write-only: GET/PUT/DELETE all return only `{ isSet, last4 }`;
 * the raw key is never echoed. TanStack query key `["agent-credentials"]`.
 */
const WORKSPACE_AGENT_CREDENTIALS = '/api/workspace/agent-credentials';

export const agentCredentialsApi = {
  async get(): Promise<AgentCredentialResponse> {
    return handle<AgentCredentialResponse>(await fetch(WORKSPACE_AGENT_CREDENTIALS));
  },
  async set(body: SetAgentCredentialRequest): Promise<AgentCredentialResponse> {
    return handle<AgentCredentialResponse>(
      await fetch(WORKSPACE_AGENT_CREDENTIALS, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      }),
    );
  },
  async remove(): Promise<AgentCredentialResponse> {
    return handle<AgentCredentialResponse>(await fetch(WORKSPACE_AGENT_CREDENTIALS, { method: 'DELETE' }));
  },
};

/**
 * 2.1.158 (M05 `1fhu2eb8`, `vb68d7ge`, `mq4qiekq`) — the key left in the slot
 * database of the current project (the transitional table), under the project
 * prefix (`/api/agent-credentials`). TanStack query key
 * `["agent-credentials", "project"]`.
 *
 *  - `get` → `{ isSet, last4 }` of the project key;
 *  - `adopt` → the project key becomes the workspace key; answers the workspace
 *    key state (`404` without a project key);
 *  - `discard` → the project key is dropped, the workspace key untouched.
 */
export const projectAgentCredentialsApi = {
  async get(): Promise<AgentCredentialResponse> {
    return handle<AgentCredentialResponse>(await apiFetch('/api/agent-credentials'));
  },
  async adopt(): Promise<AgentCredentialResponse> {
    return handle<AgentCredentialResponse>(await apiFetch('/api/agent-credentials/adopt', { method: 'POST' }));
  },
  async discard(): Promise<AgentCredentialResponse> {
    return handle<AgentCredentialResponse>(await apiFetch('/api/agent-credentials', { method: 'DELETE' }));
  },
};

/**
 * 2.1.9: the DTOs live in `shared/writing-styles.ts` (one type for the route and
 * the UI). `source` is any registry source, not two values.
 */
export type { WritingStyleSummary as WritingStyleItem, WritingStylesResponse } from '../../shared/writing-styles.js';
import type { WritingStylesResponse } from '../../shared/writing-styles.js';
import type { ChatThinking } from '../state/chat.js';

export const writingStylesApi = {
  async get(): Promise<WritingStylesResponse> {
    return handle<WritingStylesResponse>(await apiFetch('/api/writing-styles'));
  },
};

/** One row of `GET /api/entities/:type/get` — `entity: null` for a slug naming nothing. */
export interface EntityBySlugRow {
  slug: string;
  entity: Record<string, unknown> | null;
  truncated?: boolean;
}

/** The core operation refuses more than this many slugs in one call. */
const GET_BY_SLUGS_MAX = 50;

export const entitiesApi = {
  /**
   * 2.1.41 — the core "read by slugs" (`get_entities`), batched over its 50-slug
   * cap. `select` defaults to `[]`, the identity skeleton (`slug`, `title`, …)
   * a chip, a row or a `refLookup` entry needs.
   */
  async getBySlugs(type: string, slugs: readonly string[], select: readonly string[] = []): Promise<EntityBySlugRow[]> {
    const out: EntityBySlugRow[] = [];
    for (let i = 0; i < slugs.length; i += GET_BY_SLUGS_MAX) {
      const chunk = slugs.slice(i, i + GET_BY_SLUGS_MAX);
      const params = new URLSearchParams({ slugs: chunk.join(','), select: select.join(',') });
      const data = await handle<{ results: EntityBySlugRow[] }>(
        await apiFetch(`/api/entities/${encodeURIComponent(type)}/get?${params.toString()}`),
      );
      out.push(...data.results);
    }
    return out;
  },
};

export const tagsApi = {
  async list(): Promise<Tag[]> {
    const data = await handle<{ tags: Tag[] }>(await apiFetch('/api/tags'));
    return data.tags;
  },
  async create(input: TagCreateInput): Promise<Tag> {
    return handle<Tag>(
      await apiFetch('/api/tags', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(input),
      })
    );
  },
  /** Single-row lookup by slug — 404s (via ApiError) if no such tag exists. */
  async getBySlug(slug: string): Promise<Tag> {
    return handle<Tag>(await apiFetch(`/api/tags/${encodeURIComponent(slug)}`));
  },
  async update(slug: string, input: TagUpdateInput): Promise<Tag> {
    return handle<Tag>(
      await apiFetch(`/api/tags/${encodeURIComponent(slug)}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(input),
      })
    );
  },
  async remove(slug: string): Promise<{ deleted: true; affectedEntities: number }> {
    return handle<{ deleted: true; affectedEntities: number }>(
      await apiFetch(`/api/tags/${encodeURIComponent(slug)}`, { method: 'DELETE' })
    );
  },
  async assign(type: EntityType, slug: string, tags: string[]): Promise<string[]> {
    const data = await handle<{ tags: string[] }>(
      await apiFetch(`/api/entities/${type}/${encodeURIComponent(slug)}/tags`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ tags }),
      })
    );
    return data.tags;
  },
  /** M34/L11: tags currently assigned to one entity. */
  async getEntityTags(type: EntityType, slug: string): Promise<string[]> {
    const data = await handle<{ tags: string[] }>(
      await apiFetch(`/api/entities/${type}/${encodeURIComponent(slug)}/tags`)
    );
    return data.tags;
  },
  /** M34/L11: remove ONE tag from an entity — does not touch the others. */
  async removeEntityTag(type: EntityType, slug: string, tagSlug: string): Promise<string[]> {
    const data = await handle<{ tags: string[] }>(
      await apiFetch(`/api/entities/${type}/${encodeURIComponent(slug)}/tags/${encodeURIComponent(tagSlug)}`, {
        method: 'DELETE',
      })
    );
    return data.tags;
  },
};

export const referencesApi = {
  async find(type: EntityType, slug: string): Promise<ReferenceHit[]> {
    const params = new URLSearchParams({ type, slug });
    const data = await handle<{ references: ReferenceHit[] }>(
      await apiFetch(`/api/references?${params.toString()}`)
    );
    return data.references;
  },
};

export const pageLinksApi = {
  async list(): Promise<PageLinksListResponse> {
    return handle<PageLinksListResponse>(await apiFetch('/api/page-links'));
  },
  async counts(): Promise<PageLinksCounts> {
    return handle<PageLinksCounts>(await apiFetch('/api/page-links/counts'));
  },
  /**
   * 2.1.8: `root` — the root of the page being edited, the first step of the
   * precedence (source root → `builtin` → `roots[]` order) that picks which root
   * a path present in several page roots is suggested from. Omitted outside a
   * page (a plan, a brief, the chat): suggestions then start at `builtin`.
   */
  async autocomplete(q: string, limit = 10, root?: string | null): Promise<PageLinksAutocompleteResponse> {
    const params = new URLSearchParams({ q });
    if (limit !== 10) params.set('limit', String(limit));
    if (root) params.set('root', root);
    return handle<PageLinksAutocompleteResponse>(
      await apiFetch(`/api/page-links/autocomplete?${params.toString()}`)
    );
  },
};

export const todosApi = {
  async list(): Promise<{ todos: TodoHit[]; counts: TodoCounts }> {
    return handle<{ todos: TodoHit[]; counts: TodoCounts }>(await apiFetch('/api/todos'));
  },
  async counts(): Promise<TodoCounts> {
    return handle<TodoCounts>(await apiFetch('/api/todos/counts'));
  },
};

export const versionsApi = {
  async list(type: EntityType, slug: string): Promise<VersionListItem[]> {
    const data = await handle<{ versions: VersionListItem[] }>(
      await apiFetch(`/api/entities/${type}/${encodeURIComponent(slug)}/versions`)
    );
    return data.versions;
  },
  async get(type: EntityType, slug: string, version: number): Promise<VersionDetail> {
    return handle<VersionDetail>(
      await apiFetch(`/api/entities/${type}/${encodeURIComponent(slug)}/versions/${version}`)
    );
  },
  /** M34/L11: restore an entity to an exact captured version. */
  async restore(type: EntityType, slug: string, version: number): Promise<VersionListItem> {
    return handle<VersionListItem>(
      await apiFetch(`/api/entities/${type}/${encodeURIComponent(slug)}/versions/${version}/restore`, {
        method: 'POST',
      })
    );
  },
  /** M13/L11: the semantic delta between two captured versions, generated by the host from the type's logical schema (M47). */
  async diff(type: EntityType, slug: string, from: number, to: number): Promise<RawDeltaEntityChange> {
    return handle<RawDeltaEntityChange>(
      await apiFetch(`/api/entities/${type}/${encodeURIComponent(slug)}/versions/${from}/diff/${to}`)
    );
  },
};

/**
 * The four package statuses of the pool diagnostics (M33 `854vqiup`):
 *   - `loaded`       — import, validation gate and registration passed; no code;
 *   - `skipped`      — none of the package's code ran, with a code;
 *   - `incompatible` — a `hostApiVersion` major other than the host's
 *                      (`PLUGIN_HOST_API_MISMATCH`), carrying `migration`;
 *   - `failed`       — loading broke, with a code.
 */
export type PluginPackageStatus = 'loaded' | 'skipped' | 'incompatible' | 'failed';

/** The codes a package record may carry (M33 `854vqiup`). */
export type PluginPackageCode =
  | 'PLUGIN_HOST_API_MISMATCH'
  | 'PLUGIN_ENGINE_UNSATISFIED'
  | 'PLUGIN_NOT_INSTALLED'
  | 'PLUGIN_PROJECT_UNTRUSTED'
  | 'PLUGIN_IMPORT_FAILED'
  | 'PLUGIN_INVALID_MANIFEST'
  | 'PLUGIN_TYPE_CONFLICT';

/**
 * The dictionary of package statuses with the codes each may carry — the
 * client's mirror of the server's `PLUGIN_STATUS_CODES` (`meta-plugins.ts`).
 * `loaded` carries no code; every other status names one.
 */
export const PLUGIN_PACKAGE_STATUS_CODES: { readonly [S in PluginPackageStatus]: readonly PluginPackageCode[] } = {
  loaded: [],
  skipped: ['PLUGIN_HOST_API_MISMATCH', 'PLUGIN_ENGINE_UNSATISFIED', 'PLUGIN_NOT_INSTALLED', 'PLUGIN_PROJECT_UNTRUSTED'],
  incompatible: ['PLUGIN_HOST_API_MISMATCH'],
  failed: ['PLUGIN_IMPORT_FAILED', 'PLUGIN_INVALID_MANIFEST', 'PLUGIN_TYPE_CONFLICT'],
};

/** One package row of the `/_meta/plugins` diagnostics (M33) — base, or per project base ∪ overlay. */
export interface PluginPackageRecord {
  package: string;
  /** `incompatible` = a `hostApiVersion` major other than the host's; the record carries `migration`. */
  status: PluginPackageStatus;
  code?: PluginPackageCode;
  reason?: string;
  /** Present only with `status: 'incompatible'`. */
  migration?: PluginMigrationInfo;
  manifestName?: string;
  manifestVersion?: string;
  contributedTypes?: string[];
  /** Per-project report only. */
  layer?: 'base' | 'overlay';
  /** Trust state of an overlay package — separate from its status (per-project report only). */
  trust?: 'trusted' | 'untrusted';
  origin?: string;
  warnings?: string[];
}

/** A base package record of the process-level route: always `layer: 'base'`, no trust, no origin. */
export type BasePluginPackageRecord = Omit<PluginPackageRecord, 'layer' | 'trust' | 'origin'> & { layer: 'base' };

/** A type of the base pool as the process-level route reports it. */
export interface BasePoolTypeState {
  type: string;
  state: 'active';
  origin: { base?: string };
}

/**
 * Per-project plugin diagnostics (`/api/projects/<id>/_meta/plugins`, DTO
 * `project-plugins-response`) — the part the client reads: whether the project
 * carries local plugins, the trust decision (the trust gate), and the packages
 * of the effective pool `base ∪ overlay` (the trust window lists the overlay;
 * the `#plugins` settings card offers the loaded ones, M13 `4ckqwi8t`).
 */
export interface ProjectPluginsMeta {
  localPluginsPresent: boolean;
  trust: boolean | undefined;
  packages: PluginPackageRecord[];
}

/**
 * DTO `plugins-meta-response` (M33 `mb89ks1x`, `jz4lgiy7`) — `GET /api/_meta/plugins`,
 * the PROCESS-level diagnostics of the base (the workspace's plugin pool): one
 * record per base package with its status and code from the dictionary of
 * package statuses (a listed package missing from the workspace `node_modules`
 * included as `skipped` + `PLUGIN_NOT_INSTALLED`) and the type states of the
 * base. No project, no overlay, no trust decision.
 */
export interface BasePluginsMeta {
  hostApiVersion: string;
  packages: BasePluginPackageRecord[];
  types: BasePoolTypeState[];
}

export const metaApi = {
  /** The project's plugin/type partition — DTO `entity-partition-response`. */
  async entities(): Promise<EntityPartitionResponse> {
    return handle<EntityPartitionResponse>(await apiFetch('/api/_meta/entities'));
  },
  /**
   * M33 phase 2: per-project plugin pool (base/overlay), trust, shadowed types —
   * `GET /api/projects/<id>/_meta/plugins` through the project prefix.
   */
  async plugins(): Promise<ProjectPluginsMeta> {
    return handle<ProjectPluginsMeta>(await apiFetch('/api/_meta/plugins'));
  },
  /**
   * The process-level base diagnostics — a plain `fetch`, never the project
   * prefix: it answers on the project-less workspace settings page as well.
   */
  async basePlugins(): Promise<BasePluginsMeta> {
    return handle<BasePluginsMeta>(await fetch('/api/_meta/plugins'));
  },
  /** M33 phase 3: declarative editor slash-commands of loaded+trusted plugins. */
  async pluginCommands(): Promise<{ commands: PluginCommandContribution[] }> {
    return handle<{ commands: PluginCommandContribution[] }>(await apiFetch('/api/_meta/plugin-commands'));
  },
  /** M33 phase 2: persist the project-local plugin trust decision (rebuilds the context). */
  async setTrustPlugins(trust: boolean): Promise<{ trust: boolean }> {
    return handle<{ trust: boolean }>(
      await apiFetch('/api/trust-plugins', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ trust }),
      }),
    );
  },
};

// M33: plugin frontend endpoints.
export const pluginsApi = {
  /**
   * 2.1.22 (M33 `m33l5man`) — the frontend manifest of THIS tab's project, on the
   * project router: `/api/projects/<id>/plugins/frontend-manifest` with
   * `<id> = window.__C4S_PROJECT__.id`. There is no process-global manifest any
   * more. Without the global there is nothing to address — no fallback value is
   * put into the URL — so the call rejects without a request; the boot loader
   * does not get this far in that case (`boot-plugins.ts`).
   */
  async frontendManifest(): Promise<FrontendManifestResponse> {
    if (!PROJECT_ID) {
      throw new ApiError('NO_PROJECT', 'No project in this document — no plugin frontend manifest to fetch', 0);
    }
    return handle<FrontendManifestResponse>(
      await fetch(`/api/projects/${encodeURIComponent(PROJECT_ID)}/plugins/frontend-manifest`),
    );
  },
};

// M05 session-lock: a field frozen for the lifetime of a chat session. `path` is
// `'model'` or `'architectureConfig.<key>'`; `reason` is tooltip-ready.
export interface SessionResumeConstraint {
  path: string;
  reason: string;
}

/**
 * 0.2.108 — one selectable model, as served by `GET /api/chat/config`. The list's
 * ORDER is part of the contract (strongest first); the picker renders it as received.
 */
export interface ChatModelInfo {
  /** The alias the user picks; goes back as `model` in the turn request. */
  alias: string;
  /** From `resolveModel` — the key the model's class is read by. */
  resolvedId: string;
  /** Adaptive-only → reasoning via `claude_effort`, never a fixed thinking budget. */
  adaptive: boolean;
  /** Context window in tokens — the usage badge's denominator. */
  contextWindow: number;
}

export interface ChatConfigResponse {
  architectures: Record<
    string,
    {
      models: ChatModelInfo[];
      /** An alias from `models`. */
      default: string;
    }
  >;
  defaultArchitecture: string;
  /**
   * 2.1.108 (dto `chat-config-response`) — the default reasoning level of a turn: the
   * thinking control's initial choice in a new thread without a remembered choice.
   */
  defaultEffort: ChatThinking;
  sessionResumeConstraints: SessionResumeConstraint[];
  /**
   * 0.2.50 — whether both plan-mode deny-groups (`file-write`, `shell`) are
   * enforceable on the server's architecture, per a synchronous
   * `probeToolGating` call. False ⇒ the Plan Mode toggle renders unavailable,
   * because turning it on would only make the next turn refuse to start.
   */
  planModeEnforceable: boolean;
  /** The plan posture of the project's default value — the posture before the first thread exists. */
  defaultPlanPosture?: ChatPlanPosture;
}

export const chatConfigApi = {
  async get(): Promise<ChatConfigResponse> {
    return handle<ChatConfigResponse>(await apiFetch('/api/chat/config'));
  },
};

export const sectionsApi = {
  async list(query: { pagePath?: string; search?: string } = {}): Promise<SectionIndexEntry[]> {
    const params = new URLSearchParams();
    if (query.pagePath) params.set('pagePath', query.pagePath);
    if (query.search) params.set('search', query.search);
    const qs = params.toString();
    const res = await apiFetch(`/api/sections${qs ? `?${qs}` : ''}`);
    const data = await handle<{ sections: SectionIndexEntry[] }>(res);
    return data.sections;
  },

  async getByAnchor(anchor: string): Promise<SectionIndexEntry | null> {
    const res = await apiFetch(`/api/sections/${encodeURIComponent(anchor)}`);
    if (res.status === 404) return null;
    return handle<SectionIndexEntry>(res);
  },
};

export interface PlanAnchorRef {
  planPath: string;
  threadId: string | null;
}

export const plansApi = {
  // Resolve a plan heading anchor to its plan, mirroring sectionsApi.getByAnchor.
  // The route returns the raw ref (no data envelope) or 404 → null.
  async getByAnchor(anchor: string): Promise<PlanAnchorRef | null> {
    const res = await apiFetch(`/api/plans/by-anchor/${encodeURIComponent(anchor)}`);
    if (res.status === 404) return null;
    return handle<PlanAnchorRef>(res);
  },
};

// M24 Remote Account. Login is a human action — no agent path. `access_token`
// and the device flow's `device_code` are never present in any of these
// responses. 2.1.142 (M24 `vzzlu2qz`): the routes are the workspace's —
// `/api/workspace/remote-account`, no project prefix — so they go through plain
// `fetch`, not `apiFetch`.
const REMOTE_ACCOUNT_BASE = '/api/workspace/remote-account';
export const remoteAccountApi = {
  async get(): Promise<RemoteAccountResponse> {
    return handle<RemoteAccountResponse>(await fetch(REMOTE_ACCOUNT_BASE));
  },
  async startLogin(): Promise<DeviceLoginStartResponse> {
    return handle<DeviceLoginStartResponse>(
      await fetch(`${REMOTE_ACCOUNT_BASE}/login/start`, { method: 'POST' }),
    );
  },
  async poll(): Promise<DeviceLoginPollResponse> {
    return handle<DeviceLoginPollResponse>(
      await fetch(`${REMOTE_ACCOUNT_BASE}/login/poll`, { method: 'POST' }),
    );
  },
  async logout(): Promise<RemoteAccountResponse> {
    return handle<RemoteAccountResponse>(
      await fetch(`${REMOTE_ACCOUNT_BASE}/logout`, { method: 'POST' }),
    );
  },
};
