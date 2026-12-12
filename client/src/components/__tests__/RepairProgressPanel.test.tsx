// @vitest-environment happy-dom
/**
 * Repair progress panel tests.
 *
 * The panel exists because a sub-300 ms repair used to flash past: the user saw
 * one frame of "server bridge repair…" and then nothing, which is
 * indistinguishable from a silent no-op. Three properties are pinned here:
 *  1. Stages that arrive while the run is live are revealed one dwell at a
 *     time, so each is legible instead of overwritten in the same frame.
 *  2. Once the run settles the panel keeps a final summary (verdict + duration +
 *     stage count) until the user dismisses it — it does not vanish on its own.
 *  3. The queue belongs to the page, not the panel. The panel is mounted inside
 *     the confirm dialog and again in the sidebar, so it unmounts mid-run; the
 *     replacement instance must inherit the queue instead of either replaying it
 *     from zero or jumping to the summary.
 */
import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { RepairProgressPanel } from '@/components/RepairProgressPanel';
import type { RepairProgressEvent } from '@/lib/repairFlow';
import { useDwellingRepairProgress } from '@/lib/repairProgressDwell';
import { getTranslation } from '@/lib/i18n';

const DWELL = 20;

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

function event(stage: RepairProgressEvent['stage'], step: number): RepairProgressEvent {
  return { stage, step, task: 'server' };
}

function stagesOnScreen(): string[] {
  return Array.from(screen.getByTestId('repair-progress').querySelectorAll('[data-stage]')).map(
    (node) => node.getAttribute('data-stage') as string,
  );
}

interface HarnessProps {
  events: RepairProgressEvent[];
  running: boolean;
  /** Mounts and unmounts the panel, the way the dialog hands off to the sidebar. */
  showPanel?: boolean;
  durationMs?: number | null;
  onClose?: () => void;
}

/**
 * Stands in for Home: the page owns the pacing queue, the panel only renders it.
 * Toggling `showPanel` reproduces the dialog closing (unmount) followed by the
 * sidebar mounting a brand-new panel instance over the same queue.
 */
function Harness({ events, running, showPanel = true, durationMs = null, onClose }: HarnessProps) {
  const progress = useDwellingRepairProgress(events, DWELL);
  if (!showPanel) return null;
  return (
    <RepairProgressPanel
      language="en"
      progress={progress}
      running={running}
      durationMs={durationMs}
      onClose={onClose}
    />
  );
}

