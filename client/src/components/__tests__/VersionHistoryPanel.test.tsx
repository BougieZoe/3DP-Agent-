// @vitest-environment happy-dom
/**
 * Version history badges.
 *
 * The list is the only place that says what happened to a model over time, so
 * the row has to state its own verdict. Discarded repairs were labelled while
 * accepted ones read exactly like an upload, which left the user unable to tell
 * which attempt was actually kept.
 */
import { describe, it, expect, afterEach } from 'vitest';
import { cleanup, render } from '@testing-library/react';
import { VersionHistoryPanel } from '@/components/VersionHistoryPanel';
import type { ModelSnapshot, ModelVersion } from '@shared/analysis/types';

afterEach(cleanup);

function snapshot(over: Partial<ModelSnapshot> = {}): ModelSnapshot {
  return {
    minWallMm: 0.63,
    thinWallRatio: 0.33,
    overhangFaces: 2,
    overhangRatio: 0.08,
    isWatertight: true,
    volumeReliable: true,
    volumeMm3: 1480.77,
    triangleCount: 24,
    ...over,
  };
}

function version(over: Partial<ModelVersion> = {}): ModelVersion {
  return {
    id: 'ver-1',
    at: Date.UTC(2026, 11, 12, 8, 50),
    action: 'repair',
    snapshot: snapshot(),
    outcome: 'applied',
    ...over,
  };
}

function rows(container: HTMLElement): HTMLElement[] {
  return Array.from(container.querySelectorAll('li'));
}

describe('VersionHistoryPanel verdict badges', () => {
  it('labels an accepted repair so the row can prove it was kept', () => {
    const { container } = render(
      <VersionHistoryPanel versions={[version({ id: 'a' })]} onClear={() => {}} language="en" />,
    );
    const [row] = rows(container);
    expect(row.textContent).toContain('accepted');
    expect(row.textContent).not.toContain('discarded');
  });

  it('keeps the discarded badge and never claims acceptance for a rejected repair', () => {
    const { container } = render(
      <VersionHistoryPanel
        versions={[version({ id: 'b', outcome: 'discarded' })]}
        onClear={() => {}}
        language="en"
      />,
    );
    const [row] = rows(container);
    expect(row.textContent).toContain('discarded');
    expect(row.textContent).not.toContain('accepted');
  });

  it('does not badge upload rows — only repairs have a verdict to report', () => {
    const { container } = render(
      <VersionHistoryPanel
        versions={[version({ id: 'c', action: 'upload', outcome: 'applied' })]}
        onClear={() => {}}
        language="en"
      />,
    );
    const [row] = rows(container);
    expect(row.textContent).not.toContain('accepted');
    expect(row.textContent).not.toContain('discarded');
  });

  it('localises the badge with the rest of the panel', () => {
    const { container } = render(
      <VersionHistoryPanel versions={[version({ id: 'd' })]} onClear={() => {}} language="zh" />,
    );
    const [row] = rows(container);
    expect(row.textContent).toContain('已采用');
  });
});
