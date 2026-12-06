import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const { getLLMProvider } = vi.hoisted(() => ({ getLLMProvider: vi.fn() }));
vi.mock('@/lib/llmAccess', () => ({ getLLMProvider }));

import { AgentOrchestrator } from '@/agents/orchestrator';
import { buildMockUnifiedAnalysis, normalMetrics, mockGeometry, mockMaterial } from '@/agents/__tests__/testAgentFixtures';
import type { ContentLang } from '@shared/i18n/content';

/**
 * Language-switch re-run contract (plan A): when the selected language has no
 * cached agent-card slot, Home re-runs the deterministic rule pipeline locally
 * with `{ llm: false }` and fills that language's slot. Three properties are
 * easy to regress and are pinned here:
 *
 *   1. the re-run makes zero model calls (no vision, no Jev triage/consensus),
 *   2. it really produces prose in the *target* language,
 *   3. it is a pure recompute: the numbers match across languages, so switching
 *      language can never change the verdict, only the wording.
 */

const originalFetch = globalThis.fetch;

beforeEach(() => {
  getLLMProvider.mockReset();
  // Returning null keeps the vision/Jev path from ever reaching the network,
  // while still recording that the orchestrator asked for a provider at all.
  getLLMProvider.mockReturnValue(null);
  globalThis.fetch = vi.fn(async () => {
    throw new Error('a language re-run must not hit the network');
  }) as unknown as typeof fetch;
});

afterEach(() => {
  globalThis.fetch = originalFetch;
});

// A canvas is passed on purpose: it is what opens the paid vision branch, so a
// `llm: false` re-run has a real chance to leak a provider lookup.
const fakeCanvas = {} as HTMLCanvasElement;

const run = (language: ContentLang, llm: boolean) => {
  const orch = new AgentOrchestrator();
  return orch.runFullAnalysis(
    mockGeometry(),
    buildMockUnifiedAnalysis({ metrics: normalMetrics() }),
    'bracket.stl',
    fakeCanvas,
    language,
    mockMaterial(),
    { llm },
  );
};

const prose = (r: Awaited<ReturnType<typeof run>>) => r.results.map((x) => x.explanation).join('\n');
const scores = (r: Awaited<ReturnType<typeof run>>) => r.results.map((x) => x.score);

describe('rule re-run on language switch — llm:false', () => {
  it('completes with zero model calls', async () => {
    const result = await run('ko', false);

    expect(globalThis.fetch).not.toHaveBeenCalled();
    expect(getLLMProvider).not.toHaveBeenCalled();
    expect(result.results.length).toBe(4);
    expect(result.votingRecords.length).toBe(4);
  });

  it('proves that assertion can fail: the same run with llm enabled does ask for a provider', async () => {
    await run('ko', true);

    expect(getLLMProvider).toHaveBeenCalled();
  });

  it('writes the card prose in the language of the slot it fills', async () => {
    const en = prose(await run('en', false));
    const ko = prose(await run('ko', false));
    const sv = prose(await run('sv', false));

    expect(en.length).toBeGreaterThan(0);
    expect(ko).not.toBe(en);
    expect(sv).not.toBe(en);
    expect(ko).not.toBe(sv);
    // Korean slot shows Korean, Swedish slot shows Swedish — not one shared copy.
    expect(ko).toMatch(/[\uAC00-\uD7AF]/);
    expect(sv).toMatch(/[åäöÅÄÖ]/);
  });

  it('recomputes the verdict, never the score: numbers are language-invariant', async () => {
    const en = await run('en', false);
    const ko = await run('ko', false);
    const sv = await run('sv', false);

    expect(scores(ko)).toEqual(scores(en));
    expect(scores(sv)).toEqual(scores(en));
    expect(ko.consensus.overallScore).toBe(en.consensus.overallScore);
    expect(ko.consensus.verdict).toBe(en.consensus.verdict);
  });

  it('is repeatable: re-running the same language yields the same slot content', async () => {
    const first = await run('sv', false);
    const second = await run('sv', false);

    expect(prose(second)).toBe(prose(first));
    expect(scores(second)).toEqual(scores(first));
    expect(globalThis.fetch).not.toHaveBeenCalled();
  });
});
