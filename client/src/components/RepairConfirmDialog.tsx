/**
 * Repair confirm dialog — the "are you sure, and here is what it costs" step.
 *
 * Repairs rewrite the user's mesh. Before this dialog existed the first click on
 * "repair now" went straight to a server round-trip with no statement of the
 * trade (longer print, thicker part, risk of a bigger change than wanted). The
 * dialog makes the trade explicit, puts the recommended option on the primary
 * button, and keeps a second path for people who want a different mechanism.
 *
 * Honesty rules baked in here:
 *  - When an honest estimate cannot be produced, the panel says "cannot
 *    estimate" and names the missing input. It never renders a zero in place of
 *    an unknown, because 0 reads as "free".
 *  - The recommendation rationale is shown next to the badge, naming the
 *    measured defect, so "recommended" is checkable rather than decorative.
 */
import { useEffect, useMemo, useState } from 'react';
import type { Language, TranslationKey } from '@/lib/i18n';
import { getTranslation } from '@/lib/i18n';
import type { RepairProgressPacing } from '@/lib/repairProgressDwell';
import { formatAssumptionParams } from '@/lib/metricFormat';
import {
  isEmptyEstimate,
  type RepairAssumptionCode,
  type RepairEstimate,
  type RepairEstimateConfidence,
  type RepairEstimateGapCode,
  type RepairRiskLevel,
} from '@/lib/repairEstimate';
import type { RepairOption, RepairRationaleCode, RepairTargetMetric } from '@/lib/repairRecommendation';
import { RepairProgressPanel } from './RepairProgressPanel';

const RISK_LABEL: Record<RepairRiskLevel, TranslationKey> = {
  low: 'repairRiskLow' as TranslationKey,
  medium: 'repairRiskMedium' as TranslationKey,
  high: 'repairRiskHigh' as TranslationKey,
  unknown: 'repairRiskUnknown' as TranslationKey,
};

const CONFIDENCE_LABEL: Record<RepairEstimateConfidence, TranslationKey> = {
  low: 'repairConfidenceLow' as TranslationKey,
  medium: 'repairConfidenceMedium' as TranslationKey,
  high: 'repairConfidenceHigh' as TranslationKey,
};

const GAP_LABEL: Record<RepairEstimateGapCode, TranslationKey> = {
  no_analysis: 'repairGapNoAnalysis' as TranslationKey,
  no_metrics: 'repairGapNoMetrics' as TranslationKey,
  no_offset_delta: 'repairGapNoOffsetDelta' as TranslationKey,
  no_surface_area: 'repairGapNoSurfaceArea' as TranslationKey,
  unreliable_volume: 'repairGapUnreliableVolume' as TranslationKey,
  no_print_time: 'repairGapNoPrintTime' as TranslationKey,
  no_wall_measurement: 'repairGapNoWallMeasurement' as TranslationKey,
  no_geometric_basis: 'repairGapNoGeometricBasis' as TranslationKey,
};

const ASSUMPTION_LABEL: Record<RepairAssumptionCode, TranslationKey> = {
  surface_offset_volume: 'repairAssumeSurfaceOffset' as TranslationKey,
  thin_fraction_scaled: 'repairAssumeThinFraction' as TranslationKey,
  local_offset_upper_bound: 'repairAssumeLocalOffsetUpper' as TranslationKey,
  volume_proportional_time: 'repairAssumeVolumeProportional' as TranslationKey,
  slicer_backed_time: 'repairAssumeSlicerBacked' as TranslationKey,
  overhead_ignored: 'repairAssumeOverheadIgnored' as TranslationKey,
  hole_area_unknown: 'repairAssumeHoleAreaUnknown' as TranslationKey,
  wall_gain_two_delta: 'repairAssumeWallGain' as TranslationKey,
};

