import { useState } from 'react';

/**
 * 2.1.193 (M53 `yekka16t`) — a dispatch message (a `user` row with origin
 * `dispatch`, M05 `h7z5ejrq`) renders as a "Run update" bar, not as a person's
 * message. The bar shows the source kind, the project and the state, read from
 * the first line and the `State:` line of the message's fixed wording (M05
 * `7eom6hnt`); a click on the bar unfolds the full text.
 */
export interface RunUpdateHeadline {
  /** `Remote Run` or `local workflow run`; `null` when the first line does not parse. */
  kind: string | null;
  runId: string | null;
  project: string | null;
  /** The value of the `State:` line, e.g. `waiting` or `finished (succeeded)`. */
  state: string | null;
}

const FIRST_LINE = /^Run update:\s*(Remote Run|local workflow run)\s+(\S+)\s+in project\s+(\S+)\s*$/;

export function parseRunUpdate(text: string): RunUpdateHeadline {
  const lines = text.split('\n');
  const first = FIRST_LINE.exec((lines[0] ?? '').trim());
  const stateLine = lines.find((l) => l.startsWith('State:'));
  return {
    kind: first?.[1] ?? null,
    runId: first?.[2] ?? null,
    project: first?.[3] ?? null,
    state: stateLine ? stateLine.slice('State:'.length).trim() || null : null,
  };
}

export function RunUpdateBar({ text }: { text: string }) {
  const [open, setOpen] = useState(false);
  const head = parseRunUpdate(text);
  const parts = [head.kind, head.project ? `in ${head.project}` : null, head.state].filter(
    (p): p is string => typeof p === 'string' && p !== '',
  );
  return (
    <div className="msg-enter mb-3" data-run-update-bar="">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        className="w-full text-left rounded px-2.5 py-1.5 text-[11.5px] font-mono flex gap-2 items-center"
        style={{ background: 'var(--c-surface-2, var(--c-surface))', border: '1px solid var(--c-border)', color: 'var(--c-ink)' }}
        title={head.runId ?? undefined}
      >
        <span style={{ color: 'var(--c-subtle)' }}>{open ? '▾' : '▸'}</span>
        <span style={{ color: 'var(--c-accent)' }}>Run update</span>
        {parts.length > 0 ? <span className="break-words">{parts.join(' · ')}</span> : null}
      </button>
      {open ? (
        <pre
          className="mt-1 px-2.5 py-1.5 text-[11.5px] font-mono whitespace-pre-wrap break-words"
          style={{ color: 'var(--c-ink)' }}
          data-run-update-body=""
        >
          {text}
        </pre>
      ) : null}
    </div>
  );
}
