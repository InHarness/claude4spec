import { Link } from '@tanstack/react-router';
import { GitMerge } from 'lucide-react';
import type { GitShadow } from '../../../shared/git.js';
import { useWorkspaceRepoRoot, useWorkspaceShadowList } from '../../hooks/useWorkspaceShadows.js';

/** The end shadows of a list — the entries without `supersededBy` (M28 `dadc3w49`). */
export function endShadowsOf(shadows: readonly GitShadow[]): GitShadow[] {
  return shadows.filter((s) => !(s.supersededBy && s.supersededBy.length > 0));
}

/**
 * 2.1.121 (M56 L5 mom65nly „Sloty”) — M56's entry in the `Nagłówek` slot of the
 * WORKSPACE route: „Shadows (N)”, N being the number of end shadows (without
 * `supersededBy`) on the repository's shadow list (`GET /api/git/shadows`); a
 * click leads to `/workspace/shadows` (ui-view `workspace-shadows`). Visible
 * with a detected repository and a non-empty list.
 */
export function WorkspaceShadowsEntry() {
  const { repoRoot } = useWorkspaceRepoRoot();
  const { data } = useWorkspaceShadowList(repoRoot);
  if (!repoRoot || !data || data.shadows.length === 0) return null;
  const n = endShadowsOf(data.shadows).length;
  return (
    <Link
      to="/workspace/shadows"
      className="shrink-0 inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[12px] hover:underline"
      style={{ color: 'var(--c-muted)' }}
      title="Review the shadows of the workspace's repository"
      data-workspace-shadows-entry
    >
      <GitMerge size={12} aria-hidden />
      Shadows ({n})
    </Link>
  );
}
