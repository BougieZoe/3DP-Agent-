import { useCallback, useEffect, useMemo, useRef, useState, memo } from "react";
import { Canvas, useThree } from "@react-three/fiber";
import { Grid, OrbitControls, PerspectiveCamera, Environment } from "@react-three/drei";
import * as THREE from "three";
import { COLORS } from "@/lib/visualLanguage";
import {
  Download,
  RotateCcw,
  Sparkles,
  Maximize2,
  RefreshCw,
  AlertTriangle,
  CheckCircle2,
  XCircle,
  ChevronDown,
  ChevronRight,
  FileText,
  Search,
  Wrench,
  Ruler,
  Settings2,
  Box,
  Square,
  Wand2,
} from "lucide-react";
import { createAdapterChain, createContractAdapter, createLocalBridgeAdapter, generateDesign } from "@/design/generator";
import { cadClient } from "@/lib/cadClient";
import { parseSTL } from "@/lib/stlParser";
import { formatVolume } from "@/lib/volumeDisplay";
import type { UnifiedAnalysis } from "@/analysis";
import { getAPIKeys, getActiveProvider } from "@/lib/apiKeys";
import type { AIProvider } from "@/lib/apiKeys";
import { useMaterial } from "@/contexts/MaterialContext";
import { useIsMobile } from "@/hooks/useMobile";
import { getTranslation, translations } from "@/lib/i18n";
import type { Language } from "@/lib/i18n";

type TKey = keyof (typeof translations)['en'];
import type { CADConfidenceReport, CADRunRecord, ImprovementResult, Issue as ConfidenceIssue, RepairSuggestion, GenerationQuality } from "@/cad-confidence";
import { CAD_MATERIALS, getCADMaterialPreset, createCADMaterial, type CADMaterialPreset } from "@/lib/cadMaterials";
import { applySuggestions } from "@/lib/geometryEditor";
import { optimizeDesign, type OptimizationDecision } from "@/agents/designOptimizer";
import { DynamicParamsPanel } from "./cad/DynamicParamsPanel";
import { parseParamsFromSource, sliderBounds } from "@/lib/cadParams";
import { runCadAnalysis } from "@/lib/cadAnalysis";
import { geometryToThreeMf } from "@/lib/threeMf";
import { composeFixPlan, evaluateConvergence } from "@/lib/autoFixAgent";

const LLM_CONFIGS: Record<string, { baseUrl: string; model: string }> = {
  openai:   { baseUrl: 'https://api.openai.com/v1',            model: 'gpt-4o' },
  deepseek: { baseUrl: 'https://api.deepseek.com/v1',          model: 'deepseek-chat' },
  kimi:     { baseUrl: 'https://api.moonshot.cn/v1',           model: 'kimi-k3' },
  fireworks:{ baseUrl: 'https://api.fireworks.ai/inference/v1', model: 'accounts/fireworks/models/deepseek-v4-pro' },
  zhipu:    { baseUrl: 'https://open.bigmodel.cn/api/paas/v4', model: 'glm-4.7' },
};

/**
 * Build the ordered LLM candidate list for source authoring: the active
 * provider first, then every other configured OpenAI-compatible provider with
 * a saved key. The bridge walks this list with a circuit breaker, so a
 * quota-limited provider fails over instead of failing the whole generation.
 */
function buildLlmCandidates(): Array<{ baseUrl: string; apiKey: string; model: string }> {
  const keys = getAPIKeys();
  const active = getActiveProvider();
  const order = active ? [active, ...Object.keys(LLM_CONFIGS).filter((p) => p !== active)] 
    : Object.keys(LLM_CONFIGS);
  const candidates: Array<{ baseUrl: string; apiKey: string; model: string }> = [];
  for (const provider of order) {
    const key = keys[provider as AIProvider];
    const cfg = LLM_CONFIGS[provider];
    if (key && cfg) {
      candidates.push({ baseUrl: cfg.baseUrl, apiKey: key, model: cfg.model });
    }
  }
  return candidates;
}

// Whole-request budget (LLM source authoring + build123d execution). Must be
// ≥ the bridge's LLM_TIMEOUT_MS (90s) so the client never aborts first.
const CAD_GENERATE_TIMEOUT_MS = 180_000;
// Cap the recent-design rail so run history can't grow unbounded.
const MAX_RUN_HISTORY = 30;

interface FallbackEntry { source: string; summary: string }

const FALLBACK_SOURCES: Record<string, FallbackEntry> = {
  '100mm flange': {
    source: `from build123d import *
import math
# PARAM outer "Outer Diameter" mm 10 500 1
# PARAM inner "Inner Diameter" mm 5 400 1
# PARAM thick "Thickness" mm 1 50 1
# PARAM holes "Holes" 0 50 1
# PARAM bolt_r "Bolt Circle Radius" mm 5 200 1
# PARAM bolt_d "Bolt Diameter" mm 2 20 1
def gen_step():
    outer = 100; inner = 50; thick = 10; holes = 8; bolt_r = 38; bolt_d = 6
    ring = Circle(outer / 2) - Circle(inner / 2)
    body = extrude(ring, thick)
    for i in range(holes):
        a = 2 * math.pi * i / holes
        hole = Pos(bolt_r * math.cos(a), bolt_r * math.sin(a)) * Circle(bolt_d / 2)
        body -= extrude(hole, thick)
    return body`,
    summary: '100mm flange, 8 bolt holes, parametric'
  },
  'sports car concept': {
    source: `from build123d import *
# PARAM body_w "Body Width" mm 50 500 1
# PARAM body_h "Body Height" mm 20 200 1
# PARAM body_d "Body Depth" mm 20 200 1
# PARAM cabin_h "Cabin Height" mm 10 100 1
# PARAM tire_r "Tire Radius" mm 3 30 1
# PARAM wheel_offset "Wheel Offset" mm 20 100 1
def gen_step():
    body_w = 180; body_h = 70; body_d = 40; cabin_h = 25; tire_r = 10; wheel_offset = 55
    body = Box(body_w, body_h, body_d, align=(Align.CENTER, Align.CENTER, Align.MIN))
    cabin = Pos(0, 0, 40) * Box(100, 50, cabin_h, align=(Align.CENTER, Align.CENTER, Align.MIN))
    roof = Pos(0, 0, 65) * Box(60, 40, 20, align=(Align.CENTER, Align.CENTER, Align.MIN))
    body += cabin + roof
    wheels = Cylinder(radius=tire_r, height=12, align=(Align.CENTER, Align.CENTER, Align.CENTER))
    body += Pos(-wheel_offset, -30, 5) * wheels + Pos(wheel_offset, -30, 5) * wheels + Pos(-wheel_offset, 30, 5) * wheels + Pos(wheel_offset, 30, 5) * wheels
    spoiler = Pos(0, -30, 60) * Box(50, 5, 8, align=(Align.CENTER, Align.CENTER, Align.MIN))
    body += spoiler
    return body`,
    summary: 'Low-poly sports car concept'
  },
  'architectural tower': {
    source: `from build123d import *
# PARAM base_w "Base Width" mm 20 200 1
# PARAM base_h "Base Height" mm 2 30 1
# PARAM tower_w "Tower Width" mm 10 100 1
# PARAM tower_h "Tower Height" mm 20 200 1
# PARAM spire_r1 "Spire Base Radius" mm 2 30 1
# PARAM spire_h "Spire Height" mm 5 50 1
# PARAM mid_w "Mid Section Width" mm 10 80 1
# PARAM window_w "Window Width" mm 5 40 1
# PARAM fillet_r "Fillet Radius" mm 0.5 10 0.5
def gen_step():
    base_w = 60; base_h = 10; tower_w = 30; tower_h = 80; spire_r1 = 10; spire_h = 20; mid_w = 40; window_w = 25; fillet_r = 2
    base = Box(base_w, base_w, base_h, align=(Align.CENTER, Align.CENTER, Align.MIN))
    tower = Pos(0, 0, base_h) * Box(tower_w, tower_w, tower_h, align=(Align.CENTER, Align.CENTER, Align.MIN))
    mid = Pos(0, 0, base_h + tower_h - 10) * Box(mid_w, mid_w, 10, align=(Align.CENTER, Align.CENTER, Align.MIN))
    spire = Pos(0, 0, base_h + tower_h + 10) * Cone(spire_r1, 2, spire_h, align=(Align.CENTER, Align.CENTER, Align.MIN))
    windows = Pos(0, 0, base_h + 5) * Box(window_w, 3, tower_h - 10, align=(Align.CENTER, Align.CENTER, Align.CENTER))
    body = base + tower + mid + spire
    body -= windows
    body = fillet(body.edges().group_by(Axis.Z)[0], radius=fillet_r)
    return body`,
    summary: 'Architectural massing tower'
  },
  'simplified human figure': {
    source: `from build123d import *
# PARAM torso_w "Torso Width" mm 10 80 1
# PARAM torso_h "Torso Height" mm 20 100 1
# PARAM torso_d "Torso Depth" mm 5 40 1
# PARAM head_r "Head Radius" mm 5 25 1
# PARAM arm_l "Arm Length" mm 15 60 1
# PARAM arm_w "Arm Width" mm 3 15 1
# PARAM leg_l "Leg Length" mm 10 60 1
# PARAM leg_w "Leg Width" mm 3 15 1
def gen_step():
    torso_w = 30; torso_d = 20; torso_h = 50; head_r = 12; arm_l = 35; arm_w = 10; leg_l = 30; leg_w = 10
    torso = Box(torso_w, torso_d, torso_h, align=(Align.CENTER, Align.CENTER, Align.MIN))
    head = Pos(0, 0, torso_h) * Sphere(head_r)
    arm1 = Pos(-20, 0, torso_h - 20) * Box(arm_w, 8, arm_l, align=(Align.CENTER, Align.CENTER, Align.CENTER))
    arm2 = Pos(20, 0, torso_h - 20) * Box(arm_w, 8, arm_l, align=(Align.CENTER, Align.CENTER, Align.CENTER))
    leg1 = Pos(-8, 0, 0) * Box(leg_w, 10, leg_l, align=(Align.CENTER, Align.CENTER, Align.MIN))
    leg2 = Pos(8, 0, 0) * Box(leg_w, 10, leg_l, align=(Align.CENTER, Align.CENTER, Align.MIN))
    body = torso + head + arm1 + arm2 + leg1 + leg2
    return body`,
    summary: 'Simplified human figure (low-poly)'
  },
  'japanese house': {
    source: `from build123d import *
# PARAM house_w "House Width" mm 40 200 1
# PARAM house_d "House Depth" mm 30 150 1
# PARAM wall_h "Wall Height" mm 10 60 1
# PARAM roof_r1 "Roof Base Radius" mm 20 80 1
# PARAM door_w "Door Width" mm 5 20 1
# PARAM door_h "Door Height" mm 10 40 1
# PARAM window_w "Window Width" mm 3 20 1
# PARAM window_h "Window Height" mm 5 30 1
# PARAM chimney_w "Chimney Width" mm 3 15 1
# PARAM chimney_h "Chimney Height" mm 10 40 1
def gen_step():
    house_w = 80; house_d = 60; wall_h = 25; roof_r1 = 50; door_w = 10; door_h = 20; window_w = 8; window_h = 10; chimney_w = 6; chimney_h = 20
    base = Box(house_w, house_d, 5, align=(Align.CENTER, Align.CENTER, Align.MIN))
    walls = Pos(0, 0, 5) * Box(70, 50, wall_h, align=(Align.CENTER, Align.CENTER, Align.MIN))
    roof_base = Pos(0, 0, 5 + wall_h) * Box(80, 55, 3, align=(Align.CENTER, Align.CENTER, Align.MIN))
    roof = Pos(0, 0, 8 + wall_h) * Cone(roof_r1, 10, 20, align=(Align.CENTER, Align.CENTER, Align.MIN))
    door = Pos(0, -16, 5) * Box(door_w, 20, door_h, align=(Align.CENTER, Align.CENTER, Align.MIN))
    window1 = Pos(-15, -16, 15) * Box(window_w, window_w, window_h, align=(Align.CENTER, Align.CENTER, Align.CENTER))
    window2 = Pos(15, -16, 15) * Box(window_w, window_w, window_h, align=(Align.CENTER, Align.CENTER, Align.CENTER))
    chimney = Pos(25, 10, 5 + wall_h) * Box(chimney_w, chimney_w, chimney_h, align=(Align.CENTER, Align.CENTER, Align.MIN))
    body = base + walls + roof_base + roof + chimney
    body -= door + window1 + window2
    return body`,
    summary: 'Simplified Japanese-style house'
  }
};

