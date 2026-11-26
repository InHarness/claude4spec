/**
 * 2.1.103 (M65 L5 `4e4yjrq8` „Wkład w cudze ekrany”) — M65's fragment in
 * `spec-briefs-list`: at a brief, the `Implement` action and the badge of the
 * state of its implementation. Visible only where the project has M65's
 * capability (`code-write`); the host screen decides nothing about it.
 *
 * `Implement` sends `{ brief: { projectId, path } }` to `POST
 * /api/implementations`. A `202` opens the implementation page; a refusal is a
 * toast with the route's own (English) message. While git ignores the
 * implementations directory the action is blocked and names the line to add.
 * The badge shows the state of the brief's implementation and opens its page.
 */
import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { useNavigate } from '@tanstack/react-router';
import { IMPLEMENTATIONS_DIR, implementationStartBody, type ImplementationListRow } from '../../../shared/implementations.js';
import { IMPLEMENTATIONS_LIST_PREFIX, implementationsApi } from '../../lib/implementations-api.js';
import { toast } from '../../ui/events.js';
import { ActionButton } from '../../host-ui-kit/actions/ActionButton.js';
import { IMPLEMENTATION_STATE_COLOR, IMPLEMENTATION_STATE_LABEL } from './implementation-labels.js';
import { startRefusalMessage } from './ImplementationPage.js';

export function BriefImplementAction({
  projectId,
  briefPath,
  implementation,
  dirIgnored,
  unignoreLine,
}: {
  projectId: string;
  briefPath: string;
  /** The brief's implementation (`implementationOfBrief`), or `null`. */
  implementation: ImplementationListRow | null;
  dirIgnored: boolean;
  unignoreLine: string;
}) {
  const navigate = useNavigate();
  const qc = useQueryClient();
  const [starting, setStarting] = useState(false);

  async function implement() {
    setStarting(true);
    try {
      const started = await implementationsApi.start(implementationStartBody({ projectId, path: briefPath }));
      void qc.invalidateQueries({ queryKey: [...IMPLEMENTATIONS_LIST_PREFIX] });
      void navigate({ to: '/implementations/$id', params: { id: started.id } });
    } catch (err) {
      toast.error(startRefusalMessage(err));
    } finally {
      setStarting(false);
    }
  }

  return (
    <span data-brief-implement={briefPath} className="flex items-center gap-2 shrink-0">
      {implementation && (
        <button
          type="button"
          data-brief-implementation-badge={implementation.state}
          title={`Implementation ${implementation.id}: ${implementation.committedUnits}/${implementation.totalUnits} units`}
          onClick={() => void navigate({ to: '/implementations/$id', params: { id: implementation.id } })}
          className="inline-flex items-center rounded-full font-mono font-semibold tracking-wide"
          style={{
            padding: '1px 7px',
            fontSize: 10.5,
            background: 'var(--c-panel)',
            color: IMPLEMENTATION_STATE_COLOR[implementation.state],
            border: '1px solid var(--c-hair)',
          }}
        >
          {IMPLEMENTATION_STATE_LABEL[implementation.state]} {implementation.committedUnits}/{implementation.totalUnits}
        </button>
      )}
      <span data-brief-implement-action>
        <ActionButton
          label={starting ? 'Starting…' : 'Implement'}
          disabled={starting || dirIgnored}
          title={dirIgnored ? `Git ignores ${IMPLEMENTATIONS_DIR}/ — add ${unignoreLine} to .gitignore` : undefined}
          onClick={() => void implement()}
        />
      </span>
    </span>
  );
}
