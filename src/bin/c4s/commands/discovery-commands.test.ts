/**
 * The discovery commands, as TRANSPORTS.
 *
 * ## Why this test changed shape in 0.2.13
 *
 * It used to build a real db slot, insert rows, and assert what came back —
 * because the commands opened that slot themselves. Item 22 took the slot away:
 * a command now resolves an address, health-checks it, calls the operation's
 * route, and prints what it was handed. So there is nothing left here that the
 * core's own tests do not already own, and everything left that a wire contract
 * owns.
 *
 * What is asserted, against a real HTTP server on an ephemeral port:
 *
 *   1. WHICH request. Method, path and query string — the mapping from flags to
 *      the operation's route. This is the only place that mapping exists, and
 *      the only way to catch a parameter that is parsed and then dropped.
 *   2. That the payload is printed AS RECEIVED. The CLI does not serialize,
 *      re-shape or re-order; where it does project (the tag commands' buckets,
 *      `detail`), the projection is asserted.
 *   3. That the CLI's OWN guards still refuse before a request is made — a flag
 *      the command does not accept must not reach the server at all.
 *
 * Guards that used to be asserted here and are not any more — an empty
 * `--anchors` — belong to the core, which raises them with the repair path
 * attached. They are asserted in `src/server/discovery/discovery.test.ts`;
 * asserting them again through a stub would only prove the stub. An unknown
 * `--root-id` (also a system root id) is asserted below through the REAL MCP
 * rendering of the page operations and the REAL root set, whose
 * `INVALID_ARGUMENT` the CLI passes on (2.1.53).
 */

import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { parseArgs } from '../args.js';
import { WorkspaceRegistry } from '../../../server/workspace/registry.js';
import { __resetDelegateTargets } from '../delegate.js';
import { runGetPage } from './get-page.js';
import { runGetSections } from './get-sections.js';
import { listPagesCommand, runListPages } from './list-pages.js';
import { runGetPageOutline } from './get-page-outline.js';
import { runSearchPages, searchPagesCommand } from './search-pages.js';
import { runSearchEntities, searchEntitiesCommand } from './search-entities.js';
import { resolveIdentityCommand, runResolveIdentity } from './resolve-identity.js';
import { checkConsistencyCommand, runCheckConsistency } from './check-consistency.js';
import { listEntitiesCommand, runListEntities } from './list-entities.js';
import { runGetEntities } from './get-entities.js';
import { runFindReferences } from './find-references.js';
import { runTaggedList } from './tagged-list.js';
import { catalogCommand, runCatalog } from './catalog.js';
import { describeCommand, runDescribe } from './describe.js';
import { listTagsCommand, runListTags } from './list-tags.js';
import type { CliCommandContribution } from '../registry.js';
import { metaRouter } from '../../../server/routes/meta.js';
import { describeTypes as coreDescribeTypes } from '../../../server/discovery/ops/meta.js';
import { SerializationEngine } from '../../../server/core/plugin-host/serialization-engine.js';
import type { BackendModule, ProjectPluginHost } from '../../../server/core/plugin-host/types.js';
import type { DescribeTypesInput, DiscoveryCore, DiscoveryDeps } from '../../../server/discovery/types.js';
import type { ExpansionContext } from '../../../core/references/types.js';
import { runInlineMention } from './inline-mention.js';
import { runSingleElement } from './single-element.js';
import { runDetail } from './detail.js';
import { runElementList } from './element-list.js';
import { CliError, codeToExit } from '../errors.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { RootRegistry } from '../../../server/roots/registry.js';
import { createC4sReaderServer } from '../../../server/mcp/c4s-reader.js';
import { crossRootPagesRouter } from '../../../server/routes/pages.js';
import { errorHandler } from '../../../server/routes/errors.js';
import express from 'express';
import { getPage as coreGetPage } from '../../../server/discovery/ops/pages.js';
import { PageSource } from '../../../server/discovery/page-source.js';
import { RootSet } from '../../../server/discovery/roots.js';

/** The shape `healthCheck` demands of `GET /api/projects/:id/config`. */
const CONFIG = {
  name: 'test-project',
  roots: [{ id: 'pages', dir: 'pages' }],
  writingStyle: null,
  onboarding: {},
  $schemaVersion: 4,
  configHash: 'sha256:test',
};