describe('RepairProgressPanel', () => {
  it('reveals newly arrived stages one dwell at a time instead of all at once', () => {
    const repair = event('bridge_repair', 1);
    const verify = event('bridge_verify', 2);
    const rejected = event('rejected', 3);

    const { rerender } = render(<Harness events={[repair]} running />);
    expect(stagesOnScreen()).toEqual(['bridge_repair']);

    rerender(<Harness events={[repair, verify, rejected]} running />);
    // The whole run landed in one batch; the queue still paces it out.
    expect(stagesOnScreen()).toEqual(['bridge_repair']);

    act(() => void vi.advanceTimersByTime(DWELL));
    expect(stagesOnScreen()).toEqual(['bridge_repair', 'bridge_verify']);

    act(() => void vi.advanceTimersByTime(DWELL));
    expect(stagesOnScreen()).toEqual(['bridge_repair', 'bridge_verify', 'rejected']);
  });

  it('keeps the queue across a panel remount instead of skipping to the summary', () => {
    const repair = event('bridge_repair', 1);
    const verify = event('bridge_verify', 2);
    const rejected = event('rejected', 3);
    const onClose = vi.fn();

    const { rerender } = render(<Harness events={[repair]} running onClose={onClose} />);
    expect(stagesOnScreen()).toEqual(['bridge_repair']);

    // The remaining stages land, then the dialog closes: the panel inside it
    // unmounts and the sidebar mounts a different instance. Both see the same
    // queue, so the new instance must start where the old one stopped.
    rerender(
      <Harness
        events={[repair, verify, rejected]}
        running={false}
        showPanel={false}
        durationMs={601}
        onClose={onClose}
      />,
    );
    rerender(
      <Harness
        events={[repair, verify, rejected]}
        running={false}
        durationMs={601}
        onClose={onClose}
      />,
    );

    // Neither rewound to zero nor jumped to the end.
    expect(stagesOnScreen()).toEqual(['bridge_repair']);
    expect(screen.queryByTestId('repair-progress-summary')).toBeNull();

    act(() => void vi.advanceTimersByTime(DWELL));
    expect(stagesOnScreen()).toEqual(['bridge_repair', 'bridge_verify']);
    expect(screen.queryByTestId('repair-progress-summary')).toBeNull();

    act(() => void vi.advanceTimersByTime(DWELL));
    expect(stagesOnScreen()).toEqual(['bridge_repair', 'bridge_verify', 'rejected']);
    const summary = screen.getByTestId('repair-progress-summary');
    expect(summary.textContent).toContain('3 stages');
    expect(summary.textContent).toContain('601 ms');
  });

  it('resets the queue when the event list shrinks for a new run', () => {
    const repair = event('bridge_repair', 1);
    const verify = event('bridge_verify', 2);

    const { rerender } = render(<Harness events={[repair, verify]} running />);
    act(() => void vi.advanceTimersByTime(DWELL));
    expect(stagesOnScreen()).toEqual(['bridge_repair', 'bridge_verify']);

    // Cleared, then a fresh single-stage run: nothing to pace, shown at once.
    rerender(<Harness events={[]} running={false} />);
    rerender(<Harness events={[event('wasm_repair', 1)]} running />);
    expect(stagesOnScreen()).toEqual(['wasm_repair']);
  });

  it('keeps the settled summary and only drops it when dismissed', () => {
    const onClose = vi.fn();
    const repair = event('bridge_repair', 1);

    const { rerender } = render(
      <Harness events={[repair]} running durationMs={287} onClose={onClose} />,
    );
    expect(screen.queryByTestId('repair-progress-summary')).toBeNull();

    rerender(
      <Harness
        events={[repair, event('rejected', 2)]}
        running={false}
        durationMs={287}
        onClose={onClose}
      />,
    );
    // Summary waits for the queue to drain, so the stage count is never short.
    expect(screen.queryByTestId('repair-progress-summary')).toBeNull();

    act(() => void vi.advanceTimersByTime(DWELL));
    const summary = screen.getByTestId('repair-progress-summary');
    expect(summary.textContent).toContain(
      getTranslation('en', 'repairProgressSummaryRejected', { duration: '287 ms' }),
    );
    expect(summary.textContent).toContain('287 ms');
    expect(summary.textContent).toContain('2 stages');
    expect(summary.textContent).toContain('rejected');

    // Still there after the timer world moves on: only the user removes it.
    act(() => void vi.advanceTimersByTime(5000));
    expect(screen.getByTestId('repair-progress-summary')).toBeInTheDocument();

    fireEvent.click(screen.getByTestId('repair-progress-close'));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('uses the accepted summary and reports the wall-clock duration in seconds', () => {
    const repair = event('bridge_repair', 1);

    const { rerender } = render(<Harness events={[repair]} running />);
    rerender(
      <Harness
        events={[repair, event('accepted', 2)]}
        running={false}
        durationMs={2400}
        onClose={() => {}}
      />,
    );

    act(() => void vi.advanceTimersByTime(DWELL));
    const summary = screen.getByTestId('repair-progress-summary');
    expect(summary.textContent).toContain('accepted');
    expect(summary.textContent).toContain('2.4 s');
  });

  it('offers no summary and no close button while the repair is still running', () => {
    render(
      <Harness
        events={[event('bridge_repair', 1)]}
        running
        onClose={() => {}}
      />,
    );

    expect(screen.queryByTestId('repair-progress-summary')).toBeNull();
    expect(screen.queryByTestId('repair-progress-close')).toBeNull();
  });
});

/**
 * `data-method` is an assertion surface, not decoration: a stage node without
 * it lets `null` pass for "no method", which is exactly how a bridge offset got
 * mistaken for an in-browser one during verification.
 */
describe('stage nodes carry the method that actually ran', () => {
  it('exposes data-method on every stage that has a method', () => {
    render(
      <Harness
        events={[
          { stage: 'bridge_repair', step: 1, task: 'server', method: 'solid-offset' },
          {
            stage: 'wasm_repair',
            step: 2,
            task: 'wasm',
            method: 'normal-fallback',
            fallback: 'bridge-absent',
          },
          {
            stage: 'wasm_verify',
            step: 3,
            task: 'wasm',
            method: 'normal-fallback',
            fallback: 'bridge-absent',
          },
          { stage: 'rejected', step: 4, task: 'wasm', method: 'normal-fallback' },
        ]}
        running
      />,
    );

    act(() => void vi.advanceTimersByTime(DWELL * 4));

    const nodes = Array.from(
      screen.getByTestId('repair-progress').querySelectorAll('[data-stage]'),
    );
    expect(nodes.map((n) => n.getAttribute('data-method'))).toEqual([
      'solid-offset',
      'normal-fallback',
      'normal-fallback',
      'normal-fallback',
    ]);
    // The fallback reason stays independent of the method so both survive.
    expect(nodes[1].getAttribute('data-fallback')).toBe('bridge-absent');
  });

  it('omits the attribute rather than rendering the string "null"', () => {
    render(<Harness events={[event('bridge_repair', 1)]} running />);
    act(() => void vi.advanceTimersByTime(DWELL));
    const node = screen.getByTestId('repair-progress').querySelector('[data-stage]');
    expect(node?.hasAttribute('data-method')).toBe(false);
  });
});
