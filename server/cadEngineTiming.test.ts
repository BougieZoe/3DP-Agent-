import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  describeEngineTimings,
  recordEngineRun,
  resetEngineTimings,
  timedEngineCall,
} from './cadEngineTiming';

describe('cadEngineTiming', () => {
  beforeEach(() => {
    resetEngineTimings();
    vi.spyOn(console, 'log').mockImplementation(() => {});
  });

  afterEach(() => {
    vi.restoreAllMocks();
    resetEngineTimings();
  });

  it('reports an empty snapshot before any engine call', () => {
    expect(describeEngineTimings()).toEqual({
      empty: true,
      totalRuns: 0,
      totalTimedOut: 0,
      capabilities: [],
    });
  });

  it('aggregates runs per capability and keeps the last observed budget', () => {
    recordEngineRun({ capabilityId: 'cad.generate.step', durationMs: 100, budgetMs: 1000, outcome: 'ok', timedOut: false });
    recordEngineRun({ capabilityId: 'cad.generate.step', durationMs: 300, budgetMs: 1000, outcome: 'ok', timedOut: false });
    recordEngineRun({ capabilityId: 'cad.generate.step', durationMs: 1000, budgetMs: 2000, outcome: 'failed', timedOut: true });

    const snapshot = describeEngineTimings();
    expect(snapshot.empty).toBe(false);
    expect(snapshot.totalRuns).toBe(3);
    expect(snapshot.totalTimedOut).toBe(1);

    const timing = snapshot.capabilities[0];
    expect(timing.capabilityId).toBe('cad.generate.step');
    expect(timing.runs).toBe(3);
    expect(timing.ok).toBe(2);
    expect(timing.failed).toBe(1);
    expect(timing.timedOut).toBe(1);
    expect(timing.timeoutRate).toBe(0.3333);
    expect(timing.budgetMs).toBe(2000);
    expect(timing.totalMs).toBe(1400);
    expect(timing.avgMs).toBe(466.7);
    expect(timing.maxMs).toBe(1000);
    expect(timing.p50Ms).toBe(300);
    expect(timing.p95Ms).toBe(1000);
  });

  it('sorts capabilities by id so the read-out is stable', () => {
    recordEngineRun({ capabilityId: 'cad.edit.step', durationMs: 10, budgetMs: 100, outcome: 'ok', timedOut: false });
    recordEngineRun({ capabilityId: 'cad.generate.step', durationMs: 10, budgetMs: 100, outcome: 'ok', timedOut: false });

    expect(describeEngineTimings().capabilities.map((c) => c.capabilityId))
      .toEqual(['cad.edit.step', 'cad.generate.step']);
  });

  it('estimates percentiles from the most recent window only', () => {
    for (let i = 0; i < 60; i += 1) {
      recordEngineRun({
        capabilityId: 'cad.generate.step',
        durationMs: i < 10 ? 9000 : 100,
        budgetMs: 120_000,
        outcome: 'ok',
        timedOut: false,
      });
    }

    const timing = describeEngineTimings().capabilities[0];
    // Window is the newest 50 samples, all of which are 100ms.
    expect(timing.runs).toBe(60);
    expect(timing.p50Ms).toBe(100);
    expect(timing.p95Ms).toBe(100);
    expect(timing.maxMs).toBe(9000);
  });

  it('records successful calls and returns the value untouched', async () => {
    const result = await timedEngineCall('cad.generate.step', 1000, async () => 'payload');

    expect(result).toBe('payload');
    const timing = describeEngineTimings().capabilities[0];
    expect(timing.runs).toBe(1);
    expect(timing.ok).toBe(1);
    expect(timing.timedOut).toBe(0);
  });

  it('rethrows the original error and records the failure', async () => {
    const failure = new Error('legacy bridge HTTP 500: boom');

    await expect(timedEngineCall('cad.edit.step', 1000, async () => {
      throw failure;
    })).rejects.toBe(failure);

    const timing = describeEngineTimings().capabilities[0];
    expect(timing.failed).toBe(1);
    expect(timing.ok).toBe(0);
    expect(timing.timedOut).toBe(0);
  });

  it('counts an aborted call as a deadline hit', async () => {
    const aborted = new Error('This operation was aborted');
    aborted.name = 'AbortError';

    await expect(timedEngineCall('cad.edit.step', 120_000, async () => {
      throw aborted;
    })).rejects.toBe(aborted);

    expect(describeEngineTimings().capabilities[0].timedOut).toBe(1);
  });

  it('counts a call that consumed its whole budget as a deadline hit', async () => {
    vi.spyOn(Date, 'now')
      .mockReturnValueOnce(0)
      .mockReturnValueOnce(5000);

    await expect(timedEngineCall('cad.generate.step', 1000, async () => {
      throw new Error('slow fallback failure');
    })).rejects.toThrow('slow fallback failure');

    expect(describeEngineTimings().capabilities[0].timeoutRate).toBe(1);
  });
});