describe('discovery commands on the CLI', () => {
  let registryDir: string;
  let projectDir: string;
  let projectId: string;
  let prevHome: string | undefined;
  let stdout: string;
  let server: http.Server;
  let seen: Array<{ method: string; url: string }>;
  /** What the next non-config request answers with. */
  let reply: unknown;
  /**
   * 2.1.53 — the page operations are reached by name over `/api/projects/:id/mcp`.
   * That mount is served here by the REAL `c4s-reader` rendering over this core;
   * by default a stub that records the call and answers `reply`.
   */
  let discovery: DiscoveryCore;
  /** When set, the REST (non-MCP) requests go to this real handler instead of `reply`. */
  let passThrough: http.RequestListener | null;
  let toolCalls: Array<{ op: string; input: Record<string, unknown> }>;

  beforeEach(async () => {
    registryDir = fs.mkdtempSync(path.join(os.tmpdir(), 'c4s-disc-cmd-registry-'));
    projectDir = fs.mkdtempSync(path.join(os.tmpdir(), 'c4s-disc-cmd-project-'));
    prevHome = process.env.C4S_HOME;
    process.env.C4S_HOME = registryDir;

    seen = [];
    reply = { ok: true };
    toolCalls = [];
    passThrough = null;
    const record = (op: string) => async (input: Record<string, unknown>) => {
      toolCalls.push({ op, input });
      return reply;
    };
    discovery = {
      listPages: record('list_pages'),
      getPage: record('get_page'),
      getPageOutline: record('get_page_outline'),
    } as unknown as DiscoveryCore;
    server = http.createServer((req, res) => {
      const url = req.url ?? '';
      if (url.endsWith('/config')) {
        res.setHeader('content-type', 'application/json');
        return res.end(JSON.stringify(CONFIG));
      }
      seen.push({ method: req.method ?? 'GET', url });
      if (/\/mcp(\?|$)/.test(url)) {
        // Stateless: a fresh server per request, as the SDK's stateless mode expects.
        const { server: mcp } = createC4sReaderServer({
          reader: {} as never,
          db: {} as never,
          projectDir,
          discovery,
          packageVersion: 'test',
        });
        const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
        void mcp.connect(transport).then(() => transport.handleRequest(req, res));
        return;
      }
      if (passThrough) return passThrough(req, res);
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify(reply));
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const port = (server.address() as { port: number }).port;

    // The registry is how the CLI finds the address: `defaultPort` is the only
    // thing it reads to know where to call.
    const registry = new WorkspaceRegistry(registryDir);
    const ws = registry.selectOrCreate({ name: 'default', port });
    projectId = registry.registerProject(ws, projectDir).id;
    __resetDelegateTargets();

    stdout = '';
    vi.spyOn(process.stdout, 'write').mockImplementation((chunk: unknown) => {
      stdout += String(chunk);
      return true;
    });
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    __resetDelegateTargets();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    if (prevHome === undefined) delete process.env.C4S_HOME;
    else process.env.C4S_HOME = prevHome;
    fs.rmSync(registryDir, { recursive: true, force: true });
    fs.rmSync(projectDir, { recursive: true, force: true });
  });

  const identity = () => ['--project', projectId, '--workspace', 'default'];
  const args = (...argv: string[]) => parseArgs([...argv, ...identity()]);
  const printed = () => JSON.parse(stdout) as Record<string, unknown>;
  /** The path+query of the one operation request, with the project prefix stripped. */
  const called = () => {
    expect(seen).toHaveLength(1);
    return seen[0]!.url.replace(/^\/api\/projects\/[^/]+/, '');
  };

  describe('each command calls its operation, and prints what came back', () => {
    it('catalog → overview; describe → types; list-tags → the CORE tag projection', async () => {
      reply = { types: {}, roots: [], tagCount: 0, claude4spec: '0.0.0' };
      await runCatalog(args('catalog'));
      expect(called()).toBe('/_meta/overview');
      expect(printed()).toEqual(reply);

      seen = [];
      stdout = '';
      reply = { types: [{ type: 'ac' }] };
      await runDescribe(args('describe', '--type', 'ac'));
      expect(called()).toBe('/_meta/types?type=ac');

      seen = [];
      stdout = '';
      reply = { items: [], total: 0, hasMore: false };
      await runListTags(args('list-tags', '--with-counts', '--min-count', '2'));
      // `/tags/list`, NOT `/tags` — the UI's route answers a different shape and
      // orders differently, and serving both from one path would break it.
      expect(called()).toBe('/tags/list?withCounts=true&minCount=2');
    });

    /**
     * ASSUMPTION:dev-1703 — since 0.2.13 the CLI and `c4s-mcp` never start
     * without a server: they delegate to the server host, so there is no second
     * loader to bootstrap. What the criterion protects — catalog/describe see the
     * plugin types exactly as the server does — holds by construction, and is
     * what this test pins.
     */
    it('[ac:ac-cli-mcp-m11-m12-startuja-bez-serwera] catalog/describe see plugin-contributed types identically to the server — the server host is the only loader', async () => {
      const serverOverview = {
        types: { endpoint: { count: 3 }, glossary: { count: 1 } },
        roots: [],
        tagCount: 0,
        claude4spec: '0.0.0',
      };
      reply = serverOverview;
      await runCatalog(args('catalog'));
      expect(called()).toBe('/_meta/overview');
      // The plugin type `glossary` is printed exactly as the server host reported it.
      expect(printed()).toEqual(serverOverview);

      seen = [];
      stdout = '';
      const serverTypes = { types: [{ type: 'glossary', schema: { title: { type: 'string', required: true } } }] };
      reply = serverTypes;
      await runDescribe(args('describe', '--type', 'glossary'));
      expect(called()).toBe('/_meta/types?type=glossary');
      expect(printed()).toEqual(serverTypes);

      // Neither the CLI's discovery commands nor the MCP bridge carry a plugin
      // loader of their own that could disagree with the server's registry.
      const srcDir = path.resolve(import.meta.dirname, '../../..');
      for (const rel of ['bin/c4s/commands/catalog.ts', 'bin/c4s/commands/describe.ts', 'bin/c4s-mcp.ts']) {
        const src = fs.readFileSync(path.join(srcDir, rel), 'utf8');
        expect(src).not.toMatch(/plugin-host\/loader|loadWorkspacePlugins|loadBuiltinEnvelopes|registerAllPlugins/);
      }
    });

    it('the entity operations carry every flag they accept', async () => {
      reply = { items: [], total: 0, hasMore: false };
      await runListEntities(
        args('list-entities', '--type', 'ac', '--tags', 'a,b', '--tag-filter', 'and', '--sort', 'title', '--dir', 'desc', '--mode', 'items', '--limit', '5', '--offset', '10'),
      );
      expect(called()).toBe(
        '/entities/ac/list?tags=a%2Cb&tagFilter=and&sort=title&dir=desc&mode=items&limit=5&offset=10',
      );

      seen = [];
      stdout = '';
      reply = { type: 'ac', selectedFields: ['slug', 'title', 'tags'], results: [] };
      await runGetEntities(args('get-entities', '--type', 'ac', '--slugs', 'beta,alpha', '--select', 'text,kind'));
      // Input ORDER is preserved on the wire — the core answers in the order the
      // caller named, and a transport that sorted would lose that.
      expect(called()).toBe('/entities/ac/get?slugs=beta%2Calpha&select=text%2Ckind');

      seen = [];
      stdout = '';
      reply = { searchedFields: ['title'], items: [], total: 0, hasMore: false };
      await runSearchEntities(
        args('search-entities', '--type', 'ac', '--query', 'x', '--fields', 'title,body', '--mode', 'count'),
      );
      // `fields` and `mode` are on the wire: the route took neither before this
      // release, so `--mode count` would have paid for a full listing.
      expect(called()).toBe('/entities/ac/search?q=x&fields=title%2Cbody&mode=count');
      expect(printed().searchedFields).toEqual(['title']);

      seen = [];
      stdout = '';
      reply = { searchedFields: ['title'], items: [], total: 0, hasMore: false };
      await runSearchEntities(args('search-entities', '--type', 'ac', '--regex', 'kaucj\\w*', '--mode', 'map'));
      // 0.2.95 — the second input and the new rung reach the wire. `map` has to
      // be carried rather than dropped: the route used to accept only
      // `count`/`hits`, which made the core's own default unreachable here.
      expect(called()).toBe('/entities/ac/search?regex=kaucj%5Cw*&mode=map');
    });

    it('the page and section operations address their own routes', async () => {
      // 2.1.53 — the page reads go to the core operation by name over the MCP
      // mount, never through the M02 page router `/pages/:rootId/...`.
      reply = { items: [], total: 0, hasMore: false };
      await runListPages(args('list-pages', '--root-id', 'pages', '--prefix', 'g/', '--sort', 'modified'));
      expect(toolCalls).toEqual([{ op: 'list_pages', input: expect.objectContaining({ rootId: 'pages', prefix: 'g/', sort: 'modified' }) }]);
      expect(seen.every((r) => /\/api\/projects\/[^/]+\/mcp/.test(r.url))).toBe(true);
      expect(printed()).toEqual(reply);

      seen = [];
      stdout = '';
      toolCalls = [];
      reply = { rootId: 'pages', path: 'budget.md', hash: 'h', results: [] };
      await runGetPage(args('get-page', '--root-id', 'pages', '--path', 'budget.md'));
      expect(toolCalls).toEqual([{ op: 'get_page', input: { rootId: 'pages', path: 'budget.md' } }]);
      expect(printed()).toEqual(reply);

      seen = [];
      stdout = '';
      reply = { items: [], total: 0, hasMore: false };
      await runSearchPages(args('search-pages', '--query', 'budget', '--root-id', 'pages', '--mode', 'map'));
      // CROSS-ROOT: no root segment, `--root-id` only narrows.
      expect(called()).toBe('/pages/search?q=budget&rootId=pages&mode=map');

      seen = [];
      stdout = '';
      toolCalls = [];
      reply = { rootId: 'pages', path: 'budget.md', hash: 'h', sections: [] };
      await runGetPageOutline(args('get-page-outline', '--root-id', 'pages', '--path', 'budget.md'));
      // Keyed by (rootId, path) — the operation, not `/sections`.
      expect(toolCalls).toEqual([{ op: 'get_page_outline', input: { rootId: 'pages', path: 'budget.md' } }]);

      seen = [];
      stdout = '';
      const sections = { results: [{ anchor: 'aaaaaa11', body: 'text' }] };
      reply = sections;
      await runGetSections(args('get-sections', '--anchors', 'aaaaaa11,bbbbbb22', '--include-subtree'));
      expect(called()).toBe('/sections/get?anchors=aaaaaa11%2Cbbbbbb22&includeSubtree=true');
      expect(printed().results).toEqual(sections.results);
    });

    it('resolve-identity carries --types, which the route used to drop', async () => {
      reply = { candidates: [] };
      await runResolveIdentity(args('resolve-identity', '--query', 'alph', '--types', 'ac,dto', '--limit', '3'));
      expect(called()).toBe('/_meta/identities?q=alph&types=ac%2Cdto&limit=3');
    });

    it('check-consistency prints the report as received, envelope and all', async () => {
      reply = { summary: { total: 2 }, findings: [{ rule: 1 }] };
      await runCheckConsistency(args('check-consistency', '--severity', 'error', '--limit', '1'));
      expect(called()).toBe('/_meta/consistency?severity=error&limit=1');
      expect(printed()).toEqual(reply);
      // A report, not a collection: nothing here invents a pagination envelope.
      expect(printed()).not.toHaveProperty('hasMore');
    });

    it('an unknown anchor still errors inside its own item, and the call succeeds', async () => {
      // The batch is the reason the operation exists; one bad anchor must not
      // make the CLI throw away the good rows.
      reply = {
        results: [
          { anchor: 'aaaaaa11', body: 'text' },
          { anchor: 'zzzzzz99', code: 'SECTION_NOT_FOUND' },
        ],
      };
      await expect(
        runGetSections(args('get-sections', '--anchors', 'aaaaaa11,zzzzzz99')),
      ).resolves.toBeUndefined();
      expect((printed().results as unknown[])).toHaveLength(2);
    });
  });

  describe('the aliases and the projections', () => {
    /**
     * The alias carries a fixed PROJECTION now, and asserting the URL is the
     * point: `view=inline_mention` did not fail once the route stopped reading
     * it — it was accepted and ignored, so the narrowest command in the CLI
     * silently returned the widest record.
     */
    it('inline_mention is get_entities with a fixed projection, unwrapped to the one row', async () => {
      reply = { type: 'ac', results: [{ slug: 'a', entity: { slug: 'a', title: 'A', href: '/acs/a' } }] };
      await runInlineMention(args('inline_mention', '--type', 'ac', '--slug', 'a'));
      // `select=` — present and empty, which the route reads as `[]`.
      expect(called()).toBe('/entities/ac/get?slugs=a&select=');
      expect(printed()).toEqual({ slug: 'a', title: 'A', href: '/acs/a' });
    });

    /**
     * `single_element` and `detail` make the SAME call — the two differed only
     * by a `view`, and there is no view axis left. Both keep their names: one
     * matches an XML tag an agent reads off a page, the other is the name for
     * "the whole record" with no tag behind it.
     */
    it('single_element and detail both ask for the default projection', async () => {
      reply = { type: 'ac', results: [{ slug: 'a', entity: { slug: 'a', title: 'A' } }] };
      await runSingleElement(args('single_element', '--type', 'ac', '--slug', 'a'));
      await runDetail(args('detail', '--type', 'ac', '--slug', 'a'));
      const urls = seen.map((s) => s.url.replace(/^\/api\/projects\/[^/]+/, ''));
      expect(urls).toEqual(['/entities/ac/get?slugs=a', '/entities/ac/get?slugs=a']);
    });

    it('a missing entity becomes ENTITY_NOT_FOUND — the null row the list operation reports', async () => {
      reply = { type: 'ac', results: [{ slug: 'a', entity: null }] };
      await expect(runInlineMention(args('inline_mention', '--type', 'ac', '--slug', 'a'))).rejects.toMatchObject({
        code: 'ENTITY_NOT_FOUND',
      });
    });

  });

  /**
   * `element_list` is the TAG RENDERER, and it promised two things the raw
   * `get_entities` operation deliberately does not. Both were provided by the
   * deleted `getEntitiesAll`, both were lost when the command started calling
   * the route directly, and neither is visible in the response's shape — which
   * is why they are asserted against the requests that were made.
   */
  describe('element_list keeps what the raw operation does not promise', () => {
    const replyFor = (slugs: string[], truncate: string[] = []) => ({
      type: 'ac',
      selectedFields: ['slug', 'title', 'tags'],
      results: slugs.map((slug) =>
        truncate.includes(slug)
          ? { slug, entity: null, truncated: true }
          : { slug, entity: { slug } },
      ),
    });

    const serveByRequest = (fn: (slugs: string[]) => unknown): void => {
      server.removeAllListeners('request');
      server.on('request', (req, res) => {
        const url = req.url ?? '';
        res.setHeader('content-type', 'application/json');
        if (url.endsWith('/config')) return res.end(JSON.stringify(CONFIG));
        seen.push({ method: req.method ?? 'GET', url });
        const raw = new URL(url, 'http://x').searchParams.get('slugs') ?? '';
        res.end(JSON.stringify(fn(raw.split(',').filter(Boolean))));
      });
    };

    it('chunks a list past the 50-slug cap instead of being refused', async () => {
      // `get_entities` throws INVALID_ARGUMENT past 50 — right for the raw
      // operation, wrong for a tag naming 51 acceptance criteria, which is an
      // ordinary page. The whole list must come back, in input order.
      const slugs = Array.from({ length: 51 }, (_, i) => `ac-${i}`);
      serveByRequest((chunk) => replyFor(chunk));
      await runElementList(args('element_list', '--type', 'ac', '--slugs', slugs.join(',')));
      expect(seen).toHaveLength(2);
      expect(new URL(seen[0]!.url, 'http://x').searchParams.get('slugs')!.split(',')).toHaveLength(50);
      expect(new URL(seen[1]!.url, 'http://x').searchParams.get('slugs')).toBe('ac-50');
      expect((printed().items as Array<{ slug: string }>).map((i) => i.slug)).toEqual(slugs);
      expect(printed().missing).toEqual([]);
    });

    it('re-fetches a budget-degraded row instead of reporting it as a missing slug', async () => {
      /**
       * Past its response budget the operation demotes a row to
       * `{ entity: null, truncated: true }` rather than dropping it. A renderer
       * that does not know the flag reads that as "no such entity" and shows an
       * EXISTING entity under `missing` — which a page author then acts on. The
       * retry is single-slug, because a single-slug call cannot come back
       * degraded, which is what makes it terminate.
       */
      let firstCall = true;
      serveByRequest((chunk) => {
        if (firstCall) {
          firstCall = false;
          return replyFor(chunk, ['b']);
        }
        return replyFor(chunk);
      });
      await runElementList(args('element_list', '--type', 'ac', '--slugs', 'a,b,c'));
      expect(seen).toHaveLength(2);
      expect(new URL(seen[1]!.url, 'http://x').searchParams.get('slugs')).toBe('b');
      expect((printed().items as Array<{ slug: string }>).map((i) => i.slug)).toEqual(['a', 'b', 'c']);
      expect(printed().missing).toEqual([]);
    });

    it('a genuinely absent slug is still reported as missing', async () => {
      // The retry must not turn "no such entity" into a row: a null WITHOUT
      // `truncated` is the real answer, and it is what `missing` is for.
      serveByRequest((chunk) => ({
        type: 'ac',
        view: 'element_list_item',
        results: chunk.map((slug) => ({ slug, entity: slug === 'gone' ? null : { slug } })),
      }));
      await runElementList(args('element_list', '--type', 'ac', '--slugs', 'a,gone'));
      expect(seen).toHaveLength(1);
      expect(printed().missing).toEqual(['gone']);
    });
  });

  /**
   * The sweeps are the one place the transport carries a LOOP, so the loop is
   * what gets asserted: it must not stop at the first page, and it must not spin
   * on a server that reports `hasMore` while returning nothing.
   */
  describe('the exhaustive sweeps page to the end', () => {
    it('tagged_list follows hasMore across pages and returns every row', async () => {
      // 0.2.22 — the row IS `{ slug, title }`. It used to be unwrapped from a
      // `data` key that no longer exists, which printed a list of `null`s.
      const pages = [
        { items: [{ slug: 'a', title: 'A' }], total: 3, hasMore: true },
        { items: [{ slug: 'b', title: 'B' }], total: 3, hasMore: true },
        { items: [{ slug: 'c', title: 'C' }], total: 3, hasMore: false },
      ];
      let n = 0;
      server.removeAllListeners('request');
      server.on('request', (req, res) => {
        const url = req.url ?? '';
        res.setHeader('content-type', 'application/json');
        if (url.endsWith('/config')) return res.end(JSON.stringify(CONFIG));
        seen.push({ method: req.method ?? 'GET', url });
        res.end(JSON.stringify(pages[Math.min(n++, pages.length - 1)]));
      });

      await runTaggedList(args('tagged_list', '--type', 'ac', '--tags', 'x'));
      expect(seen).toHaveLength(3);
      // The offset advances by what was actually returned, not by a page size
      // the transport assumed.
      /**
       * `tagFilter`, not `filter` — and this line is the whole reason to assert
       * a URL rather than a result. The server reads `tagFilter` and applies its
       * own default when it is absent, so the retired spelling did not fail: it
       * turned a `--filter or` into an AND and answered confidently.
       */
      expect(seen.map((s) => s.url.replace(/^.*\?/, ''))).toEqual([
        'limit=1000&tags=x&tagFilter=or&offset=0',
        'limit=1000&tags=x&tagFilter=or&offset=1',
        'limit=1000&tags=x&tagFilter=or&offset=2',
      ]);
      expect(printed().items).toEqual([
        { slug: 'a', title: 'A' },
        { slug: 'b', title: 'B' },
        { slug: 'c', title: 'C' },
      ]);
      // A sweep that ran to the end says so.
      expect(printed().hasMore).toBe(false);
    });

    it('a sweep the guard cuts short is reported as incomplete, not printed as the answer', async () => {
      /**
       * `delegateGetAll` documents `exhausted: false` as "the caller must report
       * this, not swallow it" — and `tagged_list`/`tagged_list_mixed`
       * all swallowed it. A tag list cut at the runaway guard and presented as
       * complete is what authorizes a rename or a delete against a set that was
       * never fully seen. Simulated here with a server that never stops saying
       * `hasMore`.
       */
      server.removeAllListeners('request');
      server.on('request', (req, res) => {
        const url = req.url ?? '';
        res.setHeader('content-type', 'application/json');
        if (url.endsWith('/config')) return res.end(JSON.stringify(CONFIG));
        seen.push({ method: req.method ?? 'GET', url });
        res.end(JSON.stringify({ items: [{ slug: 'x', data: 1 }], total: 99999, hasMore: true }));
      });
      await runTaggedList(args('tagged_list', '--type', 'ac', '--tags', 'x'));
      expect(printed().hasMore).toBe(true);
      expect(seen.length).toBeGreaterThan(1);
    });

    it('a page that claims hasMore while returning nothing ends the sweep instead of spinning', async () => {
      reply = { items: [], total: 99, hasMore: true };
      await runTaggedList(args('tagged_list', '--type', 'ac', '--tags', 'x'));
      expect(seen).toHaveLength(1);
      expect(printed().items).toEqual([]);
    });

    it('find-references reports a sweep that did NOT finish rather than claiming completeness', async () => {
      // `hasMore: true` forever with rows: the guard stops it, and the command
      // must say so. A command that answered `hasMore: false` here would be the
      // wrong answer that reads like a right one.
      reply = { references: [{ rootId: 'pages', pagePath: 'a.md' }], total: 1, hasMore: true };
      await runFindReferences(args('find-references', '--type', 'ac', '--slug', 'x'));
      expect(printed().hasMore).toBe(true);
      expect(seen.length).toBeGreaterThan(1);
    });

    it('[ac:m11-find-references-command] find-references carries --include-tag-matches and --pages onto the wire', async () => {
      reply = { references: [], total: 0, hasMore: false };
      await runFindReferences(
        args('find-references', '--type', 'ac', '--slug', 'x', '--include-tag-matches', '--pages', 'docs/guides'),
      );
      expect(called()).toBe(
        '/references?limit=1000&type=ac&slug=x&includeTagMatches=true&pages=docs%2Fguides&offset=0',
      );
    });
  });

  /**
   * 2.1.6 — JSON is the core's envelope 1:1; `--format text` assembles markdown
   * from it by the serializer's rule, which is formatting, not a second shape.
   */
  describe('get-page — the envelope, and --format text', () => {
    const ENVELOPE = {
      rootId: 'pages',
      path: 'budget.md',
      hash: 'h',
      frontmatter: { raw: '---\ntitle: B\n---\n', fields: { title: 'B' } },
      preamble: 'Intro.\n\n',
      results: [
        { anchor: 'aaaa0001', heading_text: 'Budget', heading_level: 1, body: '\nprose <single_element type="x" slug="y"/>\n' },
        { heading_text: 'Untagged', heading_level: 2, body: 'tail\n' },
      ],
    };

    it('prints the envelope unchanged as JSON', async () => {
      reply = ENVELOPE;
      await runGetPage(args('get-page', '--root-id', 'pages', '--path', 'budget.md', '--compact'));
      expect(JSON.parse(stdout)).toEqual(ENVELOPE);
    });

    it('--format text assembles the page back into markdown', async () => {
      reply = ENVELOPE;
      await runGetPage(args('get-page', '--root-id', 'pages', '--path', 'budget.md', '--format', 'text'));
      expect(stdout).toBe(
        '---\ntitle: B\n---\nIntro.\n\n<!-- anchor: aaaa0001 -->\n# Budget\n\nprose <single_element type="x" slug="y"/>\n## Untagged\ntail\n',
      );
    });
  });

  describe('the guards the transport owns — refused before any request', () => {
    it('page commands require --root-id and do not fall back to the built-in root', async () => {
      await expect(runListPages(args('list-pages'))).rejects.toMatchObject({ code: 'INVALID_ARGS' });
      await expect(runGetPage(args('get-page', '--path', 'budget.md'))).rejects.toMatchObject({
        code: 'INVALID_ARGS',
      });
      await expect(
        runGetPageOutline(args('get-page-outline', '--path', 'budget.md')),
      ).rejects.toMatchObject({ code: 'INVALID_ARGS' });
      expect(seen).toEqual([]);
    });

    /**
     * Ignoring the flag would be worse than refusing it: the caller would
     * believe the answer had been scoped to that root when it never was.
     */
    it('section commands refuse --root-id outright — an anchor is globally unique', async () => {
      await expect(
        runGetSections(args('get-sections', '--anchors', 'aaaaaa11', '--root-id', 'pages')),
      ).rejects.toMatchObject({ code: 'INVALID_ARGUMENT' });
      expect(seen).toEqual([]);
    });

    /**
     * 0.2.59 — the outline takes the page key and NOTHING else.
     *
     * Asserted as refusals rather than left to the schema, because every one of
     * these flags WORKED on the command this replaced: a caller reaching for the
     * old shape has to fail loudly, not have `--by`/`--limit` silently ignored and
     * come away believing the answer was narrowed when it never was. `--path` is
     * required for the same reason `--root-id` is: half a key is not a key.
     */
    it('get-page-outline takes the page key alone — no --by, no --anchor, no window', async () => {
      await expect(runGetPageOutline(args('get-page-outline', '--root-id', 'pages'))).rejects.toMatchObject({
        code: 'INVALID_ARGS',
      });
      // None of these reach the server: the missing half of the key is caught first.
      expect(seen).toEqual([]);
    });

    it('search-pages takes --query XOR --regex', async () => {
      await expect(
        runSearchPages(args('search-pages', '--query', 'budget', '--regex', 'bud.*')),
      ).rejects.toMatchObject({ code: 'INVALID_ARGUMENT' });
      await expect(runSearchPages(args('search-pages'))).rejects.toMatchObject({ code: 'INVALID_ARGS' });
      expect(seen).toEqual([]);
    });

    it('search-entities requires --type: it is the one command that is not cross-type', async () => {
      await expect(runSearchEntities(args('search-entities', '--query', 'x'))).rejects.toMatchObject({
        code: 'INVALID_ARGS',
      });
    });

    it('[ac:ac-search-entities-regex-z-wzorcem-zawie] search-entities takes --query XOR --regex, exactly as search-pages does', async () => {
      await expect(
        runSearchEntities(args('search-entities', '--type', 'ac', '--query', 'x', '--regex', 'x.*')),
      ).rejects.toMatchObject({ code: 'INVALID_ARGUMENT' });
      await expect(runSearchEntities(args('search-entities', '--type', 'ac'))).rejects.toMatchObject({
        code: 'INVALID_ARGS',
      });
      // Neither reaches the server: the two channels refuse the same pair, so a
      // caller learns one vocabulary rather than two.
      expect(seen).toEqual([]);
    });

    it('[ac:ac-search-entities-w-trybie-map-nie-zwra] search-entities accepts the three-rung ladder and refuses anything else', async () => {
      await expect(
        runSearchEntities(args('search-entities', '--type', 'ac', '--query', 'x', '--mode', 'pages')),
      ).rejects.toMatchObject({ code: 'INVALID_ARGS' });
      expect(seen).toEqual([]);
    });

    /**
     * The two deliberate gaps against `search-pages`, refused rather than
     * ignored — a flag that silently does nothing is the failure the block
     * below this one exists for, and a fragment here is evidence, not a
     * projection.
     */
    it('search-entities has no --context and no --select', async () => {
      await expect(
        runSearchEntities(args('search-entities', '--type', 'ac', '--query', 'x', '--context', '2')),
      ).rejects.toMatchObject({ code: 'INVALID_ARGUMENT' });
      await expect(
        runSearchEntities(args('search-entities', '--type', 'ac', '--query', 'x', '--select', 'title')),
      ).rejects.toMatchObject({ code: 'INVALID_ARGUMENT' });
      expect(seen).toEqual([]);
    });

    /**
     * A flag that does nothing is worse than a flag that is refused: the caller
     * believes the answer was scoped, and every script built on that belief is
     * wrong wherever it runs. Same reasoning as the `--root-id` refusals above.
     */
    it('commands that do not paginate REFUSE --limit/--offset rather than ignoring them', async () => {
      await expect(
        runGetSections(args('get-sections', '--anchors', 'aaaaaa11', '--limit', '1')),
      ).rejects.toMatchObject({ code: 'INVALID_ARGUMENT' });
      await expect(
        runGetEntities(args('get-entities', '--type', 'ac', '--slugs', 'a,b', '--offset', '1')),
      ).rejects.toMatchObject({ code: 'INVALID_ARGUMENT' });
      await expect(runCheckConsistency(args('check-consistency', '--offset', '5'))).rejects.toMatchObject({
        code: 'INVALID_ARGUMENT',
      });
      await expect(
        runResolveIdentity(args('resolve-identity', '--query', 'x', '--offset', '5')),
      ).rejects.toMatchObject({ code: 'INVALID_ARGUMENT' });
      await expect(
        runFindReferences(args('find-references', '--type', 'ac', '--slug', 'x', '--limit', '5')),
      ).rejects.toMatchObject({ code: 'INVALID_ARGUMENT' });
      expect(seen).toEqual([]);
    });
  });

  /**
   * 2.1.53 — an unknown `--root-id` on a page command, and a system root id
   * (`plans`) alike, are refused by the CORE: `INVALID_ARGUMENT` with the
   * `kind: pages` roots in `message`. The CLI contributes no code of its own and
   * never answers `PAGE_NOT_FOUND` for a root. The request reaches the REAL MCP
   * rendering over a core whose root set is real, built from a real root
   * registry as the project context wires it — and, for `get_page`, the REAL read.
   */
  describe('an unknown or system root id on a page command', () => {
    let registry: RootRegistry;

    beforeEach(() => {
      registry = new RootRegistry([{ id: 'pages', name: 'Pages', dir: 'pages', kind: 'pages', builtin: true }]);
      fs.mkdirSync(path.join(projectDir, 'pages'), { recursive: true });
      fs.writeFileSync(path.join(projectDir, 'pages', 'a.md'), '<!-- anchor: aaaa0001 -->\n# A\n');
      const pageRoots = registry.pages();
      const source = new PageSource(projectDir, pageRoots);
      const roots = new RootSet(pageRoots);
      discovery = {
        getPage: (input: Parameters<DiscoveryCore['getPage']>[0]) => coreGetPage(source, roots, input),
        // The listing and the outline need an index this rig does not build; the
        // root gate in front of them is the core's own.
        listPages: async (input: { rootId: string }) => {
          roots.require(input.rootId, 'list_pages');
          return { rootId: input.rootId, items: [], total: 0, hasMore: false };
        },
        getPageOutline: async (input: { rootId: string; path: string }) => {
          roots.require(input.rootId, 'get_page_outline');
          return { rootId: input.rootId, path: input.path, sections: [] };
        },
      } as unknown as DiscoveryCore;
    });

    const refusalOf = async (run: () => Promise<void>, what: string): Promise<CliError> => {
      try {
        await run();
      } catch (e) {
        return e as CliError;
      }
      throw new Error(`${what} did not refuse`);
    };

    it('[ac:ac-c4s-get-page-root-id-id-path-p] c4s get-page --root-id plans --path <p> ends in INVALID_ARGUMENT, the same error as an unknown --root-id', async () => {
      // `plans` IS a registered root of this project — just not one of kind `pages`.
      expect(registry.get('plans')?.kind).toBe('plans');
      const getPage = (rootId: string) => () => runGetPage(args('get-page', '--root-id', rootId, '--path', 'a.md'));
      const plans = await refusalOf(getPage('plans'), 'c4s get-page --root-id plans');
      const unknown = await refusalOf(getPage('nope'), 'c4s get-page --root-id nope');

      expect(plans).toBeInstanceOf(CliError);
      expect(plans.code).toBe('INVALID_ARGUMENT');
      expect(unknown.code).toBe('INVALID_ARGUMENT');
      // The list of `kind: pages` roots is in MESSAGE — never the system root asked for.
      expect(plans.message).toBe("unknown rootId 'plans' (page roots in this project: pages)");
      expect(plans.message.replace("'plans'", "'<id>'")).toBe(unknown.message.replace("'nope'", "'<id>'"));
      // The page root itself still answers — the refusal is about the id, not the path.
      await runGetPage(args('get-page', '--root-id', 'pages', '--path', 'a.md', '--compact'));
      expect(JSON.parse(stdout)).toMatchObject({ rootId: 'pages', path: 'a.md' });
    });

    it('[ac:ac-nieznany-root-id-podany-bez-towarzys] c4s list-pages --root-id nieistniejacy ends in INVALID_ARGUMENT with the page roots in message, not PAGE_NOT_FOUND', async () => {
      const unknown = await refusalOf(
        () => runListPages(args('list-pages', '--root-id', 'nieistniejacy')),
        'c4s list-pages --root-id nieistniejacy',
      );
      expect(unknown).toBeInstanceOf(CliError);
      expect(unknown.code).toBe('INVALID_ARGUMENT');
      expect(unknown.message).toBe("unknown rootId 'nieistniejacy' (page roots in this project: pages)");
      // Through the operation, never the page router.
      expect(seen.some((r) => r.url.includes('/pages/'))).toBe(false);

      // A system root id, and the outline, are refused identically.
      const plans = await refusalOf(() => runListPages(args('list-pages', '--root-id', 'plans')), 'c4s list-pages --root-id plans');
      expect(plans.code).toBe('INVALID_ARGUMENT');
      expect(plans.message).toContain('page roots in this project: pages');
      const outline = await refusalOf(
        () => runGetPageOutline(args('get-page-outline', '--root-id', 'plans', '--path', 'a.md')),
        'c4s get-page-outline --root-id plans',
      );
      expect(outline.code).toBe('INVALID_ARGUMENT');

      // PAGE_NOT_FOUND stays reserved for an existing `kind: pages` root whose path does not exist.
      const missingPage = await refusalOf(
        () => runGetPage(args('get-page', '--root-id', 'pages', '--path', 'absent.md')),
        'c4s get-page --root-id pages --path absent.md',
      );
      expect(missingPage.code).toBe('PAGE_NOT_FOUND');
    });

    it('[section:m11dcmds] c4s search-pages --root-id plans is the core\'s INVALID_ARGUMENT too (cross-root route, no page router)', async () => {
      const roots = new RootSet(registry.pages());
      const core = {
        searchPages: async (input: { rootId?: string }) => {
          if (input.rootId !== undefined) roots.require(input.rootId, 'search_pages');
          return { items: [], total: 0, hasMore: false };
        },
      } as unknown as DiscoveryCore;
      const app = express();
      app.use('/api/projects/:projectId/pages', crossRootPagesRouter(core));
      app.use(errorHandler);
      passThrough = app;
      const refusal = await refusalOf(
        () => runSearchPages(args('search-pages', '--query', 'x', '--root-id', 'plans')),
        'c4s search-pages --root-id plans',
      );
      expect(refusal.code).toBe('INVALID_ARGUMENT');
      expect(refusal.message).toContain('page roots in this project: pages');
    });

    /**
     * 2.1.53 — `--range` is not dropped by the channel: it reaches the core,
     * which refuses it with `INVALID_ARGUMENT` and the repair path
     * `get_page_outline` → `get_sections`. Nothing of the page is printed.
     */
    it('[section:m11dcmds] c4s get-page --range ends in the core\'s INVALID_ARGUMENT pointing to get_page_outline, then get_sections', async () => {
      const refusal = await refusalOf(
        () => runGetPage(args('get-page', '--root-id', 'pages', '--path', 'a.md', '--range', '1-10')),
        'c4s get-page --range',
      );
      expect(refusal).toBeInstanceOf(CliError);
      expect(refusal.code).toBe('INVALID_ARGUMENT');
      const outlineAt = refusal.message.indexOf('get_page_outline');
      expect(outlineAt).toBeGreaterThan(-1);
      expect(refusal.message.indexOf('get_sections')).toBeGreaterThan(outlineAt);
      expect(stdout).toBe('');
    });
  });

  /**
   * 2.1.118 — the discovery criteria, one per command and one per property.
   *
   * Each `server-delegating` criterion is asserted in three parts: the command's
   * contribution names the M39 operation and the mode, the run makes exactly one
   * request to that operation's route (or calls the operation by name over the
   * MCP mount), and it prints the operation's answer. `c4s describe` is asserted
   * against the REAL `describe_types` core function behind the REAL `/_meta`
   * router, so the envelope, the one-element `types` and `INVALID_TYPE` for an
   * unknown or deactivated type are the core's own answers.
   */
  describe('the discovery commands, one criterion each (2.1.118)', () => {
    const delegates = (command: CliCommandContribution, name: string, operation: string) => {
      expect(command.name).toBe(name);
      expect(command.operation).toBe(operation);
      expect(command.executionMode).toBe('server-delegating');
    };

    const refusalOf = async (run: () => Promise<void>): Promise<CliError> => {
      try {
        await run();
      } catch (err) {
        expect(err).toBeInstanceOf(CliError);
        return err as CliError;
      }
      throw new Error('expected the command to be refused');
    };

    const typeModule = (type: string, label: string): BackendModule =>
      ({
        type,
        label,
        labelPlural: `${label}s`,
        pathPrefix: `/${type}s`,
        payloadVersion: 3,
        data: {
          schema: {
            title: { type: 'string', required: true, maxLength: 200 },
            status: { type: 'enum', values: ['draft', 'active'], required: true, default: 'draft' },
          },
        },
        slugPattern: [{ op: 'slugify', field: 'title' }],
        systemPrompt: { roleNoun: `${label}s` },
        backend: {},
      }) as unknown as BackendModule;

    /** The real `describe_types` behind the real `/_meta` router and error handler. */
    const serveRealDescribeTypes = (active: BackendModule[], available: BackendModule[] = active): void => {
      const byType = new Map(available.map((m) => [m.type, m]));
      const on = new Set(active.map((m) => m.type));
      const host = {
        listAvailable: () => available,
        listEntities: () => active,
        getEntity: (t: string) => (on.has(t) ? (byType.get(t) ?? null) : null),
        getAvailable: (t: string) => byType.get(t) ?? null,
        isActive: (t: string) => on.has(t),
      } as unknown as ProjectPluginHost;
      const deps = { host, serialization: new SerializationEngine(host) } as unknown as DiscoveryDeps;
      const core = {
        describeTypes: (input?: DescribeTypesInput) => coreDescribeTypes(deps, input),
      } as unknown as DiscoveryCore;
      const app = express();
      app.use('/api/projects/:projectId/_meta', metaRouter(core, {} as ExpansionContext));
      app.use(errorHandler);
      passThrough = app;
    };

    /**
     * ASSUMPTION:dev-0013 — the criterion names the field `version`; the core
     * operation has always emitted it as `payloadVersion` (as `overview` does),
     * and the CLI prints the operation's envelope unchanged.
     */
    it('[ac:ac-c4s-describe-type-t-view-v-z] c4s describe --type <t> prints the describe_types envelope { types: [ { type, label, version, schemas, constraints, contentFields, selectableFields, searchableFields } ] }', async () => {
      serveRealDescribeTypes([typeModule('widget', 'Widget'), typeModule('gadget', 'Gadget')]);
      await runDescribe(args('describe', '--type', 'widget'));
      expect(called()).toBe('/_meta/types?type=widget');

      const out = printed();
      expect(Object.keys(out)).toEqual(['types']);
      const types = out.types as Array<Record<string, unknown>>;
      const entry = types[0];
      expect(entry).toBeDefined();
      if (!entry) throw new Error('no entry');
      expect(Object.keys(entry).sort()).toEqual(
        ['constraints', 'contentFields', 'label', 'payloadVersion', 'schemas', 'searchableFields', 'selectableFields', 'type'].sort(),
      );
      expect(entry.type).toBe('widget');
      expect(entry.label).toBe('Widget');
      expect(entry.payloadVersion).toBe(3);
      expect(entry.schemas).toEqual({ record: expect.objectContaining({ type: 'object' }) });
      expect(Array.isArray(entry.selectableFields)).toBe(true);
      expect(entry.searchableFields).toEqual(expect.arrayContaining(['title']));
    });

    it('[ac:ac-c4s-describe-type-t-view-v-z-2] c4s describe without --type is refused as an input error, before any request', async () => {
      const refusal = await refusalOf(() => runDescribe(args('describe')));
      expect(refusal.code).toBe('INVALID_ARGS');
      expect(refusal.message).toContain('--type');
      expect(codeToExit(refusal.code)).toBe(4);
      expect(seen).toEqual([]);
      expect(stdout).toBe('');
    });

    it('[ac:ac-c4s-describe-type-t-view-v-z-3] the c4s describe --type <t> envelope has exactly one element in types', async () => {
      // Three active types: an answer that fell back to "every type" would have three.
      serveRealDescribeTypes([typeModule('widget', 'Widget'), typeModule('gadget', 'Gadget'), typeModule('gizmo', 'Gizmo')]);
      await runDescribe(args('describe', '--type', 'gadget'));
      const types = printed().types as Array<Record<string, unknown>>;
      expect(types).toHaveLength(1);
      expect(types[0]?.type).toBe('gadget');
    });

    it('[ac:ac-c4s-describe-type-t-view-v-z-4] c4s describe --type <t> for an unknown type ends in INVALID_TYPE', async () => {
      serveRealDescribeTypes([typeModule('widget', 'Widget')]);
      const refusal = await refusalOf(() => runDescribe(args('describe', '--type', 'nope')));
      expect(refusal.code).toBe('INVALID_TYPE');
      expect(codeToExit(refusal.code)).toBe(4);
      // The request reached the operation: it is the core that does not know the type.
      expect(called()).toBe('/_meta/types?type=nope');
      expect(stdout).toBe('');
    });

    it('[ac:ac-c4s-describe-type-t-view-v-z-5] c4s describe --type <t> for a deactivated type ends in INVALID_TYPE', async () => {
      // `ghost` is installed (available) but not active in config.entities.
      serveRealDescribeTypes([typeModule('widget', 'Widget')], [typeModule('widget', 'Widget'), typeModule('ghost', 'Ghost')]);
      const refusal = await refusalOf(() => runDescribe(args('describe', '--type', 'ghost')));
      expect(refusal.code).toBe('INVALID_TYPE');
      expect(codeToExit(refusal.code)).toBe(4);
      expect(called()).toBe('/_meta/types?type=ghost');
      expect(stdout).toBe('');
    });

    it('[ac:ac-komendy-discovery-c4s-catalog-c4s] c4s catalog runs the M39 overview operation through the server (server-delegating)', async () => {
      delegates(catalogCommand, 'catalog', 'overview');
      reply = { roots: [], types: { ac: { count: 2 } }, tagCount: 1, claude4spec: '0.0.0' };
      await runCatalog(args('catalog'));
      expect(called()).toBe('/_meta/overview');
      expect(seen[0]?.method).toBe('GET');
      expect(printed()).toEqual(reply);
    });

    it('[ac:ac-komendy-discovery-c4s-catalog-c4s-2] c4s describe --type <t> runs the M39 describe_types operation through the server (server-delegating)', async () => {
      delegates(describeCommand, 'describe', 'describe_types');
      reply = { types: [{ type: 'ac' }] };
      await runDescribe(args('describe', '--type', 'ac'));
      expect(called()).toBe('/_meta/types?type=ac');
      expect(printed()).toEqual(reply);
    });

    it('[ac:ac-komendy-discovery-c4s-catalog-c4s-3] c4s list-tags runs the M39 list_tags operation through the server (server-delegating)', async () => {
      delegates(listTagsCommand, 'list-tags', 'list_tags');
      reply = { items: [{ tag: 'cli' }], total: 1, hasMore: false };
      await runListTags(args('list-tags', '--with-counts'));
      // The core projection `/tags/list`, not the UI's `/tags`.
      expect(called()).toMatch(/^\/tags\/list\?withCounts=true/);
      expect(printed()).toEqual(reply);
    });

    it('[ac:ac-komendy-discovery-c4s-catalog-c4s-4] c4s list-entities --type <t> [--tags] runs the M39 list_entities operation through the server (server-delegating)', async () => {
      delegates(listEntitiesCommand, 'list-entities', 'list_entities');
      reply = { items: [], total: 0, hasMore: false };
      await runListEntities(args('list-entities', '--type', 'ac'));
      expect(called()).toBe('/entities/ac/list');

      seen = [];
      stdout = '';
      await runListEntities(args('list-entities', '--type', 'ac', '--tags', 'cli,m11'));
      expect(called()).toBe('/entities/ac/list?tags=cli%2Cm11');
      expect(printed()).toEqual(reply);
    });

    it('[ac:ac-komendy-discovery-c4s-catalog-c4s-5] c4s list-pages runs the M39 list_pages operation through the server (server-delegating)', async () => {
      delegates(listPagesCommand, 'list-pages', 'list_pages');
      reply = { items: [{ path: 'a.md' }], total: 1, hasMore: false };
      await runListPages(args('list-pages', '--root-id', 'pages'));
      // The operation BY NAME over the project's MCP mount on the server.
      expect(toolCalls).toEqual([{ op: 'list_pages', input: expect.objectContaining({ rootId: 'pages' }) }]);
      expect(seen.length).toBeGreaterThan(0);
      expect(seen.every((r) => /^\/api\/projects\/[^/]+\/mcp/.test(r.url))).toBe(true);
      expect(printed()).toEqual(reply);
    });

    it('[ac:ac-komendy-discovery-c4s-catalog-c4s-6] c4s search-pages runs the M39 search_pages operation through the server (server-delegating)', async () => {
      delegates(searchPagesCommand, 'search-pages', 'search_pages');
      reply = { items: [], total: 0, hasMore: false };
      await runSearchPages(args('search-pages', '--query', 'budget'));
      expect(called()).toBe('/pages/search?q=budget');
      expect(printed()).toEqual(reply);
    });

    it('[ac:ac-komendy-discovery-c4s-catalog-c4s-7] c4s search-entities runs the M39 search_entities operation through the server (server-delegating)', async () => {
      delegates(searchEntitiesCommand, 'search-entities', 'search_entities');
      reply = { searchedFields: ['title'], items: [], total: 0, hasMore: false };
      await runSearchEntities(args('search-entities', '--type', 'ac', '--query', 'x'));
      expect(called()).toBe('/entities/ac/search?q=x');
      expect(printed()).toEqual(reply);
    });

    it('[ac:ac-komendy-discovery-c4s-catalog-c4s-8] c4s resolve-identity runs the M39 resolve_identity operation through the server (server-delegating)', async () => {
      delegates(resolveIdentityCommand, 'resolve-identity', 'resolve_identity');
      reply = { candidates: [{ type: 'ac', slug: 'alpha' }] };
      await runResolveIdentity(args('resolve-identity', '--query', 'alph'));
      expect(called()).toBe('/_meta/identities?q=alph');
      expect(printed()).toEqual(reply);
    });

    it('[ac:ac-komendy-discovery-c4s-catalog-c4s-9] c4s check-consistency runs the M39 check_consistency operation through the server (server-delegating)', async () => {
      delegates(checkConsistencyCommand, 'check-consistency', 'check_consistency');
      reply = { summary: { total: 0 }, findings: [] };
      await runCheckConsistency(args('check-consistency'));
      expect(called()).toBe('/_meta/consistency');
      expect(printed()).toEqual(reply);
    });

    /**
     * No pagination semantics of the CLI's own: `--limit`/`--offset` go onto the
     * wire as given, an absent one is not defaulted, and the page the operation
     * answers — its `items`, `total`, `hasMore` — is printed as it came, not
     * re-sliced, re-counted or followed to the next page. A command whose
     * operation does not paginate refuses the flags instead of emulating them.
     */
    it('[ac:ac-komendy-discovery-c4s-catalog-c4s-10] the c4s discovery commands paginate exactly as the M39 operations do, with no pagination semantics of their own', async () => {
      // The operation answers MORE rows than asked and a hasMore the CLI must not act on.
      const page = { items: [{ slug: 'a' }, { slug: 'b' }, { slug: 'c' }], total: 40, hasMore: true };
      const runs: Array<[() => Promise<void>, string]> = [
        [() => runListEntities(args('list-entities', '--type', 'ac', '--limit', '2', '--offset', '7')), '/entities/ac/list?limit=2&offset=7'],
        [() => runListTags(args('list-tags', '--limit', '2', '--offset', '7')), '/tags/list?limit=2&offset=7'],
        [() => runSearchPages(args('search-pages', '--query', 'q', '--limit', '2', '--offset', '7')), '/pages/search?q=q&limit=2&offset=7'],
        [() => runSearchEntities(args('search-entities', '--type', 'ac', '--query', 'q', '--limit', '2', '--offset', '7')), '/entities/ac/search?q=q&limit=2&offset=7'],
      ];
      for (const [run, url] of runs) {
        seen = [];
        stdout = '';
        reply = page;
        await run();
        expect(called()).toBe(url);
        expect(printed()).toEqual(page);
      }

      // list-pages: the operation's own `limit`/`offset` inputs, by name.
      seen = [];
      stdout = '';
      toolCalls = [];
      reply = page;
      await runListPages(args('list-pages', '--root-id', 'pages', '--limit', '2', '--offset', '7'));
      expect(toolCalls).toEqual([{ op: 'list_pages', input: expect.objectContaining({ limit: 2, offset: 7 }) }]);
      expect(printed()).toEqual(page);

      // No flag, no default injected by the transport: the core's default applies.
      seen = [];
      stdout = '';
      reply = page;
      await runListEntities(args('list-entities', '--type', 'ac'));
      expect(called()).toBe('/entities/ac/list');

      // Operations that do not paginate: the flags are refused, not emulated.
      seen = [];
      await expect(runCatalog(args('catalog', '--limit', '1'))).rejects.toMatchObject({ code: 'INVALID_ARGUMENT' });
      await expect(runDescribe(args('describe', '--type', 'ac', '--offset', '1'))).rejects.toMatchObject({
        code: 'INVALID_ARGUMENT',
      });
      await expect(runCheckConsistency(args('check-consistency', '--offset', '1'))).rejects.toMatchObject({
        code: 'INVALID_ARGUMENT',
      });
      await expect(runResolveIdentity(args('resolve-identity', '--query', 'x', '--offset', '1'))).rejects.toMatchObject({
        code: 'INVALID_ARGUMENT',
      });
      expect(seen).toEqual([]);
    });

    it('[ac:ac-komendy-discovery-c4s-catalog-c4s-11] the c4s discovery commands return the M39 operation\'s answer shape unchanged', async () => {
      // Keys in a non-alphabetical order, nested values and a field the CLI has
      // never heard of: printed back identical, key order included.
      const answer = { zeta: 1, items: [{ b: 2, a: 1 }], total: 1, hasMore: false, extra: { nested: [null, 'x'] } };
      const runs: Array<() => Promise<void>> = [
        () => runCatalog(args('catalog')),
        () => runDescribe(args('describe', '--type', 'ac')),
        () => runListTags(args('list-tags')),
        () => runListEntities(args('list-entities', '--type', 'ac')),
        () => runListPages(args('list-pages', '--root-id', 'pages')),
        () => runSearchPages(args('search-pages', '--query', 'q')),
        () => runSearchEntities(args('search-entities', '--type', 'ac', '--query', 'q')),
        () => runResolveIdentity(args('resolve-identity', '--query', 'q')),
        () => runCheckConsistency(args('check-consistency')),
      ];
      for (const run of runs) {
        seen = [];
        stdout = '';
        toolCalls = [];
        reply = answer;
        await run();
        const out = printed();
        expect(out).toEqual(answer);
        expect(Object.keys(out)).toEqual(Object.keys(answer));
        expect(Object.keys((out.items as Array<Record<string, unknown>>)[0] ?? {})).toEqual(['b', 'a']);
      }
    });
  });

  /**
   * Item 24 and the exit-code remap, at the level the CLI owns them: a command
   * that cannot reach a server says so with the code that maps to exit 8, and it
   * says it BEFORE trying the operation.
   */
  describe('no server', () => {
    it('[section:euyb84yv] answers SERVER_NOT_RUNNING from the health-check, not from the operation', async () => {
      await new Promise<void>((resolve) => server.close(() => resolve()));
      __resetDelegateTargets();
      await expect(runCatalog(args('catalog'))).rejects.toMatchObject({
        code: 'SERVER_NOT_RUNNING',
        hint: expect.stringContaining('npx @inharness-ai/claude4spec'),
      });
      // Nothing was attempted against the operation's route.
      expect(seen).toEqual([]);
      // Reopened so the shared afterEach close is a no-op rather than a hang.
      await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    });
  });
});
