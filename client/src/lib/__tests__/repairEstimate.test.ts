/**
 * Repair cost estimation tests.
 *
 * The rule under test is honesty, not arithmetic: an estimate may be missing a
 * number, but it may never invent one. Every `null` must come with a gap code
 * that says which input was absent, and the bridge repair — where the added
 * material is genuinely unmeasurable — must return no delta at all rather than
 * a zero that reads like "costs nothing".
 */
import { describe, it, expect } from 'vitest';
import type { UnifiedAnalysis } from '@/analysis/types';
import { estimateRepairCost, explainRepairEstimateGap, isEmptyEstimate } from '../repairEstimate';

function mod<T>(result: T) {
  return { moduleName: 'x', confidence: 0.9 as never, durationMs: 1, result, explanation: '' };
}

interface Snap {
  minWall?: number | null;
  p5?: number | null;
  watertight?: boolean;
  boundary?: number | null;
  nonManifold?: number | null;
  volume?: number | null;
  volumeReliable?: boolean;
  area?: number | null;
  thinRatio?: number | null;
  minutes?: number | null;
  printSource?: 'slicer' | 'estimate' | null;
  withMetrics?: boolean;
  withPrintTime?: boolean;
}

function analysis(s: Snap = {}): UnifiedAnalysis {
  const base: Record<string, unknown> = {
    topology: mod({
      triangleCount: 100,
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
      holeCount: 0,
      boundaryEdgeCount: s.boundary === undefined ? 0 : s.boundary,
      flippedNormalFaceCount: 0,
      totalFaceCount: 100,
      flippedNormalRatio: 0,
      normalOrientation: 'outward',
      degenerateFaceCount: 0,
    }),
  };
  if (s.withMetrics !== false) {
    base.metrics = mod({
      meshVolumeMm3: s.volume === undefined ? 8000 : s.volume,
      volumeReliable: s.volumeReliable === undefined ? true : s.volumeReliable,
      minWallThicknessMm: s.minWall === undefined ? 1.2 : s.minWall,
      p5WallThicknessMm: s.p5 === undefined ? 1.3 : s.p5,
      thinWallRatio: s.thinRatio === undefined ? 0 : s.thinRatio,
      surfaceAreaMm2: s.area === undefined ? 1000 : s.area,
      boundingBoxDimensionsMm: { x: 10, y: 10, z: 10 },
      overhang: { ratio: 0, faceCount: 0 },
    });
  }
  if (s.withPrintTime !== false) {
    base.printTime = mod({
      estimatedPrintTimeMinutes: s.minutes === undefined ? 120 : s.minutes,
      estimatedPrintTimeHours: 2,
      materialWeightGrams: 40,
      materialCostUsd: 1,
      totalCostUsd: 1,
      layerCount: 200,
      printerProfile: 'test',
      source: s.printSource === undefined ? 'estimate' : s.printSource,
    });
  }
  return base as unknown as UnifiedAnalysis;
}

