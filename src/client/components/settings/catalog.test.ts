import { describe, it, expect } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  assembleSettings,
  parseLines,
  visibleElements,
  type CardDraft,
  type ConfigKeyPath,
  type ElementContext,
} from './registry.js';
import { KIND_DECLARATIONS, SYSTEM_ROOTS } from '../../../shared/root-kinds.js';
import { SUPPORTED_LANGUAGES } from '../../../shared/languages.js';
import type { ConfigResponse } from '../../lib/api.js';
import { staticSettingsContributions } from './SettingsPage.js';
import { formatRequirement } from '../../../shared/project-types.js';
import { MODULE_REQUIREMENTS } from '../../../server/project-types/module-requirements.js';
import { DISABLED_PLUGINS_KEY } from '../../../server/core/plugin-host/disabled-plugins.js';

/**
 * 0.2.113 §1.6 — the card catalog after the move to owning modules. The page is
 * assembled from declarations, so the catalog is checkable without a browser.
 */
describe('/settings card catalog (0.2.113 §1.6)', () => {
  const page = assembleSettings(staticSettingsContributions(), 'project');
  const workspacePage = assembleSettings(staticSettingsContributions(), 'workspace');
  const byAnchor = new Map([...page, ...workspacePage].map((c) => [c.decl.anchor, c]));

  it('renders the core cards in group → weight order', () => {
    expect(page.map((c) => c.decl.anchor)).toEqual([
      // 2.1.142 (M24 `va7hqsxc`): `#user-section` is a workspace card now.
      'project',
      // 2.1.93 (M64 `sgayj9tv`): Project group, weight 20 — no capability set here, nothing filtered.
      'spec-projects',
      // 2.1.158 (M28 `rqw08s3l`): no `#git` card — the module contributes nothing to settings.
      'directories',
      // 2.2.26 (M13 `4ckqwi8t`): `#sidebar-menu` replaces `#entities` — Project group, weight 50.
      'sidebar-menu',
      // 2.1.99: the old External Integrations card split — M12 `#external-mcp` (10), M22 `#external-skills` (20).
      'external-mcp',
      'external-skills',
      // 2.2.26 (M13 `4ckqwi8t`): `#plugins` — Plugins group, weight 5, no requirement.
      'plugins',
      'agent',
      'skills',
      // 2.1.129 (M65 `t7fw7nwq`, M63 `kxc054ww`): no `#implementation` nor `#plan-execution`.
      'about',
      'index-status',
      'danger-zone',
    ]);
  });

  /**
   * 2.1.58 — the `Zakres` column of every declarant's card table: Appearance
   * (M50) and Plugin pool (M33) move to the workspace settings page; every
   * other module's card is declared `projekt` and stays on `/settings`.
   */
  it.each([
    ['6tn2yf92', 'appearance', 'workspace'],
    ['df0ri1ao', 'plugin-pool', 'workspace'],
    // 2.1.142 (M24 `va7hqsxc`): the User card moved to the workspace settings page.
    ['va7hqsxc', 'user-section', 'workspace'],
    // 2.1.158 (M05 `m26agsec`): the workspace's Anthropic API key card.
    ['m26agsec', 'anthropic-api-key', 'workspace'],
    ['m26psec', 'project', 'project'],
    ['m26psec', 'directories', 'project'],
    ['4ckqwi8t', 'sidebar-menu', 'project'],
    ['4ckqwi8t', 'plugins', 'project'],
    ['9xlpfbip', 'external-mcp', 'project'],
    ['f9j5likb', 'external-skills', 'project'],
    ['m26agsec', 'agent', 'project'],
    ['1osy2o5r', 'skills', 'project'],
    ['sgayj9tv', 'spec-projects', 'project'],
    ['7f76eszm', 'about', 'project'],
    ['7f76eszm', 'index-status', 'project'],
    ['nvqp58hv', 'danger-zone', 'project'],
  ] as const)('[section:%s] card #%s declares scope %s', (_section, anchor, scope) => {
    const decl = staticSettingsContributions()
      .flatMap((c) => c.cards ?? [])
      .find((c) => c.anchor === anchor);
    expect(decl, anchor).toBeDefined();
    expect(decl!.scope).toBe(scope);
    expect((scope === 'workspace' ? workspacePage : page).some((c) => c.decl.anchor === anchor)).toBe(true);
    expect((scope === 'workspace' ? page : workspacePage).some((c) => c.decl.anchor === anchor)).toBe(false);
  });

  it('[section:6tn2yf92] [section:df0ri1ao] [section:va7hqsxc] [section:m26agsec] the workspace settings page is User, Appearance (Account), Plugin pool then Anthropic API key (Agent), none with a file-backed element', () => {
    expect(workspacePage.map((c) => c.decl.anchor)).toEqual([
      'user-section',
      'appearance',
      // 2.1.161 (M54 `odphlx9b`): no `#runner-hosts` card — hosts live on `/workspace/hosts`.
      'plugin-pool',
      'anthropic-api-key',
    ]);
    expect(workspacePage.flatMap((c) => c.elements).map((e) => [e.id, e.kind])).toEqual([
      ['remote-account', 'custom'],
      ['theme', 'custom'],
      ['plugin-pool', 'custom'],
      ['anthropic-api-key', 'custom'],
    ]);
    expect(workspacePage.flatMap((c) => c.elements).some((e) => e.configKey !== undefined || (e.keys?.length ?? 0) > 0)).toBe(
      false,
    );
  });

  it('[section:odphlx9b] no settings page has a #runner-hosts card nor a runner-host-list element', () => {
    for (const cards of [page, workspacePage]) {
      expect(cards.some((c) => c.decl.anchor === 'runner-hosts')).toBe(false);
      expect(cards.flatMap((c) => c.elements).some((e) => e.id === 'runner-host-list')).toBe(false);
    }
  });

  it('the settings module owns only About and Index status', () => {
    expect(page.filter((c) => c.decl.owner === 'settings').map((c) => c.decl.anchor)).toEqual(['about', 'index-status']);
  });

  it('places each element where §1.6 says, in weight order', () => {
    expect(byAnchor.get('project')!.elements.map((e) => [e.id, e.kind])).toEqual([
      ['name', 'text'],
      ['description', 'textarea'],
      ['language', 'select'],
      ['writing-style', 'select'],
    ]);
    expect(byAnchor.get('directories')!.elements.map((e) => [e.id, e.kind])).toEqual([
      // 2.1.8: the artifact *Dir path elements are gone — system roots live in code.
      ['roots', 'custom'],
    ]);
    expect(byAnchor.get('agent')!.elements.map((e) => e.id)).toEqual([
      'conversational-language',
      'block-direct-file-access',
      'claude-use-preset',
      'file-access-enforcement',
      'allowed-paths',
      'always-excluded',
      'disallowed-paths',
      // 2.1.158 (M05 `vb68d7ge`): the read-only view; the editable key is the workspace card's.
      'workspace-api-key',
    ]);
    // 2.1.158 (M05 `m26agsec`, `i7e1bell`): Agent group, card weight 10, element weight 80.
    const keyCard = byAnchor.get('anthropic-api-key')!;
    expect([keyCard.decl.group, keyCard.decl.weight]).toEqual(['Agent', 10]);
    expect(keyCard.elements.map((e) => [e.id, e.weight, e.effectMessage])).toEqual([
      [
        'anthropic-api-key',
        80,
        'Applies from the next agent turn in every project of this workspace, also in resumed conversations.',
      ],
    ]);
    expect(byAnchor.get('agent')!.elements.find((e) => e.id === 'workspace-api-key')!.weight).toBe(80);
    expect(byAnchor.get('external-mcp')!.elements.map((e) => [e.id, e.weight])).toEqual([['mcp-connection', 20]]);
    // 2.2.26 (M13 `4ckqwi8t`): `#plugins` (Plugins, 5, no requirement) holds one element, Plugins (10),
    // writing the plugin blacklist alone, with the context-rebuild message.
    const pluginsCard = byAnchor.get('plugins')!;
    expect([pluginsCard.decl.title, pluginsCard.decl.group, pluginsCard.decl.weight, pluginsCard.decl.requires]).toEqual([
      'Plugins',
      'Plugins',
      5,
      undefined,
    ]);
    expect(pluginsCard.elements.map((e) => [e.id, e.label, e.weight, e.keys, e.effectMessage])).toEqual([
      ['plugins', 'Plugins', 10, [[DISABLED_PLUGINS_KEY]], 'Applied — the project context will be rebuilt on the next request'],
    ]);
    expect(byAnchor.get('external-skills')!.elements.map((e) => [e.id, e.weight])).toEqual([['agent-skills', 10]]);
    // 2.1.99: the old single card is gone.
    expect(byAnchor.has('external-integrations')).toBe(false);
    // 2.1.9 (M52 `1osy2o5r`): the `#skills` card, "Fork writing style locally" (80) included.
    expect(byAnchor.get('skills')!.elements.map((e) => [e.id, e.kind, e.weight])).toEqual([
      // 2.1.77 (M52 `1osy2o5r`): no exposure toggle, no scope choice.
      ['skill-name', 'text', 20],
      ['skill-description', 'textarea', 30],
      ['skill-entry', 'text', 40],
      // 2.2.8 (M52 `1osy2o5r`): no `Context types` — the consumer's `Attach in` decides.
      // 2.1.67 (M52 `qtq9iusb`): the confirmation is per name, on the rows of the list.
      ['used-skill-projects', 'custom', 70],
      ['fork-writing-style', 'custom', 80],
    ]);
    // 2.2.8 (M64 `sgayj9tv`): one own element, writing the `access` package
    // (`releases:read` + `patches:write`) — no longer `code.specProjects`.
    expect(byAnchor.get('spec-projects')!.elements.map((e) => [e.id, e.kind, e.weight, e.keys])).toEqual([
      ['spec-projects', 'custom', 10, [['access']]],
    ]);
  });

  it('only file-backed cards get a [Save] — External MCP and External Skills never do', () => {
    const fileBacked = (anchor: string) =>
      byAnchor.get(anchor)!.elements.some((e) => e.configKey !== undefined || (e.keys?.length ?? 0) > 0);
    expect(['project', 'spec-projects', 'directories', 'sidebar-menu', 'plugins', 'agent', 'skills'].every(fileBacked)).toBe(true);
    expect(
      ['user-section', 'appearance', 'external-mcp', 'external-skills', 'plugin-pool', 'anthropic-api-key', 'about', 'index-status', 'danger-zone'].some(
        fileBacked,
      ),
    ).toBe(false);
  });

  it('every file-backed Project/Agent element names when it acts — or deliberately nothing', () => {
    const project = byAnchor.get('project')!.elements;
    expect(
      project.filter((e) => e.id !== 'writing-style').every((e) => e.effectMessage === 'Applies from the next new conversation.'),
    ).toBe(true);
    // 2.2.26 (M15 `m6ukdbsc`): Writing style names the latest of its two effects.
    expect(project.find((e) => e.id === 'writing-style')?.effectMessage).toBe(
      'Applied — new conversations use the new style; resumed conversations keep the style of their first turn.',
    );
    const preset = byAnchor.get('agent')!.elements.find((e) => e.id === 'claude-use-preset')!;
    expect(preset.effectMessage).toBe('Applies from the next agent turn, also in ongoing conversations.');
  });

  /** A draft over one value of `agent.disableDirectFilesystemAccess` (undefined = absent from the file). */
  const ctxWithBlock = (block: boolean | undefined): ElementContext => {
    const draft = {
      get: (key: ConfigKeyPath) =>
        key.join('.') === 'agent.disableDirectFilesystemAccess' ? block : undefined,
    } as unknown as CardDraft;
    return { config: { agent: {} } as unknown as ConfigResponse, draft };
  };
  const agentElement = (id: string) => byAnchor.get('agent')!.elements.find((e) => e.id === id)!;

  it('[ac:ac-ekran-m26-directories-blokuje-przycisk] the Directories card has one element, Roots — no plans/briefs/patches/entities/releases directory fields', () => {
    const elements = byAnchor.get('directories')!.elements;
    expect(elements.map((e) => e.id)).toEqual(['roots']);
    const keys = elements.flatMap((e) => [...(e.configKey ? [e.configKey] : []), ...(e.keys ?? [])]).map((k) => k.join('.'));
    expect(keys).toEqual(['roots']);
    for (const legacy of ['plansDir', 'briefsDir', 'patchesDir', 'entitiesDir', 'releasesDir']) {
      expect(page.flatMap((c) => c.elements).some((e) => e.configKey?.[0] === legacy)).toBe(false);
    }
  });

  /** The base root only — what a fresh project's `config.roots` holds. */
  const USER_ROOTS = [{ id: 'pages', name: 'Pages', dir: 'pages', kind: 'pages' as const, builtin: true }];
  const configWithRoots = { agent: {}, roots: USER_ROOTS, configHash: 'h' } as unknown as ConfigResponse;
  /** A read-only draft over `config` plus one value of `agent.disableDirectFilesystemAccess`. */
  const draftOver = (config: ConfigResponse, block: boolean | undefined): CardDraft =>
    ({
      get: (key: ConfigKeyPath) =>
        key.join('.') === 'agent.disableDirectFilesystemAccess'
          ? block
          : (config as unknown as Record<string, unknown>)[key[0]!],
      set: () => {},
      error: () => null,
      setLiveError: () => {},
      isDirty: () => false,
      saving: false,
      setBusy: () => {},
    }) as CardDraft;
  const renderElement = (cardAnchor: string, id: string, ctx: ElementContext): string => {
    const decl = byAnchor.get(cardAnchor)!.elements.find((e) => e.id === id)!;
    const qc = new QueryClient();
    return renderToStaticMarkup(
      createElement(QueryClientProvider, { client: qc }, createElement(decl.component!, { ...ctx, decl })),
    );
  };

  /**
   * 2.1.167 (M05 `5xehv8t2`, `lr7b5blv`): with Block direct file access
   * unchecked, the file-scope badge follows the static capability of the turn
   * architecture (`agent.toolGating.pathScope`) and is soft in both states; the
   * element shows no hard-sandbox requirement.
   */
  const withPathScope = (pathScope: boolean) =>
    ({
      ...configWithRoots,
      agent: { toolGating: { enforceable: true, strength: 'none', escapeSurfaces: [], pathScope } },
    }) as unknown as ConfigResponse;

  it('[ac:ac-element-file-access-enforcement-przy] unchecked, on an architecture with a native file scope, the badge says Enforced softly — permission rules and a model hint', () => {
    const cfg = withPathScope(true);
    const html = renderElement('agent', 'file-access-enforcement', { config: cfg, draft: draftOver(cfg, false) });
    expect(html).toContain('Enforced softly — permission rules and a model hint');
    expect(html).not.toContain('Enforced by the sandbox');
    expect(html).not.toContain('model hint only');
  });

  it('[ac:ac-element-file-access-enforcement-przy-2] unchecked, on an architecture without a native file scope, the badge says Enforced softly (model hint only)', () => {
    const cfg = withPathScope(false);
    const html = renderElement('agent', 'file-access-enforcement', { config: cfg, draft: draftOver(cfg, false) });
    expect(html).toContain('Enforced softly (model hint only)');
    expect(html).not.toContain('Enforced by the sandbox');
    expect(html).not.toContain('permission rules');
  });

  it('2.1.167: File access enforcement never says hard and shows no hard-sandbox requirement', () => {
    for (const block of [true, false] as const) {
      for (const pathScope of [true, false] as const) {
        const cfg = withPathScope(pathScope);
        const html = renderElement('agent', 'file-access-enforcement', { config: cfg, draft: draftOver(cfg, block) });
        expect(html).toContain('data-testid="file-access-enforcement"');
        expect(html).not.toContain('Enforced by the sandbox');
        expect(html).not.toContain('needs a hard file sandbox');
        expect(html).not.toContain('SANDBOX_REQUIRED');
      }
    }
  });

  /**
   * 2.1.128 (M05 `5xehv8t2`): with Block direct file access checked, the badge
   * says the soft strength the pre-dispatch probe found, and next to it — not in
   * a tooltip — stands what the setting does not cover: MCP server tools. The
   * native-subagent sentence and the runtime's escape-surface suffix are gone.
   */
  const MCP_SCOPE_TEXT = 'MCP server tools are outside this setting — it removes built-in tools only.';
  const withGating = (toolGating?: { enforceable: boolean; escapeSurfaces: string[] }) =>
    ({ ...configWithRoots, agent: toolGating ? { toolGating } : {} }) as unknown as ConfigResponse;

  it('[ac:ac-badge-sily-przy-checkboxie-agent-disa] checked, with the probe confirming the removal, the badge says Tools removed from the catalog (strength: soft)', () => {
    const cfg = withGating({ enforceable: true, escapeSurfaces: [] });
    const html = renderElement('agent', 'file-access-enforcement', { config: cfg, draft: draftOver(cfg, true) });
    expect(html).toContain('Tools removed from the catalog (strength: soft)');
    expect(html).not.toContain('Enforced softly');
  });

  it('[ac:ac-przy-zaznaczonym-agent-disabledirectf] checked, with the probe degrading, the badge says Enforced softly — model hint only', () => {
    const cfg = withGating({ enforceable: false, escapeSurfaces: ['Agent'] });
    const html = renderElement('agent', 'file-access-enforcement', { config: cfg, draft: draftOver(cfg, true) });
    expect(html).toContain('Enforced softly — model hint only');
    expect(html).not.toContain('Tools removed from the catalog');
  });

  it('[ac:ac-przy-zaznaczonym-agent-disabledirectf-2] checked, the element names MCP server tools as outside the setting, next to the badge and outside any tooltip', () => {
    for (const toolGating of [
      { enforceable: true, escapeSurfaces: [] },
      { enforceable: false, escapeSurfaces: ['Agent', 'Task'] },
    ]) {
      const cfg = withGating(toolGating);
      const html = renderElement('agent', 'file-access-enforcement', { config: cfg, draft: draftOver(cfg, true) });
      expect(html).toContain(`>${MCP_SCOPE_TEXT}</span>`);
      expect(html).not.toContain('title=');
      expect(html).not.toMatch(/native subagent|Agent \/ Task|runtime also reports/);
    }
    const unchecked = withGating({ enforceable: true, escapeSurfaces: [] });
    const uncheckedHtml = renderElement('agent', 'file-access-enforcement', {
      config: unchecked,
      draft: draftOver(unchecked, false),
    });
    expect(uncheckedHtml).not.toContain(MCP_SCOPE_TEXT);
  });

  /**
   * 2.1.14 (M05 L17 `m26agsec` / `8lk6hpxp`): "Always excluded" is visible at
   * every value of the flag — the deny-set applies always — while only the
   * editable path fields hide when the box is checked.
   */
  it('[ac:ac-element-always-excluded-na-karcie-age] with Block direct file access checked (the default) the Agent card shows Always excluded, while Allowed paths and Disallowed paths are hidden', () => {
    const agent = byAnchor.get('agent')!.elements;
    for (const block of [undefined, true] as const) {
      const ctx: ElementContext = { config: configWithRoots, draft: draftOver(configWithRoots, block) };
      const shown = visibleElements(agent, ctx).map((e) => e.id);
      expect(shown, `block=${String(block)}`).toContain('always-excluded');
      expect(shown, `block=${String(block)}`).not.toContain('allowed-paths');
      expect(shown, `block=${String(block)}`).not.toContain('disallowed-paths');
      // It renders its content, not an empty shell: the dir of every registry root
      // whose kind has `agentDirectFs = false` (L13), and the note. A root the
      // agent may edit directly (e.g. `skills`, or the user's `pages`) is not listed.
      const html = renderElement('agent', 'always-excluded', ctx);
      expect(html).toContain('data-testid="always-excluded"');
      const denied = SYSTEM_ROOTS.filter((r) => !KIND_DECLARATIONS[r.kind].flags.agentDirectFs);
      expect(denied.length).toBeGreaterThan(0);
      for (const root of denied) expect(html).toContain(`>${root.dir}</li>`);
      for (const root of SYSTEM_ROOTS.filter((r) => KIND_DECLARATIONS[r.kind].flags.agentDirectFs)) {
        expect(html).not.toContain(`>${root.dir}</li>`);
      }
      for (const root of USER_ROOTS) expect(html).not.toContain(`>${root.dir}</li>`);
      expect(html).toContain('This cannot be turned off.');
    }
    // Unchecked: it stays, now above Disallowed paths.
    const unchecked: ElementContext = { config: configWithRoots, draft: draftOver(configWithRoots, false) };
    const shown = visibleElements(agent, unchecked).map((e) => e.id);
    expect(shown).toContain('always-excluded');
    expect(shown.indexOf('always-excluded')).toBe(shown.indexOf('disallowed-paths') - 1);
  });

  it('[ac:ac-lista-elementu-roots-na-karcie-direct] the Roots list on the Directories card lists the user roots and never a system root', () => {
    const ctx: ElementContext = { config: configWithRoots, draft: draftOver(configWithRoots, undefined) };
    const html = renderElement('directories', 'roots', ctx);
    expect(html).toContain('data-root-id="pages"');
    for (const root of SYSTEM_ROOTS) {
      expect(html).not.toContain(`data-root-id="${root.id}"`);
      expect(html).not.toContain(root.dir);
    }
  });

  it('[ac:ac-m26-sekcja-agent-settings-zawiera-d] the Agent card has the conversationalLanguage dropdown and the disableDirectFilesystemAccess checkbox, ticked when the field is absent', () => {
    const lang = agentElement('conversational-language');
    expect(lang.kind).toBe('select');
    expect(lang.configKey).toEqual(['agent', 'conversationalLanguage']);
    expect(lang.useOptions!()!.map((o) => o.value)).toEqual([...SUPPORTED_LANGUAGES]);
    const block = agentElement('block-direct-file-access');
    expect(block.kind).toBe('toggle');
    expect(block.configKey).toEqual(['agent', 'disableDirectFilesystemAccess']);
    expect(block.baseline!({ agent: {} } as unknown as ConfigResponse)).toBe(true);
    expect(block.baseline!({ agent: { disableDirectFilesystemAccess: false } } as unknown as ConfigResponse)).toBe(false);
  });

  /**
   * 2.1.9 (M05 L17 `m26agsec`): the regression note of "Block direct file access"
   * — for a project whose file has no `agent.disableDirectFilesystemAccess`, the
   * box reads checked, and the note names what that costs: git recovery and the
   * c4s CLI. Scaffolding a writing style is no longer on it (it writes through
   * `update_skill_file`, which the flag does not touch).
   */
  it('[ac:ac-istniejacy-projekt-bez-pola-agent-dis] a project without agent.disableDirectFilesystemAccess gets the regression note naming git recovery and the c4s CLI — and not the writing-style scaffold', async () => {
    const block = agentElement('block-direct-file-access');
    expect(block.baseline!({ agent: {} } as unknown as ConfigResponse)).toBe(true);
    const { FILE_ACCESS_REGRESSION_NOTE } = await import('../../chat/settings/agentSettings.js');
    const { renderToStaticMarkup } = await import('react-dom/server');
    const html = renderToStaticMarkup(block.help as Parameters<typeof renderToStaticMarkup>[0]);
    expect(html).toContain('data-testid="file-access-regression-note"');
    const note = /data-testid="file-access-regression-note"[^>]*>([^<]*)</.exec(html)?.[1] ?? '';
    expect(note).toBe(FILE_ACCESS_REGRESSION_NOTE);
    expect(note).toContain('git recovery');
    expect(note).toContain('Fix it with Agent');
    expect(note).toContain('c4s CLI');
    expect(note).not.toMatch(/writing style|scaffold/i);
  });

  /**
   * 2.1.106 (M05 L17 `m26agsec`, Teksty pomocnicze; unit u9): the helper of
   * "Block direct file access" gives the new reasons to uncheck — code, git and
   * the c4s CLI — and no longer implementation artifacts.
   */
  it('[section:m26agsec] the helper of "Block direct file access" renders the 2.1.106 text: uncheck for code, git and the c4s CLI, not for implementation artifacts', async () => {
    const block = agentElement('block-direct-file-access');
    const { BLOCK_DIRECT_FILE_ACCESS_HELPER } = await import('../../chat/settings/agentSettings.js');
    expect(BLOCK_DIRECT_FILE_ACCESS_HELPER).toBe(
      'Checked (default): the agent reads and changes the specification only through core operations — it has no file or shell tools. Uncheck only if the agent must work on files outside the specification (code, git, the c4s CLI).',
    );
    const { renderToStaticMarkup } = await import('react-dom/server');
    const html = renderToStaticMarkup(block.help as Parameters<typeof renderToStaticMarkup>[0]);
    expect(html).toContain('Uncheck only if the agent must work on files outside the specification (code, git, the c4s CLI).');
    expect(html).not.toContain('implementation artifacts');
  });

  it('[ac:ac-m26-sekcja-project-settings-zawiera-2] the Project card has a language dropdown: SUPPORTED_LANGUAGES plus "None" saving null', () => {
    const lang = byAnchor.get('project')!.elements.find((e) => e.id === 'language')!;
    expect(lang.kind).toBe('select');
    expect(lang.configKey).toEqual(['language']);
    expect(lang.nullOption).toBe('None');
    expect(lang.useOptions!()!.map((o) => o.value)).toEqual([...SUPPORTED_LANGUAGES]);
  });

  it('[ac:ac-textarea-allowed-disallowed-paths-sekcj] ALLOWED/DISALLOWED PATHS hide while the checkbox is ticked (absent = ticked) and parse split-by-line + trim + drop empty', () => {
    for (const id of ['allowed-paths', 'disallowed-paths']) {
      const el = agentElement(id);
      expect(el.kind, id).toBe('lines');
      expect(el.visible!(ctxWithBlock(undefined)), id).toBe(false);
      expect(el.visible!(ctxWithBlock(true)), id).toBe(false);
      expect(el.visible!(ctxWithBlock(false)), id).toBe(true);
    }
    expect(parseLines('  /a/b  \n\n /c \n   \n')).toEqual(['/a/b', '/c']);
  });
});

