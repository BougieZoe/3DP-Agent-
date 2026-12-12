// @vitest-environment happy-dom
/**
 * Repair diff table tests.
 *
 * Two properties matter on screen and neither is covered by the plain-text
 * summary: a metric that moved the wrong way must be marked as a regression,
 * and numbers from two different verdict policies must not be subtracted at
 * all — the banner replaces the deltas instead of lying about them.
 */
import { describe, it, expect, afterEach } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { RepairDiffTable } from '@/components/RepairDiffTable';
import type { RepairMetricsSnapshot, RepairVerification } from '@/lib/repairVerification';
import { getTranslation } from '@/lib/i18n';
import { VERDICT_POLICY_VERSION } from '@shared/domain/verdictPolicy';

afterEach(cleanup);

// Derived from the shared constant: the policy identity is only allowed to be
// spelled out in `shared/domain/verdictPolicy.ts`, and its test enforces that.
const CURRENT_POLICY = VERDICT_POLICY_VERSION;
const PREVIOUS_POLICY = `${VERDICT_POLICY_VERSION}-prev`;

function snapshot(over: Partial<RepairMetricsSnapshot> = {}): RepairMetricsSnapshot {
  return {
    minWallThicknessMm: 1.2,
    p5WallThicknessMm: 1.3,
    thinWallRatio: 0,
    isWatertight: true,
    holeCount: 0,
    boundaryEdgeCount: 0,
    nonManifoldEdgeCount: 0,
    volumeMm3: 8000,
    volumeReliable: true,
    triangleCount: 100,
    ...over,
  };
}

function verification(over: Partial<RepairVerification> = {}): RepairVerification {
  return {
    accepted: false,
    regressions: [],
    improvements: [],
    before: snapshot(),
    after: snapshot(),
    summary: 'summary',
    ...over,
  };
}

function rowOf(container: HTMLElement, metric: string): HTMLElement | null {
  return container.querySelector(`[data-metric="${metric}"]`);
}

