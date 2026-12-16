import type { DtoCreateInput, EndpointCreateInput, EntityType, HttpMethod } from '../../shared/entities.js';
import type { GitErrorRecovery } from '../../shared/git.js';
import type { RunnerHostResponse } from '../../shared/runner-hosts.js';
import type { RunCancelResponse, RunStartedResponse } from '../../shared/runs.js';
import type { WorkflowRunInput, WorkflowRunStartResponse } from '../../shared/workflow-runs.js';
import type { PageRefSyntax } from '../tiptap/extensions/PageRefNode.js';

// ---------- Toasts ----------

/**
 * 0.2.110 M50: the toast's severity is its `variant` (a toast has no `kind` —
 * `kind` names a window in the registry). `info` stays renderable for the host's
 * own `toast.info()`.
 */
export type ToastVariant = 'success' | 'error' | 'warning' | 'info';
/** @deprecated 0.2.110 — renamed to `ToastVariant`. */
export type ToastKind = ToastVariant;

export interface ToastAction {
  label: string;
  onClick: () => void;
}

export interface ToastOptions {
  action?: ToastAction;
  durationMs?: number;
}

export interface ToastRequest extends ToastOptions {
  variant: ToastVariant;
  message: string;
}

const TOAST_EVENT = 'c4s:toast';

/**
 * 2.1.20 (M50 `l5pregst`) — the second argument is `action?` as the facade
 * names it (`toast.success(msg, action?)`), or the options object carrying that
 * action beside a per-call `durationMs`. An action is told apart by its
 * `onClick`.
 */
export type ToastArg = ToastAction | ToastOptions;

function toastOptions(arg: ToastArg | undefined): ToastOptions | undefined {
  if (!arg) return undefined;
  if (typeof (arg as ToastAction).onClick === 'function') return { action: arg as ToastAction };
  return arg as ToastOptions;
}

function fireToast(variant: ToastVariant, message: string, arg?: ToastArg): void {
  const options = toastOptions(arg);
  const detail: ToastRequest = { variant, message, ...options };
  window.dispatchEvent(new CustomEvent<ToastRequest>(TOAST_EVENT, { detail }));
}

/**
 * The shell's toast facade over the host toast bus (`c4s:toast`, listened to
 * by `<ToastHost/>`). 2.1.20 (M50 `tbeatf5z`): the same object is exposed to
 * plugins on the browser leg of `@c4s/plugin-runtime` — `success`, `error` and
 * `warning` are its plugin contract; `info` stays host-only.
 */
export const toast = {
  success: (message: string, action?: ToastArg) => fireToast('success', message, action),
  error: (message: string, action?: ToastArg) => fireToast('error', message, action),
  warning: (message: string, action?: ToastArg) => fireToast('warning', message, action),
  info: (message: string, action?: ToastArg) => fireToast('info', message, action),
};

// ---------- Confirm modal ----------

export interface ConfirmInput {
  title: string;
  body: string;
  confirmLabel?: string;
  cancelLabel?: string;
  danger?: boolean;
  /**
   * Type-to-confirm: when set, the modal renders a text input and keeps the
   * confirm button disabled until the user types this string exactly.
   */
  requireText?: string;
  /**
   * 0.2.113: runs on [Confirm] while the dialog stays open. Resolving `false`
   * keeps it open (the action was refused — e.g. `409 PROJECT_BUSY`, reported by
   * the callback itself); `true` closes it and settles the confirm as confirmed.
   */
  action?: () => Promise<boolean>;
}

/**
 * 0.2.110 M50 — every destructive confirm is a named window. Host kinds are
 * listed; a plugin passes its own `<type>-delete` / `dto-example-delete` etc.
 *
 * 2.1.65 (M13 `m13ui000`, `z5jthgfh`): the host has NO window of its own for
 * confirming an entity delete — `entity-delete` is gone from the host kinds.
 * The delete confirm of an entity (`<type>-delete`) belongs to its plugin, which
 * opens it through the runtime facade `confirmDestructive`.
 */
