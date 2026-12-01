// client/src/lib/gcode/types.ts
//
// Shared types for the G-code processor.
//
// Design contract (read before extending):
// - Parsing is line-preserving. Every source line keeps its original text so
//   splicing/editing can emit a file that still carries vendor comments,
//   config footers and firmware-specific codes we do not understand.
// - Nothing here performs I/O. All functions are pure: same input -> same output.
// - Extrusion is quantified in millimetres of filament (E), never inferred from
//   geometry, so the numbers match what a slicer actually emitted.

/** Classification of a single source line. */
export type GcodeLineKind = 'command' | 'comment' | 'blank';

/** A single parsed source line. */
export interface GcodeLine {
  /** 0-based index into the original line array. */
  index: number;
  /** Original text, exactly as it appeared (no trimming beyond the parsed copy). */
  raw: string;
  /** What this line is. Comments and blanks are retained so output stays faithful. */
  kind: GcodeLineKind;
  /** Upper-case command token, e.g. `G1`, `M104`. Command lines only. */
  cmd?: string;
  /** Parsed numeric parameters keyed by letter, e.g. { X: 10, E: 0.42, F: 1800 }. */
  params?: Record<string, number>;
  /** Layer this line belongs to, once layers are resolved. -1 before the first layer. */
  layerIndex: number;
}

/** One printable layer, delimited by slicer markers. */
export interface GcodeLayer {
  /** 0-based layer index in print order. */
  index: number;
  /** Layer Z height in mm as declared by the slicer. */
  zMm: number;
  /** Thickness in mm relative to the previous layer (0 for the first layer). */
  heightMm: number;
  /** First line index belonging to this layer (inclusive). */
  startLine: number;
  /** Last line index belonging to this layer (inclusive). */
  endLine: number;
}

/** Header/footer values a slicer writes as `;key = value` comments. */
export interface GcodeMetadata {
  /** Declared total layer count, 0 when absent. */
  declaredLayerCount: number;
  /** Declared layer height in mm, null when absent. */
  declaredLayerHeightMm: number | null;
  /** Declared estimated print time in minutes, null when absent. */
  declaredPrintTimeMinutes: number | null;
  /** Filament used in grams, null when absent. */
  filamentGrams: number | null;
  /** Nozzle target temperature from the first M104/M109, null when absent. */
  nozzleTempC: number | null;
  /** Bed target temperature from the first M140/M190, null when absent. */
  bedTempC: number | null;
  /** Flavor guess derived from markers, e.g. `prusaslicer`, `bambu`, `orca`, `unknown`. */
  flavor: GcodeFlavor;
}

/** Which slicer appears to have emitted this file. */
export type GcodeFlavor = 'prusaslicer' | 'bambu' | 'orca' | 'cura' | 'unknown';

/** Aggregate motion statistics gathered during parsing. */
export interface GcodeStats {
  /** Number of layer changes actually found. */
  layerCount: number;
  /** Highest layer Z in mm. */
  maxZMm: number;
  /** Total extrusion path length in mm (G1 segments carrying positive E). */
  extrusionLengthMm: number;
  /** Total travel path length in mm (moves without extrusion). */
  travelLengthMm: number;
  /** Total filament consumed in mm. */
  filamentUsedMm: number;
  /** Move segments counted (both travel and extrusion). */
  moveCount: number;
}

/** Full parse result. */
export interface ParsedGcode {
  lines: GcodeLine[];
  layers: GcodeLayer[];
  metadata: GcodeMetadata;
  stats: GcodeStats;
  /** True when the source used G91 somewhere; repositioning may be unsafe. */
  hasRelativeMoves: boolean;
}

/** A point in (layer, line) space used to resume a print. */
export interface ResumePoint {
  /** Layer to resume at, 0-based. */
  layerIndex: number;
  /**
   * Optional line offset within the layer, counting from the layer's start line.
   * Defaults to 0 (resume at the first move of the layer).
   */
  lineOffset?: number;
}

