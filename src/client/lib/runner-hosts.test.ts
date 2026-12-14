/**
 * 2.1.161 (M54 `r53lzkhh`) — the aggregate state of the workspace's runner
 * hosts behind the Hosts rail button: the status classes, the five states, the
 * count of `connected` hosts and the dot colour mapped onto theme tokens.
 */
import { describe, expect, it } from 'vitest';
import {
  RUNNER_HOST_STATUS_CLASS,
  RUNNER_HOSTS_DOT_COLOR,
  runnerHostsAggregate,
  type RunnerHostStatus,
} from './runner-hosts.js';

const hosts = (...statuses: RunnerHostStatus[]) => statuses.map((status) => ({ status }));

const FAILING: RunnerHostStatus[] = [
  'unreachable',
  'retrying',
  'stopped',
  'token-rejected',
  'token-unreadable',
  'protocol-mismatch',
  'other-host',
  'bad-response',
];

describe('M54 aggregate runner host state', () => {
  it('[section:r53lzkhh] status classes: connected works, connecting is in progress, every other status fails', () => {
    expect(RUNNER_HOST_STATUS_CLASS.connected).toBe('working');
    expect(RUNNER_HOST_STATUS_CLASS.connecting).toBe('pending');
    for (const s of FAILING) expect(RUNNER_HOST_STATUS_CLASS[s]).toBe('failing');
  });

  it('[section:r53lzkhh] before the first successful read there is no value', () => {
    expect(runnerHostsAggregate(undefined)).toBeNull();
    expect(runnerHostsAggregate(null)).toBeNull();
  });

  it('[ac:ac-bez-rekordow-hosta-przycisk-hosts-nie] no host record → state none, so no dot', () => {
    expect(runnerHostsAggregate([])).toEqual({ state: 'none', connected: 0 });
    expect(Object.keys(RUNNER_HOSTS_DOT_COLOR)).not.toContain('none');
  });

  it('[ac:ac-kropka-przycisku-hosts-ma-kolor-color] a connected host and none failing → working, color-success', () => {
    const a = runnerHostsAggregate(hosts('connected', 'connecting', 'connected'))!;
    expect(a.state).toBe('working');
    expect(RUNNER_HOSTS_DOT_COLOR[a.state as 'working']).toBe('var(--c-green)');
  });

  it('[ac:ac-kropka-przycisku-hosts-ma-kolor-color-2] a connected host and a failing one → partial, color-warning-ink', () => {
    for (const s of FAILING) {
      const a = runnerHostsAggregate(hosts('connected', s))!;
      expect(a.state).toBe('partial');
    }
    expect(RUNNER_HOSTS_DOT_COLOR.partial).toBe('var(--c-yellow-ink)');
  });

  it('[ac:ac-kropka-przycisku-hosts-ma-kolor-color-3] none connected and one failing → failing, color-danger', () => {
    for (const s of FAILING) expect(runnerHostsAggregate(hosts(s))!.state).toBe('failing');
    expect(RUNNER_HOSTS_DOT_COLOR.failing).toBe('var(--c-red)');
  });

  it('[ac:ac-kropka-przycisku-hosts-ma-kolor-color-4] every host connecting → pending, color-subtle', () => {
    expect(runnerHostsAggregate(hosts('connecting'))!.state).toBe('pending');
    expect(runnerHostsAggregate(hosts('connecting', 'connecting'))!.state).toBe('pending');
    expect(RUNNER_HOSTS_DOT_COLOR.pending).toBe('var(--c-subtle)');
  });

  it('[ac:ac-kropka-przycisku-hosts-ma-kolor-color-5] one connecting, one failing, none connected → failing (color-danger)', () => {
    expect(runnerHostsAggregate(hosts('connecting', 'unreachable'))!.state).toBe('failing');
  });

  it('[ac:ac-liczba-we-wskazniku-przycisku-hosts-r] the count is the number of connected hosts', () => {
    expect(runnerHostsAggregate(hosts('connected', 'stopped', 'connected', 'connecting'))!.connected).toBe(2);
    expect(runnerHostsAggregate(hosts('connected'))!.connected).toBe(1);
  });

  it('[ac:ac-gdy-workspace-ma-rekordy-hosta-a-zade] records without a connected host count 0', () => {
    expect(runnerHostsAggregate(hosts('retrying', 'connecting'))!.connected).toBe(0);
    expect(runnerHostsAggregate(hosts('connecting'))!.connected).toBe(0);
  });
});
