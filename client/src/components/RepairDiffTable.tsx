/**
 * Before/after diff table for a repair attempt.
 *
 * The plain-text summary (repairVerificationText) stays as the export/log form;
 * this table is the on-screen form, where colour and column alignment do the
 * work that a sentence cannot: a user scanning a failed repair needs to see
 * *which* number moved the wrong way, not read a comma list.
 *
 * Regression rows are red, improvement rows green. When the two analyses are
 * not comparable the deltas are hidden behind a banner — see repairDiff.ts.
 */
import type { Language, TranslationKey } from '@/lib/i18n';
import { getTranslation } from '@/lib/i18n';
import type { RepairVerification } from '@/lib/repairVerification';
import {
  buildRepairDiff,
  type RepairDiffRow,
  type RepairPolicyIdentity,
} from '@/lib/repairDiff';

export interface RepairDiffTableProps {
  language: Language;
  verification: RepairVerification | null | undefined;
  /** Policy identity of the two analyses the snapshots came from. */
  identity?: RepairPolicyIdentity;
}

function formatValue(row: RepairDiffRow, value: number | null, language: Language): string {
  if (value === null) return getTranslation(language, 'repairDiffNone' as TranslationKey);
  if (row.unit === 'boolean') {
    return getTranslation(
      language,
      (value !== 0 ? 'repairDiffBooleanYes' : 'repairDiffBooleanNo') as TranslationKey,
    );
  }
  // `thinWallRatio` is stored as a 0..1 fraction; people read percentages.
  if (row.unit === 'percent') return `${(value * 100).toFixed(1)}%`;
  if (row.unit === 'count') return `${Math.round(value)}`;
  // Volume is mm³; printing `922.11 mm` next to a `volume (mm³)` row label reads
  // as a millimetre length and quietly misreports the unit.
  if (row.unit === 'mm3') return `${value.toFixed(2)} mm³`;
  if (row.unit === 'mm') return `${value.toFixed(2)} mm`;
  return `${value}`;
}

/**
 * The leading mark says which way the NUMBER moved, never whether that is good.
 *
 * An arrow that means "worse" contradicts the column it sits in: a minimum wall
 * falling 0.33 → 0.04 is a regression *and* a decrease, so a ▲ there has to be
 * read as "worse" by convention while the number beside it plainly went down.
 * Colour already carries the verdict, so the arrow is freed to carry the
 * arithmetic: ↑ rose, ↓ fell, → changed state (booleans have no direction),
 * — did not move.
 */
type RepairDiffArrow = '↑' | '↓' | '→' | '—';

function arrowFor(row: RepairDiffRow): RepairDiffArrow {
  if (row.unit === 'boolean') {
    if (row.before === null || row.after === null) return '—';
    return row.before === row.after ? '—' : '→';
  }
  if (row.delta === null || row.delta === 0) return '—';
  return row.delta > 0 ? '↑' : '↓';
}

function formatDelta(row: RepairDiffRow, delta: number | null, language: Language): string {
  if (delta === null) return getTranslation(language, 'repairDiffNone' as TranslationKey);
  if (row.unit === 'boolean') {
    return delta === 0
      ? getTranslation(language, 'repairDiffNone' as TranslationKey)
      : formatValue(row, delta, language);
  }
  if (row.unit === 'percent') {
    const points = delta * 100;
    return `${points > 0 ? '+' : ''}${points.toFixed(1)}pt`;
  }
  if (row.unit === 'count') {
    if (delta === 0) return '0';
    return `${delta > 0 ? '+' : ''}${Math.round(delta)}`;
  }
  if (delta === 0) return '0';
  if (row.unit === 'mm3') return `${delta > 0 ? '+' : ''}${delta.toFixed(2)} mm³`;
  return `${delta > 0 ? '+' : ''}${delta.toFixed(2)} mm`;
}

export function RepairDiffTable({ language, verification, identity }: RepairDiffTableProps) {
  const t = (key: TranslationKey) => getTranslation(language, key);
  const diff = buildRepairDiff(verification ?? null, identity);

  if (diff.rows.length === 0) return null;

  return (
    <div className="mt-2 space-y-1.5" data-testid="repair-diff-table">
      {diff.comparability === 'policy_mismatch' ? (
        <p className="rounded border border-amber-500/40 bg-amber-500/10 px-2 py-1 text-[11px] text-amber-300">
          {t('repairDiffNotComparable' as TranslationKey)}
        </p>
      ) : null}
      {diff.comparability === 'policy_unknown' ? (
        <p className="text-[11px] text-muted-foreground">{t('repairDiffPolicyUnknown' as TranslationKey)}</p>
      ) : null}
      <table className="w-full border-collapse text-[11px]">
        <caption className="sr-only">{t('repairDiffTitle' as TranslationKey)}</caption>
        <thead>
          <tr className="text-left text-muted-foreground">
            <th scope="col" className="py-0.5 pr-2 font-medium">
              {t('repairDiffMetric' as TranslationKey)}
            </th>
            <th scope="col" className="py-0.5 pr-2 text-right font-medium">
              {t('repairDiffBefore' as TranslationKey)}
            </th>
            <th scope="col" className="py-0.5 pr-2 text-right font-medium">
              {t('repairDiffAfter' as TranslationKey)}
            </th>
            <th scope="col" className="py-0.5 text-right font-medium">
              {t('repairDiffDelta' as TranslationKey)}
            </th>
          </tr>
        </thead>
        <tbody>
          {diff.rows.map((row) => {
            const tone =
              row.status === 'regression'
                ? 'text-red-400'
                : row.status === 'improvement'
                  ? 'text-emerald-400'
                  : 'text-muted-foreground';
            return (
              <tr
                key={row.metric}
                data-metric={row.metric}
                data-status={row.status}
                className={tone}
              >
                <th scope="row" className="py-0.5 pr-2 text-left font-normal">
                  <span aria-hidden="true" data-arrow={arrowFor(row)} className="mr-1 opacity-70">
                    {arrowFor(row)}
                  </span>
                  {t(row.labelKey as TranslationKey)}
                </th>
                <td className="py-0.5 pr-2 text-right tabular-nums">
                  {formatValue(row, row.before, language)}
                </td>
                <td className="py-0.5 pr-2 text-right tabular-nums">
                  {formatValue(row, row.after, language)}
                </td>
                <td className="py-0.5 text-right tabular-nums">
                  {diff.deltasVisible ? formatDelta(row, row.delta, language) : '—'}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
      {/* The arrow is a key, not decoration: without this line ↑/↓/→/— are
          guesswork. Colour is the verdict channel, so the legend names both. */}
      <p className="text-[10px] leading-snug text-muted-foreground/70" data-testid="repair-diff-legend">
        {t('repairDiffLegend' as TranslationKey)}
      </p>
    </div>
  );
}
