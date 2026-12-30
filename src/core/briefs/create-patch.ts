import fs from 'node:fs';
import path from 'node:path';
import { randomInt } from 'node:crypto';
import matter from 'gray-matter';
import { BriefFsError } from './types.js';
import type { PatchKind } from './types.js';

export interface WritePatchOpts {
  patchesDirAbs: string;
  /**
   * 2.1.121 (M23 `m23fmt01`, `m23rel01`) — the NAME of the release of this
   * specification the deviation is filed against; it lands in the frontmatter
   * as `release`. Its existence is checked by the caller (the server, which
   * reads the project's releases) before this runs.
   */
  release: string;
  desc: string;
  kind: PatchKind;
  body: string;
  createdBy: string;
  /**
   * How the bytes reach disk, when the caller has an M42 record store for
   * `artifacts:patch`. Left out by callers with no watch runtime — this
   * module is `src/core`, reached from both sides.
   */
  writeRecord?: (relPath: string, content: string) => Promise<void>;
  /** The moment of filing; injectable for tests. Default: now. */
  now?: Date;
  /** The four random `[a-z0-9]` characters of the name's marker; injectable for tests. */
  randomSuffix?: () => string;
}

export interface WritePatchResult {
  /** Relative to the `patches` root. */
  path: string;
}

/** Duplicated from server/services/brief.ts's `slugify` (server-only, pulls in unrelated types). */
export function slugifyPatchPart(input: string, fallback = 'patch'): string {
  return (
    input
      .toLowerCase()
      .normalize('NFKD')
      .replace(/[̀-ͯ]/g, '')
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 80) || fallback
  );
}

const SUFFIX_ALPHABET = 'abcdefghijklmnopqrstuvwxyz0123456789';

/** Four random characters `[a-z0-9]`. */
export function randomPatchSuffix(): string {
  let out = '';
  for (let i = 0; i < 4; i++) out += SUFFIX_ALPHABET[randomInt(SUFFIX_ALPHABET.length)];
  return out;
}

/** The UTC moment to the second, as a filename part: `20260821t101500z`. */
export function patchTimestamp(at: Date): string {
  return at
    .toISOString()
    .replace(/\.\d{3}Z$/, 'Z')
    .replace(/[-:]/g, '')
    .toLowerCase();
}

/**
 * 2.1.121 (M23 `hshupdgo`) — the patch's file name, unique WITHOUT looking at
 * the directory: `{release-slug}-{slugify(desc)}-{marker}.md`, the marker being
 * the UTC moment of filing to the second plus four random `[a-z0-9]`.
 *
 * Why not a `-2` variant counted from the directory: two codebases, or two
 * Remote Runs on separate refs, file against the same release, and a ref of a
 * Remote Run does not see the patches of another ref — a counted variant would
 * give the same file on both sides and a conflict when the shadow is accepted.
 */
export function patchFileName(release: string, desc: string, at: Date, suffix: string): string {
  return `${slugifyPatchPart(release, 'release')}-${slugifyPatchPart(desc)}-${patchTimestamp(at)}-${suffix}.md`;
}

export async function writePatchFs(opts: WritePatchOpts): Promise<WritePatchResult> {
  const at = opts.now ?? new Date();
  const filename = patchFileName(opts.release, opts.desc, at, (opts.randomSuffix ?? randomPatchSuffix)());

  // The frontmatter carries no project or codebase of origin (M23 `m23fmt01`):
  // `created_by` is the identity of the calling channel, not of a project.
  const frontmatter = {
    type: 'patch' as const,
    release: opts.release,
    patch_kind: opts.kind,
    created_at: at.toISOString(),
    created_by: opts.createdBy,
    // 2.2.47 (M23 `m23fmt01`) — the execution state: every new patch starts
    // `pending`, whoever files it (`c4s create-patch`, `POST /api/patches`,
    // `create_patch` on the `internal` channel — all land here, in the server
    // process). `applied` follows as the derived predecessor for older readers:
    // `applied == (state == 'applied')`.
    state: 'pending' as const,
    applied: false,
  };
  const content = matter.stringify(`# Patch — ${opts.desc}\n\n${opts.body}\n`, frontmatter);

  try {
    /**
     * 0.2.76 — through the M42 primitive when the caller has a mount for
     * `artifacts:patch`, and by hand when it does not. The primitive owns
     * directories it is HANDED; it does not construct them.
     */
    if (opts.writeRecord) {
      await opts.writeRecord(filename, content);
    } else {
      fs.mkdirSync(opts.patchesDirAbs, { recursive: true });
      // `wx`: the name is unique by construction; an existing file is never overwritten.
      fs.writeFileSync(path.join(opts.patchesDirAbs, filename), content, { encoding: 'utf8', flag: 'wx' });
    }
  } catch (err) {
    throw new BriefFsError('PATCH_WRITE_FAILED', `failed to write patch file: ${(err as Error).message}`);
  }

  return { path: filename };
}
