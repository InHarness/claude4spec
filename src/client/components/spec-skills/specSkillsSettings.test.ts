import { describe, expect, it } from 'vitest';
import { QueryClient } from '@tanstack/react-query';
import { EXPOSED_PROJECTS_QUERY_KEY } from '../../lib/spec-skills-api.js';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { ExposedProjectRow } from '../../../shared/spec-skills.js';
import type { AppConfigAccess } from '../../../shared/app-config.js';
import { assembleSettings } from '../settings/registry.js';
import {
  FORK_CONFLICT_MESSAGE,
  FORK_DONE_MESSAGE,
  ForkWritingStyleControl,
  refreshAfterSave,
  SPEC_SKILLS_SETTINGS,
  UsedSkillProjectsList,
  applyEntryPatch,
  attachSkillProject,
  attachmentMarker,
  connectionDeniedBy,
  connectionFromWildcard,
  draftConnection,
  forkFailureMessage,
  forkableWritingStyle,
  skillConnectionOf,
  skillEntryPatch,
  toggleSkillProject,
  type SkillConnection,
  type SkillsAccessPatch,
} from './specSkillsSettings.js';
import { ApiError } from '../../lib/api-core.js';
import type { WritingStyleSummary } from '../../../shared/writing-styles.js';

/**
 * 2.1.9 — M52 L17 (`1osy2o5r`, `qtq9iusb`): the `#skills` card and its own
 * element "Used skill projects". The list is rendered statically from rows of
 * `GET /api/spec-skills/exposed-projects`. 2.2.8: the element writes the
 * `access` package `skills:read` with an `Attach in` map; no `Context types`.
 */

const REGISTRY = ['chat', 'pages_reader', 'brief'];

const ROWS: ExposedProjectRow[] = [
  { name: 'billing-rules', description: 'How billing works.', projectId: 'billing', projectType: 'skill', uses: true, status: 'ok' },
  { name: 'docs', description: 'Docs.', projectId: 'docs', projectType: 'skill', uses: false, status: 'ok' },
  { name: 'ghost', projectId: 'ghost', uses: true, status: 'unavailable' },
];

const OFF: SkillConnection = { on: false, attachIn: null };
const ALL: SkillConnection = { on: true, attachIn: null };

/** Renders the list over a stored relation and a draft patch. */
function renderList(rows: ExposedProjectRow[], access: AppConfigAccess, patch: SkillsAccessPatch = {}): string {
  return renderToStaticMarkup(
    createElement(UsedSkillProjectsList, {
      rows,
      contextTypes: REGISTRY,
      connectionOf: (id: string) => draftConnection(patch, access, id),
      onToggle: () => {},
      onAttach: () => {},
    }),
  );
}

/** The row's own checkbox tag, whatever the attribute order. */
function checkbox(html: string, projectId: string): string {
  const m = html.match(new RegExp(`<input[^>]*data-use-project="${projectId}"[^>]*>`));
  expect(m, projectId).not.toBeNull();
  return m![0];
}

