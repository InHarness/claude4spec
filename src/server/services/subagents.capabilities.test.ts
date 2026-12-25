import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createPluginTestApp, type PluginTestApp } from '../../../tests/helpers/plugin-test-setup.js';
import { hostProjectTypeRegistry, typeItemsOf } from '../project-types/registry.js';
import { projectCapabilitySet } from '../project-types/capabilities.js';
import { KNOWN_CONTEXT_TYPES, subagentsFor } from './chat-context.js';
import type { ChatContextType } from '../../shared/entities.js';
import { overlayServerNamesFor, pluginServerNamesFor, turnToolCell } from '../operations/profile-gate.js';

/**
 * 2.1.77 (M45 `37ogwcgx`, Odczyt możliwości) — the built-in subagents follow the
 * project's capability set. A `skill` project has neither `entities` nor
 * `briefs`: `spec-explore`'s MCP allow-list is the `reference-tools` rows of the
 * definition table (plus the skill channel) and nothing from an entity server,
 * and `diff-explore` is never built — no turn of the project carries it.
 * Proven on a real `skill` project context (its plugin host, its registered
 * context types), against a `spec` control.
 */
describe('M45 subagents in a `skill` project (2.1.77)', () => {
  let skill: PluginTestApp;
  let spec: PluginTestApp;
  const capsOf = (slug: string) => projectCapabilitySet(typeItemsOf(hostProjectTypeRegistry().get(slug)!));

  beforeAll(async () => {
    skill = await createPluginTestApp([], { projectType: 'skill' });
    spec = await createPluginTestApp([]);
  }, 120_000);

  afterAll(async () => {
    await skill?.cleanup();
    await spec?.cleanup();
  });

  const entityServerTool = (tool: string) =>
    tool.startsWith('mcp__entity-tools__') ||
    tool === 'mcp__reference-tools__find_references' ||
    // a per-type entity server (`<type>-tools`) of any type in the pool
    spec.host.listAvailable().some((m) => tool.startsWith(`mcp__${m.type}-tools__`));

  it('[ac:ac-w-projekcie-typu-skill-allow-lista-de] [section:37ogwcgx] in a `skill` project the `spec-explore` allow-list contains no tool of an entity server', () => {
    const caps = capsOf('skill');
    expect(caps.has('entities')).toBe(false);
    for (const ct of skill.contextTypes as ChatContextType[]) {
      const explore = subagentsFor({ pluginHost: skill.host }, ct, false, () => true, undefined, caps).find((s) => s.name === 'spec-explore');
      expect(explore, ct).toBeDefined();
      const tools = explore!.tools ?? [];
      expect(tools.filter(entityServerTool), ct).toEqual([]);
      // What stays: the `reference-tools` reads of the definition table.
      expect(tools).toEqual(
        expect.arrayContaining([
          'mcp__reference-tools__list_pages',
          'mcp__reference-tools__search_pages',
          'mcp__reference-tools__get_page',
          'mcp__reference-tools__get_sections',
          'mcp__reference-tools__get_page_outline',
          'mcp__reference-tools__check_consistency',
        ]),
      );
      expect(explore!.prompt).not.toContain('get_entities');
    }
    // Control: a `spec` project's `spec-explore` reads the entity graph.
    const specTools =
      subagentsFor({ pluginHost: spec.host }, 'chat', false, () => true, undefined, capsOf('spec')).find((s) => s.name === 'spec-explore')!
        .tools ?? [];
    expect(specTools).toEqual(
      expect.arrayContaining(['mcp__entity-tools__get_entities', 'mcp__reference-tools__find_references']),
    );
  });

  /**
   * 2.2.33 (M45 `45ftkn3d`, M44 `3f5ej79s`) — on a real `spec` project the entity half
   * of `spec-explore` is exactly the tools of the entity servers (the generic
   * `entity-tools` and every plugin server of the pool) whose effective cell is
   * `entities:read`, each named `mcp__<server>__<tool>`; no tool of those servers with
   * the cell `entities:write` is listed. Computed here independently, from the pool and
   * the one cell definition (`turnToolCell`).
   */
  it('[section:45ftkn3d] a spec project\'s spec-explore lists exactly the entity-server tools with the cell entities:read', () => {
    const host = spec.host;
    const layers = host.pluginServerLayers?.();
    const plugin = pluginServerNamesFor(host.listEntities().map((m) => m.type), layers);
    const overlay = overlayServerNamesFor(layers);
    const isEntityServer = (name: string) => name === 'entity-tools' || plugin.has(name);
    const reads: string[] = [];
    const writes: string[] = [];
    for (const { name, server } of host.buildMcpServers({ include: isEntityServer })) {
      for (const t of server.tools ?? []) {
        const cell = turnToolCell(t, { server: name, plugin: plugin.has(name) || overlay.has(name), overlay: overlay.has(name) });
        const qualified = `mcp__${name}__${t.name}`;
        if (cell?.przedmiot === 'entities' && cell.dzialanie === 'read') reads.push(qualified);
        else writes.push(qualified);
      }
    }
    for (const t of ['get_entities', 'list_entities', 'search_entities', 'describe_entity_type', 'resolve_identity']) {
      expect(reads).toContain(`mcp__entity-tools__${t}`);
    }
    expect(writes).toContain('mcp__entity-tools__create_entities');
    const tools =
      subagentsFor({ pluginHost: host }, 'chat', false, () => true, undefined, capsOf('spec')).find((s) => s.name === 'spec-explore')!
        .tools ?? [];
    const entityHalf = tools.filter((t) => isEntityServer(t.split('__')[1] ?? ''));
    expect([...entityHalf].sort()).toEqual([...reads].sort());
    for (const w of writes) expect(tools, w).not.toContain(w);
    // The rest of the list is unchanged: built-ins, `find_references`, the `reference-tools` rows, the skill channel.
    expect(tools.filter((t) => !entityHalf.includes(t))).toEqual([
      'Read',
      'Grep',
      'Glob',
      'mcp__reference-tools__find_references',
      'mcp__reference-tools__check_consistency',
      'mcp__reference-tools__get_page_outline',
      'mcp__reference-tools__list_pages',
      'mcp__reference-tools__search_pages',
      'mcp__reference-tools__get_page',
      'mcp__reference-tools__get_sections',
      'mcp__skill-tools__load_skill_file',
    ]);
  });

  it('[ac:ac-w-projekcie-typu-skill-tablica-subage] in a `skill` project the `subagents` array of no turn contains the `diff-explore` definition', () => {
    const caps = capsOf('skill');
    expect(caps.has('briefs')).toBe(false);
    // Every turn the project can run is one of its registered context types…
    expect(skill.contextTypes).not.toContain('codebase_chat');
    for (const ct of skill.contextTypes as ChatContextType[]) {
      const names = subagentsFor({ pluginHost: skill.host }, ct, false, () => true, undefined, caps).map((s) => s.name);
      expect(names, ct).not.toContain('diff-explore');
      expect(names, ct).toContain('spec-explore');
    }
    // …and even asked for the code map's every row, the definition is not built.
    for (const ct of KNOWN_CONTEXT_TYPES) {
      expect(subagentsFor({ pluginHost: skill.host }, ct, false, () => true, undefined, caps).map((s) => s.name), ct).not.toContain(
        'diff-explore',
      );
    }
    // Control: a project with `briefs` (a `codebase` project, M74 — `spec` has no
    // `briefs`) carries it in its brief turn (`codebase_chat`).
    expect(capsOf('codebase').has('briefs')).toBe(true);
    expect(subagentsFor({ pluginHost: spec.host }, 'codebase_chat', false, () => true, undefined, capsOf('codebase')).map((s) => s.name)).toContain(
      'diff-explore',
    );
  });

  /**
   * 2.2.8 (M45 `vof0iiji`, `45ftkn3d`): `project` is a field of the read tools
   * `spec-explore` already names, so a turn whose read tools declare it gets the
   * same allow-list — with or without `entities`; only the prompt widens.
   */
  it('[section:vof0iiji] reading another project adds no name to the spec-explore allow-list', () => {
    for (const [app, slug] of [
      [skill, 'skill'],
      [spec, 'spec'],
    ] as const) {
      const caps = capsOf(slug);
      const explore = (readsOthers: boolean) =>
        subagentsFor({ pluginHost: app.host }, 'chat', false, () => true, undefined, caps, readsOthers).find(
          (s) => s.name === 'spec-explore',
        )!;
      expect(explore(true).tools, slug).toEqual(explore(false).tools);
      const names = (readsOthers: boolean) =>
        subagentsFor({ pluginHost: app.host }, 'chat', false, () => true, undefined, caps, readsOthers).map((s) => s.name);
      expect(names(true), slug).toEqual(names(false));
    }
  });
});
