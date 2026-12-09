/**
 * 2.1.134 (M31 `6zx6i9m4`, L4): the DTOs of the host directory browser —
 * `GET /api/workspace/fs` (DTO `directory-listing-response`) and
 * `POST /api/workspace/fs` (DTOs `create-directory-request`,
 * `create-directory-response`).
 *
 * Every path here is canonical: absolute, with symlinks resolved. The boundary
 * is the caller's narrowed one, else the workspace home, else none (`null`, a
 * registry workspace).
 */

/** One directory under the listed one. */
export interface DirectoryEntry {
  name: string;
  path: string;
}

/** DTO `directory-listing-response` — the answer of `GET /api/workspace/fs`. */
export interface DirectoryListingResponse {
  /** Canonical absolute path of the listed directory. */
  path: string;
  /** The boundary in force: the narrowed one, else the workspace home; `null` when there is none. */
  boundary: string | null;
  /** The parent directory; `null` at the boundary and at the filesystem root. */
  parent: string | null;
  /** Directories under `path` — no files, no hidden ones, none whose canonical path leaves the boundary. */
  entries: DirectoryEntry[];
}

/** DTO `create-directory-request` — the body of `POST /api/workspace/fs`. */
export interface CreateDirectoryRequest {
  /** The existing parent directory the new one is created in. */
  path: string;
  /** One segment: no separator, not `.` or `..`, not starting with a dot. */
  name: string;
  /** The narrowed boundary; must lie inside the workspace boundary. Absent = the workspace boundary. */
  boundary?: string;
}

/** DTO `create-directory-response` — the answer `201` of `POST /api/workspace/fs`. */
export interface CreateDirectoryResponse {
  /** Canonical path of the new directory. */
  path: string;
}

/** The refusal codes of the two routes besides `VALIDATION`. */
export type WorkspaceFsErrorCode = 'FS_PATH_OUTSIDE_BOUNDARY' | 'FS_NAME_INVALID' | 'FS_ENTRY_EXISTS';
