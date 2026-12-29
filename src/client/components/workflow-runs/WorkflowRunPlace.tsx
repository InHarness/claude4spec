import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Dialog } from '../../host-ui-kit/overlay/Dialog.js';
import type { ModalFormProps } from '../../ui/ModalHost.js';
import { ApiError, PROJECT_ID } from '../../lib/api-core.js';
import { RUNNER_HOSTS_QUERY_KEY, connectedRunnerHosts, runnerHostName, runnerHostsApi } from '../../lib/runner-hosts.js';
import { runsApi } from '../../lib/runs-api.js';
import {
  invalidateWorkflowRunQueries,
  isWorkflowRunningRefusal,
  queuedWorkflowRunStart,
  workflowRunsApi,
} from '../../lib/workflow-runs-api.js';
import { toast } from '../../ui/events.js';
import {
  changedSettings,
  workflowUnavailableReasonText,
  workflowsApi,
  workflowsQueryKey,
  type WorkflowListRowView,
  type WorkflowSettingView,
} from '../../lib/workflows-api.js';
import type { RunStartedResponse } from '../../../shared/runs.js';
import type { WorkflowRunInput, WorkflowRunStartRequest, WorkflowRunStartResponse } from '../../../shared/workflow-runs.js';

/** The value of the `Locally` option; a host option's value is the host record's id. */
export const WORKFLOW_RUN_PLACE_LOCAL = 'local';

/** The workspace route of a new project with the Workflow type preselected (ui-view `create-project-page`). */
export const CREATE_WORKFLOW_PROJECT_HREF = '/create-project?type=workflow';

/** The releases list of a project (ui-view `releases-list`), under that project's prefix. */
export function projectReleasesHref(projectId: string): string {
  return `/p/${encodeURIComponent(projectId)}/releases`;
}

/** Loads another document at `href` (a seam the tests replace). */
export const workflowRunPlaceNavigation = {
  assign(href: string): void {
    window.location.assign(href);
  },
};

/**
 * The settings values as an order carries them: key → value as a string
 * (dto `remote-run-request`, `settings`).
 */
export function settingsAsStrings(values: Readonly<Record<string, unknown>>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(values)) out[k] = String(v);
  return out;
}

/**
 * The order of a Remote Run of a workflow on its input on a chosen host
 * (`POST /api/runs`). 2.1.129 (dto `remote-run-request`, M66 `k4f5501k`): one
 * shape for every workflow — the Workflow project's id, the artifact, the
 * settings values from the window, the host named explicitly, the time limit
 * and `new`; the release's sha is resolved by the order, not by the window.
 */
export async function orderWorkflowInputRun(
  workflowProject: string,
  input: WorkflowRunInput,
  host: string,
  options: { settings?: Record<string, unknown>; timeoutMinutes?: number; new?: boolean } = {},
): Promise<RunStartedResponse> {
  const settings = options.settings && Object.keys(options.settings).length > 0 ? settingsAsStrings(options.settings) : null;
  return runsApi.start({
    workflow: workflowProject,
    artifact: input.path,
    ...(settings ? { settings } : {}),
    host,
    ...(options.timeoutMinutes !== undefined ? { timeoutMinutes: options.timeoutMinutes } : {}),
    ...(options.new ? { new: true } : {}),
  });
}

/**
 * The `Timeout (minutes)` field's text as the order's `timeoutMinutes`: an
 * empty field leaves the host's default (`undefined`); anything that is not a
 * positive number is `null` — the window refuses it before ordering.
 */
export function parseTimeoutMinutes(text: string): number | undefined | null {
  const t = text.trim();
  if (t === '') return undefined;
  const n = Number(t);
  return Number.isFinite(n) && n > 0 ? n : null;
}

/** 2.2.43 (M66 L5 `k4f5501k` „Okna”): the window's action at a `WORKFLOW_RUNNING` refusal of a local start. */
export const QUEUE_RUN_ACTION_LABEL = 'Queue run';