export type ConfirmKind =
  | 'thread-delete'
  | 'page-overwrite'
  | 'brief-reload'
  | 'release-restore'
  | 'project-detach'
  | 'project-purge'
  | 'account-logout'
  | 'agent-credential-remove'
  // 2.1.62 (M54 L5 `wzku2ck1`): payload `{ id }` — the record the action removes.
  | 'runner-host-remove'
  | (string & {});

export interface ConfirmRequest extends ConfirmInput {
  kind: ConfirmKind;
  danger: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}

const CONFIRM_EVENT = 'c4s:confirm-open';

export function confirmDestructive(kind: ConfirmKind, input: ConfirmInput): Promise<boolean> {
  return new Promise((resolve) => {
    const detail: ConfirmRequest = {
      ...input,
      kind,
      danger: input.danger ?? true,
      onConfirm: () => resolve(true),
      onCancel: () => resolve(false),
    };
    window.dispatchEvent(new CustomEvent<ConfirmRequest>(CONFIRM_EVENT, { detail }));
  });
}

// ---------- Git error recovery ----------

/**
 * 0.1.124: a `gitSync.status === 'error'` result opens a persistent recovery
 * window with a "Fix it with Agent" action instead of a fire-and-forget toast.
 * 0.2.110: that window is the `git-sync-recover` modal kind.
 */
export function showGitErrorModal(recovery: GitErrorRecovery): void {
  void openModal('git-sync-recover', { recovery });
}

/**
 * 2.1.14 (M28 rhj0h9rl / fxcropku, M17 hybasevj / mbjdcls0): the one reaction
 * of the release pages to the `gitSync` field of `createRelease` (2.1.125:
 * `updateRelease` carries no git result — there is no pull), and (2.1.55) to the `gitPush` field
 * of `createRelease` — the push that follows the release commit — and
 * (2.1.91, M28 rhj0h9rl, M56 mom65nly) to both fields of a shadow acceptance
 * (`POST /api/shadow-accept`) on the Shadows tab of the releases screen.
 * Only `status: 'error'` gives a signal — it opens the `git-sync-recover`
 * window. Every other result (`committed`, `nothing-to-commit`, `pushed`,
 * `nothing-to-push`, `skipped`, and (2.1.158, M28 u5vl07ch) `no-upstream`,
 * which the push returns silently) and `null` give NO signal in the UI:
 * no toast, no window.
 */
export function surfaceGitSync(
  gitSync: { status: string; recovery?: GitErrorRecovery } | null | undefined,
): void {
  if (gitSync?.status === 'error' && gitSync.recovery) showGitErrorModal(gitSync.recovery);
}

// ---------- Popovers ----------

export type PopoverPosition = { x: number; y: number };

export interface MentionResult {
  type: EntityType;
  slug: string;
}
export interface ElementResult {
  type: EntityType;
  slug: string;
}
export interface ListResult {
  type: EntityType;
  slugs: string[];
}
export interface TaggedResult {
  type: EntityType;
  tags: string[];
  filter: 'and' | 'or';
}
export interface TaggedMixedResult {
  tags: string[];
  filter: 'and' | 'or';
}
export interface NewPageResult {
  path: string;
}
/** An XML tag's attributes as the `xml-tag` popover reads and writes them; absent = `null`. */
export type XmlTagAttrs = Record<string, string | null>;

/** A window with no props of its own (the position is not a prop). */
export type NoProps = Record<never, never>;