const STARTER_EXAMPLES: Record<Language, string[]> = {
  en: [
    "Create a 60mm x 45mm mounting plate with four 5mm holes and rounded corners",
    "Make a flange, outer diameter 100mm, inner diameter 50mm, 8 bolt holes",
    "Create a small cabinet, width 500mm depth 400mm height 600mm, two drawers",
  ],
  ja: [
    "60mm x 45mm の取付プレート、5mm穴を4つ、角丸",
    "外径100mm、内径50mm、8個のボルト穴があるフランジ",
    "幅500mm、奥行400mm、高さ600mm、引き出し2段の小さな棚",
  ],
  zh: [
    "做一个60mm x 45mm的安装板，四个5mm孔，边角圆角",
    "做一个法兰盘，外径100mm，内径50mm，8个螺栓孔",
    "创建一个小柜子，宽500mm，深400mm，高600mm，两个抽屉",
  ],
};

// Exact-match template lookup (not fuzzy — kept deliberately narrow so we never
// route a prompt to a conceptually-wrong canned design).
function findTemplateFallback(prompt: string): { source: string; summary: string; matched: string | null } {
  const lower = prompt.toLowerCase();
  const exact = FALLBACK_SOURCES[lower];
  if (exact) return { ...exact, matched: lower };
  return { source: '', summary: '', matched: null };
}

function downloadBlob(filename: string, blob: Blob) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

interface Stage {
  id: string;
  label: string;
  status: 'pending' | 'running' | 'done' | 'error';
  elapsedMs: number;
}

function StageRow({ stage }: { stage: Stage }) {
  const icon = stage.status === 'done' ? '✓' : stage.status === 'error' ? '✗' : stage.status === 'running' ? '◌' : '·';
  const color = stage.status === 'done' ? 'text-emerald-400' : stage.status === 'error' ? 'text-red-400' : stage.status === 'running' ? 'text-primary' : 'text-muted-foreground/30';
  return (
    <div className="flex items-center gap-2 text-[13px] font-mono">
      <span className={`${color} w-4 text-center`}>{icon}</span>
      <span className={`${color} ${stage.status === 'pending' ? 'opacity-30' : ''}`}>{stage.label}</span>
      {stage.elapsedMs > 0 && <span className="text-muted-foreground/40 tabular-nums">({stage.elapsedMs}ms)</span>}
    </div>
  );
}

function scoreColor(score: number): string {
  if (score >= 80) return COLORS.verdict.passCSS;
  if (score >= 50) return COLORS.verdict.warnCSS;
  return COLORS.verdict.failCSS;
}

function verdictColor(verdict: string): string {
  if (verdict === 'PASS') return COLORS.verdict.passCSS;
  if (verdict === 'WARN') return COLORS.verdict.warnCSS;
  return COLORS.verdict.failCSS;
}

function verdictBg(verdict: string): string {
  if (verdict === 'PASS') return 'bg-emerald-500/15';
  if (verdict === 'WARN') return 'bg-amber-500/15';
  return 'bg-red-500/15';
}

/* ─── 3D Preview ─── */

// Only creases sharper than ~60° are stroked. Round bores are tessellated into
// shallow facets, so this picks out hole rims, fillets and the silhouette while
// ignoring the triangulation itself.
const PREVIEW_OUTLINE_ANGLE = Math.PI / 3;
const PREVIEW_OUTLINE_NAME = "__previewOutline";

const PreviewMesh = memo(function PreviewMesh({ geometry, preset, fitKey }: { geometry: THREE.BufferGeometry | null; preset: CADMaterialPreset; fitKey: number }) {
  const meshRef = useRef<THREE.Mesh>(null);
  const { camera } = useThree();
  const initialFitDone = useRef(false);

  // Center mesh at origin when geometry changes (regeneration-safe)
  useEffect(() => {
    if (!geometry || !meshRef.current) return;
    const box = new THREE.Box3().setFromObject(meshRef.current);
    const center = new THREE.Vector3();
    box.getCenter(center);
    meshRef.current.position.sub(center);
  }, [geometry]);

  // Full camera fit: only on very first geometry load
  useEffect(() => {
    if (initialFitDone.current || !geometry || !meshRef.current) return;
    const box = new THREE.Box3().setFromObject(meshRef.current);
    const size = new THREE.Vector3();
    const center = new THREE.Vector3();
    box.getSize(size);
    box.getCenter(center);
    meshRef.current.position.sub(center);
    const maxDim = Math.max(size.x, size.y, size.z, 1);
    const dist = maxDim * 1.8;
    camera.position.set(dist * 0.6, dist * 0.5, dist);
    camera.lookAt(0, 0, 0);
    camera.updateProjectionMatrix();
    initialFitDone.current = true;
  }, [geometry, camera]);

  // Manual Fit View button
  useEffect(() => {
    if (fitKey === 0 || !geometry || !meshRef.current) return;
    const box = new THREE.Box3().setFromObject(meshRef.current);
    const size = new THREE.Vector3();
    const center = new THREE.Vector3();
    box.getSize(size);
    box.getCenter(center);
    meshRef.current.position.sub(center);
    const maxDim = Math.max(size.x, size.y, size.z, 1);
    const dist = maxDim * 1.8;
    camera.position.set(dist * 0.6, dist * 0.5, dist);
    camera.lookAt(0, 0, 0);
    camera.updateProjectionMatrix();
  }, [fitKey]);

  const mesh = useMemo(() => {
    if (!geometry) return null;
    const mat = createCADMaterial(preset);
    // The STL parser dedupes vertices so analysis gets a watertight topology, so
    // runCadAnalysis()'s computeVertexNormals() averages normals across hole
    // rims and bores read as solid. Flat shading uses face normals instead and
    // keeps bores, fillets and sharp edges legible.
    mat.flatShading = true;
    mat.needsUpdate = true;
    const m = new THREE.Mesh(geometry, mat);
    m.castShadow = true;

    // Outline overlay, parented to the mesh so it inherits the re-centering
    // transform applied below instead of drifting on its own.
    const outline = new THREE.LineSegments(
      new THREE.EdgesGeometry(geometry, PREVIEW_OUTLINE_ANGLE),
      new THREE.LineBasicMaterial({
        color: COLORS.cadViewport.ambient,
        transparent: true,
        // 0.6 measured at only +11/255 luminance over an 1px stroke, which reads
        // as noise at fit-view zoom. 0.95 keeps the same pixel footprint while
        // lifting contrast ~56%, so rims stay legible without glowing.
        opacity: 0.95,
      }),
    );
    outline.name = PREVIEW_OUTLINE_NAME;
    outline.raycast = () => {}; // pointer picking stays on the solid body
    m.add(outline);
    return m;
  }, [geometry, preset]);

  // The outline owns GPU resources that the shared geometry/material do not, so
  // release them together with the mesh they hang off.
  useEffect(() => {
    if (!mesh) return;
    return () => {
      const outline = mesh.getObjectByName(PREVIEW_OUTLINE_NAME) as THREE.LineSegments | null;
      if (!outline) return;
      outline.geometry.dispose();
      (outline.material as THREE.Material).dispose();
    };
  }, [mesh]);

  if (!mesh) return null;
  return <primitive ref={meshRef} object={mesh} />;
});

function PreviewPlaceholder() {
  return (
    <group>
      <mesh>
        <boxGeometry args={[3, 1.5, 0.2]} />
        <meshBasicMaterial color={COLORS.cadViewport.placeholderBody} wireframe transparent opacity={0.25} />
      </mesh>
      <mesh position={[0, 0.2, 0.8]}>
        <torusGeometry args={[0.8, 0.1, 12, 32]} />
        <meshBasicMaterial color={COLORS.cadViewport.placeholderTorus} wireframe transparent opacity={0.15} />
      </mesh>
    </group>
  );
}

/* ─── Viewport overlays ─── */

function VerdictOverlay({ verdict, score, visible }: { verdict: string; score: number; visible: boolean }) {
  if (!visible) return null;
  return (
    <div className="absolute top-4 right-4 z-10">
      <div className={`${verdictBg(verdict)} backdrop-blur border border-border/50 rounded-sm px-4 py-2.5 text-center min-w-[120px]`}>
        <div className="flex items-center justify-center gap-1.5">
          {verdict === 'PASS' ? <CheckCircle2 className="w-4 h-4" style={{ color: verdictColor(verdict) }} /> :
           verdict === 'WARN' ? <AlertTriangle className="w-4 h-4" style={{ color: verdictColor(verdict) }} /> :
           <XCircle className="w-4 h-4" style={{ color: verdictColor(verdict) }} />}
          <span className="text-sm font-bold font-mono" style={{ color: verdictColor(verdict) }}>{verdict}</span>
        </div>
        <div className="text-[11px] text-muted-foreground/60 mt-0.5 font-mono tabular-nums">
          {score}%
        </div>
      </div>
    </div>
  );
}

function MaterialSelector({ current, onChange }: { current: string; onChange: (id: string) => void }) {
  const [open, setOpen] = useState(false);
  const currentPreset = getCADMaterialPreset(current);
  return (
    <div className="relative">
      <button onClick={() => setOpen(!open)}
        className="flex items-center gap-2 px-2.5 py-1.5 text-[11px] font-mono text-muted-foreground/60 hover:text-muted-foreground hover:border-primary/30 bg-background/70 backdrop-blur border border-border/50 rounded-sm transition-all whitespace-nowrap">
        <span className="w-3 h-3 rounded-full border border-border/50" style={{ backgroundColor: currentPreset.color }} />
        {currentPreset.label}
      </button>
      {open && (
        <>
          <div className="fixed inset-0 z-20" onClick={() => setOpen(false)} />
          <div className="absolute bottom-full left-0 mb-1.5 z-30 bg-background/95 backdrop-blur border border-border/60 rounded-sm shadow-lg min-w-[160px] py-1">
            {CAD_MATERIALS.map(m => (
              <button key={m.id} onClick={() => { onChange(m.id); setOpen(false); }}
                className={`w-full flex items-center gap-2.5 px-3 py-1.5 text-[11px] font-mono text-left transition-all hover:bg-primary/5 ${m.id === current ? 'text-primary' : 'text-muted-foreground/70'}`}>
                <span className="w-3 h-3 rounded-full border border-border/40 shrink-0" style={{ backgroundColor: m.color }} />
                {m.label}
              </button>
            ))}
          </div>
        </>
      )}
    </div>
  );
}

function FitViewButton({ onFit, title }: { onFit: () => void; title: string }) {
  return (
    <button onClick={onFit}
      className="w-7 h-7 flex items-center justify-center bg-background/70 backdrop-blur border border-border/50 rounded-sm text-muted-foreground/50 hover:text-primary hover:border-primary/30 transition-all"
      title={title}>
      <Maximize2 className="w-3 h-3" />
    </button>
  );
}

const DIFFICULTY_RANK: Record<string, number> = { none: 0, easy: 1, moderate: 2, difficult: 3, very_difficult: 4 };

interface DesignStarter {
  name: string;
  prompt: string;
}

const DESIGN_STARTERS: Record<string, DesignStarter[]> = {
  Architecture: [
    { name: 'House Wall', prompt: '3D printed house wall panel with insulation channels and structural ribs' },
    { name: 'Architectural Facade', prompt: 'parametric architectural facade panel with modular pattern' },
    { name: 'Bridge', prompt: 'structural bridge with truss reinforcement and support piers' },
  ],
  Furniture: [
    { name: 'Chair', prompt: 'ergonomic chair with organic curves and lattice seat' },
    { name: 'Table', prompt: 'minimalist table with cross-brace legs and rounded top' },
    { name: 'Lamp', prompt: '3D printed lamp shade with parametric lattice pattern' },
  ],
  Automotive: [
    { name: 'Car Part', prompt: 'automotive bracket with lightweight topology optimization' },
    { name: 'Drone Frame', prompt: 'quadcopter drone frame with motor mounts and cable channels' },
  ],
  Sustainable: [
    { name: 'Recycled Panel', prompt: 'recycled material building panel with interlocking edges and ribbed core' },
    { name: 'Bio Composite Product', prompt: 'biodegradable composite product with organic surface texture and minimal material usage' },
  ],
};

// Starter category + name labels are localized; the prompts (sent to the LLM)
// stay English for best generation quality.
const CATEGORY_LABEL: Record<string, TKey> = {
  Architecture: 'cadCatArchitecture',
  Furniture: 'cadCatFurniture',
  Automotive: 'cadCatAutomotive',
  Sustainable: 'cadCatSustainable',
};

const STARTER_LABEL: Record<string, TKey> = {
  'House Wall': 'cadStarterHouseWall',
  'Architectural Facade': 'cadStarterArchFacade',
  'Bridge': 'cadStarterBridge',
  'Chair': 'cadStarterChair',
  'Table': 'cadStarterTable',
  'Lamp': 'cadStarterLamp',
  'Car Part': 'cadStarterCarPart',
  'Drone Frame': 'cadStarterDroneFrame',
  'Recycled Panel': 'cadStarterRecycledPanel',
  'Bio Composite Product': 'cadStarterBioComposite',
};

const CATEGORY_GLYPH: Record<string, string> = {
  Architecture: '⌗',
  Furniture: '⎔',
  Automotive: '⌂',
  Sustainable: '♻',
};

