/**
 * 2.1.103 (M65 — Brief Implementation, L5 `4e4yjrq8`) — the Implementation
 * page (`ui-view` `implementation-page`, url `/implementations/:id`, a project
 * route registered directly; `id` = the file name without `.json`).
 *
 * A fixed layout waves → units → statuses (a plain brief is one wave with one
 * unit). At each unit: its round, its portions, its open findings, its
 * deviations with a link to the patch, and the SHA of its commit. Above the
 * tree: "Resume" for an interrupted implementation, and the decision log.
 *
 * States (the computed `state` of the detail):
 *  - `running` — the loop holds the lock on this tree; the view refreshes the
 *    statuses (the `file:changed` of the implementations root, and an interval while running) and
 *    the start buttons are inactive;
 *  - `waiting` — the reason and the question, and the answer field (window
 *    `implementation-answer`); sending it resumes the loop (`{ id, answer }`);
 *  - `interrupted` — not done, no `waiting`, no loop: "Resume" (`{ id }`);
 *  - `done` — the commit range of the implementation.
 *
 * A refused start is a toast with the route's own (English) message.
 */
import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useNavigate } from '@tanstack/react-router';
import { ArrowLeft, Hammer } from 'lucide-react';
import {
  implementationAnswerBody,
  implementationResumeBody,
  type ImplementationDetail,
  type ImplementationDetailUnit,
  type ImplementationStartRequest,
} from '../../../shared/implementations.js';
import { ApiError } from '../../lib/api-core.js';
import {
  IMPLEMENTATION_DETAIL_PREFIX,
  IMPLEMENTATIONS_LIST_PREFIX,
  IMPLEMENTATIONS_ROOT_ID,
  implementationFilePath,
  implementationQueryKey,
  implementationsApi,
  specPatchUrl,
} from '../../lib/implementations-api.js';
import { openModal, toast } from '../../ui/events.js';
import { Badge } from '../../host-ui-kit/actions/Badge.js';
import { ActionButton } from '../../host-ui-kit/actions/ActionButton.js';
import { EmptyState } from '../../host-ui-kit/list/EmptyState.js';
import { LoadingState } from '../../host-ui-kit/actions/LoadingState.js';
import { ImplementationStateBadge, runningPollInterval } from './ImplementationsList.js';
import { UNIT_STATUS_COLOR, waitingReasonLabel } from './implementation-labels.js';

/** The message a refused start shows in its toast: the route's own words. */
export function startRefusalMessage(err: unknown): string {
  if (err instanceof ApiError) return err.message;
  return err instanceof Error ? err.message : String(err);
}

/** The commit range of a done implementation: from its `baseSha` to the last unit commit. */
export function implementationCommitRange(detail: ImplementationDetail): { from: string; to: string | null } {
  const shas = detail.waves.flatMap((w) => w.units).map((u) => u.commitSha).filter((s): s is string => !!s);
  return { from: detail.baseSha, to: shas[shas.length - 1] ?? null };
}

const short = (sha: string) => sha.slice(0, 7);