export type PopoverMap = {
  'new-page': { props: NoProps; result: NewPageResult };
  mention: { props: NoProps; result: MentionResult };
  element: { props: NoProps; result: ElementResult };
  list: { props: NoProps; result: ListResult };
  tagged: { props: NoProps; result: TaggedResult };
  'tagged-mixed': { props: NoProps; result: TaggedMixedResult };
  'page-ref': {
    /**
     * `rootId` — 2.1.8: the root of the document the chip lives in (null outside
     * a page: a plan, a brief). It is the first step of the suggestions'
     * precedence, as it is of the chip's own resolution.
     */
    props: {
      syntax: PageRefSyntax;
      path: string;
      anchor?: string;
      label?: string;
      rootId?: string | null;
      onRemove: () => void;
    };
    result: { syntax: PageRefSyntax; path: string; anchor: string; label: string };
  };
  'page-ref-broken': {
    props: { rootId: string; candidatePath: string | null };
    result: { action: 'fix' } | { action: 'created'; path: string };
  };
  /**
   * 2.1.2 (M51/M20) — the ONE popover convention for every XML tag: create and
   * edit. The module owning the tag contributes only its fields
   * (`client/xml-markup/popover-fields.ts`), keyed by tag name — it replaces the
   * per-module `edit-chip`, `section`, `todo-create` and `todo-edit` kinds.
   */
  'xml-tag': {
    props: { name: string; mode: 'create' | 'edit'; attrs: XmlTagAttrs; onRemove?: () => void };
    result: XmlTagAttrs;
  };
};

export type PopoverKind = keyof PopoverMap;
export type PopoverProps<K extends PopoverKind> = PopoverMap[K]['props'];
export type PopoverResult<K extends PopoverKind> = PopoverMap[K]['result'];

export interface PopoverRequest<K extends PopoverKind = PopoverKind> {
  kind: K;
  x: number;
  y: number;
  props: PopoverProps<K>;
  onSubmit: (result: PopoverResult<K>) => void;
  onCancel: () => void;
}

const POPOVER_EVENT = 'c4s:popover-open';

/** 0.2.110 M50: `openPopover(kind, { x, y, ...props })` — position and props in one object. */
export function openPopover<K extends PopoverKind>(
  kind: K,
  input: PopoverPosition & PopoverProps<K>,
): Promise<PopoverResult<K> | null> {
  return new Promise((resolve) => {
    const { x, y, ...props } = input;
    const detail: PopoverRequest<K> = {
      kind,
      x,
      y,
      props: props as unknown as PopoverProps<K>,
      onSubmit: (result) => resolve(result),
      onCancel: () => resolve(null),
    };
    window.dispatchEvent(new CustomEvent<PopoverRequest<K>>(POPOVER_EVENT, { detail }));
  });
}

// ---------- Modals ----------

/** One tool call in the `tool-json-view` window (a batch shows several). */
export interface ToolJsonItem {
  toolName: string;
  input: unknown;
  result: unknown;
  isError: boolean;
}

/**
 * 0.2.110 M50 — the non-destructive `Dialog` window. Each `kind` names one
 * window; its props and result are declared here. `<ModalHost/>` renders the
 * host kinds from `ui/modals/registry.tsx`; a `<type>-expand` kind resolves to
 * that entity type's own `renderOverlay` slot, so the host names no type.
 */
