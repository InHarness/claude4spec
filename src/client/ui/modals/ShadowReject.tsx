import { Dialog } from '../../host-ui-kit/overlay/Dialog.js';
import type { ModalFormProps } from '../ModalHost.js';

/**
 * 2.1.97 (M56 L5 mom65nly) — the `shadow-reject` window. It lists the id of
 * every shadow in the preview's `rejectSet` (the rejected shadow and the
 * ancestors of its chain that vanish with it), and says that the operation
 * cannot be undone and (2.1.121) that the shadow disappears from the repository. „Reject
 * shadow” answers the window with `true`; the screen sends
 * `POST /api/shadow-reject` with the shadow id, `tipSha` and `rejectSet` of the
 * same preview answer and turns `shadow-rejecting` for the request.
 */
export function ShadowReject({ request, onClose }: ModalFormProps<'shadow-reject'>) {
  const { shadowId, tipSha, rejectSet } = request.props;
  const ancestors = rejectSet.length - 1;

  return (
    <Dialog
      open
      onClose={() => onClose(null)}
      title="Reject shadow"
      size="md"
      footer={
        <>
          <button
            type="button"
            data-shadow-reject-cancel
            onClick={() => onClose(null)}
            style={{ fontSize: 12, padding: '6px 12px', borderRadius: 4, color: 'var(--c-muted)' }}
          >
            Cancel
          </button>
          <button
            type="button"
            data-shadow-reject-submit
            onClick={() => onClose(true)}
            style={{
              fontSize: 12,
              padding: '6px 14px',
              borderRadius: 4,
              fontWeight: 500,
              background: '#dc2626',
              color: '#fff',
            }}
          >
            Reject shadow
          </button>
        </>
      }
    >
      <div style={{ fontSize: 12.5, color: 'var(--c-muted)', marginBottom: 8 }}>
        Rejects the shadow <span className="font-mono">{shadowId}</span> @{' '}
        <span className="font-mono">{tipSha.slice(0, 7)}</span>
        {ancestors > 0
          ? ` together with ${ancestors} ${ancestors === 1 ? 'ancestor' : 'ancestors'} of its chain. These shadows are deleted:`
          : '. This shadow is deleted:'}
      </div>
      <ul data-shadow-reject-set style={{ fontSize: 12, marginBottom: 12, paddingLeft: 16, listStyle: 'disc', color: 'var(--c-ink)' }}>
        {rejectSet.map((s) => (
          <li key={s.id} className="font-mono" data-shadow-reject-id={s.id}>
            {s.id}
          </li>
        ))}
      </ul>
      <div style={{ fontSize: 12.5, color: '#dc2626' }} data-shadow-reject-warning>
        This cannot be undone: the shadow disappears from the repository, and no release is created.
      </div>
    </Dialog>
  );
}
