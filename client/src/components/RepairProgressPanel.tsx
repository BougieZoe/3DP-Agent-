/**
 * Repair progress — what the repair is doing right now, then what it did.
 *
 * A tiered repair is a server round-trip plus one or two full re-analyses. On a
 * dense mesh that is tens of seconds of silence, which reads as a hang. This
 * panel renders the stages the flow actually reported, in arrival order, and
 * offers a stop control that only takes effect between stages.
 *
 * It renders *arrived* events rather than a fixed checklist: a model repaired
 * on the bridge never shows WASM steps, so the panel never implies work that is
 * not happening.
 *
 * Two usability guards live here rather than in the flow:
 *  - Stages are paced by `useDwellingRepairProgress`, which the page calls once
 *    per run; the panel only renders the revealed prefix it is handed, so a
 *    remount (dialog closes, sidebar takes over) cannot rewind or skip the queue.
 *  - Once the run settles the panel stays put with a final summary (verdict,
 *    wall-clock duration, stages travelled) until the user dismisses it. An
 *    instantly vanishing success is indistinguishable from nothing happening.
 */
import type { Language, TranslationKey } from '@/lib/i18n';
import { getTranslation } from '@/lib/i18n';
import type { RepairProgressEvent, RepairProgressStage } from '@/lib/repairFlow';
import type { RepairProgressPacing } from '@/lib/repairProgressDwell';

const STAGE_LABEL: Record<RepairProgressStage, TranslationKey> = {
  bridge_repair: 'repairStageBridgeRepair' as TranslationKey,
  bridge_verify: 'repairStageBridgeVerify' as TranslationKey,
  wasm_repair: 'repairStageWasmRepair' as TranslationKey,
  wasm_verify: 'repairStageWasmVerify' as TranslationKey,
  accepted: 'repairStageAccepted' as TranslationKey,
  rejected: 'repairStageRejected' as TranslationKey,
};

/**
 * Label for the method that actually ran.
 *
 * The map above is keyed by stage, so it can only ever describe the tier. That
 * is enough for the bridge — "server bridge repair" is true whatever it does —
 * but it silently mislabels a fallback: when the bridge is unavailable the work
 * moves in-browser and the event still says "local WASM offset" as if that were
 * the chosen method rather than the only one left. The event now carries the
 * fallback reason, so the label can state both the method and the detour.
 */
function stageLabel(event: RepairProgressEvent): TranslationKey {
  if (event.stage === 'wasm_repair') {
    if (!event.fallback) return 'repairStageWasmRepair';
    // Say *why* the bridge did not do the work: a server that refused this model
    // is a different situation from one that was never reachable.
    return event.fallback === 'bridge-rejected'
      ? 'repairStageWasmRepairFallbackRejected'
      : 'repairStageWasmRepairFallback';
  }
  if (event.stage === 'wasm_verify') {
    return event.fallback
      ? ('repairStageWasmVerifyFallback' as TranslationKey)
      : ('repairStageWasmVerify' as TranslationKey);
  }
  return STAGE_LABEL[event.stage];
}

export interface RepairProgressPanelProps {
  language: Language;
  /** Revealed prefix plus the caught-up flag, owned by the page. */
  progress: RepairProgressPacing;
  /** Still in flight — the last event is the current step. */
  running: boolean;
  /** A stop has been requested; the flow will honour it at the next boundary. */
  cancelling?: boolean;
  /** Wall-clock duration of the settled run, used in the final summary. */
  durationMs?: number | null;
  onCancel?: () => void;
  /** Dismisses the settled summary. Absent while running. */
  onClose?: () => void;
}

function formatDuration(ms: number): string {
  return ms < 1000 ? `${Math.round(ms)} ms` : `${(ms / 1000).toFixed(1)} s`;
}

export function RepairProgressPanel({
  language,
  progress,
  running,
  cancelling = false,
  durationMs = null,
  onCancel,
  onClose,
}: RepairProgressPanelProps) {
  const t = (key: TranslationKey, params?: Record<string, string | number>) =>
    getTranslation(language, key, params);

  const paced = progress.events;
  const terminal = paced.some((e) => e.stage === 'accepted' || e.stage === 'rejected');
  // The summary waits for the pacing queue to drain, so it never claims
  // "2 stages observed" while a third is still queued behind the dwell timer.
  const caughtUp = progress.caughtUp;
  const settled = !running && caughtUp && paced.length > 0;
  const summaryKey: TranslationKey = terminal
    ? paced.some((e) => e.stage === 'accepted')
      ? ('repairProgressSummaryAccepted' as TranslationKey)
      : ('repairProgressSummaryRejected' as TranslationKey)
    : ('repairProgressSummaryStopped' as TranslationKey);

  return (
    <div
      className="rounded-md border border-border bg-secondary/40 px-3 py-2 text-xs"
      role="status"
      aria-live="polite"
      data-testid="repair-progress"
    >
      <div className="mb-1.5 flex items-center justify-between gap-2">
        <span className="font-medium text-foreground">{t('repairProgressTitle' as TranslationKey)}</span>
        {running && onCancel ? (
          <button
            type="button"
            onClick={onCancel}
            disabled={cancelling}
            className="rounded border border-border px-2 py-0.5 text-[11px] text-muted-foreground hover:text-foreground disabled:opacity-50"
          >
            {cancelling
              ? t('repairProgressCancelling' as TranslationKey)
              : t('repairProgressCancel' as TranslationKey)}
          </button>
        ) : null}
        {settled && onClose ? (
          <button
            type="button"
            onClick={onClose}
            data-testid="repair-progress-close"
            className="rounded border border-border px-2 py-0.5 text-[11px] text-muted-foreground hover:text-foreground"
          >
            {t('repairProgressClose' as TranslationKey)}
          </button>
        ) : null}
      </div>
      <ol className="space-y-0.5">
        {paced.map((event, index) => {
          const isLast = index === paced.length - 1;
          const active = running && isLast && !terminal;
          const failed = event.stage === 'rejected';
          return (
            <li
              key={`${event.step}-${event.stage}`}
              className={
                failed
                  ? 'text-red-400'
                  : active
                    ? 'text-foreground'
                    : 'text-muted-foreground'
              }
              data-stage={event.stage}
              data-fallback={event.fallback ?? undefined}
              data-method={event.method ?? undefined}
            >
              <span className="mr-1.5 tabular-nums opacity-60">{event.step}.</span>
              {t(stageLabel(event))}
              {active ? <span className="ml-1 animate-pulse">…</span> : null}
            </li>
          );
        })}
      </ol>
      {settled ? (
        <div
          className="mt-1.5 space-y-0.5 border-t border-border/60 pt-1.5 text-[11px] text-muted-foreground"
          data-testid="repair-progress-summary"
        >
          <div className={terminal ? 'text-foreground' : 'text-amber-300'}>
            {t(summaryKey, { duration: formatDuration(durationMs ?? 0) })}
          </div>
          <div>{t('repairProgressStagesDone' as TranslationKey, { count: paced.length })}</div>
        </div>
      ) : null}
    </div>
  );
}
