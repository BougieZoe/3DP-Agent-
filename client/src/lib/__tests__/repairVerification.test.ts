/**
 * Repair verification gate tests.
 *
 * Rules under test:
 *  1. Any measured regression rejects the repair, even alongside improvements.
 *  2. Missing baseline or missing re-measurement rejects (cannot verify).
 *  3. "No regression" is accepted but reported separately from improvement.
 *  4. Only measured topology/validation/metrics are consulted.
 */
import { describe, it, expect } from 'vitest';
import type { UnifiedAnalysis } from '@/analysis/types';
import { snapshotRepairMetrics, verifyRepair, verifyThickenRepair } from '../repairVerification';

function mod<T>(result: T) {
  return { moduleName: 'x', confidence: 0.9 as never, durationMs: 1, result, explanation: '' };
}

interface Snap {
  minWall?: number | null;
  p5?: number | null;
  watertight?: boolean | null;
  holes?: number | null;
  boundary?: number | null;
  nonManifold?: number | null;
  volume?: number | null;
  volumeReliable?: boolean | null;
  triangles?: number | null;
  overhangFaces?: number | null;
}

function analysis(s: Snap = {}): UnifiedAnalysis {
  return {
    topology: mod({
      triangleCount: s.triangles ?? 100,
      vertexCount: 60,
      edgeCount: 150,
      manifoldEdgeCount: 150,
      boundaryEdgeCount: s.boundary === undefined ? 0 : s.boundary,
      nonManifoldEdgeCount: s.nonManifold === undefined ? 0 : s.nonManifold,
      shellCount: 1,
      problemEdges: [],
    }),
    validation: mod({
      isWatertight: s.watertight === undefined ? true : s.watertight,
      holeCount: s.holes === undefined ? 0 : s.holes,
      boundaryEdgeCount: s.boundary === undefined ? 0 : s.boundary,
      flippedNormalFaceCount: 0,
      totalFaceCount: 100,
      flippedNormalRatio: 0,
      normalOrientation: 'outward',
      degenerateFaceCount: 0,
    }),
    metrics: mod({
      meshVolumeMm3: s.volume === undefined ? 8000 : s.volume,
      volumeReliable: s.volumeReliable === undefined ? true : s.volumeReliable,
      minWallThicknessMm: s.minWall === undefined ? 1.2 : s.minWall,
      p5WallThicknessMm: s.p5 === undefined ? 1.3 : s.p5,
      thinWallRatio: 0,
      surfaceAreaMm2: 1000,
      boundingBoxDimensionsMm: { x: 10, y: 10, z: 10 },
      overhang: {
        ratio: 0,
        faceCount: s.overhangFaces === undefined ? 0 : s.overhangFaces,
      },
    }),
  } as unknown as UnifiedAnalysis;
}

describe('snapshotRepairMetrics', () => {
  it('returns null when there are no measured modules', () => {
    expect(snapshotRepairMetrics(null)).toBeNull();
    expect(snapshotRepairMetrics({} as UnifiedAnalysis)).toBeNull();
  });

  it('extracts measured facts and keeps missing values null', () => {
    const s = snapshotRepairMetrics(analysis({ minWall: null, holes: null }));
    expect(s?.minWallThicknessMm).toBeNull();
    expect(s?.holeCount).toBeNull();
    expect(s?.isWatertight).toBe(true);
  });
});

