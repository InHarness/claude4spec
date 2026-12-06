/**
 * 0.1.103 M11 — filesystem brief/patch helpers. Originally the CLI's own
 * readers/writers; since 0.2.13 the whole brief/patch family is
 * server-delegating and these run only inside the SERVER process (`create_patch`
 * via `services/patch-write.ts`). Deliberately independent of `BriefService`/
 * `PatchService` (server/services/brief.ts, patch.ts), which depend on a
 * heavy DI graph (PagesFrontmatterIndexer in-memory index, FileVersionService,
 * ChatService, ws emitter) the CLI's lightweight `resolveWorkspaceProject()`
 * never builds. These types/functions touch only `fs` + frontmatter — no
 * SQLite, no running server — so they work under `INDEX_NOT_MATERIALIZED`.
 */

export interface BriefFrontmatterRaw {
  type?: string;
  /** 2.1.121 (M21 `evyvs198`) — `{ spec, from, to, roots? }`; absent = a brief from a conversation. */
  origin?: unknown;
  generated_at?: unknown;
  implemented?: boolean;
  [key: string]: unknown;
}

export interface BriefReadResult {
  frontmatter: BriefFrontmatterRaw;
  body: string;
  content: string;
}

/** The patch kinds `create-patch` accepts — also the `kind` enum of the workflow-implementer skill's deviation schema. */
export const PATCH_KINDS = ['drift', 'missing', 'incorrect', 'clarification'] as const;

export type PatchKind = (typeof PATCH_KINDS)[number];

export type BriefFsErrorCode = 'INVALID_ARGS' | 'BRIEF_NOT_FOUND' | 'PATCH_WRITE_FAILED';

export class BriefFsError extends Error {
  constructor(
    public code: BriefFsErrorCode,
    message: string,
    public hint?: string,
  ) {
    super(message);
    this.name = 'BriefFsError';
  }
}
