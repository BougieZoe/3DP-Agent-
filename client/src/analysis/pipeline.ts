import { moduleResult, PRINTER_PROFILES, type UnifiedAnalysis, type AnalysisModuleResult, type Confidence, type ConfidenceModuleKey, type TopologyResult, type ValidationResult, type MetricsResult, type BedFitResult, type SupportResult, type PrintTimeResult, type SlicerBackedMetrics, type ModuleError } from './types';
import { CONTENT, translate, type ContentLang } from '@shared/i18n/content';
import { analyzeTopology } from './topology';
import { validateMesh } from './validation';
import { computeMetrics } from './metrics';
import { analyzeScaleGuard, type ScaleGuardResult } from './scaleGuard';
import { computeResinMetrics, type ResinResult } from './resin';
import { computeFgfMetrics, type FgfResult } from './fgf';
import { computePbfMetrics, type PbfResult, type PbfKind } from './pbf';
import { computeConcreteMetrics, type ConcreteResult } from './concrete';
import { computeEcoMetrics, type EcoResult } from './eco';
import { computeLoopMetrics, type LoopResult } from './loop';
import { computeThermalMetrics, type ThermalFieldResult } from './thermal';
import { computeMetalAnalysis, type MetalAnalysisResult } from './metalAnalysis';
import { computeMultiMaterialAnalysis, type MultiMaterialAnalysisResult } from './multiMaterial';
import { computeAISuggestions, type AISuggestionResult } from './aiSuggestions';
import { checkBedFit } from './bedFit';
import { estimateSupportVolume } from './support';
import { estimatePrintTime } from './printTime';
import { buildGeometryGraph } from './geometryGraph';
import { getThresholds, type ThresholdsOverride } from './thresholds';
import { mergeThresholdOverrides, selectTopologyProfile } from './topologyProfiles';
import { applyPrintSettingsToThresholds } from './printSettingsThresholds';
import { analyzeQuadFlow } from './quadFlow';
import { type GeometryModel } from './geometryModel';
import type { PrinterProfileId } from './types';
import type { Material } from '@shared/domain/material';
import type { PrintSettings } from '@shared/domain/printSettings';

export interface PipelineOptions {
  printerId?: PrinterProfileId;
  layerHeightMm?: number;
  fileName?: string;
  material?: Material;
  /** Print technology family — selects the per-family metrics module. */
  materialFamily?: 'fdm' | 'sla' | 'fgf' | 'sls' | 'slm' | 'mjf' | 'concrete' | 'eco';
  /** UI language — module explanations/reasons are localized. */
  language?: ContentLang;
  /**
   * Threshold overrides (deep-merged over DEFAULT_ANALYSIS_THRESHOLDS).
   * Intended for tests and calibration runs; production callers omit it.
   */
  thresholds?: ThresholdsOverride;
  /**
   * The user's actual print parameters (nozzle/line width/layer height/infill).
   *
   * The only thing the pipeline takes from it today is `lineWidthMm`: it moves
   * the thin-wall threshold to `2 × lineWidthMm`. Omitted or null keeps the
   * shipped flat 0.8 mm, so every existing caller and snapshot is unchanged.
   */
  printSettings?: PrintSettings | null;
  /**
   * Where the geometry came from (a filename or an explicit label). Only a hint:
   * the geometry itself outranks it when the two disagree.
   */
  topologyProvenance?: string;
  /**
   * When true, each module (and the wall-thickness sub-modules) records its
   * own wall-clock duration in the result's `profiling` map. This is the
   * instrumentation the telemetry/BVH decision relies on.
   */
  enableProfiling?: boolean;
  /**
   * Ground-truth metrics parsed from a real slicer run (server /api/slice).
   * When present, the printTime module uses the slicer's print time / filament /
   * layer count instead of the volumetric estimate. Absent on the cloud tier
   * without a slicer binary — the estimate path stays honest (source: 'estimate').
   */
  slicer?: SlicerBackedMetrics;
  /** Secondary material for dual-color printing */
  secondaryMaterial?: Material;
  /** Whether to use continuous fiber reinforcement */
  fiberReinforced?: boolean;
  /** Fiber type for composite materials */
  fiberType?: 'carbon' | 'glass' | 'aramid' | 'basalt';
  /**
   * ML model availability flags. When absent the pipeline skips the ML
   * analysis module entirely. Callers that load ONNX models (lib/models/)
   * should pass the current state here so the pipeline doesn't reach into
   * lib/ — preserving the analysis-layer boundary.
   */
  mlModelsLoaded?: { wallThickness: boolean; overhang: boolean; printTime: boolean };
}

