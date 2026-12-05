import { describe, it, expect } from 'vitest';
import * as THREE from 'three';
import { fromThreeBufferGeometry } from '../geometryConversion';
import type { GeometryModel } from '../geometryModel';
import { runAnalysisPipeline } from '../pipeline';
import { sampleWallThickness } from '../wallThickness';
import { createSingleTriangleModel } from './testMeshes';
import { recommendManufacturing } from '../../lib/manufacturingRecommendation';

/**
 * Regression guard for `Min wall Infinitymm ...`.
 *
 * A 20 mm solid cube used to report `Min wall Infinitymm exceeds FDM minimum of
 * 0.8mm`: the sampler measured nothing (every ray left the part because the STL
 * winding was inverted), the metrics were `null`, and the report layer coerced
 * `null` into `Infinity` through `?? Infinity`. These tests pin both halves of
 * the contract:
 *   - calculation layer: a wall statistic is a finite number or `null`
 *   - report layer: no `Infinity` / `NaN` ever reaches user-facing text
 */

/** Closed box resting on the bed, optionally with every triangle's winding flipped. */
function boxModel(w: number, h: number, d: number, invertWinding = false): GeometryModel {
  const geo = new THREE.BoxGeometry(w, h, d);
  geo.translate(0, 0, d / 2);
  if (invertWinding) {
    const idx = geo.getIndex()!.array as ArrayLike<number>;
    const flipped = new Uint32Array(idx.length);
    for (let i = 0; i < idx.length; i += 3) {
      flipped[i] = idx[i];
      flipped[i + 1] = idx[i + 2];
      flipped[i + 2] = idx[i + 1];
    }
    geo.setIndex(new THREE.BufferAttribute(flipped, 1));
  }
  geo.computeVertexNormals();
  return fromThreeBufferGeometry(geo);
}

const NON_FINITE_TEXT = /Infinity|NaN/;

function allRecommendationText(analysis: ReturnType<typeof runAnalysisPipeline>): string[] {
  return recommendManufacturing(analysis, 'prototype').flatMap(r => [...r.reasons, ...r.warnings]);
}

function expectFiniteOrNull(v: number | null, label: string): void {
  if (v === null) return;
  expect(Number.isFinite(v), `${label} must be finite or null, got ${v}`).toBe(true);
}

describe('min wall: inverted winding solid', () => {
  it('measures the 20 mm cube instead of reporting nothing', () => {
    const model = boxModel(20, 20, 20, true);
    const analysis = runAnalysisPipeline(model, { fileName: 'cube_inverted.stl' });
    const m = analysis.metrics.result!;

    expect(m.boundingBoxDimensionsMm.x).toBeCloseTo(20, 3);
    expect(m.minWallThicknessMm).not.toBeNull();
    expect(m.minWallThicknessMm!).toBeCloseTo(20, 1);
    expectFiniteOrNull(m.p5WallThicknessMm, 'p5');
    expectFiniteOrNull(m.avgWallThicknessMm, 'avg');
    expectFiniteOrNull(m.medianWallThicknessMm, 'median');
  });

  it('never prints Infinity or NaN in manufacturing advice', () => {
    const analysis = runAnalysisPipeline(boxModel(20, 20, 20, true), { fileName: 'cube_inverted.stl' });
    const text = allRecommendationText(analysis);

    expect(text.length).toBeGreaterThan(0);
    for (const line of text) expect(line).not.toMatch(NON_FINITE_TEXT);
    // The wall figure that is printed must be the measured thickness.
    expect(text.some(l => l.includes('Min wall 20.00mm'))).toBe(true);
  });
});

