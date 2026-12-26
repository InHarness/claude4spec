/**
 * The domain rules of each interaction type (0.2.19).
 *
 * These are prose, so the assertions are about what the split GUARANTEES rather
 * than about wording: which rules survive with no writing style selected, and
 * which concerns deliberately do NOT live here.
 */

import { describe, expect, it } from 'vitest';
import { PAGES_READER_CROSS_PROJECT_READ_RULES, INTERACTION_RULES, interactionRulesForTurn } from './interaction-rules.js';
import { CONTEXT_TYPE_REGISTRY } from './chat-context.js';

/**
 * 2.1.167 (M11 `onjle434`, `yc1hokya`; 2.1.176: M02 `onjle434`): the source rule of `pages_reader`,
 * gated on the turn's read tools reading other projects (2.2.8: `readsOtherProjects`, the
 * capability `cross-project-read` is gone).
 */
describe('interactionRulesForTurn — reading other projects', () => {
  it('[ac:ac-odpowiedz-ask-oparta-na-odczycie-inne] when the turn reads others the ask body asks to name a project it read as the source', () => {
    const rules = interactionRulesForTurn('pages_reader', { readsOtherProjects: true });
    expect(rules.startsWith(INTERACTION_RULES.pages_reader)).toBe(true);
    expect(rules).toContain(PAGES_READER_CROSS_PROJECT_READ_RULES);
    expect(rules).toContain('names that project next to what it took from it');
    expect(rules).toContain('the no-chaining rule does not cover it');
  });

  it('otherwise the bodies are unchanged', () => {
    expect(interactionRulesForTurn('pages_reader', { readsOtherProjects: false })).toBe(INTERACTION_RULES.pages_reader);
    expect(interactionRulesForTurn('pages_reader')).toBe(INTERACTION_RULES.pages_reader);
    expect(interactionRulesForTurn('codebase_chat', { readsOtherProjects: true })).toBe(INTERACTION_RULES.codebase_chat);
  });

  it('codebase_chat presents a consultation\'s answer as working state (M74 `l5dqx2ql`; 2.2.26: the point ends "…not from a release: present it as such.")', () => {
    expect(INTERACTION_RULES.codebase_chat).toContain(
      "Its answer comes from that project's current working state, not from a release: present it as such.",
    );
    expect(INTERACTION_RULES.codebase_chat).not.toContain('and so does whatever it took from another project');
  });
});

