// @vitest-environment happy-dom
/**
 * 2.1.169 (M01 `nai0sy86`, `m01rootsval` pt 5 and 8; M26 — the Directories
 * card): the Roots element adds an entry whose `kind` the project's type
 * admits. In a project without `pages` (a codebase: `code-root` + `multi-root`)
 * the added row is a `sources` entry with no `builtin` — the server refuses a
 * `pages` entry there and `builtin` on any entry other than `pages`.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, createElement } from 'react';
import { createRoot, type Root as ReactRoot } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ConfigResponse } from '../../lib/api.js';
import type { Root } from '../../../shared/types.js';
import type { CardDraft, ConfigKeyPath, SettingsElementDecl } from '../settings/registry.js';
import { RootsElement, isRootUnremovable, newRootEntry } from './RootsElement.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let reactRoot: ReactRoot;

beforeEach(() => {
  host = document.createElement('div');
  document.body.appendChild(host);
  reactRoot = createRoot(host);
});

afterEach(() => {
  act(() => reactRoot.unmount());
  host.remove();
});

function stubDraft(initial: Root[], onSet: (roots: Root[]) => void): CardDraft {
  let roots = initial;
  return {
    get: () => roots,
    set: (_key: ConfigKeyPath, value: unknown) => {
      roots = value as Root[];
      onSet(roots);
    },
    error: () => null,
    setLiveError: () => {},
    isDirty: () => false,
    saving: false,
    setBusy: () => {},
  };
}

function typeInto(input: HTMLInputElement, value: string): void {
  const setter = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(input), 'value')!.set!;
  setter.call(input, value);
  input.dispatchEvent(new Event('input', { bubbles: true }));
}

async function renderElement(capabilities: string[], initial: Root[], onSet: (roots: Root[]) => void = () => {}): Promise<void> {
  const draft = stubDraft(initial, onSet);
  const config = { roots: initial, capabilities, configHash: 'h' } as unknown as ConfigResponse;
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  await act(async () => {
    reactRoot.render(
      createElement(
        QueryClientProvider,
        { client: qc },
        createElement(RootsElement, { config, draft, decl: { id: 'roots' } as SettingsElementDecl }),
      ),
    );
  });
}

async function addRootIn(
  capabilities: string[],
  initial: Root[],
  label: string,
  kind?: string,
): Promise<Root[] | null> {
  let last: Root[] | null = null;
  await renderElement(capabilities, initial, (r) => {
    last = r;
  });
  if (kind) {
    const select = host.querySelector<HTMLSelectElement>('select[aria-label="Root kind"]')!;
    expect(select).not.toBeNull();
    await act(async () => {
      select.value = kind;
      select.dispatchEvent(new Event('change', { bubbles: true }));
    });
  }
  const input = host.querySelector<HTMLInputElement>('input[placeholder="e.g. Guides"]')!;
  expect(input).not.toBeNull();
  await act(async () => {
    typeInto(input, label);
  });
  const add = [...host.querySelectorAll('button')].find((b) => b.textContent === 'Add')!;
  await act(async () => {
    add.click();
  });
  return last;
}

describe('RootsElement — the kind of an added root follows the project capabilities (2.1.169)', () => {
  it('[ac:ac-zapis-roots-z-korzeniami-kodu-api-dir] in a project with `code-root` + `multi-root` (no `pages`) the added row is `kind: sources` with no `builtin`', async () => {
    const initial: Root[] = [{ id: 'api', name: 'API', dir: 'api', kind: 'sources' }];
    const roots = await addRootIn(['code-root', 'multi-root'], initial, 'Frontend');
    expect(roots).not.toBeNull();
    const added = roots!.find((r) => r.id === 'frontend');
    expect(added).toEqual({ id: 'frontend', name: 'Frontend', dir: 'frontend', kind: 'sources' });
    expect(added).not.toHaveProperty('builtin');
  });

  it('[section:nai0sy86] in a project with `pages` the added row is `kind: pages`, `builtin: false`', async () => {
    const initial: Root[] = [{ id: 'pages', name: 'Pages', dir: 'pages', kind: 'pages', builtin: true }];
    const roots = await addRootIn(['pages', 'multi-root'], initial, 'Guides');
    expect(roots!.find((r) => r.id === 'guides')).toEqual({
      id: 'guides',
      name: 'Guides',
      dir: 'guides',
      kind: 'pages',
      builtin: false,
    });
  });
});

const removeButtonOf = (rootId: string) =>
  [...host.querySelectorAll(`[data-root-id="${rootId}"] button`)].find((b) => b.textContent === 'Remove') ?? null;

describe('RootsElement — kind of a new root and removal of code roots (2.1.169, M01 `m26stsec`)', () => {
  it('[ac:ac-w-projekcie-z-jednym-dopuszczonym-rod] with one admitted kind the add form does not ask for the kind', async () => {
    await renderElement(['code-root', 'multi-root'], [{ id: 'api', name: 'API', dir: 'api', kind: 'sources' }]);
    expect(host.querySelector('select[aria-label="Root kind"]')).toBeNull();
  });

  it('[ac:ac-m26-sekcja-directories-pozwala-dodac-usu] with two admitted kinds the add form asks for the kind and the added entry carries the chosen one', async () => {
    const initial: Root[] = [{ id: 'pages', name: 'Pages', dir: 'pages', kind: 'pages', builtin: true }];
    const roots = await addRootIn(['pages', 'code-root', 'multi-root'], initial, 'Backend', 'sources');
    expect(roots!.find((r) => r.id === 'backend')).toEqual({ id: 'backend', name: 'Backend', dir: 'backend', kind: 'sources' });
    const options = [...host.querySelectorAll<HTMLOptionElement>('select[aria-label="Root kind"] option')].map((o) => o.value);
    expect(options).toEqual(['pages', 'sources']);
  });

  it('each row shows its kind as text', async () => {
    await renderElement(['code-root', 'multi-root'], [{ id: 'api', name: 'API', dir: 'api', kind: 'sources' }]);
    expect(host.querySelector('[data-root-id="api"] [data-root-kind]')?.textContent).toBe('sources');
  });

  it('[ac:ac-wiersz-jedynego-korzenia-sources-w-el] the row of the only `sources` root has no remove button', async () => {
    await renderElement(['code-root', 'multi-root'], [{ id: 'code', name: 'Code', dir: '.', kind: 'sources' }]);
    expect(host.querySelector('[data-root-id="code"]')).not.toBeNull();
    expect(removeButtonOf('code')).toBeNull();
  });

  it('with two `sources` roots each row has its remove button', async () => {
    await renderElement(
      ['code-root', 'multi-root'],
      [
        { id: 'api', name: 'API', dir: 'api', kind: 'sources' },
        { id: 'frontend', name: 'Frontend', dir: 'frontend', kind: 'sources' },
      ],
    );
    expect(removeButtonOf('api')).not.toBeNull();
    expect(removeButtonOf('frontend')).not.toBeNull();
  });

  it('isRootUnremovable: builtin, and the last `sources` root only with `code-root`', () => {
    const code: Root = { id: 'code', name: 'Code', dir: '.', kind: 'sources' };
    const base: Root = { id: 'pages', name: 'Pages', dir: 'pages', kind: 'pages', builtin: true };
    expect(isRootUnremovable(base, [base], ['pages'])).toBe(true);
    expect(isRootUnremovable(code, [code], ['code-root'])).toBe(true);
    expect(isRootUnremovable(code, [code], ['pages'])).toBe(false);
    expect(isRootUnremovable(code, [code, { ...code, id: 'b', dir: 'b' }], ['code-root'])).toBe(false);
  });
});

describe('newRootEntry', () => {
  it('picks `pages` when admitted, `sources` otherwise; `builtin` only on `pages`', () => {
    expect(newRootEntry('a', 'A', 'a', ['pages', 'code-root'])).toEqual({ id: 'a', name: 'A', dir: 'a', kind: 'pages', builtin: false });
    expect(newRootEntry('a', 'A', 'a', ['code-root'])).toEqual({ id: 'a', name: 'A', dir: 'a', kind: 'sources' });
    expect(newRootEntry('a', 'A', 'a', undefined)).toEqual({ id: 'a', name: 'A', dir: 'a', kind: 'pages', builtin: false });
    expect(newRootEntry('a', 'A', 'a', ['pages', 'code-root'], 'sources')).toEqual({ id: 'a', name: 'A', dir: 'a', kind: 'sources' });
    // A kind the project does not admit is never written.
    expect(newRootEntry('a', 'A', 'a', ['code-root'], 'pages')).toEqual({ id: 'a', name: 'A', dir: 'a', kind: 'sources' });
  });
});
