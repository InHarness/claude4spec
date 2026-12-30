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
  paramDefaultText,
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

  it('[section:ftz4ykjs] the note says where commands are edited, that params need version 7, and keeps secrets out of run and param defaults (2.2.47)', () => {
    expect(COMMANDS_CARD_NOTE).toBe(
      'Commands are edited in .claude4spec/config.json (commands). Changes apply after the server restarts. A command with params requires "$schemaVersion": 7. Keep secrets out of run and of param defaults: they are copied into workflow run files committed to git; pass secrets through environment variables.',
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

  it('[section:911nai3t] a row shows the params: per param its name, required, multiple and default (2.2.47)', () => {
    const commands = [
      {
        id: 'test-files',
        kind: 'other' as const,
        run: 'npx vitest run {{files}} --reporter {{reporter}}',
        timeoutSeconds: 600,
        params: [
          { name: 'files', description: 'Test files to run', required: true, multiple: true },
          { name: 'reporter', description: 'Vitest reporter', required: false, default: 'dot' },
        ],
      },
      { id: 'typecheck', kind: 'check' as const, run: 'tsc --noEmit', timeoutSeconds: 300, params: [] },
    ];
    const html = renderToStaticMarkup(createElement(CommandsList, { commands }));
    expect(html).toContain('npx vitest run {{files}} --reporter {{reporter}}');
    expect(html).toContain('data-param="files"');
    expect(html).toContain('data-param="reporter"');
    expect(html.indexOf('data-param="files"')).toBeLessThan(html.indexOf('data-param="reporter"'));

    const files = html.slice(html.indexOf('data-param="files"'), html.indexOf('data-param="reporter"'));
    expect(files).toContain('data-required="true"');
    expect(files).toContain('data-multiple="true"');
    expect(files).toContain('>files<');
    expect(files).toContain('required');
    expect(files).toContain('multiple');
    expect(files).not.toContain('default:');

    const reporter = html.slice(html.indexOf('data-param="reporter"'));
    expect(reporter).toContain('data-required="false"');
    expect(reporter).toContain('data-multiple="false"');
    expect(reporter).toContain('optional');
    expect(reporter).toContain('default: <code');
    expect(reporter).toContain('>dot<');

    // A command without params has no params list.
    const typecheck = html.slice(html.indexOf('data-command="typecheck"'));
    expect(typecheck).not.toContain('data-param=');
    expect(html).not.toContain('<button');

    // A list default reads as its values joined by spaces.
    expect(paramDefaultText({ name: 'f', description: 'd', required: false, multiple: true, default: ['a.ts', 'b.ts'] })).toBe('a.ts b.ts');
    expect(paramDefaultText({ name: 'f', description: 'd', required: true })).toBeNull();
  });
});
