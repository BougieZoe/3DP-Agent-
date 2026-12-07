import { useRef, useState, useCallback, useEffect } from 'react';
import { createMeshFromGeometry } from '@/lib/stlLoader';
import { loadModelFile } from '@/lib/modelLoader';
import { Language, getTranslation } from '@/lib/i18n';
import { fromThreeBufferGeometry, type UnifiedAnalysis } from '@/analysis';
import { analyzeWithTelemetry } from '@/lib/analysisProfiling';
import { normalizeModelGeometry } from '@/lib/modelNormalization';
import { autoOrientGeometry } from '@/lib/autoOrient';
import { geometryToStl } from '@/lib/meshOps';
import { sliceSTL, type SliceMetadata, type SliceProvenance, type SlicerId, type SliceLayerInfo } from '@/lib/sliceClient';
import { parseToolpath, type Toolpath } from '@/lib/toolpath';
import { getCachedAnalysis, setCachedAnalysis, hashFileBytes, cacheKeyFromParts } from '@/lib/analysisCache';
import { recordLoopPrint } from '@/lib/loopLedger';
import { saveAnalysisRun } from '@/lib/analysisRuns';
import { logLoopPrediction } from '@/lib/loopWeightFit';
import { scoreBand } from '@/analysis/loop';
import { notifyAnalysisComplete } from '@/lib/notifications';
import { saveProject } from '@/lib/projectStore';
import { snapshotFromAnalysis } from '@/lib/modelVersions';
import { DEFAULT_MATERIAL, type Material } from '@shared/domain/material';
import type { PrintSettings } from '@shared/domain/printSettings';
import type { LengthUnit } from '@shared/domain/geometry';
import * as THREE from 'three';
import { ViewfinderCorners } from '@/components/decorative/ViewfinderCorners';

export interface UploadedModel {
  /** Render/analysis geometry: scaled to mm and centered on the build plate. */
  geometry: THREE.BufferGeometry;
  mesh: THREE.Mesh;
  unifiedAnalysis: UnifiedAnalysis;
  fileName: string;
  /** SHA-256 of the uploaded bytes — identity for history/outcome linkage. */
  fileHash: string;
  /** Local AnalysisRecord id for THIS run; null when history is unavailable. */
  analysisRecordId?: string | null;
  fileSizeBytes?: number;
  /** Declared units of the source file; geometry is normalized to mm before analysis. */
  units: LengthUnit;
  /** Pristine clone of the source geometry — the basis for re-processing on unit change. */
  rawGeometry: THREE.BufferGeometry;
  /** Ground-truth print metrics from real slicer G-code (when available). */
  sliceMetadata?: SliceMetadata;
  /** Provenance info tracking the data source (slicer vs estimate). */
  sliceProvenance?: SliceProvenance;
  /** Real extrusion toolpath parsed from the slicer G-code (print overlay). */
  toolpath?: Toolpath;
  /** Real layer Z heights from the slicer (layer overlay). */
  sliceLayers?: SliceLayerInfo[];
}

interface STLUploadHandlerProps {
  /** Called once all selected files have been analyzed (in upload order).
   *  `received` = how many files were passed in, so the caller can tell a
   *  truncated drop (received < picked) from a processing failure. */
  onModelsLoaded: (models: UploadedModel[], received: number) => void;
  onError: (error: string) => void;
  language?: Language;
  /** Declared source units, owned by the parent so a unit change re-processes the model. */
  units: LengthUnit;
  onUnitsChange: (units: LengthUnit) => void;
  /** Print-technology family for the initial analysis (FDM default). */
  materialFamily?: 'fdm' | 'sla' | 'fgf' | 'sls' | 'slm' | 'mjf' | 'concrete' | 'eco';
  /**
   * Currently selected material, forwarded into the analysis pipeline so
   * material-gated modules (thermal, loop) run on fresh upload — not only
   * after a later material change. Falls back to DEFAULT_MATERIAL.
   */
  material?: Material;
  /**
   * Slim "replace model" affordance for the loaded state. The full dropzone is
   * only correct before a model exists — leaving it in place afterwards pushed
   * every result panel ~300px down the page for no benefit. Drop and click
   * still work; parsing, units and error handling stay in this one component.
   */
  compact?: boolean;
  /**
   * A previously stored file to run through the normal pipeline once on mount
   * (resume from IndexedDB). Consumed via onAutoLoadConsumed so a re-render
   * never reprocesses it.
   */
  autoLoadFile?: File | null;
  onAutoLoadConsumed?: () => void;
  /**
   * The user's real print parameters, when stated.
   *
   * Threaded into the analysis options so a fresh upload is judged against the
   * user's own line width rather than the shipped 0.8 mm assumption, and into
   * the cache key so switching parameters cannot return a result computed under
   * the old ones.
   */
  printSettings?: PrintSettings | null;
}