function MetricDeltaRow({ label, before, after, beforeDisplay, afterDisplay, higherBetter }: {
  label: string;
  before: number;
  after: number;
  beforeDisplay: string;
  afterDisplay: string;
  higherBetter: boolean;
}) {
  const same = before === after;
  const improved = same ? false : higherBetter ? after > before : after < before;
  const color = same ? 'text-muted-foreground/40' : improved ? 'text-emerald-400/70' : 'text-red-400/70';
  return (
    <div className="flex items-center justify-between gap-1 text-[13px]">
      <span className="text-muted-foreground/50 uppercase tracking-wider">{label}</span>
      <span className={`tabular-nums ${color}`}>{beforeDisplay} → {afterDisplay}</span>
    </div>
  );
}

function CompactRiskCard({ title, risk }: { title: string; risk: { score: number; level: string; reasons: string[] } }) {
  const dotClass = risk.level === 'LOW' ? 'bg-emerald-400' : risk.level === 'MEDIUM' ? 'bg-amber-400' : 'bg-red-400';
  const textClass = risk.level === 'LOW' ? 'text-emerald-400' : risk.level === 'MEDIUM' ? 'text-amber-400' : 'text-red-400';
  return (
    <div className="text-center rounded-sm p-3 border border-border/20">
      <div className="flex items-center justify-center gap-1.5 mb-1">
        <span className={`w-2 h-2 rounded-full ${dotClass}`} />
        <span className="text-[13px] text-muted-foreground/50 font-mono tracking-wider">{title}</span>
      </div>
      <div className={`text-lg font-bold font-mono tabular-nums ${textClass}`}>{risk.level}</div>
    </div>
  );
}

function TechRow({ label, value, badge }: { label: string; value: string | number | undefined | null; badge?: string | null | boolean }) {
  const badgeStr = typeof badge === 'boolean' ? (badge ? 'pass' : 'fail') : badge;
  const displayValue = typeof value === 'string' ? value.replace(/_/g, ' ') : value;
  return (
    <div className="flex items-center justify-between gap-3 text-[13px] break-words min-w-0">
      <span className="text-muted-foreground/50 uppercase tracking-wider shrink-0">{label}</span>
      <span className="flex items-center gap-1 text-muted-foreground/70 tabular-nums text-right break-all max-w-[55%]">
        {String(displayValue ?? '—')}
        {badgeStr && (
          <span className={`text-[11px] px-1.5 py-0.5 rounded-sm border font-medium ${
            badgeStr === 'pass' || badgeStr === 'low' || badgeStr === 'none' ? 'bg-emerald-500/20 text-emerald-400 border-emerald-500/30' :
            badgeStr === 'fail' || badgeStr === 'high' || badgeStr === 'severe' || badgeStr === 'very_difficult' ? 'bg-red-500/20 text-red-400 border-red-500/30' :
            badgeStr === 'moderate' || badgeStr === 'difficult' ? 'bg-amber-500/20 text-amber-400 border-amber-500/30' :
            'bg-muted text-muted-foreground border-border'
          }`}>{badgeStr}</span>
        )}
      </span>
    </div>
  );
}

function getPrintabilityLevel(report: CADConfidenceReport | null): 'LOW' | 'MEDIUM' | 'HIGH' {
  if (!report?.risks) return 'LOW';
  const avgRisk = (report.risks.structural.score + report.risks.print.score + report.risks.manufacturing.score) / 3;
  if (avgRisk < 30) return 'HIGH';
  if (avgRisk < 60) return 'MEDIUM';
  return 'LOW';
}

/* ─── Engineering Metrics ─── */

interface EngineeringMetricsSnapshot {
  overhangAreaPercent: number;
  supportVolumeMm3: number;
  supportDifficulty: string;
  thinWallRatio: number;
  wallThicknessP5Mm: number | null;
  volumeMm3: number;
  printTimeHours: number;
  failureProbability: number;
  manufacturingRisk: number;
}

function extractMetrics(analysis: UnifiedAnalysis, report: CADConfidenceReport): EngineeringMetricsSnapshot {
  const m = analysis.metrics?.result;
  const sp = analysis.support?.result;
  const pt = analysis.printTime?.result;
  const exp = report.explanation;
  return {
    overhangAreaPercent: Math.round((m?.overhang?.ratio ?? 0) * 100),
    supportVolumeMm3: Math.round(sp?.totalSupportVolumeMm3 ?? 0),
    supportDifficulty: sp?.difficulty ?? 'none',
    thinWallRatio: m?.thinWallRatio ?? 0,
    wallThicknessP5Mm: m?.p5WallThicknessMm,
    volumeMm3: Math.round(m?.meshVolumeMm3 ?? 0),
    printTimeHours: pt?.estimatedPrintTimeHours ?? 0,
    failureProbability: exp?.failureProbability ?? 0,
    manufacturingRisk: report.risks?.manufacturing?.score ?? 0,
  };
}

function difficultyRank(d: string): number {
  return DIFFICULTY_RANK[d] ?? 0;
}

/* ─── Friendly CAD generation errors ───
   Maps the bridge's outcome error to an actionable message so a failed
   generation tells the user what actually went wrong and what to do. */
function buildGenerationError(
  outcome: { ok: false; error: { code: string; detail?: string; timeoutMs?: number } } | null,
): Error {
  if (!outcome) {
    return new Error(
      `No AI provider configured.\n\n` +
      `Configure an API key for one of:\n- OpenAI\n- DeepSeek\n- Kimi\n- Fireworks`,
    );
  }
  const { code, detail } = outcome.error;
  const d = detail ?? '';
  switch (code) {
    case 'cancelled':
      return new Error('Cancelled');
    case 'transport-unavailable':
      return new Error(
        `CAD engine not reachable.\n\n` +
        `The server that runs the 3D engine isn't responding. ` +
        `Start it with:\n\n  pnpm dev:server\n\nand retry.`,
      );
    case 'generation-timeout':
      return new Error(
        `The AI took too long to respond.\n\n` +
        `The model may be busy — try again in a moment, or use one of the Design Starters.`,
      );
    case 'invalid-artifact':
      return new Error(
        `Generation didn't produce a usable 3D model.\n\n` +
        `Try a different description or one of the Design Starters.`,
      );
    default: {
      const llmSourceFailed = /LLM source generation failed/i.test(d);
      const timedOut = /timeout|timed out|aborted due to timeout/i.test(d);
      if (timedOut) {
        return new Error(
          `The AI took too long to respond.\n\n${d}\n\n` +
          `Try again in a moment, or use one of the Design Starters.`,
        );
      }
      return new Error(
        llmSourceFailed
          ? `The AI couldn't write valid CAD code.\n\n${d}\n\n` +
            `Try a simpler description or use one of the Design Starters.`
          : `The 3D engine couldn't build the generated shape.\n\n${d}\n\n` +
            `Try simplifying the prompt or use one of the Design Starters.`,
      );
    }
  }
}

/* ─── Engine availability ───
   Asked through the capability contract rather than the legacy bridge endpoint:
   the registry is the contract's own answer to "can this box generate", and it
   reports the engine version that will actually run the job. */
async function probeEngine(): Promise<boolean> {
  try {
    const capabilities = await cadClient.listCapabilities();
    const descriptor = capabilities.find((c) => c.id === 'cad.generate.step');
    return descriptor?.availability.status === 'available';
  } catch {
    return false;
  }
}

/* ─── Generator chain ───
   Contract first, local bridge second. Selection happens at submit time inside
   the chain, so a box without the v1 gateway keeps working unchanged. */
interface GeneratorChainOptions {
  generatorSource?: string;
  llmCandidates?: ReturnType<typeof buildLlmCandidates>;
}

function createGeneratorChain(
  options: GeneratorChainOptions,
  onContract: (adapter: ReturnType<typeof createContractAdapter>) => void,
) {
  const contract = createContractAdapter({
    generatorSource: options.generatorSource,
    ...(options.llmCandidates && options.llmCandidates.length > 0
      ? {
          engineConfig: {
            llmCandidates: options.llmCandidates as unknown as Record<string, unknown>[],
          },
        }
      : {}),
  });
  onContract(contract);
  return createAdapterChain([contract, createLocalBridgeAdapter(options)]);
}

/* ─── Bridge health poller ───
   Surfaces whether the generation engine is reachable, so a missing local
   server (or unreachable hosted service) is visible before the user clicks
   Generate instead of failing mid-flight. */
function useCADBridgeHealth(intervalMs = 15_000) {
  const [state, setState] = useState<'checking' | 'online' | 'offline'>('checking');
  useEffect(() => {
    let cancelled = false;
    const check = async () => {
      const online = await probeEngine();
      if (!cancelled) setState(online ? 'online' : 'offline');
    };
    check();
    const id = setInterval(check, intervalMs);
    return () => { cancelled = true; clearInterval(id); };
  }, [intervalMs]);
  return state;
}

/* ─── Main Component ─── */

interface CADWorkspaceProps {
  language: Language;
}

