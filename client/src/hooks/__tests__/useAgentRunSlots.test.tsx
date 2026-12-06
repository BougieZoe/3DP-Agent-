// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';
import { act, renderHook } from '@testing-library/react';
import { useAgentRunSlots, EMPTY_DEEP_STEPS } from '../useAgentRunSlots';
import type { Language } from '@/lib/i18n';

/**
 * The page-level contract for language-scoped agent output. It used to be
 * buried in Home.tsx (3000 lines, needs a model + canvas to mount), which is
 * why a regression could only be caught by clicking through the app.
 */

function setup(language: Language = 'en') {
  return renderHook(({ lang }: { lang: Language }) => useAgentRunSlots(lang), {
    initialProps: { lang: language },
  });
}

describe('useAgentRunSlots', () => {
  it('only exposes the current language slot', () => {
    const { result, rerender } = setup('en');

    act(() => {
      result.current.setAgentRunSlots({ en: { summary: 'english prose', llm: false } });
    });
    expect(result.current.agentRun).toBe('english prose');
    expect(result.current.hasForeignAgentRun).toBe(false);

    rerender({ lang: 'ja' });
    expect(result.current.agentRun).toBeNull();
    expect(result.current.hasForeignAgentRun).toBe(true);

    rerender({ lang: 'en' });
    expect(result.current.agentRun).toBe('english prose');
  });

  it('keeps deep-analysis results scoped per language too', () => {
    const { result, rerender } = setup('ko');
    act(() => {
      result.current.setDeepAgentRunSlots({ ko: { title: '한국어' } });
      result.current.setDeepStepsSlots({ ko: [{ index: 0, label: '단계', raw: 'raw' }] });
    });
    expect(result.current.deepAgentRun).toEqual({ title: '한국어' });
    expect(result.current.deepSteps).toHaveLength(1);

    rerender({ lang: 'sv' });
    expect(result.current.deepAgentRun).toBeNull();
    expect(result.current.hasForeignDeepRun).toBe(true);
    expect(result.current.deepSteps).toBe(EMPTY_DEEP_STEPS);
  });

  it('returns a stable empty step list so renders do not churn', () => {
    const { result, rerender } = setup('en');
    const first = result.current.deepSteps;
    rerender({ lang: 'ja' });
    expect(result.current.deepSteps).toBe(first);
  });

  it('marks a superseded recompute as stale and keeps the newest ticket fresh', () => {
    const { result } = setup('zh');
    let first = 0;
    let second = 0;
    act(() => { first = result.current.beginRuleRecompute(); });
    act(() => { second = result.current.beginRuleRecompute(); });

    expect(second).toBeGreaterThan(first);
    expect(result.current.isStaleRuleRecompute(first)).toBe(true);
    expect(result.current.isStaleRuleRecompute(second)).toBe(false);
  });

  it('tracks pending flags per language instead of globally', () => {
    const { result, rerender } = setup('en');
    act(() => {
      result.current.setAgentSlotPending((prev) => ({ ...prev, ja: true }));
    });
    expect(result.current.agentSlotPending.ja).toBe(true);
    expect(result.current.agentSlotPending.en).toBeUndefined();

    rerender({ lang: 'ja' });
    expect(result.current.agentSlotPending.ja).toBe(true);
  });

  it('remembers which language an in-flight deep run belongs to', () => {
    const { result, rerender } = setup('ja');
    act(() => {
      result.current.setDeepRunningLang('ja');
      result.current.setDeepAnalysisLoading(true);
      result.current.setDeepError('boom');
    });
    expect(result.current.deepRunningLang).toBe('ja');

    // Switching away must not claim the new language is running.
    rerender({ lang: 'de' });
    expect(result.current.deepRunningLang).toBe('ja');
    expect(result.current.deepRunningLang).not.toBe('de');
    expect(result.current.deepError).toBe('boom');
  });

  it('tracks the live language for async writers', () => {
    const { result, rerender } = setup('en');
    expect(result.current.languageRef.current).toBe('en');
    rerender({ lang: 'fr' });
    expect(result.current.languageRef.current).toBe('fr');
  });

  it('never overwrites a slot that another run already filled', () => {
    const { result } = setup('en');
    act(() => {
      result.current.setAgentRunSlots((prev) => (prev.en ? prev : { ...prev, en: { summary: 'first', llm: false } }));
    });
    act(() => {
      // Mirrors the guard in the language-switch effect: a late writer keeps the
      // existing slot instead of clobbering it.
      result.current.setAgentRunSlots((prev) => (prev.en ? prev : { ...prev, en: { summary: 'second', llm: true } }));
    });
    expect(result.current.agentRun).toBe('first');
    expect(result.current.agentRunSlots.en?.llm).toBe(false);
  });
});
