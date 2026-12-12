/**
 * Repair option ranking tests.
 *
 * Ranking exists so the UI can offer one strong default plus an escape hatch.
 * The rules under test: only one option may be recommended, the recommendation
 * must be explained by the metric that actually failed, and a clean part gets
 * no repair suggestion at all.
 */
import { describe, it, expect } from 'vitest';
import type { UnifiedAnalysis } from '@/analysis/types';
import type { GeometrySuggestion } from '@/components/causality/counterfactualEngine';
import { rankRepairOptions, targetWallMmOf } from '../repairRecommendation';

function mod<T>(result: T) {
  return { moduleName: 'x', confidence: 0.9 as never, durationMs: 1, result, explanation: '' };
}

interface Snap {
  minWall?: number | null;
  p5?: number | null;
  watertight?: boolean;
  holes?: number | null;
  boundary?: number | null;
  nonManifold?: number | null;
  volume?: number | null;
  volumeReliable?: boolean;
  area?: number | null;
  thinRatio?: number | null;
  thinCount?: number;
  samples?: number;
  minutes?: number | null;
}

function analysis(s: Snap = {}): UnifiedAnalysis {
  return {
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
      thinWallRatio: s.thinRatio === undefined ? 0 : s.thinRatio,
      thinWallCount: s.thinCount === undefined ? 0 : s.thinCount,
      wallThicknessSamples:
        s.samples === undefined ? [] : Array.from({ length: s.samples }, () => ({ thicknessMm: 0.5 })),
      surfaceAreaMm2: s.area === undefined ? 1000 : s.area,
      boundingBoxDimensionsMm: { x: 10, y: 10, z: 10 },
      overhang: { ratio: 0, faceCount: 0 },
    }),
    printTime: mod({
      estimatedPrintTimeMinutes: s.minutes === undefined ? 120 : s.minutes,
      estimatedPrintTimeHours: 2,
      materialWeightGrams: 40,
      materialCostUsd: 1,
      totalCostUsd: 1,
      layerCount: 200,
      printerProfile: 'test',
      source: 'estimate',
    }),
  } as unknown as UnifiedAnalysis;
}

function suggestion(over: Partial<Record<string, unknown>> = {}): GeometrySuggestion {
  return {
    id: 'sug-1',
    type: 'thicken_wall',
    label: 'thicken',
    description: 'thicken thin wall',
    affectedPositions: [{ x: 1, y: 2, z: 3 }],
    riskReduction: 0.6,
    thermalImprovement: 0.1,
    supportChange: 0,
    patternImpact: 'reduce',
    confidence: 0.7,
    chainComparison: null,
    ...over,
  } as unknown as GeometrySuggestion;
}

describe('targetWallMmOf', () => {
  it('falls back to the default analysis threshold', () => {
    expect(targetWallMmOf(analysis())).toBeCloseTo(0.8, 5);
  });

  it('prefers the effective threshold carried by the analysis', () => {
    const withThreshold = {
      ...analysis(),
      effectiveThresholds: { wallThickness: { thinWallMm: 1.0 } },
    } as unknown as UnifiedAnalysis;
    expect(targetWallMmOf(withThreshold)).toBeCloseTo(1.0, 5);
  });
});