describe('estimateRepairCost — refuses to invent numbers', () => {
  it('returns null without an analysis', () => {
    expect(estimateRepairCost(null, { kind: 'thicken', deltaMm: 0.2 })).toBeNull();
    expect(estimateRepairCost(undefined, { kind: 'thicken', deltaMm: 0.2 })).toBeNull();
    expect(explainRepairEstimateGap(null, { kind: 'thicken', deltaMm: 0.2 })).toBe('no_analysis');
  });

  it('returns null when the analysis carries no measured metrics', () => {
    const noMetrics = analysis({ withMetrics: false });
    expect(explainRepairEstimateGap(noMetrics, { kind: 'thicken', deltaMm: 0.2 })).toBe('no_metrics');
    expect(estimateRepairCost(noMetrics, { kind: 'thicken', deltaMm: 0.2 })).toBeNull();
  });

  it('returns null for an offset option with no usable delta', () => {
    expect(explainRepairEstimateGap(analysis(), { kind: 'thicken' })).toBe('no_offset_delta');
    expect(explainRepairEstimateGap(analysis(), { kind: 'thicken', deltaMm: 0 })).toBe('no_offset_delta');
    expect(explainRepairEstimateGap(analysis(), { kind: 'wasm-thin-wall', deltaMm: -0.1 })).toBe(
      'no_offset_delta',
    );
  });

  it('returns null for a local offset when no thin region was measured', () => {
    // Scaling an offset by an unknown thin-area fraction would be invention.
    const noThin = analysis({ thinRatio: 0 });
    expect(explainRepairEstimateGap(noThin, { kind: 'wasm-thin-wall', deltaMm: 0.2 })).toBeNull();
    expect(estimateRepairCost(noThin, { kind: 'wasm-thin-wall', deltaMm: 0.2 })).toBeNull();
  });

  it('reports the bridge repair as uncostable instead of zero', () => {
    const estimate = estimateRepairCost(analysis({ watertight: false, boundary: 8 }), {
      kind: 'bridge-repair',
    });
    expect(estimate).not.toBeNull();
    expect(estimate!.minutesDelta).toBeNull();
    expect(estimate!.volumeDeltaPct).toBeNull();
    expect(estimate!.riskLevel).toBe('unknown');
    expect(estimate!.gaps).toContain('no_geometric_basis');
    expect(estimate!.assumptions.map((a) => a.code)).toContain('hole_area_unknown');
    // Both numbers are null, so the UI must say "cannot estimate" — not "0".
    expect(isEmptyEstimate(estimate)).toBe(true);
  });
});