export function CADWorkspace({ language }: CADWorkspaceProps) {
  const { material, materialName } = useMaterial();
  const t = (key: TKey) => getTranslation(language, key);
  const [prompt, setPrompt] = useState(STARTER_EXAMPLES[language][0]);
  const [geometry, setGeometry] = useState<THREE.BufferGeometry | null>(null);
  const [analysis, setAnalysis] = useState<UnifiedAnalysis | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [stages, setStages] = useState<Stage[]>([]);
  const [requestId, setRequestId] = useState<string | null>(null);
  const [totalTime, setTotalTime] = useState(0);
  const [llmInfo, setLlmInfo] = useState('');
  const [fitKey, setFitKey] = useState(0);
  const [confidenceReport, setConfidenceReport] = useState<CADConfidenceReport | null>(null);
  const [gateIssues, setGateIssues] = useState<ConfidenceIssue[]>([]);
  const [cadMaterialId, setCadMaterialId] = useState(CAD_MATERIALS[0].id);
  const [cadRunHistory, setCadRunHistory] = useState<CADRunRecord[]>([]);
  const [editWarning, setEditWarning] = useState<string | null>(null);
  const [improvementResult, setImprovementResult] = useState<ImprovementResult | null>(null);
  const [optimizationState, setOptimizationState] = useState<{
    plan: OptimizationDecision;
    beforeConfidence: number;
    afterConfidence: number;
    beforeIssues: number;
    afterIssues: number;
    beforeVerdict: string;
    afterVerdict: string;
    accepted: boolean;
    beforeMetrics?: EngineeringMetricsSnapshot;
    afterMetrics?: EngineeringMetricsSnapshot;
  } | null>(null);
  const [generationQuality, setGenerationQuality] = useState<GenerationQuality>('SUCCESS');
  const [repairInfo, setRepairInfo] = useState<{ repaired: boolean; repairType: string; attempts: number } | null>(null);
  const [autoFixState, setAutoFixState] = useState<{
    active: boolean;
    iteration: number;
    maxIterations: number;
    reason: string;
    previousScore: number;
    currentScore: number;
    improvement: number;
  } | null>(null);
  const lastBboxRef = useRef<string | null>(null);
  const startTs = useRef(0);
  const stageTs = useRef<Record<string, number>>({});
  const stlBytesRef = useRef<ArrayBuffer | null>(null);
  /** Contract job backing the current model; kept so STEP re-reads stay on v1. */
  const contractAdapterRef = useRef<ReturnType<typeof createContractAdapter> | null>(null);
  const templateSourceRef = useRef<string | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  // Generation sequence — bumped by every generate/regen entry point. Stale
  // async responses compare their captured seq and bail before writing state.
  const runSeqRef = useRef(0);
  // Bumped whenever the active build123d source changes, so the param
  // extraction memo (keyed on this) recomputes after each generation/regen.
  const [sourceVersion, setSourceVersion] = useState(0);
  // Auto-fix: pending plan set after analysis, consumed by the effect below.
  const pendingFixPlanRef = useRef<{ editInstruction: string; originalPrompt: string; iteration: number } | null>(null);

  const cadPreset = useMemo(() => getCADMaterialPreset(cadMaterialId), [cadMaterialId]);

  const updateStage = useCallback((id: string, status: Stage['status'], elapsed?: number) => {
    setStages(prev => prev.map(s => s.id !== id ? s : { ...s, status, elapsedMs: elapsed ?? s.elapsedMs }));
  }, []);

  useEffect(() => {
    setPrompt(STARTER_EXAMPLES[language][0]);
  }, [language]);

  useEffect(() => () => abortRef.current?.abort(), []);

  // Auto-fix loop: when a fix plan is pending, re-trigger generation with the edit instruction.
  useEffect(() => {
    const plan = pendingFixPlanRef.current;
    if (!plan) return;
    pendingFixPlanRef.current = null;

    setAutoFixState({
      active: true,
      iteration: plan.iteration,
      maxIterations: 3,
      reason: `Auto-fix iteration ${plan.iteration}/3`,
      previousScore: 0,
      currentScore: 0,
      improvement: 0,
    });

    // Re-trigger generation with the DfAM fix instruction as baseModel.editInstruction
    handleGenerate(plan.originalPrompt, {
      generatedModelId: `autofix-${plan.iteration}`,
      editInstruction: plan.editInstruction,
    });
  }, [autoFixState?.iteration]); // eslint-disable-line react-hooks/exhaustive-deps

  const handleGenerate = useCallback(async (customPrompt?: string, baseModel?: { generatedModelId: string; editInstruction: string }) => {
    const seq = ++runSeqRef.current;
    const p = (customPrompt ?? prompt).trim();
    if (!p) return;

    abortRef.current?.abort();
    const ac = new AbortController();
    abortRef.current = ac;

    setLoading(true);
    setError(null);
    setEditWarning(null);
    setImprovementResult(null);
    setOptimizationState(null);
    setGenerationQuality('SUCCESS');
    setRepairInfo(null);
    setGeometry(null);
    setAnalysis(null);
    setConfidenceReport(null);
    setGateIssues([]);
    setRequestId(null);
    setTotalTime(0);
    stlBytesRef.current = null;
    startTs.current = performance.now();
    stageTs.current = {};

    const stageDefs: Stage[] = [
      { id: 'bridge',  label: t('cadStageBridge'),  status: 'pending', elapsedMs: 0 },
      { id: 'llm',     label: t('cadStageLlm'),     status: 'pending', elapsedMs: 0 },
      { id: 'parse',   label: t('cadStageParse'),   status: 'pending', elapsedMs: 0 },
      { id: 'analysis',label: t('cadStageAnalysis'),status: 'pending', elapsedMs: 0 },
    ];
    setStages(stageDefs);

    const mark = (id: string, status: Stage['status'], msg?: string) => {
      const now = performance.now();
      const elapsed = Math.round(now - startTs.current);
      if (!stageTs.current[id]) stageTs.current[id] = now;
      const sinceStart = Math.round(now - stageTs.current[id]);
      updateStage(id, status, sinceStart);
      console.log(`[CADStudio] [${elapsed}ms] ${id}: ${status}${msg ? ` — ${msg}` : ''}`);
    };

    try {
      mark('bridge', 'running');
      const avail = await probeEngine();
      if (!avail) {
        mark('bridge', 'error');
        const isLocal = /^(localhost|127\.0\.0\.1|\[::1\])$/.test(window.location.hostname);
        throw new Error(
          isLocal
            ? 'CAD bridge not available — start the local engine first (pnpm dev:server, port 8888).'
            : 'No CAD engine reachable. Generation needs the engine on this machine — start it with `pnpm dev:server`, or use 3DP Agent for Mac. Without it, only STL analysis works.'
        );
      }
      mark('bridge', 'done');

      mark('llm', 'running');
      const fallback = findTemplateFallback(p);
      let quality: GenerationQuality = 'SUCCESS';
      let outcome;

      if (fallback.matched) {
        mark('llm', 'running', `cached template`);
        quality = 'FALLBACK';
        templateSourceRef.current = fallback.source;
        setSourceVersion(v => v + 1);
        const adapter = createGeneratorChain({ generatorSource: fallback.source }, (a) => { contractAdapterRef.current = a; });
        outcome = await generateDesign({ prompt: p, timeoutMs: CAD_GENERATE_TIMEOUT_MS, baseModel, signal: ac.signal }, adapter);
        if (outcome.ok) setLlmInfo(`Template: ${fallback.matched}`);
      } else {
        const llmCandidates = buildLlmCandidates();
        if (llmCandidates.length > 0) {
          mark('llm', 'running', `calling ${llmCandidates.map((c) => c.model).join(' → ')}`);
          const adapter = createGeneratorChain({ llmCandidates }, (a) => { contractAdapterRef.current = a; });
          outcome = await generateDesign({ prompt: p, timeoutMs: CAD_GENERATE_TIMEOUT_MS, baseModel, signal: ac.signal }, adapter);
        } else {
          outcome = null;
        }

        if (!outcome || !outcome.ok) {
          mark('llm', 'error');
          quality = 'FAILED';
          setGenerationQuality('FAILED');
          throw buildGenerationError(
            outcome as { ok: false; error: { code: string; detail?: string; timeoutMs?: number } } | null,
          );
        }
        if (outcome && outcome.ok) {
          setLlmInfo('AI Generated');
        }
      }

      if (!outcome || !outcome.ok) {
        mark('llm', 'error');
        quality = 'FAILED';
        setGenerationQuality('FAILED');
        throw buildGenerationError(
          outcome as { ok: false; error: { code: string; detail?: string; timeoutMs?: number } } | null,
        );
      }

      if (seq !== runSeqRef.current) return; // superseded by a newer run
      setGenerationQuality(quality);

      setRequestId(outcome.result.generatedModel!.id);
      templateSourceRef.current = outcome.result.generatedModel!.source ?? null;
      setSourceVersion(v => v + 1);
      stlBytesRef.current = outcome.result.stlBytes;
      setRepairInfo({
        repaired: outcome.result.repaired ?? false,
        repairType: outcome.result.repairType ?? 'none',
        attempts: outcome.result.attempts ?? 1,
      });
      console.log(`[CADStudio] Generated model: ${outcome.result.generatedModel!.id}, duration: ${outcome.result.generatedModel!.durationMs}ms`);
      mark('llm', 'done');

      mark('parse', 'running');
      const geo = parseSTL(outcome.result.stlBytes);
      const triCount = geo.index?.count ? geo.index.count / 3 : geo.attributes.position.count / 3;
      console.log(`[CADStudio] STL parsed: ${triCount} triangles`);
      mark('parse', 'done');

      mark('analysis', 'running');
      const { geometry: geom, unified, gate, issues } = await runCadAnalysis(geo, {
        fileName: `${p}.stl`,
        prompt: p,
        material,
        quality,
        language,
      });
      console.log(`[CADStudio] Analysis complete`);
      mark('analysis', 'done');

      setGeometry(geom);
      setAnalysis(unified);
      setConfidenceReport(gate);
      setGateIssues(issues);
      setCadRunHistory(prev => [...prev.filter(r => r.prompt !== p), {
        id: outcome.result.generatedModel!.id,
        prompt: p,
        timestamp: new Date().toISOString(),
        confidence: gate.overallScore,
        verdict: gate.verdict,
        issues: issues.map(i => ({ severity: i.severity, message: i.message })),
        risks: gate.risks,
      }].slice(-MAX_RUN_HISTORY));

      // Auto-fix: check if DfAM analysis warrants a fix iteration
      if (!baseModel && gate.verdict !== 'PASS') {
        const currentIteration = autoFixState?.iteration ?? 0;
        const fixPlan = composeFixPlan(gate, issues, p, currentIteration);
        if (fixPlan.shouldFix) {
          console.log(`[CADStudio] Auto-fix triggered: ${fixPlan.reason}`);
          pendingFixPlanRef.current = {
            editInstruction: fixPlan.editInstruction,
            originalPrompt: p,
            iteration: fixPlan.iteration,
          };
        } else {
          console.log(`[CADStudio] Auto-fix skipped: ${fixPlan.reason}`);
          setAutoFixState(null);
        }
      } else {
        setAutoFixState(null);
      }

      if (baseModel) {
        const newBbox = unified.metrics?.result?.boundingBoxDimensionsMm;
        const oldBboxStr = lastBboxRef.current;
        if (oldBboxStr && newBbox) {
          const oldParts = oldBboxStr.split('x').map(Number);
          const newParts = [newBbox.x, newBbox.y, newBbox.z];
          const maxChange = oldParts[0] > 0 ? Math.max(...newParts.map((v, i) => Math.abs(v - oldParts[i]) / oldParts[i])) : 0;
          setEditWarning(maxChange > 0.3
            ? `Bounding box changed by ${(maxChange * 100).toFixed(0)}% — this may be a full regeneration, not an incremental edit of the previous design.`
            : null);
        }
      } else {
        const bbox = unified.metrics?.result?.boundingBoxDimensionsMm;
        if (bbox) lastBboxRef.current = `${bbox.x.toFixed(1)}x${bbox.y.toFixed(1)}x${bbox.z.toFixed(1)}`;
      }

      // Re-fit the camera on every freshly generated model so it appears at a
      // consistent size (previously only the first model was camera-fit, making
      // later clicks look like the shape changed size).
      setFitKey(k => k + 1);
      setTotalTime(Math.round(performance.now() - startTs.current));
    } catch (err) {
      if (seq !== runSeqRef.current) return; // superseded — don't surface a stale error
      const msg = err instanceof Error ? err.message : String(err);
      if (msg === 'Cancelled') return; // user-initiated abort — no error UI
      console.error('[CADStudio] Error:', msg);
      setError(msg);
    } finally {
      if (seq === runSeqRef.current) setLoading(false);
    }
  }, [prompt, material, updateStage, language]);

  const handleCancel = useCallback(() => {
    abortRef.current?.abort();
    abortRef.current = null;
    setLoading(false);
    setError(null);
    setStages(prev => prev.map(s => s.status === 'running' ? { ...s, status: 'pending' } : s));
  }, []);

  /* ─── Parametric regeneration from source ─── */
  const handleRegenerateFromSource = useCallback(async (source: string) => {
    const seq = ++runSeqRef.current;
    if (!prompt.trim() && !geometry) return;

    abortRef.current?.abort();
    const ac = new AbortController();
    abortRef.current = ac;

    setLoading(true);
    setError(null);
    try {
      const adapter = createLocalBridgeAdapter({ generatorSource: source });
      const outcome = await generateDesign({ prompt: prompt || 'parametric plate', timeoutMs: CAD_GENERATE_TIMEOUT_MS, signal: ac.signal }, adapter);
      if (!outcome || !outcome.ok) throw new Error('Regeneration failed');

      templateSourceRef.current = source;
      setSourceVersion(v => v + 1);
      stlBytesRef.current = outcome.result.stlBytes;

      const geo = parseSTL(outcome.result.stlBytes);
      const { geometry: geom, unified, gate, issues } = await runCadAnalysis(geo, {
        fileName: `${prompt || 'parametric'}.stl`,
        prompt: prompt || 'parametric plate',
        material,
        language,
      });

      if (seq !== runSeqRef.current) return; // superseded by a newer run
      setGeometry(geom);
      setAnalysis(unified);
      setConfidenceReport(gate);
      setGateIssues(issues);
      setRepairInfo({
        repaired: outcome.result.repaired ?? false,
        repairType: outcome.result.repairType ?? 'none',
        attempts: outcome.result.attempts ?? 1,
      });

      setCadRunHistory(prev => {
        const updated = [...prev];
        if (updated.length > 0) {
          updated[updated.length - 1] = {
            ...updated[updated.length - 1],
            confidence: gate.overallScore,
            verdict: gate.verdict,
          };
        }
        return updated;
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      console.error('[CADStudio] Slider regen failed:', msg);
      // Don't set error for slider regen — too disruptive. Log only.
    } finally {
      if (seq === runSeqRef.current) setLoading(false);
    }
  }, [prompt, material, geometry]);

  const handleApplyImprovement = useCallback(async (suggestion: RepairSuggestion, editInstruction: string) => {
    const typeMap: Record<string, string | undefined> = {
      wall_thickness: 'wall_thickening',
      overhang: 'orientation_change',
      orientation: 'orientation_change',
    };
    const opType = typeMap[suggestion.category];

    if (!opType || !geometry) {
      handleGenerate(prompt, requestId ? { generatedModelId: requestId, editInstruction } : undefined);
      return;
    }

    const beforeConfidence = confidenceReport?.overallScore ?? 0;
    const beforeVerdict = confidenceReport?.verdict ?? 'FAIL';
    const beforeIssues = gateIssues.length;

    const markers: Array<{ severity: number; position: { x: number; y: number; z: number }; type: string }> = [];
    if (opType === 'wall_thickening' && analysis?.metrics?.result?.wallThicknessSamples) {
      for (const sample of analysis.metrics.result.wallThicknessSamples) {
        if (sample.thickness < 0.8) {
          markers.push({
            severity: Math.min(1, Math.max(0, (0.8 - sample.thickness) / 0.8)),
            position: sample.position,
            type: 'thin_wall',
          });
        }
      }
    }

    let modifiedGeo: THREE.BufferGeometry;
    try {
      modifiedGeo = applySuggestions(geometry, [{ type: opType, priority: suggestion.impact }], markers);
    } catch (e) {
      console.error('geometryEditor failed, falling back to LLM:', e);
      handleGenerate(prompt, requestId ? { generatedModelId: requestId, editInstruction } : undefined);
      return;
    }

    const { geometry: geom, unified, gate, issues } = await runCadAnalysis(modifiedGeo, {
      fileName: `improved_${prompt}.stl`,
      prompt,
      material,
      language,
    });

    setGeometry(geom);
    setAnalysis(unified);
    setConfidenceReport(gate);
    setGateIssues(issues);

    const afterConfidence = gate.overallScore;
    const afterIssues = issues.length;
    const changed = afterConfidence !== beforeConfidence || afterIssues !== beforeIssues;
    const improved = afterConfidence > beforeConfidence || afterIssues < beforeIssues;

    const result: ImprovementResult = {
      before: { confidence: beforeConfidence, verdict: beforeVerdict, issues: beforeIssues },
      after: { confidence: afterConfidence, verdict: gate.verdict, issues: afterIssues },
      action: suggestion.action,
      changed,
      message: improved ? 'Improvement detected' : 'No measurable improvement',
    };
    setImprovementResult(result);

    const improvedMetrics = analysis && confidenceReport ? {
      beforeMetrics: extractMetrics(analysis, confidenceReport),
      afterMetrics: extractMetrics(unified, gate),
    } : {};

    setOptimizationState({
      plan: {
        action: suggestion.category === 'wall_thickness' ? 'wall_thickening' as const :
                suggestion.category === 'overhang' || suggestion.category === 'orientation' ? 'orientation_change' as const :
                'none' as const,
        reason: suggestion.description,
        expectedImprovement: improved ? Math.abs(afterConfidence - beforeConfidence) : 0,
        detected: suggestion.action,
        engineeringReason: '',
        expectedImpact: '',
      },
      beforeConfidence,
      afterConfidence,
      beforeIssues,
      afterIssues,
      beforeVerdict,
      afterVerdict: gate.verdict,
      accepted: improved,
      ...improvedMetrics,
    });

    setCadRunHistory(prev => {
      const updated = [...prev];
      if (updated.length > 0) {
        updated[updated.length - 1] = { ...updated[updated.length - 1], improvement: result };
      }
      return updated;
    });
  }, [geometry, analysis, confidenceReport, gateIssues, prompt, material, requestId, handleGenerate]);

  const handleAutoOptimize = useCallback(async () => {
    if (!geometry || !analysis || !confidenceReport) return;

    const decision = optimizeDesign(
      analysis,
      confidenceReport,
      confidenceReport.repairSuggestions,
      confidenceReport.designIntent ?? { objectType: '', dimensions: {}, requirements: [] },
    );

    if (decision.action === 'none') {
      setOptimizationState({
        plan: decision,
        beforeConfidence: confidenceReport.overallScore,
        afterConfidence: confidenceReport.overallScore,
        beforeIssues: gateIssues.length,
        afterIssues: gateIssues.length,
        beforeVerdict: confidenceReport.verdict,
        afterVerdict: confidenceReport.verdict,
        accepted: false,
      });
      return;
    }

    // Save original state for rollback
    const originalGeo = geometry.clone();
    const originalAnalysis = analysis;
    const originalConfidenceReport = confidenceReport;
    const originalIssues = gateIssues;
    const beforeConfidence = confidenceReport.overallScore;
    const beforeVerdict = confidenceReport.verdict;
    const beforeIssues = gateIssues.length;

    // Map decision to geometryEditor operation
    const markers: Array<{ severity: number; position: { x: number; y: number; z: number }; type: string }> = [];
    if (decision.action === 'wall_thickening' && analysis.metrics?.result?.wallThicknessSamples) {
      for (const sample of analysis.metrics.result.wallThicknessSamples) {
        if (sample.thickness < 0.8) {
          markers.push({
            severity: Math.min(1, Math.max(0, (0.8 - sample.thickness) / 0.8)),
            position: sample.position,
            type: 'thin_wall',
          });
        }
      }
    }

    let modifiedGeo: THREE.BufferGeometry;
    try {
      modifiedGeo = applySuggestions(geometry, [{ type: decision.action, priority: 'high' }], markers);
    } catch (e) {
      console.error('geometryEditor failed during auto-optimize:', e);
      setOptimizationState({
        plan: decision,
        beforeConfidence,
        afterConfidence: beforeConfidence,
        beforeIssues,
        afterIssues: beforeIssues,
        beforeVerdict,
        afterVerdict: beforeVerdict,
        accepted: false,
      });
      return;
    }

    const { geometry: geom, unified, gate, issues } = await runCadAnalysis(modifiedGeo, {
      fileName: `improved_${prompt}.stl`,
      prompt,
      material,
      language,
    });

    const afterConfidence = gate.overallScore;
    const afterVerdict = gate.verdict;
    const afterIssues = issues.length;
    const beforeMetrics = extractMetrics(originalAnalysis, originalConfidenceReport);
    const afterMetrics = extractMetrics(unified, gate);

    const confidenceUp = afterConfidence > beforeConfidence;
    const issuesDown = afterIssues < beforeIssues;
    const riskDown = afterMetrics.manufacturingRisk < beforeMetrics.manufacturingRisk;
    const improvements = [confidenceUp, issuesDown, riskDown].filter(Boolean).length;
    const accepted = improvements >= 2;

    if (!accepted) {
      setGeometry(originalGeo);
      setAnalysis(originalAnalysis);
      setConfidenceReport(originalConfidenceReport);
      setGateIssues(originalIssues);
      setOptimizationState({
        plan: decision,
        beforeConfidence,
        afterConfidence,
        beforeIssues,
        afterIssues,
        beforeVerdict,
        afterVerdict,
        accepted: false,
        beforeMetrics,
        afterMetrics,
      });
      return;
    }

    setGeometry(geom);
    setAnalysis(unified);
    setConfidenceReport(gate);
    setGateIssues(issues);

    const result: ImprovementResult = {
      before: { confidence: beforeConfidence, verdict: beforeVerdict as any, issues: beforeIssues },
      after: { confidence: afterConfidence, verdict: afterVerdict as any, issues: afterIssues },
      action: decision.action,
      changed: true,
      message: 'Auto-optimization applied',
    };
    setImprovementResult(result);

    setOptimizationState({
      plan: decision,
      beforeConfidence,
      afterConfidence,
      beforeIssues,
      afterIssues,
      beforeVerdict,
      afterVerdict,
      accepted: true,
      beforeMetrics,
      afterMetrics,
    });

    setCadRunHistory(prev => {
      const updated = [...prev];
      if (updated.length > 0) {
        updated[updated.length - 1] = { ...updated[updated.length - 1], improvement: result };
      }
      return updated;
    });
  }, [geometry, analysis, confidenceReport, gateIssues, prompt, material]);

  const downloadSTL = () => {
    if (stlBytesRef.current) {
      const blob = new Blob([stlBytesRef.current], { type: 'application/sla' });
      downloadBlob(`cad-model.stl`, blob);
    }
  };

  const downloadSTEP = async () => {
    const jobId = contractAdapterRef.current?.lastJobId() ?? null;
    if (jobId) {
      try {
        const job = await cadClient.getJob(jobId);
        const step = job.outputs.find((ref) => ref.format === 'step-ap214');
        if (!step) {
          console.warn('[CADStudio] contract job carries no STEP artifact:', jobId);
        } else {
          const bytes = await cadClient.readArtifact(step);
          downloadBlob(
            `cad-model.step`,
            new Blob([bytes], { type: 'application/step' }),
          );
          return;
        }
      } catch (err) {
        console.error('[CADStudio] STEP download via contract failed:', err);
      }
    }
    // Legacy bridge jobs are addressed by run id, not by the contract.
    if (!requestId) return;
    fetch(`/api/cad/generate/${requestId}/step`)
      .then((res) => {
        if (!res.ok) throw new Error(`STEP download failed (HTTP ${res.status})`);
        return res.blob();
      })
      .then((blob) => downloadBlob(`cad-model.step`, blob))
      .catch((err) => console.error('[CADStudio] STEP download failed:', err));
  };

  const download3MF = () => {
    if (!geometry) return;
    const bytes = geometryToThreeMf(geometry);
    const blob = new Blob([bytes], { type: 'application/vnd.ms-package.3dmanufacturing-3dmodel' });
    downloadBlob(`cad-model.3mf`, blob);
  };

  const score = confidenceReport?.overallScore ?? 0;
  const verdict = confidenceReport?.verdict ?? 'FAIL';
  const [detailsOpen, setDetailsOpen] = useState(false);
  const [rightTab, setRightTab] = useState<'cad' | 'analysis'>('cad');
  // Mobile: which side panel is open as a bottom sheet (null = viewport only)
  const [mobilePanel, setMobilePanel] = useState<'left' | 'right' | null>(null);
  const isMobile = useIsMobile();
  const [paramValues, setParamValues] = useState<Record<string, string>>({});
  const [sectionsOpen, setSectionsOpen] = useState<Record<string, boolean>>({
    dimensions: true, holes: false, details: false, manufacturing: false,
  });
  const debounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const paramValuesRef = useRef<Record<string, string>>({});

  const m = analysis?.metrics?.result;
  const topo = analysis?.topology?.result;
  const v = analysis?.validation?.result;
  const sp = analysis?.support?.result;
  const pt = analysis?.printTime?.result;
  const bf = analysis?.bedFit?.result;
  const bb = m?.boundingBoxDimensionsMm;
  const errorCount = gateIssues.filter(i => i.severity === 'error').length;

  /* ─── Parameter History ─── */
  interface ParamHistoryEntry {
    paramValues: Record<string, string>;
    diffs: Array<{ name: string; label: string; unit: string; before: string; after: string }>;
  }

  const MAX_HISTORY = 50;
  const [paramHistory, setParamHistory] = useState<ParamHistoryEntry[]>([]);
  const historyIndexRef = useRef(-1);
  const [historyIndex, setHistoryIndex] = useState(-1);

  function pushHistory(after: Record<string, string>, before: Record<string, string>) {
    const diffs: ParamHistoryEntry['diffs'] = [];
    for (const [name, val] of Object.entries(after)) {
      const old = before[name];
      if (old !== undefined && old !== val) {
        const entry = paramEntries?.find(e => e.name === name);
        diffs.push({ name, label: entry?.label ?? name, unit: entry?.unit ?? '', before: old, after: val });
      }
    }
    if (diffs.length === 0) return;
    historyIndexRef.current = Math.min(historyIndexRef.current + 1, MAX_HISTORY - 1);
    setHistoryIndex(historyIndexRef.current);
    setParamHistory(prev => {
      const truncated = prev.slice(0, historyIndexRef.current);
      return [...truncated, { paramValues: { ...after }, diffs }].slice(-MAX_HISTORY);
    });
  }

  /** Build modified source — replace any variable name with its new value */
  const applyParamChanges = useCallback((source: string, params: Record<string, string>): string => {
    let modified = source;
    for (const [name, newVal] of Object.entries(params)) {
      const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      modified = modified.replace(new RegExp(`\\b(${escaped})\\s*=\\s*\\d+(?:\\.\\d+)?`, 'g'), `$1 = ${newVal}`);
    }
    return modified;
  }, []);

  /** Debounced param change — update value, push history, auto-regenerate after 400ms */
  const handleParamChange = useCallback((name: string, newValue: string) => {
    const beforeValues = { ...paramValuesRef.current };
    setParamValues(p => {
      const updated = { ...p, [name]: newValue };
      paramValuesRef.current = updated;
      return updated;
    });
    if (debounceRef.current) clearTimeout(debounceRef.current);
    debounceRef.current = setTimeout(() => {
      const afterValues = paramValuesRef.current;
      pushHistory(afterValues, beforeValues);
      if (templateSourceRef.current) {
        const modified = applyParamChanges(templateSourceRef.current, afterValues);
        handleRegenerateFromSource(modified);
      }
    }, 400);
  }, [applyParamChanges, handleRegenerateFromSource]);

  /** Step adjustment (+/-) */
  const handleStep = useCallback((name: string, delta: number) => {
    const current = parseFloat(paramValuesRef.current[name]) || 0;
    const bounds = sliderBounds(name, String(current));
    const next = Math.round((current + delta) / bounds.step) * bounds.step;
    const clamped = Math.max(bounds.min, Math.min(bounds.max, next));
    handleParamChange(name, String(clamped));
  }, [handleParamChange]);

  const handleUndo = useCallback(() => {
    const prevIdx = historyIndexRef.current - 1;
    if (prevIdx < 0 || !paramHistory[prevIdx]) return;
    const entry = paramHistory[prevIdx];
    setParamValues(entry.paramValues);
    paramValuesRef.current = entry.paramValues;
    historyIndexRef.current = prevIdx;
    setHistoryIndex(prevIdx);
    if (templateSourceRef.current) {
      const modified = applyParamChanges(templateSourceRef.current, entry.paramValues);
      handleRegenerateFromSource(modified);
    }
  }, [paramHistory, applyParamChanges, handleRegenerateFromSource]);

  const handleRedo = useCallback(() => {
    const nextIdx = historyIndexRef.current + 1;
    if (nextIdx >= paramHistory.length) return;
    const entry = paramHistory[nextIdx];
    setParamValues(entry.paramValues);
    paramValuesRef.current = entry.paramValues;
    historyIndexRef.current = nextIdx;
    setHistoryIndex(nextIdx);
    if (templateSourceRef.current) {
      const modified = applyParamChanges(templateSourceRef.current, entry.paramValues);
      handleRegenerateFromSource(modified);
    }
  }, [paramHistory, applyParamChanges, handleRegenerateFromSource]);

  /* ─── Keyboard shortcuts ─── */
  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if ((e.ctrlKey || e.metaKey) && e.key === 'z' && !e.shiftKey) { e.preventDefault(); handleUndo(); }
      if ((e.ctrlKey || e.metaKey) && (e.key === 'y' || (e.key === 'z' && e.shiftKey))) { e.preventDefault(); handleRedo(); }
    }
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [handleUndo, handleRedo]);

  /** Param entries parsed from the active source */
  const paramEntries = useMemo(() => {
    if (!templateSourceRef.current) return null;
    const parsed = parseParamsFromSource(templateSourceRef.current);
    return parsed.length > 0 ? parsed : null;
  }, [sourceVersion]);

  /** Populate editable paramValues from source after each generation */
  useEffect(() => {
    if (!paramEntries) return;
    const vals: Record<string, string> = {};
    for (const e of paramEntries) vals[e.name] = String(e.value);
    setParamValues(vals);
    paramValuesRef.current = vals;
  }, [paramEntries]);

  /* ─── Parameter History ─── */

  /* ─── errorInfo for Full Report ─── */
  const errorDetails = llmInfo && !llmInfo.startsWith('Template:') && llmInfo !== ''
    ? llmInfo
    : null;

  const handleImproveDesign = useCallback(() => {
    handleAutoOptimize();
  }, [handleAutoOptimize]);

  /**
   * Auto Fix: fix → re-analyze → compare → iterate.
   * Loops up to 3 iterations, stops when score improves or no progress.
   */
  const handleAutoFix = useCallback(async () => {
    if (!templateSourceRef.current || gateIssues.length === 0) return;

    const originalScore = confidenceReport?.overallScore ?? 0;
    let currentSource = templateSourceRef.current;
    let currentStlBytes = stlBytesRef.current;
    let prevScore = originalScore;

    setLoading(true);
    setError(null);

    for (let iter = 1; iter <= 3; iter++) {
      setAutoFixState({
        active: true,
        iteration: iter,
        maxIterations: 3,
        reason: `Fix iteration ${iter}/3`,
        previousScore: originalScore,
        currentScore: prevScore,
        improvement: 0,
      });

      try {
        // 1. Call the edit endpoint
        const res = await fetch('/api/cad/generate/edit', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            source: currentSource,
            issues: gateIssues.map((i) => ({
              type: i.severity === 'error' ? 'thin_wall' : 'overhang',
              priority: i.severity === 'error' ? 'high' : 'medium',
              description: i.message,
              recommendation: i.suggestion,
            })),
            prompt,
            meshTolerance: { linear: 0.02, angular: 0.05 },
          }),
          signal: AbortSignal.timeout(120_000),
        });

        const data = await res.json();
        if (!data.ok) throw new Error(data.error?.detail ?? 'Auto-fix failed');

        // 2. Parse the fixed STL
        const stlBytes = Uint8Array.from(atob(data.stlBase64), (c) => c.charCodeAt(0));
        const geo = parseSTL(stlBytes.buffer);

        // 3. Re-analyze the fixed geometry
        const { unified, gate, issues } = await runCadAnalysis(geo, {
          fileName: `${prompt}.stl`,
          prompt,
          material,
          quality: 'SUCCESS',
          language,
        });

        const newScore = gate.overallScore;
        const improvement = newScore - prevScore;

        // 4. Update state with the fixed geometry
        setGeometry(geo);
        setAnalysis(unified);
        setConfidenceReport(gate);
        setGateIssues(issues);
        stlBytesRef.current = stlBytes.buffer;
        currentStlBytes = stlBytes.buffer;

        if (data.source) {
          currentSource = data.source;
          templateSourceRef.current = data.source;
          setSourceVersion((v) => v + 1);
        }

        // 5. Check convergence
        const converged =
          gate.verdict === 'PASS' ||
          newScore >= 75 ||
          iter >= 3 ||
          improvement < 5;

        setAutoFixState({
          active: false,
          iteration: iter,
          maxIterations: 3,
          reason: converged
            ? (gate.verdict === 'PASS' ? `Passed at ${newScore}%` : `Converged at ${newScore}%`)
            : `Score ${prevScore} → ${newScore} (+${improvement}), trying again…`,
          previousScore: originalScore,
          currentScore: newScore,
          improvement,
        });

        if (converged) {
          setRightTab('cad');
          setLoading(false);
          return;
        }

        prevScore = newScore;
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        setError(`Auto-fix failed at iteration ${iter}: ${msg}`);
        setAutoFixState(null);
        setLoading(false);
        return;
      }
    }

    setRightTab('cad');
    setLoading(false);
  }, [gateIssues, prompt, material, language, confidenceReport?.overallScore]);

  const handleNewDesign = useCallback(() => {
    setGeometry(null);
    setAnalysis(null);
    setConfidenceReport(null);
    setGateIssues([]);
    setError(null);
    setStages([]);
    stlBytesRef.current = null;
    templateSourceRef.current = null;
    setSourceVersion(v => v + 1);
    setLlmInfo('');
    setImprovementResult(null);
    setOptimizationState(null);
    setParamValues({});
    paramValuesRef.current = {};
    setRightTab('cad');
    setParamHistory([]);
    historyIndexRef.current = -1;
    setHistoryIndex(-1);
    if (debounceRef.current) clearTimeout(debounceRef.current);
  }, []);

  const hasGeometry = geometry != null;
  const bridgeState = useCADBridgeHealth();

  return (
    <div className={`relative flex flex-col h-[calc(100dvh-7rem)] mt-28 lg:mt-14 lg:h-[calc(100vh-3.5rem)] lg:grid lg:grid-rows-[1fr] ${hasGeometry ? 'lg:grid-cols-[280px_1fr_380px]' : 'lg:grid-cols-[280px_1fr]'}`}>
      {/* ── LEFT PANEL (desktop: grid item · mobile: bottom sheet) ── */}
      <div className={`flex-col border-r border-border/15 bg-card/30 overflow-y-auto ${
        mobilePanel === 'left' ? 'fixed bottom-0 left-0 right-0 z-30 max-h-[75dvh] flex' : 'hidden'
      } lg:flex lg:static lg:max-h-none lg:z-auto`}>
        {/* Prompt input */}
        <div className="px-4 pt-5 pb-3 space-y-4">
          <textarea
            value={prompt}
            onChange={e => setPrompt(e.target.value)}
            onKeyDown={e => { if (e.key === 'Enter' && !e.shiftKey && !loading) { e.preventDefault(); handleGenerate(); }}}
            className="w-full h-[130px] resize-none bg-background border border-border/25 rounded-sm px-4 py-3 text-sm font-mono leading-relaxed text-foreground placeholder:text-muted-foreground/30 focus:outline-none focus:border-primary/50 transition-colors"
            placeholder={t('cadDescribePlaceholder')}
          />

          {/* GENERATE + NEW DESIGN + DOWNLOAD */}
          <div className="flex items-stretch gap-3">
            {loading ? (
              <button onClick={handleCancel}
                className="flex-1 h-11 inline-flex items-center justify-center gap-2 bg-red-500/20 text-red-400 border border-red-500/30 rounded-sm px-5 text-sm font-mono font-bold hover:bg-red-500/30 transition-all">
                <Square className="w-4 h-4" />
                {t('cadCancel')}
              </button>
            ) : (
              <button onClick={() => handleGenerate()}
                className="flex-1 h-11 inline-flex items-center justify-center gap-2 bg-foreground text-background rounded-sm px-5 text-sm font-mono font-bold hover:bg-foreground/90 disabled:opacity-30 transition-all">
                <Sparkles className="w-4 h-4" />
                {t('cadGenerate')}
              </button>
            )}
            <button onClick={handleNewDesign} disabled={loading} title={t('cadNewDesign')}
              className="h-11 w-11 inline-flex items-center justify-center border border-border/40 text-muted-foreground hover:text-foreground hover:border-foreground/30 rounded-sm transition-all shrink-0">
              <RotateCcw className="w-4 h-4" />
            </button>
            {stlBytesRef.current && (
              <button onClick={downloadSTL} title={t('cadDownloadStl')}
                className="h-11 w-11 inline-flex items-center justify-center border border-border/40 text-muted-foreground hover:text-foreground hover:border-foreground/30 rounded-sm transition-all shrink-0">
                <Download className="w-4 h-4" />
              </button>
            )}
            {requestId && (
              <button onClick={downloadSTEP} title={t('cadDownloadStep')}
                className="h-11 w-11 inline-flex items-center justify-center border border-border/40 text-muted-foreground hover:text-foreground hover:border-foreground/30 rounded-sm transition-all shrink-0">
                <FileText className="w-4 h-4" />
              </button>
            )}
            {geometry && (
              <button onClick={download3MF} title={t('meshDownload3mf')}
                className="h-11 w-11 inline-flex items-center justify-center border border-border/40 text-muted-foreground hover:text-foreground hover:border-foreground/30 rounded-sm transition-all shrink-0">
                <Box className="w-4 h-4" />
              </button>
            )}
          </div>
          {/* Only claim "desktop only" once the engine probe actually failed —
              on a web build that reaches a local engine, generation does work. */}
          {!window.desktop?.isDesktop && bridgeState === 'offline' && (
            <div className="mt-3 text-[11px] font-mono text-muted-foreground/40 leading-relaxed">
              ⚠ No CAD engine reachable. Generation needs the engine on this machine — start it with `pnpm dev:server`, or use 3DP Agent for Mac. Without it, only STL analysis works.
            </div>
          )}
        </div>

        {/* Error inline */}
        {error && (
          <div className="px-4 mt-3 text-sm text-red-400/80 font-mono whitespace-pre-wrap">{error}</div>
        )}

        {/* Edit warning */}
        {editWarning && (
          <div className="px-4 mt-3 flex items-start gap-2 py-2 border-t border-amber-500/15">
            <AlertTriangle className="w-3.5 h-3.5 text-amber-400/60 shrink-0 mt-0.5" />
            <span className="text-sm text-amber-400/70 font-mono leading-relaxed">{editWarning}</span>
          </div>
        )}

        {/* DESIGN STARTERS (always visible) */}
        <div className="px-4 mt-5 space-y-5">
          <div className="text-[13px] text-muted-foreground/30 font-mono tracking-[0.2em]">{t('cadDesignStarters')}</div>
          {Object.entries(DESIGN_STARTERS).map(([category, items]) => (
            <div key={category} className="space-y-1.5">
              <div className="text-[15px] text-muted-foreground/50 font-mono tracking-wide">{CATEGORY_GLYPH[category]} {t(CATEGORY_LABEL[category])}</div>
              <div className="space-y-0.5">
                {items.map(item => (
                  <button key={item.name} onClick={() => { setPrompt(item.prompt); handleGenerate(item.prompt); }}
                    className="block w-full text-left text-[13px] font-mono text-muted-foreground/50 hover:text-primary transition-colors py-1 px-2 rounded-sm hover:bg-card/40">
                    {t(STARTER_LABEL[item.name])}
                  </button>
                ))}
              </div>
            </div>
          ))}
        </div>

        {/* Recent Designs */}
        {cadRunHistory.length > 0 && (
          <div className="px-4 mt-5">
            <div className="text-sm text-muted-foreground/40 font-mono tracking-[0.2em] mb-2">{t('cadRecentDesigns')}</div>
            <div className="space-y-0.5">
              {cadRunHistory.slice(-5).reverse().map(r => (
                <div key={r.id} className="flex items-center gap-2 px-2 py-1.5 text-[13px] font-mono text-muted-foreground/50 hover:text-foreground hover:bg-card/30 rounded-sm transition-colors cursor-pointer"
                  onClick={() => { setPrompt(r.prompt); }}>
                  <span className={`w-1.5 h-1.5 rounded-full shrink-0 ${r.verdict === 'PASS' ? 'bg-emerald-400/50' : r.verdict === 'WARN' ? 'bg-amber-400/50' : 'bg-red-400/50'}`} />
                  <span className="truncate flex-1">{r.prompt}</span>
                  <span className="tabular-nums text-muted-foreground/40 shrink-0">{r.confidence}%</span>
                </div>
              ))}
            </div>
          </div>
        )}

        {/* Bottom controls (STATE 3 only) */}
        {hasGeometry && (
          <div className="mt-auto px-4 py-3 border-t border-border/15 flex items-center gap-2">
            <button onClick={handleImproveDesign} disabled={loading || !geometry}
              className="flex-1 h-9 inline-flex items-center justify-center gap-1.5 bg-primary/10 text-primary rounded-sm text-sm font-mono hover:bg-primary/20 disabled:opacity-30 transition-all">
              <RefreshCw className="w-3.5 h-3.5" /> {t('cadImproveDesign')}
            </button>
            <button onClick={handleNewDesign}
              className="h-9 px-2.5 inline-flex items-center justify-center gap-1 border border-border/40 text-muted-foreground hover:text-foreground hover:border-foreground/30 rounded-sm text-sm font-mono transition-all">
              <RotateCcw className="w-3.5 h-3.5" /> {t('cadReset')}
            </button>
          </div>
        )}
      </div>

      {/* ── CENTER: Viewport ── */}
      <section className="relative overflow-hidden bg-card/20 flex-1 min-h-0">
        {/* Mobile bottom-sheet backdrop */}
        {mobilePanel && (
          <div className="absolute inset-0 z-20 bg-black/50 lg:hidden" onClick={() => setMobilePanel(null)} />
        )}
        {/* Engine health (top-left, subtle) */}
        <div className="absolute top-3 left-4 z-10 flex items-center gap-1.5">
          <span className={`w-1.5 h-1.5 rounded-full shrink-0 ${
            bridgeState === 'online' ? 'bg-emerald-400' :
            bridgeState === 'offline' ? 'bg-red-400' : 'bg-amber-400 animate-pulse'
          }`} />
          <span className="text-[10px] font-mono text-muted-foreground/40">
            {bridgeState === 'online' ? t('cadBridgeOnline') :
             bridgeState === 'offline' ? t('cadBridgeOffline') : t('cadBridgeChecking')}
          </span>
        </div>
        {/* Verdict overlay (STATE 3 only) */}
        <VerdictOverlay verdict={verdict} score={score} visible={analysis != null} />

        {/* Generation stages overlay (STATE 2 only) */}
        {loading && stages.length > 0 && !hasGeometry && (
          <div className="absolute inset-0 z-10 flex items-center justify-center">
            <div className="flex flex-col gap-3 px-5 py-4 bg-background/70 backdrop-blur border border-border/15 rounded-sm min-w-[280px] max-w-[calc(100vw-2rem)]">
              <div className="text-sm text-muted-foreground/40 font-mono tracking-[0.2em] mb-1">{t('cadGenerating')}</div>
              {stages.map(s => (
                <div key={s.id} className="flex items-center gap-2 text-sm font-mono text-muted-foreground/60">
                  <span className={`w-2 h-2 rounded-full shrink-0 ${
                    s.status === 'done' ? 'bg-emerald-400/60' :
                    s.status === 'running' ? 'bg-primary/60 animate-pulse' :
                    s.status === 'error' ? 'bg-red-400/60' :
                    'bg-muted-foreground/20'
                  }`} />
                  <span>{s.label}</span>
                  {s.elapsedMs > 0 && <span className="text-muted-foreground/40 tabular-nums ml-auto">{s.elapsedMs}ms</span>}
                </div>
              ))}
              {totalTime > 0 && <span className="text-sm text-emerald-400/60 font-mono tabular-nums mt-1">{t('cadTotal')}: {totalTime}ms</span>}
            </div>
          </div>
        )}

        {/* Viewport bottom controls */}
        <div className="absolute bottom-4 left-5 right-5 z-10 flex items-center gap-2 flex-wrap lg:flex-nowrap">
          {/* Mobile: open the side panels as bottom sheets */}
          <div className="flex items-center gap-2 lg:hidden">
            <button onClick={() => setMobilePanel(p => (p === 'left' ? null : 'left'))}
              className="h-8 px-3 inline-flex items-center gap-1.5 border border-border/40 bg-background/80 backdrop-blur rounded-sm text-[11px] font-mono text-muted-foreground hover:text-foreground">
              <Sparkles className="w-3.5 h-3.5" /> {t('cadTabCad')}
            </button>
            {hasGeometry && analysis && (
              <button onClick={() => setMobilePanel(p => (p === 'right' ? null : 'right'))}
                className="h-8 px-3 inline-flex items-center gap-1.5 border border-border/40 bg-background/80 backdrop-blur rounded-sm text-[11px] font-mono text-muted-foreground hover:text-foreground">
                <CheckCircle2 className="w-3.5 h-3.5" /> {t('cadTabAnalysis')}
              </button>
            )}
          </div>
          <MaterialSelector current={cadMaterialId} onChange={setCadMaterialId} />
          <div className="ml-auto" />
          <FitViewButton onFit={() => setFitKey(k => k + 1)} title={t('cadFitView')} />
        </div>

        {/* Three.js Canvas */}
        <Canvas dpr={[1, isMobile ? 1.5 : 2]} gl={{ antialias: !isMobile, alpha: true }} style={{ background: 'transparent' }}>
          <PerspectiveCamera makeDefault position={[0, 0, 8]} fov={55} />
          <Environment preset="studio" />
          <ambientLight intensity={0.3} color={COLORS.cadViewport.ambient} />
          <directionalLight position={[6, 7, 5]} intensity={0.8} color={COLORS.cadViewport.keyLight} />
          <directionalLight position={[-7, 4, -4]} intensity={0.3} color={COLORS.cadViewport.fillLight} />
          <pointLight position={[0, 5, 6]} intensity={0.2} color={COLORS.cadViewport.rimLight} />
          <Grid args={[200, 200]} cellSize={10} cellThickness={0.3} cellColor={COLORS.cadViewport.gridCell} sectionSize={50} sectionThickness={0.7} sectionColor={COLORS.cadViewport.gridSection} fadeDistance={180} fadeStrength={1} position={[0, -0.02, 0]} />
          {hasGeometry ? <PreviewMesh geometry={geometry} preset={cadPreset} fitKey={fitKey} /> : <PreviewPlaceholder />}
          <OrbitControls enableDamping dampingFactor={0.05} rotateSpeed={1.0} screenSpacePanning={true} />
        </Canvas>
      </section>

      {/* ── RIGHT: Parametric CAD Controller + Analysis ── */}
      {hasGeometry && analysis ? (
        <div className={`flex-col border-l border-border/15 bg-card/30 overflow-y-auto ${
          mobilePanel === 'right' ? 'fixed bottom-0 left-0 right-0 z-30 max-h-[75dvh] flex' : 'hidden'
        } lg:flex lg:static lg:max-h-none lg:z-auto`}>

          {/* ── Tab bar ── */}
          <div className="flex border-b border-border/15 shrink-0">
            <button onClick={() => setRightTab('cad')}
              className={`flex-1 h-10 text-[12px] font-mono tracking-[0.15em] transition-colors ${
                rightTab === 'cad'
                  ? 'text-foreground border-b-2 border-foreground/40 bg-card/40'
                  : 'text-muted-foreground/40 hover:text-muted-foreground/70'
              }`}>{t('cadTabCad')}</button>
            <button onClick={() => setRightTab('analysis')}
              className={`flex-1 h-10 text-[12px] font-mono tracking-[0.15em] transition-colors ${
                rightTab === 'analysis'
                  ? 'text-foreground border-b-2 border-foreground/40 bg-card/40'
                  : 'text-muted-foreground/40 hover:text-muted-foreground/70'
              }`}>{t('cadTabAnalysis')}</button>
          </div>

          {/* ── CAD TAB ── */}
          {rightTab === 'cad' && (
            paramEntries ? (
              <DynamicParamsPanel
                params={paramEntries}
                values={paramValues}
                sectionsOpen={sectionsOpen}
                onToggleSection={(s) => setSectionsOpen(prev => ({ ...prev, [s]: !prev[s] }))}
                onChange={handleParamChange}
                onStep={handleStep}
                canUndo={historyIndex > 0}
                canRedo={historyIndex < paramHistory.length - 1}
                onUndo={handleUndo}
                onRedo={handleRedo}
                t={t}
              />
            ) : (
              <div className="p-5 text-[12px] font-mono text-muted-foreground/40 leading-relaxed">
                {t('cadNoParams')}
              </div>
            )
          )}

          {/* ── ANALYSIS TAB ── */}
          {rightTab === 'analysis' && (
            <div className="p-4 space-y-4">

              {/* Manufacturing Confidence */}
              <div className="text-center">
                <div className="text-[11px] text-muted-foreground/40 font-mono tracking-[0.2em] mb-1.5">{t('cadMfgConfidence')}</div>
                <span className="text-4xl font-bold font-mono tabular-nums tracking-tight" style={{ color: scoreColor(score) }}>
                  {score}%
                </span>
                <div className={`inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-sm border mt-2 text-[12px] font-bold font-mono ${
                  verdict === 'PASS' ? 'border-emerald-500/30 text-emerald-400 bg-emerald-500/10' :
                  verdict === 'WARN' ? 'border-amber-500/30 text-amber-400 bg-amber-500/10' :
                  'border-red-500/30 text-red-400 bg-red-500/10'
                }`}>
                  {verdict === 'PASS' ? <CheckCircle2 className="w-3 h-3" /> :
                   verdict === 'WARN' ? <AlertTriangle className="w-3 h-3" /> :
                   <XCircle className="w-3 h-3" />}
                  <span>{verdict}</span>
                </div>
              </div>

              {/* Model Source */}
              {llmInfo && (
                <div className="text-center pt-1">
                  <span className={`text-[10px] font-mono tracking-[0.2em] px-2 py-0.5 rounded-sm border ${
                    llmInfo.startsWith('Template:')
                      ? 'text-amber-400/60 border-amber-400/20 bg-amber-400/5'
                      : 'text-primary/60 border-primary/20 bg-primary/5'
                  }`}>
                    {llmInfo.startsWith('Template:') ? t('cadTemplate') : t('cadAiGenerated')}
                  </span>
                </div>
              )}

              {/* Auto Repair status */}
              {repairInfo && (
                <div className="text-center pt-0.5">
                  <span className={`text-[10px] font-mono tracking-[0.15em] px-2 py-0.5 rounded-sm border ${
                    repairInfo.repaired
                      ? repairInfo.repairType === 'fillet' || repairInfo.repairType === 'builder'
                        ? 'text-emerald-400/60 border-emerald-400/20 bg-emerald-400/5'
                        : 'text-amber-400/60 border-amber-400/20 bg-amber-400/5'
                      : 'text-muted-foreground/30 border-muted-foreground/10'
                  }`}>
                    {repairInfo.repaired
                      ? `${t('cadAutoRepair')} · ${repairInfo.repairType.toUpperCase()} · ${repairInfo.attempts}`
                      : t('cadAutoRepairNotNeeded')}
                  </span>
                </div>
              )}

              {/* Auto-Fix DfAM iteration status */}
              {autoFixState && (
                <div className="text-center pt-0.5 space-y-0.5">
                  <span className="text-[10px] font-mono tracking-[0.15em] px-2 py-0.5 rounded-sm border text-cyan-400/60 border-cyan-400/20 bg-cyan-400/5">
                    {autoFixState.active
                      ? `DfAM Auto-Fix · iteration ${autoFixState.iteration}/${autoFixState.maxIterations}`
                      : `DfAM Auto-Fix · done`}
                  </span>
                  {!autoFixState.active && autoFixState.improvement !== 0 && (
                    <div className="text-[10px] font-mono tracking-wider">
                      <span className="text-muted-foreground/40">{autoFixState.previousScore}%</span>
                      <span className="text-muted-foreground/20 mx-1">→</span>
                      <span className={autoFixState.improvement > 0 ? 'text-green-400/70' : 'text-red-400/70'}>
                        {autoFixState.currentScore}%
                      </span>
                      <span className={autoFixState.improvement > 0 ? 'text-green-400/50' : 'text-red-400/50'}>
                        ({autoFixState.improvement > 0 ? '+' : ''}{autoFixState.improvement})
                      </span>
                    </div>
                  )}
                </div>
              )}

              {/* Print Check */}
              <div className="space-y-1.5">
                <div className="text-[11px] text-muted-foreground/40 font-mono tracking-[0.2em]">{t('cadPrintCheck')}</div>
                <div className="p-2.5 border border-border/15 rounded-sm space-y-1">
                  <TechRow label={t('cadBedFit')} value={bf ? (bf.fits ? `✓ ${bf.printerProfile.name}` : `✗ ${bf.printerProfile.name}`) : '—'} badge={bf?.fits ? 'pass' : bf?.fits === false ? 'fail' : undefined} />
                  <TechRow label={t('cadMaterial')} value={(material?.name ?? materialName) || '—'} />
                  <TechRow label={t('cadSupport')} value={sp?.totalSupportVolumeMm3 != null ? `${Math.round(sp.totalSupportVolumeMm3)} mm³` : '—'} />
                  <TechRow label={t('cadPrintTime')} value={pt ? `${pt.estimatedPrintTimeHours.toFixed(1)} h` : '—'} />
                  <TechRow label={t('cadMaterialWt')} value={pt ? `${pt.materialWeightGrams.toFixed(1)} g` : '—'} />
                  <TechRow label={t('cadCost')} value={pt ? `$${pt.materialCostUsd.toFixed(2)}` : '—'} />
                </div>
              </div>

              {/* Key Issues */}
              {gateIssues.length > 0 && (
                <div className="space-y-1">
                  <div className="text-[11px] text-muted-foreground/40 font-mono tracking-[0.2em]">{t('cadKeyIssues')}</div>
                  {gateIssues.slice(0, 3).map((issue, i) => (
                    <div key={i} className="flex items-start gap-2 text-[12px] font-mono leading-relaxed">
                      <span className={`w-1.5 h-1.5 rounded-full shrink-0 mt-1 ${
                        issue.severity === 'error' ? 'bg-red-400' :
                        issue.severity === 'warning' ? 'bg-amber-400' : 'bg-emerald-400'
                      }`} />
                      <span className="text-muted-foreground/60">{issue.message}</span>
                    </div>
                  ))}
                </div>
              )}

              {/* IMPROVE DESIGN */}
              {confidenceReport?.repairSuggestions && confidenceReport.repairSuggestions.length > 0 && (
                <button onClick={handleImproveDesign} disabled={loading}
                  className="w-full h-9 inline-flex items-center justify-center gap-2 bg-foreground text-background rounded-sm text-sm font-mono font-bold hover:bg-foreground/90 disabled:opacity-30 transition-all">
                  <RefreshCw className="w-4 h-4" /> {t('cadImproveDesign')}
                </button>
              )}

              {/* AUTO FIX — rule-based DfAM geometry repair */}
              {gateIssues.length > 0 && !loading && (
                <button onClick={handleAutoFix}
                  className="w-full h-9 inline-flex items-center justify-center gap-2 bg-cyan-500/15 text-cyan-400 border border-cyan-500/30 rounded-sm text-sm font-mono font-bold hover:bg-cyan-500/25 transition-all">
                  <Wand2 className="w-4 h-4" /> Auto Fix ({gateIssues.length} issues)
                </button>
              )}

              {/* AI Optimization + Design Evolution (only after IMPROVE DESIGN click) */}
              {optimizationState && (
                <div className="space-y-3 p-3 border border-primary/15 bg-primary/5 rounded-sm">
                  <div className="text-sm text-muted-foreground/50 font-mono tracking-wider">{t('cadOptimizationPlan')}</div>
                  <div className="space-y-1">
                    <div className="text-[13px] text-muted-foreground/50">{t('cadDetected')}</div>
                    <div className="text-[13px] text-foreground/80 font-mono">{optimizationState.plan.detected}</div>
                  </div>
                  <div className="space-y-1">
                    <div className="text-[13px] text-muted-foreground/50">{t('cadAction')}</div>
                    <div className="text-[13px] text-primary/90 font-mono">
                      {optimizationState.plan.action === 'wall_thickening' ? t('cadThickenWalls') :
                       optimizationState.plan.action === 'orientation_change' ? t('cadRotateOrientation') :
                       t('cadNoAction')}
                    </div>
                  </div>
                  <div className="border-t border-border/10 pt-3">
                    <div className="text-sm text-muted-foreground/50 font-mono mb-2">{t('cadDesignEvolution')}</div>
                    <div className="space-y-1">
                      <MetricDeltaRow label={t('cadConfidence')} before={optimizationState.beforeConfidence} after={optimizationState.afterConfidence} beforeDisplay={`${optimizationState.beforeConfidence}%`} afterDisplay={`${optimizationState.afterConfidence}%`} higherBetter />
                      <MetricDeltaRow label={t('cadIssues')} before={optimizationState.beforeIssues} after={optimizationState.afterIssues} beforeDisplay={`${optimizationState.beforeIssues}`} afterDisplay={`${optimizationState.afterIssues}`} higherBetter={false} />
                      <MetricDeltaRow label={t('cadOverhangArea')} before={optimizationState.beforeMetrics?.overhangAreaPercent ?? 0} after={optimizationState.afterMetrics?.overhangAreaPercent ?? 0} beforeDisplay={`${optimizationState.beforeMetrics?.overhangAreaPercent ?? 0}%`} afterDisplay={`${optimizationState.afterMetrics?.overhangAreaPercent ?? 0}%`} higherBetter={false} />
                      <MetricDeltaRow label={t('cadSupportVol')} before={optimizationState.beforeMetrics?.supportVolumeMm3 ?? 0} after={optimizationState.afterMetrics?.supportVolumeMm3 ?? 0} beforeDisplay={`${optimizationState.beforeMetrics?.supportVolumeMm3 ?? 0} mm³`} afterDisplay={`${optimizationState.afterMetrics?.supportVolumeMm3 ?? 0} mm³`} higherBetter={false} />
                      <MetricDeltaRow label={t('cadMfgRisk')} before={optimizationState.beforeMetrics?.manufacturingRisk ?? 0} after={optimizationState.afterMetrics?.manufacturingRisk ?? 0} beforeDisplay={`${optimizationState.beforeMetrics?.manufacturingRisk ?? 0}`} afterDisplay={`${optimizationState.afterMetrics?.manufacturingRisk ?? 0}`} higherBetter={false} />
                    </div>
                  </div>
                </div>
              )}

              {/* VIEW FULL REPORT toggle */}
              <button onClick={() => setDetailsOpen(v => !v)}
                className="w-full h-9 inline-flex items-center justify-center gap-2 border border-border/40 text-muted-foreground hover:text-foreground hover:border-foreground/30 rounded-sm text-[12px] font-mono transition-all">
                {detailsOpen ? t('cadHideFullReport') : t('cadViewFullReport')}
              </button>

              {detailsOpen && <>
                <div className="border-t border-border/10" />

                {/* Readiness */}
                {confidenceReport?.risks && (
                  <div className="space-y-2">
                    <div className="text-sm text-muted-foreground/50 font-mono tracking-wider">{t('cadReadiness')}</div>
                    <div className="grid grid-cols-3 gap-2">
                      <CompactRiskCard title={t('cadStructural')} risk={confidenceReport.risks.structural} />
                      <CompactRiskCard title={t('cadPrint')} risk={confidenceReport.risks.print} />
                      <CompactRiskCard title={t('cadMfg')} risk={confidenceReport.risks.manufacturing} />
                    </div>
                  </div>
                )}

                {/* Confidence Breakdown */}
                {confidenceReport?.categories && confidenceReport.categories.length > 0 && (
                  <div className="space-y-2">
                    <div className="text-sm text-muted-foreground/50 font-mono tracking-wider">{t('cadConfidenceBreakdown')}</div>
                    {confidenceReport.categories.map(cat => (
                      <div key={cat.id}>
                        <div className="flex items-center justify-between text-[13px] font-mono mb-1">
                          <span className="text-muted-foreground/50">{cat.label}</span>
                          <span className="tabular-nums font-bold" style={{ color: scoreColor(cat.score) }}>{cat.score}%</span>
                        </div>
                        <div className="h-1.5 bg-background/60 rounded-sm overflow-hidden">
                          <div className="h-full rounded-sm transition-all" style={{ width: `${cat.score}%`, background: scoreColor(cat.score) }} />
                        </div>
                      </div>
                    ))}
                  </div>
                )}

                {/* Repair Suggestions */}
                {confidenceReport?.repairSuggestions && confidenceReport.repairSuggestions.length > 0 && (
                  <div className="space-y-2">
                    <div className="text-sm text-muted-foreground/50 font-mono tracking-wider">{t('cadRepairSuggestions')}</div>
                    {confidenceReport.repairSuggestions.map((s, i) => (
                      <div key={i} className="border border-border/15 rounded-sm p-3">
                        <div className="flex items-start gap-2.5">
                          <span className={`text-[11px] font-mono px-1.5 py-0.5 rounded-sm border shrink-0 mt-0.5 ${
                            s.impact === 'high' ? 'bg-red-500/10 text-red-400 border-red-500/20' :
                            s.impact === 'medium' ? 'bg-amber-500/10 text-amber-400 border-amber-500/20' :
                            'bg-emerald-500/10 text-emerald-400 border-emerald-500/20'
                          }`}>{s.impact.toUpperCase()}</span>
                          <div className="min-w-0">
                            <div className="text-[13px] text-foreground/70 font-medium">{s.action}</div>
                            <div className="text-[13px] text-muted-foreground/50 mt-0.5">{s.description}</div>
                          </div>
                        </div>
                      </div>
                    ))}
                  </div>
                )}

                {/* Risk Analysis */}
                {confidenceReport?.explanation?.topRisks && confidenceReport.explanation.topRisks.length > 0 && (
                  <div className="space-y-1">
                    <div className="text-sm text-muted-foreground/50 font-mono tracking-wider">{t('cadRiskAnalysis')}</div>
                    {confidenceReport.explanation.topRisks.map((risk, i) => (
                      <div key={i} className="flex items-center gap-2 text-[13px]">
                        <span className={`w-2 h-2 rounded-full shrink-0 ${risk.impact === 'high' ? 'bg-red-400' : risk.impact === 'medium' ? 'bg-amber-400' : 'bg-emerald-400'}`} />
                        <span className="text-muted-foreground/60">{risk.reason}</span>
                      </div>
                    ))}
                  </div>
                )}

                {/* Technical Metrics */}
                <div className="space-y-3">
                  <div className="text-sm text-muted-foreground/50 font-mono tracking-wider">{t('cadTechnicalMetrics')}</div>
                  <div className="grid grid-cols-2 gap-2">
                    <div className="p-3 border border-border/15 rounded-sm">
                      <div className="text-sm text-muted-foreground/50 font-mono mb-2">{t('cadTopology')}</div>
                      <div className="space-y-1.5">
                        <TechRow label={t('cadTri')} value={topo?.triangleCount} />
                        <TechRow label={t('cadVerts')} value={topo?.vertexCount} />
                        <TechRow label={t('cadShells')} value={topo?.shellCount} />
                        <TechRow label={t('cadManifold')} value={topo?.isManifold ? '✓' : '✗'} badge={topo?.isManifold ? 'pass' : 'fail'} />
                        <TechRow label={t('cadWatertight')} value={v?.isWatertight ? '✓' : '✗'} badge={v?.isWatertight ? 'pass' : 'fail'} />
                        <TechRow label={t('cadHoles')} value={v?.holeCount} />
                      </div>
                    </div>
                    <div className="p-3 border border-border/15 rounded-sm">
                      <div className="text-sm text-muted-foreground/50 font-mono mb-2">{t('cadGeometry')}</div>
                      <div className="space-y-1.5">
                        <TechRow label={t('cadVolume')} value={formatVolume(m, (v) => `${Math.round(v)} mm³`)} />
                        <TechRow label={t('cadSurface')} value={m?.surfaceAreaMm2 != null ? `${Math.round(m.surfaceAreaMm2)} mm²` : '—'} />
                        {bb && <TechRow label={t('cadBBox')} value={`${bb.x.toFixed(0)} × ${bb.y.toFixed(0)} × ${bb.z.toFixed(0)} mm`} />}
                        <TechRow label={t('cadAvgWall')} value={m?.avgWallThicknessMm != null ? `${m.avgWallThicknessMm.toFixed(1)} mm` : '—'} />
                        <TechRow label={t('cadMinWall')} value={m?.minWallThicknessMm != null ? `${m.minWallThicknessMm.toFixed(1)} mm` : '—'} />
                        <TechRow label={t('cadOverhang')} value={m?.overhang?.severity ?? '—'} badge={m?.overhang?.severity} />
                      </div>
                    </div>
                    <div className="col-span-2 p-3 border border-border/15 rounded-sm">
                      <div className="text-sm text-muted-foreground/50 font-mono mb-2">{t('cadPrintability')}</div>
                      <div className="grid grid-cols-2 gap-1.5">
                        {sp && <TechRow label={t('cadSupport')} value={sp.totalSupportVolumeMm3 != null ? `${Math.round(sp.totalSupportVolumeMm3)} mm³` : '—'} />}
                        {sp && <TechRow label={t('cadDifficulty')} value={sp.difficulty ?? '—'} badge={sp.difficulty} />}
                        {bf && <TechRow label={t('cadBed')} value={bf.fits ? `✓ ${bf.printerProfile.name}` : `✗ ${bf.printerProfile.name}`} badge={bf.fits ? 'pass' : 'fail'} />}
                        {pt && <TechRow label={t('cadTime')} value={`${pt.estimatedPrintTimeHours.toFixed(1)} h`} />}
                        {pt && <TechRow label={t('cadMaterial')} value={`${pt.materialWeightGrams.toFixed(1)} g`} />}
                        {pt && <TechRow label={t('cadCost')} value={`$${pt.materialCostUsd.toFixed(2)}`} />}
                      </div>
                    </div>
                  </div>
                </div>

                {/* Mesh Details */}
                <div className="space-y-2">
                  <div className="text-sm text-muted-foreground/50 font-mono tracking-wider">{t('cadMeshDetails')}</div>
                  {gateIssues.length > 0 && gateIssues.map((issue, i) => (
                    <div key={i} className="flex items-start gap-2 text-[13px] leading-relaxed p-2 rounded-sm border border-border/10">
                      {issue.severity === 'error' ? <XCircle className="w-4 h-4 text-red-400 shrink-0 mt-0.5" /> :
                       issue.severity === 'warning' ? <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" /> :
                       <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0 mt-0.5" />}
                      <span className="text-muted-foreground/60">{issue.message}</span>
                    </div>
                  ))}
                </div>

                {/* Error Logs */}
                {errorDetails && (
                  <div className="space-y-1">
                    <div className="text-sm text-muted-foreground/50 font-mono tracking-wider">{t('cadErrorLogs')}</div>
                    <div className="p-3 border border-border/15 rounded-sm text-[12px] font-mono text-muted-foreground/40 leading-relaxed whitespace-pre-wrap">
                      {errorDetails}
                    </div>
                  </div>
                )}</>}

            </div>
          )}

        </div>
      ) : null}
    </div>
  );
}
