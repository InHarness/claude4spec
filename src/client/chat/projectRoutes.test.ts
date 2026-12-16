import { afterEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({ warnings: [] as string[], errors: [] as string[] }));

vi.mock('../lib/api-core.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../lib/api-core.js')>()),
  PROJECT_ID: 'here',
  API_BASE: '/api/projects/here',
}));

vi.mock('../ui/events.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../ui/events.js')>()),
  toast: {
    success: () => {},
    info: () => {},
    warning: (m: string) => h.warnings.push(m),
    error: (m: string) => h.errors.push(m),
  },
}));

import { foreignThreadHref, isCurrentProject, postUserInput, projectApiBase, threadFromLocation } from './projectRoutes.js';

/**
 * 2.1.193 (M46 `gle09pfg`, `l9e7uepe`; M53 `m05subag`): the routes of the
 * project a delegated thread lies in, the link that opens a thread of another
 * project in a new tab, and the answer to an agent question.
 */
afterEach(() => {
  h.warnings = [];
  h.errors = [];
});

describe('project routes', () => {
  it('the current project (absent, empty, its own id) keeps the current API base; another one gets its prefix', () => {
    expect(isCurrentProject(null)).toBe(true);
    expect(isCurrentProject('')).toBe(true);
    expect(isCurrentProject('here')).toBe(true);
    expect(isCurrentProject('other')).toBe(false);
    expect(projectApiBase('here')).toBe('/api/projects/here');
    expect(projectApiBase('other')).toBe('/api/projects/other');
  });

  it('[ac:ac-naglowek-watku-zleconego-ktorego-wola] a thread of another project opens at /p/<project>/?thread=<id>, which the overlay reads back', () => {
    const href = foreignThreadHref('other proj', 'thr/1');
    expect(href).toBe('/p/other%20proj/?thread=thr%2F1');
    expect(threadFromLocation(href.slice(href.indexOf('?')))).toBe('thr/1');
  });

  it('threadFromLocation: no or an empty `thread` parameter names no thread', () => {
    expect(threadFromLocation('')).toBeNull();
    expect(threadFromLocation('?thread=')).toBeNull();
    expect(threadFromLocation('?thread=%20')).toBeNull();
    expect(threadFromLocation('?x=1&thread=abc')).toBe('abc');
  });
});

describe('postUserInput', () => {
  const body = { requestId: 'q-1', response: { action: 'decline' }, threadId: 'delegated' };
  const answering = (status: number) => vi.fn(async (_init: RequestInit) => new Response(JSON.stringify({ error: { message: 'boom' } }), { status }));

  it('posts the body as JSON and reports sent', async () => {
    const send = answering(200);
    expect(await postUserInput(send, body)).toBe('sent');
    const init = send.mock.calls[0]![0];
    expect(init.method).toBe('POST');
    expect(JSON.parse(String(init.body))).toEqual(body);
    expect(h.warnings).toEqual([]);
    expect(h.errors).toEqual([]);
  });

  it('[ac:ac-odpowiedz-udzielona-w-panelu-zlecenia] 404 — the question was answered from the other place or its turn ended — is gone, with a warning and no error', async () => {
    expect(await postUserInput(answering(404), body)).toBe('gone');
    expect(h.warnings).toHaveLength(1);
    expect(h.errors).toEqual([]);
  });

  it('another failure, and a network error, are failed with an error toast', async () => {
    expect(await postUserInput(answering(500), body)).toBe('failed');
    expect(h.errors).toHaveLength(1);
    expect(
      await postUserInput(async () => {
        throw new Error('offline');
      }, body),
    ).toBe('failed');
    expect(h.errors).toHaveLength(2);
  });
});