describe('verifyRepair', () => {
  it('accepts a repair that fixes holes and thickens walls', () => {
    const before = analysis({ watertight: false, holes: 2, boundary: 8, nonManifold: 4, minWall: 0.5, p5: 0.6 });
    const after = analysis({ watertight: true, holes: 0, boundary: 0, nonManifold: 0, minWall: 1.2, p5: 1.3 });

    const v = verifyRepair(before, after);
    expect(v.accepted).toBe(true);
    expect(v.regressions).toHaveLength(0);
    expect(v.improvements.map((i) => i.code)).toContain('watertight_gained');
    expect(v.summary).toContain('repair verified');
  });

  it('rejects a repair that makes the minimum wall thinner', () => {
    const v = verifyRepair(analysis({ minWall: 1.2 }), analysis({ minWall: 0.8 }));
    expect(v.accepted).toBe(false);
    expect(v.regressions.map((r) => r.code)).toContain('min_wall_decreased');
  });

  it('rejects a repair that makes p5 thinner even if min wall is unchanged', () => {
    const v = verifyRepair(analysis({ p5: 1.3 }), analysis({ p5: 1.0 }));
    expect(v.accepted).toBe(false);
    expect(v.regressions.map((r) => r.code)).toContain('p5_wall_decreased');
  });

  it('rejects newly introduced non-manifold edges', () => {
    const v = verifyRepair(analysis({ nonManifold: 0 }), analysis({ nonManifold: 3 }));
    expect(v.accepted).toBe(false);
    expect(v.regressions.map((r) => r.code)).toContain('non_manifold_increased');
  });

  it('rejects new boundary edges, new holes, or lost watertightness', () => {
    const boundary = verifyRepair(analysis({ boundary: 0 }), analysis({ boundary: 2 }));
    expect(boundary.regressions.map((r) => r.code)).toContain('boundary_increased');

    const holes = verifyRepair(analysis({ holes: 0 }), analysis({ holes: 1 }));
    expect(holes.regressions.map((r) => r.code)).toContain('holes_increased');

    const watertight = verifyRepair(analysis({ watertight: true }), analysis({ watertight: false }));
    expect(watertight.regressions.map((r) => r.code)).toContain('watertight_lost');
  });

  it('rejects unreliable or implausible volume changes', () => {
    const unreliable = verifyRepair(
      analysis({ volumeReliable: true }),
      analysis({ volumeReliable: false }),
    );
    expect(unreliable.regressions.map((r) => r.code)).toContain('volume_unreliable');

    const implausible = verifyRepair(analysis({ volume: 1000 }), analysis({ volume: 5000 }));
    expect(implausible.regressions.map((r) => r.code)).toContain('volume_implausible');
  });

  /**
   * A ~0 baseline turns any division into noise: 1 mm³ / 1e-16 mm³ reads as
   * 9363038608228014×. The gate still has to reject the change, but it must say
   * why instead of quoting a multiple nobody can interpret.
   */
  it('refuses to quote a volume multiple when the baseline is effectively zero', () => {
    const v = verifyRepair(analysis({ volume: 0 }), analysis({ volume: 1 }));
    const regression = v.regressions.find((r) => r.code === 'volume_implausible');
    expect(regression).toBeDefined();
    expect(regression!.message).not.toMatch(/×/);
    expect(regression!.message).not.toContain('9363038608228014');
    expect(regression!.message).toContain('no ratio');

    const nearZero = verifyRepair(analysis({ volume: 1e-12 }), analysis({ volume: 1 }));
    expect(nearZero.regressions.find((r) => r.code === 'volume_implausible')!.message).not.toMatch(
      /×/,
    );
  });

  it('keeps the multiple (bounded) when both volumes are real', () => {
    const v = verifyRepair(analysis({ volume: 100 }), analysis({ volume: 900 }));
    const message = v.regressions.find((r) => r.code === 'volume_implausible')!.message;
    expect(message).toContain('9.00×');
  });

  it('rejects when the baseline is unavailable or re-analysis produced nothing', () => {
    const noBaseline = verifyRepair(null, analysis());
    expect(noBaseline.accepted).toBe(false);
    expect(noBaseline.regressions.map((r) => r.code)).toContain('baseline_unavailable');

    const noAfter = verifyRepair(analysis(), null);
    expect(noAfter.accepted).toBe(false);
    expect(noAfter.regressions.map((r) => r.code)).toContain('analysis_unavailable');
  });

  it('rejects an empty repaired mesh', () => {
    const v = verifyRepair(analysis({ triangles: 100 }), analysis({ triangles: 0 }));
    expect(v.accepted).toBe(false);
    expect(v.regressions.map((r) => r.code)).toContain('empty_result');
  });

  it('accepts an unchanged mesh but does not claim improvement', () => {
    const v = verifyRepair(analysis(), analysis());
    expect(v.accepted).toBe(true);
    expect(v.improvements).toHaveLength(0);
    expect(v.summary).toContain('no key metric improved');
  });

  it('rejects when a regression coexists with an improvement', () => {
    const before = analysis({ watertight: false, minWall: 1.2 });
    const after = analysis({ watertight: true, minWall: 0.7 });
    const v = verifyRepair(before, after);
    expect(v.accepted).toBe(false);
    expect(v.improvements.map((i) => i.code)).toContain('watertight_gained');
    expect(v.regressions.map((r) => r.code)).toContain('min_wall_decreased');
  });
});
/**
 * The offset path rejected without ever building a verification, so the diff
 * table never rendered and the only evidence was a toast reading
 * "No measured improvement (wall 0.40 → 0.40 mm)". A rejection is exactly when
 * the before/after numbers matter, so these pin the verdict and the codes.
 */