describe('#skills — Used skill projects (M52 L17 qtq9iusb, 2.2.8)', () => {
  it('[criterion:8.4-07] an entry toward an unavailable project is marked Unavailable (an ok row carries no marker), the marker does not block the card, and there is no Ambiguous marker', () => {
    expect(attachmentMarker({ status: 'unavailable' })).toBe('Unavailable');
    expect(attachmentMarker({ status: 'ok' })).toBeNull();
    const html = renderList(ROWS, { billing: { allow: ['skills:read'] }, ghost: { allow: ['skills:read'] } });
    expect(html).toMatch(/data-skill-name="ghost"[\s\S]*?data-marker="Unavailable"[^>]*>Unavailable</);
    expect(html).not.toContain('Ambiguous');
    expect(html.match(/data-marker=/g)).toHaveLength(1);
    // A marked row is still a live checkbox — the marker never disables it.
    expect(html).not.toContain('disabled');
  });

  it('[section:qtq9iusb] rows are keyed by projectId; a row is ticked when allow toward it has skills:read, whatever the other cells', () => {
    const access: AppConfigAccess = {
      billing: { allow: { 'releases:read': [], 'skills:read': ['chat'] } },
      docs: { allow: ['releases:read'] },
      ghost: { allow: ['skills:read'], deny: [] },
    };
    const html = renderList(ROWS, access);
    expect(checkbox(html, 'billing')).toContain('checked=""');
    expect(checkbox(html, 'docs')).not.toContain('checked');
    expect(checkbox(html, 'ghost')).toContain('checked=""');
    // `deny` takes the cell away.
    expect(skillConnectionOf({ allow: '*', deny: ['skills:read'] })).toEqual(OFF);
    expect(skillConnectionOf({ allow: ['skills:read'] })).toEqual(ALL);
    expect(skillConnectionOf({ allow: { 'skills:read': '*' } })).toEqual(ALL);
    expect(skillConnectionOf({ allow: { 'skills:read': [] } })).toEqual({ on: true, attachIn: [] });
  });

  it('[section:qtq9iusb] a ticked row has the Attach in multiselect over the registry values — all ticked without a map, the mapped ones with it; an unticked row has none', () => {
    const html = renderList(ROWS, { billing: { allow: ['skills:read'] }, ghost: { allow: { 'skills:read': ['brief'] } } });
    const attach = (id: string) => {
      const m = html.match(new RegExp(`data-attach-in="${id}"[\\s\\S]*?</div></div>`));
      return m?.[0] ?? null;
    };
    expect(attach('docs')).toBeNull();
    const billing = attach('billing')!;
    expect(billing).toContain('Attach in');
    for (const v of REGISTRY) expect(billing).toMatch(new RegExp(`<input[^>]*checked=""[^>]*data-attach-value="${v}"|<input[^>]*data-attach-value="${v}"[^>]*checked=""`));
    const ghost = attach('ghost')!;
    expect(ghost).toMatch(/<input[^>]*checked=""[^>]*data-attach-value="brief"|<input[^>]*data-attach-value="brief"[^>]*checked=""/);
    expect(ghost).not.toMatch(/<input[^>]*checked=""[^>]*data-attach-value="chat"|<input[^>]*data-attach-value="chat"[^>]*checked=""/);
  });

  it('[criterion:8.4-06] unticking a row removes skills:read (with its map) and keeps the other cells of the entry', () => {
    // A list: sent whole, without the cell.
    const listed: AppConfigAccess = { spec: { allow: ['releases:read', 'skills:read', 'patches:write'], deny: ['workflow:dispatch'] } };
    const p1 = toggleSkillProject({}, listed, 'spec', false, REGISTRY);
    expect(p1).toEqual({ spec: { allow: ['releases:read', 'patches:write'] } });
    expect(applyEntryPatch(listed.spec, p1.spec)).toEqual({ allow: ['releases:read', 'patches:write'], deny: ['workflow:dispatch'] });
    // A map: the cell and its map go (`null`, merged per cell); the other cells stay.
    const mapped: AppConfigAccess = { spec: { allow: { 'releases:read': [], 'skills:read': ['chat'] } } };
    const p2 = toggleSkillProject({}, mapped, 'spec', false, REGISTRY);
    expect(p2).toEqual({ spec: { allow: { 'skills:read': null } } });
    expect(applyEntryPatch(mapped.spec, p2.spec)).toEqual({ allow: { 'releases:read': [] } });
    expect(draftConnection(p2, mapped, 'spec')).toEqual(OFF);
    // An entry left with no cell in allow nor deny is deleted.
    expect(toggleSkillProject({}, { b: { allow: ['skills:read'] } }, 'b', false, REGISTRY)).toEqual({ b: null });
    // ...but one keeping a deny stays.
    expect(toggleSkillProject({}, { b: { allow: ['skills:read'], deny: ['workflow:dispatch'] } }, 'b', false, REGISTRY)).toEqual({
      b: { allow: [] },
    });
  });

  it('[section:qtq9iusb] ticking writes skills:read with no map (every value): a new target gets a new entry, an existing one keeps its other cells', () => {
    expect(toggleSkillProject({}, {}, 'billing', true, REGISTRY)).toEqual({ billing: { allow: ['skills:read'] } });
    expect(toggleSkillProject({}, { billing: { allow: ['releases:read'] } }, 'billing', true, REGISTRY)).toEqual({
      billing: { allow: ['releases:read', 'skills:read'] },
    });
    // An attachment map gets the cell mapped to every value, other cells untouched (merged per cell).
    expect(toggleSkillProject({}, { billing: { allow: { 'releases:read': ['chat'] } } }, 'billing', true, REGISTRY)).toEqual({
      billing: { allow: { 'skills:read': '*' } },
    });
  });

  it('[section:qtq9iusb] Attach in: a subset writes the map skills:read → values; an empty selection keeps access without attachment; every value goes back to no map', () => {
    const access: AppConfigAccess = { billing: { allow: ['releases:read', 'skills:read'] } };
    const subset = attachSkillProject({}, access, 'billing', ['chat'], REGISTRY);
    // A list becomes a map, its other cells mapped to every value.
    expect(subset).toEqual({ billing: { allow: { 'releases:read': '*', 'skills:read': ['chat'] } } });
    expect(draftConnection(subset, access, 'billing')).toEqual({ on: true, attachIn: ['chat'] });
    const none = attachSkillProject({}, access, 'billing', [], REGISTRY);
    expect(none.billing).toEqual({ allow: { 'releases:read': '*', 'skills:read': [] } });
    expect(draftConnection(none, access, 'billing')).toEqual({ on: true, attachIn: [] });
    // Back to every value: no change toward the file, so the target leaves the draft.
    expect(attachSkillProject(subset, access, 'billing', REGISTRY, REGISTRY)).toEqual({});
    // A stored map merges per cell.
    const mapped: AppConfigAccess = { billing: { allow: { 'skills:read': ['chat'] } } };
    expect(attachSkillProject({}, mapped, 'billing', ['chat', 'brief'], REGISTRY)).toEqual({
      billing: { allow: { 'skills:read': ['chat', 'brief'] } },
    });
    // Every value on a map with no other cell — skills:read with no map.
    expect(skillEntryPatch(mapped.billing, ALL, REGISTRY)).toEqual({ allow: ['skills:read'] });
    // A new target ticked and narrowed at once.
    const fresh = attachSkillProject(toggleSkillProject({}, {}, 'docs', true, REGISTRY), {}, 'docs', ['brief'], REGISTRY);
    expect(fresh).toEqual({ docs: { allow: { 'skills:read': ['brief'] } } });
  });

  it('[section:qtq9iusb] only targets whose connection or map changed are in the draft; ticking back a connected target restores its stored map', () => {
    const access: AppConfigAccess = { billing: { allow: { 'skills:read': ['chat'] } }, docs: { allow: ['skills:read'] } };
    const off = toggleSkillProject({}, access, 'billing', false, REGISTRY);
    expect(Object.keys(off)).toEqual(['billing']);
    expect(toggleSkillProject(off, access, 'billing', true, REGISTRY)).toEqual({});
  });

  it('[section:qtq9iusb] a row connected only by a wildcard cell cannot be unticked: the draft stays empty (Save stays off) and its checkbox is disabled with a hint', () => {
    for (const access of [
      { billing: { allow: '*' } },
      { billing: { allow: ['*:read'] } },
      { billing: { allow: ['skills:*'] } },
      { billing: { allow: { '*:*': '*' } } },
    ] as AppConfigAccess[]) {
      expect(skillConnectionOf(access.billing)).toEqual(ALL);
      expect(connectionFromWildcard(access.billing)).toBe(true);
      expect(toggleSkillProject({}, access, 'billing', false, REGISTRY)).toEqual({});
      // A pending patch of another target is left as it was.
      const pending: SkillsAccessPatch = { docs: { allow: ['skills:read'] } };
      expect(toggleSkillProject(pending, access, 'billing', false, REGISTRY)).toBe(pending);
      const html = renderToStaticMarkup(
        createElement(UsedSkillProjectsList, {
          rows: ROWS,
          contextTypes: REGISTRY,
          connectionOf: (id: string) => draftConnection({}, access, id),
          wildcardOf: (id: string) => connectionFromWildcard(access[id]),
          onToggle: () => {},
          onAttach: () => {},
        }),
      );
      expect(checkbox(html, 'billing')).toContain('disabled=""');
      expect(checkbox(html, 'docs')).not.toContain('disabled');
      expect(html).toContain('data-wildcard-hint="billing"');
    }
    // A literal skills:read is not a wildcard connection.
    expect(connectionFromWildcard({ allow: ['skills:read'] })).toBe(false);
    expect(connectionFromWildcard({ allow: { 'skills:read': ['chat'] } })).toBe(false);
    expect(connectionFromWildcard({ allow: ['releases:read'] })).toBe(false);
  });

  it('[section:qtq9iusb] a row whose skills:read is denied by the deny list cannot be ticked: the draft stays as it was and its checkbox is disabled with a hint', () => {
    for (const access of [
      { billing: { allow: ['releases:read'], deny: ['skills:read'] } },
      { billing: { allow: ['releases:read'], deny: ['skills:*'] } },
      { billing: { allow: ['releases:read'], deny: ['*:read'] } },
    ] as AppConfigAccess[]) {
      expect(skillConnectionOf(access.billing)).toEqual(OFF);
      expect(connectionDeniedBy(access.billing)).toBe(true);
      expect(toggleSkillProject({}, access, 'billing', true, REGISTRY)).toEqual({});
      const pending: SkillsAccessPatch = { docs: { allow: ['skills:read'] } };
      expect(toggleSkillProject(pending, access, 'billing', true, REGISTRY)).toBe(pending);
      const html = renderToStaticMarkup(
        createElement(UsedSkillProjectsList, {
          rows: ROWS,
          contextTypes: REGISTRY,
          connectionOf: (id: string) => draftConnection({}, access, id),
          deniedOf: (id: string) => connectionDeniedBy(access[id]),
          onToggle: () => {},
          onAttach: () => {},
        }),
      );
      expect(checkbox(html, 'billing')).toContain('disabled=""');
      expect(checkbox(html, 'docs')).not.toContain('disabled');
      expect(html).toContain('data-deny-hint="billing"');
    }
    // No entry, an entry without deny, or a ticked row is not denied.
    expect(connectionDeniedBy(undefined)).toBe(false);
    expect(connectionDeniedBy({ allow: ['releases:read'] })).toBe(false);
    expect(connectionDeniedBy({ allow: ['releases:read'], deny: ['workflow:dispatch'] })).toBe(false);
    expect(connectionDeniedBy({ allow: ['skills:read'] })).toBe(false);
  });

  it('the card: anchor #skills in the Agent group (weight 20), no card note; the exposure elements require skill-exposure; no Context types; the tooltip of Skill name, the helper of Entry page', () => {
    const [card] = assembleSettings([SPEC_SKILLS_SETTINGS], 'project');
    expect(card!.decl).toMatchObject({ anchor: 'skills', title: 'Skills', group: 'Agent', weight: 20 });
    expect(card!.decl.description).toBeUndefined();
    const el = (id: string) => card!.elements.find((e) => e.id === id)!;
    expect(card!.elements.map((e) => e.id)).toEqual([
      'skill-name',
      'skill-description',
      'skill-entry',
      'used-skill-projects',
      'fork-writing-style',
    ]);
    expect(card!.elements.some((e) => e.label === 'Context types')).toBe(false);
    expect(card!.elements.some((e) => e.configKey?.join('.') === 'skill.contextTypes')).toBe(false);
    expect(el('used-skill-projects')).toMatchObject({ weight: 70, kind: 'custom' });
    expect(el('used-skill-projects').keys).toEqual([['access']]);
    expect(el('skill-name').tooltip).toBe('The name under which projects in this workspace see this project as a skill.');
    expect(el('skill-entry').help).toBe('Projects that use this one read it live and read-only.');
    expect(el('skill-entry').effectMessage).toBe('Applies to the next read.');
    expect(el('used-skill-projects').effectMessage).toBe('Applies from the next new conversation.');
    for (const id of ['skill-name', 'skill-description', 'skill-entry']) {
      expect(el(id).requires, id).toEqual(['skill-exposure']);
      expect(el(id).visible, id).toBeUndefined();
    }
    expect(el('used-skill-projects').requires).toBeUndefined();
    expect(el('fork-writing-style').requires).toBeUndefined();
    const [spec] = assembleSettings([SPEC_SKILLS_SETTINGS], 'project', new Set(['briefs', 'entities', 'multi-root']));
    expect(spec!.elements.map((e) => e.id)).toEqual(['used-skill-projects', 'fork-writing-style']);
  });
});

