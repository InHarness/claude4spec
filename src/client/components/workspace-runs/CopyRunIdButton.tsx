/**
 * 2.1.127 (M55 `cfkuz5ub`) — the button that copies the FULL runId of a Remote
 * Run to the clipboard. The short runId is a label only: what is copied is
 * always the full runId.
 */
import { useState } from 'react';

export const COPY_RUN_ID_LABEL = 'Copy runId';
export const COPIED_LABEL = 'Copied';

export function CopyRunIdButton({ runId, testId = 'run-copy-run-id' }: { runId: string; testId?: string }) {
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(runId);
      setCopied(true);
    } catch {
      setCopied(false);
    }
  };
  return (
    <button
      type="button"
      className="text-[11.5px] underline"
      style={{ color: 'var(--c-ink)' }}
      title={runId}
      aria-label={`Copy runId ${runId}`}
      onClick={() => void copy()}
      data-testid={testId}
    >
      {copied ? COPIED_LABEL : COPY_RUN_ID_LABEL}
    </button>
  );
}
