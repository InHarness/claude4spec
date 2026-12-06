/**
 * M21 `evyvs198` (2.1.121) — the `origin` of a brief, read off its frontmatter.
 *
 * `origin: { spec, from, to, roots? }` says from which specification and which
 * window of its released releases the brief was written. It is a description,
 * not a condition. Its absence means a brief from a conversation. There is no
 * current state of the specification in any form: `to` always names a released
 * release, and `null` stands on the `from` side only ("from the beginning of
 * the specification").
 */

export interface BriefOriginShape {
  /** The id of the specification project in the workspace registry. */
  spec: string;
  /** A released release, or `null` = from the beginning of the specification. */
  from: string | null;
  /** A released release; required. */
  to: string;
  /** Page roots of that specification; absent or `[]` = all of them. */
  roots?: string[];
}

/**
 * The outcome of reading `origin`:
 *  - `{ kind: 'none' }` — no `origin` key: a brief from a conversation;
 *  - `{ kind: 'origin', origin }` — a well-formed origin;
 *  - `{ kind: 'malformed', reason }` — an `origin` that is not an object, or
 *    lacks `spec` / `to`, or carries a `from` / `roots` of the wrong type. Such a
 *    file is excluded from the brief list (M21 `ac-plik-z-type-brief-ale-bez-from-releas`).
 */
export type BriefOriginRead =
  | { kind: 'none' }
  | { kind: 'origin'; origin: BriefOriginShape }
  | { kind: 'malformed'; reason: string };

const nonEmpty = (v: unknown): v is string => typeof v === 'string' && v.trim().length > 0;

export function readBriefOrigin(frontmatter: Record<string, unknown> | null | undefined): BriefOriginRead {
  if (!frontmatter || !Object.prototype.hasOwnProperty.call(frontmatter, 'origin')) return { kind: 'none' };
  const raw = frontmatter.origin;
  if (raw === undefined) return { kind: 'none' };
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) {
    return { kind: 'malformed', reason: '`origin` is not an object' };
  }
  const o = raw as Record<string, unknown>;
  if (!nonEmpty(o.spec)) return { kind: 'malformed', reason: '`origin.spec` is missing' };
  if (!nonEmpty(o.to)) return { kind: 'malformed', reason: '`origin.to` is missing' };
  if (o.from !== null && o.from !== undefined && !nonEmpty(o.from)) {
    return { kind: 'malformed', reason: '`origin.from` is neither a release name nor null' };
  }
  if (o.roots !== undefined && (!Array.isArray(o.roots) || o.roots.some((r) => typeof r !== 'string'))) {
    return { kind: 'malformed', reason: '`origin.roots` is not an array of root ids' };
  }
  const origin: BriefOriginShape = {
    spec: o.spec,
    from: typeof o.from === 'string' ? o.from : null,
    to: o.to,
    ...(Array.isArray(o.roots) && o.roots.length > 0 ? { roots: o.roots as string[] } : {}),
  };
  return { kind: 'origin', origin };
}
