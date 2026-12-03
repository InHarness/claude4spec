import { useState } from 'react';
import { Dialog } from '../../host-ui-kit/overlay/Dialog.js';
import type { ModalFormProps } from '../../ui/ModalHost.js';
import { workflowWaitingReasonLabel } from './workflow-run-labels.js';

/**
 * 2.1.113 (M66 L5 `k4f5501k` „Okna”) — the `workflow-run-answer` window: the
 * answer field for a workflow run's `waiting`. Payload `{ id, reason,
 * question }`. It shows the reason and the question, and "Send answer" closes
 * it with the answer; the workflow run page then sends `{ id, answer }`, which
 * resumes the loop. An empty answer cannot be sent (the route refuses it).
 */
export function WorkflowRunAnswer({ request, onClose }: ModalFormProps<'workflow-run-answer'>) {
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
      title="Answer the workflow run"
      size="md"
      footer={
        <>
          <button
            type="button"
            data-workflow-run-answer-cancel
            onClick={() => onClose(null)}
            style={{ fontSize: 12, padding: '6px 12px', borderRadius: 4, color: 'var(--c-muted)' }}
          >
            Cancel
          </button>
          <button
            type="button"
            data-workflow-run-answer-submit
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
        <span data-workflow-run-answer-reason={reason}>{workflowWaitingReasonLabel(reason)}</span>
      </div>
      <div data-workflow-run-answer-question style={{ fontSize: 13, color: 'var(--c-ink)', marginBottom: 10, whiteSpace: 'pre-wrap' }}>
        {question}
      </div>
      <textarea
        data-workflow-run-answer-field
        value={answer}
        onChange={(e) => setAnswer(e.target.value)}
        rows={4}
        placeholder="Your answer — it resumes the workflow run."
        className="w-full rounded-md px-3 py-2 text-[13px] resize-y"
        style={{ background: 'var(--c-bg)', border: '1px solid var(--c-hair)', color: 'var(--c-ink)' }}
      />
    </Dialog>
  );
}