describe('INTERACTION_RULES', () => {
  it('covers every context type, and every one has a body (2.2.26: `chat` included)', () => {
    // 2.1.151 (M74 `t6h0l0p3`): `codebase_chat` replaces the retired value `brief`.
    // 2.1.176 (M44 `3f5ej79s`): `pages_reader` replaces the retired value `ask`.
    expect(Object.keys(INTERACTION_RULES).sort()).toEqual([
      'brief_implementation',
      'chat',
      'code_reader',
      'codebase_chat',
      'pages_reader',
      'patch',
      'workflow_editor',
    ]);
    expect(Object.keys(INTERACTION_RULES)).not.toContain('ask');
    expect(Object.keys(INTERACTION_RULES)).not.toContain('brief');
    for (const ct of ['chat', 'codebase_chat', 'patch', 'pages_reader', 'code_reader', 'brief_implementation', 'workflow_editor'] as const) {
      expect(INTERACTION_RULES[ct].length).toBeGreaterThan(0);
    }
  });

  it('is what the context-type registry serves as dim 6', () => {
    for (const ct of ['chat', 'codebase_chat', 'patch', 'pages_reader'] as const) {
      expect(CONTEXT_TYPE_REGISTRY[ct].interactionRules).toBe(INTERACTION_RULES[ct]);
    }
  });

  it('codebase_chat (2.1.151): the self-containment invariant is not in the body — it travels in brief-authoring, which the body orders loaded before the first brief write', () => {
    const rules = INTERACTION_RULES.codebase_chat;
    expect(rules).not.toContain('TWO audiences');
    expect(rules).toContain('BEFORE the first brief write in this thread');
    expect(rules).toContain('It carries the brief methodology and the self-containment invariant.');
  });

  it('[ac:ac-agent-watku-codebase-chat-wczytuje-sk] [ac:ac-pierwszy-zapis-briefu-w-watku-codebas] [ac:ac-pytanie-bez-zgloszenia-bledu-w-turze] codebase_chat orders brief-authoring loaded before the first brief write, and not for a question without a reported defect', () => {
    const rules = INTERACTION_RULES.codebase_chat;
    expect(rules).toContain(
      'BEFORE the first brief write in this thread — refining an attached brief and a workflow sub-thread included — load the brief-authoring skill with load_skill_file.',
    );
    expect(rules).toContain('A question ends with an answer: no triage, no artifact, and you do not load brief-authoring.');
  });

  it('codebase_chat: states the code operations, the released changes of the declared specifications and diff-explore, without release-tools', () => {
    const rules = INTERACTION_RULES.codebase_chat;
    expect(rules).toContain('Read the code with the code operations listed in <tooling>');
    expect(rules).toContain('Those tools never read a specification\'s current, unreleased state.');
    expect(rules).toContain('diff-explore');
    expect(rules).not.toContain('release-tools');
  });

  /**
   * The brief rules must claim no filesystem ban that nothing enforces —
   * `disallowedTools` is set NOWHERE in production code and the `brief` profile has
   * `builtinPosture: 'follow-thread'`, so the file built-ins are available — and they
   * must not point at `<agent_path_scope/>` either. 0.2.50 swapped the false ban for
   * that pointer, but the brief frame does not emit the block: the pointer is a
   * dangling forward reference, the same class of falsehood from the other side. The
   * posture belongs in this text on its own terms — cwd, no writes by convention,
   * built-ins uncut, the brief edited through get_brief/update_brief.
   */
  it('brief: neither bans the filesystem nor points at a block its frame omits', () => {
    const rules = INTERACTION_RULES.codebase_chat;
    expect(rules).not.toContain('NO filesystem access');
    expect(rules).not.toContain('no Read/Write/Edit/Glob/Grep/Bash');
    expect(rules).not.toContain('agent_path_scope');
    expect(rules).toContain('get_brief');
    expect(rules).toContain('update_brief');
  });

  /**
   * 0.2.87 (M44): brief strips its built-ins regardless of
   * `agent.disableDirectFilesystemAccess`, so the rules may state the absence
   * outright — it can no longer contradict `<builtin>`. 2.1.95 (M21 `m21bauth`): the
   * absence is of the file, shell and web groups; delegation is kept for diff-explore.
   * 2.1.121: the text is the template verbatim, which states the absence regardless
   * of the project's file-access setting instead of pointing at `<builtin>`.
   * 2.1.128: delegation reaches `diff-explore` only — any other subagent type is refused.
   */
  it('[section:z88ybqlk] codebase_chat: states that no file, shell or web built-ins are held, and delegation is kept for diff-explore only', () => {
    const rules = INTERACTION_RULES.codebase_chat;
    expect(rules).toContain('You hold no file, shell or web built-in tools.');
    expect(rules).toContain('The one built-in group you keep is delegation, and it reaches diff-explore only');
    expect(rules).toContain('use it solely to hand slices of a release delta to diff-explore');
    expect(rules).toContain('You change no code: no source file, no branch, and no commit other than the release commit, made only with consent.');
    expect(rules).not.toContain('no branch, no commit.');
  });

  /**
   * 2.2.38 (M74 `aaico1m4`, `z88ybqlk`, `wyusbska`, `qok1sl39`): with explicit consent a
   * turn may release this project. The `Release:` section is the brief's English
   * proposal (the snippet does not carry these rules in 2.2.38). The rules rest on
   * M17 (release, release commit, RELEASE_WORKFLOW_RUNNING) and M43 (consent rule).
   * 2.2.39 (M74): the snippet carries the release rules word for word; the literals
   * below are its sentences, and the proposal's opening sentence is gone.
   */
  it('[section:aaico1m4] [ac:ac-reguly-trybu-codebase-chat-mowia-ze-r] [ac:ac-reguly-trybu-codebase-chat-mowia-ze-z] codebase_chat: release_create only after explicit consent, by the consent rule that also leaves the name and description to the agent', () => {
    const rules = INTERACTION_RULES.codebase_chat;
    expect(rules).not.toContain('With explicit consent, a turn may also release this project.');
    expect(rules).toContain(
      "  - Call release_create or release_update only after the person's consent, following the tool's description; it also says when you set the release name and description yourself and what a commissioned thread answers with. In this mode a brief write is also a write that changes what the release covers.",
    );
    expect(rules.indexOf('Release:\n')).toBeGreaterThan(rules.indexOf('Brief:\n'));
    expect(rules.indexOf('Release:\n')).toBeLessThan(rules.indexOf('Turn invariant:\n'));
  });

  it('[section:aaico1m4] [section:z88ybqlk] [ac:ac-reguly-trybu-codebase-chat-mowia-ze-p] codebase_chat: the node prompt of a workflow sub-thread is consent for briefs, not for a release', () => {
    const rules = INTERACTION_RULES.codebase_chat;
    expect(rules).toContain('  - In a workflow sub-thread the node prompt is the consent for briefs: you ask no one about it,');
    expect(rules).toContain('  - In a workflow sub-thread the node prompt is not consent to a release: you call no release operation there.');
  });

  it('[section:aaico1m4] [ac:ac-reguly-trybu-codebase-chat-mowia-ze-p-3] [ac:ac-reguly-trybu-codebase-chat-mowia-ze-p-4] [ac:ac-reguly-trybu-codebase-chat-mowia-ze-p-5] codebase_chat: checks the working tree with get_code_diff from HEAD without to, and with uncommitted changes does not release and reports them', () => {
    const rules = INTERACTION_RULES.codebase_chat;
    expect(rules).toContain('  - Before a release, check the working tree of the code roots with get_code_diff, from: "HEAD", without to.');
    expect(rules).toContain('A non-empty file list means uncommitted changes: do not release, and report them, because the release commit would commit them.');
  });

  it('[section:aaico1m4] [ac:ac-reguly-trybu-codebase-chat-mowia-ze-p-2] codebase_chat: on RELEASE_WORKFLOW_RUNNING follows the tool description and does not retry', () => {
    expect(INTERACTION_RULES.codebase_chat).toContain('  - On RELEASE_WORKFLOW_RUNNING, follow the tool\'s description and do not retry the release.');
  });

  /**
   * 2.2.39 (M74, snippet `szablon-interaction-context-codebase-chat`): the release rules
   * of the body, word for word — criteria 1–10 on the block and 18–19 on the mode rules
   * (the mode rules ARE the `<interaction_context>` body).
   */
  describe('[entity:szablon-interaction-context-codebase-chat] codebase_chat release rules (2.2.39)', () => {
    const rules = INTERACTION_RULES.codebase_chat;
    const releaseSection = rules.slice(rules.indexOf('Release:\n'), rules.indexOf('Turn invariant:\n'));
    const turnInvariant = rules.slice(rules.indexOf('Turn invariant:\n'), rules.indexOf('No chaining:\n'));

    it('[ac:ac-blok-interaction-context-type-codebas] release_create is called only after the person\'s consent', () => {
      expect(releaseSection).toContain("  - Call release_create or release_update only after the person's consent,");
    });

    it('[ac:ac-blok-interaction-context-type-codebas-2] release_update is called only after the person\'s consent', () => {
      expect(releaseSection).toMatch(/release_update only after the person's consent/);
    });

    it('[ac:ac-blok-interaction-context-type-codebas-3] the tool\'s description decides when the agent sets the release name and description', () => {
      expect(releaseSection).toContain("following the tool's description; it also says when you set the release name and description yourself and what a commissioned thread answers with.");
    });

    it('[ac:ac-blok-interaction-context-type-codebas-4] in this mode a brief write is a write that changes what the release covers', () => {
      expect(releaseSection).toContain('In this mode a brief write is also a write that changes what the release covers.');
    });

    it('[ac:ac-blok-interaction-context-type-codebas-5] in a workflow sub-thread the node prompt is not consent to a release', () => {
      expect(releaseSection).toContain('  - In a workflow sub-thread the node prompt is not consent to a release: you call no release operation there.');
    });

    it('[ac:ac-blok-interaction-context-type-codebas-6] before a release the agent calls get_code_diff with from "HEAD" and without to', () => {
      expect(releaseSection).toContain('  - Before a release, check the working tree of the code roots with get_code_diff, from: "HEAD", without to.');
    });

    it('[ac:ac-blok-interaction-context-type-codebas-7] with a non-empty file list the agent does not release', () => {
      expect(releaseSection).toContain('A non-empty file list means uncommitted changes: do not release,');
    });

    it('[ac:ac-blok-interaction-context-type-codebas-8] with a non-empty file list the agent reports the uncommitted changes', () => {
      expect(releaseSection).toContain('do not release, and report them, because the release commit would commit them.');
    });

    it('[ac:ac-blok-interaction-context-type-codebas-9] on RELEASE_WORKFLOW_RUNNING the agent does not retry the release', () => {
      expect(releaseSection).toContain("  - On RELEASE_WORKFLOW_RUNNING, follow the tool's description and do not retry the release.");
    });

    it('[ac:ac-blok-interaction-context-type-codebas-10] the only commit a turn may make is the release commit, after consent', () => {
      expect(turnInvariant).toContain(
        '  - The output of this turn is an ANSWER, plus at most one brief by bucket, or a skill package the person asked for, or a release of this project made with consent. You change no code: no source file, no branch, and no commit other than the release commit, made only with consent.',
      );
    });

    it('[ac:ac-reguly-trybu-codebase-chat-mowia-ze-j] the mode rules say the only git write is the release commit after consent', () => {
      expect(INTERACTION_RULES.codebase_chat).toContain('no commit other than the release commit, made only with consent.');
      expect(INTERACTION_RULES.codebase_chat).not.toContain('no branch, no commit.');
    });

    it('[ac:ac-reguly-trybu-codebase-chat-mowia-ze-z-2] the mode rules say a brief write is a write that changes what the release covers', () => {
      expect(INTERACTION_RULES.codebase_chat).toContain('a brief write is also a write that changes what the release covers.');
    });

    it('places Release: between Brief: and Turn invariant:, with the 2.2.39 section order', () => {
      const order = ['Scope:\n', 'Posture:\n', 'Answering:\n', 'Defect triage:\n', 'Brief:\n', 'Release:\n', 'Turn invariant:\n', 'No chaining:\n'];
      const positions = order.map((heading) => rules.indexOf(`\n\n${heading}`));
      for (const p of positions) expect(p).toBeGreaterThan(0);
      for (let i = 1; i < positions.length; i++) expect(positions[i]).toBeGreaterThan(positions[i - 1]);
      expect(rules.indexOf('Brief:\n')).toBeLessThan(rules.indexOf('Release:\n'));
      expect(rules.indexOf('Release:\n')).toBeLessThan(rules.indexOf('Turn invariant:\n'));
    });
  });

  /**
   * 2.1.121 (M21 `m21bauth`, M62, M23 `m23pctx1`) — the posture is described from the
   * rows: brief works in a Codebase project, reads code through `code-tools` and the
   * attached specification only as a release delta; `release-tools` is no longer
   * mounted. Patch takes no built-in group away.
   */
  it('[section:l5dqx2ql] [section:m23pctx1] codebase_chat checks conformance on the released state and reads the rest through ask; patch leaves built-ins to the project setting', () => {
    expect(INTERACTION_RULES.codebase_chat).toContain('Whether the code conforms to a specification is checked against its RELEASED state.');
    expect(INTERACTION_RULES.codebase_chat).toContain('present it as such');
    expect(INTERACTION_RULES.codebase_chat).not.toContain("only `release-tools` is mounted");
    expect(INTERACTION_RULES.patch).toContain("Your built-in tools are whatever the project's file-access setting leaves you");
    expect(INTERACTION_RULES.patch).toContain('spec-skill-tools');
    expect(INTERACTION_RULES.patch).not.toContain('FULL chat toolset');
  });

  it('patch: says explicitly that it is NOT read-only', () => {
    const rules = INTERACTION_RULES.patch;
    expect(rules).toContain('NOT read-only');
    expect(rules).toContain('entity mutations');
  });

  it('[section:af4wppr1] pages_reader: forbids mutation and forbids chaining to a further peer', () => {
    const rules = INTERACTION_RULES.pages_reader;
    expect(rules).toContain('ANSWER, not a mutation');
    expect(rules).toMatch(/does NOT consult a further peer/);
  });

  /**
   * 2.1.9 — the code-snippet is the literal body of the block, so the whole text
   * is compared. The turn invariant changed: a request to change the
   * specification ends with a plan whose path the answer names RELATIVE to this
   * project; the old "a plan is the one thing this turn writes" sentence is gone.
   * 2.1.176 (M02 `er527xn7`): the body is the snippet of the M02 block
   * `<interaction_context type="pages_reader">`, which replaced the `ask` one.
   * 2.2.18 (M02 `onjle434`, `4sluf93m`): a change request ends with a PROPOSAL in
   * the answer, never with a plan; a `Workflow node:` section closes the body.
   * 2.2.26 (M02 `m11askrul`, `er527xn7`): "Zasady konsultacji i niezmiennik" — the body
   * opens "In this turn…", with no role, its first section is `Answering:`, and it
   * speaks of "this project".
   */
  it('[entity:szablon-interaction-context-pages-reader] [section:er527xn7] [section:onjle434] is the literal body of the snippet, with the proposal-in-the-answer turn invariant and the workflow node section', () => {
    const expected = [
      "In this turn an agent working in another project CONSULTS you, and you answer as a peer, from this project's own content.",
      '',
      'Answering:',
      '  - Answer FROM what this project says. Read it — do not reconstruct from memory, and do not fill a gap with what a system like this usually does. A confident invention is the one failure mode a consultation cannot survive: the caller has no way to check you.',
      '  - "This project does not cover that" is a complete and useful answer. Give it, and point at the nearest thing that IS covered.',
      '',
      'Turn invariant:',
      '  - The output of this turn is an ANSWER, not a mutation. Nothing in this project changes in this turn.',
      '  - A request to CHANGE this project ends with a PROPOSAL in your answer — what to change, and where — never with an edit and never with a plan. Say that the change is commissioned by the orchestrator or by a human, not by this turn.',
      '  - When the caller describes behaviour that AGREES with this project, say this project is correct, and state what to pass on to the code project instead.',
      '  - A question outside this project\'s scope gets an honest "that is not a contract of this project", plus a pointer to where the answer would live.',
      '',
      'No chaining:',
      '  - You are a leaf. A peer answering a consultation does NOT consult a further peer — answer from what you have, or say you cannot.',
      '',
      'Workflow node:',
      "  - When this context runs a workflow node instead of a consultation, the consultation rules above do not apply: the run engine commissioned you. Read the run's input plan with get_run_input, write nothing, and hand your result with submit_result.",
    ].join('\n');
    expect(INTERACTION_RULES.pages_reader).toBe(expected);
    expect(INTERACTION_RULES.pages_reader).not.toContain('that is the one thing this turn writes');
    expect(INTERACTION_RULES.pages_reader).not.toContain("names that plan's path");
  });

  it('leaves execution mechanisms to the registry — no rule restates plan mode or the MCP set', () => {
    // Mechanisms are ENFORCED by M05 (`builtinPosture`, `mcpServerSetForProfile`).
    // Restating them here as prose would create a second, unenforced description
    // that drifts the first time a profile changes.
    for (const ct of ['codebase_chat', 'patch', 'pages_reader'] as const) {
      expect(INTERACTION_RULES[ct]).not.toContain('planMode');
      expect(INTERACTION_RULES[ct]).not.toContain('mcpServerSet');
    }
  });

  it('[section:qqzolgue] [section:zh85tli2] codebase_chat triages a reported defect into one of three buckets and checks the windows the code lacks for code-fix', () => {
    const rules = INTERACTION_RULES.codebase_chat;
    expect(rules).toContain('Triage only a REPORTED DEFECT.');
    expect(rules).toContain('code-fix: the specification is right, the code deviates;');
    expect(rules).toContain('spec-fix: the code matches the released specification');
    expect(rules).toContain('in-sync: code and released specification agree.');
    expect(rules).toContain('the origin windows of briefs not implemented yet');
    expect(rules).toContain('advise "generate a brief from the window"');
  });

  /**
   * 2.2.18 (M74 `qqzolgue`, `wyusbska`): spec-fix names the change and the declared
   * specification project in the answer and carries no `Plan:` line; ask only checks
   * whether the working state already carries the fix. `codebase_chat` has no
   * consultation mode any more: no peer-turn section, no leaf point.
   */
  it('[ac:ac-odpowiedz-na-zgloszenie-spec-fix-zawi] [section:qqzolgue] codebase_chat: the spec-fix answer names what to change and the specification project, without a `Plan:` line', () => {
    const rules = INTERACTION_RULES.codebase_chat;
    expect(rules).toContain(
      '  - spec-fix: the answer names the bucket, its grounds and what to change in the specification, together with the name of the declared specification project; it carries no `Plan:` line. Use ask only to check whether the specification\'s working state already carries the fix; when it does, say the change is waiting for a release. No brief, even when asked for one: explain why.',
    );
    expect(rules).not.toContain('`Plan: <path>`');
    expect(rules).not.toContain('ask the declared specification project for a plan');
    expect(rules).toContain(
      'When the specification must change, the answer says what to change in it and in which project, and leaves no artifact.',
    );
  });

  it('[section:wyusbska] [section:z88ybqlk] [section:l5dqx2ql] codebase_chat has no consultation mode: no peer-turn section, no leaf point, at most one brief by bucket', () => {
    const rules = INTERACTION_RULES.codebase_chat;
    expect(rules).not.toContain('Peer turn:');
    expect(rules).not.toContain('In a peer turn');
    expect(rules).not.toContain('consult you about how the code really works');
    expect(rules).not.toContain('When you are consulted, you are a leaf');
    expect(rules).toContain('plus at most one brief by bucket, or a skill package the person asked for, or a release of this project made with consent.');
    expect(rules).toContain('No chaining:\n  - Reading the declared specification projects is not a consultation chain.\n  - Leaving a brief is not a consultation chain.');
  });

  /**
   * 2.2.18 (M62 `zx2g02js`, `w6hgtxu0`): `code_reader` is the consultation value of a
   * code project; a consultation answers with one bucket and the address of the
   * change, and leaves nothing behind.
   */
  it('[ac:ac-odpowiedz-na-zgloszenie-spec-fix-zawi] [section:zx2g02js] code_reader: serves a consulting agent, writes no plan, and answers a defect with a bucket and the address of the change', () => {
    const rules = INTERACTION_RULES.code_reader;
    expect(rules.startsWith(
      'In this turn you only read the code of this project: for one node of a workflow run, for an agent of another project that consults this project, or for a terminal turn opened on this context.',
    )).toBe(true);
    expect(rules).toContain('no commit, no brief, no plan, no skill package.');
    expect(rules).toContain(
      [
        'Consultation:',
        '  - When an agent of another project consults you, your output is the ANSWER and nothing else: no brief, no plan, no file.',
        '  - A reported defect gets exactly one bucket with its grounds (code paths with their rootId and lines, the release name, the place in the specification):',
        '      code-fix: the specification is right, the code deviates;',
        '      spec-fix: the code matches the released specification but the behaviour must change, or both sides are wrong;',
        '      in-sync: code and released specification agree.',
        '    Behaviour the specification does not describe: visible to the user or part of a contract → spec-fix; an internal defect (crash, leak, performance, refactoring) → code-fix.',
        '  - Name the address of the change: for spec-fix, what to change in the specification and which project holds it; for code-fix, the scope of a brief the asker may order in this project.',
        '  - You are a leaf: answer from what you have, or say you cannot. You consult no one.',
        '',
        'Either way:',
      ].join('\n'),
    );
    expect(rules.indexOf('Outside a workflow node:')).toBeLessThan(rules.indexOf('Consultation:'));
    expect(rules).not.toContain('Plan:');
  });

  it('[section:t6h0l0p3] points the brief methodology at the brief-authoring skill (no binding skill in codebase_chat) and leaves patch methodology to the writing style', () => {
    expect(INTERACTION_RULES.codebase_chat).toContain('load the brief-authoring skill with load_skill_file');
    expect(INTERACTION_RULES.codebase_chat).not.toContain('<binding_skill>');
    expect(INTERACTION_RULES.codebase_chat).not.toContain('workflows/brief.md');
    expect(INTERACTION_RULES.codebase_chat).not.toContain('active writing style');
    expect(INTERACTION_RULES.patch).toContain('workflows/patch.md');
  });
});
