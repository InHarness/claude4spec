import { agentDeniedDirs } from '../../../shared/root-kinds.js';
import { HARD_SANDBOX_REQUIRED_CARD_MESSAGE } from '../../../shared/agent-turn.js';
import { useState } from 'react';
import {
  useAgentCredentials,
  useSetAgentCredential,
  useRemoveAgentCredential,
  useProjectAgentCredentials,
  useAdoptProjectAgentCredential,
  useDiscardProjectAgentCredential,
} from '../../hooks/useAgentCredentials.js';
import { ApiError } from '../../lib/api.js';
import { confirmDestructive, toast } from '../../ui/events.js';
import { SUPPORTED_LANGUAGES } from '../../../shared/languages.js';
import { inputStyle } from '../../components/settings/controls.js';
import { EFFECT, type ElementContext, type SettingsContribution } from '../../components/settings/registry.js';

const BLOCK_KEY = ['agent', 'disableDirectFilesystemAccess'] as const;

/** The draft value of "Block direct file access" — absent means ON (server default). */
const blockDirectFs = ({ draft }: ElementContext) => (draft.get(BLOCK_KEY) as boolean | undefined) ?? true;

/**
 * 2.1.106 (M05 L17 `m26agsec`, Teksty pomocnicze) — the helper of "Block direct
 * file access", verbatim: the reasons to uncheck are code, git and the c4s CLI.
 * A brief implementation is not one of them: it changes code with the
 * implementation-tools server, so it works with the box checked (M05 `25mntsy2`).
 */
export const BLOCK_DIRECT_FILE_ACCESS_HELPER =
  'Checked (default): the agent reads and changes the specification only through core operations — it has no file or shell tools. Uncheck only if the agent must work on files outside the specification (code, git, the c4s CLI).';

/**
 * The regression note of "Block direct file access" (M05 L17 `m26agsec`): what
 * stops working while the flag is checked. 2.1.9: scaffolding a writing style is
 * no longer on it — it writes through `update_skill_file`, which the flag does
 * not touch.
 */
export const FILE_ACCESS_REGRESSION_NOTE =
  'Unavailable while checked: git recovery (“Fix it with Agent” in the git error dialog) and the c4s CLI the agent runs from a shell.';

/** 2.1.158 (M05 L17 `m26agsec`, Teksty pomocnicze) — the strings of the two key elements, verbatim. */
export const ANTHROPIC_API_KEY_TOOLTIP =
  'The API key is passed to the agent on every turn, in every project of this workspace. Leave it empty to have the agent use your local claude login.';
export const ANTHROPIC_API_KEY_HELPER =
  "If you set a key, the agent always uses it instead of your local Claude Code login, in every project of this workspace. The key is encrypted and stored in this machine's workspace registry (not in config.json, not in the repo).";
export const ANTHROPIC_API_KEY_EFFECT =
  'Applies from the next agent turn in every project of this workspace, also in resumed conversations.';
export const WORKSPACE_API_KEY_LINK_TEXT = 'Manage in Workspace settings';
export const WORKSPACE_API_KEY_PROJECT_KEY_HELPER =
  'This project still has its own API key, different from the workspace key. Use it as the workspace key or discard it.';
/** The workspace page's card of the key — a workspace route, loaded as its own document. */
export const ANTHROPIC_API_KEY_HREF = '/workspace/settings#anthropic-api-key';

/**
 * 0.2.113 — the chat-agent module's card. The agent's tool posture has NO control
 * in the chat UI (not by the composer, not in `ModelSettingsPopover`): this card
 * is the one place it changes, because a policy fixed for a whole conversation
 * has no business next to a box that starts a turn.
 */
