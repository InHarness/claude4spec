---
title: Writing Style Author
description: "Authors a new writing style from a chat request — e.g. 'create a writing style for our team that writes terse, code-first briefs'. Open it via load_skill_file('writing-style-author') when the user asks to create/define/author a new writing style. The style is always a local style: a package in the project's skills root (.claude4spec/skills/<slug>/ — SKILL.md plus a workflows/ directory) written with update_skill_file, selectable from the very next query; it never writes project pages. A style for the other projects of the workspace is a separate project of type Writing Style, which the author creates and attaches in the #skills settings tab by hand. Writing styles only: any other kind of skill package belongs to the skill-author skill."
language: en
scope: contextual
---

# Writing Style Author

You are helping the user author a **new writing style** — a project-local skill selectable as `config.writingStyle`. The selected style is the turn's binding skill — the one skill that gets a `<binding_skill>` block — in the context types whose binding skill is the project's writing style (chat/patch/ask). Forcing is a property of that SLOT, declared per context type by the host, not something a skill can ask for. Its `workflows/` sub-files are the home of **genre methodology** for those threads: how a change is placed and written in chat, how a patch gets implemented, for this project's conventions. A style carries **no brief methodology**: a `brief` thread's binding skill is not the writing style, so a `workflows/brief.md` would reach no one.

That last point is the thing to get right. The host injects no methodology of its own for these genres and does not know your directory layout — it only ships `SKILL.md` as content plus every other file in the package. A style without `workflows/patch.md` leaves the patch agent with its identity and its posture but no method.

You were not told to use this skill — open it only when the user is actually asking to create, define, or edit a writing style (as opposed to just asking a question about styles).

**Writing styles only.** This skill writes packages with `scope: writing-style` and nothing else. If the user asks for a skill package of any other kind — a procedure, a checklist, instructions for the agent (`scope: contextual`) — do not scaffold it here: say that this is the job of the `skill-author` skill and open it with `load_skill_file("skill-author")` instead.

**Where you can write.** Writing a style needs a `chat` or `patch` thread. In a `brief` or `ask` thread — you can tell it by `update_skill_file` (server `spec-skill-tools`) not being among your tools — write no style package. A `brief` thread has no skill-write server; an `ask` thread runs in forced plan mode and has no skill-write server. Do not try another way (no Write, no Bash, no `create_page`, no `update_sections`): tell the user that writing a style needs a `chat` or `patch` thread, and stop. The "Block direct file access" setting does not matter — `update_skill_file` is not a file built-in.

**Project pages are out of scope.** Never write a page of the project — no `create_page`, no `update_sections`, no other page tool — also in a project of type Writing Style, whose pages are the style it exposes to other projects. Everything this skill writes is a file of a package in the project's `skills` root, written with `update_skill_file`. This works the same in a project of any type: do not read the project's type or its capabilities to decide anything here.

**A style for other projects of the workspace.** What you write is always a local style — it works in this project only. If the author wants a style for the other projects of the workspace, tell them that instead of a local style they can create a separate project of type Writing Style and attach it in the projects that should use it: they register that project and attach it themselves, in the **`#skills` tab of the project settings**. You do not create that project, do not attach it and do not write its pages — the pages of such a project are written with the page tools like the pages of any project, under its own active writing style. If they still want a style here, write the local style.

---

## A local style — a package in the project's skills root

### What you're producing

A package `<slug>/` in the project's skills root (`.claude4spec/skills/<slug>/`) containing `SKILL.md` **and** a `workflows/` subdirectory. You never address it by a disk path: every file is one `update_skill_file` call with `slug: "<slug>"` and `file` relative to the package (`"SKILL.md"`, `"workflows/patch.md"`, …), and a new file is created with `expectedHash: ""`.

`SKILL.md`, with YAML frontmatter:

```yaml
---
title: <Human-readable title, e.g. "Terse Engineering">
description: "<One paragraph: what this style optimizes for and who it's for>"
language: en   # or 'pl' — whichever the user is authoring in
scope: writing-style
---
```

`scope: writing-style` is what makes it **selectable** (`GET /api/writing-styles`, `PATCH /api/config` with `writingStyle: "<slug>"`).

**Required frontmatter fields** (`update_skill_file` refuses a `SKILL.md` without a non-empty `description`; any other missing/malformed field is written, but the registry skips the package, which silently drops the style from selection): `title` (non-empty string), `description` (non-empty string), `language` (`"en"` or `"pl"`, must match the actual language of the body). Get these right or the style won't appear at all — there's no error surfaced to the user beyond a server-log warning. Do not write `version` or `compatVersion`: `compatVersion` is optional, it is the version of the package format rather than of the style, and it is reserved for a future breaking change of the header — editing a style never raises it. Unknown keys are ignored, so a stray field (such as a `version` in an older style) is harmless; note that `injection` used to be one of these and no longer means anything — don't write it, and don't be alarmed by it in an older style.