export function ImplementationPage({ id }: { id: string }) {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const [sending, setSending] = useState(false);
  const detail = useQuery({
    // 2.1.107: keyed by the implementations root and the file's path in it.
    queryKey: implementationQueryKey(IMPLEMENTATIONS_ROOT_ID, implementationFilePath(id)),
    queryFn: () => implementationsApi.get(id),
    refetchInterval: (query) => runningPollInterval(query.state.data),
    retry: false,
  });

  async function send(body: ImplementationStartRequest) {
    setSending(true);
    try {
      await implementationsApi.start(body);
    } catch (err) {
      toast.error(startRefusalMessage(err));
    } finally {
      setSending(false);
      void qc.invalidateQueries({ queryKey: [...IMPLEMENTATION_DETAIL_PREFIX] });
      void qc.invalidateQueries({ queryKey: [...IMPLEMENTATIONS_LIST_PREFIX] });
    }
  }

  async function answer(d: ImplementationDetail) {
    if (!d.waiting) return;
    const result = await openModal('implementation-answer', {
      id: d.id,
      reason: d.waiting.reason,
      question: d.waiting.question,
    });
    if (result) await send(implementationAnswerBody(d.id, result.answer));
  }

  let body;
  if (detail.isPending) {
    body = (
      <div data-implementation-page-state="loading">
        <LoadingState lines={6} height={14} />
      </div>
    );
  } else if (detail.isError) {
    const notFound = detail.error instanceof ApiError && detail.error.code === 'IMPLEMENTATION_NOT_FOUND';
    body = (
      <div data-implementation-page-state={notFound ? 'not-found' : 'error'}>
        <EmptyState
          title={notFound ? 'No such implementation.' : 'Could not read the implementation.'}
          hint={detail.error instanceof ApiError ? `${detail.error.code}: ${detail.error.message}` : String(detail.error)}
          action={<ActionButton label="Retry" onClick={() => void detail.refetch()} />}
        />
      </div>
    );
  } else {
    const d = detail.data;
    body = (
      <div data-implementation-page-state={d.state}>
        <Controls detail={d} sending={sending} onResume={() => void send(implementationResumeBody(d.id))} onAnswer={() => void answer(d)} />
        <DecisionLog detail={d} />
        <div data-implementation-tree className="mt-6 flex flex-col gap-4">
          {d.waves.length === 0 ? (
            <div data-implementation-no-plan className="text-[13px]" style={{ color: 'var(--c-muted)' }}>
              No plan yet — the planner has not finished.
            </div>
          ) : (
            d.waves.map((w) => (
              <section key={w.id} data-implementation-wave={w.id}>
                <h3 className="text-[13px] font-semibold mb-2" style={{ color: 'var(--c-ink)' }}>
                  <span className="font-mono">{w.id}</span> · {w.title}
                </h3>
                <div className="flex flex-col gap-2">
                  {w.units.map((u) => (
                    <UnitCard key={u.id} unit={u} />
                  ))}
                </div>
              </section>
            ))
          )}
        </div>
      </div>
    );
  }

  return (
    <div className="flex-1 flex flex-col min-h-0 overflow-hidden">
      <div className="flex items-center gap-3 px-8 py-4" style={{ borderBottom: '1px solid var(--c-hair)' }}>
        <ActionButton
          label="Implementations"
          variant="ghost"
          icon={<ArrowLeft size={14} />}
          onClick={() => void navigate({ to: '/implementations' })}
        />
        <Hammer size={18} style={{ color: 'var(--c-accent)' }} />
        <h2 data-implementation-title className="text-[18px] font-semibold tracking-tight font-mono" style={{ color: 'var(--c-ink)' }}>
          {id}
        </h2>
        {detail.data && <ImplementationStateBadge state={detail.data.state} />}
        {detail.data && (
          <span data-implementation-brief className="text-[12px]" style={{ color: 'var(--c-muted)' }}>
            {detail.data.brief.path} · {detail.data.brief.projectId} · {detail.data.brief.fromRelease} →{' '}
            {detail.data.brief.toRelease}
          </span>
        )}
      </div>
      <div className="flex-1 overflow-auto nice-scroll">
        <div className="mx-auto" style={{ maxWidth: 1000, padding: '24px 32px 48px' }}>
          {body}
        </div>
      </div>
    </div>
  );
}

/** Above the tree: the state's own controls. */
function Controls({
  detail,
  sending,
  onResume,
  onAnswer,
}: {
  detail: ImplementationDetail;
  sending: boolean;
  onResume: () => void;
  onAnswer: () => void;
}) {
  switch (detail.state) {
    case 'running':
      return (
        <div data-implementation-running className="flex items-center gap-3 text-[13px]" style={{ color: 'var(--c-muted)' }}>
          <span>The loop is running on this working tree.</span>
          <ActionButton label="Resume" disabled title="The loop is already running." />
        </div>
      );
    case 'interrupted':
      return (
        <div data-implementation-interrupted className="flex items-center gap-3 text-[13px]" style={{ color: 'var(--c-muted)' }}>
          <span>The implementation stopped and no loop is running it.</span>
          <span data-implementation-resume>
            <ActionButton label={sending ? 'Resuming…' : 'Resume'} variant="primary" disabled={sending} onClick={onResume} />
          </span>
        </div>
      );
    case 'waiting': {
      const w = detail.waiting!;
      return (
        <div
          data-implementation-waiting={w.reason}
          className="rounded-md px-4 py-3 text-[13px]"
          style={{ background: 'var(--c-card)', border: '1px solid var(--c-yellow-ink)', color: 'var(--c-ink)' }}
        >
          <div data-implementation-waiting-reason className="font-medium">
            Waiting for you — {waitingReasonLabel(w.reason)}
          </div>
          <div className="mt-1 text-[12px] font-mono" style={{ color: 'var(--c-muted)' }}>
            at {w.at.wave}
            {w.at.unit ? ` / ${w.at.unit}` : ''}
          </div>
          <div data-implementation-waiting-question className="mt-2" style={{ whiteSpace: 'pre-wrap' }}>
            {w.question}
          </div>
          <div className="mt-3" data-implementation-answer>
            <ActionButton label={sending ? 'Sending…' : 'Answer…'} variant="primary" disabled={sending} onClick={onAnswer} />
          </div>
        </div>
      );
    }
    case 'done': {
      const range = implementationCommitRange(detail);
      return (
        <div data-implementation-done className="text-[13px]" style={{ color: 'var(--c-muted)' }}>
          Implementation done. Commits{' '}
          <code data-implementation-commit-range className="font-mono" style={{ color: 'var(--c-ink)' }}>
            {short(range.from)}..{range.to ? short(range.to) : 'HEAD'}
          </code>
        </div>
      );
    }
  }
}

