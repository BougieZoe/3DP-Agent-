/**
 * End-to-end: a stated line width must change the verdict the pipeline emits.
 *
 * The unit tests pin the arithmetic; this one pins the *wiring*. A bridge
 * function nobody calls is the classic way this kind of change ships broken:
 * types check, tests pass, and the product still judges every model against
 * 0.8 mm.
 *
 * Fixture: a 1.0 mm plate. Under the shipped 0.8 mm threshold it is fine;
 * under a 1.6 mm threshold (2 × a 0.8 mm bead) it is a thin wall. Same
 * geometry, same code path, one parameter apart.
 */
import { describe, it, expect } from 'vitest';
import { runAnalysisPipeline } from '@/analysis/pipeline';
import { fromThreeBufferGeometry } from '@/analysis/geometryConversion';
import { cacheKeyFromParts } from '@/lib/analysisCache';
import { DEFAULT_PRINT_SETTINGS, type PrintSettings } from '@shared/domain/printSettings';
import type { MetricsResult } from '@/analysis/types';
import { createThinPlate } from './geometry';

function plate(): ReturnType<typeof fromThreeBufferGeometry> {
  return fromThreeBufferGeometry(createThinPlate(1.0, 30, 30));
}

function wideBead(): PrintSettings {
  return { ...DEFAULT_PRINT_SETTINGS, lineWidthMm: { value: 0.8, source: 'user' } };
}

function metricsOf(result: ReturnType<typeof runAnalysisPipeline>): MetricsResult {
  const metrics = result.metrics as unknown as { result: MetricsResult };
  return metrics.result;
}

describe('pipeline print settings wiring', () => {
  it('keeps the shipped verdict when no settings are stated', () => {
    const result = metricsOf(runAnalysisPipeline(plate(), { language: 'en' }));
    // 1.0 mm wall vs 0.8 mm threshold → thick enough.
    expect(result.thinWallCount).toBe(0);
  });

  it('turns a 1.0 mm wall into a thin wall once the bead is 0.8 mm wide', () => {
    const result = metricsOf(
      runAnalysisPipeline(plate(), { language: 'en', printSettings: wideBead() }),
    );
    // Threshold 1.6 mm > 1.0 mm wall.
    expect(result.thinWallCount).toBeGreaterThan(0);
  });

  it('produces byte-identical metrics for default settings and for no settings', () => {
    const omitted = metricsOf(runAnalysisPipeline(plate(), { language: 'en' }));
    const stated = metricsOf(
      runAnalysisPipeline(plate(), { language: 'en', printSettings: DEFAULT_PRINT_SETTINGS }),
    );
    // 2 × 0.4 mm = 0.8 mm — the user restating the default must not move a
    // single number, otherwise every "I typed 0.4" user silently loses trust
    // in comparisons against earlier results.
    expect(stated).toEqual(omitted);
  });

  it('honours a narrower bead by calling fewer walls thin', () => {
    const narrow = metricsOf(
      runAnalysisPipeline(plate(), {
        language: 'en',
        printSettings: { ...DEFAULT_PRINT_SETTINGS, lineWidthMm: { value: 0.25, source: 'user' } },
      }),
    );
    // Threshold 0.5 mm < 1.0 mm wall.
    expect(narrow.thinWallCount).toBe(0);
  });
});

describe('analysis cache key', () => {
  it('changes when the line width changes', async () => {
    const bare = await cacheKeyFromParts('hash', { language: 'en' });
    const wide = await cacheKeyFromParts('hash', { language: 'en', printSettings: wideBead() });
    // Otherwise a user who widens the bead keeps seeing the old verdict.
    expect(wide).not.toBe(bare);
  });

  it('ignores where the line width came from', async () => {
    const typed = await cacheKeyFromParts('hash', {
      language: 'en',
      printSettings: { ...DEFAULT_PRINT_SETTINGS, lineWidthMm: { value: 0.6, source: 'user' } },
    });
    const sliced = await cacheKeyFromParts('hash', {
      language: 'en',
      printSettings: { ...DEFAULT_PRINT_SETTINGS, lineWidthMm: { value: 0.6, source: 'sliced-file' } },
    });
    // Same physical print, so the cached analysis is still the right answer.
    expect(typed).toBe(sliced);
  });

  it('is stable for the same settings', async () => {
    const a = await cacheKeyFromParts('hash', { language: 'en', printSettings: wideBead() });
    const b = await cacheKeyFromParts('hash', { language: 'en', printSettings: wideBead() });
    expect(a).toBe(b);
  });
});

/**
 * The verdict bar, the wall-thickness legend and the manufacturer export each
 * quote the thin-wall threshold. They quoted the shipped 0.8 mm while the
 * verdict used the user's number: the plate below was judged against 1.6 mm
 * and the label next to it still read "0.8 mm". They now all read
 * `effectiveThresholds`, so what this block pins is that the pipeline records
 * the number the verdict really used, rather than a second derivation that can
 * drift from it.
 */
describe('effective thresholds travel with the analysis', () => {
  it('records the shipped 0.8 mm when the user states nothing', () => {
    const result = runAnalysisPipeline(plate(), { language: 'en' });
    expect(result.effectiveThresholds.wallThickness.thinWallMm).toBe(0.8);
  });

  it('records the 1.6 mm the verdict used for a 0.8 mm bead', () => {
    const result = runAnalysisPipeline(plate(), { language: 'en', printSettings: wideBead() });
    // 2 × 0.8 mm. The 1.0 mm plate is thin because 1.0 < 1.6 — a sentence that
    // only holds if the label quotes 1.6 as well.
    expect(result.effectiveThresholds.wallThickness.thinWallMm).toBeCloseTo(1.6, 10);
    expect(metricsOf(result).thinWallCount).toBeGreaterThan(0);
  });

  it('is not a constant: wider bead ⇒ higher recorded threshold', () => {
    const wide = runAnalysisPipeline(plate(), { language: 'en', printSettings: wideBead() });
    const bare = runAnalysisPipeline(plate(), { language: 'en' });
    expect(wide.effectiveThresholds.wallThickness.thinWallMm)
      .toBeGreaterThan(bare.effectiveThresholds.wallThickness.thinWallMm);
  });

  it('keeps every other threshold untouched by print settings', () => {
    const wide = runAnalysisPipeline(plate(), { language: 'en', printSettings: wideBead() });
    const bare = runAnalysisPipeline(plate(), { language: 'en' });
    // Only the wall-thickness entry is derived from the line width; a settings
    // change must not quietly move the overhang or bed-fit numbers too.
    expect(wide.effectiveThresholds.overhang).toEqual(bare.effectiveThresholds.overhang);
  });
});