export const AGENT_SETTINGS: SettingsContribution = {
  cards: [
    {
      anchor: 'agent',
      title: 'Agent',
      description: 'How the chat agent works in this project.',
      group: 'Agent',
      weight: 10,
      owner: 'agent-chat',
      scope: 'project',
    },
    {
      // 2.1.158 (M05 `m26agsec`, `i7e1bell`): the workspace's own key, one for every
      // project — a workspace card on `/workspace/settings`.
      anchor: 'anthropic-api-key',
      title: 'Anthropic API key',
      group: 'Agent',
      weight: 10,
      owner: 'agent-chat',
      scope: 'workspace',
    },
  ],
  elements: [
    {
      id: 'conversational-language',
      card: 'agent',
      weight: 20,
      kind: 'select',
      owner: 'agent-chat',
      configKey: ['agent', 'conversationalLanguage'],
      label: 'Conversational language',
      nullOption: 'None',
      help: 'The agent replies in this language whatever you write in. Not the spec language — set that on the Project card.',
      effectMessage: EFFECT.newThread,
      useOptions: () => SUPPORTED_LANGUAGES.map((l) => ({ value: l, label: l })),
    },
    {
      id: 'block-direct-file-access',
      card: 'agent',
      weight: 30,
      kind: 'toggle',
      owner: 'agent-chat',
      configKey: [...BLOCK_KEY],
      baseline: (config) => config.agent?.disableDirectFilesystemAccess ?? true,
      label: 'Block direct file access',
      help: (
        <>
          {BLOCK_DIRECT_FILE_ACCESS_HELPER} Changing it ends the ability to resume existing conversations — they will
          need to be started anew.
          <span className="block mt-1" data-testid="file-access-regression-note">
            {FILE_ACCESS_REGRESSION_NOTE}
          </span>
        </>
      ),
      effectMessage: EFFECT.resumeBreak,
    },
    {
      id: 'claude-use-preset',
      card: 'agent',
      weight: 40,
      kind: 'toggle',
      owner: 'agent-chat',
      configKey: ['agent', 'claudeUsePreset'],
      baseline: (config) => config.agent?.claudeUsePreset ?? false,
      label: 'Use Claude Code preset',
      help: (
        <>
          Append the Claude Code preset to the agent&apos;s system prompt. Off by default — the agent receives only the
          project&apos;s prompt.
          <span className="block mt-1" data-testid="claude-preset-regression-note">
            Changed in 0.2.112: the Claude Code preset is now off by default — also in existing projects that never set
            this option, and in conversations already under way, from their next turn. Check this box to restore the
            previous behaviour.
          </span>
        </>
      ),
      effectMessage: EFFECT.perTurn,
    },
    {
      id: 'file-access-enforcement',
      card: 'agent',
      // Same weight as the preset toggle in the spec; declared after it.
      weight: 41,
      kind: 'custom',
      owner: 'agent-chat',
      label: 'File access enforcement',
      component: FileAccessEnforcement,
    },
    {
      id: 'allowed-paths',
      card: 'agent',
      weight: 50,
      kind: 'lines',
      owner: 'agent-chat',
      configKey: ['agent', 'allowedPaths'],
      label: 'Allowed paths',
      placeholder: '/absolute/path/to/extra/dir\n…one per line',
      help: 'Directories the agent may use besides the project directory and the page roots. Absolute paths, one per line.',
      // Resume-locked on the server: a saved change ends resumption of every existing
      // conversation, and the toast has to say so.
      effectMessage: EFFECT.resumeBreak,
      // Hidden while the built-ins are blocked — hidden, not cleared: the values
      // stay in the file and come back when the box is unticked.
      visible: (ctx) => !blockDirectFs(ctx),
    },
    {
      id: 'always-excluded',
      card: 'agent',
      weight: 60,
      kind: 'custom',
      owner: 'agent-chat',
      label: 'Always excluded',
      component: AlwaysExcluded,
      // 2.1.14 (M05 `8lk6hpxp`): no `visible` — shown at every value of "Block
      // direct file access". The deny-set applies always (adapter + ALWAYS
      // DISALLOWED line of <agent_path_scope>); hiding a rule that still acts
      // would mislead. Only the editable path fields hide with the flag.
    },
    {
      id: 'disallowed-paths',
      card: 'agent',
      weight: 70,
      kind: 'lines',
      owner: 'agent-chat',
      configKey: ['agent', 'disallowedPaths'],
      label: 'Disallowed paths',
      placeholder: '/absolute/path/to/exclude\n…one per line',
      help: 'Excluded from the agent’s file scope; exclusion wins over inclusion. Absolute paths, one per line.',
      // Resume-locked on the server: a saved change ends resumption of every existing
      // conversation, and the toast has to say so.
      effectMessage: EFFECT.resumeBreak,
      // Hidden with `Allowed paths` while the built-ins are blocked (M05 settings
      // table: visible when `agent.disableDirectFilesystemAccess` is off) — hidden,
      // not cleared: the values stay in the file and come back when unticked.
      visible: (ctx) => !blockDirectFs(ctx),
    },
    {
      // 2.1.158 (M05 `vb68d7ge`): a read-only view of the workspace key.
      id: 'workspace-api-key',
      card: 'agent',
      weight: 80,
      kind: 'custom',
      owner: 'agent-chat',
      label: 'Workspace API key',
      help: WORKSPACE_API_KEY_LINK_TEXT,
      component: WorkspaceApiKeyElement,
    },
    {
      // 2.1.158 (M05 `i7e1bell`): the editable key, outside the config file.
      id: 'anthropic-api-key',
      card: 'anthropic-api-key',
      weight: 80,
      kind: 'custom',
      owner: 'agent-chat',
      label: 'Anthropic API key',
      tooltip: ANTHROPIC_API_KEY_TOOLTIP,
      help: ANTHROPIC_API_KEY_HELPER,
      effectMessage: ANTHROPIC_API_KEY_EFFECT,
      component: ApiKeyElement,
    },
  ],
};

