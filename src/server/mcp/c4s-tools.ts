import { createMcpServer, mcpTool, type CapturedMcpServer } from '../plugin-runtime/index.js';
import { z } from 'zod';
import { toolError, toolFailure } from '../operations/envelope.js';
import { AccessDeniedError } from '../access/access-denied.js';
import { runAgent, AgentError } from '../../core/agent/run-agent.js';
import { REASONING_LEVELS } from '../../core/agent/models.js';

/**
 * `c4s-tools` — cross-cutting in-process MCP server expozujacy peer-consult
 * jako narzedzie MCP. Jeden tool `ask`, mountowany per request (jak `plan-tools`).
 *
 * Motywacja: `plan_mode=true` desugaruje sie do `disallowedToolGroups:
 * ['file-write','shell']`, czyli Bash jest zdjety i agent nie moglby zawolac
 * binarki `c4s ask`. Grupy dotycza WYLACZNIE built-inow — MCP nie podlega temu
 * filtrowi w ogole — wiec `mcp__c4s-tools__ask` dziala w plan_mode i poza nim,
 * bez zdejmowania bana na Bash. (Jedyna twarda bramka na powierzchni MCP to
 * profil `context_type`; patrz `operations/profile-gate.ts`.)
 *
 * Prawie stateless — wzorem `plan-tools` (gdzie `threadId` jest ambient z
 * closure) fabryka domyka jedynie `callerWorkspace`: domyslny workspace, w
 * ktorym dziala wolajacy agent. Pozostale parametry (peer, threadId, model)
 * celuja w **innego** peera i przychodza jako input.
 *
 * 2.1.53 — `callerWorkspace` to workspace procesu serwera, ktory obsluguje
 * wywolanie. Bez `workspace` peer jest rozwiazywany WYLACZNIE w nim (kanal `mcp`,
 * bez reguly 0/1/N), wiec `id` obecne tez w innym workspace'ie nie daje
 * AMBIGUOUS_*. Jawny `input.workspace` to jedyna droga do peera spoza tego
 * workspace'u — przelacznik, nie dezambiguator. PROJECT_NOT_FOUND i AMBIGUOUS_*
 * naleza wylacznie do kanalu `cli`.
 *
 * Pozostale parametry (peer, threadId, model, effort) celuja w innego peera i
 * przychodza jako input. 2.1.108: narzedzie nie ma wlasnych domyslnych ani
 * mapowania poziomu na konfiguracje adaptera — pominiety `model`/`effort` nie
 * idzie w zadaniu, a rozstrzyga go serwer peera.
 *
 * 0.1.79: tool zablokowany do READ-ONLY, a `output: 'final'` zwraca terse
 * `{ threadId, answer }`. Parametry `contextType` i `brief` usuniete z wejscia.
 * 2.1.88 (M11 `m11dcore`): narzedzie nie wpisuje wartosci typu kontekstu —
 * `runAgent({ consultation: true })` zaklada u peera watek konsultacji
 * (`entry: "consultation"`), a wartosc z `Wejscie: konsultacja` wybiera peer.
 * Peer bez takiej wartosci odmawia kodem `PROJECT_WITHOUT_CONSULTATION`.
 */
/**
 * 2.1.9 — the `description` of the `c4s-tools-ask` entity, verbatim: the
 * entity carries exactly the text that goes into the tool definition. The
 * change of this release: the peer never edits its pages or entities, and a
 * request for a change ends as a plan on the peer's side whose path the answer
 * names — so the tool no longer tells the caller not to ask for one.
 * 2.1.89: only a consultation that can plan leaves one; a peer whose
 * consultation cannot plan (a Codebase project's `code_reader`) only answers.
 * 2.1.151 (M11 `onjle434`, M74 `z88ybqlk`): a code project never plans — asked
 * about a mismatch it names the bucket (`code-fix`, `spec-fix`, `in-sync`) and
 * leaves a brief only on `code-fix` at the caller's explicit request.
 */
export const ASK_TOOL_DESCRIPTION =
  "Consult another claude4spec specification synchronously. Sends `message` to the peer project's agent, blocks until the peer's turn completes, and returns the peer's final answer. Use it when the current task needs context that lives in a different spec — a cross-spec contract, how the other side models something, the peer's domain knowledge. The peer answers read-only: it never edits the peer's pages or entities. To get a change into the peer's specification — including a project you use as a skill — ask for it: if the peer's consultation can plan, it leaves a plan on its side and the answer names that plan's path. A code project never plans: asked about a mismatch, it names the bucket (`code-fix`, `spec-fix` or `in-sync`) and leaves a brief only on `code-fix` when you explicitly ask for one, naming the brief's path; on `spec-fix` it leaves nothing — the plan is yours to make. Nothing changes on the peer's side until its author applies the plan or implements the brief. Do not use it to orchestrate work inside the current specification. Peers are listed in `<workspace_projects/>`; address one with `project` — its `id` exactly as listed there. Pass `workspace` only to reach a peer in another workspace. `server` is an explicit peer server URL, valid only together with `project`: it replaces the address, never the project. Pass `threadId` to continue an earlier conversation with that peer — it always refers to a thread on the peer side; omit it to start a fresh peer thread. The answer comes back collapsed: only the last assistant message of the peer's turn, without intermediate text and tool-call history, which stay on the peer. Nothing streams — the call returns once, at the end. `model` and `effort` apply to the peer's turn only.";

