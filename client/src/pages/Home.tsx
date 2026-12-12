import { useMaterial, type MaterialName } from "@/contexts/MaterialContext";
import { MATERIALS, defaultMaterialKeyFor, type Material } from "@shared/domain/material";
import { lazy, Suspense, useRef, useState, useEffect, useMemo, useCallback } from 'react';
import { Canvas, useFrame, useThree } from '@react-three/fiber';
import { OrbitControls, PerspectiveCamera, Grid } from '@react-three/drei';
import * as THREE from 'three';
import { STLUploadHandler, UploadedModel } from '@/components/STLUploadHandler';
import { LanguageSelect } from '@/components/LanguageSelect';
import { PRINT_TECHNOLOGIES, PRINT_TECH_BY_ID, type PrintTechnology } from '@/lib/technologies';
import { useOrders } from '@/hooks/useOrders';
// Hooks available for future refactoring:
// import { useOverlays } from '@/hooks/useOverlays';
// import { useModelManagement } from '@/hooks/useModelManagement';
// import { useAnalysis } from '@/hooks/useAnalysis';
// import { useCausality } from '@/hooks/useCausality';

// Heavy alternate modes / tab panels — dynamic imports keep the initial
// bundle lean on mobile. Each wraps a named export into a default for React.lazy.
const CADWorkspace = lazy(() => import('@/components/CADWorkspace').then(m => ({ default: m.CADWorkspace })));
const MeshStudio = lazy(() => import('@/components/MeshStudio').then(m => ({ default: m.MeshStudio })));
const ChatPanel = lazy(() => import('@/components/ChatPanel').then(m => ({ default: m.ChatPanel })));
import { ChatDock } from '@/components/ChatDock';
import { AccountModal } from '@/components/AccountModal';
import { PrivacyModal } from '@/components/PrivacyModal';
import { InstallButton } from '@/components/InstallButton';
import { APIKeyModal } from '@/components/APIKeyModal';
import { useAuth } from '@/contexts/AuthContext';
import { readPref, writePref } from '@/lib/prefs';
import { MODEL_MATERIALS } from '@/lib/visualLanguage';
import { appendVersion, clearVersions, diffSnapshots, loadVersions, snapshotFromAnalysis, type ModelVersion, type VersionAction } from '@/lib/modelVersions';
import { VersionHistoryPanel } from '@/components/VersionHistoryPanel';
import { generateVersionDiffPDF } from '@/components/ReportGenerator';
import { listProjects, loadProject, deleteProject, type StoredProjectMeta } from '@/lib/projectStore';
import { autoThicken, thickenDeltaMm, isThickenImprovement } from '@/lib/autoThicken';
import { useIsMobile } from '@/hooks/useMobile';
import { generateQuickReport, ModelData } from '@/lib/ruleEngine';
import { deriveOhStatus, deriveWtStatus } from '@/analysis/metrics';
import { unifiedToModelData } from '@/lib/unifiedToModelData';
import { fromThreeBufferGeometry, assessContext, liquidCoolingFromUnified, productionFromUnified, type ObjectContext } from '@/analysis';
import { analyzeWithTelemetry } from '@/lib/analysisProfiling';
import { normalizeModelGeometry, fitCameraToGeometry } from '@/lib/modelNormalization';
import { autoOrientGeometry } from '@/lib/autoOrient';
import { createMeshFromGeometry } from '@/lib/stlLoader';
import {
  runTieredRepair,
  type RepairOutcome,
  type RepairProgressEvent,
  type RepairProgressMethod,
} from '@/lib/repairFlow';
import { rankRepairOptions, type RepairOption } from '@/lib/repairRecommendation';
import { useDwellingRepairProgress } from '@/lib/repairProgressDwell';
import { resolvePolicyIdentity, type RepairPolicyIdentity } from '@/lib/repairDiff';
import { RepairConfirmDialog } from '@/components/RepairConfirmDialog';
import { RepairDiffTable } from '@/components/RepairDiffTable';
import { RepairProgressPanel } from '@/components/RepairProgressPanel';
import type { RepairMethod } from '@/lib/meshRepair';
import { verifyThickenRepair, type RepairVerification } from '@/lib/repairVerification';
import { describeRepairVerification } from '@/lib/repairVerificationText';
import { saveAnalysisRun } from '@/lib/analysisRuns';
import { geometryToStl } from '@/lib/meshOps';
import { parseSTL } from '@/lib/stlParser';
import { weldGeometry } from '@/lib/weldGeometry';
import { thickenMesh, ThickenRejected } from '@/lib/meshThickenClient';
import { geometryToThreeMf } from '@/lib/threeMf';
import { LENGTH_UNIT_TO_MM, type LengthUnit } from '@shared/domain/geometry';
import { CONTENT, translate, SUPPORTED_LANGUAGES, LANGUAGE_NAMES } from '@shared/i18n/content';
import { getActiveProvider, hasAnyKey } from '@/lib/apiKeys';
import { isWallConfidenceTrusted } from '@/lib/lowConfidence';
import { Language, getTranslation } from '@/lib/i18n';
import { useAgentRunSlots } from '@/hooks/useAgentRunSlots';
import { PrintSettingsPanel } from '@/components/PrintSettingsPanel';
import {
  EMPTY_PRINT_SETTINGS_DRAFT,
  composePrintSettings,
  readPrintSettingsDraft,
  readPrintSettingsOrigins,
  writePrintSettingsDraft,
  type PrintSettingField,
  type PrintSettingsDraft,
} from '@/lib/printSettingsPrefs';
import { applyPrintSettingsToThresholds } from '@/analysis/printSettingsThresholds';
import { getThresholds } from '@/analysis/thresholds';

/** Date locale per UI language so the recent-projects card follows the language selector. */
const DATE_LOCALES: Record<Language, string> = {
  en: 'en-GB',
  ja: 'ja-JP',
  zh: 'zh-CN',
  ko: 'ko-KR',
  de: 'de-DE',
  es: 'es-ES',
  fr: 'fr-FR',
  it: 'it-IT',
  sv: 'sv-SE',
};
import { AI_PROVIDER_METADATA } from '@shared/domain/providers';
import type { AgentId } from '@shared/domain/agent';
import { deriveSupportStatus } from '@/analysis/metrics';
import { ScanlineSweep } from '@/components/decorative/ScanlineSweep';
import { FeaturesSection } from '@/pages/home/FeaturesSection';
import { AgentOfficeEntry } from '@/components/factory/AgentOfficeEntry';
import type { FeatureDestination } from '@/pages/home/featuresNavigation';
import { toast } from 'sonner';
import { PrintPlaybackProvider, PlaybackUpdater } from '@/components/playback/PrintPlaybackContext';
import { ManufacturingRecommendationPanel } from '@/components/ManufacturingRecommendationPanel';
import { ManufacturerExport } from '@/components/ManufacturerExport';
import { PrintOutcomeCard } from '@/components/PrintOutcomeCard';
import { ExportOutcomePrompt } from '@/components/ExportOutcomePrompt';
import { GlassCard } from '@/components/GlassCard';
import { AnalysisVerdictBar, deriveVerdict, type VerdictMetric, type VerdictAction } from '@/components/AnalysisVerdictBar';
import { recommendManufacturing, type ManufacturingGoal, type ProcessRecommendation } from '@/lib/manufacturingRecommendation';
import { MaterialRecommendationPanel } from '@/components/MaterialRecommendationPanel';
import { recommendMaterials, type RecommendationResult } from '@/analysis/materialRecommendation';

// Lazy-loaded 3D visualization components (code splitting)
const OverhangHeatmapDesktop = lazy(() => import('@/components/3D/AdvancedHeatmap').then(m => ({ default: m.AdvancedHeatmap })));
const OverhangHeatmapMobile = lazy(() => import('@/components/3D/OverhangHeatmap').then(m => ({ default: m.OverhangHeatmap })));
const SupportGhosts = lazy(() => import('@/components/3D/SupportGhosts').then(m => ({ default: m.SupportGhosts })));
const RiskAnimation = lazy(() => import('@/components/3D/RiskAnimation').then(m => ({ default: m.RiskAnimation })));
const VisualizationToolbar = lazy(() => import('@/components/3D/VisualizationToolbar').then(m => ({ default: m.VisualizationToolbar })));
// Only renders once a model exists — keeping it static dragged recharts (~470KB)
// and its d3/lodash tree into first paint.
const WallThicknessHistogram = lazy(() => import('@/components/WallThicknessHistogram').then(m => ({ default: m.WallThicknessHistogram })));
const OptimizeButton = lazy(() => import('@/components/3D/OptimizeButton').then(m => ({ default: m.OptimizeButton })));
const OrientationPreviewPanel = lazy(() => import('@/components/OrientationPreviewPanel').then(m => ({ default: m.OrientationPreviewPanel })));
const PrintPathPreview = lazy(() => import('@/components/3D/PrintPathPreview').then(m => ({ default: m.PrintPathPreview })));
const LayerReveal = lazy(() => import('@/components/3D/LayerReveal').then(m => ({ default: m.LayerReveal })));
const FailureEmergence = lazy(() => import('@/components/3D/FailureEmergence').then(m => ({ default: m.FailureEmergence })));
const ThermalField = lazy(() => import('@/components/3D/ThermalField').then(m => ({ default: m.ThermalField })));
const WallThicknessHeatmapDesktop = lazy(() => import('@/components/3D/AdvancedWallThickness').then(m => ({ default: m.AdvancedWallThickness })));
const CausalityHighlight = lazy(() => import('@/components/3D/CausalityHighlight').then(m => ({ default: m.CausalityHighlight })));
const CognitiveScan = lazy(() => import('@/components/3D/CognitiveScan').then(m => ({ default: m.CognitiveScan })));
const CausalityTimeline = lazy(() => import('@/components/causality/CausalityTimeline').then(m => ({ default: m.CausalityTimeline })));
const CausalityMinimal = lazy(() => import('@/components/causality/CausalityMinimal').then(m => ({ default: m.CausalityMinimal })));
const CausalityUnified = lazy(() => import('@/components/causality/CausalityUnified').then(m => ({ default: m.CausalityUnified })));
const AttentionPulse = lazy(() => import('@/components/3D/AttentionPulse').then(m => ({ default: m.AttentionPulse })));
const WebGPUOverlay = lazy(() => import('@/components/3D/WebGPUOverlay').then(m => ({ default: m.WebGPUOverlay })));

// Lazy-loaded tab panels and features
const ReportGenerator = lazy(() => import('@/components/ReportGenerator').then(m => ({ default: m.ReportGenerator })));
const ExpertReviewPanel = lazy(() => import('@/components/ExpertReviewPanel').then(m => ({ default: m.ExpertReviewPanel })));
const BatchReport = lazy(() => import('@/components/BatchReport').then(m => ({ default: m.BatchReport })));
const ProductionCard = lazy(() => import('@/components/ProductionCard').then(m => ({ default: m.ProductionCard })));
const CostCard = lazy(() => import('@/components/CostCard').then(m => ({ default: m.CostCard })));
const PostProcessingCard = lazy(() => import('@/components/PostProcessingCard').then(m => ({ default: m.PostProcessingCard })));
const SustainabilityCard = lazy(() => import('@/components/SustainabilityCard').then(m => ({ default: m.SustainabilityCard })));
const LoopTab = lazy(() => import('@/components/LoopTab').then(m => ({ default: m.LoopTab })));
const OrderCard = lazy(() => import('@/components/OrderCard').then(m => ({ default: m.OrderCard })));
const OrderForm = lazy(() => import('@/components/OrderForm').then(m => ({ default: m.OrderForm })));
const OrderListView = lazy(() => import('@/components/OrderListView').then(m => ({ default: m.OrderListView })));
const PriceListManager = lazy(() => import('@/components/PriceListManager').then(m => ({ default: m.PriceListManager })));
const DiagnosisPanel = lazy(() => import('@/components/DiagnosisPanel').then(m => ({ default: m.DiagnosisPanel })));
const DiagnosisModal = lazy(() => import('@/components/DiagnosisModal').then(m => ({ default: m.DiagnosisModal })));
const PrintDashboard = lazy(() => import('@/components/PrintDashboard').then(m => ({ default: m.PrintDashboard })));
const AgentExecutionGraph = lazy(() => import('@/components/AgentExecutionGraph').then(m => ({ default: m.AgentExecutionGraph })));
const ManufacturingTimeline = lazy(() => import('@/components/causality/ManufacturingTimeline').then(m => ({ default: m.ManufacturingTimeline })));
const YieldPanel = lazy(() => import('@/components/YieldPanel').then(m => ({ default: m.YieldPanel })));

// Lazy-loaded agents and causality engines
const loadAgents = () => import('@/agents');
const loadCausalityEngines = () => Promise.all([
  import('@/components/causality/causalityEngine'),
  import('@/components/causality/topologyPatternEngine'),
  import('@/components/causality/counterfactualEngine'),
]);

// Lazy-loaded causality panels
const CausalityPanel = lazy(() => import('@/components/causality/CausalityPanel').then(m => ({ default: m.CausalityPanel })));
const PatternMemoryPanel = lazy(() => import('@/components/causality/PatternMemoryPanel').then(m => ({ default: m.PatternMemoryPanel })));
const GeometrySuggestionPanel = lazy(() => import('@/components/causality/GeometrySuggestionPanel').then(m => ({ default: m.GeometrySuggestionPanel })));

export type { AgentRunSlot } from '@/hooks/useAgentRunSlots';

export interface OrientationAcceptDeps {
  commitModel: (model: UploadedModel) => void;
  setQuickReport: (report: string) => void;
  runAgentAnalysis: (model: UploadedModel) => Promise<unknown>;
  recomputeMaterialRecs: (geometry: THREE.BufferGeometry) => void;
  material: Material;
  language: Language;
}

// ACCEPT step of the orientation preview loop: commit the rotated model,
// regenerate the quick report and re-run the rule agents so the AGENTS tab
// matches the new pose. The caller passes a deterministic-only runner
// (`llm: false`) — ACCEPT is a pipeline step, not a user-requested AI pass.
export function handleOrientationAccept(updated: UploadedModel, deps: OrientationAcceptDeps): void {
  deps.commitModel(updated);
  const md = unifiedToModelData(updated.unifiedAnalysis, updated.fileName, deps.material.overhangThreshold);
  deps.setQuickReport(generateQuickReport(md, deps.language, deps.material));
  void deps.runAgentAnalysis(updated);
  deps.recomputeMaterialRecs(updated.geometry);
}

function downloadBlob(filename: string, blob: Blob) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

/**
 * Compact geometry facts for the photo-diagnosis model — so it can weigh
 * "the uploaded file already has N bodies by design" against a "broke apart"
 * narrative instead of reasoning from the photo in isolation.
 */
function buildDiagnosisGeometryContext(u: import('@/analysis').UnifiedAnalysis): string {
  const topo = u.topology?.result;
  const val = u.validation?.result;
  const m = u.metrics?.result;
  const dims = m?.boundingBoxDimensionsMm;
  const parts: string[] = [];
  if (topo) parts.push(`${topo.shellCount} body/bodies`);
  if (val) parts.push(val.isWatertight ? 'watertight' : 'not watertight');
  if (dims) parts.push(`size ${dims.x.toFixed(0)}×${dims.y.toFixed(0)}×${dims.z.toFixed(0)} mm`);
  return parts.length ? `Known from the uploaded 3D file: ${parts.join(', ')}.` : '';
}

/**
 * Turns `UnifiedAnalysis.weakestConfidenceModule` into the label users already
 * see for that measurement, so a low tier reads "wall thickness is the least
 * certain reading" instead of dumping an internal module key. Modules with no
 * user-facing equivalent stay unmapped on purpose.
 */
const WEAKEST_CONFIDENCE_MODULE_LABELS: Partial<
  Record<
    import('@/analysis').ConfidenceModuleKey,
    keyof typeof import('@/lib/i18n').translations.en
  >
> = {
  metrics: 'wallThicknessLabel',
  topology: 'verdictMesh',
  validation: 'verdictMesh',
  support: 'cadSupport',
  printTime: 'cadPrintTime',
  bedFit: 'cadBedFit',
};

function unifiedToAnalysisSummary(unifiedAnalysis: import('@/analysis').UnifiedAnalysis) {
  const metrics = unifiedAnalysis.metrics.result;
  const topology = unifiedAnalysis.topology.result;
  const oh = metrics?.overhang;
  const dims = metrics?.boundingBoxDimensionsMm ?? { x: 0, y: 0, z: 0 };
  const thinWallRatio = metrics?.thinWallRatio ?? 0;
  const p5Thickness = metrics?.p5WallThicknessMm;
  const minWall = metrics?.minWallThicknessMm;
  const triCount = topology?.triangleCount ?? 0;

  return {
    wallThickness: {
      minThickness: p5Thickness ?? metrics?.avgWallThicknessMm ?? metrics?.medianWallThicknessMm ?? minWall,
      p1Thickness: metrics?.p1WallThicknessMm ?? null,
      p5Thickness: metrics?.p5WallThicknessMm ?? null,
      p10Thickness: metrics?.p10WallThicknessMm ?? null,
      medianThickness: metrics?.medianWallThicknessMm ?? null,
      avgThickness: metrics?.avgWallThicknessMm ?? null,
      thinWallCount: metrics?.thinWallCount ?? 0,
      thinWallPercentage: metrics?.thinWallPercentage ?? 0,
      thinWallRatio: metrics?.thinWallRatio ?? 0,
      averageConfidence: metrics?.averageConfidence ?? 0,
      status: deriveWtStatus(thinWallRatio, p5Thickness),
    },
    overhang: {
      areas: oh?.faceCount ?? 0,
      status: deriveOhStatus(oh?.ratio ?? 0),
    },
    volume: metrics?.meshVolumeMm3 ?? 0,
    volumeReliable: metrics?.volumeReliable === true,
    surfaceArea: metrics?.surfaceAreaMm2 ?? 0,
  };
}

// ─── 3D Helpers ────────────────────────────────────────────────────────────────

function FloatingParticles() {
  const ref = useRef<THREE.Points>(null);
  const count = 600;

  useEffect(() => {
    if (!ref.current) return;
    const geo = new THREE.BufferGeometry();
    const pos = new Float32Array(count * 3);
    const vel = new Float32Array(count * 3);
    for (let i = 0; i < count * 3; i += 3) {
      pos[i] = (Math.random() - 0.5) * 30;
      pos[i+1] = (Math.random() - 0.5) * 20;
      pos[i+2] = (Math.random() - 0.5) * 30;
      vel[i] = (Math.random() - 0.5) * 0.003;
      vel[i+1] = (Math.random() - 0.5) * 0.003;
      vel[i+2] = (Math.random() - 0.5) * 0.003;
    }
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    geo.setAttribute('velocity', new THREE.BufferAttribute(vel, 3));
    ref.current.geometry = geo;
    ref.current.material = new THREE.PointsMaterial({
      color: 0x00ffcc, size: 0.06, transparent: true, opacity: 0.35,
    });
  }, []);

  useFrame(() => {
    if (!ref.current?.geometry?.attributes?.position) return;
    const pos = ref.current.geometry.attributes.position.array as Float32Array;
    const vel = ref.current.geometry.attributes.velocity.array as Float32Array;
    for (let i = 0; i < pos.length; i += 3) {
      pos[i] += vel[i]; pos[i+1] += vel[i+1]; pos[i+2] += vel[i+2];
      if (Math.abs(pos[i]) > 15) vel[i] *= -1;
      if (Math.abs(pos[i+1]) > 10) vel[i+1] *= -1;
      if (Math.abs(pos[i+2]) > 15) vel[i+2] *= -1;
    }
    ref.current.geometry.attributes.position.needsUpdate = true;
  });

  return <points ref={ref} />;
}

/**
 * Base model rendering.
 *
 * The previous material was emissive teal (#003333 + #00ffcc emissive) under
 * three teal/blue lights, which flattened every surface into one glowing
 * silhouette: on a 4,369-overhang part you could not see a single overhang.
 * The analysis overlays were readable; the thing they describe was not.
 *
 * Now: neutral blue-grey clay, white key + cool fill, and a thin edge overlay
 * so flats, fillets, holes and ribs read as geometry. Accent colour is left to
 * the overlays (AGENTS.md: overlays are additive and never recolour the mesh).
 */
const EDGE_TRI_LIMIT = 120_000; // EdgesGeometry is O(triangles); skip on huge meshes