/** Options controlling the restart preamble generated for a resumed print. */
export interface SpliceOptions {
  /**
   * Purge (prime) extrusion length in mm. A real restart needs the nozzle to
   * reach steady flow before touching the part; skipping this leaves the first
   * centimetres of the resumed layer under-extruded. Defaults to 30 mm.
   */
  purgeLengthMm?: number;
  /**
   * Where to purge, in model coordinates. When omitted a position is derived
   * from the layer's XY extent, pushed outside the part.
   */
  purgeAt?: { x: number; y: number };
  /** Safety gap between the purge line and the part envelope, in mm. Defaults to 10. */
  purgeClearanceMm?: number;
  /**
   * Retract before travel to the resume point. Defaults to 2 mm; set 0 to skip.
   */
  retractMm?: number;
  /** Emit M109/M190 (wait) instead of M104/M140 (set only). Defaults to true. */
  waitForTemperature?: boolean;
  /** Extra header comment stamped on the output. */
  note?: string;
}

/** Result of a splice operation. */
export interface SpliceResult {
  /** The resume-from gcode, ready to send to the printer. */
  gcode: string;
  /** Layer the print resumes at. */
  layerIndex: number;
  /** Z the nozzle is positioned at before resuming. */
  resumeZMm: number;
  /** Where the purge extrusion happens. */
  purgeAt: { x: number; y: number };
  /** Number of source lines carried into the output (resume body only). */
  bodyLineCount: number;
  /** Human-readable warnings, e.g. relative-move sources that cannot be safely resumed. */
  warnings: string[];
}

/** XY transform applied to a G-code file, centred on an origin. */
export interface GcodeTransformOptions {
  /** Scale factor applied to X. 1 = unchanged. */
  scaleX: number;
  /** Scale factor applied to Y. 1 = unchanged. */
  scaleY: number;
  /** Scale origin X in mm. Scaling happens around this point. Defaults to 0. */
  originX?: number;
  /** Scale origin Y in mm. Defaults to 0. */
  originY?: number;
  /** Uniform Z offset in mm added to every Z value. Defaults to 0. */
  zOffsetMm?: number;
  /** Uniform XY translation applied after scaling, in mm. */
  translateXMm?: number;
  translateYMm?: number;
}

/** Result of transforming a G-code file. */
export interface GcodeTransformResult {
  gcode: string;
  /** Lines whose coordinates actually changed. */
  changedLines: number;
  /** Origin the transform was actually applied around. */
  originUsed: { x: number; y: number };
  /** Warnings, e.g. arcs (G2/G3) that were rewritten conservatively. */
  warnings: string[];
}

/** Per-layer Z statistics. */
export interface LayerZStat {
  index: number;
  zMm: number;
  heightMm: number;
  /** True when this layer's height deviates sharply from the median. */
  anomalous: boolean;
}

/** Z axis analysis result. */
export interface ZAnalysis {
  layers: LayerZStat[];
  layerCount: number;
  /** Median layer height in mm, 0 when fewer than two layers. */
  medianHeightMm: number;
  /** Minimum layer height in mm. */
  minHeightMm: number;
  /** Maximum layer height in mm. */
  maxHeightMm: number;
  /** Total printed height in mm. */
  totalHeightMm: number;
  /** Layers whose height deviates from the median by more than the tolerance. */
  anomalyCount: number;
  /** True when any layer sits at a Z lower than its predecessor. */
  nonMonotonicZ: boolean;
  /** Plain-language findings, empty when nothing looks wrong. */
  findings: string[];
}

/** Print time estimation result. */
export interface TimeEstimate {
  /** Total estimated time in seconds. */
  seconds: number;
  /** Time spent extruding, in seconds. */
  extrusionSeconds: number;
  /** Time spent travelling, in seconds. */
  travelSeconds: number;
  /** Time attributed to moves that carried no F value and inherited the last feedrate. */
  inheritedFeedrateMoves: number;
  /** Moves skipped because no feedrate was ever established. */
  unestimatedMoves: number;
  /** Slicer's own declared estimate in seconds, null when absent. */
  declaredSeconds: number | null;
  /** Ratio of computed to declared time, null when the slicer gave no estimate. */
  ratioToDeclared: number | null;
  /** Model used: `feedrate` sums distance/feed; `accel` adds a trapezoidal ramp. */
  model: 'feedrate' | 'accel';
}

/** Options for time estimation. */
export interface TimeEstimateOptions {
  /** Use a trapezoidal acceleration model. Defaults to false (plain feedrate). */
  useAcceleration?: boolean;
  /** Acceleration in mm/s^2 used when `useAcceleration` is on. Defaults to 1000. */
  accelerationMmS2?: number;
  /** Junction speed in mm/s assumed at direction changes. Defaults to 0. */
  junctionSpeedMmS?: number;
}