const RATIONALE_LABEL: Record<RepairRationaleCode, TranslationKey> = {
  closes_open_shell: 'repairRationaleClosesOpenShell' as TranslationKey,
  removes_non_manifold_edges: 'repairRationaleNonManifold' as TranslationKey,
  raises_min_wall: 'repairRationaleRaisesMinWall' as TranslationKey,
  wasm_local_thicken: 'repairRationaleWasmLocal' as TranslationKey,
};

const METRIC_LABEL: Record<RepairTargetMetric, TranslationKey> = {
  watertight: 'repairDiffWatertight' as TranslationKey,
  nonManifold: 'repairDiffNonManifold' as TranslationKey,
  boundary: 'repairDiffBoundary' as TranslationKey,
  holes: 'repairDiffHoles' as TranslationKey,
  minWall: 'repairDiffMinWall' as TranslationKey,
  p5Wall: 'repairDiffP5Wall' as TranslationKey,
};

export interface RepairConfirmDialogProps {
  language: Language;
  /** Already ranked by rankRepairOptions; the head is the recommendation. */
  options: RepairOption[];
  onClose: () => void;
  onApply: (option: RepairOption) => void;
  /** Revealed progress for the running repair, paced by the page. */
  progress?: RepairProgressPacing;
  running?: boolean;
  cancelling?: boolean;
  onCancelRun?: () => void;
}

/** A dialog opened outside a run has nothing to reveal yet. */
const EMPTY_PACING: RepairProgressPacing = { events: [], caughtUp: true };

function signed(value: number, digits: number, unit: string): string {
  return `${value > 0 ? '+' : ''}${value.toFixed(digits)} ${unit}`;
}

