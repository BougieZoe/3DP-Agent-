/**
 * Regression: the in-browser thicken must actually move geometry.
 *
 * The shipped bug was silent. `localOffset` picked vertices by distance to the
 * thin-wall *sample*, and the sample sits at a triangle centroid — 6.7 mm from
 * the nearest vertex on a 20 mm plate, against a 0.8 mm selection radius. Zero
 * vertices were selected, the original geometry was returned as a clone, the
 * re-analysis measured identical tris/volume, and the run was reported as
 * "the wall did not thicken measurably" with no hint that nothing had run.
 *
 * These tests exercise the real path end to end: parse STL → weld → measure →
 * autoThicken → re-measure, and assert the re-analysis sees different geometry.
 */
import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { autoThicken, isThickenImprovement } from '../autoThicken';
import { fromThreeBufferGeometry, runAnalysisPipeline } from '@/analysis';
import { weldGeometry } from '../weldGeometry';

/**
 * A closed 20 × 20 × 0.4 mm plate: 12 triangles, thin on both faces.
 *
 * BoxGeometry ships 24 split vertices, which reads as 24 open boundary edges
 * and would fail the watertight gate for a reason unrelated to thickening, so
 * the plate goes through the same weld the upload path applies.
 */
function thinPlate(wallMm = 0.4): THREE.BufferGeometry {
  return weldGeometry(new THREE.BoxGeometry(20, 20, wallMm, 1, 1, 1), 4);
}

function analyze(geo: THREE.BufferGeometry) {
  return runAnalysisPipeline(fromThreeBufferGeometry(geo), { fileName: 'probe.stl' });
}

function read(analysis: ReturnType<typeof analyze>) {
  const m = analysis.metrics.result;
  return {
    triangles: analysis.topology.result.triangleCount,
    volume: m.meshVolumeMm3,
    minWall: m.minWallThicknessMm,
    p5Wall: m.p5WallThicknessMm,
    watertight: analysis.validation.result.isWatertight,
    samples: m.wallThicknessSamples,
  };
}

describe('autoThicken moves real geometry', () => {
  it('changes volume and wall thickness, and the re-analysis sees it', async () => {
    const plate = thinPlate();
    const before = read(analyze(plate));
    expect(before.triangles).toBe(12);
    expect(before.watertight).toBe(true);

    const result = await autoThicken(plate, before.p5Wall, 0.8, before.samples);
    expect(result.deltaMm).toBeCloseTo(0.2, 6);
    expect(result.method).toBe('normal-fallback');

    // The offset must move vertices, not return an unchanged clone.
    const src = plate.getAttribute('position');
    const out = result.geometry.getAttribute('position');
    expect(out.count).toBe(src.count);
    let maxShift = 0;
    for (let i = 0; i < src.count; i++) {
      maxShift = Math.max(
        maxShift,
        Math.hypot(out.getX(i) - src.getX(i), out.getY(i) - src.getY(i), out.getZ(i) - src.getZ(i)),
      );
    }
    expect(maxShift).toBeCloseTo(result.deltaMm, 3);

    const after = read(analyze(result.geometry));
    // Volume is the headline evidence: 160 mm³ → ~280 mm³ once both faces
    // move out by 0.2 mm. A vertex offset does not retopologise, so the
    // triangle count legitimately stays at 12 — asserting a change there
    // would only pass by accident.
    expect(after.volume).toBeGreaterThan(before.volume + 1);
    expect(after.triangles).toBe(12);
    expect(after.watertight).toBe(true);
    // The wall has to improve by more than the acceptance tolerance, or the
    // caller discards the run.
    expect(isThickenImprovement(before.p5Wall, after.p5Wall)).toBe(true);
    expect(after.minWall!).toBeGreaterThan(before.minWall!);
  });

  it('reports the vertices it actually moved instead of a silent no-op', async () => {
    const plate = thinPlate();
    const before = read(analyze(plate));
    const result = await autoThicken(plate, before.p5Wall, 0.8, before.samples);
    // Four thin faces (the two 20 × 20 plate faces, two triangles each) share
    // eight welded corner vertices. The old code moved zero of them.
    expect(result.note).toMatch(/on 8 vertices over 4 thin faces/);
  });

  it('refuses instead of returning unchanged geometry when nothing is selected', async () => {
    const plate = thinPlate();
    const before = read(analyze(plate));
    // Samples that claim every face is already thick enough: there is nothing
    // to offset, and the old code returned the input unchanged while the
    // caller blamed the measurement.
    const fatSamples = before.samples.map((s) => ({ ...s, thickness: 5 }));
    await expect(autoThicken(plate, 0.4, 0.8, fatSamples)).rejects.toThrow(
      /nothing to thicken here/,
    );
  });
});