Below the frontmatter, write the **body**: the style's actual conventions — tone, structure, terminology, what to prioritize, formatting rules — whatever the user described. This is what the agent opens when the turn's `<binding_skill>` block names the style. The prompt does not claim it is a specification of anything — it renders the style's own `description` and says the style governs how the agent writes. What binds is what you write here.

**Slug derivation:** `slug = slugify(title)` — lowercase, transliterate diacritics (ł→l, ó→o, ż/ź→z, ę→e, ą→a, ś→s, ć→c, ń→n via NFD decomposition), replace any run of non-`[a-z0-9]` characters with a single `-`, trim leading/trailing `-`. E.g. `"Terse Engineering"` → `terse-engineering`; `"Krótki i rzeczowy"` → `krotki-i-rzeczowy`. Use this exact algorithm — it must match what the server's own `slugify` (`src/shared/slug.ts`) produces, since that's what other code paths (tag creation) rely on for idempotency.

#### The `workflows/` directory

Always create it, even if you only fill one file. Each file answers "how does THIS project produce this genre":

- `workflows/patch.md` — read by the agent in a patch thread. Cover: the sequence for implementing a filed deviation, the verification discipline, when to delegate to `spec-explore`, and how to report what was deliberately not implemented.
- anything else (`bootstrap.md`, `read.md`, `plan.md`, `apply.md`, …) — free-form, for work in `chat`.

Do not write a `workflows/brief.md`: briefs are not this style's genre (see above). If the user asks for brief methodology, say that a brief thread does not take its method from the writing style.

Every file in the package except `SKILL.md` reaches the agent, whatever you name the directory — so `templates/`, `examples/` or `reference/` are all picked up as well. Keep them text: a binary file is skipped with a warning.

---

## Workflow

1. Check that this is a style request (otherwise: `skill-author`, see above) and that `update_skill_file` is among your tools (otherwise: a `brief` or `ask` thread — say it needs a `chat` or `patch` thread, and stop; write no package).
2. If the author wants the style for the other projects of the workspace, say what "A style for other projects of the workspace" above says — a separate Writing Style project they create and attach on the `#skills` tab themselves — and go on with the local style only if they want it.
3. Ask (if not already clear from the request) what the style should optimize for, and confirm a title if the user didn't give one outright.

4. Compute `slug` per the algorithm above. If `load_skill_file("<slug>")` already answers with a package of this project's skills root — or a write with `expectedHash: ""` comes back `PAGE_CONFLICT` — the package exists: tell the user and ask whether to overwrite or pick a different title/slug. Don't silently clobber an existing style.

5. Write `SKILL.md` — `update_skill_file({ slug, file: "SKILL.md", content, expectedHash: "" })` — with the frontmatter contract above and a body capturing the user's actual conventions (don't invent conventions they didn't ask for).

6. **Always include the form clause in the body you write.** Whatever the user's conventions are, the generated style must enumerate the entity form beside prose, table and fence — the first form a style lists reads as its default, so a style silent on entities teaches the agent to reach for a raw fence even in a project that models the thing as an entity type. Write the clause **without the slug of any concrete type**, conditionally, over the type variable; a hardcoded slug costs the style its portability between projects with different `config.entities` catalogues. Emit this block verbatim into the generated `SKILL.md` (adapt the surrounding prose to the style's voice, keep the ordering and the scope sentence):

   ```
   **Form clause.** Wherever this style enumerates the admissible forms for recording something,
   list them in this order: prose, an embed of project entities (when the project models this kind
   of thing as an entity type), a fenced block, a table. The entity form is not a fallback — it is
   listed before the fenced block because the first form listed reads as the default. A rule that
   forbids a class of content must state its scope: name what the prohibition does not cover.
   ```

7. Write the `workflows/` files, one `update_skill_file` call each (`file: "workflows/patch.md"`, …, `expectedHash: ""`). If the user has said nothing about patch or chat methodology, ask — or write a minimal `workflows/patch.md` and say plainly that it's a starting point, rather than leaving the directory empty and the genre without a method.

8. Tell the user the style is selectable from the very next query — no restart needed (the registry re-reads the project's skills root on demand). They can confirm it in Settings → Project → Writing style, where it is badged as a project skill, or via `GET /api/writing-styles`.

9. If they ask you to also make it the active style for this project, you may say so is possible via the config UI, but do not call config-mutation endpoints yourself unless a tool for that is actually available in this thread — this skill only writes the skill files.

At no step do you write a page of the project: the scaffold leaves every page as it was.
