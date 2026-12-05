import type { UnifiedAnalysis } from './types';
import { liquidCoolingFromUnified } from './liquidCooling';
import { CONTENT, translate, type ContentLang } from '@shared/i18n/content';

// ─────────────────────────────────────────────────────────────────────────────
// Object-context axis: the SAME geometry, printed for different USE CASES, has
// different things that matter. This weights the technology metrics by the
// object's purpose and surfaces the top concerns — e.g. furniture cares about
// strength (wall thickness / delamination), a large structure cares about
// warpage at scale, a jewel cares about detail / surface, a liquid-cooling
// part cares about channel flow and seal integrity.
// ─────────────────────────────────────────────────────────────────────────────

export type ObjectContext = 'general' | 'structural' | 'large' | 'detailed' | 'liquid-cooling';

export interface ContextAssessment {
  /** 0..1 context-weighted overall risk. */
  overallRisk: number;
  /** 0..1 the part-specific risk after weighting. */
  contextWeightedRisk: number;
  /** Human-readable top concerns for this object context. */
  topConcerns: string[];
}

function concern(
  language: ContentLang,
  risk: number | undefined,
  key: keyof typeof CONTENT,
  threshold = 0.4,
): string | null {
  return risk !== undefined && risk >= threshold ? `⚠ ${translate(CONTENT, key, language)}` : null;
}

export function assessContext(
  unified: UnifiedAnalysis,
  context: ObjectContext,
  language: ContentLang = 'en',
): ContextAssessment {
  const metrics = unified.metrics?.result;
  const resin = unified.resin?.result;
  const fgf = unified.fgf?.result;

  // Normalize: min wall thickness (lower = worse), overhang ratio (higher = worse)
  const minWall = metrics?.minWallThicknessMm;
  const wallRisk = minWall != null ? Math.min(1, Math.max(0, (2 - minWall) / 2)) : undefined;
  const overhang = metrics?.overhang?.ratio ?? undefined;

  const concerns: string[] = [];
  let weighted = 0;
  let count = 0;

  const push = (w: number, r: number | undefined) => {
    if (r === undefined) return;
    weighted += w * r;
    count += w;
  };

  switch (context) {
    case 'structural': // furniture / load-bearing
      push(3, wallRisk);
      push(3, overhang);
      push(2, fgf?.delaminationRisk);
      push(1, fgf?.warpageRisk);
      concerns.push(...[concern(language, wallRisk, 'context.concern.thinWallsStrength', 0.5), concern(language, fgf?.delaminationRisk, 'context.concern.delamLoad', 0.5)].filter(Boolean) as string[]);
      break;
    case 'large': // construction / big structures
      push(3, fgf?.warpageRisk);
      push(2, fgf?.delaminationRisk);
      push(2, fgf?.slenderness);
      push(1, overhang);
      concerns.push(...[concern(language, fgf?.warpageRisk, 'context.concern.warpageLarge', 0.4), concern(language, fgf?.delaminationRisk, 'context.concern.delamScale', 0.4)].filter(Boolean) as string[]);
      break;
    case 'detailed': // jewelry / dental / fine parts
      push(3, resin?.suctionRisk);
      push(2, resin?.islandCount != null ? Math.min(1, resin.islandCount) : undefined);
      push(2, resin?.cureRisk);
      push(1, wallRisk);
      concerns.push(...[concern(language, resin?.suctionRisk, 'context.concern.suctionDetail', 0.4), concern(language, resin?.islandCount != null && resin.islandCount > 0 ? 1 : undefined, 'context.concern.floatingIslands', 1)].filter(Boolean) as string[]);
      break;
    case 'liquid-cooling': { // cold plates / water blocks / heat sinks
      const lc = liquidCoolingFromUnified(unified, language);
      push(3, lc?.leakRisk);
      push(3, lc?.channelRisk);
      push(1, lc ? 1 - lc.heatExchangeProxy : undefined);
      if (lc) concerns.push(...lc.concerns);
      break;
    }
    default: // general
      push(2, wallRisk);
      push(2, overhang);
      push(1, resin?.suctionRisk);
      push(1, fgf?.warpageRisk);
      concerns.push(...[concern(language, wallRisk, 'context.concern.thinWalls', 0.6), concern(language, overhang, 'context.concern.overhangs', 0.5)].filter(Boolean) as string[]);
  }

  const overallRisk = count > 0 ? weighted / count : 0;
  if (concerns.length === 0) {
    // Never claim 'printable' here: this module only knows application context,
    // and the gate verdict is the only thing allowed to say that.
    concerns.push(translate(CONTENT, 'context.concern.none', language));
  }
  return { overallRisk, contextWeightedRisk: overallRisk, topConcerns: concerns };
}
