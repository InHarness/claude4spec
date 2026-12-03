import { createInterface, type Interface } from 'node:readline/promises';
import type { GitIdentity } from '../server/services/git.js';
import {
  questionsWithoutTerminal,
  StartCancelledError,
  type FoundingPlaceAnswer,
  type OutsideProjectAnswer,
  type StartQuestions,
} from '../server/workspace/start-rule.js';

/**
 * 2.1.112 (M01 `r7ozfsa9`, `k0rzeclx`; M31 `sgthrajg`): WHEN the start's
 * questions are asked, and what replaces them.
 *
 *  - The questions are asked before listen and only in an interactive terminal.
 *  - `--yes` takes the default answer of every question without asking — the
 *    start runs with no question at all — except creating a repository, whose
 *    consent is `--init-repo`; a question with no default (the git identity, the
 *    choice of a workspace) refuses the start (`GIT_IDENTITY_MISSING`,
 *    `AMBIGUOUS_WORKSPACE`).
 *  - `--init-repo` is the consent to create a repository without the question,
 *    also in a terminal.
 *  - Without a terminal and without `--yes` a question refuses the start
 *    `TTY_REQUIRED` (the choice of a workspace: `AMBIGUOUS_WORKSPACE`).
 *
 * The content of the questions, their defaults and the result of each answer
 * are the registry's (`start-rule.ts`). Ctrl-C or the end of input at a
 * question cancels the start: nothing on disk or in the registry changes.
 */

/** The terminal a start asks in. */
export interface PromptIO {
  /** Ask one line; resolves with the answer, rejects `StartCancelledError` when the user cancels. */
  ask(question: string): Promise<string>;
  /** A line of context printed before a question. */
  say(line: string): void;
}

export interface StartPromptOptions {
  yes: boolean;
  initRepo: boolean;
  /** The process has an interactive terminal. */
  interactive: boolean;
}

/** The start's questions for these flags: asked in `io`, or answered by the flags. */
export function startQuestions(opts: StartPromptOptions, io?: PromptIO): StartQuestions {
  const flags = questionsWithoutTerminal({ yes: opts.yes, initRepo: opts.initRepo });
  if (!opts.interactive || opts.yes || io === undefined) return flags;
  return {
    async repository(dir) {
      if (opts.initRepo) return true;
      io.say(`${dir} lies in no git repository, and claude4spec works only on one.`);
      return askYesNo(io, 'Create a git repository here? [Y/n] ', true);
    },
    async gitIdentity(dir) {
      io.say(`Creating the repository in ${dir} needs a git identity, and git has none configured.`);
      io.say('It is written to that repository\'s config only.');
      const name = await askNonEmpty(io, 'Author name: ');
      const email = await askNonEmpty(io, 'Author email: ');
      return { name, email } satisfies GitIdentity;
    },
    async foundingPlace(root, here) {
      io.say(`Where should the workspace be founded?`);
      return askChoice<FoundingPlaceAnswer>(io, [
        ['root', `the repository root ${root}`],
        ['here', `here, ${here}`],
        ['cancel', 'cancel'],
      ], 'root');
    },
    async outsideProject(projectDir, ctx) {
      io.say(`${projectDir} is a project of no workspace.`);
      // M31 `sgthrajg`: no conversion for a `codebase` project, nor for one whose
      // repository this start created (its files are untracked).
      return askChoice<OutsideProjectAnswer>(io, [
        ['global', 'open it globally — register it in workspace default'],
        ...(ctx.convertible
          ? [['convert', 'convert it into a workspace with its home in this repository'] as const]
          : []),
        ['cancel', 'cancel'],
      ], 'global');
    },
    async convertTarget(projectDir, defaultTarget) {
      // M31 `udmmamcq` / `sgthrajg`: the second confirmation, with the target to change.
      io.say(`Converting moves .claude4spec/ and the page roots of ${projectDir} into a subdirectory,`);
      io.say('with git history; the rest of the repository stays in its root. Nothing is committed.');
      let target = (await io.ask(`Target directory relative to the repository root [Enter = ${defaultTarget}]: `)).trim();
      if (target === '') target = defaultTarget;
      const go = await askYesNo(io, `Convert the project into ${target}/ ? [y/N] `, false);
      return go ? target : null;
    },
    async chooseWorkspace(projectDir, candidates) {
      io.say(`${projectDir} is a project of several workspaces. Which one should open?`);
      return askChoice<string>(io, candidates.map((c) => [c, c] as const), undefined);
    },
  };
}

async function askYesNo(io: PromptIO, question: string, dflt: boolean): Promise<boolean> {
  for (;;) {
    const a = (await io.ask(question)).trim().toLowerCase();
    if (a === '') return dflt;
    if (a === 'y' || a === 'yes') return true;
    if (a === 'n' || a === 'no') return false;
    io.say('  answer y or n');
  }
}

async function askNonEmpty(io: PromptIO, question: string): Promise<string> {
  for (;;) {
    const a = (await io.ask(question)).trim();
    if (a !== '') return a;
    io.say('  an answer is required');
  }
}

/**
 * A numbered choice. Enter takes `dflt`; without a default an empty answer is
 * asked again. An option is chosen by its number or its value.
 */
async function askChoice<T extends string>(
  io: PromptIO,
  options: ReadonlyArray<readonly [T, string]>,
  dflt: T | undefined,
): Promise<T> {
  options.forEach(([value, label], i) => {
    io.say(`  ${i + 1}) ${label}${value === dflt ? ' (default)' : ''}`);
  });
  const range = options.length === 1 ? '1' : `1-${options.length}`;
  const prompt = dflt !== undefined ? `Choose [${range}, Enter = ${options.findIndex(([v]) => v === dflt) + 1}]: ` : `Choose [${range}]: `;
  for (;;) {
    const a = (await io.ask(prompt)).trim();
    if (a === '' && dflt !== undefined) return dflt;
    const n = Number(a);
    if (Number.isInteger(n) && n >= 1 && n <= options.length) return options[n - 1]![0];
    const byValue = options.find(([v]) => v === a);
    if (byValue) return byValue[0];
    io.say(`  choose one of ${range}`);
  }
}

/** Whether this process has an interactive terminal to ask in. */
export function hasInteractiveTerminal(
  stdin: { isTTY?: boolean } = process.stdin,
  stdout: { isTTY?: boolean } = process.stdout,
): boolean {
  return stdin.isTTY === true && stdout.isTTY === true;
}

/**
 * The process terminal as a `PromptIO`: questions on stderr (stdout stays the
 * start's own output), answers from stdin. The interface opens on the first
 * question; `close()` releases stdin once the start is past its questions.
 */
export function terminalPromptIO(
  input: NodeJS.ReadableStream = process.stdin,
  output: NodeJS.WritableStream = process.stderr,
): PromptIO & { close(): void } {
  let rl: Interface | undefined;
  let abort: AbortController | undefined;
  const open = (): Interface => {
    if (rl !== undefined) return rl;
    rl = createInterface({ input, output, terminal: (output as { isTTY?: boolean }).isTTY === true });
    // Ctrl-C or the end of input at a question cancels the start.
    rl.on('SIGINT', () => abort?.abort());
    rl.on('close', () => abort?.abort());
    return rl;
  };
  return {
    async ask(question) {
      const r = open();
      abort = new AbortController();
      try {
        return await r.question(question, { signal: abort.signal });
      } catch {
        output.write('\n');
        throw new StartCancelledError();
      } finally {
        abort = undefined;
      }
    },
    say(line) {
      output.write(`${line}\n`);
    },
    close() {
      rl?.close();
      rl = undefined;
    },
  };
}
