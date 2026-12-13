import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { agentCredentialsApi, projectAgentCredentialsApi } from '../lib/api.js';
import type { AgentCredentialResponse } from '../../shared/agent-credential.js';
import { PROJECT_ID } from '../lib/api-core.js';

/** 2.1.158 (M05 `1fhu2eb8`): the workspace key state — independent of any project. */
export const AGENT_CREDENTIALS_KEY = ['agent-credentials'] as const;
/** 2.1.158 (M05 `1fhu2eb8`): the key in the current project's slot database. */
export const PROJECT_AGENT_CREDENTIALS_KEY = ['agent-credentials', 'project'] as const;

/**
 * 2.1.158 (M05 `1fhu2eb8`, `i7e1bell`) — the workspace's own ANTHROPIC API key.
 * Query key `["agent-credentials"]`; the response carries only `{ isSet, last4 }`.
 * The store is the workspace entry, so the query runs on workspace routes too
 * (no project needed).
 */
export function useAgentCredentials() {
  return useQuery({
    queryKey: AGENT_CREDENTIALS_KEY,
    queryFn: () => agentCredentialsApi.get(),
  });
}

/**
 * After a save, replacement or removal of the workspace key: the new state is
 * set at once, and the `["agent-credentials"]` prefix is invalidated — which
 * also covers the project key query, whose "differs from the workspace key"
 * state depends on the workspace key.
 */
function useSettleWorkspaceKey() {
  const qc = useQueryClient();
  return (data: AgentCredentialResponse) => {
    qc.setQueryData(AGENT_CREDENTIALS_KEY, data);
    void qc.invalidateQueries({ queryKey: AGENT_CREDENTIALS_KEY });
  };
}

export function useSetAgentCredential() {
  const settle = useSettleWorkspaceKey();
  return useMutation({
    mutationFn: (anthropicApiKey: string) => agentCredentialsApi.set({ anthropicApiKey }),
    onSuccess: settle,
  });
}

export function useRemoveAgentCredential() {
  const settle = useSettleWorkspaceKey();
  return useMutation({
    mutationFn: () => agentCredentialsApi.remove(),
    onSuccess: settle,
  });
}

/**
 * 2.1.158 (M05 `1fhu2eb8`, `vb68d7ge`) — the key the adoption step left in this
 * project's slot database. Query key `["agent-credentials", "project"]`; only in
 * a project document.
 */
export function useProjectAgentCredentials() {
  return useQuery({
    queryKey: PROJECT_AGENT_CREDENTIALS_KEY,
    queryFn: () => projectAgentCredentialsApi.get(),
    enabled: !!PROJECT_ID,
  });
}

/** `[Use as workspace key]`: the project key becomes the workspace key; both states refresh. */
export function useAdoptProjectAgentCredential() {
  const settle = useSettleWorkspaceKey();
  return useMutation({
    mutationFn: () => projectAgentCredentialsApi.adopt(),
    onSuccess: settle,
  });
}

/** `[Discard]`: the project key is dropped, the workspace key untouched; both states refresh. */
export function useDiscardProjectAgentCredential() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: () => projectAgentCredentialsApi.discard(),
    onSuccess: (data: AgentCredentialResponse) => {
      qc.setQueryData(PROJECT_AGENT_CREDENTIALS_KEY, data);
      void qc.invalidateQueries({ queryKey: AGENT_CREDENTIALS_KEY });
    },
  });
}