export function RepairConfirmDialog({
  language,
  options,
  onClose,
  onApply,
  progress = EMPTY_PACING,
  running = false,
  cancelling = false,
  onCancelRun,
}: RepairConfirmDialogProps) {
  const t = (key: TranslationKey, params?: Record<string, number | string>) =>
    getTranslation(language, key, params);

  const recommended = useMemo(
    () => options.find((o) => o.recommended) ?? options[0] ?? null,
    [options],
  );
  const [selectedId, setSelectedId] = useState<string | null>(recommended?.id ?? null);
  const [expanded, setExpanded] = useState(false);

  useEffect(() => {
    if (!selectedId && recommended) setSelectedId(recommended.id);
  }, [recommended, selectedId]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      // Escape must never pull the dialog out from under a running repair: the
      // stop control is the only way out mid-flight, so the user's intent to
      // abort goes through the abort path rather than unmounting the progress.
      if (event.key === 'Escape' && !running) onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose, running]);

  const selected = options.find((o) => o.id === selectedId) ?? recommended;
  const estimate: RepairEstimate | null = selected?.costEstimate ?? null;
  const cannotEstimate = isEmptyEstimate(estimate);

  return (
    <div className="fixed inset-0 bg-black/80 flex items-center justify-center z-50 p-4">
      <div className="bg-card border border-border rounded-lg w-[560px] max-w-full max-h-full flex flex-col">
        <div className="px-6 pt-6 pb-4 border-b border-border/50">
          <h2 className="text-base font-semibold text-foreground">
            {t('repairConfirmTitle' as TranslationKey)}
          </h2>
          <p className="mt-1 text-xs text-muted-foreground">
            {t('repairConfirmSubtitle' as TranslationKey)}
          </p>
        </div>

        <div className="px-6 py-4 flex-1 overflow-y-auto min-h-0 space-y-3">
          {running ? (
            <RepairProgressPanel
              language={language}
              progress={progress}
              running={running}
              cancelling={cancelling}
              onCancel={onCancelRun}
            />
          ) : null}

          {selected ? (
            <div className="space-y-2">
              <div className="flex items-center gap-2">
                <span className="text-sm font-medium text-foreground">
                  {t(selected.labelKey as TranslationKey)}
                </span>
                {selected.recommended ? (
                  <span className="rounded bg-emerald-500/15 px-1.5 py-0.5 text-[10px] font-semibold tracking-wide text-emerald-400">
                    {t('repairRecommendedBadge' as TranslationKey)}
                  </span>
                ) : null}
              </div>

              <p className="text-[11px] text-muted-foreground">
                <span className="mr-1 opacity-70">
                  {t('repairRecommendReason' as TranslationKey)}:
                </span>
                {t(RATIONALE_LABEL[selected.rationale.code], selected.rationale.params)}
              </p>

              <div className="rounded-md border border-border bg-secondary/40 px-3 py-2">
                <div className="mb-1 text-[11px] font-medium text-foreground">
                  {t('repairEstimateHeading' as TranslationKey)}
                </div>
                {cannotEstimate ? (
                  <div className="space-y-1" data-testid="repair-estimate-unavailable">
                    <p className="text-xs font-medium text-amber-300">
                      {t('repairEstimateUnavailable' as TranslationKey)}
                    </p>
                    <p className="text-[11px] text-muted-foreground">
                      {t('repairEstimateUnavailableHint' as TranslationKey)}
                    </p>
                    {estimate && estimate.gaps.length > 0 ? (
                      <ul className="list-disc pl-4 text-[11px] text-muted-foreground">
                        {estimate.gaps.map((gap) => (
                          <li key={gap}>{t(GAP_LABEL[gap])}</li>
                        ))}
                      </ul>
                    ) : null}
                    {/* No numbers does not mean no statement: the risk level and
                        how much the estimate is trusted are known even when the
                        deltas are not, and the gap text above points at them. */}
                    {estimate ? (
                      <dl
                        className="grid grid-cols-2 gap-x-3 gap-y-1 text-[11px]"
                        data-testid="repair-estimate-qualitative"
                      >
                        <dt className="text-muted-foreground">
                          {t('repairEstimateRisk' as TranslationKey)}
                        </dt>
                        <dd className="text-right text-foreground">
                          {t(RISK_LABEL[estimate.riskLevel])}
                        </dd>
                        <dt className="text-muted-foreground">
                          {t('repairEstimateConfidence' as TranslationKey)}
                        </dt>
                        <dd className="text-right text-foreground">
                          {t(CONFIDENCE_LABEL[estimate.confidenceLevel])}
                        </dd>
                      </dl>
                    ) : null}
                  </div>
                ) : (
                  <dl className="grid grid-cols-2 gap-x-3 gap-y-1 text-[11px]">
                    <dt className="text-muted-foreground">
                      {t('repairEstimateMinutesDelta' as TranslationKey)}
                    </dt>
                    <dd className="text-right tabular-nums text-foreground">
                      {estimate?.minutesDelta === null || estimate?.minutesDelta === undefined
                        ? t('repairDiffNone' as TranslationKey)
                        : signed(estimate.minutesDelta, 1, 'min')}
                    </dd>
                    <dt className="text-muted-foreground">
                      {t('repairEstimateVolumeDelta' as TranslationKey)}
                    </dt>
                    <dd className="text-right tabular-nums text-foreground">
                      {estimate?.volumeDeltaPct === null || estimate?.volumeDeltaPct === undefined
                        ? t('repairDiffNone' as TranslationKey)
                        : `${estimate.volumeDeltaPct > 0 ? '+' : ''}${estimate.volumeDeltaPct.toFixed(1)}%`}
                    </dd>
                    <dt className="text-muted-foreground">
                      {t('repairEstimateRisk' as TranslationKey)}
                    </dt>
                    <dd className="text-right text-foreground">
                      {estimate ? t(RISK_LABEL[estimate.riskLevel]) : t('repairRiskUnknown' as TranslationKey)}
                    </dd>
                    <dt className="text-muted-foreground">
                      {t('repairEstimateConfidence' as TranslationKey)}
                    </dt>
                    <dd className="text-right text-foreground">
                      {estimate
                        ? t(CONFIDENCE_LABEL[estimate.confidenceLevel])
                        : t('repairDiffNone' as TranslationKey)}
                    </dd>
                  </dl>
                )}
              </div>

              {selected.expectedDelta ? (
                <p className="text-[11px] text-muted-foreground" data-testid="repair-expected-delta">
                  {/*
                    Local thin-wall offset gains ~one offset per pass, so its
                    numbers are a target reached over several passes, not a
                    single-apply promise. Bridge repair keeps the old wording.
                  */}
                  {t(
                    (selected.kind === 'bridge-repair'
                      ? 'repairEstimateExpected'
                      : 'repairEstimateTarget') as TranslationKey,
                    {
                      metric: t(METRIC_LABEL[selected.expectedDelta.metric]),
                      from:
                        selected.expectedDelta.before === null
                          ? '—'
                          : `${Number(selected.expectedDelta.before.toFixed(2))}`,
                      to:
                        selected.expectedDelta.expected === null
                          ? '—'
                          : `${Number(selected.expectedDelta.expected.toFixed(2))}`,
                    },
                  )}
                </p>
              ) : null}

              {estimate && estimate.assumptions.length > 0 ? (
                <div>
                  <div className="text-[11px] text-muted-foreground">
                    {t('repairEstimateAssumptions' as TranslationKey)}
                  </div>
                  <ul className="mt-0.5 list-disc pl-4 text-[11px] text-muted-foreground">
                    {estimate.assumptions.map((assumption, index) => (
                      <li key={`${assumption.code}-${index}`}>
                        {t(ASSUMPTION_LABEL[assumption.code], formatAssumptionParams(assumption.params))}
                      </li>
                    ))}
                  </ul>
                </div>
              ) : null}

              {expanded && options.length > 1 ? (
                <div className="space-y-1" data-testid="repair-option-list">
                  {options.map((option) => {
                    const active = option.id === selected.id;
                    return (
                      <button
                        key={option.id}
                        type="button"
                        onClick={() => setSelectedId(option.id)}
                        disabled={running}
                        className={`w-full rounded border px-2 py-1.5 text-left text-[11px] transition-colors ${
                          active
                            ? 'border-emerald-500/50 bg-emerald-500/10 text-foreground'
                            : 'border-border text-muted-foreground hover:text-foreground'
                        }`}
                      >
                        <span className="font-medium">{t(option.labelKey as TranslationKey)}</span>
                        {option.recommended ? (
                          <span className="ml-1.5 text-[10px] text-emerald-400">
                            {t('repairRecommendedBadge' as TranslationKey)}
                          </span>
                        ) : null}
                        <span className="ml-1.5 opacity-70">
                          {option.deltaMm !== null ? `Δ ${option.deltaMm.toFixed(2)} mm` : option.tier}
                        </span>
                      </button>
                    );
                  })}
                </div>
              ) : null}
            </div>
          ) : null}
        </div>

        <div className="px-6 py-4 border-t border-border/50 flex gap-3">
          <button
            type="button"
            onClick={onClose}
            disabled={running}
            className="px-4 py-2 text-sm rounded-md border border-border text-muted-foreground hover:text-foreground disabled:opacity-50"
          >
            {t('repairCancel' as TranslationKey)}
          </button>
          {options.length > 1 ? (
            <button
              type="button"
              onClick={() => setExpanded((v) => !v)}
              disabled={running}
              className="px-4 py-2 text-sm rounded-md border border-border text-muted-foreground hover:text-foreground disabled:opacity-50"
            >
              {t('repairChooseOther' as TranslationKey)}
            </button>
          ) : null}
          <button
            type="button"
            onClick={() => selected && onApply(selected)}
            disabled={running || !selected}
            data-testid="repair-confirm-apply"
            className="ml-auto px-4 py-2 text-sm rounded-md bg-primary text-primary-foreground hover:opacity-90 disabled:opacity-50"
          >
            {t('repairApplyRecommended' as TranslationKey)}
          </button>
        </div>
      </div>
    </div>
  );
}
