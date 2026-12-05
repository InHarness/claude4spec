// @vitest-environment happy-dom
/**
 * 2.1.118 — M20: a whole page carrying the allowlist tags goes markdown →
 * tiptap → markdown through the page editor itself and comes back with its
 * text unchanged.
 *
 * The page is seeded the way `Editor.tsx` seeds a page (`setContent(body)` —
 * tiptap-markdown's markdown-it with the editor's rules, then the DOM step
 * into ProseMirror nodes), and what a save writes is
 * `storage.markdown.getMarkdown()`. Every byte of the output — headings, prose,
 * list, blank lines and the tags — comes from the editor's serializer, not
 * from the input.
 */

import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { Editor } from '@tiptap/core';
import '../registrations.js';
import { EditorFactory } from '../EditorFactory.js';
import { FULL_ROOT_EDITOR_PROPS } from '../contextSpec.js';
import type { RegistryContext } from '../registry.js';
import { withUnderscoreTypeSelectors } from '../../../../tests/helpers/underscore-type-selectors.js';

const ctx: RegistryContext = {
  qc: {} as RegistryContext['qc'],
  currentPath: 'guides/orders.md',
  rootId: 'pages',
  onSlashInvoke: () => {},
  getAnnotations: () => [],
};

let restoreSelectors: (() => void) | null = null;
beforeAll(() => {
  restoreSelectors = withUnderscoreTypeSelectors();
});
afterAll(() => {
  restoreSelectors?.();
  restoreSelectors = null;
});

let editor: Editor | null = null;
afterEach(() => {
  editor?.destroy();
  editor = null;
});

/** Open `markdown` in the page editor, as `Editor.tsx` does with a page body. */
function open(markdown: string): Editor {
  editor = new Editor({
    extensions: EditorFactory.buildExtensions('page', ctx, {}, FULL_ROOT_EDITOR_PROPS),
    content: '',
  });
  editor.commands.setContent(markdown, false);
  return editor;
}

/** What a save writes back. */
const save = (e: Editor): string => e.storage.markdown.getMarkdown() as string;

/** Every node of the document: its type and attributes. */
function nodes(e: Editor): Array<{ type: string; attrs: Record<string, unknown> }> {
  const out: Array<{ type: string; attrs: Record<string, unknown> }> = [];
  e.state.doc.descendants((n) => {
    out.push({ type: n.type.name, attrs: n.attrs });
  });
  return out;
}

// One page with every tag of the page editor's allowlist (the registry's tags
// a page carries: `skill_ref` is a chat-input tag) between headings, prose and
// a list — inline tags mid-sentence, block tags alone on their lines.
const PAGE = [
  '# Orders',
  '',
  'The order is described by <inline_mention type="dto" slug="order"/> and, in context, <section_ref anchor="abcd1234"/>.',
  '',
  '<single_element type="dto" slug="order" caption="The order"/>',
  '',
  '## Lists',
  '',
  '<element_list type="endpoint" slugs="create-order,get-order"/>',
  '',
  '<tagged_list type="ac" tags="orders,core" filter="or"/>',
  '',
  '<tagged_list_mixed tags="orders"/>',
  '',
  '- Open point: <todo comment="split the refund flow"/> before release.',
].join('\n');

describe('M20 — a whole page with allowlist tags, markdown → tiptap → markdown', () => {
  it('[ac:ac-markdown-it-custom-rules-xml-inline-5] markdown → tiptap → markdown of a page carrying allowlist tags leaves its text unchanged', () => {
    const e = open(PAGE);

    // The page really went into the editor: each tag is its own node with its
    // attributes, and the headings and the list are editor nodes — no tag or
    // markdown syntax survives as text.
    const doc = nodes(e);
    const tagNodes = doc
      .filter((n) =>
        ['inline_mention', 'section_ref', 'single_element', 'element_list', 'tagged_list', 'tagged_list_mixed', 'todo'].includes(
          n.type,
        ),
      )
      .map((n) => [n.type, n.attrs]);
    // (subset match: a global attribute another extension adds is not the tag's.)
    expect(tagNodes).toMatchObject([
      ['inline_mention', { type: 'dto', slug: 'order' }],
      ['section_ref', { anchor: 'abcd1234' }],
      ['single_element', { type: 'dto', slug: 'order', caption: 'The order' }],
      ['element_list', { type: 'endpoint', slugs: 'create-order,get-order' }],
      ['tagged_list', { type: 'ac', tags: 'orders,core', filter: 'or' }],
      ['tagged_list_mixed', { tags: 'orders', filter: null }],
      ['todo', { comment: 'split the refund flow' }],
    ]);
    expect(doc.filter((n) => n.type === 'heading').map((n) => n.attrs.level)).toEqual([1, 2]);
    expect(doc.map((n) => n.type)).toContain('bulletList');
    const text = e.state.doc.textContent;
    expect(text).not.toContain('<');
    expect(text).not.toContain('# ');

    // And what a save writes back is the page, byte for byte.
    expect(save(e)).toBe(PAGE);
  });
});