export type ModalMap = {
  'tool-json-view': { props: { title: string; items: ToolJsonItem[] }; result: void };
  'git-sync-recover': { props: { recovery: GitErrorRecovery }; result: void };
  /**
   * 2.1.47 (M17 L5 m17ui001) — the shadow acceptance window. 2.1.121 (M56
   * mom65nly): opened by Accept on `/workspace/shadows`. Payload: `repoRoot`,
   * the shadow id plus `tipSha`, `headSha`, `commits` and `releaseProjects` of
   * the current preview answer. Result: the release name and description —
   * shared by every release of the acceptance — the user confirmed with
   * „Accept & release”; the screen sends the request itself (and is
   * `shadow-accepting` meanwhile).
   */
  'shadow-accept': {
    props: {
      repoRoot: string;
      shadowId: string;
      tipSha: string;
      headSha: string;
      commits: Array<{ sha: string; subject: string; body: string }>;
      releaseProjects: Array<{ projectId: string; projectName: string; noContentChanges?: boolean }>;
    };
    result: { name: string; description: string };
  };
  /**
   * 2.1.97 (M56 L5 mom65nly) — the shadow rejection window. 2.1.121: opened by
   * Reject on `/workspace/shadows`. Payload: `repoRoot`, the shadow id,
   * `tipSha` and `rejectSet` of the current preview answer. Result: `true` when the user
   * confirmed with „Reject shadow”; the screen sends the request itself (and
   * is `shadow-rejecting` meanwhile).
   */
  'shadow-reject': {
    props: {
      repoRoot: string;
      shadowId: string;
      tipSha: string;
      rejectSet: Array<{ id: string; tipSha: string }>;
    };
    result: true;
  };
  /**
   * 2.1.113 (M66 L5 `k4f5501k` „Okna”) — where a workflow run starts, opened by
   * a workflow module's action at the screen of its input (M63 `Apply plan`;
   * 2.1.115: M65 `Implement` at a brief, workflow `brief-implementation`)
   * when the workspace has a runner host whose status is `connected`. Payload
   * `{ workflow, input }`. The result is `Locally` (the action then starts the
   * run itself through `POST /api/workflow-runs`) or the Run the window already
   * ordered on the chosen host (`POST /api/runs`). 2.1.116: `new` is the
   * window's `New run` option, which the action passes to the local start.
   *
   * 2.1.129 (M66 `k4f5501k`): opened by `Run workflow…` at the screen of an
   * artifact with `{ input }`, `input.kind` being the artifact kind key; the
   * window lists the workflows of that kind, takes the settings and starts the
   * run itself — locally (`POST /api/workflow-runs`, the result carrying the
   * start's answer with `threadId`) or as a Remote Run (`POST /api/runs`).
   */
  'workflow-run-place': {
    props: { input: WorkflowRunInput };
    result: { place: 'local'; started: WorkflowRunStartResponse } | { place: 'run'; run: RunStartedResponse };
  };
  /**
   * 2.1.124 (M55, ui-view `workspace-runs`) — the Remote Run cancel window,
   * opened by Cancel on a row of `/workspace/runs` in `queued`, `preparing` or
   * `running`. Payload `{ runId, state, hostLabel }`. „Cancel run” sends
   * `POST /api/workspace/runs/:runId/cancel` itself; the result is the route's
   * answer, `null` when the user kept the run or the route refused.
   */
  'remote-run-cancel': {
    props: { runId: string; state: string; hostLabel: string };
    result: RunCancelResponse;
  };
  /**
   * 2.1.149 (M55 L5 `odxso9ah` „Okna”) — the continuation window of an
   * interrupted Remote Run, opened by Continue on a row of `/workspace/runs` or
   * on the page `/workspace/runs/:runId`. Payload `{ runId, stopSignal,
   * hostLabel, timeoutMinutes }`, `timeoutMinutes` being the parent's limit
   * (`deadline − startedAt` in whole minutes), absent when either is missing.
   * 2.1.193: also opened by „Answer…” on a Remote Run whose workflow run waits
   * on a question (`runState = waiting`, `summary` carrying the question). The
   * payload carries the row's `projectId` and the parent's host (its runner
   * `hostId` and label); the field „Host” preselects it. „Continue run” („Send
   * answer”) sends `POST /api/projects/:projectId/runs` with `fromRunId` itself;
   * the result is the route's answer (the child), `null` when the user closed it.
   */
  'remote-run-continue': {
    props: {
      runId: string;
      projectId: string;
      runState: 'interrupted' | 'waiting';
      summary?: string;
      stopSignal?: 'deadline' | 'cancel';
      parentHostId: string;
      parentHostLabel: string;
      timeoutMinutes?: number;
    };
    result: RunStartedResponse;
  };
  /**
   * 2.1.62 (M54 L5 `wzku2ck1`) — the runner-host windows of the `#runner-hosts`
   * card. Each sends its own request (payload `create-runner-host-request` /
   * `update-runner-host-request`) so a refusal stays under its field; the
   * result is the saved record, plus — for an edit — whether a new token went out.
   */
  'runner-host-create': { props: NoProps; result: RunnerHostResponse };
  'runner-host-edit': {
    props: { host: RunnerHostResponse };
    result: { host: RunnerHostResponse; tokenChanged: boolean };
  };
  'page-resolve': {
    props: { rootId: string; path: string; currentHash?: string; currentContent?: string };
    result: 'reload' | 'keep';
  };
  'page-reload': { props: { rootId: string; path: string }; result: 'reload' | 'keep' };
  'onboarding-skip': { props: NoProps; result: true };
  /**
   * M33 `m33trst0` — opened with `dismissible: false`: only its two buttons
   * close it, and the result is the branch the user picked (trust and load /
   * stay on the base pool), never an unanswered close.
   */
  'project-plugins-trust': {
    props: { packages: Array<{ package: string; origin?: string; layer?: string }> };
    result: { trust: boolean };
  };
  /** `<type>-expand` for hidden entity types (diagram, spreadsheet, code-snippet…). */
  [expand: `${string}-expand`]: {
    /** Extra props (e.g. an `entity` the opener already holds) pass through to the overlay. */
    props: { slug: string; caption?: string; [extra: string]: unknown };
    result: void;
  };
};

