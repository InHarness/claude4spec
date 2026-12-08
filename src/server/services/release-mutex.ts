/**
 * 2.1.47 (M17 L2 `g4rsukyw`) — the release mutex, one per project.
 *
 * Every operation that assigns versions to a release takes it: `createRelease`
 * (with its commit-on-release) and the shadow acceptance — and holds it from
 * the transaction to the end of the commit. 2.1.125: `updateRelease` assigns
 * no versions (work enters the next release) and never takes it. On a taken
 * mutex an operation WAITS, the way release operations wait for the
 * repository lock. The order is fixed: the release mutex BEFORE the
 * repository lock, so there is no deadlock.
 *
 * It exists because the repository lock does not cover the release
 * transaction: without it a release created from another thread during an
 * acceptance would take the shadow's version rows, and its file would ride in
 * the acceptance commit.
 *
 * Keyed by the project's directory and kept in the process, like the
 * repository lock — a rebuild of the project context (a new `ReleaseService`)
 * must not hand out a second, free mutex while the first one's holder runs.
 */

import nodePath from 'node:path';

export class ReleaseMutex {
  private tail: Promise<void> = Promise.resolve();

  /** Wait for the mutex, run `fn`, release it whether `fn` resolves or rejects. */
  run<T>(fn: () => Promise<T>): Promise<T> {
    const turn = this.tail.then(fn);
    // The next waiter starts after this one settles, never on its rejection.
    this.tail = turn.then(
      () => undefined,
      () => undefined,
    );
    return turn;
  }
}

const mutexes = new Map<string, ReleaseMutex>();

/** The release mutex of the project rooted at `cwd`. */
export function releaseMutexFor(cwd: string): ReleaseMutex {
  const key = nodePath.resolve(cwd);
  let mutex = mutexes.get(key);
  if (!mutex) {
    mutex = new ReleaseMutex();
    mutexes.set(key, mutex);
  }
  return mutex;
}

/**
 * 2.1.121 (M17 `g4rsukyw`): the fixed order of a multi-project operation's
 * mutexes — the projects' directories, resolved, without duplicates,
 * ascending by path. Two operations sharing a project take its mutex in the
 * same place of the same order, so they never deadlock.
 */
export function releaseMutexOrder(cwds: readonly string[]): string[] {
  return [...new Set(cwds.map((cwd) => nodePath.resolve(cwd)))].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
}

/**
 * 2.1.121 (M17 `g4rsukyw`): run `fn` under the release mutexes of every
 * project in `cwds`, taken one after another in {@link releaseMutexOrder}
 * (each waits), all of them before `fn` starts — so all of them before the
 * repository lock `fn` takes. Released, in reverse order, once `fn` settles.
 * A plain release takes one mutex and so never deadlocks with this either.
 */
export function withReleaseMutexes<T>(cwds: readonly string[], fn: () => Promise<T>): Promise<T> {
  const order = releaseMutexOrder(cwds);
  const take = (i: number): Promise<T> =>
    i >= order.length ? fn() : releaseMutexFor(order[i]!).run(() => take(i + 1));
  return take(0);
}