function ModelDisplay({ model, materialPreview = false }: {
  model: UploadedModel | null
  materialPreview?: boolean
}) {
  const geometry = model?.geometry ?? null;

  const material = useMemo(() => new THREE.MeshStandardMaterial({
    ...MODEL_MATERIALS.clay,
    side: THREE.DoubleSide,
  }), []);

  // Material preview is an explicit mode, never an automatic tint: colour in
  // this app means "an overlay is telling you something" (AGENTS.md). The
  // swatch is opt-in, so a green body can never be mistaken for a measurement.
  useEffect(() => {
    const preset = materialPreview ? MODEL_MATERIALS.preview : MODEL_MATERIALS.clay;
    material.color.setHex(preset.color);
    material.roughness = preset.roughness;
    material.metalness = preset.metalness;
    material.needsUpdate = true;
  }, [material, materialPreview]);

  const edges = useMemo(() => {
    if (!geometry) return null;
    const triCount = geometry.index
      ? geometry.index.count / 3
      : (geometry.getAttribute('position')?.count ?? 0) / 3;
    if (triCount > EDGE_TRI_LIMIT) return null;
    return new THREE.EdgesGeometry(geometry, 35);
  }, [geometry]);

  useEffect(() => () => { edges?.dispose(); }, [edges]);
  useEffect(() => () => { material.dispose(); }, [material]);

  if (!model) {
    return (
      <group>
        <mesh>
          <boxGeometry args={[3, 3, 3]} />
          <meshBasicMaterial color={0x00ffcc} wireframe transparent opacity={0.12} />
        </mesh>
      </group>
    );
  }

  return (
    <>
      <mesh geometry={model.geometry} material={material} />
      {edges && (
        <lineSegments geometry={edges}>
          <lineBasicMaterial color={0x8fd6ff} transparent opacity={0.16} depthWrite={false} />
        </lineSegments>
      )}
    </>
  );
}

function SceneContent({ model, materialPreview }: {
  model: UploadedModel | null
  materialPreview: boolean
}) {
  return (
    <>
      {/* Neutral key + cool fill so form reads; a low cyan rim keeps the brand
          without tinting every surface green. */}
      <ambientLight intensity={0.45} color={0xa8bccb} />
      <directionalLight position={[9, 12, 7]} intensity={2.4} color={0xffffff} />
      <directionalLight position={[-8, 6, -8]} intensity={0.8} color={0x9dc4ff} />
      <directionalLight position={[0, 4, -12]} intensity={0.6} color={0x66ccff} />
      <ModelDisplay model={model} materialPreview={materialPreview} />
      <FloatingParticles />
      <Grid args={[40, 40]} cellSize={1} cellThickness={0.3} cellColor="#061a1a"
        sectionSize={5} sectionThickness={0.8} sectionColor="#0a2e2e"
        fadeDistance={28} fadeStrength={1} position={[0, -7, 0]} />
    </>
  );
}

/**
 * Auto-fits the camera + OrbitControls target to the current model whenever
 * its geometry changes (model load OR unit change). Recomputes the bounding
 * box / sphere defensively so a stale bbox can never leave the model
 * off-center or out of frame.
 */
function ViewportCameraFit({ geometry, controlsRef }: {
  geometry: THREE.BufferGeometry | null;
  controlsRef: { current: { target: THREE.Vector3; update: () => void } | null };
}) {
  const { camera } = useThree();

  useEffect(() => {
    if (!geometry) return;
    // Defer one frame so the mesh is mounted and the controls exist.
    const raf = requestAnimationFrame(() => {
      fitCameraToGeometry(camera, controlsRef.current, geometry);
    });
    return () => cancelAnimationFrame(raf);
  }, [geometry, camera, controlsRef]);

  return null;
}

// ─── Metric Row ────────────────────────────────────────────────────────────────

function MetricRow({ label, value, unit = '', highlight = false }: {
  label: string; value: string | number; unit?: string; highlight?: boolean;
}) {
  return (
    <div className="flex justify-between items-center py-1.5 border-b border-border/30 last:border-0">
      <span className="text-muted-foreground text-xs">{label}</span>
      <span className={`text-xs font-mono ${highlight ? 'text-primary' : 'text-foreground'}`}>
        {value}{unit && <span className="text-muted-foreground/50 ml-1 text-xs">{unit}</span>}
      </span>
    </div>
  );
}

function StatusChip({ status, label }: { status: 'good' | 'warning' | 'critical'; label: string }) {
  const cfg = {
    good:     { cls: 'text-emerald-400 border-emerald-400/30 bg-emerald-400/5' },
    warning:  { cls: 'text-yellow-400 border-yellow-400/30 bg-yellow-400/5' },
    critical: { cls: 'text-red-400 border-red-400/30 bg-red-400/5' },
  }[status];
  return <span className={`text-xs font-mono px-2 py-0.5 border rounded-sm ${cfg.cls}`}>{label}</span>;
}

/**
 * TECHNOLOGY + MATERIAL explainer panels — the rigorous, self-describing
 * classification. Rendered wherever the selection is visible (empty state AND
 * the geometry tab) so a user always sees what they picked and what it means.
 */
// ─── Home ──────────────────────────────────────────────────────────────────────

