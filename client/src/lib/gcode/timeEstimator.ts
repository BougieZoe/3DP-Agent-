// client/src/lib/gcode/timeEstimator.ts
//
// Print time estimated from real toolpath, not from a volumetric rule of thumb.
//
// Why this exists next to analysis/printTime.ts:
// - printTime.ts answers "how long will this take" BEFORE slicing, from bounding
//   box + layer height + a volumetric rate. It cannot see infill density, travel
//   strategy or speed changes.
// - This answers "how long does THIS gcode take", by walking every move and
//   dividing distance by the feedrate the slicer actually commanded. It is the
//   number to trust for a finished file, and the number to compare against the
//   slicer's own `; estimated printing time` claim.
//
// The default model is plain distance/feedrate (what the firmware would do with
// instantaneous acceleration). `useAcceleration` adds a trapezoidal profile so
// short zig-zag infill segments are not credited with a speed they never reach.

import { parseGcode } from './parser';
import type { ParsedGcode, TimeEstimate, TimeEstimateOptions } from './types';

const MOTION = new Set(['G0', 'G00', 'G1', 'G01']);

/** Round to hundredths: a tenth of a second is too coarse to compare against a slicer. */
function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

/** Time in seconds for a move of `distance` mm under a trapezoidal profile. */
function trapezoidSeconds(
  distance: number,
  maxSpeed: number,
  accel: number,
  startSpeed: number,
  endSpeed: number,
): number {
  if (distance <= 1e-9) return 0;
  if (accel <= 0 || maxSpeed <= 0) return distance / Math.max(maxSpeed, 1e-9);

  const v0 = Math.min(startSpeed, maxSpeed);
  const v1 = Math.min(endSpeed, maxSpeed);

  const accelDist = Math.max(0, (maxSpeed * maxSpeed - v0 * v0) / (2 * accel));
  const decelDist = Math.max(0, (maxSpeed * maxSpeed - v1 * v1) / (2 * accel));

  if (accelDist + decelDist <= distance) {
    const cruiseDist = distance - accelDist - decelDist;
    return (maxSpeed - v0) / accel + (maxSpeed - v1) / accel + cruiseDist / maxSpeed;
  }

  // Triangular profile: never reaches maxSpeed.
  const peakSq = 2 * accel * distance + v0 * v0 + v1 * v1;
  const peak = Math.sqrt(Math.max(0, peakSq)) / Math.SQRT2;
  const vp = Math.max(peak, Math.max(v0, v1));
  return (vp - v0) / accel + (vp - v1) / accel;
}

/** Estimate print time for a parsed file. */
export function estimateTimeFromParsed(
  parsed: ParsedGcode,
  options: TimeEstimateOptions = {},
): TimeEstimate {
  const useAccel = options.useAcceleration ?? false;
  const accel = options.accelerationMmS2 ?? 1000;
  const junction = options.junctionSpeedMmS ?? 0;

  let extrusionSeconds = 0;
  let travelSeconds = 0;
  let inheritedFeedrateMoves = 0;
  let unestimatedMoves = 0;
  let lastFeedrate = 0; // mm/min

  let x = 0;
  let y = 0;
  let z = 0;
  let e = 0;
  let absoluteExtrusion = true;
  let relative = false;

  for (const line of parsed.lines) {
    if (line.kind !== 'command' || !line.cmd) continue;
    const code = line.cmd;
    const p = line.params ?? {};

    if (code === 'G90') { relative = false; continue; }
    if (code === 'G91') { relative = true; continue; }
    if (code === 'M82') { absoluteExtrusion = true; continue; }
    if (code === 'M83') { absoluteExtrusion = false; continue; }
    if (code === 'G28') { x = 0; y = 0; z = 0; continue; }
    if (code === 'G92') {
      if (p.X !== undefined) x = p.X;
      if (p.Y !== undefined) y = p.Y;
      if (p.Z !== undefined) z = p.Z;
      if (p.E !== undefined) e = p.E;
      continue;
    }
    if (!MOTION.has(code)) continue;

    if (p.F !== undefined && p.F > 0) lastFeedrate = p.F;

    const nx = p.X !== undefined ? (relative ? x + p.X : p.X) : x;
    const ny = p.Y !== undefined ? (relative ? y + p.Y : p.Y) : y;
    const nz = p.Z !== undefined ? (relative ? z + p.Z : p.Z) : z;
    const distance = Math.hypot(nx - x, ny - y, nz - z);
    const deltaE = absoluteExtrusion ? (p.E ?? 0) - e : p.E ?? 0;

    if (distance > 1e-9) {
      if (lastFeedrate <= 0) {
        unestimatedMoves++;
      } else {
        if (p.F === undefined) inheritedFeedrateMoves++;
        const speed = lastFeedrate / 60; // mm/s
        const seconds = useAccel
          ? trapezoidSeconds(distance, speed, accel, junction, junction)
          : distance / speed;
        if (deltaE > 1e-9) extrusionSeconds += seconds;
        else travelSeconds += seconds;
      }
    }

    x = nx;
    y = ny;
    z = nz;
    if (p.E !== undefined) e = absoluteExtrusion ? p.E : e + p.E;
  }

  const seconds = extrusionSeconds + travelSeconds;
  const declaredSeconds =
    parsed.metadata.declaredPrintTimeMinutes !== null
      ? Math.round(parsed.metadata.declaredPrintTimeMinutes * 60)
      : null;

  return {
    seconds: round2(seconds),
    extrusionSeconds: round2(extrusionSeconds),
    travelSeconds: round2(travelSeconds),
    inheritedFeedrateMoves,
    unestimatedMoves,
    declaredSeconds,
    ratioToDeclared: declaredSeconds && declaredSeconds > 0 ? Math.round((seconds / declaredSeconds) * 1000) / 1000 : null,
    model: useAccel ? 'accel' : 'feedrate',
  };
}

/** Convenience wrapper: parse raw text then estimate. */
export function estimateTime(gcode: string, options?: TimeEstimateOptions): TimeEstimate {
  return estimateTimeFromParsed(parseGcode(gcode), options);
}

/** Format seconds as `1h 2m 3s` for display parity with slicer output. */
export function formatDuration(seconds: number): string {
  const total = Math.max(0, Math.round(seconds));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const parts: string[] = [];
  if (h > 0) parts.push(`${h}h`);
  if (m > 0) parts.push(`${m}m`);
  if (s > 0 || parts.length === 0) parts.push(`${s}s`);
  return parts.join(' ');
}
