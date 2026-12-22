/**
 * 2.2.26 — AC `ac-system-prompt-acceptance-test-grep-r` (M13 `0dsek8zc`, `gpp6cy0t`).
 *
 * Two halves:
 *  1. SOURCE: `endpointCount|dtoCount|tableCount|dto-tools:` appears nowhere under
 *     `src/` outside `core/plugin-host/` and `entities/` — no consumer names a
 *     type's counter or custom server by hand.
 *  2. BEHAVIOUR: a project whose only active type-contributing plugin is the
 *     endpoint plugin (the dto and database-table plugins in `disabledPlugins`)
 *     gets, on a real consolidated host: the host-owned `entity-tools` line, the
 *     custom `endpoint-tools: link_dto, unlink_dto` line, and `<entities>` rows
 *     and role nouns of the active type only. The custom servers of the disabled
 *     plugins are never mounted, so the prompt cannot advertise them.
 */

import fs from 'node:fs';
import path from 'node:path';
import express from 'express';
import { describe, expect, it } from 'vitest';
import { PluginRegistryImpl } from '../../../src/server/core/plugin-host/registry.js';
import { pluginBlacklistEntry } from '../../../src/server/core/plugin-host/disabled-plugins.js';
import type { BackendModule, MountContext, ProjectPluginHost } from '../../../src/server/core/plugin-host/types.js';
import { createMcpServer, mcpTool, z } from '../../../src/server/plugin-runtime/index.js';
import { buildSystemPrompt } from '../../../src/server/services/chat-context.js';
import { SPEC_PROJECT_TYPE } from '../../../src/server/project-types/entries.js';
import { registerFixtureEnvelope } from '../../helpers/fixture-envelope.js';
import { FIXTURE_DATA, FIXTURE_SLUG_PATTERN } from '../../helpers/fixture-module.js';

const REPO_ROOT = path.join(import.meta.dirname, '../../..');
const SRC = path.join(REPO_ROOT, 'src');

/* ───────────────────────────── 1. the grep ───────────────────────────── */

/** Every file under `src/`, the way `grep -r` walks it. */
function walk(dir: string, out: string[] = []): string[] {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === 'node_modules') continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full, out);
    else if (entry.isFile()) out.push(full);
  }
  return out;
}

/** Outside `core/plugin-host/` and `entities/` — the two homes of the per-type shapes. */
function isExempt(file: string): boolean {
  const rel = path.relative(SRC, file).split(path.sep).join('/');
  return rel.includes('core/plugin-host/') || /(^|\/)entities\//.test(rel);
}

describe('[ac:ac-system-prompt-acceptance-test-grep-r] no per-type counter or custom-server literal outside the host', () => {
  it('grep -r "endpointCount|dtoCount|tableCount|dto-tools:" src/ outside core/plugin-host/ and entities/ = zero matches', () => {
    const pattern = /endpointCount|dtoCount|tableCount|dto-tools:/;
    const hits: string[] = [];
    const files = walk(SRC);
    // Sanity: the walk reaches the tree at all, so an empty hit list means something.
    expect(files.length).toBeGreaterThan(100);
    for (const file of files) {
      if (isExempt(file)) continue;
      const lines = fs.readFileSync(file, 'utf8').split('\n');
      lines.forEach((text, i) => {
        if (pattern.test(text)) hits.push(`${path.relative(REPO_ROOT, file)}:${i + 1}: ${text.trim()}`);
      });
    }
    expect(hits).toEqual([]);
  });
});

/* ───────────────────── 2. the endpoint-only project ───────────────────── */

const ENDPOINT_PLUGIN = '@fixture/plugin-endpoint';
const DTO_PLUGIN = '@fixture/plugin-dto';
const TABLE_PLUGIN = '@fixture/plugin-database-table';

/** A type of the pool; `tools` are the names of its custom `${type}-tools` server, when it has one. */
function typeModule(type: string, roleNoun: string, narrativeBlock: string, tools: string[]): BackendModule {
  return {
    type,
    data: FIXTURE_DATA,
    slugPattern: FIXTURE_SLUG_PATTERN,
    payloadVersion: 1,
    label: type,
    labelPlural: `${type}s`,
    pathPrefix: `/${type}s`,
    systemPrompt: {
      roleNoun,
      narrativeBlock,
      ...(tools.length > 0 ? { mcpToolsLine: `${type}-tools: ${tools.join(', ')}` } : {}),
    },
    backend:
      tools.length > 0
        ? {
            mcpServer: () =>
              createMcpServer({
                name: `${type}-tools`,
                tools: tools.map((name) =>
                  mcpTool(name, `${name} on a ${type}`, { slug: z.string() }, async () => ({
                    content: [{ type: 'text' as const, text: '{}' }],
                  })),
                ),
              }),
          }
        : {},
  } as unknown as BackendModule;
}

/** The generic server the host registers once per project — it carries no type of its own. */
const ENTITY_TOOLS = [
  'create_entities',
  'get_entities',
  'update_entities',
  'delete_entities',
  'list_entities',
  'search_entities',
  'describe_entity_type',
  'resolve_identity',
];

