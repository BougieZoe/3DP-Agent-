import { describe, expect, it } from 'vitest';
import { withEngineConfig } from '../cadGateway';

/**
 * `engineConfig` is the only path by which a browser payload can influence engine
 * credentials, so the allowlist is tested rather than trusted (R9).
 */
describe('withEngineConfig', () => {
  it('leaves a body without engineConfig untouched', () => {
    const body = { prompt: 'a cube' };
    expect(withEngineConfig(body)).toEqual({ prompt: 'a cube' });
  });

  it('lifts the llm binding and removes the wrapper', () => {
    const forwarded = withEngineConfig({
      prompt: 'a cube',
      engineConfig: { llm: { model: 'local', apiKey: 'k' } },
    });

    expect(forwarded).toEqual({ prompt: 'a cube', llm: { model: 'local', apiKey: 'k' } });
    expect(forwarded).not.toHaveProperty('engineConfig');
  });

  it('lifts the candidate list', () => {
    const forwarded = withEngineConfig({
      engineConfig: { llmCandidates: [{ model: 'a' }, { model: 'b' }] },
    });

    expect(forwarded.llmCandidates).toHaveLength(2);
  });

  it('drops keys outside the allowlist', () => {
    const forwarded = withEngineConfig({
      engineConfig: { llm: { model: 'x' }, timeoutMs: 1, url: 'http://evil' },
    });

    expect(forwarded).toEqual({ llm: { model: 'x' } });
  });

  it('rejects a malformed binding instead of coercing it', () => {
    expect(withEngineConfig({ engineConfig: { llm: 'not-an-object' } })).toEqual({});
    expect(withEngineConfig({ engineConfig: { llmCandidates: 'not-an-array' } })).toEqual({});
    expect(withEngineConfig({ engineConfig: [] })).toEqual({ engineConfig: [] });
    expect(withEngineConfig({ engineConfig: null })).toEqual({ engineConfig: null });
  });

  it('does not mutate the incoming body', () => {
    const body: Record<string, unknown> = { prompt: 'a cube', engineConfig: { llm: { model: 'x' } } };
    withEngineConfig(body);

    expect(body).toHaveProperty('engineConfig');
  });
});
