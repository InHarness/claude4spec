import { useEffect, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { apiFetch, PROJECT_ID } from '../../lib/api-core.js';
import { toast } from '../../ui/events.js';
import { SettingsCheckboxRow } from '../settings/SettingsCheckboxRow.js';
import { accessTargetsAllowing } from '../code-spec-projects/codeSpecProjectsSettings.js';
import { SOURCES_SUBJECT } from '../../../shared/subjects.js';
import type { McpConfigResponse } from '../../../shared/mcp-config.js';
import type { RequirementSpec } from '../../../shared/project-types.js';
import type { ElementContext, SettingsContribution } from '../settings/registry.js';

interface ExternalSkillSummary {
  slug: string;
  name: string;
  description: string;
}

/** DTO `external-skills-list-response` (2.1.99). */
interface ExternalSkillsListResponse {
  skills: ExternalSkillSummary[];
  /** The source project of the specification the set is rendered for; `null` = none (empty set). */
  sourceProject: { id: string; name: string } | null;
}

/**
 * 2.1.99 — the old single "External Integrations" card is split in two cards,
 * each declared by its own module (L17 tables of M12 `9xlpfbip` and M22
 * `f9j5likb`):
 *
 *  - `#external-mcp` "External MCP" (M12, Integrations, weight 10) with the one
 *    element "MCP connection" (weight 20). M12 requires `pages` (L19
 *    `umup8tps`) and every layer section inherits it, so the card carries it as
 *    `requires`: a project without `pages` (Codebase) has neither the card nor
 *    its anchor.
 *  - `#external-skills` "External Skills" (M22, Integrations, weight 20) with the
 *    one element "Agent skills" (weight 10). 2.2.26: M22 requires
 *    `pages | sources` (L19, M22 `1mr6c6fq`) and every layer section inherits
 *    it, so the card and its element carry it as `requires`: a type with
 *    neither (Workflow) has neither the `#external-skills` card nor its anchor.
 *    Its set follows the source project.
 *
 * Neither card has a file-backed element, so neither has [Save]; nothing on
 * them mutates `config.json`. M22 no longer places anything in M12's card, so
 * the dependency M22 → M12 is gone.
 */
export const EXTERNAL_MCP_CARD = 'external-mcp';
export const EXTERNAL_SKILLS_CARD = 'external-skills';

/** M12 `Moduł wymaga` (L19 `umup8tps`). */
const M12_REQUIRES = ['pages'] as const;
/** M22 `Moduł wymaga` (L19, M22 `1mr6c6fq`, 2.2.26). */
export const M22_REQUIRES: RequirementSpec = 'pages | sources';

export const EXTERNAL_MCP_SETTINGS: SettingsContribution = {
  cards: [
    {
      anchor: EXTERNAL_MCP_CARD,
      title: 'External MCP',
      group: 'Integrations',
      weight: 10,
      owner: 'external-mcp',
      scope: 'project',
      requires: M12_REQUIRES,
    },
  ],
  elements: [
    {
      id: 'mcp-connection',
      card: EXTERNAL_MCP_CARD,
      weight: 20,
      kind: 'custom',
      owner: 'external-mcp',
      requires: M12_REQUIRES,
      component: McpConfigBlock,
    },
  ],
};

export const EXTERNAL_SKILLS_SETTINGS: SettingsContribution = {
  cards: [
    {
      anchor: EXTERNAL_SKILLS_CARD,
      title: 'External Skills',
      group: 'Integrations',
      weight: 20,
      owner: 'external-skills',
      scope: 'project',
      requires: M22_REQUIRES,
    },
  ],
  elements: [
    {
      id: 'agent-skills',
      card: EXTERNAL_SKILLS_CARD,
      weight: 10,
      kind: 'custom',
      owner: 'external-skills',
      requires: M22_REQUIRES,
      component: SkillsBlock,
    },
  ],
};

/** M22 `stegqpdx` — empty state without any `access` entry carrying `releases:read`. */
export const AGENT_SKILLS_EMPTY_UNASSIGNED = 'Assign a spec project to generate skills.';
/** M22 `stegqpdx` — empty state with entries, none of them usable. */
export const AGENT_SKILLS_EMPTY_UNUSABLE = 'None of the assigned spec projects can be used to generate skills.';

function BlockHeading({ title, description }: { title: string; description: string }) {
  return (
    <div className="mb-2">
      <h3 className="text-[13px] font-semibold" style={{ color: 'var(--c-ink)' }}>
        {title}
      </h3>
      <p className="text-[11.5px] mt-0.5" style={{ color: 'var(--c-subtle)' }}>
        {description}
      </p>
    </div>
  );
}

/**
 * M22 "Agent skills" (`stegqpdx`) — metadata from GET /api/external-skills and
 * a ZIP of the checked subset from GET /api/external-skills/bundle, the one
 * action, outside the card's shared save. The CLI counterpart is
 * `c4s install-skills` with the SOURCE project's id, named in the one note
 * under the button.
 */
function SkillsBlock({ config }: ElementContext) {
  const { data } = useQuery({
    queryKey: ['external-skills'],
    queryFn: () => apiFetch('/api/external-skills').then((r) => r.json() as Promise<ExternalSkillsListResponse>),
  });
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [downloading, setDownloading] = useState(false);

  useEffect(() => {
    if (data) setSelected(new Set(data.skills.map((s) => s.slug)));
  }, [data]);

  function toggle(slug: string) {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(slug)) next.delete(slug);
      else next.add(slug);
      return next;
    });
  }

  async function handleDownload() {
    if (selected.size === 0) return;
    setDownloading(true);
    try {
      const res = await apiFetch(`/api/external-skills/bundle?skills=${[...selected].join(',')}`);
      if (!res.ok) throw new Error(`download failed (${res.status})`);
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = 'external-skills.zip';
      a.click();
      URL.revokeObjectURL(url);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Download failed');
    } finally {
      setDownloading(false);
    }
  }

  const sourceProject = data?.sourceProject ?? null;
  // The empty state exists only with the subject `sources` (M22 `stegqpdx`,
  // L19 `8tvwx2ry`); without it an empty set has no source to assign. Unlike
  // the readers of capabilities.ts, `capabilities` absent (an older server) =
  // absent here: the empty state pointing to `#spec-projects` is never shown
  // on a guess.
  const withSources = config.capabilities?.includes(SOURCES_SUBJECT) ?? false;
  const empty = data !== undefined && data.skills.length === 0 && sourceProject === null && withSources;
  const busy = !data || selected.size === 0 || downloading;

  return (
    <div data-testid="external-skills-agent-skills">
      <BlockHeading title="Agent skills" description="Skills for AI coding agents working on code." />
      {empty ? (
        <p className="text-[12px]" style={{ color: 'var(--c-subtle)' }} data-testid="external-skills-empty">
          <a href="#spec-projects" style={{ color: 'var(--c-accent)' }}>
            {/* 2.2.8 (M22 `stegqpdx`, `8tvwx2ry`): the candidates are the concrete `access` entries whose `allow` holds `releases:read`; an entry keyed by the current project never designates a source. */}
            {accessTargetsAllowing(config.access, ['releases:read']).filter((id) => id !== PROJECT_ID).length === 0
              ? AGENT_SKILLS_EMPTY_UNASSIGNED
              : AGENT_SKILLS_EMPTY_UNUSABLE}
          </a>
        </p>
      ) : (
        <div className="flex flex-col gap-2">
          {sourceProject && sourceProject.id !== PROJECT_ID ? (
            <p className="text-[11.5px]" style={{ color: 'var(--c-muted)' }} data-testid="external-skills-source-note">
              Rendered for {sourceProject.name}
            </p>
          ) : null}
          {!data ? (
            <p className="text-[12px]" style={{ color: 'var(--c-subtle)' }}>
              Loading…
            </p>
          ) : (
            data.skills.map((skill) => {
              const checked = selected.has(skill.slug);
              return (
                <SettingsCheckboxRow key={skill.slug} checked={checked} onChange={() => toggle(skill.slug)}>
                  <span className="block text-[13px] font-medium font-mono" style={{ color: 'var(--c-ink)' }}>
                    {skill.name}
                  </span>
                  <span className="block text-[11.5px]" style={{ color: 'var(--c-subtle)' }}>
                    {skill.description}
                  </span>
                </SettingsCheckboxRow>
              );
            })
          )}

          <div className="flex justify-end gap-2">
            <button
              type="button"
              disabled={busy}
              onClick={() => void handleDownload()}
              className="rounded-md px-3 py-1.5 text-[12px] font-medium disabled:opacity-50"
              style={{ background: 'var(--c-accent)', color: '#fff' }}
            >
              {downloading
                ? 'Preparing ZIP…'
                : data && selected.size < data.skills.length
                  ? 'Download selected'
                  : 'Download ZIP'}
            </button>
          </div>
          {/* ASSUMPTION:dev-9903 — no `--server <publicUrl>`: the client has no publicUrl without M12's route. */}
          <p className="text-[11.5px] text-right" style={{ color: 'var(--c-subtle)' }} data-testid="skills-cli-hint">
            Same from the terminal:{' '}
            <code className="font-mono">c4s install-skills --project {sourceProject?.id ?? '<id>'}</code>{' '}
            (writes directly to <code className="font-mono">.claude/skills</code>).
          </p>
        </div>
      )}
    </div>
  );
}

