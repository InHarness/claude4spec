import { Agent } from 'undici';
import { ASK_TURN_TIMEOUT_MS } from '../../shared/agent-turn.js';
import {
  AgentError,
  encodeArtifactPath,
  getJson,
  healthCheck,
  patchJson,
  postJson,
  resolveServer,
} from './http.js';
import type { ReasoningLevel } from './models.js';

/**
 * 0.2.13 — address resolution, the health-check and the JSON verbs moved to
 * `./http.ts`. They are no longer agent-specific: every `server-delegating`
 * command uses them. Re-exported here so the two transports that import them
 * from this module (`src/bin/c4s/commands/agent.ts`, `src/server/mcp/c4s-tools.ts`)
 * keep working, and so `AgentError` stays one class rather than two.
 */
export {
  AgentError,
  encodeArtifactPath,
  healthCheck,
  patchJson,
  postJson,
  resolveServer,
} from './http.js';
export type { AgentErrorCode } from './http.js';

/**
 * `runAgent(...)` — single source of truth for the headless turn flow.
 *
 * Wolany przez dwa transporty: CLI binarke (`src/bin/c4s/commands/agent.ts`
 * + jej alias `ask.ts`) i in-process MCP server (`src/server/mcp/c4s-tools.ts`).
 * Cztery deterministyczne kroki: resolve project → health-check tozsamosci
 * serwera → create-thread (context-specific) → run-turn.
 *
 *   await runAgent({ message: '...', contextType: 'chat' })
 *   await runAgent({ message: '...', consultation: true })          // peer consult — the peer picks the value
 *   await runAgent({ message: '...', contextType: 'ask' })          // an `ask` thread opened directly, not a consultation
 *   await runAgent({ message: '...', server: 'http://other:4501', threadId: '...' })
 *   await runAgent({ message: '...', contextType: 'brief', briefPath: '...' })   // attach-mode
 *   await runAgent({ message: '...', contextType: 'brief' })                     // create-mode
 *   await runAgent({ message: '...', planPath: 'auth-refactor.md' })             // attach planu
 *   await runAgent({ message: '...', contextType: 'patch', patchPath: 'v1-to-v2-drift.md' }) // attach patcha
 *
 * Dla `contextType='brief'` tryb rozstrzyga `briefPath`: podany → attach, brak
 * → create. Plik briefu powstaje w kroku 3, PRZED tura: `runAgent` nie startuje
 * tury na nieistniejacym artefakcie i zaden tool wewnatrz tury go nie zaklada.
 */

/**
 * 2.1.88 (M11 `m11dcore`): any value of the target project's context-type
 * registry. The registry lives on the server, so this side does not enumerate
 * it: a value outside it, or one without `Wejście: nowy wątek` that has no
 * artifact route here, is refused by `POST /api/threads` and surfaces as
 * `INVALID_ARGS`.
 */
export type AgentContextType = string;

/*
 * 2.1.108 (M11 `m11dcore`, M05 `rwyp2283`) — `runAgent` assigns no default model
 * and no default reasoning level. An absent `model`/`effort` is left out of the
 * run-turn body: the SERVER resolves the default on the first turn of a thread and
 * the turn-1 value on a continuation (`server/routes/reasoning.ts`). Nor does this
 * side map a level onto the adapter's configuration — that mapping is server-side.
 */

