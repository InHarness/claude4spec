/**
 * M21 `n0xasyus` (2.1.121) — the deterministic file name of a brief.
 *
 * The slug depends on whether the brief has an `origin`:
 *  - with `origin`: `{from|initial}-to-{to}[-{roots}][-{suffix}]` — the `from`
 *    release, or `initial` for `origin.from: null`, then `to`, then the roots
 *    segment in mode (b) (`v0-3-to-v0-4.md`, `initial-to-0-0-1.md`,
 *    `v0-3-to-v0-4-frontend-api.md`). Two briefs of the same pair of releases
 *    over different subsets of roots get different slugs.
 *  - without `origin` (a brief from a conversation): `brief-{date of
 *    generated_at}[-{suffix}]` (`brief-2026-12-06.md`).
 *
 * A collision that is left is settled by the caller's `suffix`, and without one
 * by the next number `-{n}` — that part needs the store and lives with the
 * writer; this module only names the base.
 */

/** The part of `origin` the file name reads. */
export interface BriefFileNameOrigin {
  from: string | null;
  to: string;
  roots?: readonly string[];
}

export function slugifyBriefSegment(input: string): string {
  return (
    input
      .toLowerCase()
      .normalize('NFKD')
      .replace(/[̀-ͯ]/g, '')
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 80) || 'brief'
  );
}

/**
 * The slug of a brief without the `.md` extension and without the collision
 * number. `generatedAt` is the ISO 8601 value written to the frontmatter; only
 * its date part names a brief without `origin`.
 */
export function briefFileBase(
  origin: BriefFileNameOrigin | null | undefined,
  generatedAt: string,
  suffix?: string,
): string {
  const suf = suffix ? `-${slugifyBriefSegment(suffix)}` : '';
  if (!origin) {
    const date = /^\d{4}-\d{2}-\d{2}/.exec(generatedAt)?.[0] ?? slugifyBriefSegment(generatedAt);
    return `brief-${date}${suf}`;
  }
  const roots = origin.roots && origin.roots.length > 0 ? `-${origin.roots.map(slugifyBriefSegment).join('-')}` : '';
  const from = origin.from === null ? 'initial' : slugifyBriefSegment(origin.from);
  return `${from}-to-${slugifyBriefSegment(origin.to)}${roots}${suf}`;
}