/**
 * How much the file-access posture is worth on this host. The badge never claims
 * hardness it does not have. With direct file access blocked, next to the badge
 * and not in a tooltip, it names what the setting does not cover: MCP server
 * tools belong to no tool group, so removing built-in tools leaves them in place
 * (M05 `5xehv8t2`).
 */
function FileAccessEnforcement(ctx: ElementContext) {
  const { config } = ctx;
  const blocked = blockDirectFs(ctx);
  const gating = config.agent?.toolGating;
  const label = blocked
    ? gating && !gating.enforceable
      ? 'Enforced softly — model hint only'
      : 'Tools removed from the catalog (strength: soft)'
    : config.agent?.pathScopeStrength === 'hard'
      ? 'Enforced by the sandbox'
      : 'Enforced softly (model hint only)';
  const soft = label.startsWith('Enforced softly');
  const color = soft ? '#c99467' : 'var(--c-accent)';
  // 2.1.130 (M05 `5xehv8t2`, `gb3hn349`): the hard-sandbox requirement — said
  // whatever the toggle, and only when `agent.hardSandboxRequired` is true (some
  // row of the project's context-type registry keeps a built-in group).
  const hardSandboxRequired = config.agent?.hardSandboxRequired === true;
  const sandboxRefused = config.agent?.hardSandbox?.refused === true;
  return (
    <div className="flex flex-col gap-1.5" data-testid="file-access-enforcement">
      <span className="text-[11.5px] font-medium uppercase tracking-wide" style={{ color: 'var(--c-muted)' }}>
        File access enforcement
      </span>
      <span
        className="self-start rounded-full px-2 py-0.5 text-[10px] font-medium uppercase tracking-wide"
        style={{ background: 'var(--c-panel)', color, border: `1px solid ${color}` }}
      >
        {label}
      </span>
      {blocked && (
        <span className="text-[11px]" style={{ color: 'var(--c-subtle)' }} data-testid="file-access-enforcement-scope">
          MCP server tools are outside this setting — it removes built-in tools only.
        </span>
      )}
      {hardSandboxRequired && (
        <div className="flex flex-col gap-1" data-testid="hard-sandbox-required">
          <span className="text-[11px]" style={{ color: 'var(--c-subtle)' }}>
            {HARD_SANDBOX_REQUIRED_CARD_MESSAGE}
          </span>
          {sandboxRefused && (
            <span
              className="self-start rounded-full px-2 py-0.5 text-[10px] font-medium uppercase tracking-wide"
              style={{ background: 'var(--c-panel)', color: 'var(--c-red)', border: '1px solid var(--c-red)' }}
            >
              Those turns are refused (SANDBOX_REQUIRED)
            </span>
          )}
        </div>
      )}
    </div>
  );
}

/**
 * The artifact directories — never reachable through the agent's own file tools,
 * editable only through its MCP tools. Read-only, and not part of
 * `agent.disallowedPaths`: it cannot be switched off. 2.1.8: derived from the
 * root registry — the `dir` of every root whose kind has `agentDirectFs = false`,
 * relative to the project directory.
 */