export interface AgentParams {
  message: string;
  /**
   * 2.1.0: `id` projektu z rejestru. Brak → walk-up z cwd (tylko powierzchnia
   * CLI; kanal `mcp` wymaga go zawsze). Wymagane, gdy podano `server`.
   */
  project?: string;
  /**
   * M31: workspace selector. On `cli` it disambiguates an id present in N
   * workspaces; on `mcp`/`internal` it is the workspace `project` is resolved in
   * (the caller passes its own when the tool input names none).
   */
  workspace?: string;
  /**
   * 2.1.53 — the channel the call arrived on. Default `'cli'`: the 0/1/N rule over
   * every workspace. `'mcp'`/`'internal'` resolve `project` in `workspace` only
   * and never raise PROJECT_NOT_FOUND / AMBIGUOUS_*.
   */
  channel?: 'cli' | 'mcp' | 'internal';
  /** Nadpisuje ADRES serwera peera (nie projekt); wymaga `project` (inaczej INVALID_ARGS). */
  server?: string;
  /**
   * Wartosc rejestru typow kontekstu projektu. Pominieta → wartosc z `Wejscie:
   * domyslny`, rozstrzygana przez serwer. Ignorowana gdy podano `threadId`.
   */
  contextType?: AgentContextType;
  /**
   * 2.1.88 (M11 `m11dcore`) — konsultacja peera (`c4s ask`, `c4s-tools.ask`):
   * bez `threadId` zaklada u peera watek konsultacji (`POST /api/threads` z
   * `entry: "consultation"`), a wartosc wybiera peer z `Wejscie: konsultacja`
   * swojego rejestru. Wyklucza `contextType`, `briefPath`, `planPath`, `patchPath`.
   */
  consultation?: boolean;
  /** Kontynuacja istniejacego watku u peera; pomija create-thread. */
  threadId?: string;
  /**
   * Attach-mode dla `contextType='brief'` — otwiera watek na istniejacym
   * briefie; jego OBECNOSC rozstrzyga tryb (podany → attach, brak → create).
   */
  briefPath?: string;
  planPath?: string; // attach planu (`--plan`): nowy watek chat na istniejacym planie;
                     // wyklucza threadId, briefPath i contextType inny niz 'chat';
                     // zamkniete dla narzedzia MCP c4s-tools.ask
  /**
   * 2.1.74 — attach patcha (`--patch`): nowy watek `patch` zakotwiczony w
   * istniejacym patchu. Sciezka wzgledna w korzeniu `patches` — ta sama, ktora
   * zwracaja `c4s create-patch` i `c4s list-patches`; przedrostek
   * `.claude4spec/patches/` jest zdejmowany. Wymaga `contextType='patch'`;
   * wyklucza `threadId`, `briefPath` i `planPath`.
   */
  patchPath?: string;

  /**
   * Create-payload — wylacznie dla `contextType='brief'`. W CALOSCI opcjonalny,
   * symetrycznie do `effort`: trybu nie wlacza zadne z tych pol, tylko BRAK
   * `briefPath`. `runAgent({ message, contextType: 'brief' })` bez niczego
   * wiecej jest poprawnym wywolaniem — brief wobec stanu biezacego.
   *
   * 2.1.121 (M21 `evyvs198`): pochodzenie jest opcjonalne. `specProjectId`
   * podane = brief z okna wydanych release'ow tej specyfikacji (`toReleaseName`
   * wymagane); pominiete = brief z rozmowy, bez okna — patrz
   * {@link buildBriefCreateBody}.
   */

  /** Specyfikacja pochodzenia (id z rejestru workspace'u). Pominiete = brief bez pochodzenia. */
  specProjectId?: string;
  /** Poczatek okna pochodzenia. Pominiete → `from: null` (od poczatku specyfikacji). Wymaga `specProjectId`. */
  fromReleaseName?: string;
  /** Koniec okna pochodzenia. Wymagany przy `specProjectId`, bez niego niedozwolony. */
  toReleaseName?: string;
  /** Korzenie stron specyfikacji w pochodzeniu. Wymaga `specProjectId`. */
  roots?: string[];
  suffix?: string;
  /**
   * Model tury — alias z listy wystawianej przez `GET /api/chat/config` peera
   * (kazdy projekt publikuje wlasna). Pominiety → pole `model` nie idzie w zadaniu,
   * a model rozstrzyga serwer (domyslny w nowym watku, z tury 1 przy kontynuacji).
   */
  model?: string;
  /**
   * Poziom reasoning tury, z pelnego zbioru M05 (`REASONING_LEVELS`: off, low,
   * medium, high, max). Pominiety → pole `effort` nie idzie w zadaniu, a poziom
   * rozstrzyga serwer (domyslny w nowym watku, z tury 1 przy kontynuacji). `off`
   * to jawna wartosc i idzie jak kazda inna.
   */
  effort?: ReasoningLevel;
  /**
   * `'final'` (default) → terse `{ threadId, answer }` (ostatnia wiadomosc asystenta).
   * `'full'` → dodatkowo `messages: AgentMessage[]` — wszystkie wiadomosci tury
   * (+ reasoning), zebrane w jednym batchu PO turze (nie live; ten sam
   * niestreamingowy endpoint `/ask`).
   */
  output?: 'final' | 'full';
}