describe('rankRepairOptions', () => {
  it('suggests nothing for a watertight part with adequate walls', () => {
    expect(rankRepairOptions(analysis())).toEqual([]);
  });

  it('returns nothing without an analysis', () => {
    expect(rankRepairOptions(undefined)).toEqual([]);
    expect(rankRepairOptions(null)).toEqual([]);
  });

  it('recommends the server bridge for an open shell and says why', () => {
    const options = rankRepairOptions(analysis({ watertight: false, boundary: 12, minWall: 0.5 }));
    const bridge = options.find((o) => o.id === 'bridge-repair');
    expect(bridge).toBeDefined();
    expect(bridge!.tier).toBe('server');
    expect(bridge!.rationale.code).toBe('closes_open_shell');
    expect(bridge!.addresses).toContain('watertight');
    expect(options.filter((o) => o.recommended)).toHaveLength(1);
    expect(options[0].id).toBe('bridge-repair');
  });

  it('explains a non-manifold repair by the non-manifold edges, not by holes', () => {
    const options = rankRepairOptions(
      analysis({ watertight: true, nonManifold: 6, boundary: 0, holes: 0, minWall: 0.5 }),
    );
    const bridge = options.find((o) => o.id === 'bridge-repair');
    expect(bridge!.rationale.code).toBe('removes_non_manifold_edges');
    expect(bridge!.addresses).toContain('nonManifold');
  });

  it('offers a thicken option whose expected gain is twice the offset', () => {
    const options = rankRepairOptions(analysis({ minWall: 0.5 }));
    const thicken = options.find((o) => o.id === 'thicken');
    expect(thicken).toBeDefined();
    expect(thicken!.tier).toBe('wasm');
    // (0.8 - 0.5) / 2 = 0.15 mm per-surface offset ⇒ +0.30 mm of wall.
    expect(thicken!.deltaMm).toBeCloseTo(0.15, 5);
    expect(thicken!.expectedDelta?.metric).toBe('minWall');
    expect(thicken!.expectedDelta?.before).toBeCloseTo(0.5, 5);
    expect(thicken!.expectedDelta?.expected).toBeCloseTo(0.8, 5);
    expect(thicken!.rationale.code).toBe('raises_min_wall');
    expect(thicken!.recommended).toBe(true);
  });

  it('never recommends two options', () => {
    const options = rankRepairOptions(analysis({ watertight: false, boundary: 9, minWall: 0.5 }), [
      suggestion(),
    ]);
    expect(options.length).toBeGreaterThan(1);
    expect(options.filter((o) => o.recommended)).toHaveLength(1);
  });

  it('surfaces the counterfactual suggestion as a local thin-wall option', () => {
    const options = rankRepairOptions(analysis({ minWall: 0.6, thinRatio: 0.3 }), [suggestion()]);
    const local = options.find((o) => o.id === 'wasm-thin-wall');
    expect(local).toBeDefined();
    expect(local!.suggestionId).toBe('sug-1');
    expect(local!.rationale.code).toBe('wasm_local_thicken');
  });

  it('ignores suggestions that have no localised region to thicken', () => {
    const options = rankRepairOptions(analysis({ minWall: 0.6, thinRatio: 0.3 }), [
      suggestion({ affectedPositions: [] }),
    ]);
    expect(options.find((o) => o.id === 'wasm-thin-wall')).toBeUndefined();
  });

  it('ignores suggestion types other than thicken_wall', () => {
    const options = rankRepairOptions(analysis({ minWall: 0.6, thinRatio: 0.3 }), [
      suggestion({ type: 'add_support' }),
    ]);
    expect(options.find((o) => o.id === 'wasm-thin-wall')).toBeUndefined();
  });

  /**
   * The dialog prints a count and a share on the same screen, and they have to
   * be two readings of one measurement. The share comes from `thinWallRatio`;
   * the count used to come from the suggestion's region list, so a 12-face plate
   * read "9 thin regions" beside "33% of the surface" — nine regions that
   * somehow occupy four faces. Both now come from the wall-thickness samples.
   */
  it('reports the thin count and the share over the same sample set', () => {
    const options = rankRepairOptions(
      analysis({ minWall: 0.6, thinRatio: 0.33, thinCount: 4, samples: 12 }),
      [suggestion()],
    );
    const local = options.find((o) => o.id === 'wasm-thin-wall')!;
    expect(local.rationale.params.thin).toBe(4);
    expect(local.rationale.params.total).toBe(12);
    expect(local.rationale.params.ratio).toBe('33%');
    const cost = local.costEstimate as { assumptions?: { code: string; params?: Record<string, unknown> }[] };
    const assumption = cost.assumptions?.find((a) => a.code === 'thin_fraction_scaled');
    expect(assumption).toBeDefined();
    // The sentence above the assumption must quote the very same share.
    expect(assumption!.params?.ratio).toBe(local.rationale.params.ratio);
  });

  it('never pairs a suggestion region count with a sample share', () => {
    const options = rankRepairOptions(
      analysis({ minWall: 0.6, thinRatio: 1, thinCount: 24, samples: 24 }),
      [suggestion({ affectedPositions: [{ x: 1, y: 2, z: 3 }, { x: 4, y: 5, z: 6 }] })],
    );
    const local = options.find((o) => o.id === 'wasm-thin-wall')!;
    expect(local.rationale.params).not.toHaveProperty('positions');
    expect(local.rationale.params.thin).toBe(24);
    expect(local.rationale.params.ratio).toBe('100%');
  });

  it('carries a cost estimate on every option so the dialog can show it', () => {
    const options = rankRepairOptions(analysis({ watertight: false, boundary: 9, minWall: 0.5 }), [
      suggestion(),
    ]);
    expect(options.length).toBeGreaterThan(0);
    for (const option of options) {
      expect(option.costEstimate === null || typeof option.costEstimate === 'object').toBe(true);
    }
  });
});
