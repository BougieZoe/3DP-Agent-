/**
 * Diff-table coverage for the overhang row.
 *
 * The row exists because of a real misfire: hollow-box-wall04mm.stl went 2 → 4
 * overhang faces on the second thicken pass (version history recorded
 * `overhang 4 +2`) while the table showed only min wall / p5 wall / volume
 * improving, so the panel read as "everything got better" and kept recommending
 * another pass. The numbers were already in the snapshot; the row was missing.
 *
 * Rules pinned here:
 *  1. More overhang faces is a regression (red), fewer is an improvement (green).
 *  2. Holding steady is neutral — no colour, no invented change.
 *  3. A policy mismatch hides the delta instead of subtracting across versions.
 */
import { describe, it, expect } from 'vitest';
import type { RepairMetricsSnapshot, RepairVerification } from '../repairVerification';
import { buildRepairDiff, comparePolicy } from '../repairDiff';

function snapshot(over: Partial<RepairMetricsSnapshot> = {}): RepairMetricsSnapshot {
  return {
    minWallThicknessMm: 0.4,
    p5WallThicknessMm: 0.4,
    thinWallRatio: 0.2,
    isWatertight: true,
    holeCount: 0,
    boundaryEdgeCount: 0,
    nonManifoldEdgeCount: 0,
    volumeMm3: 922.11,
    volumeReliable: true,
    triangleCount: 100,
    overhangFaceCount: 2,
    ...over,
  };
}

function verification(
  before: RepairMetricsSnapshot,
  after: RepairMetricsSnapshot,
): RepairVerification {
  return {
    accepted: true,
    regressions: [],
    improvements: [],
    before,
    after,
    summary: '',
  };
}

function overhangRow(diff: ReturnType<typeof buildRepairDiff>) {
  const row = diff.rows.find((candidate) => candidate.metric === 'overhangFaces');
  expect(row).toBeDefined();
  return row!;
}

describe('buildRepairDiff — overhang row', () => {
  it('marks added overhang faces as a regression and keeps the count', () => {
    const diff = buildRepairDiff(
      verification(snapshot({ overhangFaceCount: 2 }), snapshot({ overhangFaceCount: 4 })),
    );
    const row = overhangRow(diff);
    expect(row.unit).toBe('count');
    expect(row.labelKey).toBe('repairDiffOverhangFaces');
    expect(row.before).toBe(2);
    expect(row.after).toBe(4);
    expect(row.delta).toBe(2);
    expect(row.status).toBe('regression');
  });

  it('marks fewer overhang faces as an improvement', () => {
    const diff = buildRepairDiff(
      verification(snapshot({ overhangFaceCount: 4 }), snapshot({ overhangFaceCount: 1 })),
    );
    const row = overhangRow(diff);
    expect(row.delta).toBe(-3);
    expect(row.status).toBe('improvement');
  });

  it('leaves an unchanged count neutral', () => {
    const diff = buildRepairDiff(
      verification(snapshot({ overhangFaceCount: 2 }), snapshot({ overhangFaceCount: 2 })),
    );
    const row = overhangRow(diff);
    expect(row.delta).toBe(0);
    expect(row.status).toBe('unchanged');
  });

  it('reports the row as unknown when either side is unmeasured', () => {
    const diff = buildRepairDiff(
      verification(snapshot({ overhangFaceCount: null }), snapshot({ overhangFaceCount: 4 })),
    );
    const row = overhangRow(diff);
    expect(row.before).toBeNull();
    expect(row.delta).toBeNull();
    expect(row.status).toBe('unknown');
  });

  it('does not subtract overhang counts across different judgement policies', () => {
    const identity = { before: 'thresholds:0.8/45', after: 'thresholds:1.6/45' };
    expect(comparePolicy(identity)).toBe('policy_mismatch');
    const diff = buildRepairDiff(
      verification(snapshot({ overhangFaceCount: 2 }), snapshot({ overhangFaceCount: 4 })),
      identity,
    );
    const row = overhangRow(diff);
    // The readings stay visible; only the verdict is withheld.
    expect(row.before).toBe(2);
    expect(row.after).toBe(4);
    expect(row.delta).toBeNull();
    expect(row.status).toBe('unknown');
    expect(diff.deltasVisible).toBe(false);
  });
});