describe('RepairDiffTable', () => {
  it('renders nothing when there is no verification', () => {
    const { container } = render(<RepairDiffTable language="en" verification={null} />);
    expect(container.querySelector('[data-testid="repair-diff-table"]')).toBeNull();
  });

  it('marks a dropped min wall as a red regression', () => {
    const { container } = render(
      <RepairDiffTable
        language="en"
        identity={{ before: 'wall-a', after: 'wall-a' }}
        verification={verification({
          before: snapshot({ minWallThicknessMm: 1.2 }),
          after: snapshot({ minWallThicknessMm: 0.6 }),
          regressions: [
            { code: 'min_wall_decreased', message: 'min wall dropped', before: 1.2, after: 0.6 },
          ],
        })}
      />,
    );
    const row = rowOf(container, 'minWall');
    expect(row).not.toBeNull();
    expect(row!.getAttribute('data-status')).toBe('regression');
    expect(row!.className).toContain('text-red-400');
    // 0.60 - 1.20 = -0.60 mm, shown with the sign.
    expect(row!.textContent).toContain('-0.60 mm');
  });

  it('marks a gained watertight body as a green improvement', () => {
    const { container } = render(
      <RepairDiffTable
        language="en"
        identity={{ before: 'wall-a', after: 'wall-a' }}
        verification={verification({
          accepted: true,
          before: snapshot({ isWatertight: false, boundaryEdgeCount: 12 }),
          after: snapshot({ isWatertight: true, boundaryEdgeCount: 0 }),
          improvements: [
            { code: 'watertight_gained', message: 'now watertight' },
            { code: 'boundary_reduced', message: 'fewer boundary edges' },
          ],
        })}
      />,
    );
    const row = rowOf(container, 'watertight');
    expect(row!.getAttribute('data-status')).toBe('improvement');
    expect(row!.className).toContain('text-emerald-400');
    expect(rowOf(container, 'boundary')!.getAttribute('data-status')).toBe('improvement');
  });

  it('hides every delta and says why when the policies differ', () => {
    const { container } = render(
      <RepairDiffTable
        language="en"
        identity={{ before: CURRENT_POLICY, after: PREVIOUS_POLICY }}
        verification={verification({
          before: snapshot({ minWallThicknessMm: 1.2 }),
          after: snapshot({ minWallThicknessMm: 0.6 }),
          regressions: [
            { code: 'min_wall_decreased', message: 'min wall dropped', before: 1.2, after: 0.6 },
          ],
        })}
      />,
    );
    expect(screen.getByText(getTranslation('en', 'repairDiffNotComparable'))).toBeDefined();
    const row = rowOf(container, 'minWall')!;
    // No number may be shown as a comparable delta in this case.
    expect(row.textContent).not.toContain('-0.60 mm');
    expect(row.textContent).toContain('—');
    expect(row.getAttribute('data-status')).toBe('unknown');
  });

  it('warns that comparability is unknown when no policy identity exists', () => {
    render(
      <RepairDiffTable
        language="en"
        verification={verification({ before: snapshot(), after: snapshot() })}
      />,
    );
    expect(screen.getByText(getTranslation('en', 'repairDiffPolicyUnknown'))).toBeDefined();
  });

  it('renders every snapshot metric as its own row', () => {
    const { container } = render(
      <RepairDiffTable language="en" verification={verification()} />,
    );
    const metrics = Array.from(container.querySelectorAll('[data-metric]')).map((el) =>
      el.getAttribute('data-metric'),
    );
    expect(metrics).toEqual([
      'minWall',
      'p5Wall',
      'thinWallRatio',
      'watertight',
      'holes',
      'boundary',
      'nonManifold',
      // Between topology and volume: overhang is a print-side count, and it was
      // the one missing row that let a 2 → 4 face regression go unseen.
      'overhangFaces',
      'volume',
      'volumeReliable',
      'triangles',
    ]);
  });

  it('shows an overhang increase as a red row with the count in it', () => {
    const { container } = render(
      <RepairDiffTable
        language="en"
        identity={{ before: CURRENT_POLICY, after: CURRENT_POLICY }}
        verification={verification({
          before: snapshot({ overhangFaceCount: 2 }),
          after: snapshot({ overhangFaceCount: 4 }),
        })}
      />,
    );
    const row = rowOf(container, 'overhangFaces')!;
    expect(row.getAttribute('data-status')).toBe('regression');
    expect(row.className).toContain('text-red-400');
    // Arrow = direction (up), colour = verdict (bad); the count is in the row.
    expect(row.textContent).toContain('↑');
    expect(row.textContent).toContain('2');
    expect(row.textContent).toContain('4');
    expect(row.textContent).toContain('+2');
  });

  /**
   * The arrow is the arithmetic channel, the colour is the verdict channel.
   * These cases pin that split down: a min wall that fell is a ↓ *and* red,
   * a boolean that flipped carries no direction at all.
   */
  it('points the arrow at the numeric direction, not at the verdict', () => {
    const { container } = render(
      <RepairDiffTable
        language="en"
        verification={verification({
          before: snapshot({ minWallThicknessMm: 0.33 }),
          after: snapshot({ minWallThicknessMm: 0.04 }),
          regressions: [
            { code: 'min_wall_decreased', message: 'min wall dropped', before: 0.33, after: 0.04 },
          ],
        })}
      />,
    );
    const row = rowOf(container, 'minWall')!;
    // 0.33 → 0.04 is a fall, so the mark is ↓ even though the row is a regression.
    expect(row.getAttribute('data-status')).toBe('regression');
    expect(row.querySelector('[data-arrow]')!.getAttribute('data-arrow')).toBe('↓');
    expect(row.className).toContain('text-red-400');
    expect(row.textContent).toContain('-0.29 mm');
  });

  it('marks a rise as ↑ and an unchanged metric as —', () => {
    const { container } = render(
      <RepairDiffTable
        language="en"
        verification={verification({
          before: snapshot({ minWallThicknessMm: 0.4, triangleCount: 100 }),
          after: snapshot({ minWallThicknessMm: 0.8, triangleCount: 104 }),
          improvements: [
            { code: 'min_wall_increased', message: 'min wall rose', before: 0.4, after: 0.8 },
          ],
        })}
      />,
    );
    expect(
      rowOf(container, 'minWall')!.querySelector('[data-arrow]')!.getAttribute('data-arrow'),
    ).toBe('↑');
    expect(
      rowOf(container, 'triangles')!.querySelector('[data-arrow]')!.getAttribute('data-arrow'),
    ).toBe('↑');
    // Nothing moved on p5 wall: neither colour nor arrow should imply it did.
    expect(
      rowOf(container, 'p5Wall')!.querySelector('[data-arrow]')!.getAttribute('data-arrow'),
    ).toBe('—');
  });

  it('uses a state arrow for boolean metrics instead of a numeric one', () => {
    const { container } = render(
      <RepairDiffTable
        language="en"
        verification={verification({
          before: snapshot({ isWatertight: false, boundaryEdgeCount: 12 }),
          after: snapshot({ isWatertight: true, boundaryEdgeCount: 0 }),
          improvements: [
            { code: 'watertight_gained', message: 'sealed' },
            { code: 'boundary_reduced', message: 'fewer boundary edges' },
          ],
        })}
      />,
    );
    // "no → yes" has no up/down direction.
    expect(
      rowOf(container, 'watertight')!.querySelector('[data-arrow]')!.getAttribute('data-arrow'),
    ).toBe('→');
    expect(
      rowOf(container, 'volumeReliable')!.querySelector('[data-arrow]')!.getAttribute('data-arrow'),
    ).toBe('—');
  });

  it('renders the legend that explains arrows and colour', () => {
    render(<RepairDiffTable language="en" verification={verification()} />);
    const legend = screen.getByTestId('repair-diff-legend');
    expect(legend.textContent).toBe(getTranslation('en', 'repairDiffLegend'));
    expect(legend.textContent).toContain('↑');
    expect(legend.textContent).toContain('↓');
  });
  /**
   * A rejected offset has to be readable, not just announced. `no_measured_gain`
   * and `result_not_watertight` are the two codes the offset path raises when the
   * wall did not move or the shell opened, so each must land on a real row.
   */
  it('shows a rejected offset on the wall and watertight rows, with the legend', () => {
    const { container } = render(
      <RepairDiffTable
        language="en"
        identity={{ before: 'wall-a', after: 'wall-a' }}
        verification={verification({
          accepted: false,
          before: snapshot({ p5WallThicknessMm: 0.4, isWatertight: true, boundaryEdgeCount: 0 }),
          after: snapshot({ p5WallThicknessMm: 0.4, isWatertight: false, boundaryEdgeCount: 7 }),
          regressions: [
            {
              code: 'no_measured_gain',
              message: 'wall 0.40→0.40 mm — the offset did not thicken the wall',
              before: 0.4,
              after: 0.4,
            },
            {
              code: 'result_not_watertight',
              message: 'thickened result is not watertight — the offset opened the shell',
              before: 1,
              after: 0,
            },
          ],
        })}
      />,
    );
    expect(screen.getByTestId('repair-diff-table')).toBeTruthy();
    expect(screen.getByTestId('repair-diff-legend')).toBeTruthy();
    const wall = rowOf(container, 'p5Wall');
    expect(wall).not.toBeNull();
    expect(wall!.getAttribute('data-status')).toBe('regression');
    expect(wall!.className).toContain('text-red-400');
    const sealed = rowOf(container, 'watertight');
    expect(sealed).not.toBeNull();
    expect(sealed!.getAttribute('data-status')).toBe('regression');
  });

  /**
   * A verified offset expresses itself mostly as more material, so the volume
   * row is the row that proves the repair did something. It used to be declared
   * direction-less and stayed grey next to a green min-wall row — the palette
   * said "no opinion" about the one number that moved most.
   */
  it('colours a grown volume as an improvement, not a neutral row', () => {
    const { container } = render(
      <RepairDiffTable
        language="en"
        identity={{ before: 'vol-a', after: 'vol-a' }}
        verification={verification({
          accepted: true,
          before: snapshot({ minWallThicknessMm: 0.4, p5WallThicknessMm: 0.4, volumeMm3: 922.11 }),
          after: snapshot({ minWallThicknessMm: 0.63, p5WallThicknessMm: 0.63, volumeMm3: 1480.77 }),
        })}
      />,
    );
    const volume = rowOf(container, 'volume');
    expect(volume).not.toBeNull();
    expect(volume!.getAttribute('data-status')).toBe('improvement');
    expect(volume!.className).toContain('text-emerald-400');
  });

  it('marks a shrunk volume as a regression — an additive repair losing material is wrong', () => {
    const { container } = render(
      <RepairDiffTable
        language="en"
        identity={{ before: 'vol-b', after: 'vol-b' }}
        verification={verification({
          before: snapshot({ volumeMm3: 1480.77 }),
          after: snapshot({ volumeMm3: 922.11 }),
        })}
      />,
    );
    const volume = rowOf(container, 'volume');
    expect(volume!.getAttribute('data-status')).toBe('regression');
    expect(volume!.className).toContain('text-red-400');
  });

  it('prints volume in mm³, not mm, in every cell of the row', () => {
    const { container } = render(
      <RepairDiffTable
        language="en"
        identity={{ before: 'vol-c', after: 'vol-c' }}
        verification={verification({
          accepted: true,
          before: snapshot({ volumeMm3: 922.11 }),
          after: snapshot({ volumeMm3: 1480.77 }),
        })}
      />,
    );
    const volume = rowOf(container, 'volume');
    const text = volume!.textContent ?? '';
    expect(text).toContain('922.11 mm³');
    expect(text).toContain('1480.77 mm³');
    expect(text).toContain('+558.66 mm³');
    // The bare-`mm` spellings this row used to print must be gone.
    expect(text).not.toContain('922.11 mm ');
    expect(text).not.toContain('+558.66 mm ');
  });
});
