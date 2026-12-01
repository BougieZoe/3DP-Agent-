// client/src/lib/gcode/index.ts
//
// Public entry point for G-code capabilities.
//
// Capability map (mirrors what a production G-code toolchain must have):
//   parseGcode        - structured, line-preserving read
//   inspectGcode      - one-call summary: stats + time + Z health
//   spliceFromLayer   - cut the file at a layer and emit a resume-from file
//   transformGcode    - XY scale / shrink compensation / Z offset / translate
//   estimateTime      - toolpath-based print time
//   analyzeZ          - layer height and Z monotonicity health
//
// Everything here is pure and synchronous. Sending a file to a printer is
// deliberately NOT part of this module — that belongs to the device layer, where
// the operator can see and confirm what is being uploaded.

export {
  parseGcode,
  layerText,
  numAfter,
  commandToken,
  parseParams,
} from './parser';

export {
  spliceFromLayer,
  spliceGcode,
  layerIndexForZ,
} from './splice';

export {
  transformParsed,
  transformGcode,
  compensateShrinkage,
  matchShrunkGeometry,
  scaleFactorForCompensation,
  modelCenter,
} from './transform';

export {
  estimateTimeFromParsed,
  estimateTime,
  formatDuration,
} from './timeEstimator';

export { analyzeZ, analyzeZGcode } from './zAnalysis';

export type {
  GcodeLine,
  GcodeLineKind,
  GcodeLayer,
  GcodeMetadata,
  GcodeFlavor,
  GcodeStats,
  ParsedGcode,
  ResumePoint,
  SpliceOptions,
  SpliceResult,
  GcodeTransformOptions,
  GcodeTransformResult,
  LayerZStat,
  ZAnalysis,
  TimeEstimate,
  TimeEstimateOptions,
} from './types';

import { parseGcode } from './parser';
import { estimateTimeFromParsed } from './timeEstimator';
import { analyzeZ } from './zAnalysis';
import type { ParsedGcode, TimeEstimate, ZAnalysis } from './types';

/** One-call summary of a G-code file. */
export interface GcodeInspection {
  parsed: ParsedGcode;
  time: TimeEstimate;
  z: ZAnalysis;
  /** Short human-readable headline, e.g. `412 layers · 1h 48m · 18.3 g`. */
  headline: string;
  /** Blocking problems an operator must know before printing. */
  blockers: string[];
}

/** Inspect a file once and return everything an operator needs to decide. */
export function inspectGcode(gcode: string): GcodeInspection {
  const parsed = parseGcode(gcode);
  const time = estimateTimeFromParsed(parsed);
  const z = analyzeZ(parsed);

  const blockers: string[] = [];
  const parseWarnings = (parsed as ParsedGcode & { parseWarnings?: string[] }).parseWarnings;
  if (parseWarnings) blockers.push(...parseWarnings);
  if (parsed.layers.length === 0) blockers.push('no layers detected');
  if (z.nonMonotonicZ) blockers.push('Z is not monotonic across layers');
  if (parsed.metadata.nozzleTempC === null) blockers.push('no nozzle temperature in the file');
  if (time.unestimatedMoves > 0) {
    blockers.push(`${time.unestimatedMoves} move(s) had no feedrate; time may be understated`);
  }

  const grams = parsed.metadata.filamentGrams;
  const headline = [
    `${parsed.layers.length} layers`,
    `${(time.seconds / 60).toFixed(1)} min (toolpath)`,
    grams !== null ? `${grams} g filament` : null,
    parsed.metadata.flavor !== 'unknown' ? parsed.metadata.flavor : null,
  ]
    .filter(Boolean)
    .join(' · ');

  return { parsed, time, z, headline, blockers };
}
