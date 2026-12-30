import type { ProjectCommand, ProjectCommandParam } from '../../../shared/project-commands.js';
import { COMMANDS_SUBJECT } from '../../../shared/subjects.js';
import type { ElementContext, SettingsContribution, SettingsElementDecl } from '../settings/registry.js';

/**
 * 2.1.117 — what M68 (Project Commands) declares on `/settings` (L17 `ftz4ykjs`,
 * `911nai3t`): the `#commands` card in the Project group (weight 60, scope
 * `projekt`) with one own element, "Commands" (weight 10, kind `własny`, no
 * file key it writes — the card has no [Save]). 2.2.8 (brief §1.5): M68
 * requires the subject `commands`, and the card inherits it — a project
 * without the subject has neither the card nor its `#commands` anchor.
 *
 * The registry `commands` is edited only by hand in `.claude4spec/config.json`;
 * the card lists it read-only and its note says so — and that `run` must carry
 * no secrets, since it is copied into workflow run files committed to git.
 * 2.2.47 (brief §2.6): a row also shows the command's params (name, required,
 * multiple, default); the note adds that params need `"$schemaVersion": 7`
 * and that param defaults, too, carry no secrets.
 */

/** L17 `Teksty pomocnicze` — the card's note. */
export const COMMANDS_CARD_NOTE =
  'Commands are edited in .claude4spec/config.json (commands). Changes apply after the server restarts. A command with params requires "$schemaVersion": 7. Keep secrets out of run and of param defaults: they are copied into workflow run files committed to git; pass secrets through environment variables.';

/** `911nai3t` — the empty state. */
export const COMMANDS_EMPTY = 'No commands';

/** The commands of the GET /config answer, in registry order; absent ⇒ none. */
export function commandsOf(config: { commands?: ProjectCommand[] }): ProjectCommand[] {
  return Array.isArray(config.commands) ? config.commands : [];
}

/** How a param's default reads in the row: a list joined by spaces; absent ⇒ none. */
export function paramDefaultText(p: ProjectCommandParam): string | null {
  if (p.default === undefined) return null;
  return Array.isArray(p.default) ? p.default.join(' ') : p.default;
}

/** One param of a row: name, required or optional, multiple, and the default. */
function ParamItem({ param }: { param: ProjectCommandParam }) {
  const def = paramDefaultText(param);
  return (
    <li
      className="flex flex-wrap items-center gap-2 text-[11.5px]"
      style={{ color: 'var(--c-subtle)' }}
      data-param={param.name}
      data-required={param.required ? 'true' : 'false'}
      data-multiple={param.multiple ? 'true' : 'false'}
      title={param.description}
    >
      <code style={{ color: 'var(--c-ink)' }}>{param.name}</code>
      <span>{param.required ? 'required' : 'optional'}</span>
      {param.multiple ? <span>multiple</span> : null}
      {def !== null ? (
        <span data-param-default>
          default: <code style={{ color: 'var(--c-ink)' }}>{def}</code>
        </span>
      ) : null}
    </li>
  );
}

/**
 * The list itself, presentational: one row per command — `id`, kind, `run`
 * and its params, in registry order. Read-only, no actions.
 */
export function CommandsList({ commands }: { commands: readonly ProjectCommand[] }) {
  if (commands.length === 0) {
    return (
      <span className="text-[12px]" style={{ color: 'var(--c-subtle)' }} data-testid="commands-empty">
        {COMMANDS_EMPTY}
      </span>
    );
  }
  return (
    <div className="flex flex-col gap-1.5" data-testid="commands-list">
      {commands.map((c) => (
        <div
          key={c.id}
          className="flex flex-col gap-1 rounded-md px-3 py-2"
          style={{ background: 'var(--c-bg)', border: '1px solid var(--c-hair)' }}
          data-command={c.id}
        >
          <div className="flex items-center gap-3">
            <span className="text-[13px] font-medium" style={{ color: 'var(--c-ink)' }}>
              {c.id}
            </span>
            <span
              className="rounded px-1.5 py-0.5 text-[10.5px] font-medium uppercase tracking-wide"
              style={{ border: '1px solid var(--c-hair)', color: 'var(--c-subtle)' }}
              data-kind={c.kind}
            >
              {c.kind}
            </span>
            <code className="flex-1 truncate text-[12px]" style={{ color: 'var(--c-ink)' }} title={c.run}>
              {c.run}
            </code>
          </div>
          {c.params && c.params.length > 0 ? (
            <ul className="flex flex-col gap-0.5 pl-1" data-params>
              {c.params.map((p) => (
                <ParamItem key={p.name} param={p} />
              ))}
            </ul>
          ) : null}
        </div>
      ))}
    </div>
  );
}

/** The own element "Commands": the registry as GET /config answers it. */
function CommandsElement({ config }: ElementContext & { decl: SettingsElementDecl }) {
  return <CommandsList commands={commandsOf(config)} />;
}

export const PROJECT_COMMANDS_SETTINGS: SettingsContribution = {
  cards: [
    {
      anchor: 'commands',
      title: 'Commands',
      description: COMMANDS_CARD_NOTE,
      group: 'Project',
      weight: 60,
      owner: 'project-commands',
      scope: 'project',
      requires: [COMMANDS_SUBJECT],
    },
  ],
  elements: [
    {
      id: 'commands',
      card: 'commands',
      weight: 10,
      kind: 'custom',
      owner: 'project-commands',
      label: 'Commands',
      component: CommandsElement,
    },
  ],
};