export default function Home() {
  const { material, materialName, setMaterialName } = useMaterial();
  const [materialFamily, setMaterialFamily] = useState<Material['technology']>('fdm');
  const [objectContext, setObjectContext] = useState<ObjectContext>('general');
  const [mfgGoal, setMfgGoal] = useState<ManufacturingGoal>('prototype');
  const [materialRecResult, setMaterialRecResult] = useState<RecommendationResult | null>(null);
  const [materialRecLoading, setMaterialRecLoading] = useState(false);
  const [mode, setMode] = useState<'analyze' | 'cad' | 'mesh'>('analyze');
  const [showModeMenu, setShowModeMenu] = useState(false);
  const [materialPreview, setMaterialPreview] = useState(() => readPref('materialPreview', ['on', 'off'] as const, 'off') === 'on');
  useEffect(() => { writePref('materialPreview', materialPreview ? 'on' : 'off') }, [materialPreview]);
  const [language, setLanguage] = useState<Language>(() => readPref('lang', SUPPORTED_LANGUAGES, 'en'));
  const [uploadedModel, setUploadedModel] = useState<UploadedModel | null>(null);
  // Measurement snapshots for the active model (metrics only, persisted).
  const [versions, setVersions] = useState<ModelVersion[]>([]);
  // Files kept in IndexedDB so a reload can resume the last model.
  const [recentProjects, setRecentProjects] = useState<StoredProjectMeta[]>([]);
  const [resumeFile, setResumeFile] = useState<File | null>(null);
  const [tab, setTab] = useState<'geometry' | 'report' | 'loop' | 'chat' | 'agents' | 'causality' | 'orders'>('geometry');
  const [showAPIModal, setShowAPIModal] = useState(false);
  const [showAccountModal, setShowAccountModal] = useState(false);
  const [showPrivacy, setShowPrivacy] = useState(false);
  const [showDiagnosis, setShowDiagnosis] = useState(false);
  const [showOrderForm, setShowOrderForm] = useState(false);
  const orders = useOrders();
  // Multi-file: the full set of loaded models + which one is active. The active
  // model is still `uploadedModel` — switching just swaps it in.
  const [models, setModels] = useState<UploadedModel[]>([]);
  const [activeFileName, setActiveFileName] = useState<string | null>(null);
  const [quickReport, setQuickReport] = useState('');
  // ── Language-scoped agent output ─────────────────────────────────────────
  // Slot state, loaders and the stale-write guard live in useAgentRunSlots so
  // the language-switch contract can be tested without mounting this page.
  const {
    agentRunSlots, setAgentRunSlots, agentRun, hasForeignAgentRun,
    agentSlotPending, setAgentSlotPending, agentLoading, setAgentLoading,
    deepAgentRunSlots, setDeepAgentRunSlots, deepAgentRun,
    deepStepsSlots, setDeepStepsSlots, deepSteps, hasForeignDeepRun,
    deepAnalysisLoading, setDeepAnalysisLoading,
    deepRunningLang, setDeepRunningLang, deepError, setDeepError,
    expertReviewSlots, setExpertReviewSlots, expertReview,
    languageRef, beginRuleRecompute, isStaleRuleRecompute,
  } = useAgentRunSlots(language);
  const [showHeatmap, setShowHeatmap] = useState(false);
  const [showGhosts, setShowGhosts] = useState(false);
  const [showRisks, setShowRisks] = useState(false);
  const [showPrintPath, setShowPrintPath] = useState(false);
  const [showLayerReveal, setShowLayerReveal] = useState(false);
  const [showFailure, setShowFailure] = useState(false);
  const [showThermal, setShowThermal] = useState(false);
  const [showWallThickness, setShowWallThickness] = useState(false);
  const [selectedEventId, setSelectedEventId] = useState<string | null>(null);
  const [selectedPatternId, setSelectedPatternId] = useState<string | null>(null);
  const [selectedSuggestionId, setSelectedSuggestionId] = useState<string | null>(null);
  const [downloadingId, setDownloadingId] = useState<string | null>(null);
  const [recalcMap, setRecalcMap] = useState<Map<string, { beforeThin: number; afterThin: number; riskBefore: number; riskAfter: number }>>(new Map());
  const [overlayOpacity, setOverlayOpacity] = useState(0.7);
  const [overlayParams, setOverlayParams] = useState<{
    heatmap: { overhangThreshold: number; curvatureWeight: number; thicknessWeight: number; detectBridges: boolean };
    supports: { maxAngle: number; density: number };
    risks: { sensitivity: number; minSeverity: number };
    wallThickness: { minThickness: number; maxThickness: number; showThinOnly: boolean };
  }>({
    heatmap: { overhangThreshold: 45, curvatureWeight: 0.5, thicknessWeight: 0.5, detectBridges: true },
    supports: { maxAngle: 45, density: 0.5 },
    risks: { sensitivity: 0.5, minSeverity: 0.3 },
    wallThickness: { minThickness: 0.5, maxThickness: 3.0, showThinOnly: false },
  });
  const [materialLoading, setMaterialLoading] = useState(false);
  const materialRequestSeq = useRef(0);
  const [units, setUnits] = useState<LengthUnit>(() => readPref('units', ['mm', 'cm', 'inch'] as const, 'mm'));
  const unitRequestSeq = useRef(0);
  // Print parameters: read once from prefs, written back on every edit. Kept
  // next to `units` because both are "how I print", not "what I uploaded".
  const [printSettingsDraft, setPrintSettingsDraft] = useState<PrintSettingsDraft>(() => readPrintSettingsDraft());
  const printSettingsDraftRef = useRef<PrintSettingsDraft>(printSettingsDraft);
  const printSettingsRequestSeq = useRef(0);
  const [printSettingsBusy, setPrintSettingsBusy] = useState(false);
  // Provenance rides along so a value read out of the user's own .gcode/.3mf
  // reaches the pipeline tagged `sliced-file`, not as something they typed.
  const printSettings = useMemo(
    () => composePrintSettings(printSettingsDraft, readPrintSettingsOrigins()),
    [printSettingsDraft],
  );
  // The threshold actually in force. Shown in the panel so a thin-wall verdict
  // can be traced back to the number it was judged against.
  const printSettingsThinWallMm = useMemo(
    () => applyPrintSettingsToThresholds(getThresholds(), printSettings).wallThickness.thinWallMm,
    [printSettings],
  );
  const standardThinWallMm = getThresholds().wallThickness.thinWallMm;
  // Shared ref into the drei OrbitControls instance (has .target/.update()).
  const controlsRef = useRef<any>(null);
  const orchestratorRef = useRef<any>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const isMobile = useIsMobile();
  const { user } = useAuth();
  const deepAnalysisSeq = useRef(0);
  // New feature states
  const [showPrintDashboard, setShowPrintDashboard] = useState(false);
  const [showYieldPanel, setShowYieldPanel] = useState(false);
  const [showAgentGraph, setShowAgentGraph] = useState(false);
  const [showWebGPU, setShowWebGPU] = useState(false);

  // Lazy-loaded agent label functions
  const [agentLabelFns, setAgentLabelFns] = useState<{
    getAgentLabel: (id: any, lang?: any) => string;
    getAgentDescription: (id: any, lang?: any) => string;
  } | null>(null);

  // Language and source units are analysis setup, not session state: persist
  // them so a reload does not silently re-run the model under other assumptions.
  useEffect(() => { writePref('lang', language); }, [language]);
  // Mirror the active UI language onto <html lang> (index.html ships a static
  // `en`), so screen readers and browser translation detect the right language.
  useEffect(() => { document.documentElement.lang = language; }, [language]);
  useEffect(() => { writePref('units', units); }, [units]);

  // Lazy-load orchestrator and agent utilities on first use
  useEffect(() => {
    loadAgents().then(m => {
      orchestratorRef.current = new m.AgentOrchestrator();
      setAgentLabelFns({
        getAgentLabel: m.getAgentLabel,
        getAgentDescription: m.getAgentDescription,
      });
    });
  }, []);

  // Wrapper functions that handle lazy loading
  const getAgentLabelLazy = (id: any, lang?: any): string => {
    if (agentLabelFns) return agentLabelFns.getAgentLabel(id, lang);
    return id; // Fallback while loading
  };

  const getAgentDescriptionLazy = (id: any, lang?: any): string => {
    if (agentLabelFns) return agentLabelFns.getAgentDescription(id, lang);
    return '';
  };

  /**
   * Record a measurement snapshot after a state-changing action.
   * Keyed by file name so switching models shows that model's own history.
   */
  const recordVersion = (
    fileName: string,
    action: VersionAction,
    analysis: UploadedModel['unifiedAnalysis'],
    note?: string,
    outcome: 'applied' | 'discarded' = 'applied',
  ) => {
    const previous = loadVersions(fileName).slice(-1)[0];
    const snapshot = snapshotFromAnalysis(analysis);
    setVersions(appendVersion(fileName, { at: Date.now(), action, snapshot, note, outcome }));
    if (outcome === 'discarded') return;

    // Close the loop: say what the action actually changed, in the same units
    // the verdict bar shows. Without this the user has to diff two rows.
    if (!previous) return;
    const d = diffSnapshots(previous.snapshot, snapshot);
    const parts: string[] = [];
    if (d.minWallMm != null && Math.abs(d.minWallMm) >= 0.005) {
      parts.push(`${t('history.wall')} ${previous.snapshot.minWallMm!.toFixed(2)} → ${snapshot.minWallMm!.toFixed(2)} mm`);
    }
    if (d.overhangFaces !== 0) {
      parts.push(`${t('history.overhang')} ${previous.snapshot.overhangFaces.toLocaleString('en-US')} → ${snapshot.overhangFaces.toLocaleString('en-US')}`);
    }
    if (parts.length > 0) toast.success(parts.join(' · '));
  };

  /** Orientation accept is used from two tabs — keep one implementation. */
  const acceptOrientation = (updated: UploadedModel) => {
    handleOrientationAccept(updated, {
      commitModel,
      setQuickReport,
      runAgentAnalysis: (m) => runAgentAnalysis(m, material, { llm: false }),
      recomputeMaterialRecs: refreshMaterialRecs,
      material,
      language,
    });
    recordVersion(updated.fileName, 'orientation', updated.unifiedAnalysis);
  };

  /** Set the working model and regenerate everything that derives from it. */
  const activateModel = (model: UploadedModel) => {
    setUnits(model.units);
    setActiveFileName(model.fileName);
    setTab('geometry');
    // A new model invalidates every language slot, not just the current one.
    setAgentRunSlots({});
    deepAnalysisSeq.current += 1;
    setDeepAgentRunSlots({});
    setDeepStepsSlots({});
    setExpertReviewSlots({});
    setShowHeatmap(false);
    setShowGhosts(false);
    setShowRisks(false);
    setShowPrintPath(false);
    setShowLayerReveal(false);
    setShowFailure(false);
    setShowThermal(false);
    setShowWallThickness(false);
    setSelectedEventId(null);
    setSelectedPatternId(null);
    setSelectedSuggestionId(null);
    setOverlayOpacity(0.7);
    setVersions(loadVersions(model.fileName));
    setRepairVerification(null);
    setRepairMethod(null);
    toast.success(t('stlParsed') + model.fileName);
    runAgentAnalysis(model, material);
    // Auto-compose the report so the REPORT tab reads immediately — no
    // "generate" click needed.
    const md = unifiedToModelData(model.unifiedAnalysis, model.fileName, material.overhangThreshold);
    setQuickReport(generateQuickReport(md, language, material));
    commitModel(model);

    refreshMaterialRecs(model.geometry);
  };

  /** Keep models[] and uploadedModel in sync (used after re-analysis too). */
  const commitModel = (updated: UploadedModel) => {
    setUploadedModel(updated);
    setModels((prev) =>
      prev.some((m) => m.fileName === updated.fileName)
        ? prev.map((m) => (m.fileName === updated.fileName ? updated : m))
        : [...prev, updated],
    );
  };

  // recommendMaterials is pure/deterministic (no LLM, no network) — safe to
  // re-run whenever the committed geometry changes (accept, units, repair).
  const refreshMaterialRecs = useCallback((geometry: THREE.BufferGeometry) => {
    setMaterialRecLoading(true);
    try {
      setMaterialRecResult(recommendMaterials({
        technology: material.technology as Material['technology'],
        model: fromThreeBufferGeometry(geometry),
        topN: 3,
      }, undefined, language));
    } catch (err) {
      console.error('Material recommendation failed:', err);
    } finally {
      setMaterialRecLoading(false);
    }
  }, [material, language]);

  const refreshRecent = useCallback(async () => {
    try {
      setRecentProjects(await listProjects());
    } catch {
      /* IndexedDB unavailable — the resume card simply stays hidden */
    }
  }, []);

  useEffect(() => { void refreshRecent(); }, [refreshRecent]);

  /** Restore a stored file into the normal upload pipeline. */
  const resumeProject = async (id: string) => {
    const project = await loadProject(id);
    if (!project) {
      toast.error(t('recentUnavailable'));
      return;
    }
    setResumeFile(new File([project.blob], project.fileName, { type: project.blob.type || 'model/stl' }));
  };

  const forgetProject = async (id: string) => {
    await deleteProject(id);
    void refreshRecent();
  };

  const handleModelsLoaded = (loaded: UploadedModel[], received: number) => {
    setModels(loaded);
    const first = loaded[0];
    if (first) {
      activateModel(first);
      recordVersion(first.fileName, 'upload', first.unifiedAnalysis);
    }
    // Definitive diagnostics when multiple files were passed in:
    //  - no toast when dragging several → the DROP only delivered 1 file
    //  - "Loaded 3 models"        → drop + processing both fine (chips must show)
    //  - "Loaded 1 of 3"          → drop delivered 3 but processing dropped 2
    void refreshRecent();
    if (received > 1) {
      if (loaded.length === received) {
        toast.success(t('modelsLoaded').replace('{n}', String(loaded.length)));
      } else {
        toast.error(t('modelsPartial').replace('{a}', String(loaded.length)).replace('{b}', String(received)));
      }
    }
  };

  const switchModel = (name: string) => {
    const target = models.find((m) => m.fileName === name);
    if (target) activateModel(target);
  };

  const runAgentAnalysis = async (model: UploadedModel, mat: Material = material, opts?: { llm?: boolean }) => {
    if (!orchestratorRef.current) {
      console.warn('[3DP] orchestrator not loaded yet, retrying in 1s...');
      await new Promise(r => setTimeout(r, 1000));
      if (!orchestratorRef.current) {
        console.error('[3DP] orchestrator still null after retry');
        return;
      }
    }
    setAgentLoading(true);
    // Capture the language at call time: the run's prose belongs to it and must
    // land in that slot even if the UI switches language mid-flight.
    const runLanguage = language;
    try {
      // 1) Deterministic rule engine first — instant, free, always available.
      const ruleSummary = await orchestratorRef.current.runFullAnalysis(
        model.geometry,
        model.unifiedAnalysis,
        model.fileName,
        canvasRef.current,
        runLanguage,
        mat,
        opts,
      );
      setAgentRunSlots(prev => ({ ...prev, [runLanguage]: { summary: ruleSummary, llm: opts?.llm !== false } }));

    } catch (err) {
      console.error('[3DP] Rule analysis failed:', err);
    } finally {
      setAgentLoading(false);
    }
  };

  // The LLM is a user-requested second opinion. It is intentionally kept
  // separate from deterministic mesh results and can never overwrite them.
  const DEEP_STEP_AGENTS: AgentId[] = ['geometry_analyst', 'failure_predictor', 'optimization_advisor', 'printability_scorer'];

  const runDeepAnalysisIfConfigured = async (model: UploadedModel, mat: Material) => {
    const seq = ++deepAnalysisSeq.current;
    // Language the pipeline is started in. Steps and the final summary are
    // written into this slot only, so a switch mid-run cannot pollute the new
    // language's slot (the language-change effect invalidates the run anyway).
    const runLanguage = language;
    setDeepAnalysisLoading(true);
    setDeepRunningLang(runLanguage);
    setDeepAgentRunSlots(prev => ({ ...prev, [runLanguage]: null }));
    setDeepStepsSlots(prev => ({ ...prev, [runLanguage]: [] }));
    setDeepError(null);
    const md = unifiedToModelData(model.unifiedAnalysis, model.fileName, mat.overhangThreshold);
    try {
      // Lazy-load agents module
      const agentsModule = await loadAgents();
      const { runDeepAnalysis, getAgentLabel } = agentsModule;
      
      const result = await runDeepAnalysis(md, runLanguage, (step: any, index: number) => {
        if (seq !== deepAnalysisSeq.current) return;
        const agentId = DEEP_STEP_AGENTS[index];
        const label = agentId ? getAgentLabel(agentId, runLanguage) : t('deepAnalysis');
        setDeepStepsSlots(prev => ({
          ...prev,
          [runLanguage]: [...(prev[runLanguage] ?? []), { index, label, raw: step.raw }],
        }));
      }, mat, (trace: any) => {
        // Fire-and-forget: persist this step's I/O for fine-tuning data
        // collection (server appends to deploy/amd/agent-traces.jsonl).
        if (seq !== deepAnalysisSeq.current) return;
        fetch('/api/agent-trace', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(trace),
        }).catch(() => {});
      });
      if (seq !== deepAnalysisSeq.current) return;
      if (result) {
        setDeepAgentRunSlots(prev => ({ ...prev, [runLanguage]: result }));
      } else {
        setDeepError(t('deepAnalysisError'));
      }
    } catch (err) {
      console.error('Deep LLM analysis failed:', err);
      if (seq === deepAnalysisSeq.current) setDeepError(t('deepAnalysisError'));
    } finally {
      if (seq === deepAnalysisSeq.current) {
        setDeepAnalysisLoading(false);
        setDeepRunningLang(null);
      }
    }
  };

  const reanalyzeWithMaterial = useCallback(async (newMaterialName: MaterialName) => {
    setMaterialName(newMaterialName);
    if (!uploadedModel) return;
    const newMat = MATERIALS[newMaterialName];

    materialRequestSeq.current += 1;
    const currentSeq = materialRequestSeq.current;

    setMaterialLoading(true);
    setQuickReport('');
    setAgentRunSlots({});
    deepAnalysisSeq.current += 1;
    setDeepAgentRunSlots({});
    setDeepStepsSlots({});
    setRepairVerification(null);
    setRepairMethod(null);

    const model = fromThreeBufferGeometry(uploadedModel.geometry);
    const newUnified = await analyzeWithTelemetry(model, {
      fileName: uploadedModel.fileName,
      material: newMat,
      materialFamily: newMat.technology,
    });

    if (currentSeq !== materialRequestSeq.current) return;

    const savedRun = await saveAnalysisRun({
      analysis: newUnified,
      fileName: uploadedModel.fileName,
      fileHash: uploadedModel.fileHash,
      fileSizeBytes: uploadedModel.fileSizeBytes ?? null,
      language,
      units: uploadedModel.units,
      material: newMat,
      materialFamily: newMat.technology,
    });
    const updatedModel: UploadedModel = {
      ...uploadedModel,
      unifiedAnalysis: newUnified,
      analysisRecordId: savedRun?.id ?? null,
    };
    commitModel(updatedModel);

    if (currentSeq !== materialRequestSeq.current || !orchestratorRef.current) return;
    const summary = await orchestratorRef.current.runFullAnalysis(
      updatedModel.geometry, newUnified, updatedModel.fileName, canvasRef.current, language, newMat,
    );

    if (currentSeq !== materialRequestSeq.current) return;
    setAgentRunSlots(prev => ({ ...prev, [language]: { summary, llm: true } }));

    const md = unifiedToModelData(newUnified, updatedModel.fileName, newMat.overhangThreshold);
    setQuickReport(generateQuickReport(md, language, newMat));
    setMaterialLoading(false);
  }, [uploadedModel, language, setMaterialName]);

  // Re-run analysis under a different print-technology family (FDM vs resin).
  const reanalyzeWithFamily = useCallback(async (family: Material['technology']) => {
    setMaterialFamily(family);
    const newMaterialKey = defaultMaterialKeyFor(family);
    setMaterialName(newMaterialKey); // switch to that technology's default material (registry key)
    if (!uploadedModel) return;

    materialRequestSeq.current += 1;
    const currentSeq = materialRequestSeq.current;
    setMaterialLoading(true);
    setQuickReport('');
    setAgentRunSlots({});
    deepAnalysisSeq.current += 1;
    setDeepAgentRunSlots({});
    setDeepStepsSlots({});
    setRepairVerification(null);
    setRepairMethod(null);

    const model = fromThreeBufferGeometry(uploadedModel.geometry);
    const newMaterial = MATERIALS[newMaterialKey];
    const newUnified = await analyzeWithTelemetry(model, { fileName: uploadedModel.fileName, material: newMaterial, materialFamily: family });

    if (currentSeq !== materialRequestSeq.current) return;
    const savedRun = await saveAnalysisRun({
      analysis: newUnified,
      fileName: uploadedModel.fileName,
      fileHash: uploadedModel.fileHash,
      fileSizeBytes: uploadedModel.fileSizeBytes ?? null,
      language,
      units: uploadedModel.units,
      material: newMaterial,
      materialFamily: family,
    });
    const updatedModel: UploadedModel = {
      ...uploadedModel,
      unifiedAnalysis: newUnified,
      analysisRecordId: savedRun?.id ?? null,
    };
    commitModel(updatedModel);

    if (currentSeq !== materialRequestSeq.current || !orchestratorRef.current) return;
    const summary = await orchestratorRef.current.runFullAnalysis(
      updatedModel.geometry, newUnified, updatedModel.fileName, canvasRef.current, language, newMaterial,
    );
    if (currentSeq !== materialRequestSeq.current) return;
    setAgentRunSlots(prev => ({ ...prev, [language]: { summary, llm: true } }));
    setMaterialLoading(false);
  }, [uploadedModel, language]);

  const handleUnitsChange = useCallback(async (newUnits: LengthUnit) => {
    setUnits(newUnits);
    if (!uploadedModel?.rawGeometry) return;

    unitRequestSeq.current += 1;
    const currentSeq = unitRequestSeq.current;

    setAgentRunSlots({});
    setQuickReport('');
    deepAnalysisSeq.current += 1;
    setDeepAgentRunSlots({});
    setDeepStepsSlots({});

    // Re-process the ORIGINAL raw geometry (no stacked scales), re-center on
    // the build plate, recompute bounds, then re-run the analysis pipeline.
    const { geometry: normalizedGeometry } = normalizeModelGeometry(uploadedModel.rawGeometry, newUnits);
    const geometry = autoOrientGeometry(normalizedGeometry);
    const geometryModel = fromThreeBufferGeometry(geometry);
    const newUnified = await analyzeWithTelemetry(geometryModel, { fileName: uploadedModel.fileName, material });

    if (currentSeq !== unitRequestSeq.current) return;

    const mesh = createMeshFromGeometry(geometry);
    const savedRun = await saveAnalysisRun({
      analysis: newUnified,
      fileName: uploadedModel.fileName,
      fileHash: uploadedModel.fileHash,
      fileSizeBytes: uploadedModel.fileSizeBytes ?? null,
      language,
      units: newUnits,
      material,
      materialFamily: material.technology,
    });
    const updatedModel: UploadedModel = {
      ...uploadedModel,
      geometry,
      mesh,
      unifiedAnalysis: newUnified,
      units: newUnits,
      analysisRecordId: savedRun?.id ?? null,
    };
    commitModel(updatedModel);
    refreshMaterialRecs(geometry);
    recordVersion(updatedModel.fileName, 'units', newUnified, newUnits);

    if (currentSeq !== unitRequestSeq.current || !orchestratorRef.current) return;
    try {
      const summary = await orchestratorRef.current.runFullAnalysis(
        updatedModel.geometry, newUnified, updatedModel.fileName, canvasRef.current, language, material,
      );
      if (currentSeq !== unitRequestSeq.current) return;
      setAgentRunSlots(prev => ({ ...prev, [language]: { summary, llm: true } }));
    } catch (err) {
      console.error('Agent analysis failed:', err);
    }

    if (currentSeq !== unitRequestSeq.current) return;
    const md = unifiedToModelData(newUnified, updatedModel.fileName, material.overhangThreshold);
    setQuickReport(generateQuickReport(md, language, material));
  }, [uploadedModel, material, language, refreshMaterialRecs]);

  /**
   * Persist the draft as it is edited.
   *
   * Written on every change (not only on commit) so a half-filled panel survives
   * a reload — the user who typed 0.6 and got distracted should not have to type
   * it again.
   */
  const handlePrintSettingsChange = useCallback((field: PrintSettingField, value: number | null) => {
    setPrintSettingsDraft(prev => ({ ...prev, [field]: value }));
  }, []);

  useEffect(() => {
    printSettingsDraftRef.current = printSettingsDraft;
    writePrintSettingsDraft(printSettingsDraft);
  }, [printSettingsDraft]);

  const handlePrintSettingsReset = useCallback(() => {
    setPrintSettingsDraft(EMPTY_PRINT_SETTINGS_DRAFT);
    printSettingsDraftRef.current = EMPTY_PRINT_SETTINGS_DRAFT;
    writePrintSettingsDraft(EMPTY_PRINT_SETTINGS_DRAFT);
  }, []);

  /**
   * Re-run the existing model under the settings now in the boxes.
   *
   * Fired on blur/Enter rather than per keystroke: the pipeline costs real time
   * on a large mesh, and "0.6" is a number only once the user has finished
   * typing it. Reads the draft through a ref so the commit sees the newest value
   * even though the prop render has not landed yet.
   */
  const commitPrintSettings = useCallback(async () => {
    if (!uploadedModel) return;
    const settings = composePrintSettings(
      printSettingsDraftRef.current,
      readPrintSettingsOrigins(),
    );

    printSettingsRequestSeq.current += 1;
    const currentSeq = printSettingsRequestSeq.current;

    // Every verdict on screen was judged against the old threshold — clearing
    // them beats showing numbers that no longer match the parameter panel.
    setQuickReport('');
    setAgentRunSlots({});
    setDeepAgentRunSlots({});
    setDeepStepsSlots({});
    setRepairVerification(null);
    setPrintSettingsBusy(true);

    try {
      const model = fromThreeBufferGeometry(uploadedModel.geometry);
      const newUnified = await analyzeWithTelemetry(model, {
        fileName: uploadedModel.fileName,
        material,
        materialFamily: material.technology,
        printSettings: settings,
      });
      if (currentSeq !== printSettingsRequestSeq.current) return;

      const updatedModel: UploadedModel = { ...uploadedModel, unifiedAnalysis: newUnified };
      commitModel(updatedModel);

      const md = unifiedToModelData(newUnified, updatedModel.fileName, material.overhangThreshold);
      setQuickReport(generateQuickReport(md, language, material));
    } catch (err) {
      console.error('Print settings re-analysis failed:', err);
      toast.error(getTranslation(language, 'printSettingsReanalyzing'));
    } finally {
      if (currentSeq === printSettingsRequestSeq.current) setPrintSettingsBusy(false);
    }
  }, [uploadedModel, material, language, commitModel]);

  const getModelData = (): ModelData | null => {
    if (!uploadedModel) return null;
    return unifiedToModelData(uploadedModel.unifiedAnalysis, uploadedModel.fileName, material.overhangThreshold);
  };

  // Print parameters exist only alongside a model. On the empty landing page
  // there is nothing to judge yet, and the panel read as a stray settings block
  // sitting under the dropzone; it now appears with the verdict, where changing
  // a line width and re-checking is the actual action.
  const printSettingsPanel = (
    <PrintSettingsPanel
      draft={printSettingsDraft}
      onChange={handlePrintSettingsChange}
      onCommit={commitPrintSettings}
      onReset={handlePrintSettingsReset}
      effectiveThinWallMm={printSettingsThinWallMm}
      standardThinWallMm={standardThinWallMm}
      busy={printSettingsBusy}
      language={language}
    />
  );

  // Repair & process the uploaded mesh via the shared /api/mesh/process endpoint
  // (diagnostics, best-effort watertight repair, place on plate), then re-run
  // the analysis so the report reflects the processed model.
  const [repairing, setRepairing] = useState(false);
  // Record id of the most recent successful export. Only shown while it still
  // matches the active model's record, so a new analysis cannot inherit it.
  const [exportedRecordId, setExportedRecordId] = useState<string | null>(null);
  const [repairVerification, setRepairVerification] = useState<RepairVerification | null>(null);
  const [repairMethod, setRepairMethod] = useState<RepairMethod | null>(null);
  // Stage log for the running repair. Server bridge repair is a round-trip plus
  // a full re-analysis, which is long enough that a spinner alone reads as a
  // hang; the panel says which step is running.
  const [repairProgress, setRepairProgress] = useState<RepairProgressEvent[]>([]);
  // Wall-clock duration of the settled run, shown in the panel's final summary.
  // Reset when the next run starts so a stale "012 s" never leaks across runs.
  const [repairDurationMs, setRepairDurationMs] = useState<number | null>(null);
  const repairStartedAtRef = useRef<number | null>(null);
  const [repairCancelling, setRepairCancelling] = useState(false);
  // Pacing for the stage log lives here rather than in the panel. The panel is
  // mounted twice — inside the confirm dialog and in the sidebar — and the
  // dialog unmounts the moment the run ends. A panel-owned queue died with it,
  // and the sidebar's fresh instance mounted with every stage already revealed,
  // so a two-stage repair skipped straight to the summary. One queue per run
  // keeps both mounts in step; it resets only when the list gets shorter.
  const repairPacing = useDwellingRepairProgress(repairProgress);
  const repairAbortRef = useRef<AbortController | null>(null);
  // Verdict policy of the two analyses being compared. Kept out of the snapshot
  // because a cross-policy delta is not a delta (see repairDiff).
  const [repairPolicyIdentity, setRepairPolicyIdentity] = useState<RepairPolicyIdentity | null>(null);
  // The confirm dialog owns the "estimate → apply" decision; a plain button
  // click no longer mutates the mesh without showing the cost first.
  const [repairConfirmOpen, setRepairConfirmOpen] = useState(false);
  const repairVerificationText = useMemo(
    () => repairVerification
      ? describeRepairVerification(repairVerification, language)
      : null,
    [repairVerification, language],
  );
  // Mirrors counterfactualSuggestions (declared below) for the repair fallback.
  // A ref avoids the use-before-declaration trap: the handler only reads it at event time.
  const wasmSuggestionsRef = useRef<any[]>([]);

  /**
   * Shared repair pipeline: repair → re-analyze → verify → commit only on
   * acceptance. Rejected geometry is returned untouched and never recorded as
   * a repair run. Callers decide whether to export the accepted mesh.
   */
  const performTieredRepair = useCallback(async (): Promise<
    (RepairOutcome & { recordId: string | null }) | null
  > => {
    if (!uploadedModel) return null;
    const controller = new AbortController();
    repairAbortRef.current = controller;
    setRepairProgress([]);
    setRepairDurationMs(null);
    const startedAt = Date.now();
    repairStartedAtRef.current = startedAt;
    setRepairCancelling(false);
    const outcome = await runTieredRepair(
      uploadedModel.geometry,
      uploadedModel.fileName,
      material,
      wasmSuggestionsRef.current,
      uploadedModel.unifiedAnalysis,
      (event) => {
        // Append-only: the panel renders arrival order, and a stage that never
        // happened (e.g. the WASM tier after a successful bridge) must not be
        // shown as pending forever.
        setRepairProgress((prev) => [...prev, event]);
      },
      controller.signal,
    );
    setRepairDurationMs(Date.now() - startedAt);
    setRepairVerification(outcome.verification);
    setRepairMethod(outcome.repairMethod);
    setRepairPolicyIdentity({
      before: resolvePolicyIdentity(uploadedModel.unifiedAnalysis),
      after: resolvePolicyIdentity(outcome.analysis),
    });
    const verificationText = describeRepairVerification(outcome.verification, language);
    if (!outcome.accepted) {
      toast.error(verificationText.summary);
      return { ...outcome, recordId: null };
    }
    const savedRun = await saveAnalysisRun({
      analysis: outcome.analysis,
      fileName: uploadedModel.fileName,
      fileHash: uploadedModel.fileHash,
      fileSizeBytes: uploadedModel.fileSizeBytes ?? null,
      language,
      units: uploadedModel.units,
      material,
      materialFamily: material.technology,
      repair: {
        derivedFromRecordId: uploadedModel.analysisRecordId ?? null,
        note: outcome.note,
        before: uploadedModel.unifiedAnalysis,
      },
    });
    commitModel({
      ...uploadedModel,
      geometry: outcome.geometry,
      mesh: createMeshFromGeometry(outcome.geometry),
      unifiedAnalysis: outcome.analysis,
      rawGeometry: outcome.geometry.clone(),
      analysisRecordId: savedRun?.id ?? null,
    });
    deepAnalysisSeq.current += 1;
    setDeepAgentRunSlots({});
    setDeepStepsSlots({});
    setDeepError(null);
    toast.success(verificationText.summary);
    return { ...outcome, recordId: savedRun?.id ?? null };
  }, [uploadedModel, material, language]);

  const handleRepairProcess = useCallback(async () => {
    setRepairing(true);
    try {
      await performTieredRepair();
    } catch (err) {
      // An aborted repair is a user decision, not a failure: say so instead of
      // echoing "The operation was aborted".
      if (err instanceof Error && err.name === 'AbortError') {
        toast.error(getTranslation(language, 'repairProgressCancelled'));
      } else {
        toast.error(err instanceof Error ? err.message : String(err));
      }
    } finally {
      setRepairing(false);
      setRepairCancelling(false);
      // An aborted run never reaches the assignment after the await, so stamp
      // the duration here as a fallback; the real value wins when present.
      setRepairDurationMs(
        (prev) => prev ?? (repairStartedAtRef.current ? Date.now() - repairStartedAtRef.current : null),
      );
    }
  }, [performTieredRepair, language]);

  const handleAutoFixExport = useCallback(async () => {
    setRepairing(true);
    try {
      const outcome = await performTieredRepair();
      // Export is gated on the same verification that allowed the commit.
      if (!outcome?.accepted) return;
      downloadBlob(
        `${uploadedModel!.fileName.replace(/\.[^.]+$/, '')}_autofixed.stl`,
        new Blob([geometryToStl(outcome.geometry)], { type: 'model/stl' }),
      );
      setExportedRecordId(outcome.recordId);
      toast.success(getTranslation(language, 'repairAutoFixExported'));
    } catch (err) {
      if (err instanceof Error && err.name === 'AbortError') {
        toast.error(getTranslation(language, 'repairProgressCancelled'));
      } else {
        toast.error(err instanceof Error ? err.message : String(err));
      }
    } finally {
      setRepairing(false);
      setRepairCancelling(false);
      // An aborted run never reaches the assignment after the await, so stamp
      // the duration here as a fallback; the real value wins when present.
      setRepairDurationMs(
        (prev) => prev ?? (repairStartedAtRef.current ? Date.now() - repairStartedAtRef.current : null),
      );
    }
  }, [performTieredRepair, uploadedModel, language]);

  /**
   * One-click thicken: real manifold offset, then re-analyse so the user sees
   * the measured result rather than a promise. Open shells fail honestly and
   * point at repair.
   */
  const handleAutoThicken = useCallback(async (preferredDeltaMm?: number) => {
    if (!uploadedModel) return;
    const current = uploadedModel.unifiedAnalysis?.metrics?.result?.p5WallThicknessMm ?? null;
    setRepairing(true);
    setRepairProgress([]);
    setRepairVerification(null);
    setRepairDurationMs(null);
    const startedAt = Date.now();
    repairStartedAtRef.current = startedAt;
    setRepairCancelling(false);
    // The offset path used to report nothing at all, so the progress panel never
    // mounted and the run looked like a no-op. Report the stages this path
    // actually performs, in order, the same way runTieredRepair does.
    const emitStage = (
      stage: RepairProgressEvent['stage'],
      task: RepairProgressEvent['task'],
      extra?: Pick<RepairProgressEvent, 'method' | 'fallback'>,
    ) => setRepairProgress((prev) => [...prev, { stage, task, step: prev.length + 1, ...extra }]);
    try {
      const samples = uploadedModel.unifiedAnalysis?.metrics?.result?.wallThicknessSamples ?? [];

      // Prefer the bridge's true solid offset (native Minkowski). It is the
      // only implementation that guarantees the wall gain, so it goes first;
      // the local measured offset is the fallback when the bridge is absent,
      // refuses the mesh, or the part is over its triangle budget.
      let geometry: THREE.BufferGeometry;
      let note: string;
      // Which tier actually produced the geometry, and whether the bridge was
      // dropped on the way. Both feed the progress labels: a fallback must never
      // be captioned as if the bridge had done the work.
      let fallback: RepairProgressEvent['fallback'] | undefined;
      // Which implementation actually produced the candidate. Kept here so
      // every stage node can carry a real `data-method`: the tier alone cannot
      // express it, because both in-browser paths are 'wasm'.
      let offsetMethod: RepairProgressMethod = 'normal-fallback';
      try {
        // The confirm dialog may pass the offset the ranker derived for the
        // target wall; otherwise use the standard target.
        const delta =
          typeof preferredDeltaMm === 'number' && Number.isFinite(preferredDeltaMm) && preferredDeltaMm > 0
            ? preferredDeltaMm
            : thickenDeltaMm(current, 0.8);
        emitStage('bridge_repair', 'server', { method: 'solid-offset' });
        const bridged = await thickenMesh(geometryToStl(uploadedModel.geometry), delta);
        // Weld before analysis: the STL round-trip splits vertices that the
        // kernel had merged, which reads as non-manifold to our analyzer.
        geometry = weldGeometry(parseSTL(bridged.stlBytes), 4);
        const d = bridged.diagnostics;
        note = `bridge offset +${delta.toFixed(2)}mm · ${d.inputTriangles ?? '?'} → ${d.outputTriangles ?? '?'} tris`;
      } catch (bridgeErr) {
        fallback = bridgeErr instanceof ThickenRejected ? 'bridge-rejected' : 'bridge-absent';
        const local = await autoThicken(uploadedModel.geometry, current, 0.8, samples);
        offsetMethod = local.method;
        // Announced after the offset returns, because only then is the method
        // known — and a stage labelled with the wrong method is worse than a
        // stage that arrives a few milliseconds later.
        emitStage('wasm_repair', 'wasm', { fallback, method: offsetMethod });
        geometry = local.geometry;
        const why = bridgeErr instanceof ThickenRejected ? `bridge: ${bridgeErr.reason}` : 'bridge unavailable';
        note = `${local.note} (${why})`;
      }

      // The re-analysis *is* the verification for this path, so the verify stage
      // is announced before it starts rather than claimed after it finished.
      if (fallback) emitStage('wasm_verify', 'wasm', { fallback, method: offsetMethod });
      else emitStage('bridge_verify', 'server', { method: 'solid-offset' });
      const analysis = await analyzeWithTelemetry(
        fromThreeBufferGeometry(geometry),
        { fileName: uploadedModel.fileName, material },
      );
      setRepairPolicyIdentity({
        before: resolvePolicyIdentity(uploadedModel.unifiedAnalysis),
        after: resolvePolicyIdentity(analysis),
      });
      // Build the before/after verification the tiered path builds, and build it
      // before deciding anything: a rejection needs the numbers more than an
      // acceptance does. Without this the offset path ended in a toast ("no
      // measured improvement") with no evidence of what the offset actually did.
      const verification = verifyThickenRepair(uploadedModel.unifiedAnalysis ?? null, analysis);
      setRepairVerification(verification);
      // Discard a change that did not measurably improve the wall — the same
      // policy the tiered repair uses. Never commit a regression.
      const afterMin = analysis.metrics?.result?.p5WallThicknessMm ?? null;
      // Two acceptance conditions, both measured: the wall must improve AND the
      // result must still be watertight. A ball offset can weld/duplicate faces
      // at concavities, and the STL round-trip can lose shared vertices — the
      // first bridge run thickened 0.60→0.85mm but came back with 208
      // non-manifold edges, which would have shipped as a broken mesh.
      const afterWatertight = analysis.validation?.result?.isWatertight === true;
      if (!afterWatertight || !isThickenImprovement(current, afterMin)) {
        emitStage('rejected', 'wasm', { fallback, method: offsetMethod });
        const reason = afterWatertight ? 'thicken discarded: no measured gain' : 'thicken discarded: result not watertight';
        recordVersion(uploadedModel.fileName, 'repair', analysis, reason, 'discarded');
        toast.error(afterWatertight
          ? t('thickenNoGain')
            .replace('{from}', current != null ? current.toFixed(2) : '—')
            .replace('{to}', afterMin != null ? afterMin.toFixed(2) : '—')
          : t('thickenNotWatertight'));
        return;
      }
      emitStage('accepted', 'wasm', { fallback, method: offsetMethod });
      commitModel({
        ...uploadedModel,
        geometry,
        mesh: createMeshFromGeometry(geometry),
        unifiedAnalysis: analysis,
        rawGeometry: geometry.clone(),
      });
      refreshMaterialRecs(geometry);
      recordVersion(uploadedModel.fileName, 'repair', analysis, note);
      toast.success(note);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err));
    } finally {
      setRepairing(false);
      setRepairCancelling(false);
      // The offset path has no abort controller, so the wall-clock fallback is
      // the only duration the settled summary can report.
      setRepairDurationMs(
        (prev) => prev ?? (repairStartedAtRef.current ? Date.now() - repairStartedAtRef.current : null),
      );
    }
  }, [uploadedModel, material, refreshMaterialRecs]);

  /**
   * Apply the option the confirm dialog returned. The dialog is the only
   * entry point for a repair now, so this is where the chosen mechanism is
   * dispatched — not re-derived, or a "choose other" pick could silently run
   * the recommended one.
   */
  const applyRepairOption = useCallback(async (option: RepairOption) => {
    // The dialog stays open while the repair runs: it hosts the progress panel,
    // and closing it on click would hide the only place a long bridge repair
    // reports to. It closes once the run settles, pass or fail.
    try {
      if (option.kind === 'bridge-repair') {
        await handleRepairProcess();
        return;
      }
      // Both offset options run the measured thicken path; the ranker's delta
      // (when it has one) is honoured instead of recomputing a different target.
      await handleAutoThicken(option.deltaMm ?? undefined);
    } finally {
      // Close the decision surface, but keep the stage log: the panel that the
      // dialog hosted moves to the page with its final summary, so a rejected or
      // sub-second repair still shows "what was tried, and how long it took".
      setRepairConfirmOpen(false);
    }
  }, [handleRepairProcess, handleAutoThicken]);

  const handleCancelRepair = useCallback(() => {
    setRepairCancelling(true);
    repairAbortRef.current?.abort();
  }, []);

  const handleDownloadStl = () => {
    if (!uploadedModel) return;
    downloadBlob(
      `${uploadedModel.fileName.replace(/\.stl$/i, '')}_processed.stl`,
      new Blob([geometryToStl(uploadedModel.geometry)], { type: 'model/stl' }),
    );
    setExportedRecordId(uploadedModel.analysisRecordId ?? null);
  };
  const handleDownload3mf = () => {
    if (!uploadedModel) return;
    downloadBlob(
      `${uploadedModel.fileName.replace(/\.stl$/i, '')}_processed.3mf`,
      new Blob([geometryToThreeMf(uploadedModel.geometry)], {
        type: 'application/vnd.ms-package.3dmanufacturing-3dmodel',
      }),
    );
    setExportedRecordId(uploadedModel.analysisRecordId ?? null);
  };

  // Feature-section navigation. Destinations come from FEATURE_DESTINATIONS
  // (FeaturesSection); this handler resolves them against current state.
  const handleFeatureNavigate = useCallback((dest: FeatureDestination) => {
    if (dest.needsModel && !uploadedModel) {
      // No model loaded — tactile feedback only, no navigation.
      return;
    }
    if (dest.requiresKey && !user) {
      setShowAccountModal(true);
      return;
    }
    if (dest.modal === 'diagnose') {
      setShowDiagnosis(true);
      return;
    }
    if (dest.tab) setTab(dest.tab);
  }, [uploadedModel, user]);

  // Re-generate the rule-based quick report in the current language whenever the
  // language switches (instant, client-side). LLM-generated prose has its own
  // per-language slot and is never re-requested automatically.
  useEffect(() => {
    if (!uploadedModel || !quickReport) return;
    const md = getModelData();
    if (md) setQuickReport(generateQuickReport(md, language, material));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [language]);

  // Agent cards are prose, so they cannot be re-translated in place — they are
  // stored per language (see agentRunSlots). The deterministic rule pipeline is
  // free to run again, so when the selected language has no slot yet we compute
  // it locally and fill that slot. Zero model calls: `llm: false` skips vision
  // and the Jev early-triage/consensus passes.
  useEffect(() => {
    if (!uploadedModel || !orchestratorRef.current) return;
    if (agentRunSlots[language]) return;
    const seq = beginRuleRecompute();
    setAgentSlotPending((prev) => ({ ...prev, [language]: true }));
    void (async () => {
      try {
        const summary = await orchestratorRef.current!.runFullAnalysis(
          uploadedModel.geometry,
          uploadedModel.unifiedAnalysis,
          uploadedModel.fileName,
          canvasRef.current,
          language,
          material,
          { llm: false },
        );
        if (isStaleRuleRecompute(seq)) return;
        setAgentRunSlots((prev) => (prev[language] ? prev : { ...prev, [language]: { summary, llm: false } }));
      } catch (err) {
        console.error('[3DP] Rule re-analysis failed on language switch:', err);
      } finally {
        if (!isStaleRuleRecompute(seq)) {
          setAgentSlotPending((prev) => ({ ...prev, [language]: false }));
        }
      }
    })();
    // Recompute is keyed on the language only; model/material changes clear or
    // rewrite the slots through their own paths.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [language]);

  // Same treatment for the cached material recommendation result: the ranking,
  // scores and recommendation count are language-invariant, but reasons/warnings
  // are translated inside recommendMaterials, so the stored copy must be rebuilt
  // (client-side, reusing the existing pure refresh path) when the language switches.
  useEffect(() => {
    if (!uploadedModel || !materialRecResult) return;
    refreshMaterialRecs(uploadedModel.geometry);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [language]);

  const unifiedAnalysis = uploadedModel?.unifiedAnalysis;
  const analysis = unifiedAnalysis ? unifiedToAnalysisSummary(unifiedAnalysis) : null;
  // Single source for every label that quotes the thin-wall threshold: what the
  // analysis actually judged against. Falls back to the value implied by the
  // current settings when the analysis predates this field (no print settings ⇒
  // the shipped 0.8 mm). Reading `VERDICT_THRESHOLDS` here instead is how the
  // copy ended up saying "0.8 mm" next to a verdict that used 1.6 mm.
  const judgedThinWallMm =
    unifiedAnalysis?.effectiveThresholds?.wallThickness.thinWallMm ?? printSettingsThinWallMm;
  const topo = unifiedAnalysis?.topology.result;
  const valid = unifiedAnalysis?.validation.result;
  const modelData = getModelData();
  const providerLabel = getActiveProvider() ? AI_PROVIDER_METADATA[getActiveProvider()!].shortLabel : null;
  const t = (
    key: keyof typeof import('@/lib/i18n').translations.en,
    params?: Record<string, string | number>,
  ) => getTranslation(language, key, params);
  // Which reading to blame when the confidence tier is low. Reuses the label the
  // rest of the bar already shows for that measurement; process-specific modules
  // (resin / pbf / fgf …) are left unmapped so the bar says "low" with no
  // attribution rather than naming a module the user has never seen.
  const weakestConfidenceLabelKey = unifiedAnalysis?.weakestConfidenceModule
    ? WEAKEST_CONFIDENCE_MODULE_LABELS[unifiedAnalysis.weakestConfidenceModule]
    : undefined;
  // Metric display in the selected unit (analysis is always computed in mm).
  const mmPerUnit = LENGTH_UNIT_TO_MM[units];
  const unitSuffix = units === 'inch' ? 'in' : units;
  const volumeUnit = `${unitSuffix}³`; // cubic — volume is length³ (cm³ / in³)
  const areaUnit = `${unitSuffix}²`;   // square — area is length² (cm² / in²)
  const toUnit = (mm: number) => mm / mmPerUnit;
  const toUnit2 = (mm2: number) => mm2 / (mmPerUnit ** 2);
  const toUnit3 = (mm3: number) => mm3 / (mmPerUnit ** 3);
  // Voice intents that ask about geometry ("how many triangles?") need the real
  // buffers. Previously this was an empty Float32Array, so every geometry-aware
  // intent answered "no model loaded" while a model was on screen.
  const voiceModel = useMemo(() => {
    const g = uploadedModel?.geometry;
    if (!g) return null;
    const pos = g.getAttribute('position');
    if (!pos) return null;
    const nor = g.getAttribute('normal');
    const idx = g.getIndex();
    return {
      positions: pos.array as Float32Array,
      normals: (nor?.array ?? new Float32Array(pos.array.length)) as Float32Array,
      indices: (idx?.array ?? new Uint32Array(0)) as Uint32Array,
      vertexCount: pos.count,
      triangleCount: idx ? idx.count / 3 : pos.count / 3,
      units: 'mm' as const,
    };
  }, [uploadedModel?.geometry]);

  const agentMarkers = agentRun?.results.flatMap((r: { markers?: Array<{ x: number; y: number; z: number; type: string }> }) => r.markers ?? []) ?? [];
  const supportDecision = unifiedAnalysis?.support?.result
    ? deriveSupportStatus(unifiedAnalysis.support.result)
    : null;

  // ── Above-the-fold verdict ────────────────────────────────────────────────
  // A presentation rollup: every value is read from the analysis the pipeline
  // already produced, and the thresholds are the analyzer's own constants.
  // No new score is invented here (see AGENTS.md "one source of truth").
  // A placeholder module returns zeros that look like clean measurements.
  // Treat the derived verdict as unknown rather than printing "ready".
  const moduleErrors = unifiedAnalysis?.errors ?? [];
  const metricsUnavailable = moduleErrors.some(e => e.module === 'metrics' && e.placeholder);

  // overallConfidence === 0 also means "nothing usable ran" (a degenerate or
  // unparseable mesh returns zeros without throwing). Do not call that ready.
  const analysisInconclusive = !!unifiedAnalysis && unifiedAnalysis.overallConfidence === 0;

  const verdictLevel = deriveVerdict({
    available: !!analysis && !metricsUnavailable && !analysisInconclusive,
    isWatertight: valid ? valid.isWatertight : null,
    isManifold: topo ? topo.isManifold : null,
    wallStatus: analysis?.wallThickness.status ?? null,
    overhangStatus: analysis?.overhang.status ?? null,
  });

  const verdictLabel = t(
    verdictLevel === 'ready' ? 'verdictReady'
      : verdictLevel === 'minor' ? 'verdictMinor'
      : verdictLevel === 'fix' ? 'verdictFix'
      : verdictLevel === 'blocked' ? 'verdictBlocked'
      : 'verdictUnknown',
  );

  const verdictMetrics: VerdictMetric[] = analysis ? [
    {
      key: 'wall',
      label: t('verdictMinWall'),
      value: metricsUnavailable ? '—' : analysis.wallThickness.minThickness != null ? toUnit(analysis.wallThickness.minThickness).toFixed(3) : '—',
      unit: metricsUnavailable ? undefined : unitSuffix,
      against: metricsUnavailable ? t('verdictModuleUnavailable') : t('verdictAgainstWall').replace('{v}', String(judgedThinWallMm)),
      status: metricsUnavailable ? 'unknown' : analysis.wallThickness.status,
      active: showWallThickness,
      onActivate: () => { setTab('geometry'); setShowWallThickness(v => !v); },
    },
    {
      key: 'overhang',
      label: t('verdictOverhang'),
      value: metricsUnavailable ? '—' : analysis.overhang.areas > 0 ? analysis.overhang.areas.toLocaleString('en-US') : '0',
      unit: metricsUnavailable ? undefined : t('verdictFaces'),
      against: metricsUnavailable ? t('verdictModuleUnavailable') : t('verdictAgainstOverhang').replace('{v}', String(material.overhangThreshold)),
      status: metricsUnavailable ? 'unknown' : analysis.overhang.status,
      active: showHeatmap,
      onActivate: () => { setTab('geometry'); setShowHeatmap(v => !v); },
    },
    {
      key: 'mesh',
      label: t('verdictMesh'),
      value: valid ? (valid.isWatertight ? t('verdictSealed') : t('verdictOpen')) : t('verdictUnknownValue'),
      against: topo && topo.nonManifoldEdgeCount > 0
        ? `${topo.nonManifoldEdgeCount.toLocaleString('en-US')} ${t('cadNonManifoldEdges')}`
        : t('verdictAgainstMesh').replace('{n}', String(topo?.boundaryEdgeCount ?? 0)),
      status: valid ? (valid.isWatertight ? 'good' : 'critical') : 'unknown',
    },
    {
      key: 'volume',
      label: t('verdictVolume'),
      value: !metricsUnavailable && analysis.volumeReliable ? toUnit3(analysis.volume).toFixed(1) : '—',
      unit: !metricsUnavailable && analysis.volumeReliable ? volumeUnit : undefined,
      against: t('verdictAgainstVolume'),
      status: analysis.volumeReliable ? 'good' : 'unknown',
    },
  ] : [];

  // Ranked, explainable repair candidates for the current analysis. Empty when
  // nothing measured is wrong — an empty list is what suppresses the dialog,
  // because a repair that fixes nothing is a mutation with no upside.
  const repairOptions: RepairOption[] = (() => {
    if (!unifiedAnalysis) return [];
    try {
      return rankRepairOptions(unifiedAnalysis, wasmSuggestionsRef.current ?? []);
    } catch {
      // A ranker failure must not take the page down; it also must not fall
      // back to an unverified one-click repair, so the list just stays empty.
      return [];
    }
  })();

  const verdictActions: VerdictAction[] = (() => {
    if (!analysis || !unifiedAnalysis) return [];
    const out: VerdictAction[] = [];
    // thinWallPercentage is already 0..100 (wallThickness.ts: ratio * 100).
    // Multiplying again printed "900% of sampled walls" for a 9% case.
    const pct = Math.round(analysis.wallThickness.thinWallPercentage ?? 0);
    const minMm = analysis.wallThickness.minThickness;
    // Repairs come from the ranker, in its order: the head is the one it judges
    // most likely to fix the measured defect at the lowest cost. Every entry
    // opens the confirm dialog (estimate → apply) instead of mutating the mesh
    // on click, so the user sees the cost before anything changes.
    for (const option of repairOptions) {
      let text: string;
      if (option.kind === 'bridge-repair') {
        // "0 boundary edges" is not a useful sentence: a mesh can fail the
        // watertight check through non-manifold edges alone. Say which one.
        if ((topo?.boundaryEdgeCount ?? 0) > 0) {
          text = t('verdictActionRepair').replace('{n}', String(topo!.boundaryEdgeCount));
        } else if ((topo?.nonManifoldEdgeCount ?? 0) > 0) {
          text = t('verdictActionNonManifold').replace('{n}', String(topo!.nonManifoldEdgeCount));
        } else {
          text = t('verdictActionRepairGeneric');
        }
      } else {
        text = t('verdictActionThinWall')
          .replace('{p}', String(pct))
          .replace('{v}', String(judgedThinWallMm))
          .replace('{min}', minMm != null ? toUnit(minMm).toFixed(3) : '—');
      }
      const call = option.kind === 'bridge-repair' ? t('verdictRepairNow') : t('verdictThickenNow');
      const badge = option.recommended ? `${t('repairRecommendedBadge')} · ` : '';
      out.push({
        text: `${badge}${text} · ${call}`,
        active: repairing,
        onActivate: () => {
          // A new action retires the previous run's summary; the panel is not a
          // permanent fixture of the page.
          setRepairProgress([]);
          setRepairDurationMs(null);
          setRepairConfirmOpen(true);
        },
      });
    }
    if (analysis.overhang.status !== 'good') {
      out.push({
        text: t('verdictActionOverhang')
          .replace('{n}', analysis.overhang.areas.toLocaleString('en-US'))
          .replace('{v}', String(material.overhangThreshold)),
        active: showHeatmap,
        onActivate: () => { setTab('geometry'); setShowHeatmap(v => !v); },
      });
      out.push({
        text: t('verdictCompareOrientations'),
        onActivate: () => {
          setTab('geometry');
          document.getElementById('orientation-panel')?.scrollIntoView({ behavior: 'smooth', block: 'center' });
        },
      });
    }
    // No volume / ready / mesh-integrity rows carry no destination: there is no
    // overlay that shows "an open shell", so they stay plain prose rather than
    // pretending to be clickable.
    if (!analysis.volumeReliable) out.push({ text: t('verdictActionNoVolume') });
    if (out.length === 0) out.push({ text: t('verdictActionReady') });
    return out;
  })();

  // Lazy-load causality engines
  const [causalityEngines, setCausalityEngines] = useState<{
    buildCausalityGraph: any;
    detectPatterns: any;
    evaluateCounterfactuals: any;
  } | null>(null);

  useEffect(() => {
    loadCausalityEngines().then(([causality, pattern, counterfactual]) => {
      setCausalityEngines({
        buildCausalityGraph: causality.buildCausalityGraph,
        detectPatterns: pattern.detectPatterns,
        evaluateCounterfactuals: counterfactual.evaluateCounterfactuals,
      });
    });
  }, []);

  const causalityGraph = useMemo(() => {
    if (!causalityEngines || agentMarkers.length === 0) return null;
    return causalityEngines.buildCausalityGraph(agentMarkers, supportDecision?.status, language);
  }, [causalityEngines, agentMarkers, supportDecision?.status, language]);

  const patternMatches: any[] = useMemo(() => {
    if (!causalityEngines || agentMarkers.length === 0) return [];
    return causalityEngines.detectPatterns(agentMarkers, language);
  }, [causalityEngines, agentMarkers, language]);

  const counterfactualSuggestions: any[] = useMemo(() => {
    if (!causalityEngines || agentMarkers.length === 0) return [];
    return causalityEngines.evaluateCounterfactuals(agentMarkers, patternMatches, language);
  }, [causalityEngines, agentMarkers, patternMatches, language]);

  const selectedSuggestionPositions = useMemo(() => {
    if (!selectedSuggestionId) return [];
    const sug = counterfactualSuggestions.find(s => s.id === selectedSuggestionId);
    return sug ? sug.affectedPositions : [];
  }, [selectedSuggestionId, counterfactualSuggestions]);
  useEffect(() => {
    wasmSuggestionsRef.current = counterfactualSuggestions;
  }, [counterfactualSuggestions]);

  const selectedPatternPositions = useMemo(() => {
    if (!selectedPatternId) return [];
    const match = patternMatches.find((_, i) => `${patternMatches[i].pattern.id}-${i}` === selectedPatternId);
    return match ? match.clusterPositions : [];
  }, [selectedPatternId, patternMatches]);

  const selectedEventPositions = useMemo(() => {
    if (!causalityGraph || !selectedEventId) return [];
    const ev = causalityGraph.events.find((e: { id: string }) => e.id === selectedEventId);
    return ev ? ev.positions : [];
  }, [selectedEventId, causalityGraph]);
  const optSuggestions = agentRun?.results
    .filter((r: { agentId: string }) => r.agentId === 'optimization_advisor')
    .flatMap((r: { details?: { suggestions?: Array<{ type: string; priority: string }> } }) => (r.details?.suggestions ?? []) as Array<{ type: string; priority: string }>) ?? [];

  const totalLayers = useMemo(() => {
    if (!uploadedModel?.geometry) return 50;
    const geo = uploadedModel.geometry;
    geo.computeBoundingBox();
    // Build axis is Z (slicer convention) — the old Y extent undercounted
    // flat models and overcounted tall ones.
    const height = (geo.boundingBox?.max.z ?? 5) - (geo.boundingBox?.min.z ?? 0);
    return Math.max(10, Math.min(200, Math.round(height / 0.2)));
  }, [uploadedModel?.geometry]);

  const mfgRecommendations: ProcessRecommendation[] = useMemo(() => {
    if (!unifiedAnalysis) return [];
    return recommendManufacturing(unifiedAnalysis, mfgGoal, language);
  }, [unifiedAnalysis, mfgGoal, language]);

  return (
    <PrintPlaybackProvider totalLayers={totalLayers}>
    <div className="relative w-full min-h-screen bg-background grid-bg overflow-x-hidden">
      {showAPIModal && <APIKeyModal onClose={() => setShowAPIModal(false)} language={language} />}
      {showAccountModal && <AccountModal language={language} onClose={() => setShowAccountModal(false)} />}
      {showPrivacy && <PrivacyModal language={language} onClose={() => setShowPrivacy(false)} />}
      {/* Mounted at the page root: the dialog is a decision surface, and the
          panel it is triggered from scrolls. */}
      {repairConfirmOpen && repairOptions.length > 0 && (
        <RepairConfirmDialog
          language={language}
          options={repairOptions}
          onClose={() => setRepairConfirmOpen(false)}
          onApply={(option) => { void applyRepairOption(option); }}
          progress={repairPacing}
          running={repairing}
          cancelling={repairCancelling}
          onCancelRun={handleCancelRepair}
        />
      )}
      {showDiagnosis && (
        <DiagnosisModal
          language={language}
          canRun={!!user || hasAnyKey()}
          onNeedAuth={() => setShowAccountModal(true)}
          materialContext={`${material.name} (${material.technology.toUpperCase()})`}
          geometryContext={unifiedAnalysis ? buildDiagnosisGeometryContext(unifiedAnalysis) : undefined}
          onClose={() => setShowDiagnosis(false)}
        />
      )}
      {showOrderForm && uploadedModel && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 backdrop-blur-sm">
          <div className="w-full max-w-md max-h-[90vh] overflow-y-auto">
            <Suspense fallback={null}>
              <OrderForm
                model={uploadedModel}
                material={material}
                language={language}
                onSubmit={(partial) => {
                  orders.createOrder(partial);
                  setShowOrderForm(false);
                  toast.success('Order created');
                }}
                onCancel={() => setShowOrderForm(false)}
              />
            </Suspense>
          </div>
        </div>
      )}

      {/* ── Header ── */}
      <header className="fixed top-0 left-0 right-0 z-40 border-b border-border bg-background/95 backdrop-blur-sm">
        {/* Desktop: original single-row */}
        <div className="hidden sm:flex items-center justify-between px-5 py-2.5">
          <div className="flex items-center gap-3 shrink-0">
            <div className="w-2 h-2 bg-primary rounded-full animate-pulse" />
            <span className="text-sm font-mono text-primary tracking-widest">3DP AGENT</span>
          </div>
          <div className="flex items-center gap-2 flex-wrap min-w-0">
            <div className="flex items-center gap-1">
              {(['analyze', 'cad', 'mesh'] as const).map(m => (
                <button key={m} onClick={() => setMode(m)}
                  className={`text-xs font-mono px-3 py-1 border rounded-sm transition-all ${
                    mode === m ? 'border-primary text-primary' : 'border-border text-muted-foreground hover:text-primary'
                  }`}>
                  {m === 'analyze' ? t('modeAnalyze') : m === 'cad' ? 'CAD' : 'MESH'}
                </button>
              ))}
            </div>
            <select
              value={materialFamily}
              onChange={(e) => reanalyzeWithFamily(e.target.value as Material['technology'])}
              title={PRINT_TECH_BY_ID[materialFamily as PrintTechnology]?.label}
              className="text-xs font-mono px-2 py-1 border border-border rounded-sm bg-background text-muted-foreground hover:text-primary cursor-pointer"
            >
              {PRINT_TECHNOLOGIES.map(t => (
                <option key={t.id} value={t.id} disabled={!t.implemented} title={`${t.label} · ${t.processFamily} — ${t.description}`}>
                  {t.shortLabel}{t.implemented ? '' : ' (soon)'}
                </option>
              ))}
            </select>
            <select
              value={materialName}
              onChange={(e) => reanalyzeWithMaterial(e.target.value as MaterialName)}
              className="text-xs font-mono px-2 py-1 border border-border rounded-sm bg-background text-muted-foreground hover:text-primary cursor-pointer"
            >
              {Object.entries(MATERIALS)
                .filter(([, m]) => m.technology === materialFamily)
                .map(([key, m]) => (
                  <option key={key} value={key} title={`${m.category} — ${m.description}`}>{m.name}</option>
                ))}
            </select>
            <LanguageSelect language={language} onChange={setLanguage} />
            <InstallButton language={language} />
            <button onClick={() => setShowAccountModal(true)}
              className={`text-xs font-mono px-3 py-1 border rounded-sm transition-all ${
                user ? 'border-primary/40 text-primary' : 'border-border text-muted-foreground hover:border-primary/40 hover:text-primary'
              }`}>
              {user ? t('planFree') : t('signIn')}
            </button>
            {!user && (
              <button onClick={() => setShowAPIModal(true)}
                className={`text-xs font-mono px-3 py-1 border rounded-sm transition-all ${
                  hasAnyKey()
                    ? 'border-emerald-500/40 text-emerald-400 hover:bg-emerald-500/10'
                    : 'border-border text-muted-foreground hover:border-primary/40 hover:text-primary'
                }`}>
                {providerLabel ? `${t('api')}: ${providerLabel}` : t('apiKeys')}
              </button>
            )}
          </div>
        </div>
        {/* Mobile: dropdown mode menu */}
        <div className="sm:hidden">
          <div className="flex items-center justify-between px-3 py-2">
            <div className="flex items-center gap-2 shrink-0">
              <div className="w-2 h-2 bg-primary rounded-full animate-pulse" />
              <span className="text-sm font-mono text-primary tracking-widest">3DP AGENT</span>
            </div>
            <div className="flex items-center gap-1.5">
              <button onClick={() => setShowAPIModal(true)}
                className={`w-7 h-7 flex items-center justify-center rounded border transition-colors ${
                  hasAnyKey() ? 'border-emerald-500/40 text-emerald-400' : 'border-border text-muted-foreground'
                }`}
                title={t('apiKeys')}>
                <svg className="w-3.5 h-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                  <path strokeLinecap="round" strokeLinejoin="round" d="M15 7a2 2 0 012 2m4 0a6 6 0 01-7.743 5.743L11 17H9v2H7v2H4a1 1 0 01-1-1v-2.586a1 1 0 01.293-.707l5.964-5.964A6 6 0 1121 9z" />
                </svg>
              </button>
              <button onClick={() => setShowAccountModal(true)}
                className={`w-7 h-7 flex items-center justify-center rounded border transition-colors ${
                  user ? 'border-primary/40 text-primary' : 'border-border text-muted-foreground'
                }`}
                title={user ? t('planFree') : t('signIn')}>
                <svg className="w-3.5 h-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                  {user
                    ? <path strokeLinecap="round" strokeLinejoin="round" d="M16 7a4 4 0 11-8 0 4 4 0 018 0zM12 14a7 7 0 00-7 7h14a7 7 0 00-7-7z" />
                    : <path strokeLinecap="round" strokeLinejoin="round" d="M11 16l-4-4m0 0l4-4m-4 4h14m-5 4v1a3 3 0 01-3 3H6a3 3 0 01-3-3V7a3 3 0 013-3h7a3 3 0 013 3v1" />}
                </svg>
              </button>
              <InstallButton language={language} iconOnly />
            </div>
          </div>
          <div className="flex justify-end gap-1.5 px-3 pb-2">
            {/* Mode dropdown */}
            <div className="relative">
              <button onClick={() => setShowModeMenu(!showModeMenu)}
                className="text-[11px] font-mono px-2 py-1 border border-border rounded-sm bg-background text-primary flex items-center gap-1">
                {mode === 'analyze' ? t('modeAnalyze') : mode === 'cad' ? 'CAD' : 'MESH'}
                <svg className={`w-3 h-3 transition-transform ${showModeMenu ? 'rotate-180' : ''}`} fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                  <path strokeLinecap="round" strokeLinejoin="round" d="M19 9l-7 7-7-7" />
                </svg>
              </button>
              {showModeMenu && (
                <div className="absolute top-full right-0 mt-0.5 bg-background border border-border rounded-sm shadow-lg z-50 overflow-hidden">
                  {(['analyze', 'cad', 'mesh'] as const).map(m => (
                    <button key={m} onClick={() => { setMode(m); setShowModeMenu(false); }}
                      className={`block w-full text-left text-[11px] font-mono px-3 py-1.5 transition-colors ${
                        mode === m ? 'bg-primary text-primary-foreground' : 'text-muted-foreground hover:bg-accent hover:text-foreground'
                      }`}>
                      {m === 'analyze' ? t('modeAnalyze') : m === 'cad' ? 'CAD' : 'MESH'}
                    </button>
                  ))}
                </div>
              )}
            </div>
            {/* Selects */}
            <select
              value={materialFamily}
              onChange={(e) => reanalyzeWithFamily(e.target.value as Material['technology'])}
              className="text-[11px] font-mono px-1.5 py-1 border border-border rounded-sm bg-background text-muted-foreground cursor-pointer"
            >
              {PRINT_TECHNOLOGIES.map(t => (
                <option key={t.id} value={t.id} disabled={!t.implemented}>
                  {t.shortLabel}{t.implemented ? '' : ' (soon)'}
                </option>
              ))}
            </select>
            <select
              value={materialName}
              onChange={(e) => reanalyzeWithMaterial(e.target.value as MaterialName)}
              className="text-[11px] font-mono px-1.5 py-1 border border-border rounded-sm bg-background text-muted-foreground cursor-pointer max-w-[5rem]"
            >
              {Object.entries(MATERIALS)
                .filter(([, m]) => m.technology === materialFamily)
                .map(([key, m]) => (
                  <option key={key} value={key}>{m.name}</option>
                ))}
            </select>
            <LanguageSelect language={language} onChange={setLanguage} compact />
          </div>
        </div>
      </header>

      {/* ── Main ── */}
      <Suspense fallback={
        <div className="flex items-center justify-center h-[60vh] text-xs font-mono text-primary animate-pulse">
          <span>▋ {t('loading3d')}</span>
        </div>
      }>
      {mode === 'cad' ? <CADWorkspace language={language} /> : mode === 'mesh' ? <MeshStudio language={language} /> : <div className="pt-28 sm:pt-14 flex flex-col min-h-screen lg:h-screen lg:overflow-hidden">

        {/* Two-column split — fills the rest of the viewport on desktop */}
        <div className="flex flex-col lg:flex-row lg:flex-1 lg:min-h-0">

        {/* Left: 3D Viewport */}
        <div className="lg:w-1/2 h-[40vh] sm:h-[45vh] lg:h-full lg:min-h-0 lg:sticky lg:top-14 border-b lg:border-b-0 lg:border-r border-border relative">
          <div className="absolute top-3 left-4 z-10 font-mono text-xs text-muted-foreground/40 space-y-0.5 hidden lg:block">
            <div>// {t('viewport')}</div>
            <div>// {t('viewportHint')}</div>
          </div>
          <Canvas
            dpr={[1, isMobile ? 1.5 : 2]}
            gl={{ antialias: !isMobile, alpha: true, preserveDrawingBuffer: true }}
            style={{ background: 'transparent' }}
            onCreated={(state) => { canvasRef.current = state.gl.domElement; }}
          >
            <PerspectiveCamera makeDefault position={[0, 3, 10]} fov={60} />
            <SceneContent model={uploadedModel} materialPreview={materialPreview} />
            <ViewportCameraFit geometry={uploadedModel?.geometry ?? null} controlsRef={controlsRef} />
            <PlaybackUpdater />
            {/* Local boundary for the lazy overlays. Without it a first-time
                overlay toggle suspends the page-level Suspense and the whole
                workspace is replaced by "LOADING…" for seconds — observed on a
                362k-triangle model. Nothing loads = nothing shown; the scene
                and panels stay put. */}
            <Suspense fallback={null}>
            {uploadedModel?.geometry && <CognitiveScan geometry={uploadedModel.geometry} visible />}
            {uploadedModel?.geometry && agentMarkers.length > 0 && (
              <AttentionPulse markers={agentMarkers} geometry={uploadedModel.geometry} visible />
            )}
            {uploadedModel?.geometry && showHeatmap && (
              isMobile 
                ? <OverhangHeatmapMobile geometry={uploadedModel.geometry} visible opacity={overlayOpacity} />
                : <OverhangHeatmapDesktop geometry={uploadedModel.geometry} visible opacity={overlayOpacity} />
            )}
            {uploadedModel?.geometry && (
              <SupportGhosts markers={agentMarkers} geometry={uploadedModel.geometry} visible={showGhosts} opacity={overlayOpacity} />
            )}
            {uploadedModel?.geometry && (
              <RiskAnimation markers={agentMarkers} visible={showRisks} />
            )}
            {uploadedModel?.geometry && showPrintPath && (
              <PrintPathPreview geometry={uploadedModel.geometry} toolpath={uploadedModel.toolpath} visible opacity={overlayOpacity} />
            )}
            {uploadedModel?.geometry && showLayerReveal && (
              <LayerReveal geometry={uploadedModel.geometry} layers={uploadedModel.sliceLayers} visible opacity={overlayOpacity} />
            )}
            {uploadedModel?.geometry && showFailure && (
              <FailureEmergence markers={agentMarkers} geometry={uploadedModel.geometry} visible />
            )}
            {uploadedModel?.geometry && showThermal && (
              <ThermalField markers={agentMarkers} geometry={uploadedModel.geometry} visible />
            )}
            {uploadedModel?.geometry && showWallThickness && (
              <WallThicknessHeatmapDesktop
                geometry={uploadedModel.geometry}
                thicknessMap={unifiedAnalysis?.metrics.result?.wallThicknessMap ?? null}
                visible
                opacity={overlayOpacity}
                minThickness={judgedThinWallMm}
              />
            )}
            {(selectedEventPositions.length > 0 || selectedPatternPositions.length > 0 || selectedSuggestionPositions.length > 0) && (
              <CausalityHighlight
                positions={
                  selectedEventPositions.length > 0 ? selectedEventPositions
                  : selectedPatternPositions.length > 0 ? selectedPatternPositions
                  : selectedSuggestionPositions
                }
                visible
              />
            )}
            {uploadedModel?.geometry && showWebGPU && (
              <WebGPUOverlay geometry={uploadedModel.geometry} mode="stress" opacity={overlayOpacity} visible />
            )}
            </Suspense>
            <OrbitControls ref={controlsRef} enablePan={false} autoRotate={!uploadedModel} autoRotateSpeed={0.4} />
          </Canvas>
          {uploadedModel && (
            <div className="hidden lg:block">
              <ManufacturingTimeline graph={causalityGraph} selectedId={selectedEventId} onSelect={setSelectedEventId} language={language} />
            </div>
          )}
          {uploadedModel && (
            <div className="absolute bottom-3 left-4 text-xs font-mono text-muted-foreground/30">
              {uploadedModel.fileName}
            </div>
          )}
          {uploadedModel && (
            <VisualizationToolbar
              showHeatmap={showHeatmap}
              showGhosts={showGhosts}
              showRisks={showRisks}
              showPrintPath={showPrintPath}
              showLayerReveal={showLayerReveal}
              showFailure={showFailure}
              showThermal={showThermal}
              showWallThickness={showWallThickness}
              overlayOpacity={overlayOpacity}
              overlayParams={overlayParams}
              onToggleHeatmap={() => setShowHeatmap(v => !v)}
              onToggleGhosts={() => setShowGhosts(v => !v)}
              onToggleRisks={() => setShowRisks(v => !v)}
              onTogglePrintPath={() => setShowPrintPath(v => !v)}
              onToggleLayerReveal={() => setShowLayerReveal(v => !v)}
              onToggleFailure={() => setShowFailure(v => !v)}
              onToggleThermal={() => setShowThermal(v => !v)}
              onToggleWallThickness={() => setShowWallThickness(v => !v)}
              onOpacityChange={setOverlayOpacity}
              onParamsChange={setOverlayParams}
              t={t}
            />
          )}
          {/* Feature buttons - bottom right, below voice control */}
          {uploadedModel && (
            <div className="absolute bottom-3 right-3 sm:bottom-36 sm:right-12 flex flex-row gap-1.5 sm:gap-2 z-20">
              <button
                onClick={() => setMaterialPreview(v => !v)}
                aria-pressed={materialPreview}
                className={`w-7 h-7 sm:w-10 sm:h-10 rounded-full border flex items-center justify-center transition-colors ${
                  materialPreview
                    ? 'bg-emerald-500/25 border-emerald-400/60 text-emerald-300'
                    : 'bg-white/5 border-white/15 text-muted-foreground hover:bg-white/10'
                }`}
                title={materialPreview ? t('toolbar.materialPreviewOn') : t('toolbar.materialPreviewOff')}
                aria-label={t('toolbar.toggleMaterialPreview')}
              >
                <svg className="w-3.5 h-3.5 sm:w-5 sm:h-5" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.6} d="M12 3l7 4v10l-7 4-7-4V7l7-4z" />
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.6} d="M12 3v18M5 7l7 4 7-4" />
                </svg>
              </button>
              <button
                onClick={() => setShowPrintDashboard(true)}
                className="w-7 h-7 sm:w-10 sm:h-10 rounded-full bg-cyan-500/20 border border-cyan-500/40 text-cyan-400 flex items-center justify-center hover:bg-cyan-500/30 transition-colors"
                title={t('toolbar.printMonitor')}
                aria-label={t('toolbar.printMonitorAria')}
              >
                <svg className="w-3.5 h-3.5 sm:w-5 sm:h-5" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15 10l4.553-2.276A1 1 0 0121 8.618v6.764a1 1 0 01-1.447.894L15 14M5 18h8a2 2 0 002-2V8a2 2 0 00-2-2H5a2 2 0 00-2 2v8a2 2 0 002 2z" />
                </svg>
              </button>
              <button
                onClick={() => setShowAgentGraph(true)}
                className="w-7 h-7 sm:w-10 sm:h-10 rounded-full bg-amber-500/20 border border-amber-500/40 text-amber-400 flex items-center justify-center hover:bg-amber-500/30 transition-colors"
                title={t('toolbar.agentGraph')}
                aria-label={t('toolbar.agentGraphAria')}
              >
                <svg className="w-3.5 h-3.5 sm:w-5 sm:h-5" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 3v2m6-2v2M9 19v2m6-2v2M5 9H3m2 6H3m18-6h-2m2 6h-2M7 19h10a2 2 0 002-2V7a2 2 0 00-2-2H7a2 2 0 00-2 2v10a2 2 0 002 2zM9 9h6v6H9V9z" />
                </svg>
              </button>
              <button
                onClick={() => setShowYieldPanel(true)}
                className="w-7 h-7 sm:w-10 sm:h-10 rounded-full bg-emerald-500/20 border border-emerald-500/40 text-emerald-400 flex items-center justify-center hover:bg-emerald-500/30 transition-colors"
                title={t('toolbar.floorYield')}
                aria-label={t('toolbar.floorYield')}
              >
                <svg className="w-3.5 h-3.5 sm:w-5 sm:h-5" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 19v-6a2 2 0 00-2-2H5a2 2 0 00-2 2v6a2 2 0 002 2h2a2 2 0 002-2zm0 0V9a2 2 0 012-2h2a2 2 0 012 2v10m-6 0a2 2 0 002 2h2a2 2 0 002-2m0 0V5a2 2 0 012-2h2a2 2 0 012 2v14a2 2 0 01-2 2h-2a2 2 0 01-2-2z" />
                </svg>
              </button>
            </div>
          )}
        </div>

        {/* Right: Panel */}
        <div className="lg:w-1/2 lg:h-full lg:min-h-0 lg:overflow-y-auto">
          <div className="pt-3 sm:pt-4 px-4 sm:px-5 pb-5 space-y-6 sm:space-y-8">

            {/* Upload — full dropzone before a model exists; once one is
                loaded the same component collapses into a "Replace" control
                inside the verdict bar, so results start at the top of the
                panel instead of ~300px down. */}
            {!uploadedModel && (
              <div>
                <div className="text-xs text-muted-foreground/50 mb-2 font-mono tracking-widest">// {t('input')}</div>
                <div className="relative">
                  <STLUploadHandler
                    onModelsLoaded={handleModelsLoaded}
                    onError={e => toast.error(e)}
                    language={language}
                    units={units}
                    onUnitsChange={handleUnitsChange}
                    materialFamily={materialFamily}
                    material={material}
                    printSettings={printSettings}
                    autoLoadFile={resumeFile}
                    onAutoLoadConsumed={() => setResumeFile(null)}
                  />
                  {/* Decorative presentation-only touches — remove any one freely */}
                  <ScanlineSweep />
                </div>
              </div>
            )}

            {/* Verdict — answers "can I print this?" and "what do I fix?"
                before the user has to scroll or open a tab. */}
            {uploadedModel && analysis && (
              <AnalysisVerdictBar
                fileName={uploadedModel.fileName}
                unitsLabel={unitSuffix}
                dims={modelData ? { x: toUnit(modelData.dims.x), y: toUnit(modelData.dims.y), z: toUnit(modelData.dims.z) } : null}
                triangleCount={topo?.triangleCount ?? 0}
                confidence={unifiedAnalysis && unifiedAnalysis.overallConfidence > 0 ? unifiedAnalysis.overallConfidence : null}
                metrics={verdictMetrics}
                actions={verdictActions}
                level={verdictLevel}
                verdictLabel={verdictLabel}
                confidenceLabel={t('verdictConfidence')}
                confidenceTierLabels={{
                  low: t('verdictConfidenceLow'),
                  medium: t('verdictConfidenceMedium'),
                  high: t('verdictConfidenceHigh'),
                }}
                confidenceWeakestLabel={t('verdictConfidenceWeakest')}
                confidenceWeakestModule={weakestConfidenceLabelKey ? t(weakestConfidenceLabelKey) : undefined}
                confidenceHint={t('verdictConfidenceHint')}
                triangleUnitLabel={t('verdictTris')}
                contextLine={`${material.technology.toUpperCase()} · ${material.name} · ${material.overhangThreshold}° · ${unitSuffix}`}
                moduleErrors={moduleErrors.length > 0 ? moduleErrors.map(e => ({ module: e.module, placeholder: e.placeholder })) : undefined}
                moduleErrorsLabel={t('verdictModuleErrors')}
                replaceSlot={
                  <STLUploadHandler
                    compact
                    onModelsLoaded={handleModelsLoaded}
                    onError={e => toast.error(e)}
                    language={language}
                    units={units}
                    onUnitsChange={handleUnitsChange}
                    materialFamily={materialFamily}
                    material={material}
                    printSettings={printSettings}
                  />
                }
                onOpenReport={() => setTab('report')}
                reportLabel={`${t('report')} →`}
              />
            )}

            {uploadedModel && printSettingsPanel}

            {/* Loaded-model switcher — only appears when more than one file is in */}
            {models.length > 1 && (
              <div className="flex flex-wrap gap-1.5">
                {models.map((m) => (
                  <button
                    key={m.fileName}
                    onClick={() => switchModel(m.fileName)}
                    title={m.fileName}
                    className={`text-[11px] font-mono px-2 py-1 border rounded-sm transition-all max-w-[11rem] truncate ${
                      activeFileName === m.fileName
                        ? 'border-primary text-primary'
                        : 'border-border text-muted-foreground/60 hover:text-primary'
                    }`}
                  >
                    {m.fileName}
                  </button>
                ))}
              </div>
            )}

            {/* Tab bar — only when a model is loaded; the empty state uses the
                feature cards (diagnosis opens as a modal) instead */}
            {modelData && (
              <div role="tablist" aria-label={t('analysisTabs')} className="flex overflow-x-auto scrollbar-hide border-b border-border -mx-5 px-5">
                {/* Orders only earn a tab once an order exists. An empty ORDERS
                    tab reads as "unfinished product"; the first order is
                    created from the REPORT tab's CTA. */}
                {([
                  'geometry', 'report', 'loop', 'agents', 'chat', 'causality',
                  ...(orders.orders.length > 0 ? (['orders'] as const) : []),
                ] as const).map(tabKey => (
                  <button key={tabKey} role="tab" aria-selected={tab === tabKey} onClick={() => setTab(tabKey)}
                    className={`text-xs font-mono px-3 sm:px-4 py-2.5 border-b-2 transition-all whitespace-nowrap flex-shrink-0 ${
                      tab === tabKey ? 'border-primary text-primary' : 'border-transparent text-muted-foreground hover:text-foreground'
                    }`}>
                    {tabKey === 'geometry' ? t('geometry').toUpperCase()
                      : tabKey === 'report' ? t('report').toUpperCase()
                      : tabKey === 'loop' ? t('loopTab')
                      : tabKey === 'agents' ? t('agents').toUpperCase()
                      : tabKey === 'causality' ? t('causality').toUpperCase()
                      : tabKey === 'orders' ? t('ordersTab')
                      : t('chatAI').toUpperCase()}
                    {tabKey === 'orders' && orders.orders.length > 0 && (
                      <span className="ml-1 px-1 py-0.5 text-[8px] rounded-full bg-cyan-400/20 text-cyan-400">
                        {orders.orders.length}
                      </span>
                    )}
                  </button>
                ))}
              </div>
            )}

            {/* CHAT TAB — photo diagnosis lives here once a model is loaded;
                without a model it opens via the standalone DiagnosisModal */}
            <ChatDock
              language={language}
              voiceContext={
                uploadedModel && voiceModel
                  ? {
                      model: voiceModel,
                      analysis: unifiedAnalysis ?? null,
                      material: materialFamily,
                      language,
                    }
                  : null
              }
              onVoiceResult={(result) => {
                if (result.action === 'analyze') {
                  toast.info('Starting analysis...');
                } else if (result.action === 'settings') {
                  toast.success(result.message);
                }
              }}
            />
            {tab === 'chat' && modelData && (
              <Suspense fallback={<div className="pt-6 text-xs font-mono text-primary animate-pulse">▋ {t('loading3d')}</div>}>
                <div className="!-mt-5 sm:!-mt-6">
                  <DiagnosisPanel
                    language={language}
                    canRun={!!user || hasAnyKey()}
                    onNeedAuth={() => setShowAccountModal(true)}
                    materialContext={`${material.name} (${material.technology.toUpperCase()})`}
                    geometryContext={unifiedAnalysis ? buildDiagnosisGeometryContext(unifiedAnalysis) : undefined}
                  />
                </div>
                {modelData ? (
                  <div className="pt-2 flex-1 min-h-[60vh] h-[calc(100vh-220px)] flex flex-col">
                    <ChatPanel
                      key={language}
                      model={modelData}
                      language={language}
                      material={material}
                      onNeedAuth={() => setShowAccountModal(true)}
                    />
                  </div>
                ) : (
                  <div className="pt-6 text-center text-xs font-mono text-muted-foreground/40">
                    {t('uploadStlBegin')} — {t('chatNeedsModel')}
                  </div>
                )}
              </Suspense>
            )}

            {/* Model-dependent tabs (need an uploaded + analyzed file) */}
            {analysis && modelData && (
              <div className="space-y-0 fade-up !-mt-5 sm:!-mt-6">

                {/* GEOMETRY TAB */}
                {tab === 'geometry' && (
                  <div className="space-y-4 pt-1 relative">
                    {materialLoading && (
                      <div className="absolute inset-0 z-10 flex items-center justify-center bg-background/60 rounded-sm">
                        <div className="text-xs font-mono text-primary animate-pulse">&#x258b; {t('recalculating')}</div>
                      </div>
                    )}
                    {/* Status cards + mesh-integrity banner moved into the verdict
                        bar above the tabs: same facts, one place, with numbers. */}
                    {/* Object context — what this part is FOR changes what matters.
                        Kept near the top (right under the verdict cards) so users
                        actually find it; buried at the bottom it went unnoticed. */}
                    {unifiedAnalysis && (
                      <GlassCard className="p-4">
                        <div className="flex items-center justify-between mb-3">
                          <div className="text-xs text-muted-foreground mb-1 font-mono tracking-widest">{t('objectTitle')}</div>
                          <select
                            value={objectContext}
                            onChange={(e) => setObjectContext(e.target.value as ObjectContext)}
                            className="text-[11px] font-mono px-2 py-1 border border-border rounded-sm bg-background text-muted-foreground cursor-pointer"
                          >
                            <option value="general">{t('objectGeneral')}</option>
                            <option value="structural">{t('objectStructural')}</option>
                            <option value="large">{t('objectLarge')}</option>
                            <option value="detailed">{t('objectDetailed')}</option>
                            <option value="liquid-cooling">{t('objectLiquidCooling')}</option>
                          </select>
                        </div>
                        {(() => {
                          const ctx = assessContext(unifiedAnalysis, objectContext, language);
                          return (
                            <>
                              <div className="flex items-center gap-2 mb-2">
                                <span className="text-xs font-mono text-muted-foreground/60">{t('objectRisk')}</span>
                                <div className="flex-1 h-1.5 bg-border/40 rounded-full overflow-hidden">
                                  <div className="h-full bg-primary/70" style={{ width: `${Math.round(ctx.overallRisk * 100)}%` }} />
                                </div>
                                <span className="text-xs font-mono text-primary tabular-nums">{Math.round(ctx.overallRisk * 100)}%</span>
                              </div>
                              <ul className="space-y-1">
                                {ctx.topConcerns.map((c, i) => (
                                  <li key={i} className="text-[12px] font-mono text-muted-foreground/70 leading-relaxed">{c}</li>
                                ))}
                              </ul>
                            </>
                          );
                        })()}
                      </GlassCard>
                    )}
                    {/* Orientation A/B — the highest-value corrective action, so
                        it lives on the diagnosis surface, not three screens deep
                        in AGENTS. Preview only; the model is unchanged until
                        accepted. */}
                    {uploadedModel && (
                      <div id="orientation-panel">
                      <Suspense fallback={null}>
                        <OrientationPreviewPanel
                          model={uploadedModel}
                          material={material}
                          language={language}
                          onAccept={acceptOrientation}
                        />
                      </Suspense>
                      </div>
                    )}

                    {/* Version history — what each corrective action actually
                        changed, so "better" is a measurement, not a memory. */}
                    {uploadedModel && versions.length > 0 && (
                      <VersionHistoryPanel
                        versions={versions}
                        language={language}
                        onExportPdf={() => {
                          void generateVersionDiffPDF(versions, uploadedModel.unifiedAnalysis, uploadedModel.fileName, language);
                        }}
                        onClear={() => {
                          clearVersions(uploadedModel.fileName);
                          setVersions([]);
                        }}
                      />
                    )}

                    {/* Liquid-cooling application panel — right under the OBJECT
                        dropdown so picking "Liquid Cooling" shows its risks immediately */}
                    {objectContext === 'liquid-cooling' && unifiedAnalysis && (() => {
                      const lc = liquidCoolingFromUnified(unifiedAnalysis, language);
                      return lc ? (
                        <div className="border border-primary/25 rounded-sm bg-primary/5 p-4">
                          <div className="text-xs text-primary mb-1 font-mono tracking-widest">{t('lcTitle')}</div>
                          <div className="text-[11px] font-mono text-muted-foreground/50 mb-3">geometric proxies — not CFD</div>
                          <MetricRow label={t('lcLeak')} value={`${Math.round(lc.leakRisk * 100)}%`} highlight={lc.leakRisk > 0.5} />
                          <MetricRow label={t('lcChannel')} value={`${Math.round(lc.channelRisk * 100)}%`} highlight={lc.channelRisk > 0.5} />
                          <MetricRow label={t('lcHeatExchange')} value={`${Math.round(lc.heatExchangeProxy * 100)}%`} highlight={lc.heatExchangeProxy < 0.25} />
                          <MetricRow label={t('lcPressureWall')} value={lc.pressureWall.minThicknessMm != null ? `${lc.pressureWall.minThicknessMm.toFixed(2)} mm (min)` : '—'} highlight={lc.pressureWall.minThicknessMm != null && lc.pressureWall.minThicknessMm < lc.pressureWall.thresholdMm} />
                          <MetricRow label={t('lcOverallRisk')} value={`${Math.round(lc.overallRisk * 100)}%`} highlight={lc.overallRisk > 0.5} />
                        </div>
                      ) : null;
                    })()}
                    {/* Wall thickness distribution histogram — always rendered; component handles empty/sparse internally */}
                    <Suspense fallback={null}>
                      <WallThicknessHistogram
                        samples={unifiedAnalysis?.metrics.result?.wallThicknessSamples ?? []}
                        thinWallThresholdMm={judgedThinWallMm}
                        labels={{
                          title: t('wallHistTitle'),
                          noData: t('wallHistNoData'),
                          sparse: t('wallHistSparse'),
                          samples: t('wallHistSamples'),
                          range: t('wallHistRange'),
                          legendThin: t('wallHistLegendThin', { threshold: judgedThinWallMm }),
                        }}
                      />
                    </Suspense>
                    {/* Measurements + mesh diagnostics — the evidence behind the
                        verdict, collapsed so the four headline numbers are the
                        only thing competing for attention. Rows the verdict bar
                        already shows (min wall, volume, dims, overhang faces) are
                        deliberately NOT repeated here. */}
                    <details className="mt-2">
                      <summary className="cursor-pointer text-[11px] font-mono text-muted-foreground/60 hover:text-foreground select-none">
                        {t('geometryDataLabel')} · {t('meshDiagnostics')} <span className="text-muted-foreground/30">[ {unitSuffix} ]</span>
                      </summary>
                      <div className="mt-1.5">
                        {unifiedAnalysis?.metrics.result?.minWallThicknessMm != null && (
                          <MetricRow label={t('minAbs')} value={toUnit(unifiedAnalysis.metrics.result.minWallThicknessMm).toFixed(3)} unit={unitSuffix} />
                        )}
                        <MetricRow label={t('surfaceArea')} value={toUnit2(analysis.surfaceArea).toFixed(1)} unit={areaUnit} />
                        {/* Slicer provenance — real G-code vs volume-based estimate */}
                        {uploadedModel?.sliceProvenance ? (
                          <div className="flex items-center gap-2 text-[11px] font-mono text-emerald-400/70 mt-2">
                            <span className="inline-block w-1.5 h-1.5 rounded-full bg-emerald-400" />
                            {t('slicedFromGcode')}: {uploadedModel.sliceProvenance.slicerId} · {uploadedModel.sliceMetadata?.printTimeMinutes.toFixed(1)}min · {uploadedModel.sliceMetadata?.filamentGrams.toFixed(1)}g
                          </div>
                        ) : uploadedModel ? (
                          <div className="flex items-center gap-2 text-[11px] font-mono text-muted-foreground/50 mt-2">
                            <span className="inline-block w-1.5 h-1.5 rounded-full bg-muted-foreground/30" />
                            {t('estimatedFromVolume')}
                          </div>
                        ) : null}
                        {topo && (
                          <>
                            <MetricRow label={t('cadTri')} value={topo.triangleCount} />
                            <MetricRow label={t('cadVerts')} value={topo.vertexCount} />
                            <MetricRow label={t('cadShells')} value={topo.shellCount} />
                            <MetricRow label={t('cadBoundaryEdges')} value={topo.boundaryEdgeCount} />
                            <MetricRow label={t('cadNonManifoldEdges')} value={topo.nonManifoldEdgeCount} />
                          </>
                        )}
                        {valid && (
                          <>
                            <MetricRow label={t('cadHoles')} value={valid.holeCount} />
                            <MetricRow label={t('cadNormalOrientation')} value={valid.normalOrientation} />
                            <MetricRow label={t('cadFlippedFaces')} value={valid.flippedNormalFaceCount} />
                          </>
                        )}
                      </div>
                    </details>
                    {/* Resin-specific metrics (shown when FDM/RESIN switch set to resin) */}
                    {unifiedAnalysis?.resin?.result && (
                      <div className="border border-primary/25 rounded-sm bg-primary/5 p-4 mt-3">
                        <div className="text-xs text-primary mb-3 font-mono tracking-widest">{t('resinPrintability')}</div>
                        <MetricRow label={t('resinShells')} value={unifiedAnalysis.resin.result.shellCount} highlight={unifiedAnalysis.resin.result.shellCount > 1} />
                        <MetricRow label={t('resinEnclosedCavity')} value={unifiedAnalysis.resin.result.enclosedCavity ? '⚠ yes' : 'no'} highlight={unifiedAnalysis.resin.result.enclosedCavity} />
                        <MetricRow label={t('resinIslands')} value={unifiedAnalysis.resin.result.islandCount} highlight={unifiedAnalysis.resin.result.islandCount > 0} />
                        <MetricRow label={t('resinSuction')} value={`${Math.round(unifiedAnalysis.resin.result.suctionRisk * 100)}%`} highlight={unifiedAnalysis.resin.result.suctionRisk > 0.6} />
                        <MetricRow label={t('resinOverCure')} value={`${Math.round(unifiedAnalysis.resin.result.cureRisk * 100)}%`} highlight={unifiedAnalysis.resin.result.cureRisk > 0.6} />
                        <MetricRow label={t('orientation')} value={unifiedAnalysis.resin.result.orientation} />
                        <MetricRow label={t('footprint')} value={`${unifiedAnalysis.resin.result.footprintAreaMm2} mm²`} />
                      </div>
                    )}
                    {/* FGF large-format metrics (shown when FDM/RESIN/FGF switch set to FGF) */}
                    {unifiedAnalysis?.fgf?.result && (
                      <div className="border border-primary/25 rounded-sm bg-primary/5 p-4 mt-3">
                        <div className="text-xs text-primary mb-3 font-mono tracking-widest">{t('fgfLargeFormat')}</div>
                        <MetricRow label={t('fgfPartScale')} value={unifiedAnalysis.fgf.result.partScale} />
                        <MetricRow label={t('fgfMaxDim')} value={`${unifiedAnalysis.fgf.result.maxDimMm} mm`} />
                        <MetricRow label={t('fgfWarpage')} value={`${Math.round(unifiedAnalysis.fgf.result.warpageRisk * 100)}%`} highlight={unifiedAnalysis.fgf.result.warpageRisk > 0.6} />
                        <MetricRow label={t('fgfDelamination')} value={`${Math.round(unifiedAnalysis.fgf.result.delaminationRisk * 100)}%`} highlight={unifiedAnalysis.fgf.result.delaminationRisk > 0.6} />
                        <MetricRow label={t('fgfSlenderness')} value={unifiedAnalysis.fgf.result.slenderness.toFixed(2)} />
                        <MetricRow label={t('orientation')} value={unifiedAnalysis.fgf.result.orientation} />
                        <MetricRow label={t('footprint')} value={`${unifiedAnalysis.fgf.result.footprintAreaMm2} mm²`} />
                      </div>
                    )}
                    {/* Powder Bed Fusion metrics (SLS / SLM / MJF) — geometric proxies, not thermal simulation */}
                    {unifiedAnalysis?.pbf?.result && (
                      <div className="border border-primary/25 rounded-sm bg-primary/5 p-4 mt-3">
                        <div className="text-xs text-primary mb-1 font-mono tracking-widest">{t('pbfLabel')} · {unifiedAnalysis.pbf.result.kind.toUpperCase()}</div>
                        <div className="text-[11px] font-mono text-muted-foreground/50 mb-3">{t('pbfGeometricProxy')}</div>
                        <MetricRow label={t('resinShells')} value={unifiedAnalysis.pbf.result.shellCount} highlight={unifiedAnalysis.pbf.result.powderTrap} />
                        <MetricRow label={t('pbfPowderTrap')} value={unifiedAnalysis.pbf.result.powderTrap ? t('pbfPowderTrapValue') : t('none')} highlight={unifiedAnalysis.pbf.result.powderTrap} />
                        <MetricRow label={t('pbfLargestFlatPlate')} value={`${unifiedAnalysis.pbf.result.largestFlatPlateMm2} mm²`} highlight={unifiedAnalysis.pbf.result.largestFlatPlateMm2 > 2000} />
                        <MetricRow label={t('pbfOverhangRatio')} value={`${Math.round(unifiedAnalysis.pbf.result.overhangRatio * 100)}%`} highlight={!unifiedAnalysis.pbf.result.selfSupporting && unifiedAnalysis.pbf.result.overhangRatio > 0.15} />
                        <MetricRow label={t('pbfSupport')} value={unifiedAnalysis.pbf.result.selfSupporting ? t('pbfSelfSupporting') : t('pbfSupportsRequired')} />
                        <MetricRow label={t('pbfDistortion')} value={`${Math.round(unifiedAnalysis.pbf.result.distortionRisk * 100)}%`} highlight={unifiedAnalysis.pbf.result.distortionRisk > 0.55} />
                        <MetricRow label={t('orientation')} value={unifiedAnalysis.pbf.result.orientation} />
                      </div>
                    )}
                    {/* Concrete construction-scale metrics — geometric proxies, not structural engineering */}
                    {unifiedAnalysis?.concrete?.result && (
                      <div className="border border-primary/25 rounded-sm bg-primary/5 p-4 mt-3">
                        <div className="text-xs text-primary mb-1 font-mono tracking-widest">{t('concreteTitle')}</div>
                        <div className="text-[11px] font-mono text-muted-foreground/50 mb-3">{t('concreteProxy')}</div>
                        <MetricRow label={t('concreteFeature')} value={`${Math.round(unifiedAnalysis.concrete.result.featureResolutionRisk * 100)}%`} highlight={unifiedAnalysis.concrete.result.featureResolutionRisk > 0.5} />
                        <MetricRow label={t('concreteOverhang')} value={`${Math.round(unifiedAnalysis.concrete.result.overhangSagRisk * 100)}%`} highlight={unifiedAnalysis.concrete.result.overhangSagRisk > 0.4} />
                        <MetricRow label={t('concreteCrack')} value={`${Math.round(unifiedAnalysis.concrete.result.crackRisk * 100)}%`} highlight={unifiedAnalysis.concrete.result.crackRisk > 0.5} />
                        <MetricRow label={t('concreteTime')} value={`${unifiedAnalysis.concrete.result.printTimeHours} h`} />
                      </div>
                    )}
                    {/* Eco-material advisory — material properties + thin-wall geometry */}
                    {unifiedAnalysis?.eco?.result && (
                      <div className="border border-primary/25 rounded-sm bg-primary/5 p-4 mt-3">
                        <div className="text-xs text-primary mb-1 font-mono tracking-widest">{t('ecoTitle')}</div>
                        <div className="text-[11px] font-mono text-muted-foreground/50 mb-3">{t('ecoProxy')}</div>
                        <MetricRow label={t('ecoMoisture')} value={`${Math.round(unifiedAnalysis.eco.result.moistureRisk * 100)}%`} highlight={unifiedAnalysis.eco.result.moistureRisk > 0.4} />
                        <MetricRow label={t('ecoDegradation')} value={`${Math.round(unifiedAnalysis.eco.result.degradationRisk * 100)}%`} highlight={unifiedAnalysis.eco.result.degradationRisk > 0.5} />
                        <MetricRow label={t('ecoBrittleness')} value={`${Math.round(unifiedAnalysis.eco.result.brittlenessRisk * 100)}%`} highlight={unifiedAnalysis.eco.result.brittlenessRisk > 0.6} />
                      </div>
                    )}
                    {unifiedAnalysis && (
                      <ManufacturingRecommendationPanel
                        recommendations={mfgRecommendations}
                        selectedGoal={mfgGoal}
                        onGoalChange={setMfgGoal}
                        language={language}
                      />
                    )}
                    {unifiedAnalysis && (
                      <MaterialRecommendationPanel
                        result={materialRecResult}
                        onSelectMaterial={(mat) => {
                          const key = Object.keys(MATERIALS).find(k => MATERIALS[k].name === mat.name);
                          if (key) {
                            reanalyzeWithMaterial(key as MaterialName);
                          }
                        }}
                        isLoading={materialRecLoading}
                        language={language}
                      />
                    )}
                    {unifiedAnalysis && (
                      <ManufacturerExport
                        analysis={unifiedAnalysis}
                        recommendations={mfgRecommendations}
                        fileName={uploadedModel?.fileName ?? 'model'}
                        language={language}
                      />
                    )}
                    <button onClick={() => setTab('report')}
                      className="w-full py-2.5 text-xs font-mono border border-primary/40 text-primary hover:bg-primary hover:text-primary-foreground rounded-sm transition-all">
                      {t('generateReport')}
                    </button>
                    {/* Live stage log for repairs, and the settled summary that
                        stays until the user dismisses it or starts another run. */}
                    {repairProgress.length > 0 && !repairConfirmOpen && (
                      <RepairProgressPanel
                        language={language}
                        progress={repairPacing}
                        running={repairing}
                        cancelling={repairCancelling}
                        durationMs={repairDurationMs}
                        onCancel={handleCancelRepair}
                        onClose={() => {
                          setRepairProgress([]);
                          setRepairDurationMs(null);
                        }}
                      />
                    )}
                    {repairVerification && repairVerificationText && (
                      <div
                        role="status"
                        className={`border rounded-sm p-3 text-[11px] font-mono leading-relaxed ${
                          repairVerification.accepted
                            ? 'border-emerald-500/30 bg-emerald-500/5 text-emerald-400/90'
                            : 'border-red-500/30 bg-red-500/5 text-red-400/90'
                        }`}
                      >
                        <div className="tracking-wider mb-1">
                          {repairVerificationText.title}
                        </div>
                        <div className="text-muted-foreground/70">{repairVerificationText.summary}</div>
                        {repairMethod && (
                          <div className="text-muted-foreground/50 mt-1">
                            {t('repairMethodLabel', { method: repairMethod })}
                          </div>
                        )}
                        {/* Numbers, not prose: the regression/improvement text
                            stays available for exports, but the panel compares
                            before → after so the change is checkable. */}
                        <RepairDiffTable
                          language={language}
                          verification={repairVerification}
                          identity={repairPolicyIdentity ?? undefined}
                        />
                      </div>
                    )}
                    <button onClick={handleRepairProcess} disabled={repairing}
                      className="w-full py-2.5 text-xs font-mono border border-border/40 text-muted-foreground hover:text-foreground hover:border-foreground/30 rounded-sm transition-all disabled:opacity-50">
                      {repairing ? '▋ ' + t('analyze') : t('analyzeRepair')}
                    </button>
                    <button onClick={handleAutoFixExport} disabled={repairing}
                      className="w-full py-2.5 text-xs font-mono border border-primary/40 text-primary hover:bg-primary hover:text-primary-foreground rounded-sm transition-all disabled:opacity-50">
                      {repairing ? t('repairAutoFixBusy') : t('repairAutoFixStl')}
                    </button>
                    <div className="flex items-stretch gap-2">
                      <button onClick={handleDownloadStl} title={t('cadDownloadStl')}
                        className="flex-1 h-9 inline-flex items-center justify-center border border-border/40 text-muted-foreground hover:text-foreground hover:border-foreground/30 rounded-sm text-xs font-mono transition-all">
                        STL
                      </button>
                      <button onClick={handleDownload3mf} title={t('meshDownload3mf')}
                        className="flex-1 h-9 inline-flex items-center justify-center border border-border/40 text-muted-foreground hover:text-foreground hover:border-foreground/30 rounded-sm text-xs font-mono transition-all">
                        3MF
                      </button>
                    </div>
                    {exportedRecordId && exportedRecordId === uploadedModel?.analysisRecordId && (
                      <ExportOutcomePrompt
                        recordId={exportedRecordId}
                        language={language}
                      />
                    )}
                  </div>
                )}

                {/* REPORT TAB */}
                {tab === 'report' && (
                  <div className="pt-1 space-y-4 relative">
                    {materialLoading && (
                      <div className="absolute inset-0 z-10 flex items-center justify-center bg-background/60 rounded-sm">
                        <div className="text-xs font-mono text-primary animate-pulse">&#x258b; {t('recalculating')}</div>
                      </div>
                    )}
                    {/* Batch overview — every loaded model, one glance; click a row to switch */}
                    {models.length > 1 && (
                      <BatchReport
                        models={models}
                        activeFileName={activeFileName}
                        onSelect={switchModel}
                        language={language}
                      />
                    )}
                    {/* Report first screen: the gate verdict + why + what it
                        costs, then the export actions. The generated prose
                        report is still here, but as the last disclosure rather
                        than the headline. */}
                    {quickReport && (
                      <div className="space-y-4 fade-up">
{unifiedAnalysis && (
  <ReportGenerator
    analysis={unifiedAnalysis}
    fileName={uploadedModel?.fileName ?? "model.stl"}
    language={language}
    expertReview={expertReview}
    production={productionFromUnified(unifiedAnalysis, material, language)}
    materialName={materialName}
    processId={materialFamily}
    versions={versions}
  />
)}
{unifiedAnalysis && (
  <ProductionCard
    analysis={unifiedAnalysis}
    material={material}
    language={language}
  />
)}
{unifiedAnalysis && (
  <Suspense fallback={null}>
    <CostCard
      unifiedAnalysis={unifiedAnalysis}
      material={material}
      language={language}
    />
  </Suspense>
)}
{unifiedAnalysis && (
  <Suspense fallback={null}>
    <PostProcessingCard
      unifiedAnalysis={unifiedAnalysis}
      material={material}
      language={language}
    />
  </Suspense>
)}
{unifiedAnalysis && (
  <Suspense fallback={null}>
    <SustainabilityCard
      unifiedAnalysis={unifiedAnalysis}
      material={material}
      language={language}
    />
  </Suspense>
)}

                        {/* Handoff CTA — the order flow starts where the
                            decision is made, not in an empty tab. */}
                        {uploadedModel && (
                          <div className="border border-primary/25 rounded-sm bg-primary/5 p-4 flex flex-wrap items-center justify-between gap-3">
                            <div className="min-w-0">
                              <div className="text-xs font-mono text-primary tracking-widest">{t('orderCtaTitle')}</div>
                              <div className="mt-1 text-[11px] font-mono text-muted-foreground/60 leading-relaxed">{t('orderCtaDesc')}</div>
                            </div>
                            <button
                              type="button"
                              onClick={() => setShowOrderForm(true)}
                              className="shrink-0 h-8 px-3 border border-primary/40 text-primary text-[11px] font-mono rounded-sm hover:bg-primary hover:text-primary-foreground transition-colors"
                            >
                              {t('orderCtaButton')}
                            </button>
                          </div>
                        )}

                        {/* Raw generated report — kept for copy/paste and for
                            parity with the PDF, but no longer the first thing
                            a reader has to parse. */}
                        <details className="border border-border rounded-sm bg-card">
                          <summary className="cursor-pointer px-4 py-3 text-xs font-mono text-primary tracking-widest select-none flex items-center justify-between">
                            <span>{t('analysisReport')}</span>
                            <span className="text-[10px] text-muted-foreground/40">{t('localEngine')}</span>
                          </summary>
                          <div className="px-4 pb-4">
                            {unifiedAnalysis && !isWallConfidenceTrusted(unifiedAnalysis.metrics.confidence) && (
                              <div className="mb-3 border border-amber-500/40 bg-amber-500/5 text-amber-400/90 rounded-sm px-3 py-2 text-xs font-mono">
                                {t('lowConfidenceBanner')}
                              </div>
                            )}
                            <pre className="text-xs font-mono text-foreground/80 whitespace-pre-wrap leading-relaxed">
                              {quickReport}
                            </pre>
                          </div>
                        </details>
                      </div>
                    )}
                    <PrintOutcomeCard
                      recordId={uploadedModel?.analysisRecordId ?? null}
                      language={language}
                    />
                    {/* AI interpretation — part of the report, read-only here
                        (the run control lives in the AGENTS tab) */}
                    {expertReview && (
                      <div className="border border-border rounded-sm bg-card p-4 fade-up">
                        <div className="flex items-center justify-between mb-2">
                          <span className="text-xs font-mono text-primary tracking-widest">{t('expertReview')}</span>
                          <span className="text-xs font-mono text-muted-foreground/40">{t('expertReviewAdvisory')}</span>
                        </div>
                        <div className="text-[13px] text-foreground/90 leading-relaxed">{expertReview.plain}</div>
                        {expertReview.findings.length > 0 && (
                          <ul className="mt-3 space-y-1.5">
                            {expertReview.findings.map((f: { severity: string; what: string; why?: string }, i: number) => (
                              <li key={i} className="text-xs text-muted-foreground/80 leading-relaxed">
                                <span className={`font-mono uppercase text-[10px] ${f.severity === 'high' ? 'text-red-400' : f.severity === 'medium' ? 'text-yellow-400' : 'text-emerald-400'}`}>
                                  {f.severity}
                                </span>{' '}
                                <span className="text-foreground/90">{f.what}</span>{f.why ? ` — ${f.why}` : ''}
                              </li>
                            ))}
                          </ul>
                        )}
                        {expertReview.actions.length > 0 && (
                          <ul className="mt-2 space-y-1">
                            {expertReview.actions.map((a: { do: string }, i: number) => (
                              <li key={i} className="text-xs text-muted-foreground/70 leading-relaxed">→ {a.do}</li>
                            ))}
                          </ul>
                        )}
                      </div>
                    )}
                  </div>
                )}

                {/* LOOP TAB */}
                {tab === 'loop' && unifiedAnalysis && (
                  <Suspense fallback={null}>
                    <LoopTab
                      unifiedAnalysis={unifiedAnalysis}
                      material={material}
                      language={language}
                      onNavigate={(target) => setTab(target)}
                    />
                  </Suspense>
                )}

                {/* AGENTS TAB */}
                {tab === 'agents' && (
                  <div className="!-mt-6 space-y-3">
                    {/* Live Floor — the agents' 3D office. This is the product's
                        identity surface: it shows WHAT the four agents are, not
                        just their numbers, so it leads the tab. */}
                    <AgentOfficeEntry t={t} language={language} variant="live" />

                    {/* Orientation also lives here, next to the optimisation
                        advice it competes with. Tabs unmount, so only one copy
                        is ever mounted; keeping both entries means the action
                        is never more than one click away. */}
                    {uploadedModel && (
                      <Suspense fallback={null}>
                        <OrientationPreviewPanel
                          model={uploadedModel}
                          material={material}
                          language={language}
                          onAccept={acceptOrientation}
                        />
                      </Suspense>
                    )}

                    {agentLoading && (
                      <div className="border border-primary/30 rounded-sm p-6 text-center">
                        <div className="text-xs font-mono text-primary animate-pulse mb-2">\u258b {t('multiAgentRunning')}</div>
                        <div className="text-xs text-muted-foreground/50">
                          {['geometry_analyst', 'printability_scorer', 'failure_predictor', 'optimization_advisor']
                            .map((id) => getAgentLabelLazy(id as AgentId, language))
                            .join(' \u2022 ')}
                        </div>
                        <div className="flex justify-center gap-2 mt-3">
                          {['geometry_analyst', 'printability_scorer', 'failure_predictor', 'optimization_advisor'].map(id => (
                            <div key={id} className="w-2 h-2 bg-primary/40 rounded-full animate-pulse" />
                          ))}
                        </div>
                      </div>
                    )}

                    {/* No agent result for the selected language. Never fall back to another
                        language's prose — name the language and offer an explicit re-run. */}
                    {!agentRun && !agentLoading && uploadedModel && (
                      <div className="border border-dashed border-border/50 rounded-sm p-4 space-y-3">
                        <div className="text-xs font-mono text-muted-foreground">
                          {hasForeignAgentRun
                            ? <>{t('agents')}{' \u00b7 '}{LANGUAGE_NAMES[language]}{' \u00b7 '}{t('verdictModuleUnavailable')}</>
                            : t('agents')}
                        </div>
                        {agentSlotPending[language] ? (
                          <div className="text-xs font-mono text-primary animate-pulse">{t('recalculating')}</div>
                        ) : (
                          <button
                            onClick={() => { void runAgentAnalysis(uploadedModel, material, { llm: false }); }}
                            className="text-xs font-mono px-4 py-2 border border-primary/30 text-primary hover:bg-primary/10 rounded-sm transition-all"
                          >
                            {t('regenerate')}
                          </button>
                        )}
                      </div>
                    )}

                    {agentRun && !agentLoading && (
                      <>
                        {/* Consensus Score — Jev Decision Engine */}
                        <div className="border border-border rounded-sm bg-card p-5">
                          <div className="text-center mb-4">
                            <div className="text-xs font-mono text-muted-foreground mb-2">{t('consensusScore')}</div>
                            <div className={`text-4xl font-mono font-bold ${
                              agentRun.consensus.verdict === 'pass' ? 'text-emerald-400'
                                : agentRun.consensus.verdict === 'warning' ? 'text-yellow-400'
                                : 'text-red-400'
                            }`}>
                              {agentRun.consensus.overallScore}
                              <span className="text-lg text-muted-foreground/40">/100</span>
                            </div>
                            <div className={`mt-1 text-xs font-mono uppercase ${
                              agentRun.consensus.verdict === 'pass' ? 'text-emerald-400'
                                : agentRun.consensus.verdict === 'warning' ? 'text-yellow-400'
                                : 'text-red-400'
                            }`}>
                              {agentRun.consensus.verdict === 'pass' ? t('verdictPass') : agentRun.consensus.verdict === 'warning' ? t('verdictWarning') : t('verdictFail')}
                            </div>
                            <div className="mt-2 text-[10px] font-mono text-muted-foreground/35">
                              {t('consensusWeightedNote')}
                            </div>
                          </div>

                          {/* Jev Decision Details */}
                          {agentRun.consensus.jev?.jevUsed ? (
                            <div className="space-y-3">
                              {/* Risk & Action Chips */}
                              <div className="flex flex-wrap justify-center gap-2">
                                {agentRun.consensus.jev.topRisk !== 'none' && (
                                  <span className="text-[10px] font-mono px-2 py-0.5 border rounded-sm text-orange-400 border-orange-400/30 bg-orange-400/5">
                                    {agentRun.consensus.jev.topRisk}
                                  </span>
                                )}
                                {agentRun.consensus.jev.primaryAction !== 'proceed' && (
                                  <span className="text-[10px] font-mono px-2 py-0.5 border rounded-sm text-cyan-400 border-cyan-400/30 bg-cyan-400/5">
                                    {agentRun.consensus.jev.primaryAction}
                                  </span>
                                )}
                              </div>

                              {/* Confidence & Metadata */}
                              <div className="grid grid-cols-3 gap-2 text-center">
                                <div className="border border-border/30 rounded-sm p-2">
                                  <div className="text-[10px] text-muted-foreground/50 mb-0.5">{t('agentsTab.confidence')}</div>
                                  <div className="text-xs font-mono text-primary">
                                    {Math.round(agentRun.consensus.jev.jevConfidence * 100)}%
                                  </div>
                                </div>
                                <div className="border border-border/30 rounded-sm p-2">
                                  <div className="text-[10px] text-muted-foreground/50 mb-0.5">{t('agentsTab.latency')}</div>
                                  <div className="text-xs font-mono text-primary">
                                    {agentRun.consensus.jev.jevLatencyMs}ms
                                  </div>
                                </div>
                                <div className="border border-border/30 rounded-sm p-2">
                                  <div className="text-[10px] text-muted-foreground/50 mb-0.5">{t('agentsTab.cost')}</div>
                                  <div className="text-xs font-mono text-primary">
                                    ${agentRun.consensus.jev.jevCostUsd.toFixed(4)}
                                  </div>
                                </div>
                              </div>
                            </div>
                          ) : (
                            <div className="text-center text-xs text-muted-foreground/50 mt-2">
                              {agentRun.analysisSource === 'llm' ? (
                                <span className="text-cyan-400">{t('deepAgentLlm')}</span>
                              ) : (
                                <><span className="text-primary">{t('deterministicEngine')}</span>{' \u2022 '}</>
                              )}
                              {agentRun.usedVision && <><span className="text-primary">{t('visionUsed')}</span>{' \u2022 '}</>}
                              {agentRun.consensus.agreementDelta < 10 ? t('strongAgreement') : t('moderateAgreement')}
                              {' \u2022 '}{agentRun.totalDurationMs}ms
                            </div>
                          )}
                        </div>

                        {/* Score methodology explanation — shown when both scores exist */}
                        {deepAgentRun && (
                          <details className="border border-border/30 rounded-sm bg-muted/5 p-3">
                            <summary className="text-xs font-mono text-muted-foreground/60 cursor-pointer hover:text-muted-foreground/80">
                              {t('scoreComparison')}
                            </summary>
                            <p className="mt-2 text-[10px] text-muted-foreground/50 leading-relaxed">
                              {t('scoreComparisonDesc')}
                            </p>
                          </details>
                        )}

                        {/* Jev Recalibration Indicator */}
                        {agentRun.recalibrations && agentRun.recalibrations.length > 0 && (
                          <div className="border border-cyan-400/30 rounded-sm bg-cyan-400/5 p-3">
                            <div className="text-[10px] font-mono text-cyan-400 mb-1">
                              JEV RECALIBRATION
                            </div>
                            {agentRun.recalibrations.map((recal: { agentId: string; originalScore: number; blendedScore: number; reason: string }) => (
                              <div key={recal.agentId} className="text-[10px] text-muted-foreground/70">
                                {getAgentLabelLazy(recal.agentId, language)}: {recal.originalScore} → {recal.blendedScore}
                                <span className="text-muted-foreground/40 ml-1">({recal.reason})</span>
                              </div>
                            ))}
                          </div>
                        )}

                        {/* Per-Agent Cards */}
                        {agentRun.results.map((result: { agentId: string; status: string; durationMs: number; verdict?: string; score?: number; explanation?: string; details?: Record<string, unknown> }) => (
                          <div key={result.agentId} className="border border-border rounded-sm bg-card p-4">
                            <div className="flex items-center justify-between mb-2">
                              <div>
                                <span className="text-xs font-mono text-primary">{getAgentLabelLazy(result.agentId, language)}</span>
                                <span className="ml-2 text-xs text-muted-foreground/50">{getAgentDescriptionLazy(result.agentId, language)}</span>
                              </div>
                              <div className="flex items-center gap-2">
                                <span className={`text-xs font-mono px-2 py-0.5 border rounded-sm ${
                                  result.verdict === 'pass' ? 'text-emerald-400 border-emerald-400/30 bg-emerald-400/5'
                                    : result.verdict === 'warning' ? 'text-yellow-400 border-yellow-400/30 bg-yellow-400/5'
                                    : 'text-red-400 border-red-400/30 bg-red-400/5'
                                }`}>{result.verdict === 'pass' ? t('verdictPass') : result.verdict === 'warning' ? t('verdictWarning') : result.verdict === 'fail' ? t('verdictFail') : t('verdictInconclusive')}</span>
                                <span className="text-xs font-mono text-muted-foreground">{Math.round(result.score ?? 0)}</span>
                              </div>
                            </div>
                            <div className="flex items-center gap-2 mb-2">
                              <div className="flex-1 h-1 bg-muted rounded-full overflow-hidden">
                                <div className={`h-full rounded-full transition-all ${
                                  (result.score ?? 0) >= 70 ? 'bg-emerald-400'
                                    : (result.score ?? 0) >= 40 ? 'bg-yellow-400'
                                    : 'bg-red-400'
                                }`} style={{ width: `${result.score ?? 0}%` }} />
                              </div>
                              <span className="text-xs text-muted-foreground/50">{result.durationMs}ms</span>
                            </div>
                            <pre className="text-xs text-muted-foreground whitespace-pre-wrap font-mono leading-relaxed max-h-32 overflow-y-auto">
                              {result.explanation}
                            </pre>
                          </div>
                        ))}

                        {/* Voting Records */}
                        <details className="border border-border rounded-sm bg-card/50 p-3 cursor-pointer">
                          <summary className="text-xs font-mono text-muted-foreground">{translate(CONTENT, 'agent.votingRecord', language)}</summary>
                          <div className="mt-2 space-y-1">
                            {agentRun.votingRecords.map((record: { agentId: string; vote: string; confidence: number; weight: number; adjustedScore: number; initialScore: number }) => (
                              <div key={record.agentId} className="flex justify-between text-xs font-mono text-muted-foreground/70">
                                <span>{getAgentLabelLazy(record.agentId, language)}</span>
                                <span>{translate(CONTENT, 'agent.weight', language)}: {(record.weight * 100).toFixed(0)}% | {translate(CONTENT, 'agent.score', language)}: {record.adjustedScore !== record.initialScore ? `${Math.round(record.initialScore)} → ${Math.round(record.adjustedScore)}` : Math.round(record.adjustedScore)} | {translate(CONTENT, 'agent.confidence', language)}: {(record.confidence * 100).toFixed(0)}%</span>
                              </div>
                            ))}
                          </div>
                        </details>


                        {/* Optimize Button */}
                        {uploadedModel && agentRun.results.some((r: { agentId: string }) => r.agentId === 'optimization_advisor') && (
                          <OptimizeButton
                            geometry={uploadedModel.geometry}
                            suggestions={optSuggestions}
                            markers={agentMarkers}
                            originalFileName={uploadedModel.fileName}
                            language={language}
                          />
                        )}

                        <div className="border border-dashed border-border/50 rounded-sm p-4 space-y-3">
                          <div>
                            <div className="text-xs font-mono text-muted-foreground">{t('deepAnalysis')}</div>
                            <div className="mt-1 text-xs text-muted-foreground/60">{t('deepAnalysisAdvisory')}</div>
                          </div>
                          {!deepAgentRun && (
                            deepAnalysisLoading && deepRunningLang === language ? (
                              <div className="space-y-3">
                                <div className="flex items-center gap-2 text-xs font-mono text-cyan-400/80">
                                  <span className="inline-block h-2 w-2 animate-pulse rounded-full bg-cyan-400" />
                                  {deepSteps.length === 0
                                    ? t('deepAnalysisDesc')
                                    : t('deepAnalysisStep').replace('{n}', String(Math.min(deepSteps.length + 1, 5)))}
                                </div>
                                {deepSteps.map((step) => (
                                  <div key={step.index} className="text-xs">
                                    <div className="font-mono text-cyan-400/70">
                                      {t('deepAnalysisStep').replace('{n}', String(step.index + 1))} · {step.label}
                                    </div>
                                    <pre className="mt-0.5 whitespace-pre-wrap font-mono leading-relaxed text-muted-foreground/50 line-clamp-3">
                                      {step.raw.length > 600 ? `${step.raw.slice(0, 600)}…` : step.raw}
                                    </pre>
                                  </div>
                                ))}
                              </div>
                            ) : (
                              <div className="space-y-2">
                                {hasForeignDeepRun && (
                                  <div className="text-xs font-mono text-muted-foreground">
                                    {LANGUAGE_NAMES[language]}{' \u00b7 '}{t('verdictModuleUnavailable')}
                                  </div>
                                )}
                                {deepError && <div className="text-xs font-mono text-red-400">{deepError}</div>}
                                <button
                                  onClick={() => {
                                    if (!user) { setShowAccountModal(true); return; }
                                    if (uploadedModel) void runDeepAnalysisIfConfigured(uploadedModel, material);
                                  }}
                                  disabled={(deepAnalysisLoading && deepRunningLang === language) || !user}
                                  className="text-xs font-mono px-4 py-2 border border-primary/30 text-primary hover:bg-primary/10 rounded-sm transition-all disabled:opacity-40"
                                >
                                  {user ? t('deepAnalysisRun') : t('signInToDeepAnalysis')}
                                </button>
                              </div>
                            )
                          )}
                          {deepAgentRun && (
                            <details className="text-xs text-muted-foreground" open>
                              <summary className="cursor-pointer font-mono text-cyan-400">
                                {t('deepAnalysisScore')}: {deepAgentRun.consensus.overallScore}/100
                              </summary>
                              <pre className="mt-3 whitespace-pre-wrap font-mono leading-relaxed text-muted-foreground/80">
                                {deepAgentRun.consensus.summary}
                              </pre>
                            </details>
                          )}
                        </div>
                      </>
                    )}

                    {/* Expert LLM review — always visible when AGENTS tab is active */}
                    <ExpertReviewPanel
                      model={modelData}
                      material={material}
                      objectContext={objectContext}
                      onReviewChange={(review: any) => {
                        // The panel reports per-language results; keep them in the slot for the
                        // language it was generated in so switching never surfaces stale prose.
                        const slotLanguage = languageRef.current;
                        setExpertReviewSlots((prev) => ({ ...prev, [slotLanguage]: review }));
                      }}
                      materialMetrics={(() => {
                        const resin = unifiedAnalysis?.resin?.result;
                        const fgf = unifiedAnalysis?.fgf?.result;
                        const pbf = unifiedAnalysis?.pbf?.result;
                        const concrete = unifiedAnalysis?.concrete?.result;
                        if (objectContext === 'liquid-cooling' && unifiedAnalysis) {
                          const lc = liquidCoolingFromUnified(unifiedAnalysis, language);
                          if (lc) return `LiquidCooling: leakRisk: ${(lc.leakRisk * 100).toFixed(0)}%, channelRisk: ${(lc.channelRisk * 100).toFixed(0)}%, heatExchangeProxy: ${(lc.heatExchangeProxy * 100).toFixed(0)}%, pressureWallMin: ${lc.pressureWall.minThicknessMm ?? 'n/a'}mm, threshold: ${lc.pressureWall.thresholdMm}mm`;
                        }
                        if (resin) return `Shells: ${resin.shellCount}, enclosedCavity: ${resin.enclosedCavity}, islands: ${resin.islandCount}, suctionRisk: ${(resin.suctionRisk * 100).toFixed(0)}%, overCureRisk: ${(resin.cureRisk * 100).toFixed(0)}%, orientation: ${resin.orientation}`;
                        if (fgf) return `PartScale: ${fgf.partScale}, maxDim: ${fgf.maxDimMm}mm, warpageRisk: ${(fgf.warpageRisk * 100).toFixed(0)}%, delaminationRisk: ${(fgf.delaminationRisk * 100).toFixed(0)}%, slenderness: ${fgf.slenderness.toFixed(2)}, orientation: ${fgf.orientation}`;
                        if (pbf) return `Kind: ${pbf.kind}, powderTrap: ${pbf.powderTrap}, largestFlatPlate: ${pbf.largestFlatPlateMm2}mm2, overhangRatio: ${(pbf.overhangRatio * 100).toFixed(0)}%, distortionRisk: ${(pbf.distortionRisk * 100).toFixed(0)}%, selfSupporting: ${pbf.selfSupporting}, orientation: ${pbf.orientation}`;
                        if (concrete) return `Concrete: featureResolutionRisk: ${(concrete.featureResolutionRisk * 100).toFixed(0)}%, overhangSagRisk: ${(concrete.overhangSagRisk * 100).toFixed(0)}%, crackRisk: ${(concrete.crackRisk * 100).toFixed(0)}%, printTimeHours: ${concrete.printTimeHours}`;
                        if (material.technology === 'eco' && unifiedAnalysis?.eco?.result) {
                          const eco = unifiedAnalysis.eco.result;
                          return `Eco: moistureRisk: ${(eco.moistureRisk * 100).toFixed(0)}%, degradationRisk: ${(eco.degradationRisk * 100).toFixed(0)}%, brittlenessRisk: ${(eco.brittlenessRisk * 100).toFixed(0)}%`;
                        }
                        return undefined;
                      })()}
                      language={language}
                      canRun={!!user || hasAnyKey()}
                      onNeedAuth={() => setShowAccountModal(true)}
                    />
                  </div>
                )}

                {/* CAUSALITY TAB */}
                {tab === 'causality' && (
                  <Suspense fallback={<div className="pt-6 text-xs font-mono text-primary animate-pulse">▋ {t('loading3d')}</div>}>
                    <div className="pt-1 space-y-4">
                      <CausalityPanel graph={causalityGraph} selectedId={selectedEventId} onSelect={setSelectedEventId} language={language} />
                      <div className="border-t border-border/20 my-2" />
                      {patternMatches.length > 0 && (
                        <PatternMemoryPanel
                          matches={patternMatches}
                          selectedPatternId={selectedPatternId}
                          onSelectPattern={setSelectedPatternId}
                          language={language}
                        />
                      )}
                      <div className="border-t border-border/20 my-2" />
                      <GeometrySuggestionPanel
                        suggestions={counterfactualSuggestions}
                        selectedSuggestionId={selectedSuggestionId}
                        onSelectSuggestion={setSelectedSuggestionId}
                        language={language}
                        downloadingId={downloadingId}
                        recalcMap={recalcMap}
                        onRecalc={async (sug) => {
                          if (!uploadedModel?.geometry) { toast.error('No model loaded'); return }
                          try {
                            const { recalcAfterRepair } = await import('@/lib/meshRepair')
                            const res = await recalcAfterRepair(uploadedModel.geometry, sug as any)
                            setRecalcMap(prev => new Map(prev).set(sug.id, res))
                          } catch (e) {
                            toast.error(e instanceof Error ? e.message : String(e))
                          }
                        }}
                        onDownload={async (sug) => {
                          if (!uploadedModel?.geometry) { toast.error('No model loaded'); return }
                          setDownloadingId(sug.id)
                          try {
                            const { downloadRepairedStl } = await import('@/lib/meshRepair')
                            const { fileName, triangleCount, blobSize } = downloadRepairedStl(uploadedModel.geometry, sug as any, uploadedModel.fileName)
                            toast.success(`Repaired STL downloaded: ${fileName} · ${triangleCount} tris · ${(blobSize/1024).toFixed(1)}KB`)
                          } catch (e) {
                            toast.error(e instanceof Error ? e.message : String(e))
                          } finally {
                            setDownloadingId(null)
                          }
                        }}
                      />
                    </div>
                  </Suspense>
                )}

                {/* ORDERS TAB */}
                {tab === 'orders' && (
                  <div className="pt-1 space-y-4">
                    {/* Create Order button */}
                    {uploadedModel ? (
                      <button
                        onClick={() => setShowOrderForm(true)}
                        className="w-full py-2.5 text-xs font-mono border border-cyan-400/40 text-cyan-400 hover:bg-cyan-400 hover:text-black rounded-sm transition-all"
                      >
                        + Create Order
                      </button>
                    ) : orders.orders.length === 0 && (
                      <div className="text-center py-8 text-xs font-mono text-muted-foreground/40">
                        Upload a model first, then create an order.
                      </div>
                    )}
                    <Suspense fallback={null}>
                      <OrderListView
                        orders={orders.orders}
                        language={language}
                        onSelectOrder={(id) => toast.info(id)}
                        onUpdateStatus={orders.updateStatus}
                        onDeleteOrder={orders.deleteOrder}
                        onDeleteOrders={orders.deleteOrders}
                      />
                    </Suspense>
                    <div className="border-t border-border/20 pt-4">
                      <Suspense fallback={null}>
                        <PriceListManager language={language} />
                      </Suspense>
                    </div>
                  </div>
                )}

              </div>
            )}

            {/* Empty state — the drop zone above already prompts the upload.
                Features sit lower with breathing room in between; the middle
                stays open for future content. The Live Floor entry leads the
                feature list (it is the only live, non-AI-key feature). */}
            {!uploadedModel && (
              <div className="mt-6 space-y-3">
                {recentProjects.length > 0 && (
                  <div className="border border-border rounded-sm bg-card p-3">
                    <div className="mb-2 text-[10px] font-mono tracking-widest text-muted-foreground/45">
                      {t('recentProjects')}
                    </div>
                    <ul className="space-y-1.5">
                      {recentProjects.map((p) => (
                        <li key={p.id} className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[11px] font-mono">
                          <span className="min-w-0 flex-1 truncate text-foreground/75" title={p.fileName}>{p.fileName}</span>
                          <span className="shrink-0 tabular-nums text-muted-foreground/40">
                            {new Date(p.savedAt).toLocaleString(DATE_LOCALES[language], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })}
                          </span>
                          <span className={`shrink-0 ${p.snapshot.isWatertight ? 'text-emerald-400/60' : 'text-red-400/55'}`}>
                            {p.snapshot.minWallMm != null ? `${p.snapshot.minWallMm.toFixed(2)}mm` : '—'}
                          </span>
                          <button
                            type="button"
                            onClick={() => { void resumeProject(p.id); }}
                            className="shrink-0 h-6 px-2 border border-primary/40 text-primary rounded-sm text-[10px] hover:bg-primary hover:text-primary-foreground transition-colors"
                          >
                            {t('recentResume')}
                          </button>
                          <button
                            type="button"
                            onClick={() => { void forgetProject(p.id); }}
                            title={t('recentRemove')}
                            className="shrink-0 h-6 w-6 border border-border/50 text-muted-foreground/40 rounded-sm hover:text-red-400/80 hover:border-red-400/40 transition-colors"
                          >
                            ×
                          </button>
                        </li>
                      ))}
                    </ul>
                  </div>
                )}
                {/* Identity before capability list: the Live Floor says what
                    this product IS; the feature list says what it does. */}
                <AgentOfficeEntry t={t} language={language} variant="hero" />
                <FeaturesSection t={t} onNavigate={handleFeatureNavigate} />
              </div>
            )}

          </div>
        </div>
        </div>

        {/* Fixed footer — stays at bottom, never scrolls */}
        <div className="fixed bottom-0 left-0 right-0 z-10 px-2 py-2 border-t border-border/30 text-xs text-muted-foreground/20 font-mono text-center flex flex-wrap items-center justify-center gap-x-4 gap-y-1 bg-background/80 backdrop-blur-sm">
          <span>{t('copyrightNotice')}</span>
          <button onClick={() => setShowPrivacy(true)} className="hover:text-muted-foreground transition-colors">
            {t('privacyTitle')}
          </button>
        </div>
      </div>}
      </Suspense>

      {/* New Feature Components */}
      <PrintDashboard
        isOpen={showPrintDashboard}
        onClose={() => setShowPrintDashboard(false)}
      />
      <YieldPanel
        isOpen={showYieldPanel}
        onClose={() => setShowYieldPanel(false)}
        language={language}
      />
      <AgentExecutionGraph
        isVisible={showAgentGraph}
        onClose={() => setShowAgentGraph(false)}
        language={language}
      />
    </div>
    </PrintPlaybackProvider>
  );
}
