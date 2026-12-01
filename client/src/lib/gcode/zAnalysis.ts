// client/src/lib/gcode/zAnalysis.ts
//
// Layer / Z axis analysis.
//
// Purpose: catch the failure modes that G-code-level inspection can see and a
// mesh preview cannot — a layer that shifts by 0.3 mm, a band of layers at the
// wrong thickness, Z that goes backwards (a lost step or a faulty slicer edit),
// or a file whose declared layer height disagrees with what it actually emits.
//
// Thresholds are deliberately conservative. A layer is flagged only when its
// thickness strays far enough from the median that it cannot be a legitimate
// variable-layer feature.

import { parseGcode } from './parser';
import type { LayerZStat, ParsedGcode, ZAnalysis } from './types';

/** A layer must deviate by this fraction of the median to be called anomalous. */
const ANOMALY_RATIO = 0.5;
/** Absolute floor so tiny layer heights do not trigger on rounding noise. */
const ANOMALY_FLOOR_MM = 0.01;

function median(values: number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

/** Analyse layer heights and Z monotonicity for a parsed file. */
export function analyzeZ(parsed: ParsedGcode): ZAnalysis {
  const heights = parsed.layers.map((l) => l.heightMm).filter((h) => h > 0);
  const med = median(heights);
  // Prefer the slicer's own declared layer height as the reference: on a short
  // file the empirical median is pulled around by the very outlier we want to
  // catch, whereas the declaration is independent evidence.
  const reference = parsed.metadata.declaredLayerHeightMm ?? med;
  const tolerance = Math.max(reference * ANOMALY_RATIO, ANOMALY_FLOOR_MM);

  const layers: LayerZStat[] = parsed.layers.map((layer) => ({
    index: layer.index,
    zMm: layer.zMm,
    heightMm: layer.heightMm,
    anomalous: layer.heightMm > 0 && Math.abs(layer.heightMm - reference) > tolerance,
  }));

  let nonMonotonicZ = false;
  for (let i = 1; i < parsed.layers.length; i++) {
    if (parsed.layers[i].zMm < parsed.layers[i - 1].zMm - 1e-9) {
      nonMonotonicZ = true;
      break;
    }
  }

  const anomalyCount = layers.filter((l) => l.anomalous).length;
  const minHeightMm = heights.length > 0 ? Math.min(...heights) : 0;
  const maxHeightMm = heights.length > 0 ? Math.max(...heights) : 0;
  // The first layer has no predecessor so its height is unknown by construction;
  // borrow the second layer's step for it instead of reporting a short total.
  const firstLayerStep = parsed.layers.length >= 2 ? parsed.layers[1].heightMm : med;
  const totalHeightMm =
    parsed.layers.length > 0
      ? parsed.layers[parsed.layers.length - 1].zMm - parsed.layers[0].zMm + firstLayerStep
      : 0;

  const findings: string[] = [];
  if (parsed.layers.length === 0) {
    findings.push('no layers detected; the file may be truncated or use an unrecognised layer marker');
  }
  if (nonMonotonicZ) {
    findings.push('Z decreases between layers; the file was likely edited or a layer marker is wrong');
  }
  if (anomalyCount > 0) {
    const worst = [...layers].filter((l) => l.anomalous).sort((a, b) => Math.abs(b.heightMm - med) - Math.abs(a.heightMm - med))[0];
    findings.push(
      `${anomalyCount} layer(s) deviate from the ${med.toFixed(3)}mm median; largest is layer ${worst.index} at ${worst.heightMm.toFixed(3)}mm`,
    );
  }

  const declared = parsed.metadata.declaredLayerHeightMm;
  if (declared !== null && med > 0 && Math.abs(declared - med) > Math.max(declared * 0.05, 0.005)) {
    findings.push(
      `declared layer height ${declared}mm does not match measured median ${med.toFixed(3)}mm`,
    );
  }

  const declaredCount = parsed.metadata.declaredLayerCount;
  if (declaredCount > 0 && declaredCount !== parsed.layers.length) {
    findings.push(
      `slicer declares ${declaredCount} layers but ${parsed.layers.length} layer markers were found`,
    );
  }

  return {
    layers,
    layerCount: parsed.layers.length,
    medianHeightMm: Math.round(med * 1000) / 1000,
    minHeightMm: Math.round(minHeightMm * 1000) / 1000,
    maxHeightMm: Math.round(maxHeightMm * 1000) / 1000,
    totalHeightMm: Math.round(totalHeightMm * 1000) / 1000,
    anomalyCount,
    nonMonotonicZ,
    findings,
  };
}

/** Convenience wrapper: parse raw text then analyse Z. */
export function analyzeZGcode(gcode: string): ZAnalysis {
  return analyzeZ(parseGcode(gcode));
}
