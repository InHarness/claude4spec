import { useState } from 'react';
import { Dialog } from '../../host-ui-kit/overlay/Dialog.js';
import type { ModalFormProps } from '../../ui/ModalHost.js';
import { waitingReasonLabel } from './implementation-labels.js';

/**
 * 2.1.103 (M65 L5 `4e4yjrq8` „Okna”) — the `implementation-answer` window: the
 * answer field for an implementation's `waiting`. Payload `{ id, reason,
 * question }`. It shows the reason and the question, and "Send answer" closes
 * it with the answer; the implementation page then sends `{ id, answer }`,
 * which resumes the loop. An empty answer cannot be sent (the route refuses it).
 */
export function ImplementationAnswer({ request, onClose }: ModalFormProps<'implementation-answer'>) {
  const { id, reason, question } = request.props;
  const [answer, setAnswer] = useState('');
  const ready = answer.trim().length > 0;

  function submit() {
    if (!ready) return;
    onClose({ answer: answer.trim() });
  }

  return (
    <Dialog
      open
      onClose={() => onClose(null)}
      title="Answer the implementation"
      size="md"
      footer={
        <>
          <button
            type="button"
            data-implementation-answer-cancel
            onClick={() => onClose(null)}
            style={{ fontSize: 12, padding: '6px 12px', borderRadius: 4, color: 'var(--c-muted)' }}
          >
            Cancel
          </button>
          <button
            type="button"
            data-implementation-answer-submit
            disabled={!ready}
            onClick={submit}
            style={{
              fontSize: 12,
              padding: '6px 14px',
              borderRadius: 4,
              fontWeight: 500,
              background: 'var(--c-accent)',
              color: '#fff',
              opacity: ready ? 1 : 0.4,
            }}
          >
            Send answer
          </button>
        </>
      }
    >
      <div style={{ fontSize: 12.5, color: 'var(--c-muted)', marginBottom: 8 }}>
        <span className="font-mono">{id}</span> is waiting:{' '}
        <span data-implementation-answer-reason={reason}>{waitingReasonLabel(reason)}</span>
      </div>
      <div data-implementation-answer-question style={{ fontSize: 13, color: 'var(--c-ink)', marginBottom: 10, whiteSpace: 'pre-wrap' }}>
        {question}
      </div>
      <textarea
        data-implementation-answer-field
        value={answer}
        onChange={(e) => setAnswer(e.target.value)}
        rows={4}
        placeholder="Your answer — it resumes the implementation."
        className="w-full rounded-md px-3 py-2 text-[13px] resize-y"
        style={{ background: 'var(--c-bg)', border: '1px solid var(--c-hair)', color: 'var(--c-ink)' }}
      />
    </Dialog>
  );
}