/**
 * M12 MCP block — three connection variants from
 * GET /api/projects/:id/_meta/mcp-config, one visible at a time. A pill SWAPS
 * the snippet; Copy puts the active snippet on the clipboard exactly as the
 * server sent it. The client interpolates nothing.
 */
function McpConfigBlock() {
  const { data, isError } = useQuery({
    queryKey: ['mcp-config'],
    queryFn: async () => {
      const res = await apiFetch('/api/_meta/mcp-config');
      if (!res.ok) throw new Error(`mcp-config failed (${res.status})`);
      return (await res.json()) as McpConfigResponse;
    },
  });
  const [activeId, setActiveId] = useState<string | null>(null);
  const variants = data?.variants ?? [];
  const active = variants.find((v) => v.id === activeId) ?? variants[0];

  async function handleCopy() {
    if (!active) return;
    try {
      await navigator.clipboard.writeText(active.snippet);
      toast.success('MCP config copied');
    } catch {
      toast.error('Copy failed');
    }
  }

  return (
    <div data-testid="external-integrations-mcp">
      <BlockHeading
        title="MCP connection"
        description="Add one of these entries to your MCP client's config. Filled in with this project's id and the workspace's public URL (--public-url; default http://localhost:<port>)."
      />
      {isError ? (
        <p className="text-[12px]" style={{ color: 'var(--c-subtle)' }}>
          Could not load the MCP config.
        </p>
      ) : !active ? (
        <p className="text-[12px]" style={{ color: 'var(--c-subtle)' }}>
          Loading…
        </p>
      ) : (
        <div className="flex flex-col gap-2">
          <div className="flex flex-wrap gap-1.5" role="tablist">
            {variants.map((v) => {
              const selected = v.id === active.id;
              return (
                <button
                  key={v.id}
                  type="button"
                  role="tab"
                  aria-selected={selected}
                  data-testid={`mcp-config-pill-${v.id}`}
                  onClick={() => setActiveId(v.id)}
                  className="rounded-full px-2.5 py-1 text-[11.5px] font-medium"
                  style={{
                    background: selected ? 'var(--c-accent)' : 'transparent',
                    color: selected ? '#fff' : 'var(--c-muted)',
                    border: `1px solid ${selected ? 'var(--c-accent)' : 'var(--c-hair)'}`,
                  }}
                >
                  {v.label}
                </button>
              );
            })}
          </div>
          <pre
            data-testid="mcp-config-snippet"
            className="text-[11.5px] font-mono overflow-x-auto rounded-md px-3 py-2 m-0"
            style={{ background: 'var(--c-bg)', border: '1px solid var(--c-hair)', color: 'var(--c-ink)' }}
          >
            {active.snippet}
          </pre>
          <div className="flex justify-end">
            <button
              type="button"
              onClick={() => void handleCopy()}
              className="rounded-md px-3 py-1.5 text-[12px] font-medium"
              style={{ background: 'var(--c-accent)', color: '#fff' }}
            >
              Copy
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
