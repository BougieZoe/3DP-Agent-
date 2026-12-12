// @vitest-environment happy-dom
/// <reference types="vitest/globals" />
import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { AnalysisVerdictBar, type VerdictMetric } from '@/components/AnalysisVerdictBar';

const metrics: VerdictMetric[] = [
  { key: 'wall', label: 'MIN WALL', value: '—', against: 'not measured', status: 'unknown' },
  { key: 'overhang', label: 'OVERHANG', value: '—', against: 'not measured', status: 'unknown' },
];

const base = {
  fileName: 'bracket.stl',
  unitsLabel: 'mm',
  dims: { x: 10, y: 20, z: 30 },
  triangleCount: 12,
  confidence: 0,
  metrics,
  actions: [],
  level: 'unknown' as const,
  verdictLabel: 'INCONCLUSIVE',
};

describe('AnalysisVerdictBar — partial failure', () => {
  it('says which modules failed instead of printing an unexplained zero', () => {
    render(
      <AnalysisVerdictBar
        {...base}
        moduleErrors={[{ module: 'metrics', placeholder: true }]}
        moduleErrorsLabel={'{n} module(s) failed: {list}'}
      />,
    );
    expect(screen.getByText(/1 module\(s\) failed: metrics\*/)).toBeTruthy();
  });

  it('renders no warning strip on a clean run', () => {
    const { container } = render(<AnalysisVerdictBar {...base} />);
    expect(container.textContent).not.toContain('module(s) failed');
  });

  it('renders every supplied metric with its threshold reference', () => {
    const { container } = render(<AnalysisVerdictBar {...base} />);
    expect(container.textContent).toContain('MIN WALL');
    expect(container.textContent).toContain('not measured');
  });

  it('fires the action handler when an action is locatable', () => {
    const onClick = vi.fn();
    render(
      <AnalysisVerdictBar
        {...base}
        actions={[
          { text: 'Thicken walls below 0.8 mm', onActivate: onClick, active: true },
          { text: 'This one has no destination' },
        ]}
      />,
    );
    const btn = screen.getByRole('button', { name: /Thicken walls/ });
    expect(btn.getAttribute('aria-pressed')).toBe('true');
    fireEvent.click(btn);
    expect(onClick).toHaveBeenCalledTimes(1);
    // A plain action must not become a button.
    expect(screen.queryByRole('button', { name: /no destination/ })).toBeNull();
  });

  it('hides the confidence figure when it is zero', () => {
    const { container } = render(
      <AnalysisVerdictBar {...base} confidence={null} confidenceLabel="confidence" />,
    );
    expect(container.textContent).not.toContain('confidence');
  });
});

/**
 * "confidence 20%" sat on the same line as real risk percentages (overallRisk,
 * suction, leak) and read as a 20% chance of a good print. `overallConfidence` is
 * a measurement-quality score that was never calibrated against real prints, so
 * the bar states a tier instead of a number.
 */
describe('AnalysisVerdictBar — confidence as a tier, not a probability', () => {
  it('prints no percentage at all', () => {
    const { container } = render(
      <AnalysisVerdictBar {...base} confidence={0.2} confidenceLabel="confidence" />,
    );
    expect(container.textContent).toContain('confidence: low');
    expect(container.textContent).not.toMatch(/\d+%/);
  });

  it('maps 0.7 up to high, 0.4 up to medium, and anything below 0.4 to low', () => {
    const tierAt = (confidence: number) =>
      render(
        <AnalysisVerdictBar {...base} confidence={confidence} confidenceLabel="confidence" />,
      ).container.textContent;

    expect(tierAt(1)).toContain('confidence: high');
    expect(tierAt(0.7)).toContain('confidence: high');
    expect(tierAt(0.69)).toContain('confidence: medium');
    expect(tierAt(0.4)).toContain('confidence: medium');
    expect(tierAt(0.39)).toContain('confidence: low');
    expect(tierAt(0.1)).toContain('confidence: low');
  });

  it('names the least certain reading so "low" points somewhere', () => {
    const { container } = render(
      <AnalysisVerdictBar
        {...base}
        confidence={0.2}
        confidenceLabel="confidence"
        confidenceWeakestLabel="{module} is the least certain reading"
        confidenceWeakestModule="WALL THICKNESS"
      />,
    );
    expect(container.textContent).toContain(
      'confidence: low — WALL THICKNESS is the least certain reading',
    );
  });

  it('stays quiet about attribution when the module is unknown', () => {
    const { container } = render(
      <AnalysisVerdictBar
        {...base}
        confidence={0.2}
        confidenceLabel="confidence"
        confidenceWeakestLabel="{module} is the least certain reading"
      />,
    );
    expect(container.textContent).toContain('confidence: low');
    expect(container.textContent).not.toContain('least certain reading');
  });

  it('says out loud that this is not a print success rate', () => {
    const { container } = render(
      <AnalysisVerdictBar
        {...base}
        confidence={0.2}
        confidenceLabel="confidence"
        confidenceHint="Measurement confidence — how far to trust these readings, not a print success rate"
      />,
    );
    expect(container.textContent).toContain('not a print success rate');
  });

  it('drops the hint along with the figure when there is no confidence to show', () => {
    const { container } = render(
      <AnalysisVerdictBar
        {...base}
        confidence={null}
        confidenceLabel="confidence"
        confidenceHint="Measurement confidence — how far to trust these readings, not a print success rate"
      />,
    );
    expect(container.textContent).not.toContain('not a print success rate');
  });
});