export function runAnalysisPipeline(
  model: GeometryModel,
  options: PipelineOptions = {},
): UnifiedAnalysis {
  const now = new Date().toISOString();
  const fileName = options.fileName ?? 'unknown.stl';
  const mat = options.material;
  const lang = options.language ?? 'en';
  // Resolve the profile before anything is judged. Thresholds flow out of it,
  // so selecting the profile afterwards would mean judging first and
  // justifying later — the report would describe a decision it did not make.
  const topologyProfile = selectTopologyProfile(
    model,
    options.topologyProvenance ?? fileName,
  );
  // Print settings are applied once, here, so every module that reads
  // `thresholds.wallThickness.thinWallMm` (validation, metrics, report copy)
  // sees the same number. Without the user's line width the table is returned
  // untouched, keeping the shipped 0.8 mm behaviour and all existing snapshots.
  const thresholds = applyPrintSettingsToThresholds(
    getThresholds(
      mergeThresholdOverrides(topologyProfile.profile.thresholds, options.thresholds),
    ),
    options.printSettings,
  );

  const profiling = options.enableProfiling ? ({} as Record<string, number>) : undefined;
  const time = <T>(key: string, fn: () => T): T => {
    if (!profiling) return fn();
    const start = performance.now();
    const result = fn();
    profiling[key] = performance.now() - start;
    return result;
  };

  const graph = time('buildGeometryGraph', () => buildGeometryGraph(model));

  const emptyTopology: TopologyResult = { triangleCount: 0, vertexCount: 0, edgeCount: 0, manifoldEdgeCount: 0, boundaryEdgeCount: 0, nonManifoldEdgeCount: 0, shellCount: 0, isManifold: false, problemEdges: [] };
  const emptyValidation: ValidationResult = { isWatertight: false, holeCount: 0, boundaryEdgeCount: 0, flippedNormalFaceCount: 0, totalFaceCount: 0, flippedNormalRatio: 0, normalOrientation: 'unknown', degenerateFaceCount: 0 };
  const emptyMetrics: MetricsResult = { meshVolumeMm3: 0, volumeReliable: false, surfaceAreaMm2: 0, boundingBoxVolumeMm3: 0, boundingBoxDimensionsMm: { x: 0, y: 0, z: 0 }, minWallThicknessMm: null, avgWallThicknessMm: null, p1WallThicknessMm: null, p5WallThicknessMm: null, p10WallThicknessMm: null, medianWallThicknessMm: null, thinWallCount: 0, thinWallPercentage: 0, thinWallRatio: 0, averageConfidence: 0, wallThicknessSamples: [], overhang: { faceCount: 0, totalFaceCount: 0, ratio: 0, severity: 'none', breakdownByAngleDeg: [], overhangAreaMm2: 0, totalAreaMm2: 0 } };

  // Modules that threw. Collected rather than only logged so the UI can say
  // "this number is a placeholder" instead of rendering a confident zero.
  const errors: ModuleError[] = [];
  const errorMessage = (error: unknown) => error instanceof Error
    ? error.message
    : translate(CONTENT, 'analysis.unknownError', lang);

  const failResult = <T>(moduleName: string, error: unknown, defaultValue: T): AnalysisModuleResult<T> => {
    const message = errorMessage(error);
    errors.push({ module: moduleName, message, placeholder: true });
    return moduleResult(
      moduleName,
      0.0 as Confidence,
      0,
      defaultValue,
      translate(CONTENT, 'analysis.failed', lang, { message }),
    );
  };

  /** A module whose absence is tolerable (optional slots) — still recorded. */
  const skippedByError = (moduleName: string, error: unknown) => {
    errors.push({ module: moduleName, message: errorMessage(error), placeholder: false });
    return null;
  };

  const topology = time('topology', () => {
    try { return analyzeTopology(model, fileName, graph, lang); }
    catch (e) { return failResult('topology', e, emptyTopology); }
  });

  const validation = time('validation', () => {
    try { return validateMesh(model, graph, lang, thresholds); }
    catch (e) { return failResult('validation', e, emptyValidation); }
  });

  // Quad edge-flow quality, measured only when the resolved profile declares
  // quad flow as the governing criterion. Running the reconstruction on a mesh
  // the profile already classified as triangle-based would spend a full edge
  // traversal to answer a question that is already settled.
  //
  // Failure here is tolerable: flow quality is a diagnostic, not a verdict, so
  // it degrades to null (recorded in `errors`) rather than inventing a number.
  const quadFlow = topologyProfile.profile.rules.criteria === 'quad-flow'
    ? time('quadFlow', () => {
        try { return analyzeQuadFlow(graph); }
        catch (e) { return skippedByError('quadFlow', e); }
      })
    : null;

  const metrics = time('metrics', () => {
    try { return computeMetrics(model, graph, mat?.overhangThreshold, profiling, lang, thresholds); }
    catch (e) { return failResult('metrics', e, emptyMetrics); }
  });

  // Scale / unit sentinel — ported from the Python engine's `_scale_guard`.
  // Read-only health check: flags an inch/cm export read as millimetres and
  // oversized parts without ever rescaling. Computed right after metrics so a
  // mis-scaled model is called out, never silently accepted.
  const scaleGuard = time('scaleGuard', () => {
    try {
      const dims = metrics.result.boundingBoxDimensionsMm;
      if (!(dims.x > 0 || dims.y > 0 || dims.z > 0)) return null;
      return analyzeScaleGuard(model, [dims.x, dims.y, dims.z]) as AnalysisModuleResult<ScaleGuardResult>;
    } catch (e) { return skippedByError('scaleGuard', e); }
  });

  const bedFit = time('bedFit', () => {
    try {
      if (topology.result.triangleCount === 0) return null;
      return checkBedFit(model, options.printerId ?? 'bambu_x1c', graph, lang);
    } catch (e) { return skippedByError('bedFit', e); }
  });

  const support = time('support', () => {
    try {
      if (metrics.result.meshVolumeMm3 <= 0) return null;
      return estimateSupportVolume(model, graph, mat?.overhangThreshold, mat ? mat.densityGPerCm3 / 1000 : undefined, lang, thresholds);
    } catch (e) { return skippedByError('support', e); }
  });

  const printTime = time('printTime', () => {
    try {
      if (metrics.result.meshVolumeMm3 <= 0) return null;
      return estimatePrintTime(metrics.result, options.printerId ?? 'bambu_x1c', options.layerHeightMm ?? options.printSettings?.layerHeightMm.value ?? 0.2, mat?.densityGPerCm3, mat?.pricePerKgUsd, lang, thresholds, options.slicer);
    } catch (e) { return skippedByError('printTime', e); }
  });

  // Resin-specific module — only computed when the caller selects the resin family.
  const EMPTY_RESIN: ResinResult = { shellCount: 0, enclosedCavity: false, islandCount: 0, suctionRisk: 0, cureRisk: 0, orientation: 'default', footprintAreaMm2: 0 };
  const resin = time('resin', () => {
    try {
      if (options.materialFamily !== 'sla') return null;
      return moduleResult('sla', 1.0 as Confidence, 0, computeResinMetrics(model, graph), 'SLA/DLP resin printability metrics (suction, islands, drain holes).');
    } catch (e) {
      return options.materialFamily === 'sla' ? failResult('sla', e, EMPTY_RESIN) : null;
    }
  });

  // FGF (large-format pellet) module — only when the FGF family is selected.
  const EMPTY_FGF: FgfResult = { partScale: 'small', maxDimMm: 0, partHeightMm: 0, footprintAreaMm2: 0, warpageRisk: 0, delaminationRisk: 0, slenderness: 0, orientation: 'upright' };
  const fgf = time('fgf', () => {
    try {
      if (options.materialFamily !== 'fgf') return null;
      return moduleResult('fgf', 1.0 as Confidence, 0, computeFgfMetrics(model), 'FGF large-format printability metrics (geometric proxies).');
    } catch (e) {
      return options.materialFamily === 'fgf' ? failResult('fgf', e, EMPTY_FGF) : null;
    }
  });

  // Powder Bed Fusion module (SLS / SLM / MJF) — geometric proxies, not FEA.
  const PBF_FAMILIES: PbfKind[] = ['sls', 'slm', 'mjf'];
  const EMPTY_PBF: PbfResult = { kind: 'sls', shellCount: 1, powderTrap: false, largestFlatPlateMm2: 0, flatPlateRatio: 0, overhangRatio: 0, overhangAreaMm2: 0, distortionRisk: 0, selfSupporting: true, footprintAreaMm2: 0, orientation: 'upright' };
  const pbf = time('pbf', () => {
    try {
      const fam = options.materialFamily;
      if (!fam || !PBF_FAMILIES.includes(fam as PbfKind)) return null;
      return moduleResult('pbf', 1.0 as Confidence, 0, computePbfMetrics(model, fam as PbfKind, graph), 'Powder Bed Fusion printability metrics (geometric proxies — not thermal simulation).');
    } catch (e) {
      return PBF_FAMILIES.includes(options.materialFamily as PbfKind) ? failResult('pbf', e, EMPTY_PBF) : null;
    }
  });

  // Concrete (construction-scale) module — geometric proxies, not structural simulation.
  const EMPTY_CONCRETE: ConcreteResult = { featureResolutionRisk: 0, overhangSagRisk: 0, crackRisk: 0, printTimeHours: 0, concerns: [] };
  const concrete = time('concrete', () => {
    try {
      if (options.materialFamily !== 'concrete') return null;
      const m = metrics.result;
      // Crack/print-time proxies below are volume-derived: refuse on an open shell.
      if (!m.volumeReliable) return null;
      return moduleResult('concrete', 1.0 as Confidence, 0, computeConcreteMetrics({
        minWallThicknessMm: m.minWallThicknessMm,
        overhangRatio: m.overhang?.ratio ?? 0,
        surfaceAreaMm2: m.surfaceAreaMm2,
        volumeMm3: m.meshVolumeMm3,
      }), 'Concrete construction-scale printability (geometric proxies — not structural engineering).');
    } catch (e) {
      return options.materialFamily === 'concrete' ? failResult('concrete', e, EMPTY_CONCRETE) : null;
    }
  });

  // LOOP circularity — prevent (first-time-right), reuse (waste fate),
  // end (geometry-adjusted EOL). Rule-based on metrics/support/printTime.
  const EMPTY_LOOP: LoopResult = {
    firstTime: { score: 0, expectedFailureCostUsd: 0, drivers: [] },
    waste: { partGrams: 0, supportGrams: 0, processLossGrams: 0, totalWasteGrams: 0, wasteRatio: 0, fate: 'landfill', fateReason: '', contaminated: false },
    eol: { monthsCompost: null, marineDegradable: false, geometryFactor: 1, basisNote: '' },
  };
  const loop = time('loop', () => {
    try {
      if (!mat || metrics.result.meshVolumeMm3 <= 0 || !metrics.result.volumeReliable) return null;
      const m = metrics.result;
      const pt = printTime?.result;
      return moduleResult('loop', 0.9 as Confidence, 0, computeLoopMetrics({
        meshVolumeMm3: m.meshVolumeMm3,
        surfaceAreaMm2: m.surfaceAreaMm2,
        minWallThicknessMm: m.minWallThicknessMm,
        thinWallRatio: m.thinWallRatio,
        overhangRatio: m.overhang.ratio,
        supportDifficulty: support?.result.difficulty ?? 'none',
        supportGrams: support?.result.estimatedSupportGrams ?? 0,
        materialCostUsd: pt?.materialCostUsd ?? 0,
        machineCostUsd: pt ? pt.totalCostUsd - pt.materialCostUsd : 0,
        material: mat,
        technology: options.materialFamily ?? mat.technology,
        contaminated: !!options.secondaryMaterial || !!options.fiberReinforced,
        language: lang,
      }), 'Circularity: first-time-right score, support-stream fate, geometry-adjusted end-of-life.');
    } catch (e) {
      return failResult('loop', e, EMPTY_LOOP);
    }
  });

  // Eco-material advisory — material knowledge + thin-wall geometry.
  const EMPTY_ECO: EcoResult = { moistureRisk: 0, degradationRisk: 0, brittlenessRisk: 0, concerns: [] };
  const eco = time('eco', () => {
    try {
      if (options.materialFamily !== 'eco') return null;
      return moduleResult('eco', 1.0 as Confidence, 0, computeEcoMetrics({
        moistureRisk: mat?.moistureRisk ?? 0.3,
        degradationRisk: mat?.degradationRisk ?? 0.3,
        brittlenessRisk: mat?.brittlenessRisk ?? 0.3,
        thinWallRatio: metrics.result.thinWallRatio,
      }), 'Eco-material advisory (material properties + thin-wall geometry).');
    } catch (e) {
      return options.materialFamily === 'eco' ? failResult('eco', e, EMPTY_ECO) : null;
    }
  });

  // Thermal field & warping analysis (S2) — heat transfer + warping prediction.
  // Runs when material has thermal properties (FDM default, SLS/SLM optional).
  const EMPTY_THERMAL: ThermalFieldResult = { layers: [], thermalRiskScore: 0, maxThermalGradientCPerMm: 0, warpingRiskScore: 0, warpingHotspots: [], recommendations: [] };
  const thermal = time('thermal', () => {
    try {
      if (!mat) return null;
      // Only run for technologies that have thermal properties
      const family = options.materialFamily ?? 'fdm';
      const hasThermalProps = mat.shrinkagePercent != null || mat.glassTransitionTempC != null;
      if (!hasThermalProps) return null;
      return moduleResult('thermal', 0.6 as Confidence, 0, computeThermalMetrics(model, {
        material: mat,
        materialFamily: family,
        layerHeightMm: options.layerHeightMm,
        layerCount: options.slicer?.layerCount,
        printTimeMinutes: options.slicer?.printTimeMinutes,
      }, graph), 'Thermal field and warping prediction (analytical model, not FEA).');
    } catch (e) {
      return failResult('thermal', e, EMPTY_THERMAL);
    }
  });

  // Metal printing analysis (SLM/DMLS) — thermal stress, residual stress, distortion
  const EMPTY_METAL: MetalAnalysisResult = {
    thermalStress: { maxThermalGradientCPerMm: 0, thermalStressRisk: 0, hotspots: [] },
    residualStress: { residualStressLevel: 0, crackingRisk: 0, delaminationRisk: 0, stressConcentrationFactor: 1 },
    distortion: { distortionRisk: 0, warpingDirection: 'none', magnitudeMm: 0, criticalZones: [] },
    support: { supportVolumeMm3: 0, supportCount: 0, supportDensity: 0, areas: [] },
    buildOrientation: { rotateX: 0, rotateY: 0, supportReduction: 0, distortionReduction: 0, reason: '' },
    overallRiskScore: 0,
    recommendations: [],
  };
  const metal = time('metal', () => {
    try {
      if (options.materialFamily !== 'slm') return null;
      if (!mat) return null;
      return computeMetalAnalysis(model, {
        material: mat,
        layerHeightMm: options.layerHeightMm,
      });
    } catch (e) {
      return options.materialFamily === 'slm' ? failResult('metal', e, EMPTY_METAL) : null;
    }
  });

  // Multi-material analysis (dual-color, composite)
  const EMPTY_MULTI_MATERIAL: MultiMaterialAnalysisResult = {
    dualColor: {
      feasible: false,
      feasibilityScore: 0,
      interfaces: [],
      totalInterfaceAreaMm2: 0,
      printTimeIncrease: 0,
      materialCostIncrease: 0,
      recommendations: [],
    },
    composite: {
      feasible: false,
      feasibilityScore: 0,
      compositeType: 'multi_layer',
      fiberMatrixInterface: {
        fiberType: 'none',
        matrixMaterial: '',
        adhesionEstimate: 0,
        thermalMismatchRisk: 0,
        moistureAbsorptionRisk: 0,
      },
      structuralConsiderations: [],
      recommendations: [],
    },
    overallFeasibility: 0,
    recommendations: [],
  };
  const multiMaterial = time('multiMaterial', () => {
    try {
      // Only run if secondary material is specified or fiber reinforcement is enabled
      if (!options.secondaryMaterial && !options.fiberReinforced) return null;
      if (!mat) return null;
      return computeMultiMaterialAnalysis(model, {
        primaryMaterial: mat,
        secondaryMaterial: options.secondaryMaterial,
        technology: options.materialFamily ?? 'fdm',
        layerHeightMm: options.layerHeightMm,
        fiberReinforced: options.fiberReinforced,
        fiberType: options.fiberType,
      });
    } catch (e) {
      return failResult('multiMaterial', e, EMPTY_MULTI_MATERIAL);
    }
  });

  // AI Suggestions (always runs - provides recommendations based on patterns)
  const EMPTY_AI_SUGGESTIONS: AISuggestionResult = {
    suggestions: [],
    patterns: [],
    similarGeometries: [],
    overallConfidence: 0,
    learningData: {
      geometryFeatures: [],
      materialProperties: {},
      analysisResults: {},
      timestamp: now,
    },
  };
  const aiSuggestions = time('aiSuggestions', () => {
    try {
      if (!mat) return null;
      return computeAISuggestions(model, {
        material: mat,
        printerId: options.printerId,
        enableLearning: true,
        maxSuggestions: 10,
        minConfidence: 0.5,
      });
    } catch (e) {
      return failResult('aiSuggestions', e, EMPTY_AI_SUGGESTIONS);
    }
  });

  // ML Analysis — reports which ML models are loaded and provides sync rule-based estimates
  interface MLAnalysisResult {
    wallThickness: { minWidth: number; maxWidth: number; avgWidth: number; thinVertices: number } | null;
    overhang: { maxAngle: number; overhangArea: number; faceCount: number } | null;
    printTime: { printTime: number; filamentLength: number; layerCount: number } | null;
    modelsLoaded: { wallThickness: boolean; overhang: boolean; printTime: boolean };
  }
  const EMPTY_ML: MLAnalysisResult = { wallThickness: null, overhang: null, printTime: null, modelsLoaded: { wallThickness: false, overhang: false, printTime: false } };
  const mlAnalysis = time('mlAnalysis', () => {
    try {
      const modelsLoaded = options.mlModelsLoaded ?? { wallThickness: false, overhang: false, printTime: false };

      // Only run if at least one model is loaded
      if (!modelsLoaded.wallThickness && !modelsLoaded.overhang && !modelsLoaded.printTime) {
        return null;
      }

      const result: MLAnalysisResult = { wallThickness: null, overhang: null, printTime: null, modelsLoaded };
      const positions = model.positions;
      const normals = model.normals;
      const faceIndices = model.indices;

      if (modelsLoaded.wallThickness && positions && normals) {
        // Quick rule-based estimate (sync)
        const vertexCount = positions.length / 3;
        let minWidth = Infinity, maxWidth = -Infinity, sum = 0, thinVertices = 0;
        for (let i = 0; i < vertexCount; i++) {
          const nz = Math.abs(normals[i * 3 + 2]);
          const t = 0.5 + nz * 2.0;
          if (t < minWidth) minWidth = t;
          if (t > maxWidth) maxWidth = t;
          sum += t;
          if (t < 0.8) thinVertices++;
        }
        result.wallThickness = {
          minWidth: minWidth === Infinity ? 0 : minWidth,
          maxWidth: maxWidth === -Infinity ? 0 : maxWidth,
          avgWidth: vertexCount > 0 ? sum / vertexCount : 0,
          thinVertices,
        };
      }

      if (modelsLoaded.overhang && positions && normals && faceIndices) {
        const faceCount = faceIndices.length / 3;
        let maxAng = 0, overhangArea = 0, overhangFaces = 0;
        for (let f = 0; f < faceCount; f++) {
          const i0 = faceIndices[f * 3] * 3;
          const i1 = faceIndices[f * 3 + 1] * 3;
          const i2 = faceIndices[f * 3 + 2] * 3;
          const nx = (normals[i0] + normals[i1] + normals[i2]) / 3;
          const ny = (normals[i0 + 1] + normals[i1 + 1] + normals[i2 + 1]) / 3;
          const nz = (normals[i0 + 2] + normals[i1 + 2] + normals[i2 + 2]) / 3;
          const angle = Math.acos(Math.min(1, Math.max(-1, nz))) * (180 / Math.PI);
          if (angle > maxAng) maxAng = angle;
          if (angle > 45) {
            overhangFaces++;
            const ax = positions[i1] - positions[i0];
            const ay = positions[i1 + 1] - positions[i0 + 1];
            const az = positions[i1 + 2] - positions[i0 + 2];
            const bx = positions[i2] - positions[i0];
            const by = positions[i2 + 1] - positions[i0 + 1];
            const bz = positions[i2 + 2] - positions[i0 + 2];
            overhangArea += Math.sqrt((ay * bz - az * by) ** 2 + (az * bx - ax * bz) ** 2 + (ax * by - ay * bx) ** 2) / 2;
          }
        }
        result.overhang = { maxAngle: maxAng, overhangArea, faceCount: overhangFaces };
      }

      if (modelsLoaded.printTime && positions) {
        const dims = metrics.result.boundingBoxDimensionsMm;
        const sizeZ = dims.z;
        const layerCount = Math.ceil(sizeZ / (options.layerHeightMm ?? 0.2));
        const boundingVol = dims.x * dims.y * sizeZ;
        const filamentVol = boundingVol * 0.3 * 0.2;
        const filamentLength = filamentVol / (Math.PI * 0.2 * 0.2);
        const printTime = filamentLength / 60;
        result.printTime = { printTime, filamentLength, layerCount };
      }

      return moduleResult('ml', 0.7 as Confidence, 0, result, 'On-device ML inference status (models loaded: ' + Object.values(modelsLoaded).filter(Boolean).length + '/3).');
    } catch (e) {
      return failResult('ml', e, EMPTY_ML);
    }
  });

  // Same modules, same order, same values as before: the aggregate is still
  // `min(confidences)`. The pairing with the module key exists so the verdict
  // bar can name the weakest reading; it is attribution only and never changes
  // which value wins.
  const confidenceModules: Array<{ key: ConfidenceModuleKey; confidence: Confidence }> = [];
  const collectConfidence = (
    key: ConfidenceModuleKey,
    module: { confidence: Confidence } | null,
  ): void => {
    if (module) confidenceModules.push({ key, confidence: module.confidence });
  };
  collectConfidence('topology', topology);
  collectConfidence('validation', validation);
  collectConfidence('metrics', metrics);
  collectConfidence('scaleGuard', scaleGuard);
  collectConfidence('bedFit', bedFit);
  collectConfidence('support', support);
  collectConfidence('printTime', printTime);
  collectConfidence('resin', resin);
  collectConfidence('fgf', fgf);
  collectConfidence('pbf', pbf);
  collectConfidence('concrete', concrete);
  collectConfidence('eco', eco);
  collectConfidence('loop', loop);
  collectConfidence('thermal', thermal);
  collectConfidence('metal', metal);
  collectConfidence('multiMaterial', multiMaterial);
  collectConfidence('aiSuggestions', aiSuggestions);
  collectConfidence('mlAnalysis', mlAnalysis);

  const overallConfidence = confidenceModules.length > 0
    ? Math.min(...confidenceModules.map(m => m.confidence)) as Confidence
    : 0.0 as Confidence;
  const weakestConfidenceModule = confidenceModules.length > 0
    ? confidenceModules.reduce((weakest, m) => (m.confidence < weakest.confidence ? m : weakest)).key
    : undefined;

  return {
    topology,
    validation,
    metrics,
    scaleGuard,
    bedFit,
    support,
    printTime,
    resin,
    fgf,
    pbf,
    concrete,
    eco,
    loop,
    thermal,
    metal,
    multiMaterial,
    aiSuggestions,
    mlAnalysis,
    timestamp: now,
    modelFileName: fileName,
    overallConfidence,
    ...(weakestConfidenceModule ? { weakestConfidenceModule } : {}),
    topologyProfile,
    quadFlow,
    ...(errors.length > 0 ? { errors } : {}),
    profiling,
    // The thresholds this run actually judged against (profile overrides plus
    // the user's print settings). UI copy must read this instead of re-deriving
    // the shipped defaults, otherwise a 0.8 mm line width gets reported as
    // "judged against 0.8 mm" while the verdict used 1.6 mm.
    effectiveThresholds: thresholds,
  };
}
