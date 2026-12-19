// @vitest-environment happy-dom
/**
 * 2.1.86 — M52: the `Used skill projects` list of the `#skills` card grouped by
 * the provider's project type (`row.projectType`), in the order and with the
 * names of `GET /api/workspace/project-types`; rows with no type last, unheaded.
 * 2.2.8 (M52 `qtq9iusb`): rows keyed by `projectId`; the only marker is
 * `Unavailable`.
 */
import { describe, expect, it } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { ExposedProjectRow } from '../../../shared/spec-skills.js';
import { UsedSkillProjectsList } from './specSkillsSettings.js';

/** `GET /api/workspace/project-types` — the registry in its order (2.1.86: by position). */
const TYPES = [
  { slug: 'spec', name: 'Specification', description: 'd', icon: 'BookOpen', railLabel: 'Specs' },
  { slug: 'writing-style', name: 'Writing Style', description: 'd', icon: 'PenLine', railLabel: 'Styles' },
  { slug: 'skill', name: 'Skill', description: 'd', icon: 'Sparkles', railLabel: 'Skills' },
];

describe('#skills — Used skill projects grouped by the provider\'s type (M52, 2.1.86, 2.2.8)', () => {
  const rows: ExposedProjectRow[] = [
    { name: 'a-ghost', projectId: 'a-ghost', uses: true, status: 'unavailable' },
    { name: 'billing-rules', description: 'b', projectId: 'billing', projectType: 'skill', uses: true, status: 'ok' },
    { name: 'docs', projectId: 'docs', uses: true, status: 'unavailable' },
    { name: 'house-style', description: 'h', projectId: 'house', projectType: 'writing-style', uses: false, status: 'ok' },
    { name: 'legal-terms', description: 'l', projectId: 'legal', projectType: 'skill', uses: false, status: 'ok' },
  ];
  const connected = new Set(['a-ghost', 'billing', 'docs']);
  const render = () => {
    const host = document.createElement('div');
    host.innerHTML = renderToStaticMarkup(
      createElement(UsedSkillProjectsList, {
        rows,
        types: TYPES,
        contextTypes: ['chat'],
        connectionOf: (id: string) => ({ on: connected.has(id), attachIn: null }),
        onToggle: () => {},
        onAttach: () => {},
      }),
    );
    return host;
  };

  it('[ac:ac-lista-used-skill-projects-na-karcie-s] the list is split into groups of the providers\' types in the order of GET /api/workspace/project-types, each headed by the type name; a type with no row has no group', () => {
    const host = render();
    const groups = Array.from(host.querySelectorAll('[data-project-type-group]')).map((g) => [
      g.querySelector('[data-testid="project-type-group-header"]')?.textContent,
      Array.from(g.querySelectorAll('[data-project-id]')).map((r) => r.getAttribute('data-project-id')),
    ]);
    expect(groups).toEqual([
      ['Writing Style', ['house']],
      ['Skill', ['billing', 'legal']],
    ]);
    expect(host.textContent).not.toContain('Specification');
  });

  it('[criterion:8.4-07] an unavailable row stands after every type group, with no group header, marked Unavailable — never Ambiguous', () => {
    const host = render();
    const order = Array.from(host.querySelectorAll('[data-project-id]')).map((r) => r.getAttribute('data-project-id'));
    expect(order).toEqual(['house', 'billing', 'legal', 'a-ghost', 'docs']);
    const tail = host.querySelector('[data-untyped-rows]')!;
    expect(tail.querySelector('[data-testid="project-type-group-header"]')).toBeNull();
    expect(tail.closest('[data-project-type-group]')).toBeNull();
    expect(Array.from(tail.querySelectorAll('[data-project-id]')).map((r) => r.getAttribute('data-project-id'))).toEqual([
      'a-ghost',
      'docs',
    ]);
    const markers = Array.from(host.querySelectorAll('[data-marker]')).map((m) => m.getAttribute('data-marker'));
    expect(markers).toEqual(['Unavailable', 'Unavailable']);
    expect(host.textContent).not.toContain('Ambiguous');
    // A ticked row has its `Attach in`; an unticked one has none.
    expect(host.querySelector('[data-attach-in="billing"]')).not.toBeNull();
    expect(host.querySelector('[data-attach-in="house"]')).toBeNull();
  });
});
