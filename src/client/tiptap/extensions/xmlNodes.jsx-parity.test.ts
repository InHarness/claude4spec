/**
 * M20 — the editor's markdown-it rules for XML tags and unknown JSX, one
 * criterion per `it`: the dispatch allowlist is recognised by `xml_inline` /
 * `xml_block`; a component-shaped tag outside it (self-closing or paired) goes
 * to the raw code node; a lowercase HTML tag stays in the native tiptap-markdown
 * pipeline. (The page round-trip lives with the other round-trips in
 * `xmlNodes.equivalence.test.ts`.)
 *
 * Pinned at the markdown-it level through the editor's own factory
 * (`buildMarkdownIt`): tiptap-markdown parses the html these tokens carry, so
 * the token type and its html are what decide the node.
 */

import { describe, expect, it } from 'vitest';
import '../registrations.js';
import { buildMarkdownIt } from '../markdown/buildMarkdownIt.js';
import { isRegisteredXmlTag } from '../../../shared/xml-markup/registry.js';
import { unescapeRawAttr } from '../../../shared/raw-jsx-escape.js';

interface Tok {
  type: string;
  content: string;
}

/** Every token of `src`, inline children flattened in order. */
function tokens(src: string): Tok[] {
  const out: Tok[] = [];
  const visit = (ts: ReadonlyArray<{ type: string; content: string; children: unknown }>) => {
    for (const t of ts) {
      out.push({ type: t.type, content: t.content });
      if (Array.isArray(t.children)) visit(t.children as ReadonlyArray<{ type: string; content: string; children: unknown }>);
    }
  };
  visit(buildMarkdownIt({ html: true }).parse(src, {}) as unknown as ReadonlyArray<{ type: string; content: string; children: unknown }>);
  return out;
}

/** The verbatim bytes carried by each raw-JSX node token, with the node kind. */
function rawNodes(src: string): Array<{ node: 'raw_jsx_inline' | 'raw_jsx_block'; type: string; raw: string }> {
  const out: Array<{ node: 'raw_jsx_inline' | 'raw_jsx_block'; type: string; raw: string }> = [];
  for (const t of tokens(src)) {
    const m = /^<(raw_jsx_inline|raw_jsx_block) data-c4s-raw="([^"]*)"/.exec(t.content);
    if (m) out.push({ node: m[1] as 'raw_jsx_inline' | 'raw_jsx_block', type: t.type, raw: unescapeRawAttr(m[2]!) });
  }
  return out;
}

/**
 * The dispatch allowlist as the criterion names it: the five M19 reference
 * tags, `section_ref`, `diagram` and `todo`.
 * ASSUMPTION:dev-0016 — `<diagram/>` is no tag of the registry since 0.2.15
 * (a diagram is referenced as `<single_element type="diagram" …/>`); the
 * eighth registered name is `<skill_ref/>`. The seven names that exist are
 * checked here, and `diagram` is checked to be absent rather than invented.
 */
const ALLOWLIST_SAMPLES: Record<string, string> = {
  inline_mention: '<inline_mention type="dto" slug="user"/>',
  single_element: '<single_element type="dto" slug="user"/>',
  element_list: '<element_list type="dto" slugs="a,b"/>',
  tagged_list: '<tagged_list type="dto" tags="auth"/>',
  tagged_list_mixed: '<tagged_list_mixed tags="auth"/>',
  section_ref: '<section_ref anchor="abcd1234"/>',
  todo: '<todo comment="later"/>',
};

