/**
 * M50 — the app shell on a touch screen (8aa780te) and the application
 * document's viewport declaration (k4fhsrkz).
 *
 * - index.html: layout width = device width, the on-screen keyboard resizes the
 *   layout (`interactive-widget=resizes-content`), pinch zoom is never disabled.
 * - theme.css: on a device without hover — at any width, also wider than the
 *   768 px narrow threshold — every text edit field takes --text-field-touch,
 *   double tap does not zoom (`touch-action: manipulation`).
 * - edge regions (shell, dialogs, modals) are sized by the dynamic viewport
 *   height, so they fit in the visible height above the keyboard.
 */
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { DIALOG_MAX_HEIGHT } from '../host-ui-kit/overlay/Dialog.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const read = (rel: string) => readFileSync(resolve(HERE, rel), 'utf8');
const stripCssComments = (s: string) => s.replace(/\/\*[\s\S]*?\*\//g, '');
const stripTsComments = (s: string) => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');

const INDEX_HTML = read('../index.html');
const THEME_CSS = stripCssComments(read('./theme.css'));

/** The body of the first top-level `@media (<query>) { … }` block, braces balanced. */
function mediaBlock(css: string, query: string): string | null {
  const start = css.indexOf(`@media ${query}`);
  if (start < 0) return null;
  const open = css.indexOf('{', start);
  let depth = 0;
  for (let i = open; i < css.length; i++) {
    if (css[i] === '{') depth++;
    else if (css[i] === '}') {
      depth--;
      if (depth === 0) return css.slice(open + 1, i);
    }
  }
  return null;
}

function viewportContent(): string {
  const m = INDEX_HTML.match(/<meta\s+name="viewport"\s+content="([^"]*)"/);
  expect(m).not.toBeNull();
  return m![1]!;
}

describe('M50 k4fhsrkz — the viewport declaration of index.html', () => {
  it('[section:k4fhsrkz] keeps width=device-width, initial-scale=1 and lets the on-screen keyboard resize the layout', () => {
    const parts = viewportContent()
      .split(',')
      .map((p) => p.trim());
    expect(parts).toContain('width=device-width');
    expect(parts).toContain('initial-scale=1');
    expect(parts).toContain('interactive-widget=resizes-content');
  });

  it('[ac:ac-powiekszenie-dwoma-palcami-dziala-na] never disables pinch zoom (no user-scalable=no, no maximum-scale)', () => {
    const content = viewportContent();
    expect(content).not.toMatch(/user-scalable\s*=\s*(no|0)/);
    expect(content).not.toMatch(/maximum-scale/);
    expect(content).not.toMatch(/minimum-scale/);
    // Nor does the stylesheet block the pinch gesture on the document.
    expect(THEME_CSS).not.toMatch(/touch-action:\s*(none|pan-x|pan-y)\s*;/);
  });
});

describe('M50 8aa780te — text edit fields on a touch screen', () => {
  const touch = mediaBlock(THEME_CSS, '(hover: none)');

  it('[section:8aa780te] a touch screen is a device without hover — the rule is keyed on (hover: none), not on a width', () => {
    expect(touch).not.toBeNull();
    // Not tied to the narrow-window threshold: the query carries no width.
    expect(THEME_CSS).not.toMatch(/@media \(hover: none\) and \((max|min)-width/);
  });

  it('[ac:ac-wejscie-w-pole-edycji-tekstu-na-ekran] [ac:ac-na-ekranie-dotykowym-szerszym-niz-pro] every text edit field — input, textarea, select, contenteditable editor — takes --text-field-touch', () => {
    const rule = touch!.match(/([^{}]+)\{\s*font-size:\s*var\(--text-field-touch\)\s*!important;\s*\}/);
    expect(rule).not.toBeNull();
    const selectors = rule![1]!;
    expect(selectors).toMatch(/html input:not\(/);
    expect(selectors).toMatch(/html textarea\b/);
    expect(selectors).toMatch(/html select\b/);
    expect(selectors).toMatch(/html \[contenteditable\]:not\(\[contenteditable='false'\]\)\s*,/);
    // The rich-text editor's own text blocks (Tiptap paragraphs under `.prose-spec`).
    expect(selectors).toMatch(/\[contenteditable\]:not\(\[contenteditable='false'\]\) :is\(p, li, td, th/);
    // Non-text inputs keep their size.
    expect(selectors).toMatch(/\[type='checkbox'\]/);
    expect(selectors).toMatch(/\[type='radio'\]/);
  });

  it('[section:8aa780te] outside a touch screen fields keep their size: --text-field-touch is applied only inside touch media queries', () => {
    const outside = THEME_CSS.replace(`@media (hover: none) {${touch!}}`, '').replace(
      `@media (pointer: coarse) {${mediaBlock(THEME_CSS, '(pointer: coarse)') ?? ''}}`,
      '',
    );
    expect(outside).not.toMatch(/font-size:\s*var\(--text-field-touch\)/);
  });

  it('[ac:ac-podwojne-tapniecie-na-ekranie-dotykow] double tap does not zoom: the document has touch-action: manipulation on a touch screen', () => {
    expect(touch!).toMatch(/html\s*\{\s*touch-action:\s*manipulation;\s*\}/);
  });
});

describe('M50 8aa780te — edge regions fit above the on-screen keyboard', () => {
  it('[ac:ac-przy-wysunietej-klawiaturze-ekranowej] the shell (body, #root) follows the dynamic viewport height', () => {
    expect(THEME_CSS).toMatch(/body,\s*#root\s*\{\s*height:\s*100dvh;\s*\}/);
  });

  it('[ac:ac-przy-wysunietej-klawiaturze-ekranowej] dialogs and modals cap their height by the dynamic viewport height, not by vh', () => {
    expect(DIALOG_MAX_HEIGHT).toBe('calc(100dvh - 48px)');
    const toolJson = stripTsComments(read('../ui/modals/ToolJsonView.tsx'));
    expect(toolJson).toContain("maxHeight: 'calc(100dvh - 48px)'");
    expect(toolJson).not.toMatch(/calc\(100vh/);
    const switcher = stripTsComments(read('../components/ProjectSwitcher.tsx'));
    expect(switcher).toContain('calc(100dvh - 80px)');
    expect(switcher).not.toMatch(/100vh/);
  });
});