/**
 * 2.1.9 — M52 L17 `oqhvnhyf`: "Fork writing style locally" on the `#skills` card,
 * an action outside the card's shared save, calling `POST /api/spec-skills/style-forks`.
 */
describe('#skills — Fork writing style locally (M52 L17, 2.1.9)', () => {
  const style = (slug: string, source: WritingStyleSummary['source']): WritingStyleSummary => ({
    slug,
    title: slug,
    description: '',
    language: 'en',
    source,
  });

  it('is shown only while the active writing style comes from a plugin (not shadowed by another source)', () => {
    const available = [style('lvs', 'plugin'), style('mine', 'project-rooted'), style('team', 'project-exposed')];
    expect(forkableWritingStyle({ active: 'lvs', available })).toBe('lvs');
    expect(forkableWritingStyle({ active: 'mine', available })).toBeNull();
    expect(forkableWritingStyle({ active: 'team', available })).toBeNull();
    expect(forkableWritingStyle({ active: null, available })).toBeNull();
    expect(forkableWritingStyle(undefined)).toBeNull();
    const [card] = assembleSettings([SPEC_SKILLS_SETTINGS], 'project');
    const el = card!.elements.find((e) => e.id === 'fork-writing-style')!;
    expect(el).toMatchObject({ kind: 'custom', weight: 80, label: 'Fork writing style locally' });
    expect(el.configKey).toBeUndefined();
    expect(el.keys).toBeUndefined();
  });

  it('states: ready (button live), in progress (button blocked), done and conflict (inline messages) — no dialog, no toast', () => {
    const render = (state: Parameters<typeof ForkWritingStyleControl>[0]['state']) =>
      renderToStaticMarkup(createElement(ForkWritingStyleControl, { state, onFork: () => {} }));
    const ready = render({ kind: 'ready' });
    expect(ready).toContain('>Fork writing style locally</button>');
    expect(ready).not.toContain('disabled');
    expect(render({ kind: 'pending' })).toMatch(/<button[^>]*disabled=""/);
    expect(render({ kind: 'done' })).toContain(
      "Copied to the project&#x27;s skills. The local copy now takes precedence over the plugin.",
    );
    expect(FORK_DONE_MESSAGE).toBe("Copied to the project's skills. The local copy now takes precedence over the plugin.");
    expect(forkFailureMessage(new ApiError('SKILL_ALREADY_EXISTS', 'taken', 409))).toBe(FORK_CONFLICT_MESSAGE);
    expect(FORK_CONFLICT_MESSAGE).toBe('A skill with this name already exists in this project.');
    expect(render({ kind: 'failed', message: FORK_CONFLICT_MESSAGE })).toContain(FORK_CONFLICT_MESSAGE);
  });
});

