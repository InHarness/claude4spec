import crypto from 'node:crypto';
import matter from 'gray-matter';
import { canonicalize } from '../serialization/snapshot.js';

/**
 * M42 — the three format adapters, and the whole of what a format is allowed to
 * know.
 *
 * An adapter answers exactly three questions: how a record becomes bytes, how
 * bytes become a record, and what the CANONICAL hash of those bytes is. Hashing
 * belongs here because `expectedHash` and a version snapshot's content have to
 * come from one computation — otherwise two copies of an identical file could
 * compare as different.
 *
 * An adapter does NOT own path resolution, the conflict check, atomicity,
 * suppression, the phase chain or the shape of the response. All six live in
 * the primitive, once.
 *
 * Two adapters serialize a record (markdown, json) and carry their content as
 * UTF-8 text; the third (bytes, M42 `m38c6f3u`) hands the caller's bytes to
 * the disk unchanged and carries them as a `Buffer` end to end — the content
 * type `C` of an adapter is the type the store reads, answers and refuses with.
 */

/** What a store carries as content: text for the serializing adapters, bytes for the byte adapter. */
export type RecordContent = string | Buffer;

export interface RecordFormatAdapter<T, C extends RecordContent = string> {
  readonly format: 'markdown' | 'json' | 'bytes';
  /** Record → bytes. The only step in the whole write where format matters. */
  serialize(record: T): C;
  deserialize(bytes: C): T;
  /** Canonical digest over the ACTUAL on-disk bytes. */
  hash(bytes: C): string;
  /** The bytes read off the disk, as this adapter carries content. */
  decode(onDisk: Buffer): C;
}

function sha256(bytes: string): string {
  return crypto.createHash('sha256').update(bytes, 'utf-8').digest('hex');
}

function utf8(onDisk: Buffer): string {
  return onDisk.toString('utf-8');
}

/**
 * A markdown record: frontmatter plus body, or `raw` bytes to be written
 * verbatim.
 *
 * `raw` exists for one caller and one reason — M17's version restore has to put
 * back exactly the bytes it captured. Going through `matter.stringify` would
 * normalise frontmatter key order and quoting and append a trailing newline, so
 * a restored file would no longer compare equal to its own snapshot and every
 * repeat restore would mint a fresh version row.
 */
export type MarkdownRecord =
  | { raw: string; frontmatter?: undefined; body?: undefined }
  | { raw?: undefined; frontmatter?: Record<string, unknown>; body: string };

/**
 * Markdown with optional frontmatter. XML tags are written LITERALLY and never
 * expanded — a tag is an edge, and expanding it pastes a payload in where the
 * edge was.
 *
 * Serialization matches M02's historical behaviour byte for byte: frontmatter is
 * emitted only when it has keys, so a page without one stays a bare body. The
 * hash is `sha256(content)` in hex over frontmatter + body together, which is
 * the value `expectedHash` has always been compared against.
 */
export const markdownAdapter: RecordFormatAdapter<MarkdownRecord> = {
  format: 'markdown',
  serialize(record) {
    if (record.raw !== undefined) return record.raw;
    const fm = record.frontmatter;
    return fm && Object.keys(fm).length > 0 ? matter.stringify(record.body, fm) : record.body;
  },
  deserialize(bytes) {
    const parsed = matter(bytes);
    return { frontmatter: (parsed.data ?? {}) as Record<string, unknown>, body: parsed.content };
  },
  hash: sha256,
  decode: utf8,
};

/**
 * Deterministic JSON — stable key order, stable indentation, trailing newline.
 *
 * Determinism is the invariant, not a nicety: any non-deterministic field would
 * produce git-diff noise on every rebuild, and a round-trip that is not
 * byte-for-byte would make the file→index→file fixpoint untestable.
 */
export const jsonAdapter: RecordFormatAdapter<unknown> = {
  format: 'json',
  serialize(record) {
    return JSON.stringify(canonicalize(record), null, 2) + '\n';
  },
  deserialize(bytes) {
    return JSON.parse(bytes) as unknown;
  },
  hash: sha256,
  decode: utf8,
};

/**
 * The byte adapter (M42 `m38c6f3u`) — files of the `text` and `raw` formats in a
 * root of kind `sources`. Serialization is the identity: the caller's bytes land
 * on disk unchanged, and nothing is normalised — line endings and a BOM are the
 * caller's to keep.
 *
 * The hash is sha256 over the BYTES on disk, never over text decoded as UTF-8:
 * a binary file decoded and re-encoded would hash differently from what the
 * code read (`get_code_file`) hands out, and a write is compared against
 * exactly that value.
 */
export const bytesAdapter: RecordFormatAdapter<Buffer, Buffer> = {
  format: 'bytes',
  serialize(record) {
    return record;
  },
  deserialize(bytes) {
    return bytes;
  },
  hash(bytes) {
    return crypto.createHash('sha256').update(bytes).digest('hex');
  },
  decode(onDisk) {
    return onDisk;
  },
};
