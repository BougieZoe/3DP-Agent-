/**
 * Tiered repair progress tests.
 *
 * `runTieredRepair` gained an optional observer so the UI can show what stage a
 * slow bridge repair is in. The contract: stages arrive in the order they are
 * actually reached, `step` is 1-based and monotonic, an accepted/rejected
 * terminal stage is always last, a broken listener cannot change the outcome,
 * and an aborted signal stops the run before any geometry is touched.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import * as THREE from 'three';
import type { UnifiedAnalysis } from '@/analysis/types';
import {
  runTieredRepair,
  type RepairProgressEvent,
  type RepairProgressStage,
} from '../repairFlow';
import { processMesh } from '../meshProcessClient';
import { applyRepairWithMethodAsync } from '../meshRepair';
import { verifyRepair } from '../repairVerification';

vi.mock('@/analysis', () => ({
  fromThreeBufferGeometry: () => ({}),
}));

vi.mock('../analysisProfiling', () => ({
  analyzeWithTelemetry: vi.fn(async () => ({}) as unknown as UnifiedAnalysis),
}));

vi.mock('../meshOps', () => ({
  geometryToStl: () => new Uint8Array([0, 1, 2]),
}));

vi.mock('../stlParser', () => ({
  parseSTL: () => {
    const geometry = {
      computeVertexNormals: () => {},
      computeBoundingBox: () => {},
    };
    return geometry as unknown as THREE.BufferGeometry;
  },
}));

vi.mock('../meshProcessClient', () => ({
  processMesh: vi.fn(),
}));

vi.mock('../meshRepair', () => ({
  applyRepairWithMethodAsync: vi.fn(async (geometry: THREE.BufferGeometry) => ({
    geometry,
    method: 'manifold-offset',
  })),
}));

vi.mock('../repairTiers', () => ({
  classifyBridgeError: () => 'bridge-absent',
  pickWasmSuggestion: () => ({ id: 'sug-1' }),
}));

vi.mock('../repairVerification', () => ({
  verifyRepair: vi.fn(),
}));

const geometry = new THREE.BufferGeometry();
const beforeAnalysis = { marker: 'before' } as unknown as UnifiedAnalysis;
const suggestions = [{ id: 'sug-1' }] as never;

function acceptedVerification() {
  return {
    accepted: true,
    regressions: [],
    improvements: [],
    before: null,
    after: null,
    summary: 'clean',
  } as never;
}

function rejectedVerification() {
  return {
    accepted: false,
    regressions: [{ code: 'min_wall_decreased', message: 'worse', before: 1.2, after: 0.6 }],
    improvements: [],
    before: null,
    after: null,
    summary: 'worse',
  } as never;
}

function stagesOf(events: RepairProgressEvent[]): RepairProgressStage[] {
  return events.map((event) => event.stage);
}

async function run(onProgress?: (event: RepairProgressEvent) => void, signal?: AbortSignal) {
  return runTieredRepair(
    geometry,
    'model.stl',
    'PLA',
    suggestions,
    beforeAnalysis,
    onProgress,
    signal,
  );
}

beforeEach(() => {
  vi.mocked(verifyRepair).mockReturnValue(acceptedVerification());
  vi.mocked(processMesh).mockReset();
  vi.mocked(applyRepairWithMethodAsync).mockClear();
});

describe('runTieredRepair progress reporting', () => {
  it('reports the server tier in order and ends on accepted', async () => {
    vi.mocked(processMesh).mockResolvedValue({
      stlBytes: new Uint8Array([0]),
      diagnostics: { repaired: true, watertight: true, bodyCount: 1 },
    } as never);

    const events: RepairProgressEvent[] = [];
    const outcome = await run((event) => events.push(event));

    expect(outcome.accepted).toBe(true);
    expect(outcome.tier).toBe('server');
    expect(stagesOf(events)).toEqual(['bridge_repair', 'bridge_verify', 'accepted']);
    expect(events.map((event) => event.step)).toEqual([1, 2, 3]);
    expect(events.every((event) => event.task === 'server')).toBe(true);
  });

  it('reports the WASM fallback after the bridge is absent, in order', async () => {
    vi.mocked(processMesh).mockRejectedValue(new Error('no bridge here'));

    const events: RepairProgressEvent[] = [];
    const outcome = await run((event) => events.push(event));

    expect(outcome.accepted).toBe(true);
    expect(outcome.tier).toBe('wasm');
    expect(stagesOf(events)).toEqual([
      'bridge_repair',
      'wasm_repair',
      'wasm_verify',
      'accepted',
    ]);
    expect(events.map((event) => event.step)).toEqual([1, 2, 3, 4]);
    expect(events[events.length - 2].task).toBe('wasm');
  });

  it('ends on rejected and keeps the original geometry when verification fails', async () => {
    vi.mocked(processMesh).mockRejectedValue(new Error('no bridge here'));
    vi.mocked(verifyRepair).mockReturnValue(rejectedVerification());

    const events: RepairProgressEvent[] = [];
    const outcome = await run((event) => events.push(event));

    expect(outcome.accepted).toBe(false);
    expect(outcome.geometry).toBe(geometry);
    expect(stagesOf(events)).toEqual(['bridge_repair', 'wasm_repair', 'wasm_verify', 'rejected']);
    expect(events[events.length - 1].stage).toBe('rejected');
  });

  it('never lets a throwing listener change the repair outcome', async () => {
    vi.mocked(processMesh).mockResolvedValue({
      stlBytes: new Uint8Array([0]),
      diagnostics: { repaired: true, watertight: true, bodyCount: 1 },
    } as never);

    const outcome = await run(() => {
      throw new Error('listener is broken');
    });

    expect(outcome.accepted).toBe(true);
  });

  it('stops before touching geometry when the signal is already aborted', async () => {
    vi.mocked(processMesh).mockResolvedValue({
      stlBytes: new Uint8Array([0]),
      diagnostics: { repaired: true, watertight: true, bodyCount: 1 },
    } as never);

    const controller = new AbortController();
    controller.abort();
    const events: RepairProgressEvent[] = [];

    await expect(run((event) => events.push(event), controller.signal)).rejects.toMatchObject({
      name: 'AbortError',
    });
    expect(events).toEqual([]);
    expect(processMesh).not.toHaveBeenCalled();
    expect(applyRepairWithMethodAsync).not.toHaveBeenCalled();
  });
});
