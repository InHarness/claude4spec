/**
 * M21 `0kz2u8g7` (2.1.121) — the one order every channel lists briefs in.
 *
 * `generated_at` descending: the youngest brief on top. An equal `generated_at`
 * is settled by `path` descending, compared in numeric segments rather than as
 * text (`0-2-108` before `0-2-71`, that one before `0-2-12`). The origin of a
 * brief takes no part in the key — a brief from a release window and a brief
 * from a conversation stand in one order. The rule reads neither the file's
 * mtime nor the date of its last version, and it is a pairwise total order, so
 * a filter that removes rows never reorders the rest.
 *
 * Until 2.1.120 the list followed the release axis of the project's own
 * releases; briefs now live in a Codebase project and a brief from a
 * conversation has no origin at all, so the moment of creation is the only axis
 * all briefs of a project share.
 */

export interface BriefOrderItem {
  path: string;
  /** ISO 8601; `''` for a brief that carries none — such a brief goes last. */
  generatedAt: string;
}

const SEGMENTS = /\d+|\D+/g;

/**
 * Splits both strings into alternating digit / non-digit runs and compares run
 * by run: digit runs as numbers, the rest as strings. So `v0.10` > `v0.9` and
 * `0-2-108` > `0-2-71`, which a plain string compare gets backwards.
 */
export function compareNumericSegments(a: string, b: string): number {
  const as = a.match(SEGMENTS) ?? [];
  const bs = b.match(SEGMENTS) ?? [];
  const n = Math.min(as.length, bs.length);
  for (let i = 0; i < n; i++) {
    const x = as[i]!;
    const y = bs[i]!;
    const xDigit = /^\d/.test(x);
    const yDigit = /^\d/.test(y);
    if (xDigit && yDigit) {
      const bx = BigInt(x);
      const by = BigInt(y);
      if (bx !== by) return bx < by ? -1 : 1;
      continue;
    }
    if (x !== y) return x < y ? -1 : 1;
  }
  if (as.length !== bs.length) return as.length < bs.length ? -1 : 1;
  // Equal as numbers but not as text (`07` vs `7`) — still a total order.
  return a === b ? 0 : a < b ? -1 : 1;
}

/** Sort comparator: `generated_at` descending, then `path` descending in numeric segments. */
export function compareBriefsByGeneratedAt(a: BriefOrderItem, b: BriefOrderItem): number {
  if (a.generatedAt !== b.generatedAt) {
    // ISO timestamps compare as strings; a brief with none goes last.
    if (!a.generatedAt) return 1;
    if (!b.generatedAt) return -1;
    return a.generatedAt < b.generatedAt ? 1 : -1;
  }
  return compareNumericSegments(b.path, a.path);
}
