import type { UnifiedAnalysis, MetricsResult } from '../analysis/types';
import { finiteOrNull } from '../analysis/wallThickness';
import { PROCESS_ENVELOPES } from '@shared/domain/machine';
import { CONTENT, translate, type ContentLang } from '@shared/i18n/content';

/**
 * FGF envelope comes from shared/domain/machine.ts instead of being typed again
 * here. This used to be a third hard-coded copy of 1800x1200x1300 alongside
 * PRINTER_PROFILES and the machine JSON files.
 */
function fgfProcessEnvelope(): { x: number; y: number; z: number } {
  const env = PROCESS_ENVELOPES.FGF.buildVolume;
  if (!env) throw new Error('FGF process envelope has no confirmed build volume');
  return { x: env.x, y: env.y, z: env.z };
}

export interface ProcessRecommendation {
  processId: string;
  processName: string;
  fit: 'optimal' | 'viable' | 'marginal' | 'not-recommended';
  confidence: number;
  reasons: string[];
  warnings: string[];
  estimatedMinWallMm: number;
  maxBuildVolumeMm: { x: number; y: number; z: number };
  materialExamples: string[];
}

export type ManufacturingGoal = 'prototype' | 'production' | 'large-format' | 'high-detail';

const PROCESSES = [
  {
    id: 'fdm',
    name: 'FDM (Fused Deposition Modeling)',
    maxWallMm: 0.8,
    minDetailMm: 0.4,
    buildVol: { x: 256, y: 256, z: 256 },
    materials: ['PLA', 'PETG', 'ABS', 'TPU', 'Nylon', 'PC'],
    strengths: ['cost-effective', 'wide material range', 'fast turnaround'],
    weaknesses: ['layer lines visible', 'anisotropic strength', 'support marks'],
  },
  {
    id: 'fgf',
    name: 'FGF (Fused Granulate Fabrication)',
    maxWallMm: 2.0,
    minDetailMm: 1.0,
    buildVol: fgfProcessEnvelope(),
    materials: ['PETG pellet', 'ABS pellet', 'PP', 'PA', 'recycled plastics'],
    strengths: ['very large parts', 'low material cost', 'fast print speed', 'sustainable materials'],
    weaknesses: ['lower detail resolution', 'visible nozzle lines', 'limited fine features'],
  },
  {
    id: 'sla',
    name: 'SLA (Stereolithography)',
    maxWallMm: 0.3,
    minDetailMm: 0.1,
    buildVol: { x: 200, y: 200, z: 200 },
    materials: ['Standard resin', 'Tough resin', 'Flexible resin', 'Castable resin', 'Dental resin'],
    strengths: ['highest surface finish', 'fine detail', 'smooth walls', 'isotropic'],
    weaknesses: ['brittle', 'limited material range', 'post-processing required', 'UV sensitive'],
  },
  {
    id: 'slm',
    name: 'SLM (Selective Laser Melting)',
    maxWallMm: 0.4,
    minDetailMm: 0.2,
    buildVol: { x: 300, y: 300, z: 300 },
    materials: ['Titanium Ti6Al4V', 'Stainless Steel 316L', 'AlSi10Mg', 'Inconel 718', 'Cobalt Chrome'],
    strengths: ['metal parts', 'high strength', 'complex geometry', 'aerospace grade'],
    weaknesses: ['very expensive', 'requires support removal', 'residual stress', 'long lead time'],
  },
  {
    id: 'sls',
    name: 'SLS (Selective Laser Sintering)',
    maxWallMm: 0.7,
    minDetailMm: 0.3,
    buildVol: { x: 300, y: 300, z: 300 },
    materials: ['Nylon PA12', 'Nylon PA11', 'TPU', 'PP', 'Glass-filled Nylon'],
    strengths: ['no support needed', 'functional parts', 'good for assemblies', 'repeatable'],
    weaknesses: ['porous surface', 'limited color', 'powder handling', 'higher cost than FDM'],
  },
] as const;

function getMaxDim(dims: { x: number; y: number; z: number }): number {
  return Math.max(dims.x, dims.y, dims.z);
}

