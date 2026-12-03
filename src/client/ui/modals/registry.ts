import type { ComponentType } from 'react';
import type { ModalFormProps } from '../ModalHost.js';
import type { ModalKind } from '../events.js';
import { ToolJsonView } from './ToolJsonView.js';
import { GitSyncRecover } from './GitSyncRecover.js';
import { ShadowAccept } from './ShadowAccept.js';
import { ShadowReject } from './ShadowReject.js';
import { ImplementationAnswer } from '../../components/implementations/ImplementationAnswer.js';
import { ImplementationPlace } from '../../components/implementations/ImplementationPlace.js';
import { WorkflowRunAnswer } from '../../components/workflow-runs/WorkflowRunAnswer.js';
import { WorkflowRunPlace } from '../../components/workflow-runs/WorkflowRunPlace.js';
import { PageChanged } from './PageChanged.js';
import { ChoiceModal } from './ChoiceModal.js';
import { TrustPluginsModal } from '../../components/TrustPluginsModal.js';
import { RunnerHostCreateDialog, RunnerHostEditDialog } from '../../components/runner-hosts/RunnerHostDialog.js';

type HostModalKind = Exclude<ModalKind, `${string}-expand`>;

type RendererMap = { [K in HostModalKind]?: ComponentType<ModalFormProps<K>> };

/**
 * 0.2.110 M50 — the host's modal windows by `kind`. Each renderer draws its own
 * catalog `Dialog` (or a declared-exception panel) and answers through
 * `onClose(result | null)`. `<type>-expand` kinds are not listed: `ModalHost`
 * resolves them off the entity type's `renderOverlay` slot.
 */
export const MODAL_RENDERERS: RendererMap = {
  'tool-json-view': ToolJsonView,
  'git-sync-recover': GitSyncRecover,
  'shadow-accept': ShadowAccept,
  'shadow-reject': ShadowReject,
  'implementation-answer': ImplementationAnswer,
  'implementation-place': ImplementationPlace,
  'workflow-run-answer': WorkflowRunAnswer,
  'workflow-run-place': WorkflowRunPlace,
  'page-resolve': PageChanged,
  'page-reload': PageChanged,
  'onboarding-skip': ChoiceModal,
  'project-plugins-trust': TrustPluginsModal,
  'runner-host-create': RunnerHostCreateDialog,
  'runner-host-edit': RunnerHostEditDialog,
};
