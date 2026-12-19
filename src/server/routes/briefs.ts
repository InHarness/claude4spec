import { Router, type Request, type Response } from 'express';
import type { BriefCreateRequest, BriefResponse } from '../../shared/entities.js';
import type { BriefService } from '../services/brief.js';
import type { ChatService } from '../services/chat.js';
import { chatArtifact } from '../services/chat-artifacts.js';
import { DomainError } from '../services/tags.js';
import { pinArtifactThread } from '../services/artifact-pin.js';

/**
 * M21 — brief creation stays outside the M36 generic artifact family (the
 * brief itself notes: "Endpointy, które pozostają w slice'ach konsumentów" —
 * POST /api/briefs is the one brief-specific creation flow that doesn't
 * generalize). Everything else (list/detail/versions/content/frontmatter/
 * threads) moved to `GET/PUT/PATCH/POST /api/artifacts/brief/*` — see
 * `routes/artifacts.ts`.
 *
 * 2.1.27 — `post-api-briefs` (tag `m21`) carries its DTOs structurally: the
 * request is `BriefCreateRequest` (`brief-create-request`), the 200 response
 * is `BriefResponse` (`brief-response`), both typed on the handler below.
 * The route is also where the initial thread comes from: `create_brief`
 * (`BriefService.createBrief`) writes the brief file only and opens no thread,
 * so this route composes the file write with the one pin of M36
 * (`pinArtifactThread`, 2.2.8 `m36bind01`) — a new top-level thread with
 * `brief_path` set, whose context-type value follows from the row cells (the
 * value with `briefs` in `self` and `Wątek: brief_path`), with no turn started
 * (M21 `47opytlw`). `contextTypes` are this project's registry values; absent
 * (rigs) = every row.
 */
export function briefsRouter(
  briefs: BriefService,
  chat: ChatService,
  contextTypes?: readonly string[],
): Router {
  const router = Router();

  // POST /api/briefs — create
  router.post(
    '/',
    async (
      req: Request<Record<string, string>, { data: BriefResponse }, BriefCreateRequest | undefined>,
      res: Response<{ data: BriefResponse }>,
      next,
    ) => {
      try {
        // Typed as the request DTO, but read defensively: the wire is untrusted,
        // so every field's runtime type is checked below before it is used.
        const body: BriefCreateRequest = req.body ?? {};
        // 2.1.121 (M21 `evyvs198`): the origin is optional. Present ⇒ a brief
        // from a release window of an attached specification; absent ⇒ a brief
        // from a conversation. Its shape is checked by `createBrief`, so an
        // in-process caller cannot bypass it; here only "an object or nothing".
        if (
          body.origin !== undefined &&
          body.origin !== null &&
          (typeof body.origin !== 'object' || Array.isArray(body.origin))
        ) {
          throw new DomainError(
            'VALIDATION',
            'origin must be an object { specProjectId, fromReleaseName, toReleaseName, roots? }',
          );
        }
        // 0.2.94: the body, when the caller already has one. Only its TYPE is
        // checked here — the "non-empty after trim" refusal lives in
        // `createBrief`, next to the write it has to happen before, so an
        // in-process caller cannot bypass it (same split as `roots`).
        if (body.content !== undefined && typeof body.content !== 'string') {
          throw new DomainError('VALIDATION', 'content must be a string');
        }
        // 0.1.69 / 2.1.27: `createBrief` is file-only — it opens no thread — and
        // this route composes the file write with `pinArtifactThread`, the M36
        // pin (2.2.8 `m36bind01`), so the UI "New brief" action and `c4s create-brief` still get their initial thread.
        // `additionalPrompt` is a client concern (appended to the first user message after redirect), not
        // persisted server-side.
        const { briefPath, origin } = await briefs.createBrief({
          origin: body.origin ?? undefined,
          // Verbatim, and `undefined` stays `undefined`: a missing body and an
          // empty one are different requests, and only the first is legal.
          content: body.content,
          suffix: typeof body.suffix === 'string' ? body.suffix : undefined,
        });
        // The title names the window when there is one, else the file.
        const threadTitle =
          origin === null
            ? `Brief: ${briefPath}`
            : origin.from === null
              ? `Initial brief: ${origin.to}`
              : `Brief: ${origin.from} → ${origin.to}`;
        // 0.2.94: the initial thread is opened in BOTH variants, `content` or not
        // — it is the anchor the `brief-detail` shell renders around, not a
        // request to write anything. No turn is started here in either case.
        // 2.1.151 (M21 `47opytlw`) / 2.2.8 (M36 `m36bind01`): a top-level thread
        // with `brief_path` set — no `parentThreadId`, so it is listed in the
        // brief's threads and counters — founded by the same pin as
        // `POST /api/artifacts/brief/:path/threads`.
        const { id: initialThreadId } = pinArtifactThread(chat, 'brief', briefPath, threadTitle, contextTypes);
        // Odpowiedz to pelny `BriefResponse` — ten sam ksztalt co detal briefu,
        // plus `threads`. Watek zalozony wyzej jest top-level, wiec konsument
        // (okno tworzenia briefu w interfejsie) bierze go jako `threads[0].id`;
        // osobne pole na id watku nie istnieje. `c4s create-brief` bierze z
        // odpowiedzi tylko `path` i `hash`; `runAgent` briefu nie zaklada
        // (2.1.151), wiec tej trasy nie wola.
        const brief = await briefs.getBrief(briefPath, { full: true });
        const listed = chat.listThreadsByArtifact({
          threadColumn: chatArtifact('brief').threadColumn,
          path: briefPath,
          limit: 20,
          offset: 0,
        });
        // Kolejnosc listy to `updated_at DESC, id DESC`, a `updated_at` ma
        // rozdzielczosc sekundy — brief odtworzony pod ta sama sciezka (wiersze
        // chat_thread przezywaja skasowany plik) moglby wystawic na threads[0]
        // stary watek. Id z przypiecia jest jednoznaczne, wiec ten
        // watek wychodzi na czolo listy.
        const threads = [
          ...listed.filter((t) => t.id === initialThreadId),
          ...listed.filter((t) => t.id !== initialThreadId),
        ];
        const data: BriefResponse = { ...brief, threads };
        res.json({ data });
      } catch (err) {
        next(err);
      }
    },
  );

  return router;
}
