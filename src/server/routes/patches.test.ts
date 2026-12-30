/**
 * M23 — `POST /api/patches` (the `rest` rendering of `create_patch`).
 *
 * 2.2.47 (M23 `m23fmt01`, `m23api01`): a new patch is written with
 * `state: pending` and the derived `applied: false`; `201` with `path` and
 * `404 RELEASE_NOT_FOUND` (no file) are unchanged.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import request from 'supertest';
import matter from 'gray-matter';
import { patchesRouter } from './patches.js';

describe('POST /api/patches', () => {
  let dir: string;
  let patchesDirAbs: string;

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'c4s-post-patches-'));
    patchesDirAbs = path.join(dir, 'patches');
  });
  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const app = () =>
    express()
      .use(express.json())
      .use('/api/patches', patchesRouter({ patchesDirAbs, releaseExists: (name) => name === '2.2.47' }));

  it('[ac:ac-post-api-patches-zapisuje-w-nowym-pli] P-C1: writes a new patch with state: pending and applied: false, answering 201 with its path', async () => {
    const res = await request(app())
      .post('/api/patches')
      .send({ release: '2.2.47', desc: 'Rest drift', patchKind: 'incorrect', body: 'what drifted' });
    expect(res.status).toBe(201);
    expect(res.body).toEqual({ data: { path: expect.stringMatching(/^2-2-47-rest-drift-\d{8}t\d{6}z-[a-z0-9]{4}\.md$/) } });
    const data = matter(fs.readFileSync(path.join(patchesDirAbs, res.body.data.path), 'utf8')).data;
    expect(data).toMatchObject({
      type: 'patch',
      release: '2.2.47',
      patch_kind: 'incorrect',
      created_by: 'rest',
      state: 'pending',
      applied: false,
    });
    expect(data).not.toHaveProperty('rejected_reason');
  });

  it('an unknown release stays 404 RELEASE_NOT_FOUND and writes no file', async () => {
    const res = await request(app()).post('/api/patches').send({ release: '9.9.9', desc: 'd', body: 'b' });
    expect(res.status).toBe(404);
    expect(res.body.error.code).toBe('RELEASE_NOT_FOUND');
    expect(fs.existsSync(patchesDirAbs) ? fs.readdirSync(patchesDirAbs) : []).toEqual([]);
  });
});