/**
 * 2.1.116 — M52 `qtq9iusb`: an attachment needs no confirmation on the machine.
 * A row of "Used skill projects" carries no confirmation marker and no
 * confirmation action; saving the card is the only write.
 */
describe('#skills — attachments without confirmation (M52 qtq9iusb, 2.1.116)', () => {
  const ATTACHED: ExposedProjectRow[] = [
    { name: 'billing-rules', projectId: 'billing', uses: true, status: 'ok' },
    { name: 'legal-terms', projectId: 'legal', uses: true, status: 'ok' },
    { name: 'docs-style', projectId: 'docs', uses: false, status: 'ok' },
  ];

  it('[section:qtq9iusb] no row carries an Unconfirmed marker or a Confirm action; every checkbox stays live', () => {
    const html = renderList(ATTACHED, { billing: { allow: ['skills:read'] }, legal: { allow: ['skills:read'] } });
    expect(html).not.toContain('Unconfirmed');
    expect(html).not.toContain('data-confirm-skill-use');
    expect(html).not.toContain('<button');
    expect(html).not.toContain('disabled');
    expect(html.match(/data-marker=/g)).toBeNull();
  });

  it('[section:qtq9iusb] afterSave of "Used skill projects" only re-reads the list — no confirmation write', async () => {
    const qc = new QueryClient();
    qc.setQueryData(EXPOSED_PROJECTS_QUERY_KEY, ATTACHED);
    await refreshAfterSave(qc);
    expect(qc.getQueryState(EXPOSED_PROJECTS_QUERY_KEY)?.isInvalidated).toBe(true);
    const [card] = assembleSettings([SPEC_SKILLS_SETTINGS], 'project');
    expect(card!.elements.find((e) => e.id === 'skill-hook-trust')).toBeUndefined();
    const el = card!.elements.find((e) => e.id === 'used-skill-projects')!;
    expect(el.afterSave).toBeTypeOf('function');
  });
});
