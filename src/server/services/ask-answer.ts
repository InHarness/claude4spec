import fs from 'node:fs';
import path from 'node:path';

/**
 * 2.1.9 (M11 `m11askrul`) — the `answer` of an `ask` turn, on the PEER's side.
 *
 * The guarantee of the consultation holds here, in the one place every
 * transport (`c4s ask`, `c4s agent --ct ask`, MCP `c4s-tools.ask`) goes through
 * — `POST /api/threads/:id/ask` — rather than in each caller: the `answer`
 * never carries the peer project's directory (M31 #16: a peer is addressed by
 * its registry `id`, never by its path). Every occurrence of the project
 * directory is rewritten relative to the project — an absolute path inside the
 * project becomes a project-relative one, the bare directory becomes `.`.
 *
 * 2.2.18 (M05 `za3t91al`, `qyfa6kyj`): this is the ONE step of the processing.
 * A consultation is a read-only question and leaves no artifact, so the answer
 * gets no `Plan:` / `Brief:` line. "The project directory" is the peer's `cwd`,
 * under its given and its real spelling. Absolute paths OUTSIDE the project
 * pass through untouched — including a path that merely contains the project
 * directory's spelling in its middle, or a sibling such as `<dir>-old`. Only
 * the HTTP answer is processed; the persisted `chat_message` keeps what the
 * agent wrote.
 *
 * Pure apart from one `realpathSync` (a symlinked project dir is scrubbed under
 * both spellings).
 */

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** Every spelling of the project directory the answer could carry, longest first. */
function projectDirSpellings(projectDir: string): string[] {
  const spellings = new Set<string>();
  const add = (d: string) => {
    const trimmed = d.replace(/[\\/]+$/, '');
    if (trimmed.length > 1) {
      spellings.add(trimmed);
      spellings.add(trimmed.split(path.sep).join('/'));
    }
  };
  add(path.resolve(projectDir));
  try {
    add(fs.realpathSync(projectDir));
  } catch {
    // A directory that cannot be resolved has only its given spelling.
  }
  return [...spellings].sort((a, b) => b.length - a.length);
}

/**
 * Rewrites every occurrence of the project directory relative to the project:
 * `<dir>/x/y` → `x/y`, a bare `<dir>` → `.`.
 */
export function scrubProjectDir(answer: string, projectDir: string): string {
  let out = answer;
  for (const dir of projectDirSpellings(projectDir)) {
    // The directory must START a path: not preceded by a path character, so an
    // outside path that only contains this spelling (`/mnt/backup/<dir>/x`, or
    // `/private<dir>` when `<dir>` is the unresolved `/var/…` spelling) is not
    // rewritten.
    const d = `(?<![\\w.~\\-/\\\\])${escapeRegExp(dir)}`;
    // `<dir>/rest` → `rest` (a separator followed by more path).
    out = out.replace(new RegExp(`${d}[\\\\/]+(?=[^\\s\`'")\\]])`, 'g'), '');
    // What is left is the bare directory (optionally with a trailing separator)
    // — but not a longer sibling name such as `<dir>-old` or `<dir>.bak`; a
    // sentence-ending dot after it is punctuation, not part of a name.
    out = out.replace(new RegExp(`${d}[\\\\/]*(?![\\w-]|\\.\\w)`, 'g'), '.');
  }
  return out;
}