function AlwaysExcluded({ config }: ElementContext) {
  const dirs = agentDeniedDirs(config.roots);
  return (
    <div
      className="flex flex-col gap-1.5 rounded-md px-3 py-2"
      style={{ background: 'var(--c-bg)', border: '1px dashed var(--c-hair)', opacity: 0.85 }}
      data-testid="always-excluded"
    >
      <span className="text-[11px] font-medium uppercase tracking-wide" style={{ color: 'var(--c-subtle)' }}>
        Always excluded
      </span>
      <ul className="flex flex-col gap-0.5">
        {dirs.map((d, i) => (
          <li key={i} className="text-[12.5px] font-mono" style={{ color: 'var(--c-subtle)' }}>
            {d}
          </li>
        ))}
      </ul>
      <span className="text-[11px]" style={{ color: 'var(--c-subtle)' }}>
        {/* M05 8lk6hpxp: the spec sentence split as heading ("Always excluded", above) + this caption. */}
        Artifacts are edited only through the agent&apos;s tools (not by hand). This cannot be turned off.
      </span>
    </div>
  );
}

/**
 * 2.1.158 (M05 `i7e1bell`) — the workspace's Anthropic API key, on the
 * workspace settings page. Outside `config.json` (the record in the workspace
 * entry, behind `/api/workspace/agent-credentials`), so it saves on its own
 * route, not with a card. Not set: a password field and [Save]. Set: the mask,
 * [Replace] and [Remove] (`agent-credential-remove`).
 */
function ApiKeyElement() {
  const { data: credential } = useAgentCredentials();
  const setKey = useSetAgentCredential();
  const removeKey = useRemoveAgentCredential();
  const [editing, setEditing] = useState(false);
  const [value, setValue] = useState('');
  const [error, setError] = useState<string | null>(null);

  const isSet = credential?.isSet ?? false;
  const busy = setKey.isPending || removeKey.isPending;

  async function handleSave() {
    setError(null);
    try {
      await setKey.mutateAsync(value);
      setValue('');
      setEditing(false);
      toast.success(`Anthropic API key saved. ${ANTHROPIC_API_KEY_EFFECT}`);
    } catch (err) {
      // 400 VALIDATION (empty / missing sk-ant- prefix) is shown under the field.
      setError(err instanceof ApiError ? err.message : 'Failed to save the key');
    }
  }

  async function handleRemove() {
    const ok = await confirmDestructive('agent-credential-remove', {
      title: 'Remove Anthropic API key?',
      body: 'The stored key will be deleted and the agent will fall back to your local Claude Code login in every project of this workspace.',
      confirmLabel: 'Remove',
    });
    if (!ok) return;
    setError(null);
    try {
      await removeKey.mutateAsync();
      setEditing(false);
      setValue('');
      toast.success(`Anthropic API key removed — the local login is used again. ${ANTHROPIC_API_KEY_EFFECT}`);
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : 'Failed to remove the key');
    }
  }

  const showInput = !isSet || editing;

  return (
    <div className="flex flex-col gap-1.5" data-testid="anthropic-api-key">
      <span
        className="text-[11.5px] font-medium uppercase tracking-wide"
        style={{ color: 'var(--c-muted)' }}
        title={ANTHROPIC_API_KEY_TOOLTIP}
      >
        Anthropic API key
      </span>

      {isSet && !editing ? (
        <div className="flex items-center gap-2">
          <code className="text-[13px]" style={{ color: 'var(--c-ink)' }}>
            sk-ant-…••••{credential?.last4}
          </code>
          <button
            type="button"
            onClick={() => {
              setError(null);
              setValue('');
              setEditing(true);
            }}
            disabled={busy}
            className="rounded-md px-2.5 py-1 text-[12px] font-medium disabled:opacity-50"
            style={{ border: '1px solid var(--c-hair)', color: 'var(--c-ink)' }}
          >
            Replace
          </button>
          <button
            type="button"
            onClick={() => void handleRemove()}
            disabled={busy}
            className="rounded-md px-2.5 py-1 text-[12px] font-medium disabled:opacity-50"
            style={{ border: '1px solid var(--c-hair)', color: 'var(--c-red, #c45a3b)' }}
          >
            Remove
          </button>
        </div>
      ) : null}

      {showInput ? (
        <div className="flex items-center gap-2">
          <input
            type="password"
            value={value}
            onChange={(e) => setValue(e.target.value)}
            disabled={busy}
            placeholder="sk-ant-..."
            autoComplete="off"
            className="flex-1 rounded-md px-3 py-1.5 text-[13px]"
            style={inputStyle}
          />
          <button
            type="button"
            onClick={() => void handleSave()}
            disabled={busy || value.trim() === ''}
            className="rounded-md px-3 py-1.5 text-[12px] font-medium disabled:opacity-50"
            style={{ background: 'var(--c-accent)', color: '#fff' }}
          >
            {setKey.isPending ? 'Saving…' : 'Save'}
          </button>
          {isSet && editing ? (
            <button
              type="button"
              onClick={() => {
                setEditing(false);
                setValue('');
                setError(null);
              }}
              disabled={busy}
              className="rounded-md px-2.5 py-1.5 text-[12px] font-medium disabled:opacity-50"
              style={{ border: '1px solid var(--c-hair)', color: 'var(--c-ink)' }}
            >
              Cancel
            </button>
          ) : null}
        </div>
      ) : null}

      {error ? (
        <span className="text-[11.5px]" role="alert" style={{ color: '#a83232' }}>
          {error}
        </span>
      ) : (
        <span className="text-[11px]" style={{ color: 'var(--c-subtle)' }}>
          {ANTHROPIC_API_KEY_HELPER}
        </span>
      )}
    </div>
  );
}