describe('min wall: solid block with no thin-wall samples', () => {
  it('reports a finite min wall and zero thin-wall samples', () => {
    const analysis = runAnalysisPipeline(boxModel(20, 20, 20), { fileName: 'cube_solid.stl' });
    const m = analysis.metrics.result!;

    expect(m.minWallThicknessMm!).toBeCloseTo(20, 1);
    expect(m.thinWallCount).toBe(0);
    expect(m.thinWallRatio).toBe(0);
    expect(m.thinWallPercentage).toBe(0);
    expectFiniteOrNull(m.minWallThicknessMm, 'min');
    expectFiniteOrNull(m.p1WallThicknessMm, 'p1');
    expectFiniteOrNull(m.p10WallThicknessMm, 'p10');
  });

  it('produces no Infinity/NaN text', () => {
    const text = allRecommendationText(runAnalysisPipeline(boxModel(20, 20, 20), { fileName: 'cube_solid.stl' }));
    for (const line of text) expect(line).not.toMatch(NON_FINITE_TEXT);
  });

  it('keeps the sampler honest when the bounding box cannot be derived', () => {
    // No positions → the diagonal is Infinity. The sampler must answer "not
    // measured" rather than pushing an Infinity ray budget into the samples.
    const indices = new Uint32Array([0, 1, 2, 0, 2, 3, 0, 1, 2, 0, 2, 3]);
    const r = sampleWallThickness(new Float32Array(0), indices);
    expect(r.minThickness).toBeNull();
    expect(r.p5Thickness).toBeNull();
    expect(r.avgThickness).toBeNull();
    expect(r.samples.every(s => Number.isFinite(s.thickness))).toBe(true);
  });

  it('does not invent a wall figure when nothing was measured', () => {
    const analysis = runAnalysisPipeline(createSingleTriangleModel(), { fileName: 'plate.stl' });
    expect(analysis.metrics.result!.minWallThicknessMm).toBeNull();
    const text = allRecommendationText(analysis);
    for (const line of text) expect(line).not.toMatch(NON_FINITE_TEXT);
    // Unmeasured walls must not produce a wall claim at all.
    expect(text.some(l => l.includes('Min wall'))).toBe(false);
  });
});

describe('min wall: normal thin-wall model is unchanged', () => {
  it('still measures the 0.5 mm wall and keeps the threshold verdict', () => {
    const analysis = runAnalysisPipeline(boxModel(20, 20, 0.5), { fileName: 'thin_plate.stl' });
    const m = analysis.metrics.result!;

    expect(m.minWallThicknessMm!).toBeCloseTo(0.5, 2);
    expect(m.minWallThicknessMm!).toBeGreaterThan(0);
    expect(m.thinWallCount).toBeGreaterThan(0);
    expect(m.thinWallRatio).toBeGreaterThan(0);
    expect(m.thinWallRatio).toBeLessThanOrEqual(1);
    expectFiniteOrNull(m.p5WallThicknessMm, 'p5');

    const fdm = recommendManufacturing(analysis, 'prototype').find(r => r.processId === 'fdm')!;
    // 0.5mm < 0.8mm but >= 0.48mm (60% of the FDM minimum) → "marginal", the
    // same band the rule used before this fix.
    expect(fdm.warnings.some(w => w.includes('Min wall 0.50mm is marginal for FDM (min 0.8mm)'))).toBe(true);
    for (const line of [...fdm.reasons, ...fdm.warnings]) expect(line).not.toMatch(NON_FINITE_TEXT);
  });

  it('keeps the below-minimum verdict for a 0.3 mm wall', () => {
    const analysis = runAnalysisPipeline(boxModel(20, 20, 0.3), { fileName: 'thin_plate_03.stl' });
    expect(analysis.metrics.result!.minWallThicknessMm!).toBeCloseTo(0.3, 2);
    const fdm = recommendManufacturing(analysis, 'prototype').find(r => r.processId === 'fdm')!;
    expect(fdm.warnings.some(w => w.includes('Min wall 0.30mm is below FDM minimum of 0.8mm — may fail'))).toBe(true);
    for (const line of [...fdm.reasons, ...fdm.warnings]) expect(line).not.toMatch(NON_FINITE_TEXT);
  });
});