export function STLUploadHandler({ onModelsLoaded, onError, language = 'en', units, onUnitsChange, materialFamily = 'fdm', material, printSettings = null, compact = false, autoLoadFile = null, onAutoLoadConsumed }: STLUploadHandlerProps) {
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [isLoading, setIsLoading] = useState(false);
  const [isDragging, setIsDragging] = useState(false);
  const [progress, setProgress] = useState<string[]>([]);
  // Wall-clock feedback. The log lines jump between stages, so the bar alone
  // looked frozen on a 20-40s model; an elapsed counter proves it is working.
  const [elapsedMs, setElapsedMs] = useState(0);
  const startedAtRef = useRef(0);
  const timerIdRef = useRef<number | null>(null);
  const setTimerId = (id: number) => {
    if (timerIdRef.current !== null) window.clearInterval(timerIdRef.current);
    timerIdRef.current = id;
  };
  // UI strings live in the shared catalogue. `t` keeps the JSX call sites
  // terse and pins every label this surface needs in one place.
  const t = {
    invalidFile: getTranslation(language, 'upload.invalidFile'),
    parseFailed: getTranslation(language, 'upload.parseFailed'),
    unknownError: getTranslation(language, 'upload.unknownError'),
    uploadFailed: getTranslation(language, 'upload.uploadFailed'),
    loading: getTranslation(language, 'upload.loading'),
    fileSize: getTranslation(language, 'upload.fileSize'),
    parsing: getTranslation(language, 'upload.parsing'),
    computing: getTranslation(language, 'upload.computing'),
    analyzing: getTranslation(language, 'upload.analyzing'),
    complete: getTranslation(language, 'upload.complete'),
    error: getTranslation(language, 'upload.error'),
    drop: getTranslation(language, 'upload.drop'),
    stl: getTranslation(language, 'upload.stl'),
    releaseToUpload: getTranslation(language, 'upload.releaseToUpload'),
    dropModel1: getTranslation(language, 'upload.dropModel1'),
    dropModel2: getTranslation(language, 'upload.dropModel2'),
    browseFiles: getTranslation(language, 'upload.browseFiles'),
    localOnly: getTranslation(language, 'upload.localOnly'),
    replaceModel: getTranslation(language, 'upload.replaceModel'),
    units: getTranslation(language, 'upload.units'),
  };

  const log = (msg: string) => setProgress(p => [...p, msg]);

  const handleFiles = useCallback(async (fileList: FileList | File[]) => {
    const files = Array.from(fileList);
    if (files.length === 0) return;
    const supported = files.filter((f) => /\.(stl|obj|3mf)$/i.test(f.name));
    if (supported.length !== files.length) {
      onError(t.invalidFile);
    }
    if (supported.length === 0) return;

    setIsLoading(true);
    startedAtRef.current = Date.now();
    setElapsedMs(0);
    setTimerId(window.setInterval(() => setElapsedMs(Date.now() - startedAtRef.current), 100));
    const results: UploadedModel[] = [];
    const startTime = Date.now();
    let lastError: string | null = null;

    // Check device memory — warn on low-memory devices
    const nav = navigator as Navigator & { deviceMemory?: number };
    const deviceMemoryGB = nav.deviceMemory ?? 4;
    const isMobile = /iPhone|iPad|iPod|Android/i.test(navigator.userAgent);

    for (const file of supported) {
      const sizeMB = file.size / (1024 * 1024);
      const sizeLabel = sizeMB >= 1
        ? `${sizeMB.toFixed(1)} MB`
        : `${(file.size / 1024).toFixed(1)} KB`;
      setProgress([`> ${t.loading} ${file.name}`, `> ${t.fileSize}: ${sizeLabel}`]);

      // Warn for large files on mobile
      if (isMobile && sizeMB > 30) {
        setProgress(p => [...p, `> ⚠ Large file on mobile — may be slow`]);
      }
      if (sizeMB > 50) {
        setProgress(p => [...p, `> ⚠ Large file — analysis may take a while`]);
      }

      // Check available memory before loading
      if (isMobile && sizeMB > deviceMemoryGB * 50) {
        setProgress(p => [...p, `> ⚠ File too large for device memory (${deviceMemoryGB}GB RAM)`]);
        log(`> SKIPPED ${file.name}: Would exceed device memory`);
        lastError = t.uploadFailed;
        continue;
      }
      try {
        // Read the file ONCE. The buffer is hashed for the cache, then
        // TRANSFERRED into the parse worker — no second full-size allocation
        // (the old flow held two copies of every large STL in memory).
        log(`> READING ${file.name}...`);
        const arrayBuffer = await file.arrayBuffer();
        const pipelineOptions = { fileName: file.name, materialFamily, material: material ?? DEFAULT_MATERIAL, printSettings };

        // Hash BEFORE transferring the buffer to the worker — after the
        // transfer the buffer is detached and the hash cannot be recomputed.
        const fileHash = await hashFileBytes(arrayBuffer);
        const cacheKey = await cacheKeyFromParts(fileHash, pipelineOptions);

        // Geometry + analysis — cache hit skips the pipeline but still needs
        // the BufferGeometry for slicing and 3-D display.
        log(`> PARSING ${file.name}...`);
        const loaded = await loadModelFile(file, arrayBuffer);
        log(`> PARSED OK`);

        const effectiveUnits = loaded.units ?? units;
        const { geometry: normalizedGeometry, rawGeometry } = normalizeModelGeometry(loaded.geometry, effectiveUnits);
        // Auto-orient so the model sits naturally on the build plate
        const geometry = autoOrientGeometry(normalizedGeometry);

        // Check analysis cache before running pipeline
        const cached = await getCachedAnalysis(null, pipelineOptions, cacheKey);
        let unifiedAnalysis: UnifiedAnalysis;
        if (cached) {
          log(`> CACHE HIT — reusing cached result for ${file.name}`);
          unifiedAnalysis = cached.result;
        } else {
          const model = fromThreeBufferGeometry(geometry);
          log(`> ANALYZING ${file.name}...`);
          unifiedAnalysis = await analyzeWithTelemetry(model, pipelineOptions);
          // Cache the result for future uploads
          await setCachedAnalysis(null, pipelineOptions, unifiedAnalysis, file.name, file.size, { cacheKey, fileHash });
        }

        // LOOP ledger — one entry per fresh upload (same fileHash replaces).
        // Runs on cache hits too: re-uploading refreshes the record.
        const loopResult = unifiedAnalysis.loop?.result;
        if (loopResult) {
          const effMaterial = pipelineOptions.material;
          recordLoopPrint({
            fileHash,
            fileName: file.name,
            timestamp: new Date().toISOString(),
            material: effMaterial.name,
            technology: effMaterial.technology,
            partGrams: loopResult.waste.partGrams,
            supportGrams: loopResult.waste.supportGrams,
            totalWasteGrams: loopResult.waste.totalWasteGrams,
            wasteRatio: loopResult.waste.wasteRatio,
            fate: loopResult.waste.fate,
            firstTimeScore: loopResult.firstTime.score,
            expectedFailureCostUsd: loopResult.firstTime.expectedFailureCostUsd,
            monthsCompostMin: loopResult.eol.monthsCompost?.[0] ?? null,
            monthsCompostMax: loopResult.eol.monthsCompost?.[1] ?? null,
          });
          // Calibration trail: prediction + geometry features for future
          // weight fitting against printFeedback outcomes (see loopWeightFit).
          const mRes = unifiedAnalysis.metrics?.result;
          logLoopPrediction({
            fileHash,
            fileName: file.name,
            timestamp: new Date().toISOString(),
            material: effMaterial.name,
            score: loopResult.firstTime.score,
            band: scoreBand(loopResult.firstTime.score),
            drivers: loopResult.firstTime.drivers,
            wasteRatio: loopResult.waste.wasteRatio,
            thinWallRatio: mRes?.thinWallRatio ?? 0,
            overhangRatio: mRes?.overhang.ratio ?? 0,
            supportDifficulty: unifiedAnalysis.support?.result.difficulty ?? 'none',
          });
        }

        // Slice STL to get ground-truth print metrics (time, filament, layers).
        // Only for STL files (binary format) — OBJ/3MF go through estimate path.
        let sliceMetadata: SliceMetadata | undefined;
        let sliceProvenance: SliceProvenance | undefined;
        let toolpath: Toolpath | undefined;
        let sliceLayers: SliceLayerInfo[] | undefined;
        if (file.name.toLowerCase().endsWith('.stl')) {
          try {
            log(`> SLICING ${file.name}...`);
            const stlBytes = geometryToStl(geometry);
            const sliceResult = await sliceSTL({
              stlBytes,
              fileName: file.name,
              slicer: 'prusaslicer',
              autoDropToBed: true,
            });
            sliceMetadata = sliceResult.metadata;
            sliceProvenance = {
              slicerId: 'prusaslicer',
              slicedAt: new Date().toISOString(),
              profileUsed: 'default',
              autoDropToBed: true,
            };
            sliceLayers = sliceResult.layers;
            try {
              toolpath = parseToolpath(sliceResult.gcode);
              log(`> TOOLPATH: ${toolpath.totalPoints} extrusion pts / ${toolpath.layers.length} layers${toolpath.decimated ? ' (decimated)' : ''}`);
            } catch (parseErr) {
              // Toolpath parse failure degrades overlays only — metrics stand.
              console.warn('[STLUploadHandler] toolpath parse failed:', parseErr);
            }
            log(`> SLICE COMPLETE: ${sliceMetadata.printTimeMinutes.toFixed(1)}min, ${sliceMetadata.filamentGrams.toFixed(1)}g`);
          } catch (err) {
            // Slice failure does not block upload — fall back to volume estimates.
            console.warn('[STLUploadHandler] slice failed, using estimates:', err);
            log(`> SLICE UNAVAILABLE (using estimates)`);
          }
        }

        const mesh = createMeshFromGeometry(geometry);
        const analysisRecordId = (
          await saveAnalysisRun({
            analysis: unifiedAnalysis,
            fileName: file.name,
            fileHash,
            fileSizeBytes: file.size,
            units: effectiveUnits,
            language,
            material: material ?? DEFAULT_MATERIAL,
            materialFamily,
            slicer: sliceMetadata
              ? {
                  source: 'slicer',
                  slicerId: sliceProvenance?.slicerId ?? null,
                  printTimeMinutes: sliceMetadata.printTimeMinutes,
                  layerCount: sliceMetadata.layerCount,
                }
              : null,
          })
        )?.id ?? null;
        results.push({
          geometry,
          mesh,
          unifiedAnalysis,
          fileName: file.name,
          fileHash,
          analysisRecordId,
          fileSizeBytes: file.size,
          units: effectiveUnits,
          rawGeometry,
          sliceMetadata,
          sliceProvenance,
          toolpath,
          sliceLayers,
        });

        // Keep the original bytes so a reload can resume this model (bounded
        // by projectStore's size + count budgets; never blocks the upload).
        void saveProject(file, effectiveUnits, snapshotFromAnalysis(unifiedAnalysis));

        // Fire-and-forget notifications (webhook/email) — don't block the UI
        notifyAnalysisComplete(file.name, unifiedAnalysis, DEFAULT_MATERIAL, Date.now() - startTime)
          .catch(() => {});
      } catch (error) {
        console.error('[STLUploadHandler] processing failed:', error);
        const msg = error instanceof Error ? error.message : t.unknownError;
        log(`> ${t.error} ${file.name}: ${msg}`);
        lastError = `${t.parseFailed}${msg}`;
      }
    }
    if (results.length > 0) {
      onModelsLoaded(results, supported.length);
    } else if (lastError) {
      // Every file failed — surface a real error instead of silently resetting
      // to the upload box (the previous "no error message" crash UX).
      onError(lastError);
    }
    if (timerIdRef.current !== null) { window.clearInterval(timerIdRef.current); timerIdRef.current = null; }
    setElapsedMs(Date.now() - startedAtRef.current);
    setIsLoading(false);
  }, [onModelsLoaded, onError, t, units, materialFamily, material, printSettings]);

  // Resume: run a stored file through the exact same pipeline as a drop.
  useEffect(() => {
    if (!autoLoadFile) return;
    void handleFiles([autoLoadFile]);
    onAutoLoadConsumed?.();
    // Intentionally keyed on the file only: handleFiles identity changes with
    // every render and re-running the analysis would loop.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [autoLoadFile]);

  // The only picker backend. Guard so a dead or unrendered ref fails loudly
  // instead of silently doing nothing.
  const openFilePicker = () => {
    const input = fileInputRef.current;
    if (!input || !input.isConnected || input.getClientRects().length === 0) {
      console.warn('[STLUploadHandler] file input is not activatable', {
        present: !!input, connected: !!input?.isConnected,
        rects: input?.getClientRects().length ?? -1,
      });
      return;
    }
    input.click();
  };

  const handleDragOver = (e: React.DragEvent) => { e.preventDefault(); setIsDragging(true); };
  const handleDragLeave = () => setIsDragging(false);
  const handleDrop = (e: React.DragEvent) => {
    e.preventDefault();
    setIsDragging(false);
    // dataTransfer.items is the reliable source for multi-file drags — some
    // browsers (Finder drags on macOS) only expose the FIRST file in
    // dataTransfer.files and hide the rest. Fall back to files when items
    // is unavailable.
    const items = Array.from(e.dataTransfer.items ?? []);
    const fromItems = items
      .filter((i) => i.kind === 'file')
      .map((i) => i.getAsFile())
      .filter((f): f is File => f !== null);
    const fromFiles = Array.from(e.dataTransfer.files ?? []);
    if (fromItems.length > 0) handleFiles(fromItems);
    else if (fromFiles.length > 0) handleFiles(fromFiles);
  };

  if (isLoading) {
    // Compute a rough progress estimate from the log messages
    const total = progress.length;
    const done = progress.filter(m => m.includes('✓') || m.includes('COMPLETE') || m.includes('CACHE HIT')).length;
    const pct = total > 0 ? Math.round((done / total) * 100) : 0;

    return (
      <div className="border border-primary/30 rounded-sm p-5 bg-card font-mono space-y-2 border-glow">
        {/* Progress bar */}
        <div className="w-full h-1.5 bg-border/30 rounded-full overflow-hidden">
          <div
            className="h-full bg-primary/70 rounded-full transition-all duration-300"
            style={{ width: `${Math.max(pct, 5)}%` }}
          />
        </div>
        <div className="flex items-center justify-between text-[10px] text-muted-foreground/50">
          <span>{(elapsedMs / 1000).toFixed(1)}s</span>
          <span className="text-right">{pct}%</span>
        </div>

        {/* Log lines */}
        {progress.map((msg, i) => (
          <div key={i} className={`text-xs ${msg.includes(t.error) ? 'text-red-400' : msg.includes('✓') || msg.includes('CACHE HIT') ? 'text-emerald-400' : 'text-muted-foreground'}`}>
            {msg}
          </div>
        ))}
        <div className="text-xs text-primary animate-pulse">▋</div>
      </div>
    );
  }

  if (compact) {
    return (
      <div
        role="button"
        tabIndex={0}
        onClick={(e) => {
          if (e.target === fileInputRef.current) return;
          openFilePicker();
        }}
        onDragOver={handleDragOver}
        onDragLeave={handleDragLeave}
        onDrop={handleDrop}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); openFilePicker(); }
        }}
        className={`inline-flex shrink-0 items-center gap-1.5 h-7 px-2.5 border border-dashed rounded-sm text-[11px] font-mono cursor-pointer transition-colors ${
          isDragging
            ? 'border-primary/85 text-primary bg-primary/5'
            : 'border-border/70 text-muted-foreground/60 hover:text-primary hover:border-primary/45'
        }`}
        title={t.replaceModel}
      >
        <svg className="h-3 w-3" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2} aria-hidden>
          <path strokeLinecap="round" strokeLinejoin="round" d="M4 16v2a2 2 0 002 2h12a2 2 0 002-2v-2M12 4v12m0-12l-4 4m4-4l4 4" />
        </svg>
        <span>{t.replaceModel}</span>
        <input
          ref={fileInputRef}
          type="file"
          accept=".stl,.obj,.3mf"
          multiple
          className="sr-only"
          aria-label={t.replaceModel}
          onChange={(e) => { if (e.target.files) handleFiles(e.target.files); }}
        />
      </div>
    );
  }

  return (
    <div
      tabIndex={0}
      role="button"
      onClick={(e) => {
        // input.click() dispatches a synthetic click on the input that bubbles
        // back to this div. Re-entering here calls input.click() a second time,
        // which cancels the picker the first call just opened.
        if (e.target === fileInputRef.current) return;
        openFilePicker();
      }}
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={handleDrop}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); openFilePicker(); }
      }}
      className={`
        relative border rounded-sm py-12 px-6 cursor-pointer transition-all duration-200 text-center
        ${isDragging
          ? 'border-solid border-primary/85 bg-primary/6'
          : 'border-dashed border-border hover:border-primary/50 hover:bg-card'
        }
      `}
    >
      <style>{`
        @keyframes vf-breathe {
          0%, 100% { opacity: 0.5; }
          50% { opacity: 0.8; }
        }
        .vf-corner-breathe {
          animation: vf-breathe 4s ease-in-out infinite;
        }
        .vf-corner-breathe span {
          transition: width 180ms cubic-bezier(0.34, 1.56, 0.64, 1),
                      height 180ms cubic-bezier(0.34, 1.56, 0.64, 1),
                      opacity 180ms cubic-bezier(0.34, 1.56, 0.64, 1);
        }
        .vf-corner-breathe.vf-corner-hover span {
          width: 16px !important;
          height: 16px !important;
          opacity: 0.9;
        }
        @media (prefers-reduced-motion: reduce) {
          .vf-corner-breathe { animation: none; }
          .vf-corner-breathe span { transition: opacity 180ms; }
        }
      `}</style>

      <div className={`vf-corner-breathe ${isDragging ? 'vf-corner-hover' : ''}`}>
        <ViewfinderCorners />
      </div>

      <input
        ref={fileInputRef}
        type="file"
        accept=".stl,.obj,.3mf"
        multiple
        className="sr-only"
        onChange={(e) => { if (e.target.files) handleFiles(e.target.files); }}
      />

      <div className="space-y-3">
        <div className="text-[28px] font-mono text-foreground" style={{fontSize:'28px',color:'rgb(190, 232, 232)'}}>
          {t.dropModel1}
        </div>

        <div className="text-xs font-mono" style={{fontSize:'13px', color:'rgb(150, 190, 190)'}}>
          {t.dropModel2}
        </div>

        <div className="font-mono select-none text-[12px]" style={{fontSize:'12px',color:'rgb(115, 150, 155)'}}>
          {t.stl}
        </div>

        {/* Declared source units — STL carries no unit metadata; changing the
            unit re-processes the model from its raw geometry (no stacked scales)
            and re-runs the analysis. */}
        <div className="flex items-center justify-center gap-1.5 text-xs font-mono">
          <span className="text-muted-foreground/40">{t.units}</span>
          {(['mm', 'cm', 'inch'] as const).map((u) => (
            <button
              key={u}
              type="button"
              onClick={(e) => { e.stopPropagation(); onUnitsChange(u); }}
              className={`px-2 py-0.5 border rounded-sm transition-all ${
                units === u
                  ? 'border-primary text-primary'
                  : 'border-border text-muted-foreground/50 hover:text-primary'
              }`}
            >
              {u === 'inch' ? 'in' : u}
            </button>
          ))}
        </div>

        <div className="font-mono text-[11px] text-foreground/35 pt-1">{t.localOnly}</div>
      </div>
    </div>
  );
}