export type ModalKind = keyof ModalMap & string;
export type ModalProps<K extends ModalKind> = ModalMap[K]['props'];
export type ModalResult<K extends ModalKind> = ModalMap[K]['result'];

export interface ModalRequest<K extends ModalKind = ModalKind> {
  kind: K;
  props: ModalProps<K>;
  /** `false` = trust-gate style: Esc / click-outside / ✕ do not close it. */
  dismissible?: boolean;
  onSubmit: (result: ModalResult<K>) => void;
  onCancel: () => void;
}

const MODAL_EVENT = 'c4s:modal-open';

export function openModal<K extends ModalKind>(
  kind: K,
  props: ModalProps<K>,
  options?: { dismissible?: boolean },
): Promise<ModalResult<K> | null> {
  return new Promise((resolve) => {
    const detail: ModalRequest<K> = {
      kind,
      props,
      ...(options?.dismissible === false ? { dismissible: false } : {}),
      onSubmit: (result) => resolve(result),
      onCancel: () => resolve(null),
    };
    window.dispatchEvent(new CustomEvent<ModalRequest<K>>(MODAL_EVENT, { detail }));
  });
}

// ---------- Entity expand (hidden types) ----------

/**
 * The click target of a hidden entity's chip or card.
 *
 * A hidden type (`diagram`, `spreadsheet`, `code-snippet` — types declaring
 * neither `routes` nor `detailPanel`) has no detail route, so
 * `editorBridge.openEntity` has nowhere to send the user. It opens the
 * `<type>-expand` modal instead: read-only, rendered by the type's own
 * `renderOverlay` slot, resolved through the client plugin host.
 *
 * 0.2.110: a modal kind rather than the old `c4s:entity-overlay-open` event —
 * these chips also render in the chat pipeline and in read-only viewers, where
 * no editor bridge exists; the window bus is the surface all three share.
 */
export interface EntityOverlayRequest {
  type: string;
  slug: string;
  caption?: string;
}

export function openEntityOverlay(request: EntityOverlayRequest): void {
  void openModal(`${request.type}-expand`, {
    slug: request.slug,
    ...(request.caption ? { caption: request.caption } : {}),
  });
}

export const UI_EVENTS = {
  TOAST: TOAST_EVENT,
  CONFIRM: CONFIRM_EVENT,
  POPOVER: POPOVER_EVENT,
  MODAL: MODAL_EVENT,
} as const;

/*
 * 0.2.11: `ENTITY_TYPES` is gone from here.
 *
 * It listed three types, and its only consumers were the four XML-chip popovers'
 * <option> lists -- so an author could insert a chip for `endpoint`, `dto` or
 * `database-table` and for nothing else. `ui-view`, `ac`, `design-system`,
 * `diagram` and every plugin type were unreachable from the editor, not by
 * decision but because this constant had never been extended.
 *
 * The popovers now read `listPickerEntityTypes(kind)` from the entity registry
 * (2.1.1: `element` = every active type, `list` = the active types with a row).
 */
export const HTTP_METHODS: readonly HttpMethod[] = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'];