/**
 * Pojedyncza wiadomosc tury — strukturalny podzbior `chat_message` zwracanego
 * przez `POST /api/threads/:id/ask`. Wypelniany tylko dla `output: 'full'`.
 */
export interface AgentMessage {
  role: string;
  content: string;
  toolName?: string | null;
  subagentTaskId?: string | null;
}

export interface AgentResult {
  threadId: string;
  answer: string;
  /** Populated only for `contextType='brief'` create-mode calls — the freshly minted brief's path. */
  briefPath?: string;
  /** Populated only when `output === 'full'`. */
  messages?: AgentMessage[];
}

export async function runAgent(params: AgentParams): Promise<AgentResult> {
  const message = params.message;
  if (!message || !message.trim()) {
    throw new AgentError('INVALID_ARGS', 'message is required');
  }
  // No defaults here: an absent value stays absent in the request (see above).
  const model = params.model;
  const effort = params.effort;
  const output: 'final' | 'full' = params.output ?? 'final';

  // --- walidacja argumentow — PRZED discovery -----------------------------
  // Blad argumentow musi wrocic jako blad argumentow. Gdy ta walidacja stala za
  // `resolveServer`, `--ct brief --brief <p> --from <r>` konczyl sie
  // `SERVER_NOT_RUNNING` przy zgaszonym serwerze — diagnoza nie tego problemu.
  // Cala ta czesc jest offline, wiec idzie przed odkryciem serwera.
  const ct: AgentContextType | undefined = params.contextType;
  if (params.consultation) {
    // The consultation value is the PEER's to decide (M11 `m11dcore`): the caller
    // names no value and no artifact route.
    const named = [
      params.contextType !== undefined ? 'contextType' : null,
      params.briefPath !== undefined ? 'briefPath' : null,
      params.planPath !== undefined ? 'planPath' : null,
      params.patchPath !== undefined ? 'patchPath' : null,
    ].filter((x): x is string => x !== null);
    if (named.length > 0) {
      throw new AgentError(
        'INVALID_ARGS',
        `a consultation takes no context (${named.join('/')}): the peer picks the value of its turn`,
      );
    }
  }
  /** Cialo `POST /api/briefs` policzone z gory — tu zyje walidacja okna. */
  let briefCreateBody: Record<string, unknown> | undefined;
  let briefAttach = false;
  /** Trasa dowiazania watku planu (bez `apiBase`), policzona z gory. */
  let planAttachPath: string | undefined;
  /** Trasa dowiazania watku patcha (bez `apiBase`), policzona z gory. */
  let patchAttachPath: string | undefined;
  if (params.patchPath !== undefined) {
    // Wykluczenia sprawdzane PRZED galezia planu i `threadId`, zeby kazda para
    // z `--patch` dostala ten sam komunikat niezaleznie od kolejnosci galezi.
    const others = [
      params.threadId ? 'threadId' : null,
      params.briefPath !== undefined ? 'briefPath' : null,
      params.planPath !== undefined ? 'planPath' : null,
    ].filter((x): x is string => x !== null);
    if (others.length > 0) {
      throw new AgentError(
        'INVALID_ARGS',
        `patchPath does not go with ${others.join('/')} (pass only one of patchPath, threadId, briefPath, planPath)`,
      );
    }
    if (params.contextType !== 'patch') {
      throw new AgentError(
        'INVALID_ARGS',
        `patchPath founds a patch thread; it requires contextType 'patch' (got '${params.contextType ?? 'chat'}')`,
      );
    }
    const windowFlags = briefWindowFlagsPresent(params);
    if (windowFlags.length > 0) {
      throw new AgentError(
        'INVALID_ARGS',
        `patchPath does not go with the brief window arguments (${windowFlags.join('/')})`,
      );
    }
    patchAttachPath = attachRoute('patch', params.patchPath);
  }
  if (params.planPath !== undefined) {
    // Tryb planu ZAWSZE zaklada nowy watek `chat` — kontynuacja, brief ani inny
    // kontekst nie maja z nim sensu. Sprawdzane przed galezia `threadId`, bo ta
    // po cichu wygrywa z reszta argumentow.
    if (params.threadId) {
      throw new AgentError('INVALID_ARGS', 'planPath does not go with threadId (a plan attach always creates a new thread)');
    }
    if (params.briefPath) {
      throw new AgentError('INVALID_ARGS', 'planPath does not go with briefPath');
    }
    if (params.contextType && params.contextType !== 'chat') {
      throw new AgentError(
        'INVALID_ARGS',
        `planPath creates a chat thread; contextType '${params.contextType}' does not go with it`,
      );
    }
    const windowFlags = briefWindowFlagsPresent(params);
    if (windowFlags.length > 0) {
      throw new AgentError(
        'INVALID_ARGS',
        `planPath does not go with the brief window arguments (${windowFlags.join('/')})`,
      );
    }
    planAttachPath = attachRoute('plan', params.planPath);
  }
  if (!params.threadId) {
    // 2.1.88: no closed enumeration here — the project's registry is the
    // server's; an empty value is the only thing refused offline.
    if (ct !== undefined && !ct.trim()) {
      throw new AgentError('INVALID_ARGS', 'contextType must not be empty');
    }
    if (ct === 'patch' && patchAttachPath === undefined) {
      // 2.1.74: watek patcha zaklada sie wylacznie na istniejacym patchu.
      throw new AgentError(
        'INVALID_ARGS',
        'a patch thread is founded only on an existing patch: pass patchPath (or threadId to continue one)',
        'pass --patch <path>',
      );
    }
    if (ct === 'brief') {
      // Predykat trybu ma JEDEN warunek: `briefPath` podany → attach, brak →
      // create. Zadne pole create-payloadu nie jest wymagane, wiec nie ma
      // mutexu do pilnowania — `briefPath` razem z flaga okna to po prostu
      // sprzecznosc argumentow. Walidacja mieszka TUTAJ, nie w CLI: `runAgent`
      // jest wspolna biblioteka obu transportow.
      if (params.briefPath) {
        const windowFlags = briefWindowFlagsPresent(params);
        if (windowFlags.length > 0) {
          throw new AgentError(
            'INVALID_ARGS',
            `briefPath (attach) does not go with the window arguments (${windowFlags.join('/')})`,
          );
        }
        briefAttach = true;
      } else {
        briefCreateBody = buildBriefCreateBody(params);
      }
    }
  }

  // --- discovery + health-check tozsamosci --------------------------------
  const { baseUrl, apiBase, workspaceName } = await resolveServer({
    project: params.project,
    workspace: params.workspace,
    server: params.server,
    ...(params.channel ? { channel: params.channel } : {}),
  });
  await healthCheck(baseUrl, apiBase, workspaceName);

  // --- create-thread (context-specific) — pomijany dla threadId ----------
  let threadId: string;
  let mintedBriefPath: string | undefined;
  /** Rodzaj artefaktu, na ktorym ten przebieg zalozyl watek (`--plan`/`--patch`). */
  let attachedKind: 'plan' | 'patch' | undefined;
  if (params.threadId) {
    threadId = params.threadId;
  } else if (briefCreateBody) {
    // Create-mode: mint a new brief (file + initial thread) in one call.
    let created: Record<string, unknown>;
    try {
      created = await postJson(`${apiBase}/briefs`, briefCreateBody);
    } catch (err) {
      throw await briefOutsideRegistry(apiBase, err);
    }
    threadId = pickCreatedBriefThreadId(created);
    mintedBriefPath = typeof created.path === 'string' ? created.path : undefined;
  } else if (briefAttach) {
    // M36: watki briefu zyja w generycznej rodzinie artefaktow. `encodeArtifactPath`
    // zamiast recznego split/encode — samo `encodeURIComponent` przepuszcza `..`,
    // ktore URL resolution sklada zanim request opusci proces (patrz http.ts).
    const encoded = encodeArtifactPath(params.briefPath as string);
    const created = await postJson(`${apiBase}/artifacts/brief/${encoded}/threads`, {});
    threadId = pickThreadId(created);
  } else if (planAttachPath !== undefined) {
    // Ta sama generyczna trasa dowiazania co brief; dla `kind=plan` serwer
    // zaklada watek `chat` (plan_mode = 0) z `plan_path`. Plan `applied: true`
    // nie jest odrzucany.
    threadId = await postAttach('plan', `${apiBase}${planAttachPath}`);
    attachedKind = 'plan';
  } else if (patchAttachPath !== undefined) {
    // Ta sama generyczna trasa dowiazania; dla `kind=patch` (binding anchor)
    // serwer zaklada NOWY watek `patch` z `patch_path`. Patch `applied: true`
    // nie jest odrzucany — trasa tego nie sprawdza i CLI tez nie.
    threadId = await postAttach('patch', `${apiBase}${patchAttachPath}`);
    attachedKind = 'patch';
  } else if (params.consultation) {
    // 2.1.88 (M05 `6vum1iqz`): the consultation entry — the peer picks the value
    // with `Wejście: konsultacja` and records the thread's origin. A peer without
    // one answers 422 PROJECT_WITHOUT_CONSULTATION, propagated as is.
    const created = await postJson(`${apiBase}/threads`, { entry: 'consultation' });
    threadId = pickThreadId(created);
  } else {
    // The generic create-thread route takes every value with `Wejście: nowy
    // wątek`; no value → the project's `Wejście: domyślny`. A refused value
    // (outside the registry, or one founded only on an artifact) is the
    // caller's argument error.
    let created: Record<string, unknown>;
    try {
      created = await postJson(`${apiBase}/threads`, ct !== undefined ? { context_type: ct } : {});
    } catch (err) {
      if (err instanceof AgentError && err.code === 'VALIDATION') {
        throw new AgentError('INVALID_ARGS', err.message, err.hint ?? 'pass a value of the project registry');
      }
      throw err;
    }
    threadId = pickThreadId(created);
  }

  // --- run-turn (generyczny po context_type) ------------------------------
  // Long peer turns are legitimate — this is the one postJson call that must
  // not be bounded by undici's default 300s headers/body timeout.
  let result: Record<string, unknown>;
  try {
    result = await postJson(
      `${apiBase}/threads/${encodeURIComponent(threadId)}/ask`,
      {
        message,
        ...(model !== undefined ? { model } : {}),
        ...(effort !== undefined ? { effort } : {}),
      },
      { dispatcher: runTurnDispatcher },
    );
  } catch (err) {
    // Watek na planie/patchu juz istnieje — wznowienie to `--thread`, nie kolejne
    // `--plan`/`--patch` (to dolozyloby nastepny watek na artefakcie).
    if (attachedKind && err instanceof AgentError) {
      throw new AgentError(
        err.code,
        err.message,
        `the ${attachedKind} thread was created; resume it with: c4s agent "<msg>" --thread ${threadId}`,
        { threadId },
      );
    }
    throw err;
  }
  const answer = typeof result.answer === 'string' ? result.answer : '';
  const outThreadId = typeof result.threadId === 'string' ? result.threadId : threadId;
  const out: AgentResult = { threadId: outThreadId, answer };
  if (mintedBriefPath) {
    out.briefPath = mintedBriefPath;
  }
  if (output === 'full') {
    out.messages = Array.isArray(result.messages) ? (result.messages as AgentMessage[]) : [];
  }
  return out;
}

