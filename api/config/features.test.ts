/**
 * Pins the Vercel function to the Express implementation.
 *
 * api/config/features.ts is self-contained so Vercel can bundle it without
 * reaching into server/ (the same trade-off as api/jev.ts). The cost is a
 * duplicated resolver, so every case below is driven through *both*
 * implementations: the moment they disagree, CI fails instead of production
 * silently advertising a different tier than local development.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import handler, { resolvePhotoToCadTier } from './features';
import { resolvePhotoToCadTier as resolveOnServer } from '../../server/config/features';

const ENV_MATRIX = [
  undefined,
  '',
  '   ',
  'off',
  'lab',
  'copilot',
  'OFF',
  ' Copilot ',
  'cpilot',
  'true',
] as const;

describe('resolvePhotoToCadTier parity with the server', () => {
  it.each(ENV_MATRIX)('agrees with server/config/features for %j', (raw) => {
    expect(resolvePhotoToCadTier(raw)).toBe(resolveOnServer(raw).tier);
  });
});

interface FakeResponse {
  statusCode: number;
  headers: Record<string, string>;
  body: unknown;
  setHeader: (name: string, value: string) => FakeResponse;
  status: (code: number) => FakeResponse;
  json: (payload: unknown) => FakeResponse;
}

function fakeResponse(): FakeResponse {
  const res: FakeResponse = {
    statusCode: 0,
    headers: {},
    body: undefined,
    setHeader(name, value) {
      res.headers[name.toLowerCase()] = value;
      return res;
    },
    status(code) {
      res.statusCode = code;
      return res;
    },
    json(payload) {
      res.body = payload;
      return res;
    },
  };
  return res;
}

function call(method: string, res: FakeResponse) {
  handler({ method } as never, res as never);
}

describe('GET /api/config/features', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('answers 200 with the resolved tier and a no-store cache header', () => {
    vi.stubEnv('PHOTO_TO_CAD_TIER', 'copilot');
    const res = fakeResponse();

    call('GET', res);

    expect(res.statusCode).toBe(200);
    expect(res.headers['cache-control']).toBe('no-store');
    expect(res.body).toEqual({ photoToCad: { tier: 'copilot' } });
  });

  it('defaults to lab when the env is unset', () => {
    vi.stubEnv('PHOTO_TO_CAD_TIER', '');
    const res = fakeResponse();

    call('GET', res);

    expect(res.body).toEqual({ photoToCad: { tier: 'lab' } });
  });

  it('fails closed to off for an unrecognised value', () => {
    vi.stubEnv('PHOTO_TO_CAD_TIER', 'cpilot');
    const res = fakeResponse();

    call('GET', res);

    expect(res.body).toEqual({ photoToCad: { tier: 'off' } });
  });

  it('publishes the tier and nothing else — no diagnostics leak', () => {
    vi.stubEnv('PHOTO_TO_CAD_TIER', 'lab');
    const res = fakeResponse();

    call('GET', res);

    expect(Object.keys(res.body as Record<string, unknown>)).toEqual(['photoToCad']);
    expect(Object.keys((res.body as { photoToCad: object }).photoToCad)).toEqual(['tier']);
  });

  it('rejects non-GET methods with 405 and an Allow header', () => {
    const res = fakeResponse();

    call('POST', res);

    expect(res.statusCode).toBe(405);
    expect(res.headers.allow).toBe('GET, HEAD');
    expect(res.headers['cache-control']).toBeUndefined();
  });
});