/** 2.2.43 (M66 L5 `k4f5501k` „Okna”): the toast of a local start admitted to the start queue. */
export function runQueuedToastText(ahead: number | null): string {
  return ahead === null ? 'Run queued' : `Run queued (${ahead} ahead)`;
}

/**
 * 2.2.43 (M66 `yevhwzus`, `hh5isgym`): the entries ahead of a start admitted
 * to the queue — from the answer's `deferred.ahead`, else from the run's read
 * (`queuePosition.ahead`), else from its row of the list; `null` when none of
 * them tells.
 */
export async function queuedStartAhead(started: WorkflowRunStartResponse): Promise<number | null> {
  if (typeof started.deferred?.ahead === 'number') return started.deferred.ahead;
  try {
    const ahead = (await workflowRunsApi.get(started.id)).queuePosition?.ahead;
    if (typeof ahead === 'number') return ahead;
  } catch {
    // The list below may still carry the row.
  }
  try {
    const row = ((await workflowRunsApi.list()).data ?? []).find((r) => r.id === started.id);
    if (typeof row?.queuePosition?.ahead === 'number') return row.queuePosition.ahead;
  } catch {
    // No count to show.
  }
  return null;
}

/** The form's starting values: every setting at its `default`. */
function defaultValues(settings: readonly WorkflowSettingView[]): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const s of settings) out[s.key] = s.default;
  return out;
}

/** A value of the form that does not fit its declaration, in English; `null` when it fits. */
function settingProblem(s: WorkflowSettingView, v: unknown): string | null {
  if (s.type !== 'integer') return null;
  if (typeof v !== 'number' || !Number.isInteger(v)) return `${s.key} must be a whole number.`;
  if (s.minimum !== undefined && v < s.minimum) return `${s.key} must be at least ${s.minimum}.`;
  if (s.maximum !== undefined && v > s.maximum) return `${s.key} must be at most ${s.maximum}.`;
  return null;
}

/**
 * 2.1.113, 2.1.129 (M66 L5 `k4f5501k` „Okna”) — the `workflow-run-place`
 * window: the choice of the workflow, its settings and the place where its run
 * starts. Payload `{ input }`, `input.kind` being the artifact kind key
 * (`briefs`, `plans`); opened by `Run workflow…` at the screen of an artifact.
 *
 * - The workflows of `GET /api/workflows?kind=<input.kind>` (`['workflows',
 *   projectId, kind]`, read at every opening), each with its Workflow project's
 *   name and its `description` sentence. An unavailable one is greyed with its
 *   reason in English; `WORKFLOW_NOT_RELEASED` carries `Open releases` → the Workflow
 *   project's releases list. An empty list is an empty state with `Create
 *   Workflow project` → `/create-project?type=workflow`.
 * - Choosing an available workflow shows its settings form, filled with the
 *   `default` values: `boolean` a switch, `integer` a number field with
 *   `minimum`/`maximum`, `string` with `enum` a select, anything else a text
 *   field. Only values that differ from `default` go to the start.
 * - `Locally` stands first and is selected; confirming it starts the run
 *   through `POST /api/workflow-runs` with `{ workflowProject, input, settings,
 *   draft, new }` and closes with `{ place: 'local', started }` — the opener
 *   opens the workflow thread `started.threadId` in the agent panel.
 * - The other options are the workspace's runner hosts whose status is
 *   `connected`, named by `label`, else `binding.hostName`.
 * - Confirming a host orders a Remote Run through `POST /api/runs` (one order
 *   shape, {@link orderWorkflowInputRun}) and closes with `{ place: 'run', run }`.
 * - `Draft`, off by default, is active only with `Locally`.
 * - `Timeout (minutes)` is active only with a host; empty, the host's default.
 * - `New run`, unchecked by default, goes as `new` to the local start and the order.
 * - A refused start or order shows the route's `message` in the window, which stays open.
 * - 2.2.43: a `WORKFLOW_RUNNING` refusal of a local start (also with `Draft`)
 *   adds „Queue run”, which repeats the same start with `queue: true`. Admitted
 *   to the start queue (`deferred`), the window closes with the toast „Run
 *   queued ({ahead} ahead)” and a start without `threadId`, so the opener opens
 *   no workflow thread; a queued start that ran at once (`threadId`) closes as
 *   before. The prefixes of a run action are invalidated right after the answer.
 */
