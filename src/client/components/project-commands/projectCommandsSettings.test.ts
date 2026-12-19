/**
 * 2.1.117 — M68 L17 `ftz4ykjs`, `911nai3t`: the `#commands` card — in the
 * Project group at weight 60, in every project type, read-only, with the note
 * that says where the registry is edited and that `run` must carry no secrets.
 */
import { describe, expect, it } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { assembleSettings } from '../settings/registry.js';
import {
  COMMANDS_CARD_NOTE,
  COMMANDS_EMPTY,
  CommandsList,
  PROJECT_COMMANDS_SETTINGS,
  commandsOf,
} from './projectCommandsSettings.js';

describe('#commands card (M68, 2.1.117)', () => {
  it('[section:ftz4ykjs] the card: anchor `commands`, title Commands, group Project, weight 60, scope project, requires the subject `commands` (2.2.8)', () => {
    const card = PROJECT_COMMANDS_SETTINGS.cards![0]!;
    expect(card).toMatchObject({ anchor: 'commands', title: 'Commands', group: 'Project', weight: 60, scope: 'project' });
    expect(card.requires).toEqual(['commands']);
    // 2.2.8 (brief §1.5): M68 requires `commands` — no card without the subject.
    expect(assembleSettings([PROJECT_COMMANDS_SETTINGS], 'project', new Set())).toEqual([]);
    const assembled = assembleSettings([PROJECT_COMMANDS_SETTINGS], 'project', new Set(['commands']));
    expect(assembled.map((c) => c.decl.anchor)).toEqual(['commands']);
    expect(assembled[0]!.elements.map((e) => e.id)).toEqual(['commands']);
  });

  it('[section:ftz4ykjs] the note says where commands are edited and keeps secrets out of run', () => {
    expect(COMMANDS_CARD_NOTE).toBe(
      'Commands are edited in .claude4spec/config.json (commands). Changes apply after the server restarts. Keep secrets out of run: it is copied into workflow run files committed to git; pass secrets through environment variables.',
    );
    expect(PROJECT_COMMANDS_SETTINGS.cards![0]!.description).toBe(COMMANDS_CARD_NOTE);
  });

  it('[section:911nai3t] the element is read-only: it writes no file key, so the card has no [Save]', () => {
    const el = PROJECT_COMMANDS_SETTINGS.elements![0]!;
    expect(el).toMatchObject({ id: 'commands', card: 'commands', weight: 10, kind: 'custom' });
    expect(el.configKey).toBeUndefined();
    expect(el.keys).toBeUndefined();
  });

  it('[section:911nai3t] a row is id, kind and run, in registry order; an empty registry shows `No commands`', () => {
    const commands = [
      { id: 'install', kind: 'setup' as const, run: 'npm ci', timeoutSeconds: 600 },
      { id: 'typecheck', kind: 'check' as const, run: './node_modules/.bin/tsc --noEmit', timeoutSeconds: 300 },
    ];
    const html = renderToStaticMarkup(createElement(CommandsList, { commands }));
    expect(html.indexOf('data-command="install"')).toBeLessThan(html.indexOf('data-command="typecheck"'));
    expect(html).toContain('npm ci');
    expect(html).toContain('./node_modules/.bin/tsc --noEmit');
    expect(html).toContain('data-kind="check"');
    expect(html).not.toContain('<button');

    expect(renderToStaticMarkup(createElement(CommandsList, { commands: [] }))).toContain(COMMANDS_EMPTY);
    expect(COMMANDS_EMPTY).toBe('No commands');
    expect(commandsOf({})).toEqual([]);
    expect(commandsOf({ commands })).toBe(commands);
  });
});