/**
 * 2.1.89 (L19 `Moduł wymaga`): M15's writing-style element and M12's MCP
 * connection exist only with `pages` — a project without it has neither on its
 * active page. 2.2.26 (M22 `1mr6c6fq`): M22 requires `pages | sources`, so its
 * agent-skills element is there with `pages` or with `sources`, and absent with
 * neither (its set follows the source project, `8tvwx2ry`).
 */
describe('/settings elements of the modules that require `pages` (2.1.89)', () => {
  const ids = (caps: readonly string[]) =>
    assembleSettings(staticSettingsContributions(), 'project', new Set(caps)).flatMap((c) => c.elements.map((e) => e.id));

  it('[goal:pages-capability] without `pages` there is no writing-style or mcp-connection element, and agent-skills stays only with `sources`; with `pages` all three are there', () => {
    const none = ids([]);
    for (const id of ['writing-style', 'mcp-connection']) expect(none, id).not.toContain(id);
    expect(none).not.toContain('agent-skills');
    expect(ids(['sources'])).toContain('agent-skills');
    const withPages = ids(['pages']);
    for (const id of ['writing-style', 'agent-skills', 'mcp-connection']) expect(withPages, id).toContain(id);
  });
});

/**
 * 2.2.8 (M26 `7f76eszm`, L19 `e6k3f793`): the active registry is filtered by
 * the project's SUBJECTS and SWITCHES — a card whose required subject or switch
 * the project lacks is skipped together with its anchor and its elements.
 */
