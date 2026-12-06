import { describe, it, expect, vi, beforeEach } from 'vitest';

/**
 * Zero-model-call re-runs on language switch (plan A) depend on the pipeline
 * asking the model for the selected language on *every* step. If any step drops
 * the language argument, that step's card silently reverts to English and the
 * per-language slot is poisoned.
 */

const { callAI, getLLMProvider } = vi.hoisted(() => ({
  callAI: vi.fn(),
  getLLMProvider: vi.fn(),
}));

vi.mock('../apiKeys', () => ({ callAI }));
vi.mock('../llmAccess', () => ({ getLLMProvider }));

import { runAgentPipeline } from '@/lib/agentPipeline';
import { DEFAULT_MATERIAL } from '@shared/domain/material';

beforeEach(() => {
  callAI.mockReset();
  getLLMProvider.mockReset();
  // Valid JSON for every agent, and a passing critic verdict, so the whole
  // 5-step pipeline runs to completion without retries.
  callAI.mockResolvedValue('{"passed":true}');
  getLLMProvider.mockReturnValue({ provider: 'openai', key: 'sk-test' });
});

describe('runAgentPipeline — language is threaded into every model call', () => {
  it('passes the requested language to all agents and critics', async () => {
    const steps: number[] = [];
    const result = await runAgentPipeline('model summary', 'ko', (_step, index) => steps.push(index));

    expect(result.steps).toHaveLength(5);
    expect(steps).toEqual([0, 1, 2, 3, 4]);

    // 4 agents + 2 critics + 1 orchestrator summary = 7 calls.
    expect(callAI.mock.calls.length).toBe(7);
    for (const call of callAI.mock.calls) {
      // (provider, key, systemPrompt, userContext, language, signal)
      expect(call[4]).toBe('ko');
    }
  });

  it('keeps a different language for a different run instead of reusing the previous one', async () => {
    await runAgentPipeline('model summary', 'ko');
    const koCalls = callAI.mock.calls.length;

    callAI.mockClear();
    await runAgentPipeline('model summary', 'sv');

    expect(koCalls).toBe(7);
    expect(callAI.mock.calls.length).toBe(7);
    for (const call of callAI.mock.calls) {
      expect(call[4]).toBe('sv');
    }
  });

  it('leaves the language undefined when the caller names none (provider default)', async () => {
    await runAgentPipeline('model summary');

    expect(callAI.mock.calls.length).toBe(7);
    for (const call of callAI.mock.calls) {
      expect(call[4]).toBeUndefined();
    }
  });

  it('uses the default material when none is supplied', async () => {
    await runAgentPipeline('model summary', 'de');
    expect(callAI.mock.calls.length).toBe(7);
    // The geometry prompt is built from the material's overhang threshold; the
    // default material must be in play, not an empty object.
    expect(callAI.mock.calls[0][2]).toContain(String(DEFAULT_MATERIAL.overhangThreshold));
  });
});