/**
 * 2.1.158 (M05 `vb68d7ge`) — the workspace key as the project settings page
 * sees it: no edit field. Set: `Set …••••<last4>`; not set: the local login
 * line; in every state a link to the workspace card. When this project's slot
 * database still holds a key the adoption step did not move (it differs from
 * the workspace key), the masked project key stands next to it with
 * [Use as workspace key] and [Discard], plus the second helper.
 */
function WorkspaceApiKeyElement() {
  const { data: credential } = useAgentCredentials();
  const { data: projectKey } = useProjectAgentCredentials();
  const adopt = useAdoptProjectAgentCredential();
  const discard = useDiscardProjectAgentCredential();
  const busy = adopt.isPending || discard.isPending;

  async function handleAdopt() {
    try {
      await adopt.mutateAsync();
      toast.success(`This project's key is now the workspace key. ${ANTHROPIC_API_KEY_EFFECT}`);
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : 'Failed to use the key as the workspace key');
    }
  }

  async function handleDiscard() {
    try {
      await discard.mutateAsync();
      toast.success("This project's own API key was discarded.");
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : 'Failed to discard the key');
    }
  }

  return (
    <div className="flex flex-col gap-1.5" data-testid="workspace-api-key">
      <span className="text-[11.5px] font-medium uppercase tracking-wide" style={{ color: 'var(--c-muted)' }}>
        Workspace API key
      </span>
      <span className="text-[13px]" style={{ color: 'var(--c-ink)' }} data-testid="workspace-api-key-state">
        {credential === undefined ? (
          ' '
        ) : credential.isSet ? (
          <code>Set …••••{credential.last4}</code>
        ) : (
          'Not set — the agent uses your local Claude login'
        )}
      </span>
      {projectKey?.isSet ? (
        <div className="flex flex-col gap-1.5" data-testid="workspace-api-key-project-key">
          <div className="flex items-center gap-2">
            <code className="text-[13px]" style={{ color: 'var(--c-ink)' }}>
              sk-ant-…••••{projectKey.last4}
            </code>
            <button
              type="button"
              onClick={() => void handleAdopt()}
              disabled={busy}
              className="rounded-md px-2.5 py-1 text-[12px] font-medium disabled:opacity-50"
              style={{ border: '1px solid var(--c-hair)', color: 'var(--c-ink)' }}
            >
              Use as workspace key
            </button>
            <button
              type="button"
              onClick={() => void handleDiscard()}
              disabled={busy}
              className="rounded-md px-2.5 py-1 text-[12px] font-medium disabled:opacity-50"
              style={{ border: '1px solid var(--c-hair)', color: 'var(--c-red, #c45a3b)' }}
            >
              Discard
            </button>
          </div>
          <span className="text-[11px]" style={{ color: 'var(--c-subtle)' }}>
            {WORKSPACE_API_KEY_PROJECT_KEY_HELPER}
          </span>
        </div>
      ) : null}
      {/*
        * A plain anchor, not a router `<Link>`: the workspace route is not
        * mounted in a project document, so the browser loads it as its own.
        */}
      <a
        href={ANTHROPIC_API_KEY_HREF}
        className="self-start text-[12px]"
        style={{ color: 'var(--c-accent)' }}
        data-testid="workspace-api-key-link"
      >
        {WORKSPACE_API_KEY_LINK_TEXT}
      </a>
    </div>
  );
}
