// @vitest-environment happy-dom
/**
 * Repair confirm dialog — the "cannot estimate" branch.
 *
 * The default repair for an open shell (bridge repair) has no measurable
 * material area, so it lands in the gap branch with no numbers. That branch used
 * to render nothing but the reason text, while the reason text promised "only a
 * qualitative risk is given" — a promise the screen did not keep. The rules
 * pinned here: whatever the gap prose promises must be on screen, and the
 * honest unknowns (risk level, confidence, assumptions) are shown next to the
 * missing numbers instead of being hidden with them.
 */
import { describe, it, expect, afterEach, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { RepairConfirmDialog } from '@/components/RepairConfirmDialog';
import type { RepairOption } from '@/lib/repairRecommendation';
import type { RepairEstimate } from '@/lib/repairEstimate';
import { getTranslation } from '@/lib/i18n';

afterEach(cleanup);

const GAP_ESTIMATE: RepairEstimate = {
  minutesBefore: null,
  minutesDelta: null,
  volumeDeltaPct: null,
  riskLevel: 'unknown',
  confidenceLevel: 'low',
  assumptions: [{ code: 'hole_area_unknown', params: { boundary: 49 } }],
  gaps: ['unreliable_volume', 'no_geometric_basis'],
};

function bridgeOption(over: Partial<RepairOption> = {}): RepairOption {
  return {
    id: 'bridge-repair',
    kind: 'bridge-repair',
    tier: 'server',
    labelKey: 'repairOptionBridgeRepair',
    recommended: true,
    severity: 0.9,
    addresses: ['watertight', 'holes', 'boundary'],
    expectedDelta: {
      metric: 'watertight',
      before: 0,
      expected: 1,
      reliability: 'deterministic',
    },
    costEstimate: GAP_ESTIMATE,
    rationale: { code: 'closes_open_shell', params: { boundary: 49, holes: 16 } },
    ...over,
  } as RepairOption;
}

describe('RepairConfirmDialog gap branch', () => {
  it('renders the qualitative risk, confidence and assumptions it reasons about', () => {
    render(
      <RepairConfirmDialog
        language="en"
        options={[bridgeOption()]}
        onClose={() => {}}
        onApply={() => {}}
      />,
    );

    expect(screen.getByTestId('repair-estimate-unavailable')).toBeInTheDocument();

    const qualitative = screen.getByTestId('repair-estimate-qualitative');
    expect(qualitative.textContent).toContain(getTranslation('en', 'repairEstimateRisk'));
    expect(qualitative.textContent).toContain(getTranslation('en', 'repairRiskUnknown'));
    expect(qualitative.textContent).toContain(getTranslation('en', 'repairEstimateConfidence'));
    // A band, not a percentage: the old 35% was a heuristic constant and read
    // as a measurement, so no bare percentage may reach the DOM.
    expect(qualitative.textContent).toContain(getTranslation('en', 'repairConfidenceLow'));
    expect(qualitative.textContent).not.toMatch(/\d+\s*%/);

    // Assumptions are listed even without numbers, so "hole area unknown" is
    // visible rather than implied.
    expect(screen.getByText(getTranslation('en', 'repairEstimateAssumptions'))).toBeInTheDocument();
    expect(
      screen.getByText(
        getTranslation('en', 'repairAssumeHoleAreaUnknown', { boundary: 49 }),
      ),
    ).toBeInTheDocument();
  });

  it('does not promise a risk statement it fails to make', () => {
    render(
      <RepairConfirmDialog
        language="en"
        options={[bridgeOption()]}
        onClose={() => {}}
        onApply={() => {}}
      />,
    );

    // The gap text may say the magnitudes are unavailable; it may not say the
    // risk itself is withheld, because the risk row is right there.
    const gapText = screen.getByTestId('repair-estimate-unavailable').textContent ?? '';
    expect(gapText).toContain(getTranslation('en', 'repairGapNoGeometricBasis'));
    expect(gapText).not.toMatch(/only a qualitative risk is given/i);
  });

  it('keeps the numeric block (and drops the qualitative one) when numbers exist', () => {
    const numeric: RepairEstimate = {
      minutesBefore: 40,
      minutesDelta: 6,
      volumeDeltaPct: 12.5,
      riskLevel: 'low',
      confidenceLevel: 'medium',
      assumptions: [{ code: 'surface_offset_volume', params: { delta: 0.23 } }],
      gaps: [],
    };

    render(
      <RepairConfirmDialog
        language="en"
        options={[
          bridgeOption({
            id: 'thicken',
            kind: 'wasm-solid-offset',
            tier: 'wasm',
            costEstimate: numeric,
            rationale: { code: 'raises_min_wall', params: { minWall: 0.33, target: 0.8 } },
          } as Partial<RepairOption>),
        ]}
        onClose={() => {}}
        onApply={() => {}}
      />,
    );

    expect(screen.queryByTestId('repair-estimate-unavailable')).toBeNull();
    expect(screen.queryByTestId('repair-estimate-qualitative')).toBeNull();
    expect(screen.getByText(getTranslation('en', 'repairRiskLow'))).toBeInTheDocument();
  });

  it('reports the applied option through the primary button', () => {
    const onApply = vi.fn();
    render(
      <RepairConfirmDialog
        language="en"
        options={[bridgeOption()]}
        onClose={() => {}}
        onApply={onApply}
      />,
    );

    screen.getByTestId('repair-confirm-apply').click();
    expect(onApply).toHaveBeenCalledTimes(1);
    expect(onApply.mock.calls[0][0].id).toBe('bridge-repair');
  });
});

/**
 * Local thin-wall offset moves the wall by roughly one offset per pass, so a
 * 0.4 → 0.8 headline is a target reached in two or three applies. It used to be
 * worded as an expectation, and the first pass landing at 0.63 read like a
 * failure the user should reject.
 */
describe('RepairConfirmDialog expected-delta wording', () => {
  function renderDelta(option: Partial<RepairOption>) {
    render(
      <RepairConfirmDialog
        language="en"
        options={[bridgeOption(option)]}
        onClose={() => {}}
        onApply={() => {}}
      />,
    );
    return screen.getByTestId('repair-expected-delta');
  }

  it('calls a bridge repair number an expectation — it lands in one pass', () => {
    const text = renderDelta({
      id: 'bridge',
      kind: 'bridge-repair',
      expectedDelta: { metric: 'minWall', before: 0.4, expected: 0.8, reliability: 'deterministic' },
    }).textContent;
    expect(text).toContain(getTranslation('en', 'repairEstimateExpected').split('{')[0].trim());
    expect(text).not.toContain('multi-pass');
  });

  it('calls a local offset number a multi-pass target and says one pass will not reach it', () => {
    const text = renderDelta({
      id: 'thin',
      kind: 'wasm-solid-offset',
      tier: 'wasm',
      expectedDelta: { metric: 'minWall', before: 0.4, expected: 0.8, reliability: 'deterministic' },
    }).textContent ?? '';
    expect(text).toContain('target');
    expect(text).toContain('0.4');
    expect(text).toContain('0.8');
    expect(text).toContain('multi-pass');
    expect(text).not.toContain(getTranslation('en', 'repairEstimateExpected').split('{')[0].trim());
  });
});

/**
 * The rationale sentence used to quote the suggestion's region count beside the
 * measured thin share, so the 12-face plate read "9 thin regions localized
 * (33% of the surface are thin)" — nine regions spread over four faces. The
 * count and the share now come from the same wall-thickness samples.
 */
describe('RepairConfirmDialog thin-wall rationale', () => {
  it('states the thin count over the sample total that produced the share', () => {
    render(
      <RepairConfirmDialog
        language="en"
        options={[
          bridgeOption({
            id: 'wasm-thin-wall',
            kind: 'wasm-thin-wall',
            tier: 'wasm',
            rationale: {
              code: 'wasm_local_thicken',
              params: { thin: 4, total: 12, ratio: '33%', from: 0.4, target: 0.8 },
            },
          } as Partial<RepairOption>),
        ]}
        onClose={() => {}}
        onApply={() => {}}
      />,
    );

    const body = document.body.textContent ?? '';
    expect(body).toContain('4 of 12 measured wall samples');
    expect(body).toContain('33%');
    // The old wording counted "regions", which the percentage never measured.
    expect(body).not.toMatch(/thin regions localized/i);
  });
});