function recommendProcess(
  process: typeof PROCESSES[number],
  analysis: UnifiedAnalysis,
  goal: ManufacturingGoal,
  language: ContentLang,
): ProcessRecommendation {
  const metrics = analysis.metrics?.result;
  const fgf = analysis.fgf?.result;
  const validation = analysis.validation?.result;
  const reasons: string[] = [];
  const warnings: string[] = [];
  let score = 0;
  let maxScore = 0;

  const dims = metrics?.boundingBoxDimensionsMm ?? { x: 0, y: 0, z: 0 };
  const maxDim = getMaxDim(dims);
  // `null` means "wall thickness not measured" (open shell, inverted winding,
  // sampler bailed out). It must stay `null`: substituting `Infinity` here made
  // the wall check pass and rendered `Min wall Infinitymm exceeds ... minimum`.
  const minWall = finiteOrNull(metrics?.minWallThicknessMm);
  const volume = metrics?.meshVolumeMm3 ?? 0;
  const overhang = metrics?.overhang;
  const isWatertight = validation?.isWatertight ?? true;

  const shortName = process.name.split('(')[0].trim();

  // Build volume check
  maxScore += 30;
  const fitsVolume = dims.x <= process.buildVol.x && dims.y <= process.buildVol.y && dims.z <= process.buildVol.z;
  if (fitsVolume) {
    score += 30;
    reasons.push(translate(CONTENT, 'finding.mfgRec.fitsVolume', language, { x: process.buildVol.x, y: process.buildVol.y, z: process.buildVol.z }));
  } else {
    const overflow = Math.max(
      dims.x - process.buildVol.x,
      dims.y - process.buildVol.y,
      dims.z - process.buildVol.z,
    );
    warnings.push(translate(CONTENT, 'finding.mfgWarn.exceedsVolume', language, { overflow: overflow.toFixed(0) }));
  }

  // Wall thickness check
  maxScore += 25;
  if (minWall !== null && minWall >= process.maxWallMm) {
    score += 25;
    reasons.push(translate(CONTENT, 'finding.mfgRec.wallExceeds', language, { wall: minWall.toFixed(2), process: shortName, limit: process.maxWallMm }));
  } else if (minWall !== null && minWall >= process.maxWallMm * 0.6) {
    score += 12;
    warnings.push(translate(CONTENT, 'finding.mfgWarn.wallMarginal', language, { wall: minWall.toFixed(2), process: shortName, limit: process.maxWallMm }));
  } else if (minWall !== null && minWall > 0) {
    warnings.push(translate(CONTENT, 'finding.mfgWarn.wallBelow', language, { wall: minWall.toFixed(2), process: shortName, limit: process.maxWallMm }));
  }
  // Unmeasured walls earn no wall credit and produce no wall claim — the report
  // says "not measured" elsewhere instead of inventing a thickness.

  // Size-based process affinity
  maxScore += 20;
  if (process.id === 'fgf') {
    if (maxDim > 500) {
      score += 20;
      reasons.push(translate(CONTENT, 'finding.mfgRec.largePartFgf', language, { dim: maxDim.toFixed(0) }));
    } else if (maxDim > 300) {
      score += 10;
      reasons.push(translate(CONTENT, 'finding.mfgRec.mediumLargeFgf', language));
    } else {
      score += 3;
      warnings.push(translate(CONTENT, 'finding.mfgWarn.smallFgf', language));
    }
  } else if (process.id === 'fdm') {
    if (maxDim <= 256) {
      score += 20;
      reasons.push(translate(CONTENT, 'finding.mfgRec.standardVolumeFdm', language));
    } else {
      score += 0;
    }
  } else if (process.id === 'sla') {
    if (maxDim <= 200 && minWall !== null && minWall < 1.0) {
      score += 20;
      reasons.push(translate(CONTENT, 'finding.mfgRec.highDetailSla', language));
    } else {
      score += 5;
    }
  } else if (process.id === 'slm') {
    score += 8;
    if (volume < 100000) {
      reasons.push(translate(CONTENT, 'finding.mfgRec.metalSmallMedium', language));
    }
  } else if (process.id === 'sls') {
    score += 10;
    reasons.push(translate(CONTENT, 'finding.mfgRec.noSupport', language));
  }

  // Goal alignment
  maxScore += 15;
  if (goal === 'large-format' && process.id === 'fgf') {
    score += 15;
    reasons.push(translate(CONTENT, 'finding.mfgRec.largeFormatGoal', language));
  } else if (goal === 'high-detail' && (process.id === 'sla' || process.id === 'slm')) {
    score += 15;
    reasons.push(translate(CONTENT, 'finding.mfgRec.highDetailGoal', language));
  } else if (goal === 'prototype' && (process.id === 'fdm' || process.id === 'sla')) {
    score += 15;
    reasons.push(translate(CONTENT, 'finding.mfgRec.fastTurnaround', language));
  } else if (goal === 'production' && (process.id === 'sls' || process.id === 'slm')) {
    score += 15;
    reasons.push(translate(CONTENT, 'finding.mfgRec.repeatable', language));
  } else {
    score += 5;
  }

  // Overhang penalty for processes that need supports
  maxScore += 10;
  if (overhang && overhang.severity === 'severe' && process.id !== 'sls') {
    warnings.push(translate(CONTENT, 'finding.mfgWarn.severeOverhang', language));
  } else if (overhang && overhang.severity === 'none') {
    score += 10;
    reasons.push(translate(CONTENT, 'finding.mfgRec.noOverhang', language));
  } else {
    score += 5;
  }

  // Watertight bonus for SLA
  if (!isWatertight && process.id === 'sla') {
    warnings.push(translate(CONTENT, 'finding.mfgWarn.nonWatertight', language));
  }

  const confidence = Math.min(1, score / maxScore);
  const fit: ProcessRecommendation['fit'] =
    confidence >= 0.7 ? 'optimal' :
    confidence >= 0.5 ? 'viable' :
    confidence >= 0.3 ? 'marginal' :
    'not-recommended';

  return {
    processId: process.id,
    processName: process.name,
    fit,
    confidence,
    reasons,
    warnings,
    estimatedMinWallMm: process.maxWallMm,
    maxBuildVolumeMm: process.buildVol,
    materialExamples: [...process.materials],
  };
}

export function recommendManufacturing(
  analysis: UnifiedAnalysis,
  goal: ManufacturingGoal = 'prototype',
  language: ContentLang = 'en',
): ProcessRecommendation[] {
  return PROCESSES
    .map(p => recommendProcess(p, analysis, goal, language))
    .sort((a, b) => b.confidence - a.confidence);
}
