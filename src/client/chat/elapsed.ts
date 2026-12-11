/**
 * 0.2.114: the work clock shared by the streaming bubble, the subagent card, the
 * background-task row and the transagent panel header. `m:ss`, from an hour on
 * `h:mm:ss`; negative spans (a start a hair in the future) read as zero.
 */
export function formatElapsed(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const ss = String(s).padStart(2, '0');
  return h > 0 ? `${h}:${String(m).padStart(2, '0')}:${ss}` : `${m}:${ss}`;
}

/**
 * `parseServerTime` lives in the shared server-time module now; re-exported
 * here so the chat's existing imports keep working.
 */
export { parseServerTime } from '../lib/server-time';