describe('verifyThickenRepair', () => {
  it('rejects an offset that left the wall untouched and records both readings', () => {
    const before = analysis({ minWall: 0.4, p5: 0.4, watertight: true, volume: 160 });
    // Same wall, more volume: the offset ran, it just did not thicken anything.
    const after = analysis({ minWall: 0.4, p5: 0.4, watertight: true, volume: 210 });
    const verification = verifyThickenRepair(before, after);
    expect(verification.accepted).toBe(false);
    const codes = verification.regressions.map((r) => r.code);
    expect(codes).toContain('no_measured_gain');
    expect(codes).not.toContain('result_not_watertight');
    // Both numbers must survive into the row, not just the verdict.
    const gain = verification.regressions.find((r) => r.code === 'no_measured_gain');
    expect(gain?.before).toBeCloseTo(0.4, 3);
    expect(gain?.after).toBeCloseTo(0.4, 3);
    expect(verification.summary.length).toBeGreaterThan(0);
  });

  it('rejects an offset that opened the shell', () => {
    const before = analysis({ minWall: 0.4, p5: 0.4, watertight: true });
    const after = analysis({ minWall: 0.4, p5: 0.45, watertight: false, boundary: 6, holes: 1 });
    const verification = verifyThickenRepair(before, after);
    expect(verification.accepted).toBe(false);
    // Either code proves the shell opened; `watertight_lost` already covers the
    // transition, `result_not_watertight` covers an offset that broke a shell the
    // baseline never had measured as sealed.
    const codes = verification.regressions.map((r) => r.code);
    expect(codes.includes('result_not_watertight') || codes.includes('watertight_lost')).toBe(true);
  });

  it('accepts an offset that measurably thickened the wall and kept it sealed', () => {
    const before = analysis({ minWall: 0.4, p5: 0.4, watertight: true });
    const after = analysis({ minWall: 0.8, p5: 0.85, watertight: true });
    const verification = verifyThickenRepair(before, after);
    expect(verification.accepted).toBe(true);
    expect(verification.regressions).toHaveLength(0);
  });

  it('refuses to accept when there is no baseline to compare against', () => {
    const verification = verifyThickenRepair(null, analysis({ minWall: 0.8, p5: 0.85 }));
    expect(verification.accepted).toBe(false);
  });

  /*
   * The overhang cost is advisory, and this is the case that pins the asymmetry:
   * the real hollow-box-wall04mm.stl run gained wall on every pass and also went
   * 2 → 4 overhang faces on pass 2. Rejecting that would have thrown away a
   * working repair, so `accepted` stays true — but the cost must be in the
   * regressions list, otherwise the panel reads as "everything improved" and the
   * user keeps pressing apply.
   */
  it('keeps an accepted repair that also added overhang faces, and reports the cost', () => {
    const before = analysis({ minWall: 0.4, p5: 0.4, watertight: true, overhangFaces: 2 });
    const after = analysis({ minWall: 0.63, p5: 0.63, watertight: true, overhangFaces: 4 });
    const verification = verifyThickenRepair(before, after);

    expect(verification.accepted).toBe(true);
    const overhang = verification.regressions.find((r) => r.code === 'overhang_increased');
    expect(overhang).toBeDefined();
    expect(overhang?.advisory).toBe(true);
    expect(overhang?.before).toBe(2);
    expect(overhang?.after).toBe(4);
    // The message has to carry the count, because the count is the evidence.
    expect(overhang?.message).toContain('2');
    expect(overhang?.message).toContain('4');
    expect(overhang?.message).toMatch(/support|re-orient/i);
    // The summary is what the toast shows: a price, never a rejection.
    expect(verification.summary).toContain('verified');
    expect(verification.summary).toContain('cost');
  });

  it('reports a single added overhang face — faces are integers, not noise', () => {
    const before = analysis({ minWall: 0.4, p5: 0.4, overhangFaces: 2 });
    const after = analysis({ minWall: 0.7, p5: 0.7, overhangFaces: 3 });
    const verification = verifyThickenRepair(before, after);
    expect(verification.accepted).toBe(true);
    expect(verification.regressions.map((r) => r.code)).toContain('overhang_increased');
  });

  it('says nothing about overhang when the offset reduced it', () => {
    const before = analysis({ minWall: 0.4, p5: 0.4, overhangFaces: 4 });
    const after = analysis({ minWall: 0.7, p5: 0.7, overhangFaces: 2 });
    const verification = verifyThickenRepair(before, after);
    expect(verification.accepted).toBe(true);
    expect(verification.regressions.map((r) => r.code)).not.toContain('overhang_increased');
  });
});
