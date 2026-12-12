import { describe, it, expect } from 'vitest';
import { runAnalysisPipeline } from '../pipeline';
import { fromThreeBufferGeometry } from '../geometryConversion';
import { analyzeGolden } from './goldenSamples';
import { createThinWall, createWatertightCube } from './testMeshes';
import type { ConfidenceModuleKey, UnifiedAnalysis } from '../types';

/**
 * `overallConfidence` is the minimum confidence across the modules. Knowing
 * *which* module that minimum came from is what makes a "low" tier actionable —
 * without it the bar can only say "don't trust this" and stop there.
 *
 * These tests pin two things: the new field never disagrees with the number it
 * annotates, and it does not perturb `overallConfidence` itself.
 */
const OPTIONAL_MODULES: ConfidenceModuleKey[] = [
  'resin',
  'fgf',
  'pbf',
  'concrete',
  'eco',
  'loop',
  'thermal',
  'metal',
  'multiMaterial',
  'aiSuggestions',
  'mlAnalysis',
];

function confidenceOf(ua: UnifiedAnalysis, key: ConfidenceModuleKey): number | undefined {
  switch (key) {
    case 'topology': return ua.topology.confidence;
    case 'validation': return ua.validation.confidence;
    case 'metrics': return ua.metrics.confidence;
    case 'scaleGuard': return ua.scaleGuard?.confidence;
    case 'bedFit': return ua.bedFit?.confidence;
    case 'support': return ua.support?.confidence;
    case 'printTime': return ua.printTime?.confidence;
    default: {
      const module = (ua as unknown as Record<string, { confidence?: number } | undefined>)[key];
      return module?.confidence;
    }
  }
}

describe('pipeline weakest confidence module', () => {
  it('names the module the minimum came from, and agrees with the number', () => {
    const ua = runAnalysisPipeline(fromThreeBufferGeometry(createWatertightCube()), {
      fileName: 'cube.stl',
      materialFamily: 'fdm',
    });

    expect(ua.weakestConfidenceModule).toBeDefined();
    const weakest = ua.weakestConfidenceModule!;
    expect(confidenceOf(ua, weakest)).toBe(ua.overallConfidence);
  });

  it('does not change overallConfidence: it stays the plain minimum of the modules', () => {
    const ua = runAnalysisPipeline(fromThreeBufferGeometry(createWatertightCube()), {
      fileName: 'cube.stl',
      materialFamily: 'fdm',
    });

    const collected = [
      ua.topology.confidence,
      ua.validation.confidence,
      ua.metrics.confidence,
      ua.scaleGuard?.confidence,
      ua.bedFit?.confidence,
      ua.support?.confidence,
      ua.printTime?.confidence,
      ...OPTIONAL_MODULES.map((key) => confidenceOf(ua, key)),
    ].filter((c): c is number => typeof c === 'number');

    expect(ua.overallConfidence).toBe(Math.min(...collected));
  });

  it('points at wall thickness when thin walls are what drag confidence down', () => {
    // The motivating case from docs/plans/POST-REFACTOR-REVIEW.md: a 0.5mm wall
    // sample lands at overall 0.2 because metrics (wall thickness) is the floor.
    const ua = analyzeGolden('t_thinwall05');

    expect(ua.overallConfidence).toBe(0.2);
    expect(ua.metrics.confidence).toBe(ua.overallConfidence);
    expect(ua.weakestConfidenceModule).toBe('metrics');
  });

  it('does not hard-code wall thickness as the answer', () => {
    // Same wall-thickness reading, but print time is zeroed out — the weakest
    // module must follow the data, not the module the copy was written for.
    const ua = runAnalysisPipeline(fromThreeBufferGeometry(createThinWall()), {
      fileName: 'thin-wall.stl',
      materialFamily: 'fdm',
    });

    expect(ua.metrics.confidence).toBeGreaterThan(ua.overallConfidence);
    expect(ua.weakestConfidenceModule).toBe('printTime');
  });

  it('is stable across runs so the copy does not flicker', () => {
    const first = runAnalysisPipeline(fromThreeBufferGeometry(createWatertightCube()), {
      fileName: 'cube.stl',
      materialFamily: 'fdm',
    });
    const second = runAnalysisPipeline(fromThreeBufferGeometry(createWatertightCube()), {
      fileName: 'cube.stl',
      materialFamily: 'fdm',
    });

    expect(second.weakestConfidenceModule).toBe(first.weakestConfidenceModule);
    expect(second.overallConfidence).toBe(first.overallConfidence);
  });
});