/** The three type-contributing plugins of the pool; `disabled` are switched off in the project. */
function projectHost(disabled: string[]): ProjectPluginHost {
  const registry = new PluginRegistryImpl();
  registerFixtureEnvelope(
    registry,
    typeModule('endpoint', 'HTTP endpoints', 'ENDPOINT-ROW: HTTP endpoints, link their DTOs.', ['link_dto', 'unlink_dto']),
    ENDPOINT_PLUGIN,
  );
  registerFixtureEnvelope(
    registry,
    typeModule('dto', 'Data transfer objects', 'DTO-ROW: payload shapes.', ['frob_dto']),
    DTO_PLUGIN,
  );
  registerFixtureEnvelope(
    registry,
    typeModule('database-table', 'Relational tables', 'TABLE-ROW: relational tables.', []),
    TABLE_PLUGIN,
  );
  const host = registry.consolidate(pluginBlacklistEntry(disabled), SPEC_PROJECT_TYPE);
  const ctx = {
    app: express(),
    registerMcpServer: (name: string, factory: () => never) => host.registerMcpServer(name, factory),
    registerEntityService: (type: string, svc: unknown) => host.registerEntityService(type, svc as never),
  } as unknown as MountContext;
  host.mountBackend(ctx);
  return host;
}

/**
 * The turn's mount as the prompt sees it: the host-owned `entity-tools`, then
 * every custom server the host actually builds, with the tools it declares —
 * read from the same registry (`buildMcpServers` / `listTypeTools`).
 */
function inventoryOf(host: ProjectPluginHost): Array<{ name: string; tools: string[] }> {
  const custom = host.buildMcpServers().map(({ name }) => ({
    name,
    tools: host.listTypeTools(name.replace(/-tools$/, '')).map((t) => t.name),
  }));
  return [{ name: 'entity-tools', tools: ENTITY_TOOLS }, ...custom];
}

function promptOf(host: ProjectPluginHost): string {
  return buildSystemPrompt({
    host,
    projectName: 'Endpoint only',
    cwd: '/tmp/endpoint-only',
    roots: [{ id: 'pages', name: 'pages', dir: 'pages', kind: 'pages', builtin: true }],
    currentPagePath: null,
    currentPageBody: null,
    mcpInventory: inventoryOf(host),
  });
}

function entitiesBlock(prompt: string): string {
  return /<entities>[\s\S]*?<\/entities>/.exec(prompt)?.[0] ?? '';
}

describe('[ac:ac-system-prompt-acceptance-test-grep-r] [section:0dsek8zc] a project where the endpoint plugin is the only active type-contributing plugin', () => {
  const host = projectHost([DTO_PLUGIN, TABLE_PLUGIN]);
  const prompt = promptOf(host);

  it('the host reads the activity off disabledPlugins: endpoint active, dto and database-table inactive', () => {
    expect(host.listEntities().map((m) => m.type)).toEqual(['endpoint']);
    expect(host.partition().types.inactive).toEqual(expect.arrayContaining(['dto', 'database-table']));
  });

  it('[section:gpp6cy0t] carries the host-owned entity-tools line and the custom endpoint-tools line, and no server of an inactive plugin', () => {
    expect(prompt).toContain(`<mcp name="entity-tools">${ENTITY_TOOLS.join(', ')}</mcp>`);
    expect(prompt).toContain('<mcp name="endpoint-tools">link_dto, unlink_dto</mcp>');
    const mcpNames = [...prompt.matchAll(/<mcp name="([^"]+)"/g)].map(([, n]) => n);
    expect(mcpNames).toEqual(['entity-tools', 'endpoint-tools']);
    expect(prompt).not.toContain('frob_dto');
    expect(prompt).not.toMatch(/dto-tools|database-table-tools/);
  });

  it('<entities> holds one row, of the active type only', () => {
    const block = entitiesBlock(prompt);
    const rowTypes = [...block.matchAll(/<entity type="([^"]+)">/g)].map(([, t]) => t);
    expect(rowTypes).toEqual(['endpoint']);
    expect(block).toContain('<entity type="endpoint">ENDPOINT-ROW: HTTP endpoints, link their DTOs.</entity>');
    expect(prompt).not.toContain('DTO-ROW');
    expect(prompt).not.toContain('TABLE-ROW');
  });

  it('role nouns and the embed type union name the active type only', () => {
    expect(prompt).toContain('<inline_mention type="endpoint" slug="..."/>');
    expect(prompt).not.toContain('Data transfer objects');
    expect(prompt).not.toContain('Relational tables');
    expect(prompt).not.toMatch(/type="[^"]*\b(dto|database-table)\b[^"]*" slug="\.\.\."/);
  });

  it('with every plugin active the same prompt carries all three — the difference is the activity, nothing else', () => {
    const all = promptOf(projectHost([]));
    const rowTypes = [...entitiesBlock(all).matchAll(/<entity type="([^"]+)">/g)].map(([, t]) => t);
    // The host lists types in its own (type-name) order.
    expect([...rowTypes].sort()).toEqual(['database-table', 'dto', 'endpoint']);
    expect(all).toContain('<mcp name="dto-tools">frob_dto</mcp>');
    const union = /<inline_mention type="([^"]+)" slug="\.\.\."\/>/.exec(all)?.[1] ?? '';
    expect(union.split('|').sort()).toEqual(['database-table', 'dto', 'endpoint']);
  });
});