/**
 * 2.2.8 (M11 `c9fiknse`, brief §5.5) — what the caller's turn adds to the tool:
 * the access evaluation of `consultations:dispatch` toward the peer, the first
 * refusal of a consultation. It throws `ACCESS_DENIED` (`AccessDeniedError`)
 * before anything reaches the peer, so the peer's own
 * `PROJECT_WITHOUT_CONSULTATION` comes only after it. `outsideWorkspace` = the
 * peer is addressed by another `workspace` or by `server`: no relation entry,
 * the cell's mode in the caller's type decides. Absent (rigs, the external
 * channel) = nothing is evaluated here.
 */
export interface C4sToolsOptions {
  readonly admitConsultation?: (project: string, outsideWorkspace: boolean) => void;
}

export function buildC4sToolsServer(callerWorkspace?: string, options: C4sToolsOptions = {}): CapturedMcpServer {
  const ask = mcpTool(
    'ask',
    ASK_TOOL_DESCRIPTION,
    {
      message: z.string().describe('Question/prompt for the peer spec.'),
      project: z
        .string()
        .describe("The peer project's `id`, exactly as <workspace_projects/> lists it. Not a path, not a name."),
      workspace: z
        .string()
        .optional()
        .describe("Another workspace to resolve `project` in; omitted = this server's workspace."),
      server: z
        .string()
        .optional()
        .describe('Peer server address override (e.g. its publicUrl). Valid only together with `project`.'),
      threadId: z.string().optional().describe('Continue an existing peer thread.'),
      /**
       * Pass-through STRING, deliberately not `z.enum(ALLOWED_MODELS)`.
       *
       * The enum was rejecting an unknown alias at the MCP schema boundary, as
       * an input-validation error. The declared contract is that an unknown
       * model reaches the peer and comes back as `AGENT_ERROR` — the runtime
       * refuses it with its own vocabulary, which is the only side that knows
       * what it can actually run. Deriving the enum from `ALLOWED_MODELS` did
       * not fix that: it is the right catalog, refusing at the wrong layer, with
       * the wrong code.
       */
      model: z
        .string()
        .optional()
        .describe(
          "Peer turn model alias. Omitted: the peer server's default model on a new thread, the thread's " +
            "first-turn model on a continuation. The selectable list is the peer's own, published by its " +
            'GET /api/chat/config. Resume-immutable. Passed through unvalidated here; a value the peer does ' +
            'not offer fails on the peer side.',
        ),
      effort: z
        .enum(REASONING_LEVELS)
        .optional()
        .describe(
          "Reasoning level for the peer turn. Omitted: the peer server's default level on a new thread, " +
            "the thread's first-turn level on a continuation. `off` is an explicit value — a turn without " +
            'thinking — and the peer refuses it for an adaptive-only model. Resume-immutable.',
        ),
    },
    async (input) => {
      // 2.1.0 — refused LOCALLY, before anything reaches a peer. There is no
      // walk-up here: the server process's cwd is not a project, so `project`
      // is mandatory in the `mcp` channel (optional only on the CLI).
      const message = typeof input.message === 'string' ? input.message : '';
      const project = typeof input.project === 'string' ? input.project.trim() : '';
      if (message.trim() === '') return toolError('INVALID_ARGS', '`message` must not be empty');
      if (project === '') {
        return toolError('INVALID_ARGS', '`project` is required', "pass the peer's `id` from <workspace_projects/>");
      }
      const explicitWorkspace = typeof input.workspace === 'string' ? input.workspace : undefined;
      const server = typeof input.server === 'string' ? input.server : undefined;
      try {
        // 2.2.8 (M11 `c9fiknse`): the refusal order — first the access evaluation
        // of `consultations:dispatch` toward the peer (`ACCESS_DENIED`), only
        // then the peer's target condition (`PROJECT_WITHOUT_CONSULTATION`).
        if (options.admitConsultation) {
          const outsideWorkspace =
            server !== undefined || (explicitWorkspace !== undefined && explicitWorkspace !== callerWorkspace);
          options.admitConsultation(project, outsideWorkspace);
        }
        const result = await runAgent({
          message,
          project,
          // Jawny input siega gdzie indziej; bez niego — workspace tego serwera.
          workspace: explicitWorkspace ?? callerWorkspace,
          channel: 'mcp',
          server,
          threadId: typeof input.threadId === 'string' ? input.threadId : undefined,
          // Schema (z.enum) waliduje wartosci w runtime; `input` jest luzno typowany,
          // wiec zawezamy dla TS (effort wymaga cast do unii). Pominiete → undefined,
          // a `runAgent` nie wpisuje pola do zadania.
          model: typeof input.model === 'string' ? input.model : undefined,
          effort:
            typeof input.effort === 'string' ? (input.effort as (typeof REASONING_LEVELS)[number]) : undefined,
          // The consultation entry: the peer picks the value; terse output.
          consultation: true,
          output: 'final',
        });
        return {
          content: [{ type: 'text' as const, text: JSON.stringify(result) }],
        };
      } catch (err) {
        // `ACCESS_DENIED` carries `details { level, cell, target, hint }` (M77 `3wkpfj2n`).
        if (err instanceof AccessDeniedError) return toolFailure(err);
        // The shared envelope — flat `{ error, code, hint }`, per item 3. The
        // default code stays `AGENT_ERROR` rather than `INTERNAL`: a peer turn
        // that failed is not this server faulting.
        const code = err instanceof AgentError ? err.code : 'AGENT_ERROR';
        const message = err instanceof Error ? err.message : String(err);
        const hint = err instanceof AgentError ? err.hint : undefined;
        return toolError(code, message, hint);
      }
    },
  );

  return createMcpServer({
    name: 'c4s-tools',
    tools: [ask],
  });
}
