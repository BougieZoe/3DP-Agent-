/**
 * The thin-wall sampler honours whatever threshold it is handed.
 *
 * Design note: print settings reach wall sampling through the threshold table
 * (injected once in the pipeline), not through an extra parameter on
 * `sampleWallThickness`. This file proves that arrangement actually works — the
 * sampler has no opinion about line widths, it just reads
 * `thresholds.wallThickness.thinWallMm`, so a widened table flips its verdict
 * without the sampler knowing print settings exist.
 *
 * Fixture: a 1.0 mm plate — thick under 0.8 mm, thin under 1.6 mm.
 */
import { describe, it, expect } from 'vitest';
import { sampleWallThickness } from '@/analysis/wallThickness';
import { getThresholds } from '@/analysis/thresholds';
import { applyPrintSettingsToThresholds } from '@/analysis/printSettingsThresholds';
import { DEFAULT_PRINT_SETTINGS } from '@shared/domain/printSettings';
import { fromThreeBufferGeometry } from '@/analysis/geometryConversion';
import { createThinPlate } from './geometry';

const model = fromThreeBufferGeometry(createThinPlate(1.0, 30, 30));

function sample(thinWallMm?: number): ReturnType<typeof sampleWallThickness> {
  const thresholds = getThresholds();
  const nullable = thinWallMm === undefined
    ? thresholds
    : { ...thresholds, wallThickness: { ...thresholds.wallThickness, thinWallMm } };
  return sampleWallThickness(
    model.positions,
    model.indices,
    thresholds.wallThickness.maxSamples,
    undefined,
    nullable,
  );
}

describe('sampleWallThickness under a print-settings threshold', () => {
  it('calls a 1.0 mm wall thick at the shipped 0.8 mm threshold', () => {
    expect(sample().thinWallCount).toBe(0);
  });

  it('calls the same wall thin at the 1.6 mm threshold a 0.8 mm bead implies', () => {
    const widened = applyPrintSettingsToThresholds(getThresholds(), {
      ...DEFAULT_PRINT_SETTINGS,
      lineWidthMm: { value: 0.8, source: 'user' },
    });
    expect(widened.wallThickness.thinWallMm).toBe(1.6);
    const result = sampleWallThickness(
      model.positions,
      model.indices,
      widened.wallThickness.maxSamples,
      undefined,
      widened,
    );
    expect(result.thinWallCount).toBeGreaterThan(0);
  });

  it('measures the same geometry either way — only the verdict moves', () => {
    const shipped = sample();
    const widened = sample(1.6);
    // The plate is 1.0 mm whether or not we judge it harshly; sampling numbers
    // must not drift with the threshold, or reports become incomparable.
    expect(widened.minThickness).toBeCloseTo(shipped.minThickness, 6);
    expect(widened.avgThickness).toBeCloseTo(shipped.avgThickness, 6);
    expect(widened.thinWallCount).toBeGreaterThan(shipped.thinWallCount);
  });

  it('keeps sampling untouched at the default threshold', () => {
    const applied = applyPrintSettingsToThresholds(getThresholds(), DEFAULT_PRINT_SETTINGS);
    expect(applied.wallThickness.thinWallMm).toBe(0.8);
    expect(sample(0.8).thinWallCount).toBe(sample().thinWallCount);
  });
});
