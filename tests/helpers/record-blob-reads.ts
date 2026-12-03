import { vi } from 'vitest';
import type { GitService } from '../../src/server/services/git.js';

/**
 * Spies on `GitService.openBlobReader` and records every `(state, absPath)` read
 * through the readers it opens. The readers still read for real.
 *
 * File reads of a delta or a snapshot go through one batch reader
 * (`git cat-file --batch`), not `showFile` per file. A test that checks WHICH
 * states were read looks at `reads`.
 */
export function recordBlobReads(git: GitService) {
  const reads: Array<[state: string, absPath: string]> = [];
  const original = git.openBlobReader.bind(git);
  const openBlobReader = vi.spyOn(git, 'openBlobReader').mockImplementation((repo) => {
    const reader = original(repo);
    return {
      read: (state: string, absPath: string) => {
        reads.push([state, absPath]);
        return reader.read(state, absPath);
      },
      close: () => reader.close(),
    };
  });
  return { openBlobReader, reads };
}