describe('M20 — markdown-it XML rules and unknown JSX', () => {
  it('[ac:ac-markdown-it-custom-rules-xml-inline] xml_inline and xml_block recognise the dispatch allowlist names', () => {
    const m = buildMarkdownIt({ html: true });
    const blockRules = (m.block.ruler as unknown as { __rules__: { name: string }[] }).__rules__.map((r) => r.name);
    const inlineRules = (m.inline.ruler as unknown as { __rules__: { name: string }[] }).__rules__.map((r) => r.name);
    expect(blockRules).toContain('xml_block');
    expect(inlineRules).toContain('xml_inline');

    for (const [name, tag] of Object.entries(ALLOWLIST_SAMPLES)) {
      expect(isRegisteredXmlTag(name), name).toBe(true);
      const paired = new RegExp(`^<${name}(?:\\s[^>]*)?></${name}>`);

      // Mid-prose: `xml_inline` turns the tag into an inline html token of its node.
      const inline = tokens(`before ${tag} after`).filter((t) => t.type === 'html_inline');
      expect(inline, name).toHaveLength(1);
      expect(inline[0]!.content, name).toMatch(paired);

      // Alone on its line: a block-form tag is one `xml_block` html_block; an
      // inline-form tag opens a paragraph where `xml_inline` takes it.
      const alone = tokens(tag).filter((t) => t.type === 'html_block' || t.type === 'html_inline');
      expect(alone, name).toHaveLength(1);
      expect(alone[0]!.content, name).toMatch(paired);
      expect(rawNodes(tag), name).toEqual([]);
    }

    // ASSUMPTION:dev-0016 — no `<diagram/>` tag exists to recognise.
    expect(isRegisteredXmlTag('diagram')).toBe(false);
  });

  it('[ac:ac-markdown-it-custom-rules-xml-inline-2] an unknown self-closing component-shaped tag (capitalised or dotted) becomes a raw code node', () => {
    // Capitalised, mid-prose → inline raw node.
    expect(rawNodes('text <Icon name="x"/> more')).toEqual([
      { node: 'raw_jsx_inline', type: 'html_inline', raw: '<Icon name="x"/>' },
    ]);
    // Dotted (member expression), alone on its line → block raw node.
    expect(rawNodes('<ui.Badge tone="info"/>')).toEqual([
      { node: 'raw_jsx_block', type: 'html_block', raw: '<ui.Badge tone="info"/>' },
    ]);
    // Never rendered as its own element by the stock HTML rules.
    const html = buildMarkdownIt({ html: true }).render('text <Icon name="x"/> more');
    expect(html).not.toMatch(/<Icon\b/);
  });

  it('[ac:ac-markdown-it-custom-rules-xml-inline-3] an unknown paired component-shaped tag becomes a raw code node with its whole region', () => {
    // Paired inline, inner text included.
    expect(rawNodes('A <Badge>new</Badge> b')).toEqual([
      { node: 'raw_jsx_inline', type: 'html_inline', raw: '<Badge>new</Badge>' },
    ]);
    // Paired block over several lines, inner markdown and a registered tag kept verbatim.
    const block = '<ui.Card title="x">\n\n**body** <inline_mention type="dto" slug="user"/>\n\n</ui.Card>';
    expect(rawNodes(block)).toEqual([{ node: 'raw_jsx_block', type: 'html_block', raw: block }]);
    // The tag inside the region is part of the raw bytes, not a node of its own.
    expect(tokens(block).some((t) => t.content.startsWith('<inline_mention'))).toBe(false);
  });

  it('[ac:ac-markdown-it-custom-rules-xml-inline-4] lowercase HTML tags (<br>, <strong>, <img>, <div>) go through the native tiptap-markdown pipeline, outside the XML rules', () => {
    const src = 'a <br> b <strong>bold</strong> <img src="x.png"> c';
    expect(rawNodes(src)).toEqual([]);
    const inline = tokens(src).filter((t) => t.type === 'html_inline').map((t) => t.content);
    // Stock `html_inline` tokens, byte for byte — what tiptap-markdown maps to hardBreak / bold / image.
    expect(inline).toEqual(['<br>', '<strong>', '</strong>', '<img src="x.png">']);

    const div = '<div>\nhello\n</div>';
    expect(rawNodes(div)).toEqual([]);
    expect(tokens(div)).toEqual([{ type: 'html_block', content: '<div>\nhello\n</div>' }]);
    // None of them is a registered XML tag.
    for (const name of ['br', 'strong', 'img', 'div']) expect(isRegisteredXmlTag(name), name).toBe(false);
  });
});
