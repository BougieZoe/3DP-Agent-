// @vitest-environment happy-dom
/// <reference types="vitest/globals" />
import { describe, it, expect, vi } from 'vitest';
import { render, fireEvent, act } from '@testing-library/react';
import { getTranslation, type Language } from '@/lib/i18n';

const { runExpertReview } = vi.hoisted(() => ({ runExpertReview: vi.fn() }));
vi.mock('@/agents', () => ({ runExpertReview }));

import { ExpertReviewPanel } from '@/components/ExpertReviewPanel';

/**
 * Regression cover for the language-slot contract (PR #46, plan A):
 * the expert review is LLM prose in one language, so it is cached per
 * language. Switching to a language with no stored review must show that
 * language's run affordance — never the previous language's text — and a
 * (re)run must land in the slot of the language it was started in.
 */

const reviewFor = (lang: Language) => ({
  verdict: 'warning',
  plain: `PLAIN_${lang}`,
  findings: [],
  actions: [],
});

const props = (over: Record<string, unknown> = {}) => ({
  model: {} as never,
  material: { name: 'PLA', technology: 'fff' } as never,
  objectContext: 'general' as never,
  materialMetrics: '',
  language: 'ko' as Language,
  canRun: true,
  onNeedAuth: () => {},
  onReviewChange: () => {},
  ...over,
});

const findButton = (container: HTMLElement, label: string): HTMLButtonElement | undefined =>
  (Array.from(container.querySelectorAll('button')) as HTMLButtonElement[]).find(
    (b) => b.textContent?.trim() === label,
  );

const runButton = (container: HTMLElement, lang: Language) =>
  findButton(container, getTranslation(lang, 'expertReviewRun'));

const clickRun = async (container: HTMLElement, lang: Language) => {
  const btn = runButton(container, lang);
  expect(btn).toBeTruthy();
  await act(async () => {
    fireEvent.click(btn!);
  });
};

/** A promise the test resolves by hand, to inspect intermediate render states. */
const deferred = <T,>() => {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => {
    resolve = r;
  });
  return { promise, resolve };
};

describe('ExpertReviewPanel — per-language slots', () => {
  it('switching to a language with no stored review shows that language\'s run affordance, not the previous language\'s prose', async () => {
    runExpertReview.mockReset();
    runExpertReview.mockImplementation(async ({ language }: { language: Language }) => reviewFor(language));

    const { container, rerender } = render(<ExpertReviewPanel {...props()} />);

    // Nothing generated yet in ko -> placeholder (run button), no prose.
    expect(runButton(container, 'ko')).toBeTruthy();
    expect(container.textContent).not.toContain('PLAIN_');

    await clickRun(container, 'ko');
    expect(container.textContent).toContain('PLAIN_ko');

    // ko -> sv: sv has no slot yet, so ko's prose must not survive the switch.
    rerender(<ExpertReviewPanel {...props({ language: 'sv' })} />);
    expect(container.textContent).not.toContain('PLAIN_ko');
    expect(container.textContent).not.toContain('PLAIN_sv');
    expect(runButton(container, 'sv')).toBeTruthy();
  });

  it('a re-run in the newly selected language writes that language\'s slot only, and each language keeps its own review', async () => {
    runExpertReview.mockReset();
    runExpertReview.mockImplementation(async ({ language }: { language: Language }) => reviewFor(language));

    const { container, rerender } = render(<ExpertReviewPanel {...props()} />);
    await clickRun(container, 'ko');

    rerender(<ExpertReviewPanel {...props({ language: 'sv' })} />);
    await clickRun(container, 'sv');

    // The run carries the language it was started in.
    expect(runExpertReview).toHaveBeenCalledTimes(2);
    expect(runExpertReview.mock.calls[0][0]).toMatchObject({ language: 'ko' });
    expect(runExpertReview.mock.calls[1][0]).toMatchObject({ language: 'sv' });

    expect(container.textContent).toContain('PLAIN_sv');
    expect(container.textContent).not.toContain('PLAIN_ko');

    // Back to ko: its own review is still there, sv prose is gone.
    rerender(<ExpertReviewPanel {...props({ language: 'ko' })} />);
    expect(container.textContent).toContain('PLAIN_ko');
    expect(container.textContent).not.toContain('PLAIN_sv');
  });

  it('a pending run in one language does not put another language into a loading state', async () => {
    runExpertReview.mockReset();
    const pending = deferred<ReturnType<typeof reviewFor>>();
    runExpertReview.mockReturnValue(pending.promise);

    const { container, rerender } = render(<ExpertReviewPanel {...props()} />);
    await clickRun(container, 'ko');

    // ko is loading...
    expect(container.textContent).toContain(getTranslation('ko', 'expertReviewLoading'));

    // ...but sv, which has no run of its own, still offers its run button.
    rerender(<ExpertReviewPanel {...props({ language: 'sv' })} />);
    expect(container.textContent).not.toContain(getTranslation('ko', 'expertReviewLoading'));
    expect(runButton(container, 'sv')).toBeTruthy();

    await act(async () => {
      pending.resolve(reviewFor('ko'));
    });

    // The finished ko run lands in the ko slot, not the visible sv one.
    expect(container.textContent).not.toContain('PLAIN_ko');
    rerender(<ExpertReviewPanel {...props({ language: 'ko' })} />);
    expect(container.textContent).toContain('PLAIN_ko');
  });

  it('a failed run reports the error for its own language and leaves the other language untouched', async () => {
    runExpertReview.mockReset();
    runExpertReview.mockImplementation(async ({ language }: { language: Language }) =>
      language === 'ko' ? reviewFor('ko') : null,
    );

    const { container, rerender } = render(<ExpertReviewPanel {...props()} />);
    await clickRun(container, 'ko');

    rerender(<ExpertReviewPanel {...props({ language: 'sv' })} />);
    await clickRun(container, 'sv');
    expect(container.textContent).toContain(getTranslation('sv', 'expertReviewError'));

    rerender(<ExpertReviewPanel {...props({ language: 'ko' })} />);
    expect(container.textContent).toContain('PLAIN_ko');
    expect(container.textContent).not.toContain(getTranslation('ko', 'expertReviewError'));
  });

  it('without LLM access the button asks for auth instead of starting a run', async () => {
    runExpertReview.mockReset();
    const onNeedAuth = vi.fn();

    const { container } = render(<ExpertReviewPanel {...props({ canRun: false, onNeedAuth })} />);
    const btn = findButton(container, getTranslation('ko', 'signInToExpertReview'));
    expect(btn).toBeTruthy();

    await act(async () => {
      fireEvent.click(btn!);
    });
    expect(onNeedAuth).toHaveBeenCalledTimes(1);
    expect(runExpertReview).not.toHaveBeenCalled();
  });
});