describe('/settings cards gated by subject or switch (2.2.8)', () => {
  const anchors = (caps: readonly string[]) =>
    assembleSettings(staticSettingsContributions(), 'project', new Set(caps)).map((c) => c.decl.anchor);
  const ids = (caps: readonly string[]) =>
    assembleSettings(staticSettingsContributions(), 'project', new Set(caps)).flatMap((c) => c.elements.map((e) => e.id));
  const declared = (anchor: string) =>
    staticSettingsContributions()
      .flatMap((c) => c.cards ?? [])
      .find((c) => c.anchor === anchor);

  it('[section:e6k3f793] [section:5xmly3dx] #index-status requires the subject `pages` — without it neither the card nor its element is on the page', () => {
    expect(declared('index-status')!.requires).toEqual(['pages']);
    expect(anchors(['briefs', 'commands', 'sources'])).not.toContain('index-status');
    expect(ids(['briefs', 'commands', 'sources'])).not.toContain('index-status');
    // The card stays without `entities` — only its rows follow that subject.
    expect(anchors(['pages'])).toContain('index-status');
    expect(anchors(['pages', 'entities'])).toContain('index-status');
    // About requires nothing.
    expect(anchors([])).toContain('about');
  });

  it('[section:7f76eszm] #spec-projects requires the subject `sources`, #directories the switch `multi-root`, #sidebar-menu the subject `entities`', () => {
    expect(declared('spec-projects')!.requires).toEqual(['sources']);
    expect(declared('directories')!.requires).toEqual(['multi-root']);
    expect(declared('sidebar-menu')!.requires).toEqual(['entities']);
    expect(declared('entities')).toBeUndefined();
    const spec = anchors(['pages', 'entities', 'plans', 'briefs', 'patches', 'multi-root', 'skill-exposure']);
    expect(spec).not.toContain('spec-projects');
    expect(spec).toEqual(expect.arrayContaining(['directories', 'sidebar-menu', 'index-status']));
    const codebase = anchors(['briefs', 'commands', 'sources']);
    expect(codebase).toContain('spec-projects');
    for (const a of ['directories', 'sidebar-menu', 'index-status']) expect(codebase, a).not.toContain(a);
    // Without `entities` the card and its `elementsMenu` element go; `#plugins`
    // (the plugin blacklist key) stays (M13 `j03nl2kr`).
    expect(codebase).toContain('plugins');
    expect(ids(['briefs', 'commands', 'sources'])).not.toContain('sidebar-menu');
    expect(ids(['briefs', 'commands', 'sources'])).toContain('plugins');
  });

  it('[section:7f76eszm] the skill-exposure elements exist only with the switch `skill-exposure`', () => {
    const exposure = ['skill-name', 'skill-description', 'skill-entry'];
    const without = ids(['pages']);
    for (const id of exposure) expect(without, id).not.toContain(id);
    const withSwitch = ids(['pages', 'skill-exposure']);
    for (const id of exposure) expect(withSwitch, id).toContain(id);
  });
});