export function WorkflowRunPlace({ request, onClose }: ModalFormProps<'workflow-run-place'>) {
  const { input } = request.props;
  const [chosen, setChosen] = useState<string | null>(null);
  const [values, setValues] = useState<Record<string, unknown>>({});
  const [place, setPlace] = useState<string>(WORKFLOW_RUN_PLACE_LOCAL);
  const [draft, setDraft] = useState(false);
  const [timeoutText, setTimeoutText] = useState('');
  const [newRun, setNewRun] = useState(false);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  /** The local start refused with `WORKFLOW_RUNNING` — what „Queue run” repeats with `queue: true`. */
  const [queueable, setQueueable] = useState<WorkflowRunStartRequest | null>(null);
  const qc = useQueryClient();

  const workflowsQuery = useQuery({
    queryKey: workflowsQueryKey(PROJECT_ID, input.kind),
    queryFn: () => workflowsApi.list(input.kind),
    refetchOnMount: 'always',
    gcTime: 0,
    staleTime: 0,
    retry: false,
  });
  const workflows = workflowsQuery.data ?? [];

  const hostsQuery = useQuery({
    queryKey: RUNNER_HOSTS_QUERY_KEY,
    queryFn: () => runnerHostsApi.list(),
    refetchOnMount: 'always',
    retry: false,
  });
  const hosts = connectedRunnerHosts(hostsQuery.data);
  const local = place === WORKFLOW_RUN_PLACE_LOCAL;

  const selected: WorkflowListRowView | null =
    workflows.find((w) => w.workflowProject === chosen && w.available) ?? null;

  function choose(w: WorkflowListRowView) {
    if (!w.available || sending) return;
    setChosen(w.workflowProject);
    setValues(defaultValues(w.settings));
    setError(null);
  }

  async function submit() {
    if (sending || !selected) return;
    for (const s of selected.settings) {
      const problem = settingProblem(s, values[s.key]);
      if (problem) {
        setError(problem);
        return;
      }
    }
    const settings = changedSettings(selected.settings, values);
    if (local) {
      setSending(true);
      setError(null);
      setQueueable(null);
      const body: WorkflowRunStartRequest = {
        workflowProject: selected.workflowProject,
        input,
        ...(Object.keys(settings).length > 0 ? { settings } : {}),
        ...(draft ? { draft: true } : {}),
        ...(newRun ? { new: true } : {}),
      };
      try {
        const started: WorkflowRunStartResponse = await workflowRunsApi.start(body);
        onClose({ place: 'local', started });
      } catch (err) {
        setError(err instanceof ApiError ? err.message : err instanceof Error ? err.message : String(err));
        if (isWorkflowRunningRefusal(err)) setQueueable(body);
        setSending(false);
      }
      return;
    }
    const timeoutMinutes = parseTimeoutMinutes(timeoutText);
    if (timeoutMinutes === null) {
      setError('Timeout (minutes) must be a positive number, or empty for the host\'s default.');
      return;
    }
    setSending(true);
    setError(null);
    try {
      const run = await orderWorkflowInputRun(selected.workflowProject, input, place, { settings, timeoutMinutes, new: newRun });
      onClose({ place: 'run', run });
    } catch (err) {
      setError(err instanceof ApiError ? err.message : err instanceof Error ? err.message : String(err));
      setSending(false);
    }
  }

  /** „Queue run”: the refused start again with `queue: true`. */
  async function queueRun() {
    if (sending || !queueable) return;
    setSending(true);
    setError(null);
    try {
      const started = await workflowRunsApi.start(queuedWorkflowRunStart(queueable));
      invalidateWorkflowRunQueries(qc);
      if (started.deferred || !started.threadId) {
        toast.success(runQueuedToastText(await queuedStartAhead(started)));
        // The run has no workflow thread to open yet: the opener opens none.
        const { threadId: _threadId, ...queued } = started;
        onClose({ place: 'local', started: queued });
        return;
      }
      onClose({ place: 'local', started });
    } catch (err) {
      invalidateWorkflowRunQueries(qc);
      setError(err instanceof ApiError ? err.message : err instanceof Error ? err.message : String(err));
      if (!isWorkflowRunningRefusal(err)) setQueueable(null);
      setSending(false);
    }
  }

  const option = (value: string, label: string, hint?: string) => (
    <label
      key={value}
      data-workflow-run-place-option={value}
      className="flex items-center gap-2 py-1.5 cursor-pointer"
      style={{ fontSize: 13, color: 'var(--c-ink)' }}
    >
      <input
        type="radio"
        name="workflow-run-place"
        value={value}
        checked={place === value}
        disabled={sending}
        onChange={() => {
          setPlace(value);
          if (value !== WORKFLOW_RUN_PLACE_LOCAL) setDraft(false);
          setError(null);
        }}
      />
      <span>{label}</span>
      {hint && (
        <span className="font-mono" style={{ fontSize: 11, color: 'var(--c-subtle)' }}>
          {hint}
        </span>
      )}
    </label>
  );

  let workflowList;
  if (workflowsQuery.isPending) {
    workflowList = (
      <div data-workflow-run-place-workflows="loading" style={{ fontSize: 12.5, color: 'var(--c-subtle)' }}>
        Loading workflows…
      </div>
    );
  } else if (workflowsQuery.isError) {
    const e = workflowsQuery.error;
    workflowList = (
      <div data-workflow-run-place-workflows="error" role="alert" style={{ fontSize: 12.5, color: 'var(--c-red, #c45a3b)' }}>
        {e instanceof ApiError ? e.message : e instanceof Error ? e.message : String(e)}
      </div>
    );
  } else if (workflows.length === 0) {
    workflowList = (
      <div
        data-workflow-run-place-workflows="empty"
        className="rounded-md px-3 py-3 flex items-center gap-3"
        style={{ fontSize: 12.5, color: 'var(--c-muted)', border: '1px dashed var(--c-hair-strong, var(--c-hair))' }}
      >
        <span className="flex-1">No workflow takes {input.kind} as its input yet.</span>
        <button
          type="button"
          data-workflow-run-place-create-workflow
          onClick={() => workflowRunPlaceNavigation.assign(CREATE_WORKFLOW_PROJECT_HREF)}
          style={{ fontSize: 12, padding: '4px 10px', borderRadius: 4, background: 'var(--c-accent)', color: '#fff' }}
        >
          Create Workflow project
        </button>
      </div>
    );
  } else {
    workflowList = (
      <div data-workflow-run-place-workflows="list" role="radiogroup" className="flex flex-col gap-1">
        {workflows.map((w) => (
          <div
            key={w.workflowProject}
            data-workflow-run-place-workflow={w.workflowProject}
            data-available={w.available ? 'true' : 'false'}
            className="rounded-md px-3 py-2"
            style={{
              border: `1px solid ${chosen === w.workflowProject && w.available ? 'var(--c-accent)' : 'var(--c-hair)'}`,
              opacity: w.available ? 1 : 0.55,
            }}
          >
            <label className="flex items-start gap-2" style={{ cursor: w.available ? 'pointer' : 'default' }}>
              <input
                type="radio"
                name="workflow-run-place-workflow"
                value={w.workflowProject}
                checked={chosen === w.workflowProject && w.available}
                disabled={!w.available || sending}
                onChange={() => choose(w)}
                style={{ marginTop: 3 }}
              />
              <span className="flex flex-col">
                <span style={{ fontSize: 13, fontWeight: 600, color: 'var(--c-ink)' }}>{w.name}</span>
                {w.description && <span style={{ fontSize: 12, color: 'var(--c-muted)' }}>{w.description}</span>}
                {!w.available && (
                  <span data-workflow-run-place-reason={w.reason?.code ?? ''} style={{ fontSize: 11.5, color: 'var(--c-subtle)' }}>
                    {workflowUnavailableReasonText(w.reason)}
                  </span>
                )}
              </span>
            </label>
            {!w.available && w.reason?.code === 'WORKFLOW_NOT_RELEASED' && (
              <button
                type="button"
                data-workflow-run-place-open-releases={w.workflowProject}
                onClick={() => workflowRunPlaceNavigation.assign(projectReleasesHref(w.workflowProject))}
                className="mt-1"
                style={{ fontSize: 11.5, color: 'var(--c-accent)', opacity: 1 }}
              >
                Open releases
              </button>
            )}
          </div>
        ))}
      </div>
    );
  }

  return (
    <Dialog
      open
      onClose={() => onClose(null)}
      title="Run workflow"
      size="md"
      footer={
        <>
          <button
            type="button"
            data-workflow-run-place-cancel
            onClick={() => onClose(null)}
            style={{ fontSize: 12, padding: '6px 12px', borderRadius: 4, color: 'var(--c-muted)' }}
          >
            Cancel
          </button>
          <button
            type="button"
            data-workflow-run-place-submit
            disabled={sending || !selected}
            onClick={() => void submit()}
            style={{
              fontSize: 12,
              padding: '6px 14px',
              borderRadius: 4,
              fontWeight: 500,
              background: 'var(--c-accent)',
              color: '#fff',
              opacity: sending || !selected ? 0.4 : 1,
            }}
          >
            {sending ? (local ? 'Starting…' : 'Ordering…') : 'Start'}
          </button>
        </>
      }
    >
      <div style={{ fontSize: 12.5, color: 'var(--c-muted)', marginBottom: 8 }}>
        Which workflow should run on{' '}
        <span className="font-mono">
          {input.kind} {input.path}
        </span>
        ?
      </div>
      {workflowList}
      {selected && selected.settings.length > 0 && (
        <div data-workflow-run-place-settings className="mt-3 flex flex-col gap-2" style={{ fontSize: 13, color: 'var(--c-ink)' }}>
          {selected.settings.map((s) => (
            <SettingField
              key={s.key}
              setting={s}
              value={values[s.key]}
              disabled={sending}
              onChange={(v) => {
                setValues((prev) => ({ ...prev, [s.key]: v }));
                setError(null);
              }}
            />
          ))}
        </div>
      )}
      <div className="mt-3" style={{ fontSize: 12.5, color: 'var(--c-muted)' }}>
        Where should it run?
      </div>
      <div data-workflow-run-place-options role="radiogroup">
        {option(WORKFLOW_RUN_PLACE_LOCAL, 'Locally', 'on this machine')}
        {hosts.map((h) => option(h.id, runnerHostName(h), 'Run on a runner host'))}
      </div>
      <div className="mt-3 flex flex-col gap-2" style={{ fontSize: 13, color: 'var(--c-ink)' }}>
        <label className="flex items-center gap-2 cursor-pointer" style={{ opacity: local ? 1 : 0.5 }}>
          <input
            type="checkbox"
            data-workflow-run-place-draft
            checked={draft}
            disabled={sending || !local}
            onChange={(e) => setDraft(e.target.checked)}
          />
          <span>Draft</span>
          <span className="font-mono" style={{ fontSize: 11, color: 'var(--c-subtle)' }}>
            run the description from the Workflow project's working tree
          </span>
        </label>
        <label className="flex items-center gap-2" style={{ opacity: local ? 0.5 : 1 }}>
          <span>Timeout (minutes)</span>
          <input
            type="number"
            min={1}
            data-workflow-run-place-timeout
            value={timeoutText}
            placeholder="host default"
            disabled={sending || local}
            onChange={(e) => {
              setTimeoutText(e.target.value);
              setError(null);
            }}
            className="rounded px-2 py-1 font-mono"
            style={{ width: 120, fontSize: 12, border: '1px solid var(--c-hair)' }}
          />
        </label>
        <label className="flex items-center gap-2 cursor-pointer">
          <input
            type="checkbox"
            data-workflow-run-place-new
            checked={newRun}
            disabled={sending}
            onChange={(e) => setNewRun(e.target.checked)}
          />
          <span>New run</span>
          <span className="font-mono" style={{ fontSize: 11, color: 'var(--c-subtle)' }}>
            start a new run of this input instead of resuming one
          </span>
        </label>
      </div>
      {error && (
        <div
          data-workflow-run-place-error
          role="alert"
          className="mt-2 rounded-md px-3 py-2"
          style={{ fontSize: 12.5, color: 'var(--c-red, #c45a3b)', border: '1px solid var(--c-hair)', whiteSpace: 'pre-wrap' }}
        >
          {error}
        </div>
      )}
      {error && queueable && (
        <div className="mt-2 flex justify-end">
          <button
            type="button"
            data-workflow-run-place-queue-run
            disabled={sending}
            onClick={() => void queueRun()}
            style={{
              fontSize: 12,
              padding: '4px 10px',
              borderRadius: 4,
              background: 'var(--c-accent)',
              color: '#fff',
              opacity: sending ? 0.4 : 1,
            }}
          >
            {QUEUE_RUN_ACTION_LABEL}
          </button>
        </div>
      )}
    </Dialog>
  );
}