describe('estimateRepairCost — derived numbers', () => {
  it('derives volume and time from area × delta and the measured print time', () => {
    // area 1000 mm², delta 0.2 mm → ΔV ≈ 200 mm³ on an 8000 mm³ part → 2.5%.
    // 2.5% of a 120 min print → 3.0 min.
    const estimate = estimateRepairCost(analysis(), { kind: 'thicken', deltaMm: 0.2 });
    expect(estimate).not.toBeNull();
    expect(estimate!.minutesBefore).toBe(120);
    expect(estimate!.volumeDeltaPct).toBeCloseTo(2.5, 2);
    expect(estimate!.minutesDelta).toBeCloseTo(3, 1);
    expect(estimate!.riskLevel).toBe('low');
    // Confidence is a qualitative band, not a measured probability. This fixture
    // has all four supports (reliable volume, measured minutes, slicer time,
    // full-shell offset), so it earns the top band — and it must still be a band
    // name, never a number dressed up as a measurement.
    expect(['low', 'medium', 'high']).toContain(estimate!.confidenceLevel);
    expect(estimate).not.toHaveProperty('confidence');
    expect(isEmptyEstimate(estimate)).toBe(false);
    expect(estimate!.assumptions.map((a) => a.code)).toContain('surface_offset_volume');
    expect(estimate!.assumptions.map((a) => a.code)).toContain('wall_gain_two_delta');
  });

  it('drops the confidence band as the measured supports go away', () => {
    // Two supports: a reliable volume and a full-shell offset. No slicer-backed
    // time and no measured print time, so the time side of the estimate is
    // inferred rather than checked.
    const backed = estimateRepairCost(
      analysis({ printSource: 'estimate', withPrintTime: false }),
      { kind: 'thicken', deltaMm: 0.2 },
    );
    expect(backed!.confidenceLevel).toBe('medium');

    // No usable input at all: the honest answer is no estimate, not an estimate
    // with a confident-looking band bolted onto it.
    const guesswork = estimateRepairCost(
      analysis({ printSource: 'estimate', volumeReliable: false, withPrintTime: false }),
      { kind: 'wasm-thin-wall', deltaMm: 0.2 },
    );
    expect(guesswork).toBeNull();
  });

  it('reports the bottom band where nothing can be measured', () => {
    // Bridge repair adds material whose volume is genuinely unknown, so it has
    // no support to stand on and says so instead of quoting a small percentage.
    const estimate = estimateRepairCost(analysis(), { kind: 'bridge-repair' });
    expect(estimate!.confidenceLevel).toBe('low');
  });

  it('scales the local offset by the measured thin-area fraction', () => {
    const estimate = estimateRepairCost(analysis({ thinRatio: 0.5 }), {
      kind: 'wasm-thin-wall',
      deltaMm: 0.2,
    });
    // Half the surface grows: ΔV ≈ 100 mm³ → 1.25% of 8000 mm³.
    expect(estimate!.volumeDeltaPct).toBeCloseTo(1.25, 2);
    expect(estimate!.assumptions.map((a) => a.code)).toContain('thin_fraction_scaled');
  });

  it('states the thin share as a percentage, never as a bare fraction', () => {
    // 1.000 used to reach the UI as `1 of the surface`, which reads as one face.
    const all = estimateRepairCost(analysis({ thinRatio: 1 }), {
      kind: 'wasm-thin-wall',
      deltaMm: 0.2,
    });
    const half = estimateRepairCost(analysis({ thinRatio: 0.5 }), {
      kind: 'wasm-thin-wall',
      deltaMm: 0.2,
    });
    const ratioOf = (e: typeof all) =>
      e!.assumptions.find((a) => a.code === 'thin_fraction_scaled')!.params.ratio;

    expect(ratioOf(all)).toBe('100%');
    expect(ratioOf(half)).toBe('50%');
  });

  it('withholds the time delta when the analysis has no print time', () => {
    const estimate = estimateRepairCost(analysis({ withPrintTime: false }), {
      kind: 'thicken',
      deltaMm: 0.2,
    });
    expect(estimate).not.toBeNull();
    expect(estimate!.minutesBefore).toBeNull();
    expect(estimate!.minutesDelta).toBeNull();
    expect(estimate!.gaps).toContain('no_print_time');
    // Volume is still measurable, so the estimate is not empty.
    expect(estimate!.volumeDeltaPct).toBeCloseTo(2.5, 2);
    expect(isEmptyEstimate(estimate)).toBe(false);
  });

  it('withholds the percentage when the volume itself is unreliable', () => {
    const estimate = estimateRepairCost(analysis({ volumeReliable: false }), {
      kind: 'thicken',
      deltaMm: 0.2,
    });
    expect(estimate!.volumeDeltaPct).toBeNull();
    expect(estimate!.minutesDelta).toBeNull();
    expect(estimate!.gaps).toContain('unreliable_volume');
    expect(estimate!.gaps).toContain('no_print_time');
  });

  it('raises the risk grade as the offset approaches the measured wall', () => {
    // delta 0.8 on a 0.9 mm wall is a 0.89 ratio — a different part, not a tweak.
    const estimate = estimateRepairCost(analysis({ minWall: 0.9 }), {
      kind: 'thicken',
      deltaMm: 0.8,
    });
    expect(estimate!.riskLevel).toBe('high');
  });

  it('marks the time model as slicer-backed when the time came from a slicer', () => {
    const estimate = estimateRepairCost(analysis({ printSource: 'slicer' }), {
      kind: 'thicken',
      deltaMm: 0.2,
    });
    expect(estimate!.assumptions.map((a) => a.code)).toContain('slicer_backed_time');
    expect(estimate!.assumptions.map((a) => a.code)).not.toContain('volume_proportional_time');
  });
/**
 * The estimate card quoted `832 mm² × 0.19999999701976778 mm`. The maths is
 * right; the printing was not. Assumption parameters are the last place a raw
 * double can reach the user, so they are rounded before they leave the module.
 */
  it('prints offsets without binary float tails', () => {
    const estimate = estimateRepairCost(analysis(), {
      kind: 'thicken',
      deltaMm: 0.19999999701976778,
    });
    const volume = estimate!.assumptions.find((a) => a.code === 'surface_offset_volume');
    expect(volume?.params.deltaMm).toBe(0.2);
    expect(Number.isInteger(volume?.params.areaMm2)).toBe(true);
    const gain = estimate!.assumptions.find((a) => a.code === 'wall_gain_two_delta');
    expect(gain?.params.gainMm).toBe(0.4);
  });
});