/** The artifact kinds `c4s agent` attaches a new thread to by path. */
type AttachKind = 'plan' | 'patch';

/** Each kind's root prefix, stripped when given, and its not-found code. */
const ATTACH_KINDS: Record<AttachKind, { prefix: RegExp; notFound: string }> = {
  plan: { prefix: /^(\.\/)?\.claude4spec\/plans\//, notFound: 'PLAN_NOT_FOUND' },
  patch: { prefix: /^(\.\/)?\.claude4spec\/patches\//, notFound: 'PATCH_NOT_FOUND' },
};

/**
 * 2.1.74 — the attach route of a plan or patch thread, relative to the project's
 * API base: `/artifacts/<kind>/<path>/threads`. The path is relative to the
 * kind's root — exactly what the CLI's list/create commands print — and goes in
 * untransformed; only a leading `.claude4spec/plans/` (`.claude4spec/patches/`)
 * is stripped. An empty path is `INVALID_ARGS`, a traversing one too (via
 * `encodeArtifactPath`).
 */
function attachRoute(kind: AttachKind, artifactPath: string): string {
  const normalized = artifactPath.replace(ATTACH_KINDS[kind].prefix, '');
  if (!normalized.trim()) {
    throw new AgentError('INVALID_ARGS', `${kind}Path is required (got an empty value)`);
  }
  return `/artifacts/${kind}/${encodeArtifactPath(normalized)}/threads`;
}

/**
 * POSTs the attach route and answers the new thread's id. A 404 from the route
 * (the server says `PLAN_NOT_FOUND` / `PATCH_NOT_FOUND`) becomes `NOT_FOUND`,
 * the family's only code for an unknown address.
 */
async function postAttach(kind: AttachKind, url: string): Promise<string> {
  let created: Record<string, unknown>;
  try {
    created = await postJson(url, {});
  } catch (err) {
    if (err instanceof AgentError && (err.code === ATTACH_KINDS[kind].notFound || err.code === 'NOT_FOUND')) {
      throw new AgentError('NOT_FOUND', err.message, err.hint);
    }
    throw err;
  }
  return pickThreadId(created);
}

/**
 * Node's global `fetch` (undici) defaults to a 300s `headersTimeout`/`bodyTimeout`
 * — too short for the run-turn call (`POST /api/threads/:id/ask`), which blocks
 * for the entire duration of a peer's agent turn and can legitimately run for
 * many minutes. `AbortSignal.timeout()` can only *shorten* a request, not lift
 * undici's default cap, so a dedicated dispatcher is required for that one call.
 */
const runTurnDispatcher = new Agent({
  headersTimeout: ASK_TURN_TIMEOUT_MS,
  bodyTimeout: ASK_TURN_TIMEOUT_MS,
});

function pickThreadId(created: Record<string, unknown>): string {
  // `POST /api/threads` → `{ id }`; `POST /api/artifacts/brief/.../threads` → `{ threadId }`.
  const id = created.threadId ?? created.id;
  if (typeof id !== 'string' || !id) {
    throw new AgentError('AGENT_ERROR', 'create-thread response had no thread id');
  }
  return id;
}

/**
 * `POST /api/briefs` odpowiada pelnym `BriefResponse`; watek zalozony razem z
 * plikiem jest top-level (`parent_thread_id IS NULL`), wiec siedzi w `threads[0]`.
 * Banki transagenta maja rodzica i do `threads[]` nie wchodza — dlatego akurat
 * ta droga `threads[0].id` jest kontraktem, a `run_transagent` nie.
 */
function pickCreatedBriefThreadId(created: Record<string, unknown>): string {
  const threads = created.threads;
  const first = Array.isArray(threads) ? (threads[0] as { id?: unknown } | undefined) : undefined;
  const id = first?.id;
  if (typeof id !== 'string' || !id) {
    throw new AgentError(
      'AGENT_ERROR',
      'POST /api/briefs response carried no initial thread (threads[0].id)',
    );
  }
  return id;
}

/** Ktore argumenty okna podal wolajacy — nazwy do komunikatu bledu attach/create. */
function briefWindowFlagsPresent(params: AgentParams): string[] {
  const present: string[] = [];
  if (params.specProjectId !== undefined) present.push('specProjectId');
  if (params.fromReleaseName !== undefined) present.push('fromReleaseName');
  if (params.toReleaseName !== undefined) present.push('toReleaseName');
  if (params.roots !== undefined) present.push('roots');
  if (params.suffix !== undefined) present.push('suffix');
  return present;
}

/**
 * 2.1.121 (cli-command `agent`, M44 `1j39ajh8`): `brief` is a value of the
 * registry only in a project with the capability `briefs` (a Codebase project).
 * In any other project (a specification included) there is no brief route, so a
 * refused create is re-read against the project's capability set: without
 * `briefs` it is the caller's argument error, `INVALID_ARGS` — the value is
 * outside the project's context type registry. Any other failure is returned as
 * it came, and so is the original one when the config cannot be read.
 */
async function briefOutsideRegistry(apiBase: string, err: unknown): Promise<unknown> {
  if (!(err instanceof AgentError)) return err;
  let capabilities: unknown;
  try {
    capabilities = ((await getJson(`${apiBase}/config`)) as { capabilities?: unknown } | null)?.capabilities;
  } catch {
    return err;
  }
  if (Array.isArray(capabilities) && !capabilities.includes('briefs')) {
    return new AgentError(
      'INVALID_ARGS',
      "contextType 'brief' is not a value of this project's context-type registry (the project has no briefs)",
      'brief threads live in a Codebase project; pass --ct with a value of this project',
    );
  }
  return err;
}

/**
 * Create-payload → cialo `POST /api/briefs` (2.1.121, cli-command `agent`):
 *
 * | wywolanie                  | body                                                   |
 * |----------------------------|--------------------------------------------------------|
 * | `spec` + `from` + `to`     | `{ origin: { specProjectId, fromReleaseName, toReleaseName } }` |
 * | `spec` + `to`              | `{ origin: { specProjectId, fromReleaseName: null, toReleaseName } }` |
 * | brak `spec`                | `{}` — brief bez pochodzenia                           |
 *
 * `from`/`to`/`roots` bez `spec` i `spec` bez `to` — `INVALID_ARGS`, zanim
 * zaadresujemy serwer. Okna otwartego do stanu biezacego nie ma.
 */
function buildBriefCreateBody(params: AgentParams): Record<string, unknown> {
  const { specProjectId, fromReleaseName, toReleaseName, roots, suffix } = params;

  if (specProjectId === undefined) {
    const stray = [
      fromReleaseName !== undefined ? 'fromReleaseName' : null,
      toReleaseName !== undefined ? 'toReleaseName' : null,
      roots !== undefined ? 'roots' : null,
    ].filter((x): x is string => x !== null);
    if (stray.length > 0) {
      throw new AgentError(
        'INVALID_ARGS',
        `${stray.join(', ')} without specProjectId: the window and the roots belong to an origin in a specification`,
        'pass --spec <projectId>',
      );
    }
    return { ...(suffix !== undefined ? { suffix } : {}) };
  }
  if (toReleaseName === undefined) {
    throw new AgentError(
      'INVALID_ARGS',
      'specProjectId without toReleaseName: the origin of a brief requires the end of its window',
      'pass --to <release>',
    );
  }
  return {
    origin: {
      specProjectId,
      fromReleaseName: fromReleaseName ?? null,
      toReleaseName,
      ...(roots !== undefined && roots.length > 0 ? { roots } : {}),
    },
    ...(suffix !== undefined ? { suffix } : {}),
  };
}
