/**
 * 2.1.118 (M29 `ou3zx7q8`) — the entity store's register of payload-upgrade
 * refusals.
 *
 * A refused step (M47 `fuox677w`, condition 2) does not rewrite the file: the
 * entity file stays on disk byte for byte, and the entity stays out of the
 * index. Without a register that is all there is to it, and every load and
 * every rebuild would run the chain over the same file again, refuse again and
 * log again. The register gives the refusal a lifecycle:
 *
 *   1. ENTRY — one per entity file. The key is the path, the fingerprint of the
 *      file's content and the identity of the chain (type, target payload
 *      version, package version of the type); the value is type, slug, path,
 *      source and target version, the refused step and the reason.
 *   2. NO REPEAT — a load or a rebuild meeting the same key does not run the
 *      chain at all.
 *   3. NEW KEY — a change of the file's content or of the chain is a new key:
 *      the chain runs for it once; success rewrites the file once and drops the
 *      entry, a refusal replaces it.
 *   4. REMOVAL — removing the file removes the entry.
 *   5. DERIVED STATE — process memory only: not committed, no table. The full
 *      rebuild at start re-creates it from the files.
 *   6. DISK ONLY — release reads neither feed nor read it.
 *   7. LOG — one warning line per new entry; a full rebuild emits one summary
 *      line per type counting the new entries of that rebuild, and nothing when
 *      there are none. Slugs belong to the consistency report, not the log.
 *
 * The register only stores; the indexer decides when to consult it and what to
 * log (`entity-indexer.ts`), because only the indexer knows whether it is in a
 * full rebuild or a single load.
 */

import type { StepRefusal } from '../serialization/payload-upgrade.js';

/** One refused entity file, as the register reports it. */
export interface UpgradeRefusalEntry {
  type: string;
  slug: string;
  /** The file's path relative to the `entities` root (`<type>/<slug>.json`). */
  path: string;
  /** The version the file was written under. */
  from: number;
  /** The version the chain was asked to reach. */
  to: number;
  /** The step that refused. */
  step: { from: number; to: number };
  reason: string;
}

/** The identity of a chain: what has to change for a refused file to be tried again. */
export interface ChainIdentity {
  type: string;
  payloadVersion: number;
  /** The version of the package contributing the type; `null` for a type with no package record. */
  packageVersion: string | null;
}

/** The register key, as one string: path, content fingerprint, chain identity. */
export function refusalKey(path: string, fingerprint: string, chain: ChainIdentity): string {
  return JSON.stringify([path, fingerprint, chain.type, chain.payloadVersion, chain.packageVersion]);
}

export function entryFromRefusal(refusal: StepRefusal, slug: string, path: string): UpgradeRefusalEntry {
  return {
    type: refusal.type,
    slug,
    path,
    from: refusal.from,
    to: refusal.to,
    step: { ...refusal.step },
    reason: refusal.reason,
  };
}

export class UpgradeRefusalRegistry {
  /** One slot per path: a new key for the same file replaces the old entry. */
  private readonly byPath = new Map<string, { key: string; fingerprint: string | null; entry: UpgradeRefusalEntry }>();

  /** The entry recorded under exactly this key, or null — a different key for the path is a miss. */
  lookup(path: string, key: string): UpgradeRefusalEntry | null {
    const slot = this.byPath.get(path);
    return slot && slot.key === key ? slot.entry : null;
  }

  /**
   * Record a refusal. Returns `true` when this is a NEW entry — the path had no
   * entry, or had one under another key — which is what the log counts.
   * `fingerprint` is the content fingerprint the key was built from: what
   * {@link expireChanged} compares the file on disk against.
   */
  record(path: string, key: string, entry: UpgradeRefusalEntry, fingerprint: string | null = null): boolean {
    const previous = this.byPath.get(path);
    this.byPath.set(path, { key, fingerprint, entry });
    return !previous || previous.key !== key;
  }

  /** Is any refusal recorded for this path? */
  has(path: string): boolean {
    return this.byPath.has(path);
  }

  /** Drop the entry of a path (its file was removed, or its chain now succeeds). */
  forget(path: string): boolean {
    return this.byPath.delete(path);
  }

  /** Drop every entry whose path is not in `paths` — a full rebuild's sweep of files gone. */
  retainOnly(paths: ReadonlySet<string>): void {
    for (const path of [...this.byPath.keys()]) {
      if (!paths.has(path)) this.byPath.delete(path);
    }
  }

  /**
   * Drop every entry whose file no longer holds the content it was refused in
   * (point 3: a change of the file is a new key). `current` gives the file's
   * fingerprint now — `null` when the file is gone (point 4); a throw leaves the
   * entry alone, since nothing can be said about the file. This is how a write
   * the indexer never sees (the store's own write path suppresses the watcher
   * and runs no chain — the repair by a write under the slug, M29 `m29edge1`)
   * still expires the entry: the register describes the files as they are.
   */
  expireChanged(current: (entry: UpgradeRefusalEntry) => string | null): void {
    for (const [path, slot] of [...this.byPath.entries()]) {
      if (slot.fingerprint === null) continue;
      let now: string | null;
      try {
        now = current(slot.entry);
      } catch {
        continue;
      }
      if (now !== slot.fingerprint) this.byPath.delete(path);
    }
  }

  /** Every entry, ordered by path. */
  list(): UpgradeRefusalEntry[] {
    return [...this.byPath.entries()]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([, slot]) => ({ ...slot.entry, step: { ...slot.entry.step } }));
  }

  get size(): number {
    return this.byPath.size;
  }
}