/**
 * 2.2.26 (M22 `1mr6c6fq`, `f9j5likb`, `stegqpdx`; M69 `czqzscsb`, `0pcdt4br`):
 * M22 requires `pages | sources` and every layer section inherits it, so the
 * `#external-skills` card and its "Agent skills" element exist only in a type
 * with `pages` or `sources`. A Workflow project (subject `workflow` alone) has
 * neither; Specification and Codebase keep both. The capability sets below are
 * those of the built-in type entries (server `project-types/entries.ts`).
 */
describe('/settings `#external-skills` card follows M22 `pages | sources` (2.2.26)', () => {
  const page = (caps: readonly string[]) => assembleSettings(staticSettingsContributions(), 'project', new Set(caps));
  const anchors = (caps: readonly string[]) => page(caps).map((c) => c.decl.anchor);
  const ids = (caps: readonly string[]) => page(caps).flatMap((c) => c.elements.map((e) => e.id));
  const WORKFLOW = ['workflow'];
  const SPEC = ['pages', 'entities', 'plans', 'patches', 'multi-root'];
  const CODEBASE = ['sources', 'briefs', 'commands', 'multi-root'];

  it('[section:1mr6c6fq] the card and its element declare exactly the M22 module requirement', () => {
    const contributions = staticSettingsContributions();
    const card = contributions.flatMap((c) => c.cards ?? []).find((c) => c.anchor === 'external-skills')!;
    const element = contributions.flatMap((c) => c.elements ?? []).find((e) => e.id === 'agent-skills')!;
    expect(formatRequirement(card.requires)).toBe(formatRequirement(MODULE_REQUIREMENTS.M22));
    expect(formatRequirement(element.requires)).toBe(formatRequirement(MODULE_REQUIREMENTS.M22));
  });

  it('[ac:ac-projekt-workflow-nie-ma-karty-externa] a Workflow project has no `#external-skills` card and no "Agent skills" element; Spec and Codebase keep them', () => {
    expect(anchors(WORKFLOW)).not.toContain('external-skills');
    expect(ids(WORKFLOW)).not.toContain('agent-skills');
    for (const [name, caps] of [['spec', SPEC], ['codebase', CODEBASE]] as const) {
      expect(anchors(caps), name).toContain('external-skills');
      expect(ids(caps), name).toContain('agent-skills');
    }
  });

  it('[section:1mr6c6fq] the card exists with `pages` alone or `sources` alone, and not with neither', () => {
    expect(anchors(['pages'])).toContain('external-skills');
    expect(anchors(['sources'])).toContain('external-skills');
    expect(anchors([])).not.toContain('external-skills');
    expect(ids([])).not.toContain('agent-skills');
  });
});
