/**
 * Phase 3 — sampleWallThickness gains an optional PrintSettings param.
 *
 * Thin-wall rule (ASSUMPTION A/B, see shared/domain/printSettings.ts):
 * effective threshold = 2 × lineWidthMm. At defaults 2 × 0.4 = 0.8 mm —
 * identical to DEFAULT_ANALYSIS_THRESHOLDS.wallThickness.thinWallMm, so
 * omitting settings (or passing DEFAULT_PRINT_SETTINGS) changes no output.
 *
 * The 2× line-width rule is empirical (ASSUMPTION A), so the derived
 * threshold is always labeled HEURISTIC — never MEASURED — whatever the
 * line-width source; that source itself stays in PrintSettings.lineWidthMm.
 */
import { describe, it, expect } from 'vitest';
import {
  sampleWallThickness,
  effectiveThinWallMm,
  deriveWtStatus,
} from '@/analysis/wallThickness';
import {
  DEFAULT_PRINT_SETTINGS,
  type PrintSettings,
} from '@shared/domain/printSettings';
import { fromThreeBufferGeometry } from '@/analysis/geometryConversion';
import { createThinPlate, createThinWalledTube } from './geometry';

function modelOf(geo: import('three').BufferGeometry) {
  return fromThreeBufferGeometry(geo);
}

/** 0.8 mm user-provided line width → threshold 1.6 mm. */
const USER_LINE_WIDTH_08: PrintSettings = {
  ...DEFAULT_PRINT_SETTINGS,
  lineWidthMm: { value: 0.8, source: 'user' },
};

describe('effectiveThinWallMm', () => {
  it('DEFAULT threshold equals 2 × DEFAULT line width', () => {
    expect(effectiveThinWallMm(DEFAULT_PRINT_SETTINGS)).toBe(
      2 * DEFAULT_PRINT_SETTINGS.lineWidthMm.value,
    );
    // …and equals today's shipped threshold, so defaults change no output.
    expect(effectiveThinWallMm(DEFAULT_PRINT_SETTINGS)).toBe(0.8);
    expect(effectiveThinWallMm()).toBe(0.8);
  });
});

describe('sampleWallThickness with optional PrintSettings', () => {
  it('default settings give the same verdict as omitting settings', () => {
    const model = modelOf(createThinPlate(0.4, 30, 30));
    const omitted = sampleWallThickness(model.positions, model.indices);
    const withDefaults = sampleWallThickness(
      model.positions,
      model.indices,
      undefined,
      undefined,
      undefined,
      undefined,
      DEFAULT_PRINT_SETTINGS,
    );
    expect(withDefaults.thinWallCount).toBe(omitted.thinWallCount);
    expect(withDefaults.thinWallRatio).toBe(omitted.thinWallRatio);
    expect(withDefaults.minThickness).toBe(omitted.minThickness);
    expect(withDefaults.thinWallThresholdMm).toBe(omitted.thinWallThresholdMm);
    expect(deriveWtStatus(withDefaults.thinWallRatio, withDefaults.p5Thickness)).toBe(
      deriveWtStatus(omitted.thinWallRatio, omitted.p5Thickness),
    );
    // Today's known verdict on this fixture: a 0.4 mm plate IS thin.
    expect(omitted.thinWallCount).toBeGreaterThan(0);
  });

  it('0.8 mm line width flips the thin-wall verdict on the same fixture', () => {
    const model = modelOf(createThinPlate(1.0, 30, 30)); // 1.0 mm wall
    const base = sampleWallThickness(model.positions, model.indices); // threshold 0.8
    const wide = sampleWallThickness(
      model.positions,
      model.indices,
      undefined,
      undefined,
      undefined,
      undefined,
      USER_LINE_WIDTH_08,
    ); // threshold 1.6
    expect(effectiveThinWallMm(USER_LINE_WIDTH_08)).toBe(1.6);
    expect(base.thinWallCount).toBe(0);
    expect(base.thinWallThresholdMm).toBe(0.8);
    expect(wide.thinWallThresholdMm).toBe(1.6);
    expect(wide.thinWallCount).toBeGreaterThan(0);
    expect(deriveWtStatus(base.thinWallRatio, base.p5Thickness)).toBe('good');
    expect(deriveWtStatus(wide.thinWallRatio, wide.p5Thickness)).toBe('critical');
  });

  it('runs the same comparison on a tiny model (<600 vertices)', () => {
    const model = modelOf(createThinWalledTube(10, 1, 20)); // 256 vertices
    expect(model.positions.length / 3).toBeLessThan(600);
    const base = sampleWallThickness(model.positions, model.indices);
    const wide = sampleWallThickness(
      model.positions,
      model.indices,
      undefined,
      undefined,
      undefined,
      undefined,
      USER_LINE_WIDTH_08,
    );
    expect(base.thinWallCount).toBe(0); // wall ≈1.0 mm > 0.8
    expect(wide.thinWallCount).toBeGreaterThan(0); // wall < 1.6
  });

  it('threshold is always labeled HEURISTIC, whatever the line-width source', () => {
    const model = modelOf(createThinPlate(0.4, 30, 30));
    const withDefaults = sampleWallThickness(
      model.positions,
      model.indices,
      undefined,
      undefined,
      undefined,
      undefined,
      DEFAULT_PRINT_SETTINGS,
    );
    expect(withDefaults.thinWallThresholdLabel).toBe('HEURISTIC');
    // Omitted settings are the shipped default → also HEURISTIC.
    expect(sampleWallThickness(model.positions, model.indices).thinWallThresholdLabel).toBe(
      'HEURISTIC',
    );
    // The 2× line-width rule (ASSUMPTION A) is empirical: a user-provided
    // line width does NOT make the derived threshold MEASURED — only the
    // line width's own source (kept in PrintSettings.lineWidthMm) is 'user'.
    const wide = sampleWallThickness(
      model.positions,
      model.indices,
      undefined,
      undefined,
      undefined,
      undefined,
      USER_LINE_WIDTH_08,
    );
    expect(wide.thinWallThresholdLabel).toBe('HEURISTIC');
  });
});
