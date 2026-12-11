import type { MouseEvent } from 'react';
import { Circle, House, icons, type LucideIcon } from 'lucide-react';
import { useProjectTypes } from '../../hooks/useProjectTypes.js';
import { useWorkspace } from '../../hooks/useWorkspace.js';
import { PROJECT_TYPE } from '../../lib/api-core.js';

/** Fixed rail width in px — the rail has no drag handle (M50 `Szyna`). */
export const TYPE_RAIL_WIDTH = 64;

/** The icon drawn for a registry entry whose icon name `lucide-react` does not know. */
const NEUTRAL_ICON: LucideIcon = Circle;

const ICONS = icons as Record<string, LucideIcon | undefined>;

/**
 * The `lucide-react` icon component named by a registry entry (PascalCase), or
 * the neutral icon when the name is unknown. Own keys only, so a name such as
 * `constructor` never resolves to a prototype member.
 */
export function railIconFor(name: string): LucideIcon {
  if (Object.prototype.hasOwnProperty.call(ICONS, name)) {
    const Icon = ICONS[name];
    if (Icon) return Icon;
  }
  return NEUTRAL_ICON;
}

/** A plain primary click — no modifier, so the browser would navigate in this tab. */
function isPlainClick(e: MouseEvent): boolean {
  return e.button === 0 && !e.metaKey && !e.ctrlKey && !e.shiftKey && !e.altKey;
}

export interface TypeRailProps {
  /** Which kind of route the rail stands on: it decides what is highlighted. */
  route: 'project' | 'workspace';
  /** The current project's type slug; defaults to the one injected with the identity. */
  currentType?: string;
}

/**
 * M31 L5 Sloty — the `Szyna` slot entry (2.1.150): at the top `Home` (icon
 * `House`, a link to `/welcome`), below it one button per entry of the
 * project-type registry, in the order of `GET /api/workspace/project-types`,
 * with the entry's icon and rail label. A type button is a real link to
 * `/type/<slug>`: the server picks the project for the type and redirects,
 * so the transition is a document load and Cmd/Ctrl+click opens it in a new
 * tab. A type with no project in the workspace is muted. On a project route
 * the current project's type is highlighted, and a plain click on it does
 * not navigate; on a workspace route `Home` is highlighted. Fixed width, no
 * drag handle.
 */
export function TypeRail({ route, currentType = PROJECT_TYPE }: TypeRailProps) {
  const { data: types } = useProjectTypes();
  const { data: workspace } = useWorkspace();

  const typesWithProjects = workspace ? new Set(workspace.projects.map((p) => p.projectType)) : null;
  const homeActive = route === 'workspace';

  return (
    <nav
      aria-label="Project types"
      data-testid="type-rail"
      className="flex flex-col items-stretch gap-1 py-2 overflow-y-auto overflow-x-hidden"
      style={{
        width: TYPE_RAIL_WIDTH,
        minWidth: TYPE_RAIL_WIDTH,
        maxWidth: TYPE_RAIL_WIDTH,
        flexShrink: 0,
        borderRight: '1px solid var(--c-hair)',
      }}
    >
      <RailLink
        href="/welcome"
        label="Home"
        title="Home"
        Icon={House}
        active={homeActive}
        muted={false}
        testId="type-rail-home"
      />
      {(types ?? []).map((t) => {
        const active = route === 'project' && t.slug === currentType;
        const muted = typesWithProjects !== null && !typesWithProjects.has(t.slug);
        return (
          <RailLink
            key={t.slug}
            href={`/type/${t.slug}`}
            label={t.railLabel}
            title={t.name}
            Icon={railIconFor(t.icon)}
            active={active}
            muted={muted}
            testId="type-rail-type"
            slug={t.slug}
            onClick={active ? (e) => { if (isPlainClick(e)) e.preventDefault(); } : undefined}
          />
        );
      })}
    </nav>
  );
}

interface RailLinkProps {
  href: string;
  label: string;
  title: string;
  Icon: LucideIcon;
  active: boolean;
  muted: boolean;
  testId: string;
  slug?: string;
  onClick?: (e: MouseEvent<HTMLAnchorElement>) => void;
}

function RailLink({ href, label, title, Icon, active, muted, testId, slug, onClick }: RailLinkProps) {
  return (
    <a
      href={href}
      title={title}
      onClick={onClick}
      aria-current={active ? 'page' : undefined}
      data-testid={testId}
      data-type={slug}
      data-muted={muted ? 'true' : undefined}
      className="mx-1 flex flex-col items-center gap-0.5 rounded-md px-1 py-1.5 text-[10px] leading-tight hover:bg-black/5"
      style={{
        background: active ? 'var(--c-accent-soft)' : undefined,
        color: active ? 'var(--c-ink)' : 'var(--c-muted)',
        opacity: muted ? 0.45 : 1,
        textDecoration: 'none',
      }}
    >
      <Icon size={18} aria-hidden="true" style={{ color: active ? 'var(--c-accent)' : undefined, flexShrink: 0 }} />
      <span className="max-w-full truncate">{label}</span>
    </a>
  );
}
