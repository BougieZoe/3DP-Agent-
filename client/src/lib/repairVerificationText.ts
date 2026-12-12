import type { Language } from '@/lib/i18n';
import { getTranslation } from '@/lib/i18n';
import type {
  RepairImprovement,
  RepairRegression,
  RepairVerification,
} from './repairVerification';
import { formatVolumeRatio, VOLUME_RATIO_NEAR_ZERO_MM3 } from './repairVerification';

const fmt = (value: number | null, language: Language, digits = 3): string =>
  value === null
    ? getTranslation(language, 'verdictUnknownValue')
    : value.toFixed(digits);

function regressionLabel(
  regression: RepairRegression,
  language: Language
): string {
  switch (regression.code) {
    case 'baseline_unavailable':
      return getTranslation(language, 'repairIssueNoBaseline');
    case 'analysis_unavailable':
      return getTranslation(language, 'repairIssueNoAnalysis');
    case 'empty_result':
      return getTranslation(language, 'repairIssueEmptyMesh');
    case 'non_manifold_increased':
      return getTranslation(language, 'repairMetricNonManifold', {
        from: fmt(regression.before, language, 0),
        to: fmt(regression.after, language, 0),
      });
    case 'boundary_increased':
      return getTranslation(language, 'repairMetricBoundary', {
        from: fmt(regression.before, language, 0),
        to: fmt(regression.after, language, 0),
      });
    case 'holes_increased':
      return getTranslation(language, 'repairMetricHoles', {
        from: fmt(regression.before, language, 0),
        to: fmt(regression.after, language, 0),
      });
    case 'min_wall_decreased':
      return getTranslation(language, 'repairMetricMinWall', {
        from: fmt(regression.before, language),
        to: fmt(regression.after, language),
      });
    case 'p5_wall_decreased':
      return getTranslation(language, 'repairMetricP5Wall', {
        from: fmt(regression.before, language),
        to: fmt(regression.after, language),
      });
    case 'watertight_lost':
      return getTranslation(language, 'repairWatertightLost');
    case 'volume_unreliable':
      return getTranslation(language, 'repairVolumeUnreliable');
    case 'volume_implausible': {
      const before = regression.before;
      const after = regression.after;
      // A ratio needs a real baseline; the same rule the gate applies. Quoting
      // 9363038608228014.00× for a 0→1 mm³ change is not a big ratio, it is a
      // division by rounding noise, so say what is actually known instead.
      const comparable =
        before !== null && after !== null && before > VOLUME_RATIO_NEAR_ZERO_MM3;
      if (!comparable) {
        return getTranslation(language, 'repairMetricVolumeNoRatio', {
          from: fmt(before, language, 0),
          to: fmt(after, language, 0),
        });
      }
      return getTranslation(language, 'repairMetricVolume', {
        from: fmt(before, language, 0),
        to: fmt(after, language, 0),
        ratio: formatVolumeRatio((after as number) / (before as number)),
      });
    }
    case 'no_measured_gain':
      // The wall is the promise the offset makes. Quoting both readings is the
      // whole point: it shows the offset ran and changed nothing.
      return getTranslation(language, 'repairThickenNoGain', {
        from: fmt(regression.before, language, 2),
        to: fmt(regression.after, language, 2),
      });
    case 'overhang_increased':
      // Advisory: the wall gain landed, the support cost went up. Say the number
      // that changed — the real run went 2 → 4 faces while the diff table showed
      // only improvements, so the cost was invisible.
      return getTranslation(language, 'repairMetricOverhang', {
        from: fmt(regression.before, language, 0),
        to: fmt(regression.after, language, 0),
        added: fmt(
          regression.before !== null && regression.after !== null
            ? regression.after - regression.before
            : null,
          language,
          0
        ),
      });
    case 'result_not_watertight':
      return getTranslation(language, 'repairThickenNotWatertight');
  }
}

function improvementLabel(
  improvement: RepairImprovement,
  verification: RepairVerification,
  language: Language
): string {
  const before = verification.before;
  const after = verification.after;
  switch (improvement.code) {
    case 'watertight_gained':
      return getTranslation(language, 'repairWatertightGained');
    case 'non_manifold_reduced':
      return getTranslation(language, 'repairMetricNonManifold', {
        from: fmt(before?.nonManifoldEdgeCount ?? null, language, 0),
        to: fmt(after?.nonManifoldEdgeCount ?? null, language, 0),
      });
    case 'boundary_reduced':
      return getTranslation(language, 'repairMetricBoundary', {
        from: fmt(before?.boundaryEdgeCount ?? null, language, 0),
        to: fmt(after?.boundaryEdgeCount ?? null, language, 0),
      });
    case 'holes_reduced':
      return getTranslation(language, 'repairMetricHoles', {
        from: fmt(before?.holeCount ?? null, language, 0),
        to: fmt(after?.holeCount ?? null, language, 0),
      });
    case 'min_wall_increased':
      return getTranslation(language, 'repairMetricMinWall', {
        from: fmt(before?.minWallThicknessMm ?? null, language),
        to: fmt(after?.minWallThicknessMm ?? null, language),
      });
    case 'p5_wall_increased':
      return getTranslation(language, 'repairMetricP5Wall', {
        from: fmt(before?.p5WallThicknessMm ?? null, language),
        to: fmt(after?.p5WallThicknessMm ?? null, language),
      });
    case 'volume_reliability_gained':
      return getTranslation(language, 'repairVolumeReliable');
  }
}

export interface RepairVerificationText {
  title: string;
  summary: string;
  regressions: string[];
}

export function describeRepairVerification(
  verification: RepairVerification,
  language: Language
): RepairVerificationText {
  const title = getTranslation(
    language,
    verification.accepted ? 'repairVerified' : 'repairDiscarded'
  );
  const regressions = verification.regressions.map(regression =>
    regressionLabel(regression, language)
  );
  const improvements = verification.improvements.map(improvement =>
    improvementLabel(improvement, verification, language)
  );
  // An advisory regression rides along with an accepted repair, so the summary
  // has to state the price next to the gain. Folding it into the rejected branch
  // would call a landed repair "rejected"; dropping it would hide the cost.
  const costs = verification.regressions
    .filter(regression => regression.advisory === true)
    .map(regression => regressionLabel(regression, language));
  const summary = !verification.accepted
    ? getTranslation(language, 'repairRejectedWith', {
        items: regressions.join('; '),
      })
    : costs.length > 0
      ? getTranslation(language, 'repairVerifiedWithCost', {
          items:
            improvements.length > 0
              ? improvements.join('; ')
              : getTranslation(language, 'repairVerifiedNoRegression'),
          cost: costs.join('; '),
        })
      : improvements.length > 0
        ? getTranslation(language, 'repairVerifiedWith', {
            items: improvements.join('; '),
          })
        : getTranslation(language, 'repairVerifiedNoRegression');

  return { title, summary, regressions };
}
