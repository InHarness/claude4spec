import { describe, expect, it } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { BriefScopeFields, type BriefScopeTarget } from './BriefScopeModal.js';

/**
 * M21 (2.1.121) — the "Generate brief" window's scope (`m21m17ax`): mode (a)
 * "all roots" is the default and sends no `origin.roots`; mode (b) lists every
 * page root of the CHOSEN SPECIFICATION — the set `get_spec_project_scope`
 * returns — each with its own changed-page count for the window, and one entity
 * count shared by every row. One submit is one brief: the selection travels as
 * a single `origin.roots` array.
 */

const TARGETS: BriefScopeTarget[] = [
  { id: 'pages', changedPages: 3 },
  { id: 'skills', changedPages: 0 },
];

describe('Generate brief — scope of page spaces', () => {
  it('[ac:ac-modal-generate-brief-ma-scope-przestr] offers all roots by default and, in mode (b), every page root of the specification with a per-root count and one shared entity count', () => {
    // (a) is the default: no root list, nothing to select.
    const scopes: unknown[] = [];
    const whole = renderToStaticMarkup(
      createElement(BriefScopeFields, {
        targets: TARGETS,
        changedEntities: 5,
        onChange: (s) => scopes.push(s),
      }),
    );
    expect(whole).toContain('All roots');
    expect(whole).toContain('Selected roots');
    const labels = whole.split('<label').slice(1);
    const wholeLabel = labels.find((l) => l.includes('All roots'))!;
    const rootsLabel = labels.find((l) => l.includes('Selected roots'))!;
    expect(wholeLabel).toMatch(/<input type="radio" name="brief-scope"[^>]*checked=""/);
    expect(rootsLabel).not.toContain('checked=""');
    expect(whole).not.toContain('type="checkbox"');
    expect(scopes).toEqual([]);

    // (b) lists exactly the specification's page roots, each with its count …
    const selected = renderToStaticMarkup(
      createElement(BriefScopeFields, {
        targets: TARGETS,
        changedEntities: 5,
        onChange: () => {},
        initialMode: 'roots',
      }),
    );
    expect(selected.match(/type="checkbox"/g)).toHaveLength(2);
    for (const root of TARGETS) expect(selected).toContain(`>${root.id}</span>`);
    expect(selected).toContain('>3 changed<');
    expect(selected).toContain('>0 changed<');
    // … and exactly one entity row, shared by every root.
    expect(selected.match(/data-testid="brief-scope-entity-count"/g)).toHaveLength(1);
    expect(selected).toContain('Entities (shared by every root)');
    expect(selected).toContain('>5 changed<');
  });

  it('[ac:ac-modal-generate-brief-ma-scope-przestr] without a window the counts are unknown, and while the window is read they show as loading', () => {
    const unknown = renderToStaticMarkup(
      createElement(BriefScopeFields, {
        targets: [{ id: 'pages' }],
        onChange: () => {},
        initialMode: 'roots',
      }),
    );
    expect(unknown).not.toMatch(/\d+ changed/);
    expect(unknown).toContain('—');

    const loading = renderToStaticMarkup(
      createElement(BriefScopeFields, {
        targets: [{ id: 'pages' }],
        countsLoading: true,
        onChange: () => {},
        initialMode: 'roots',
      }),
    );
    expect(loading).toContain('…');
  });
});
