import { describe, expect, it } from 'vitest';
import { assessContext } from '../context';
import type { UnifiedAnalysis } from '../types';

function fakeUnified(overrides: Partial<UnifiedAnalysis> = {}): UnifiedAnalysis {
  const base = {
    topology: { moduleName: 'topology', confidence: 1.0 as const, durationMs: 0, result: {} as never, explanation: '' },
    validation: { moduleName: 'validation', confidence: 1.0 as const, durationMs: 0, result: {} as never, explanation: '' },
    metrics: { moduleName: 'metrics', confidence: 1.0 as const, durationMs: 0, result: { minWallThicknessMm: 3, overhang: { ratio: 0.1 } } as never, explanation: '' },
    bedFit: null, support: null, printTime: null,
    timestamp: '', modelFileName: 'x.stl', overallConfidence: 1.0 as const,
  } as UnifiedAnalysis;
  return { ...base, ...overrides };
}

describe('object-context assessment', () => {
  it('general context on a healthy part reports no major concerns and low risk', () => {
    const ctx = assessContext(fakeUnified(), 'general');
    expect(ctx.overallRisk).toBeLessThan(0.5);
    // Must not claim printability: that is the gate's verdict, not context's.
    expect(ctx.topConcerns.join(' ')).toContain('No application-specific concerns');
    expect(ctx.topConcerns.join(' ')).not.toContain('printable');
  });

  it('structural context flags thin walls as a strength risk', () => {
    const ctx = assessContext(
      fakeUnified({ metrics: { moduleName: 'metrics', confidence: 1.0 as const, durationMs: 0, result: { minWallThicknessMm: 0.4, overhang: { ratio: 0.6 } } as never, explanation: '' } }),
      'structural',
    );
    expect(ctx.topConcerns.some(c => c.includes('thin walls'))).toBe(true);
  });

  it('detailed context surfaces resin suction risk when present', () => {
    const ctx = assessContext(
      fakeUnified({
        metrics: { moduleName: 'metrics', confidence: 1.0 as const, durationMs: 0, result: { minWallThicknessMm: 2, overhang: { ratio: 0.2 } } as never, explanation: '' },
        resin: { moduleName: 'resin', confidence: 1.0 as const, durationMs: 0, result: { shellCount: 1, enclosedCavity: false, islandCount: 0, suctionRisk: 0.8, cureRisk: 0.2, orientation: 'default', footprintAreaMm2: 100 } as never, explanation: '' },
      }),
      'detailed',
    );
    expect(ctx.topConcerns.some(c => c.toLowerCase().includes('suction'))).toBe(true);
  });

  it('liquid-cooling context flags thin pressure walls and dead-end channels', () => {
    const ctx = assessContext(
      fakeUnified({
        metrics: { moduleName: 'metrics', confidence: 1.0 as const, durationMs: 0, result: { minWallThicknessMm: 0.3, p5WallThicknessMm: 0.2, thinWallRatio: 0.15, surfaceAreaMm2: 1000, meshVolumeMm3: 2000, volumeReliable: true } as never, explanation: '' },
        topology: { moduleName: 'topology', confidence: 1.0 as const, durationMs: 0, result: { shellCount: 2 } as never, explanation: '' },
      }),
      'liquid-cooling',
    );
    expect(ctx.overallRisk).toBeGreaterThan(0.5);
    expect(ctx.topConcerns.some(c => c.toLowerCase().includes('leak'))).toBe(true);
    expect(ctx.topConcerns.some(c => c.toLowerCase().includes('coolant'))).toBe(true);
  });

  it('localizes concerns in the selected language without changing the semantics', () => {
    const unified = fakeUnified();
    const en = assessContext(unified, 'general', 'en');
    const ja = assessContext(unified, 'general', 'ja');
    const zh = assessContext(unified, 'general', 'zh');
    expect(en.topConcerns.join(' ')).toContain('No application-specific concerns');
    expect(ja.topConcerns.join(' ')).toContain('懸念は検出されませんでした');
    expect(zh.topConcerns.join(' ')).toContain('未发现特定风险项');
    // Same number of items and same risk verdict — only the wording changes.
    expect(ja.topConcerns.length).toBe(en.topConcerns.length);
    expect(zh.overallRisk).toBe(en.overallRisk);
  });

  it('localizes thin-wall concerns for structural context in ja', () => {
    const ctx = assessContext(
      fakeUnified({ metrics: { moduleName: 'metrics', confidence: 1.0 as const, durationMs: 0, result: { minWallThicknessMm: 0.4, overhang: { ratio: 0.6 } } as never, explanation: '' } }),
      'structural',
      'ja',
    );
    expect(ctx.topConcerns.some(c => c.includes('薄い壁'))).toBe(true);
  });
});