/** One field of the settings form, by the declaration's type. */
function SettingField({
  setting,
  value,
  disabled,
  onChange,
}: {
  setting: WorkflowSettingView;
  value: unknown;
  disabled: boolean;
  onChange: (v: unknown) => void;
}) {
  const title = setting.description ?? undefined;
  if (setting.type === 'boolean') {
    return (
      <label data-workflow-run-place-setting={setting.key} className="flex items-center gap-2 cursor-pointer" title={title}>
        <input type="checkbox" role="switch" checked={value === true} disabled={disabled} onChange={(e) => onChange(e.target.checked)} />
        <span className="font-mono">{setting.key}</span>
        {setting.description && <span style={{ fontSize: 11, color: 'var(--c-subtle)' }}>{setting.description}</span>}
      </label>
    );
  }
  const field = { width: 200, fontSize: 12, border: '1px solid var(--c-hair)' };
  let control;
  if (setting.type === 'integer') {
    control = (
      <input
        type="number"
        step={1}
        min={setting.minimum}
        max={setting.maximum}
        value={typeof value === 'number' ? String(value) : ''}
        disabled={disabled}
        onChange={(e) => onChange(e.target.value.trim() === '' ? undefined : Number(e.target.value))}
        className="rounded px-2 py-1 font-mono"
        style={field}
      />
    );
  } else if (setting.type === 'string' && setting.enum && setting.enum.length > 0) {
    control = (
      <select
        value={typeof value === 'string' ? value : ''}
        disabled={disabled}
        onChange={(e) => onChange(e.target.value)}
        className="rounded px-2 py-1 font-mono"
        style={field}
      >
        {setting.enum.map((o) => (
          <option key={o} value={o}>
            {o}
          </option>
        ))}
      </select>
    );
  } else {
    control = (
      <input
        type="text"
        value={value === undefined || value === null ? '' : String(value)}
        disabled={disabled}
        onChange={(e) => onChange(e.target.value)}
        className="rounded px-2 py-1 font-mono"
        style={field}
      />
    );
  }
  return (
    <label data-workflow-run-place-setting={setting.key} className="flex items-center gap-2" title={title}>
      <span className="font-mono">{setting.key}</span>
      {control}
      {setting.description && <span style={{ fontSize: 11, color: 'var(--c-subtle)' }}>{setting.description}</span>}
    </label>
  );
}
