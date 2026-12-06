import { describe, expect, it } from 'vitest';
import { computeLoopMetrics, resolveWasteFate } from '../loop';
import { productionFromUnified } from '../production';
import type { UnifiedAnalysis } from '../types';
import { MATERIALS, type Material } from '@shared/domain/material';

/**
 * Rule-engine copy must follow the UI language.
 *
 * These strings are generated inside the analysis layer (not the UI), which is
 * exactly where hardcoded English used to leak into non-English sessions.
 * Each case asserts the localized text AND that the English source sentence is
 * gone — a test that only checked "some string came back" would pass even if
 * the literal were still hardcoded.
 */

const SLS: Material = {
  name: 'PA12 (Nylon 12)', technology: 'sls', category: 'x', description: 'x', useCase: 'x',
  overhangThreshold: 65, densityGPerCm3: 1.01, pricePerKgUsd: 45,
};
const FDM: Material = {
  name: 'PLA', technology: 'fdm', category: 'x', description: 'x', useCase: 'x',
  overhangThreshold: 50, densityGPerCm3: 1.24, pricePerKgUsd: 22,
};
const CONCRETE: Material = {
  name: 'Standard Concrete Mix', technology: 'concrete', category: 'x', description: 'x', useCase: 'x',
  overhangThreshold: 35, densityGPerCm3: 2.40, pricePerKgUsd: 0.15,
};

function fakeUnified(dims: { x: number; y: number; z: number }, totalCostUsd: number, materialCostUsd: number): UnifiedAnalysis {
  return {
    topology: { moduleName: 'topology', confidence: 1.0 as const, durationMs: 0, result: {} as never, explanation: '' },
    validation: { moduleName: 'validation', confidence: 1.0 as const, durationMs: 0, result: {} as never, explanation: '' },
    metrics: {
      moduleName: 'metrics', confidence: 1.0 as const, durationMs: 0,
      result: { meshVolumeMm3: 1000, volumeReliable: true, boundingBoxDimensionsMm: dims } as never,
      explanation: '',
    },
    printTime: {
      moduleName: 'printTime', confidence: 1.0 as const, durationMs: 0,
      result: { totalCostUsd, materialCostUsd } as never,
      explanation: '',
    },
    bedFit: null, support: null, timestamp: '', modelFileName: 'x.stl', overallConfidence: 1.0 as const,
  } as UnifiedAnalysis;
}

const LOOP_BASE = {
  meshVolumeMm3: 6120,
  surfaceAreaMm2: 8196,
  minWallThicknessMm: 0.4,
  thinWallRatio: 0.0952,
  overhangRatio: 0.05,
  supportDifficulty: 'easy' as const,
  supportGrams: 0.1,
  materialCostUsd: 0.17,
  machineCostUsd: 0.6,
  material: MATERIALS.PLA,
  technology: 'fdm' as const,
  contaminated: false,
};

describe('production note localization', () => {
  it('renders the batch sentence in the requested language', () => {
    const zh = productionFromUnified(fakeUnified({ x: 30, y: 30, z: 30 }, 60, 3), SLS, 'zh')!;
    expect(zh.note).toContain('SLS');
    expect(zh.note).toContain('适合量产');
    expect(zh.note).not.toMatch(/parts per build/);
    expect(zh.note).not.toMatch(/production\.|prototype/);
  });

  it('localizes the verdict word instead of leaking the enum', () => {
    const zh = productionFromUnified(fakeUnified({ x: 80, y: 80, z: 80 }, 25, 2), FDM, 'zh')!;
    const en = productionFromUnified(fakeUnified({ x: 80, y: 80, z: 80 }, 25, 2), FDM, 'en')!;
    expect(zh.verdict).toBe('small-batch');
    expect(zh.note).toContain('适合小批量');
    expect(zh.note).not.toContain('small-batch');
    expect(en.note).toContain('small-batch');
  });

  it('translates the single-piece sentence for concrete', () => {
    const zh = productionFromUnified(fakeUnified({ x: 300, y: 300, z: 300 }, 200, 10), CONCRETE, 'zh')!;
    const ja = productionFromUnified(fakeUnified({ x: 300, y: 300, z: 300 }, 200, 10), CONCRETE, 'ja')!;
    expect(zh.note).toContain('一体成型');
    expect(ja.note).toContain('一体成形');
    expect(zh.note).not.toMatch(/batch production does not apply/);
  });

  it('defaults to English so existing callers keep their wording', () => {
    const none = productionFromUnified(fakeUnified({ x: 30, y: 30, z: 30 }, 60, 3), SLS)!;
    const en = productionFromUnified(fakeUnified({ x: 30, y: 30, z: 30 }, 60, 3), SLS, 'en')!;
    expect(none.note).toBe(en.note);
    expect(none.note).toMatch(/parts per build/);
  });
});

describe('waste-fate reason localization', () => {
  it('returns the reason in the requested language and never the raw key', () => {
    const zh = resolveWasteFate(undefined, 'fdm', true, 'zh');
    const ko = resolveWasteFate(undefined, 'fdm', true, 'ko');
    expect(zh.fateReason).toContain('多材料');
    expect(ko.fateReason).toContain('복합 재료');
    expect(zh.fateReason).not.toMatch(/Multi-material stream/);
    expect(zh.fateReason).not.toContain('loop.fate.');
    expect(ko.fateReason).not.toContain('loop.fate.');
  });

  it('localizes the missing-EOL fallback', () => {
    const sv = resolveWasteFate(undefined, 'fdm', false, 'sv');
    expect(sv.fate).toBe('landfill');
    expect(sv.fateReason).toMatch(/slutskedsdata|deponi/i);
    expect(sv.fateReason).not.toMatch(/No end-of-life data/);
  });
});

describe('loop driver labels localization', () => {
  it('localizes every driver label, including the no-risk case', () => {
    const zh = computeLoopMetrics({ ...LOOP_BASE, language: 'zh' });
    const joined = zh.firstTime.drivers.join(' | ');
    expect(joined).toMatch(/支撑难度|悬垂|薄壁/);
    expect(joined).not.toMatch(/support difficulty|overhang|thin walls/i);
    expect(joined).not.toContain('loop.driver.');
  });

  it('keeps penalties and percentages in the localized sentence', () => {
    const ko = computeLoopMetrics({ ...LOOP_BASE, language: 'ko' });
    const thin = ko.firstTime.drivers.find((d) => d.includes('얇은 벽'));
    expect(thin).toBeTruthy();
    expect(thin!).toMatch(/\d+\.\d%|\d+%/);
    expect(thin!).toContain('−');
  });

  it('localizes the "no risks" driver', () => {
    const ja = computeLoopMetrics({
      ...LOOP_BASE, thinWallRatio: 0, overhangRatio: 0, supportDifficulty: 'none',
      supportGrams: 0, minWallThicknessMm: 2, language: 'ja',
    });
    expect(ja.firstTime.drivers[0]).toContain('造形リスク');
    expect(ja.firstTime.drivers[0]).not.toMatch(/No major printability/);
  });

  it('threads the language into the nested waste reason', () => {
    const de = computeLoopMetrics({ ...LOOP_BASE, contaminated: true, language: 'de' });
    expect(de.waste.fate).toBe('landfill');
    expect(de.waste.fateReason).toMatch(/Multi-Material-Strom/);
    expect(de.waste.fateReason).not.toMatch(/Multi-material stream/);
  });
});
