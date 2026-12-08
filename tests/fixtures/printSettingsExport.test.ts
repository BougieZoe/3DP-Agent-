/**
 * The manufacturer handoff is the one place the threshold leaves the app, so a
 * stale number here is worse than on screen: a shop reads "below 0.8 mm" on a
 * part the app judged against 1.6 mm and concludes the report is noise.
 *
 * buildSpec used to compare against a literal 0.8. It now reads
 * `analysis.effectiveThresholds`, and these tests pin both halves of that:
 * the note appears when the part is thin under the *recorded* threshold, and it
 * quotes that same number.
 */
import { describe, it, expect } from 'vitest';
import { buildSpec } from '@/components/ManufacturerExport';
import type { UnifiedAnalysis } from '@/analysis/types';

function analysisJudgedAt(minWallMm: number, thinWallMm: number): UnifiedAnalysis {
  return {
    effectiveThresholds: { wallThickness: { thinWallMm } },
    metrics: {
      result: {
        minWallThicknessMm: minWallMm,
        avgWallThicknessMm: minWallMm,
        medianWallThicknessMm: minWallMm,
        thinWallCount: 1,
        thinWallPercentage: 30,
        averageConfidence: 0.9,
        meshVolumeMm3: 900,
        volumeReliable: true,
        surfaceAreaMm2: 120,
        boundingBoxDimensionsMm: { x: 30, y: 30, z: 1 },
        overhang: { severity: 'none', faceCount: 0, ratio: 0, overhangAreaMm2: 0 },
      },
    },
    validation: { result: { isWatertight: true } },
    topology: { result: { triangleCount: 12, isManifold: true } },
  } as unknown as UnifiedAnalysis;
}

describe('manufacturer spec quotes the judged threshold', () => {
  it('flags a 1.0 mm wall as thin against a recorded 1.6 mm threshold', () => {
    const spec = buildSpec(analysisJudgedAt(1.0, 1.6), [], 'thinplate.stl', 'en');
    const note = spec.dfamNotes.find(n => n.includes('1.00'));
    expect(note).toBeDefined();
    // The number in the note must be the number that was judged against.
    expect(note).toContain('1.6');
    expect(note).not.toContain('0.8');
  });

  it('stays silent for the same wall under the shipped 0.8 mm threshold', () => {
    const spec = buildSpec(analysisJudgedAt(1.0, 0.8), [], 'thinplate.stl', 'en');
    expect(spec.dfamNotes.some(n => n.includes('1.00'))).toBe(false);
  });

  it('falls back to 0.8 mm for analyses recorded before the field existed', () => {
    const analysis = analysisJudgedAt(1.0, 0.8);
    delete (analysis as { effectiveThresholds?: unknown }).effectiveThresholds;
    const spec = buildSpec(analysis, [], 'thinplate.stl', 'en');
    // Old analyses have no recorded threshold; the shipped assumption is the
    // honest fallback rather than dropping the note entirely.
    expect(spec.dfamNotes.some(n => n.includes('1.00'))).toBe(false);
  });
});
