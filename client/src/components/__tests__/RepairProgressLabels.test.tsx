// @vitest-environment happy-dom
/**
 * Progress label tests.
 *
 * Both repair candidates fell back to the in-browser offset, and both were
 * captioned "local WASM offset" — the same words whether the server bridge did
 * the work or not. A fallback that reads like the primary path is worse than no
 * label, so the caption tracks the event's actual tier.
 */
import { describe, it, expect, afterEach } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { RepairProgressPanel } from '@/components/RepairProgressPanel';
import type { RepairProgressEvent } from '@/lib/repairFlow';
import { getTranslation } from '@/lib/i18n';

afterEach(() => {
  cleanup();
});

function renderPanel(events: RepairProgressEvent[]) {
  render(
    <RepairProgressPanel
      language="en"
      progress={{ events, caughtUp: true }}
      running={false}
      durationMs={601}
    />,
  );
}

function stageNodes(): HTMLElement[] {
  return Array.from(
    screen.getByTestId('repair-progress').querySelectorAll<HTMLElement>('[data-stage]'),
  );
}

describe('RepairProgressPanel stage captions', () => {
  it('names the fallback when the bridge was dropped instead of reusing the local caption', () => {
    renderPanel([
      { stage: 'wasm_repair', task: 'wasm', step: 1, fallback: 'bridge-absent' },
      { stage: 'wasm_verify', task: 'wasm', step: 2, fallback: 'bridge-absent' },
    ]);
    const nodes = stageNodes();
    expect(nodes.map((n) => n.dataset.stage)).toEqual(['wasm_repair', 'wasm_verify']);
    expect(nodes.map((n) => n.dataset.fallback)).toEqual(['bridge-absent', 'bridge-absent']);
    // The list item prefixes the step ("1."), so the caption is matched inside it.
    expect(nodes[0].textContent).toContain(getTranslation('en', 'repairStageWasmRepairFallback'));
    expect(nodes[1].textContent).toContain(getTranslation('en', 'repairStageWasmVerifyFallback'));
  });

  it('distinguishes a bridge that refused this model from one that was unreachable', () => {
    renderPanel([
      { stage: 'wasm_repair', task: 'wasm', step: 1, fallback: 'bridge-rejected' },
    ]);
    const node = stageNodes()[0];
    expect(node.dataset.fallback).toBe('bridge-rejected');
    expect(node.textContent).toContain(getTranslation('en', 'repairStageWasmRepairFallbackRejected'));
    expect(node.textContent).not.toContain(getTranslation('en', 'repairStageWasmRepairFallback'));
  });

  it('keeps the plain captions when the bridge itself ran the repair', () => {
    renderPanel([
      { stage: 'bridge_repair', task: 'server', step: 1, method: 'solid-offset' },
      { stage: 'bridge_verify', task: 'server', step: 2, method: 'solid-offset' },
    ]);
    const nodes = stageNodes();
    expect(nodes.map((n) => n.dataset.fallback ?? null)).toEqual([null, null]);
    expect(nodes[0].textContent).toContain(getTranslation('en', 'repairStageBridgeRepair'));
    expect(nodes[1].textContent).toContain(getTranslation('en', 'repairStageBridgeVerify'));
    // and nothing that would read as a fallback
    expect(nodes[0].textContent).not.toContain(
      getTranslation('en', 'repairStageWasmRepairFallback'),
    );
  });

  it('does not claim a fallback on a local run that never tried the bridge', () => {
    renderPanel([{ stage: 'wasm_repair', task: 'wasm', step: 1 }]);
    expect(stageNodes()[0].dataset.fallback ?? null).toBeNull();
    expect(stageNodes()[0].textContent).toContain(getTranslation('en', 'repairStageWasmRepair'));
    expect(stageNodes()[0].textContent).not.toContain(
      getTranslation('en', 'repairStageWasmRepairFallback'),
    );
  });
});
