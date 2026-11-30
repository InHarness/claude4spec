import fs from 'node:fs';
import path from 'node:path';

const MARKER_START = '# claude4spec (auto-added)';
const MARKER_END = '# /claude4spec (auto-added)';

type PatternSpec = {
  canonical: string;
  equivalents: readonly string[];
};

/**
 * Lines of the author's own that already cover the whole `.claude4spec/` dir.
 * 2.1.111 (M28 `2qwi21mw`): such a broad ignore counts as covering the managed
 * block, so nothing is appended — the fix of that ignore (entities, plans and
 * release metadata fall out of git) belongs to the author of the repository.
 */
const BROAD_DOTFOLDER_IGNORES: readonly string[] = [
  '.claude4spec',
  '.claude4spec/',
  '/.claude4spec',
  '/.claude4spec/',
  '.claude4spec/*',
  '.claude4spec/**',
  '/.claude4spec/*',
  '/.claude4spec/**',
];

/**
 * 2.1.111 (M28 `2qwi21mw`): the managed block holds exactly one pattern —
 * `*.deprecated`. Root dirs are no longer written (briefs, patches, plans and
 * release metadata are committed like the rest of the text), and the
 * `gitignore` flag of the root kinds is no longer read. `config.json`, the
 * entities, the tags and `.claude4spec/plugins/` stay visible to git; the
 * derived SQLite lives in the workspace slot (M31), so no `db.sqlite*` either.
 * A pattern without a leading slash matches at any depth, so it works when the
 * dotfolder does not sit at the repository root.
 */
const PATTERNS: readonly PatternSpec[] = [
  {
    canonical: '*.deprecated',
    equivalents: ['*.deprecated', '*.deprecated/', ...BROAD_DOTFOLDER_IGNORES],
  },
];

/**
 * 2.1.111 (M28 `2qwi21mw`): additive-only sync of the `.gitignore` managed
 * block, run at project activation. Every pattern of {@link PATTERNS} that no
 * existing line covers (the line itself, an equivalent, or a broad ignore of
 * the whole `.claude4spec/` dir) is appended at the END of the file, under the
 * `# claude4spec (auto-added)` comment. Nothing already in the file is ever
 * rewritten, reordered or removed — including the lines an older version wrote
 * into its own managed block (e.g. the root dirs of the former «git off»
 * path): they stay until the author deletes them.
 *
 * Idempotent: a file that already covers every pattern is not touched (no
 * mtime churn). Best-effort by convention — the caller logs a failure and
 * never lets it fail the activation.
 */
export function ensureGitignore(cwd: string): void {
  const file = path.join(cwd, '.gitignore');
  const existing = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
  const present = new Set(existing.split(/\r?\n/).map((l) => l.trim()));

  const missing = PATTERNS.filter((spec) => !spec.equivalents.some((p) => present.has(p))).map((spec) => spec.canonical);
  if (missing.length === 0) return;

  const block = `${MARKER_START}\n${missing.join('\n')}\n${MARKER_END}\n`;
  let prefix = '';
  if (existing.trim() !== '') {
    prefix = existing.endsWith('\n') ? '\n' : '\n\n';
  } else if (existing !== '') {
    // A file of blank lines only: keep it as is and start the block on a fresh line.
    prefix = existing.endsWith('\n') ? '' : '\n';
  }
  fs.appendFileSync(file, `${prefix}${block}`, 'utf8');
}
