import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { ModelData } from '@/lib/ruleEngine';

/**
 * The language a deep run is started in must survive the trip into the
 * pipeline: it is the slot key the caller writes the result into AND the
 * language the model is asked to answer in. A regression here either writes
 * Korean prose into the Swedish slot or asks the model for English while the
 * UI claims another language.
 */

const { runAgentPipeline, getLLMProvider } = vi.hoisted(() => ({
  runAgentPipeline: vi.fn(),
  getLLMProvider: vi.fn(),
}));

vi.mock('@/lib/agentPipeline', () => ({ runAgentPipeline }));
vi.mock('@/lib/llmAccess', () => ({ getLLMProvider }));

import { runDeepAnalysis } from '@/agents/deepAnalysis';

const sampleModel = {
  fileName: 'test-bracket.stl',
  wallThickness: {
    minThickness: 0.8, p1Thickness: 0.9, p5Thickness: 1.1, p10Thickness: 1.4,
    medianThickness: 2.0, avgThickness: 2.1, thinWallCount: 12, thinWallPercentage: 8,
    thinWallRatio: 0.08, averageConfidence: 0.72, areas: 120, status: 'warning',
  },
  overhang: { angle: 55, areas: 480, status: 'critical' },
  volume: 42_000, surfaceArea: 12_500, dims: { x: 80, y: 40, z: 25 },
} as unknown as ModelData;

beforeEach(() => {
  runAgentPipeline.mockReset();
  getLLMProvider.mockReset();
  runAgentPipeline.mockResolvedValue({ steps: [], finalScore: null });
});

describe('runDeepAnalysis — language routing', () => {
  it.each(['ko', 'sv', 'de', 'ja'] as const)(
    'hands the requested language (%s) to the pipeline instead of a hardcoded default',
    async (lang) => {
      getLLMProvider.mockReturnValue({ provider: 'openai', key: 'sk-test' });

      const result = await runDeepAnalysis(sampleModel, lang);

      expect(result).not.toBeNull();
      expect(runAgentPipeline).toHaveBeenCalledTimes(1);
      // (modelDataSummary, language, ...)
      expect(runAgentPipeline.mock.calls[0][1]).toBe(lang);
    },
  );

  it('falls back to English only when the caller names no language', async () => {
    getLLMProvider.mockReturnValue({ provider: 'openai', key: 'sk-test' });

    await runDeepAnalysis(sampleModel);

    expect(runAgentPipeline.mock.calls[0][1]).toBe('en');
  });

  it('makes no pipeline call at all when the LLM path is unavailable', async () => {
    getLLMProvider.mockReturnValue(null);

    const result = await runDeepAnalysis(sampleModel, 'ko');

    expect(result).toBeNull();
    expect(runAgentPipeline).not.toHaveBeenCalled();
  });
});
