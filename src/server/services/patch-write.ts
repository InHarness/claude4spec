/**
 * M23 — `create_patch`, as ONE function, the way the catalog requires.
 *
 * Every rendering — `POST /api/patches` (and `c4s create-patch` over it), and
 * since 2.1.121 the `internal` tool `implementation-tools · create_patch` of a
 * brief implementation in a Codebase project — is an adapter onto this
 * function: it translates its own wire shape and its own refusal envelope, and
 * nothing else. The checks live here, so no channel is a laxer door onto the
 * same writer.
 *
 * 2.1.121 (M23 `m23rel01`) — a patch is pinned to a RELEASE of this
 * specification by name (`release`), no longer to a brief: an unknown name is
 * `RELEASE_NOT_FOUND`, and no file is written.
 */

import { writePatchFs } from '../../core/briefs/create-patch.js';
import type { PatchKind } from '../../core/briefs/types.js';
import { DomainError } from './tags.js';

const PATCH_KINDS: readonly PatchKind[] = ['drift', 'missing', 'incorrect', 'clarification'];

export interface PatchWriteDeps {
  patchesDirAbs: string;
  /**
   * 2.1.121 — whether this project has a release of that name (M17's list of
   * releases, `m23-requires-m17`). Absent: no release is known, every filing
   * is `RELEASE_NOT_FOUND`.
   */
  releaseExists?: (name: string) => boolean;
  /**
   * 0.2.76 — the M42 write for `artifacts:patch`, when the caller has a mount.
   * Runs the full chain so the patch is listable the moment the call returns.
   */
  writePatchRecord?: (relPath: string, content: string) => Promise<void>;
}

/** The operation's input, channel-independent. `release` is a release NAME of this specification. */
export interface CreatePatchInput {
  release?: unknown;
  desc?: unknown;
  patchKind?: unknown;
  body?: unknown;
  createdBy?: unknown;
}

/**
 * The answer is `{ path }` and nothing else — the patch's own text is not echoed
 * back at the caller that just sent it. The path itself is returned because it
 * is not derivable from the input: it carries a timestamp and a random suffix.
 */
export interface CreatePatchResult {
  path: string;
}

/**
 * @param fallbackActor identity of last resort when the caller does not name
 * itself: `'rest'`, `'agent'`, and so on.
 */
export async function createPatch(
  deps: PatchWriteDeps,
  input: CreatePatchInput,
  fallbackActor: string,
): Promise<CreatePatchResult> {
  if (typeof input.release !== 'string' || input.release.trim() === '') {
    throw new DomainError('VALIDATION', 'release is required (the name of a release of this specification)');
  }
  if (typeof input.desc !== 'string' || input.desc.trim() === '') {
    throw new DomainError('VALIDATION', 'desc is required and must not be empty');
  }
  if (typeof input.body !== 'string' || input.body === '') {
    throw new DomainError('VALIDATION', 'body is required');
  }
  if (input.createdBy !== undefined && typeof input.createdBy !== 'string') {
    throw new DomainError('VALIDATION', 'createdBy must be a string when present');
  }
  const kind = (input.patchKind ?? 'drift') as PatchKind;
  if (!PATCH_KINDS.includes(kind)) {
    throw new DomainError(
      'VALIDATION',
      `patchKind must be one of ${PATCH_KINDS.join(' | ')} — got '${String(input.patchKind)}'`,
    );
  }
  const release = input.release.trim();
  if (!(deps.releaseExists?.(release) ?? false)) {
    throw new DomainError(
      'RELEASE_NOT_FOUND',
      `release '${release}' not found in this specification`,
      'name a release of this specification — the one the implementation read',
    );
  }

  /**
   * No explicit indexing call beyond the record write: the `patches` root is
   * mounted as the `artifacts:patch` filesystem source, so the file is indexed
   * and captured in `file_version` by the same reaction that handles a
   * hand-written one.
   */
  return await writePatchFs({
    patchesDirAbs: deps.patchesDirAbs,
    release,
    desc: input.desc,
    kind,
    body: input.body,
    createdBy: (input.createdBy as string | undefined)?.trim() || fallbackActor,
    ...(deps.writePatchRecord ? { writeRecord: deps.writePatchRecord } : {}),
  });
}