function DecisionLog({ detail }: { detail: ImplementationDetail }) {
  return (
    <section data-implementation-decisions className="mt-5">
      <h3 className="text-[13px] font-semibold mb-2" style={{ color: 'var(--c-ink)' }}>
        Decisions
      </h3>
      {detail.decisions.length === 0 ? (
        <div className="text-[12.5px]" style={{ color: 'var(--c-subtle)' }}>
          No decisions yet.
        </div>
      ) : (
        <ol className="flex flex-col gap-1.5">
          {detail.decisions.map((d, i) => (
            <li key={i} data-implementation-decision={d.reason} className="text-[12.5px]" style={{ color: 'var(--c-ink)' }}>
              <span className="font-mono" style={{ color: 'var(--c-subtle)' }}>
                {d.at.wave}
                {d.at.unit ? `/${d.at.unit}` : ''} · {d.reason}
              </span>{' '}
              {d.question} — <strong>{d.answer}</strong>{' '}
              <span style={{ color: 'var(--c-subtle)' }}>
                ({d.answeredBy}, {d.answeredAt})
              </span>
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}

function UnitCard({ unit }: { unit: ImplementationDetailUnit }) {
  return (
    <div
      data-implementation-unit={unit.id}
      data-status={unit.status}
      className="rounded-md px-4 py-3"
      style={{ background: 'var(--c-card)', border: '1px solid var(--c-hair)' }}
    >
      <div className="flex items-baseline gap-2 flex-wrap">
        <span className="text-[13px] font-mono font-semibold" style={{ color: 'var(--c-ink)' }}>
          {unit.id}
        </span>
        <span className="text-[12.5px]" style={{ color: 'var(--c-muted)' }}>
          {unit.title}
        </span>
        <span data-unit-status={unit.status}>
          <Badge label={unit.status} mono small foreground={UNIT_STATUS_COLOR[unit.status]} />
        </span>
        <span data-unit-round className="text-[11.5px] font-mono" style={{ color: 'var(--c-subtle)' }}>
          round {unit.round}
        </span>
        {unit.commitSha && (
          <code data-unit-commit={unit.commitSha} className="text-[11.5px] font-mono" style={{ color: 'var(--c-ink)' }}>
            {short(unit.commitSha)}
          </code>
        )}
      </div>
      {unit.portions.length > 0 && (
        <ul data-unit-portions className="mt-2 flex flex-col gap-0.5">
          {unit.portions.map((p) => (
            <li key={p.id} data-unit-portion={p.id} data-status={p.status} className="text-[12px]" style={{ color: 'var(--c-muted)' }}>
              <span className="font-mono">{p.id}</span> · {p.status} · {p.scope}
            </li>
          ))}
        </ul>
      )}
      {unit.findings.length > 0 && (
        <ul data-unit-findings className="mt-2 flex flex-col gap-0.5">
          {unit.findings.map((f, i) => (
            <li key={i} data-unit-finding={f.from} className="text-[12px]" style={{ color: 'var(--c-ink)' }}>
              <span className="font-mono" style={{ color: 'var(--c-subtle)' }}>
                {f.from} · {f.file}:{f.line}
              </span>{' '}
              {f.text}
            </li>
          ))}
        </ul>
      )}
      {unit.deviations.length > 0 && (
        <ul data-unit-deviations className="mt-2 flex flex-col gap-0.5">
          {unit.deviations.map((dv) => (
            <li key={dv.patchPath} data-unit-deviation={dv.kind} className="text-[12px]">
              <span className="font-mono" style={{ color: 'var(--c-subtle)' }}>
                {dv.kind}
              </span>{' '}
              <a
                data-unit-deviation-patch={dv.patchPath}
                href={specPatchUrl(dv.projectId, dv.patchPath)}
                target="_blank"
                rel="noopener noreferrer"
                style={{ color: 'var(--c-accent)' }}
              >
                {dv.patchPath}
              </a>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
