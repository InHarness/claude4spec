import { attrs, selfClose } from '../glue.js';
import { PAGES_KIND } from '../../../../shared/root-kinds.js';
import type { BlockOptions, PromptBlock, PromptContext } from '../types.js';
import type { Root } from '../../../../shared/types.js';

/* M02 — Pages: the page the user has open, and how to read it; and the roots of the project. */

/** One row of `<project_roots>`: a `config.roots[]` entry as the prompt names it. */
interface ProjectRootRow {
  id: string;
  kind: string;
  name: string;
  dir: string;
  builtin: boolean;
}

/** The kinds of the roots whose source is the configuration. */
const CONFIG_ROOT_KINDS: ReadonlySet<string> = new Set([PAGES_KIND, 'sources']);

type ConfigRootRecord = Pick<Root, 'id' | 'dir'> & { name?: string; kind?: string; builtin?: boolean };

/**
 * 2.2.26 (M02 `gkdiydfw`, template `szablon-project-roots`): the roots of the
 * project whose source is the CONFIGURATION — the `config.roots[]` entries of
 * kind `pages` and `sources`, read from the one list `ctx.configRoots` in
 * configuration order. The roots of the code-source kinds (plans, briefs,
 * patches, entities, releases, skills, workflow) never reach the block. The
 * `builtin` entry leads; the rest keep their configuration order. `builtin` is
 * read from each root record alike, whatever its kind.
 *
 * A rig without `configRoots` gives `roots` (absent `kind` = `pages`) then
 * `codeRoots` (kind `sources`) — the only order two separate lists can give.
 * Absent `name` = the id.
 */
function configRoots(c: PromptContext): ProjectRootRow[] {
  const records: readonly ConfigRootRecord[] = c.configRoots ?? [
    ...c.roots.map((r) => ({ ...r, kind: r.kind ?? PAGES_KIND })),
    ...(c.codeRoots ?? []).map((r) => ({ ...r, kind: 'sources' })),
  ];
  const rows: ProjectRootRow[] = records
    .filter((r) => CONFIG_ROOT_KINDS.has(r.kind ?? PAGES_KIND))
    .map((r) => ({
      id: r.id,
      kind: r.kind ?? PAGES_KIND,
      name: r.name ?? r.id,
      dir: r.dir,
      builtin: r.builtin === true,
    }));
  return [...rows.filter((r) => r.builtin), ...rows.filter((r) => !r.builtin)];
}

/**
 * The composition may narrow the set to one kind (`{ kind: 'sources' }`); the
 * emission condition is then counted on the narrowed set, and an empty set
 * omits the block entirely — never an empty `<project_roots>`. Identity only:
 * no file counts, no freshness markers.
 */
function buildProjectRoots(c: PromptContext, options?: BlockOptions): string | null {
  const kind = typeof options?.kind === 'string' ? options.kind : undefined;
  const rows = configRoots(c).filter((r) => kind === undefined || r.kind === kind);
  if (rows.length === 0) return null;
  const lines = rows.map(
    (r) =>
      '  ' +
      selfClose(
        'root',
        attrs({ id: r.id, kind: r.kind, name: r.name, dir: r.dir, primary: r.builtin ? 'true' : undefined }),
      ),
  );
  return ['<project_roots>', ...lines, '</project_roots>'].join('\n');
}

/**
 * 0.2.105 — `<current_page_handling>` is the ONLY place in the prompt that names the
 * route to the page's content: `<current_page>` itself carries identity and size and
 * not one line of the page, so there is no truncation notice left to defer to.
 *
 * 0.2.56 — the sectional route leads. `get_page_outline` answers "which part do I
 * need" for a fraction of a whole-page read, hands back the anchors to fetch, and
 * carries the page `hash` on its envelope, so the route closes on a write.
 *
 * What it must never name is a filesystem read. `agent.disableDirectFilesystemAccess`
 * defaults to TRUE, which removes `Read` from the catalogue outright — a prompt
 * pointing there is pointing at a tool the agent does not have.
 */
const CURRENT_PAGE_HANDLING = `<current_page_handling>
\`<current_page>\` is what the user is looking at right now. It carries the page's \`path\`, its \`root\` and its \`total_lines\` — and you need the first two together, because \`get_page\` without a \`rootId\` answers INVALID_ARGUMENT. The page's CONTENT is NOT in this prompt: not one line of it, however short the page is. Read it, and prefer the sectional route: \`get_page_outline({ rootId, path })\` returns every section as a tree with its size and its anchor, and its envelope carries the page's \`hash\`; then \`get_sections({ anchors })\` reads only the ones you actually need. Every page root has a section index, so that route is always open. Use \`get_page\` when you genuinely need the whole page; \`total_lines\` is there to tell you whether that is cheap. It returns the page as STRUCTURE, not as one text: the frontmatter and the preamble as fields of its envelope, then every section as its own item keyed by its anchor where it has one, with its heading and its body — the anchor comment and the heading line are not part of the body. To rewrite the page wholesale with \`update_page\` \`body\`, assemble the text from that structure: frontmatter, preamble, then for each item its anchor line, its heading line and its body. An anchor you leave out is refused with ANCHOR_LOSS when something cites it, unless you name it in \`dropAnchors\`. Either way you end up holding the \`hash\` that \`update_page\` and \`update_sections\` require as \`expectedHash\`, so editing a page never depends on reading all of it.
</current_page_handling>`;

/**
 * 0.2.105 — identity and size, never content, in every variant a self-closing tag.
 *
 * The block used to inline pages up to forty lines and preview longer ones behind a
 * truncation marker; both are gone, and with them the `empty="true"` case — a page
 * with no body differs from any other only by its `total_lines`. The body is still
 * read, but only to count it. `unavailable` REPLACES `total_lines`: a failed read has
 * no size to report.
 */
function buildCurrentPage(path: string, body: string | null, root: string): string {
  if (body === null) {
    return selfClose('current_page', attrs({ path, root, unavailable: 'true' }));
  }
  // A zero-length body is zero lines, not the one line `''.split('\n')` would count.
  const totalLines = body === '' ? 0 : body.split('\n').length;
  return selfClose('current_page', attrs({ path, root, total_lines: totalLines }));
}

const hasCurrentPage = (c: {
  contextType: string;
  currentPagePath: string | null;
  currentPageRootKind?: string;
}): boolean =>
  // 0.1.79: `ask` (peer-consult) emits no `<current_*>` page block — it explores
  // the peer's spec headlessly, with no "current page" anchor. 2.1.176 (M02
  // `6exnmup9`): the value is `pages_reader`, the retired `ask` without an alias.
  c.contextType !== 'pages_reader' &&
  c.currentPagePath !== null &&
  c.currentPagePath !== '' &&
  // 2.1.9 (`cg80qj0e`): only a page of a root of kind `pages`. An open file of a
  // root of another kind gives no `<current_page>` (an open skill is M52's
  // `<current_skill>`). Absent kind = `pages` (rigs without a root registry).
  (c.currentPageRootKind ?? PAGES_KIND) === PAGES_KIND;

export const M02_PROMPT_BLOCKS: readonly PromptBlock[] = [
  { name: 'project_roots', render: (c, options) => buildProjectRoots(c, options) },
  {
    name: 'current_page',
    render: (c) =>
      hasCurrentPage(c) ? buildCurrentPage(c.currentPagePath!, c.currentPageBody, c.currentPageRootId) : null,
  },
  // The same gate as `<current_page>`: with no page open, the handling instruction
  // would have no subject.
  { name: 'current_page_handling', render: (c) => (hasCurrentPage(c) ? CURRENT_PAGE_HANDLING : null) },
];
