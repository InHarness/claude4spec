/**
 * 2.2.8 (M36 `m36bind01`, brief §6) — the one pin mode of every subject with
 * `artifact: yes`. Every production path that pins an artifact to a new thread
 * goes through {@link pinArtifactThread}: `POST /api/artifacts/:kind/<path>/threads`,
 * `POST /api/briefs` (the brief's initial thread) and `POST /api/plans/:planId/create-thread`
 * („Run plan” / „Create thread with plan”, via `PlanService.attachThreadToPlan`).
 */
import type { ChatThread } from '../../shared/entities.js';
import type { ArtifactThreadColumn, ChatService } from './chat.js';
import { chatArtifact, type ArtifactKind } from './chat-artifacts.js';
import { pinRowOf, rowsOfRegistry } from './context-types/registry.js';
import { DomainError } from './tags.js';

/** The `createThread` option that sets a subject's `chat_thread` column at insert. */
function pinColumnOpts(
  column: ArtifactThreadColumn,
  path: string,
): { briefPath: string } | { patchPath: string } | { planPath: string } {
  switch (column) {
    case 'brief_path':
      return { briefPath: path };
    case 'patch_path':
      return { patchPath: path };
    case 'plan_path':
      return { planPath: path };
  }
}

/**
 * Found a NEW top-level thread whose subject column (`plan_path` / `brief_path`
 * / `patch_path`) is `path`, set at insert; earlier threads of the artifact are
 * never touched, so an artifact holds N threads and a thread at most one
 * artifact per subject (the columns coexist). The context-type value follows
 * from the row cells — the value that has the subject in `self` and whose
 * `Wątek` names the column ({@link pinRowOf}) — never from an artifact entry.
 * The caller has already proved the file exists.
 *
 * `contextTypes` — the values of the project's registry
 * (`contextTypesFor(capabilities)`); absent (rigs) = every row.
 */
export function pinArtifactThread(
  chat: ChatService,
  kind: ArtifactKind,
  path: string,
  title: string,
  contextTypes?: readonly string[],
): ChatThread {
  const { subject, threadColumn } = chatArtifact(kind);
  const row = pinRowOf(rowsOfRegistry(contextTypes), subject, threadColumn);
  if (!row) {
    throw new DomainError(
      'VALIDATION',
      `no context-type value of this project pins a ${kind}: none has '${subject}' in self with Wątek '${threadColumn}'`,
    );
  }
  return chat.createThread(title, { contextType: row.value, ...pinColumnOpts(threadColumn, path) });
}
