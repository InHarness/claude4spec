import express from 'express';
import request from 'supertest';
import { describe, it, expect } from 'vitest';
import { accessDenied, AccessDeniedError, relationHint, settingsCardForCell } from './access-denied.js';
import { ACCESS_DENIED, STATUS_FOR_CODE, httpStatusForCode } from '../operations/error-codes.js';
import { toolFailure } from '../operations/envelope.js';
import { errorHandler } from '../routes/errors.js';
import { DomainError } from '../services/tags.js';

/**
 * 2.2.8 (M77 `3wkpfj2n`, brief §2.5) — the one refusal of the access
 * evaluation: code `ACCESS_DENIED`, details `{ level, cell, target, hint }`,
 * a one-sentence message, and 403 on every REST route.
 */
describe('ACCESS_DENIED (M77)', () => {
  it('is declared once in the catalog taxonomy and maps to 403', () => {
    expect(ACCESS_DENIED).toBe('ACCESS_DENIED');
    expect(STATUS_FOR_CODE.ACCESS_DENIED).toBe(403);
    expect(httpStatusForCode('ACCESS_DENIED')).toBe(403);
  });

  it('the builder makes a DomainError with the code, details and a one-sentence message', () => {
    const err = accessDenied({ level: 2, cell: 'releases:read', target: 'shop-spec' });
    expect(err).toBeInstanceOf(DomainError);
    expect(err).toBeInstanceOf(AccessDeniedError);
    expect(err.code).toBe('ACCESS_DENIED');
    expect(err.details).toEqual({
      level: 2,
      cell: 'releases:read',
      target: 'shop-spec',
      hint: "Connect project shop-spec on the #spec-projects card of this project's settings.",
    });
    expect(err.hint).toBe(err.details.hint);
    expect(err.message).toBe('This project is not connected to project shop-spec for releases:read.');
    // One sentence.
    expect(err.message.match(/[.!?](\s|$)/g)).toHaveLength(1);
  });

  it('a relation hint names the card that connects the project', () => {
    expect(settingsCardForCell('releases:read')).toBe('spec-projects');
    expect(settingsCardForCell('patches:write')).toBe('spec-projects');
    expect(settingsCardForCell('skills:read')).toBe('skills');
    expect(settingsCardForCell('threads:dispatch')).toBe('access');
    expect(relationHint('peer', 'skills')).toContain('#skills');
  });

  it('a refusal at home has target null; an explicit hint and message win', () => {
    const err = accessDenied({ level: 5, cell: 'threads:dispatch', target: null, hint: 'Turn plan mode off.', message: 'Plan mode does not delegate.' });
    expect(err.details).toEqual({ level: 5, cell: 'threads:dispatch', target: null, hint: 'Turn plan mode off.' });
    expect(err.message).toBe('Plan mode does not delegate.');
  });

  it('[ac:2.7-10] a REST route whose handler throws the refusal answers 403 with code and details', async () => {
    const app = express();
    app.get('/api/probe', () => {
      throw accessDenied({ level: 3, cell: 'consultations:dispatch', target: 'peer' });
    });
    app.use(errorHandler);
    const res = await request(app).get('/api/probe');
    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe('ACCESS_DENIED');
    expect(res.body.error.message).toBe('Project peer does not offer consultations:dispatch.');
    expect(res.body.error.details).toEqual({
      level: 3,
      cell: 'consultations:dispatch',
      target: 'peer',
      hint: expect.any(String),
    });
    expect(res.body.error.hint).toBe(res.body.error.details.hint);
  });

  it('the tool envelope carries the details too', () => {
    const env = toolFailure(accessDenied({ level: 2, cell: 'skills:read', target: 'styles' }));
    expect(env.isError).toBe(true);
    const body = JSON.parse((env.content[0] as { text: string }).text);
    expect(body.code).toBe('ACCESS_DENIED');
    expect(body.details).toMatchObject({ level: 2, cell: 'skills:read', target: 'styles' });
    expect(body.details.hint).toContain('#skills');
  });
});
