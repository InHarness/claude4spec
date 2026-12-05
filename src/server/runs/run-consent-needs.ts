import { hasProjectPlugins } from '../core/plugin-host/overlay-loader.js';
import type { RunConsentNeeds } from './run-remote.js';

/**
 * M55 `jlgucjnq`: what a project directory asks a trust for — its local
 * plugin packages (`.claude4spec/plugins/`). Kept apart from `run-remote.ts`
 * so the operation's module stays free of the plugin loader. 2.1.69: read from
 * the project's directory on this machine — the same reads that drive the
 * local trust prompt (M01 `dsh8ezbz`). 2.1.116: the `skill.uses` names need no
 * consent any more (M31 `44viw74p`).
 */
export function runConsentNeedsOf(cwd: string | null): RunConsentNeeds {
  if (cwd === null) return { plugins: false };
  return { plugins: hasProjectPlugins(cwd) };
}
