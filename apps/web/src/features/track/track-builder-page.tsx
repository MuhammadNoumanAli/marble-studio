import {
  Badge,
  Button,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  EmptyState,
  InlineError,
  Input,
  Skeleton,
} from "@marble-studio/ui";
import {
  SEGMENT_CATALOG,
  TRACK_ENVIRONMENTS,
  formatGlbIssues,
  validateGlb,
  type GlbValidationReport,
  type TrackConfigV1,
  type TrackModelRef,
  type TrackSegmentType,
  type Vec3,
} from "@marble-studio/shared-types";
import { OBSTACLE_DEFINITIONS, type ObstacleDefinition } from "@marble-studio/obstacle-library";
import {
  TrackPreviewScene,
  disposeGlbObject,
  parseGlbObject,
  type TrackPreviewStats,
} from "@marble-studio/three-engine";
import {
  AlertTriangle,
  ArrowLeft,
  CheckCircle2,
  Layers,
  Loader2,
  Map as MapIcon,
  Pause,
  Play,
  Plus,
  RotateCcw,
  Save,
  Upload,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState, type ChangeEvent } from "react";
import { Link, useParams } from "react-router-dom";
import { api } from "@/lib/api";
import type { ProjectSummary } from "@/lib/types";
import { useApiQuery } from "@/lib/use-api-query";
import { ErrorBanner } from "../shared/error-banner";
import { TrackInspector } from "./track-inspector";
import {
  addModel,
  addObstacle,
  addSegment,
  emptyTrackConfig,
  nextPlacementIndex,
  parseTrackConfig,
  patchModel,
  patchObstacle,
  patchSegment,
  removeElement,
  snapPositionForStep,
  validateConfig,
} from "./track-model";

const SNAP_STEPS = [0.1, 0.25, 0.5, 1] as const;

function readFileAsBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error("The file could not be read"));
    reader.onload = () => {
      const result = typeof reader.result === "string" ? reader.result : "";
      const comma = result.indexOf(",");
      resolve(comma >= 0 ? result.slice(comma + 1) : "");
    };
    reader.readAsDataURL(file);
  });
}

function ReportPanel({ report, name }: { report: GlbValidationReport; name: string }) {
  const errors = report.issues.filter((entry) => entry.severity === "error");
  const warnings = report.issues.filter((entry) => entry.severity === "warning");
  return (
    <div
      data-testid="glb-report"
      className={
        report.valid
          ? "rounded-lg border border-success/40 bg-success/10 p-3 text-xs"
          : "rounded-lg border border-destructive/40 bg-destructive/5 p-3 text-xs"
      }
    >
      <p className="flex items-center gap-2 font-medium">
        {report.valid ? (
          <CheckCircle2 className="h-3.5 w-3.5 text-success" aria-hidden="true" />
        ) : (
          <AlertTriangle className="h-3.5 w-3.5 text-destructive" aria-hidden="true" />
        )}
        {name} — {report.valid ? "valid GLB" : "invalid GLB"}
      </p>
      <p className="mt-1 text-muted-foreground">
        {report.triangleCount.toLocaleString("en-US")} triangles · {report.meshCount} meshes ·{" "}
        {(report.byteLength / 1024).toFixed(1)} KB · GLB v{report.glbVersion ?? "?"}
      </p>
      {report.bounds ? (
        <p className="mt-0.5 font-mono text-[11px] text-muted-foreground">
          bounds {report.bounds.size.x.toFixed(2)} × {report.bounds.size.y.toFixed(2)} ×{" "}
          {report.bounds.size.z.toFixed(2)} m
        </p>
      ) : null}
      {errors.length > 0 ? (
        <ul className="mt-2 space-y-1">
          {errors.slice(0, 6).map((entry) => (
            <li key={`${entry.path}-${entry.message}`} className="text-destructive">
              {entry.path}: {entry.message}
            </li>
          ))}
        </ul>
      ) : null}
      {warnings.length > 0 ? (
        <ul className="mt-2 space-y-1 text-warning">
          {warnings.slice(0, 4).map((entry) => (
            <li key={`${entry.path}-${entry.message}`}>
              {entry.path}: {entry.message}
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}

export function TrackBuilderPage() {
  const { projectId = "" } = useParams<{ projectId: string }>();
  const projectQuery = useApiQuery(() => api.projects.get(projectId), [projectId]);
  const tracksQuery = useApiQuery(() => api.tracks.list(projectId), [projectId]);
  const project = projectQuery.data as ProjectSummary | null;
  const trackList = useMemo(() => tracksQuery.data ?? [], [tracksQuery.data]);

  const [trackId, setTrackId] = useState<string | null>(null);
  const [trackName, setTrackName] = useState("");
  const [config, setConfig] = useState<TrackConfigV1 | null>(null);
  const [savedSignature, setSavedSignature] = useState("");
  const [savedHash, setSavedHash] = useState<string | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [creating, setCreating] = useState(false);
  const [snapEnabled, setSnapEnabled] = useState(true);
  const [snapStep, setSnapStep] = useState<number>(0.5);
  const [animate, setAnimate] = useState(true);
  const [stats, setStats] = useState<{
    preview: TrackPreviewStats;
    fps: number;
    time: number;
  } | null>(null);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [glbReport, setGlbReport] = useState<{
    name: string;
    report: GlbValidationReport;
  } | null>(null);
  const [importError, setImportError] = useState<string | null>(null);
  const [importing, setImporting] = useState(false);

  // A callback ref keeps the scene lifecycle correct: the canvas only mounts
  // after the track list and document load, so a mount-once effect would run
  // against a missing canvas and never retry.
  const [canvasNode, setCanvasNode] = useState<HTMLCanvasElement | null>(null);
  const sceneRef = useRef<TrackPreviewScene | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const animateRef = useRef(animate);
  const loadedTrackRef = useRef<string | null>(null);
  const requestedModels = useRef(new Set<string>());
  const modelCache = useRef(new Map<string, Awaited<ReturnType<typeof parseGlbObject>>>());
  const dragRef = useRef<{ x: number; y: number; moved: boolean } | null>(null);
  // Parsed GLB objects are owned by this cache, not by the preview scene, so
  // the cache has to release their GPU resources when the builder unmounts.
  useEffect(() => {
    const cache = modelCache.current;
    const requested = requestedModels.current;
    return () => {
      for (const object of cache.values()) {
        disposeGlbObject(object);
      }
      cache.clear();
      requested.clear();
    };
  }, []);
  // The scene is created when the canvas mounts, which can happen in the same
  // commit that loads the saved config. Effects re-run in StrictMode, so the
  // scene must read the latest document itself instead of relying on the
  // setTrack effect having run after the final construction.
  const configRef = useRef<TrackConfigV1 | null>(config);

  const signature = useMemo(
    () => (config ? JSON.stringify({ name: trackName, config }) : ""),
    [config, trackName],
  );
  const dirty = Boolean(config && trackId && signature !== savedSignature);
  const validation = useMemo(
    () => (config ? validateConfig(config) : { valid: true, issues: [] }),
    [config],
  );
  const effectiveStep = snapEnabled ? snapStep : 0;

  useEffect(() => {
    animateRef.current = animate;
  }, [animate]);

  useEffect(() => {
    configRef.current = config;
  }, [config]);

  useEffect(() => {
    if (!trackId && trackList.length > 0) {
      setTrackId(trackList[0]!.id);
    }
  }, [trackId, trackList]);

  useEffect(() => {
    if (!trackId || loadedTrackRef.current === trackId) {
      return;
    }
    const record = trackList.find((entry) => entry.id === trackId);
    if (!record) {
      return;
    }
    try {
      const parsed = parseTrackConfig(record.configJson);
      setConfig(parsed);
      setTrackName(record.name);
      setSavedSignature(JSON.stringify({ name: record.name, config: parsed }));
      setSavedHash(record.configHash);
      setSelectedId(null);
      setLoadError(null);
      setSaveError(null);
      loadedTrackRef.current = trackId;
    } catch (error) {
      setLoadError(error instanceof Error ? error.message : "The track config could not be read");
      const fallback = emptyTrackConfig();
      setConfig(fallback);
      setTrackName(record.name);
      setSavedSignature("");
      setSavedHash(record.configHash);
      loadedTrackRef.current = trackId;
    }
  }, [trackId, trackList]);

  // Preview is created when the canvas mounts; config updates go through setTrack.
  useEffect(() => {
    const canvas = canvasNode;
    if (!canvas) {
      return;
    }
    let scene: TrackPreviewScene;
    try {
      scene = new TrackPreviewScene({
        canvas,
        width: 1280,
        height: 720,
        track: configRef.current ?? emptyTrackConfig(),
      });
    } catch (error) {
      setPreviewError(error instanceof Error ? error.message : "WebGL preview unavailable");
      return;
    }
    sceneRef.current = scene;
    setPreviewError(null);
    // Re-attach GLB objects parsed before this scene was (re)created.
    for (const model of configRef.current?.models ?? []) {
      const object = modelCache.current.get(model.mediaAssetId);
      if (object) {
        scene.setModelObject(model.mediaAssetId, object);
      }
    }

    let frame = 0;
    let last = performance.now();
    let lastStats = 0;
    let fpsFrames = 0;
    let fpsSince = performance.now();
    const tick = (now: number): void => {
      frame = requestAnimationFrame(tick);
      const delta = Math.min(0.1, Math.max(0, (now - last) / 1000));
      last = now;
      fpsFrames += 1;
      if (animateRef.current) {
        scene.advance(delta);
      }
      try {
        const preview = scene.render();
        if (now - lastStats > 500) {
          const seconds = Math.max(0.001, (now - fpsSince) / 1000);
          setStats({ preview, fps: fpsFrames / seconds, time: scene.timeSeconds });
          lastStats = now;
          fpsFrames = 0;
          fpsSince = now;
        }
      } catch (error) {
        setPreviewError(error instanceof Error ? error.message : "Preview rendering failed");
      }
    };
    frame = requestAnimationFrame(tick);

    const observer = new ResizeObserver(() => {
      const width = Math.max(360, canvas.clientWidth || 1280);
      const height = Math.round((width * 9) / 16);
      scene.resize(width, height);
    });
    observer.observe(canvas);

    const onWheel = (event: WheelEvent): void => {
      event.preventDefault();
      scene.zoomBy(event.deltaY > 0 ? 1.08 : 0.92);
    };
    canvas.addEventListener("wheel", onWheel, { passive: false });

    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
      canvas.removeEventListener("wheel", onWheel);
      scene.dispose();
      sceneRef.current = null;
    };
  }, [canvasNode]);

  useEffect(() => {
    if (config) {
      sceneRef.current?.setTrack(config);
    }
  }, [config]);

  useEffect(() => {
    sceneRef.current?.select(selectedId);
  }, [selectedId]);

  const modelKey = config?.models.map((model) => model.mediaAssetId).join("|") ?? "";
  useEffect(() => {
    if (!config) {
      return;
    }
    for (const model of config.models) {
      if (requestedModels.current.has(model.mediaAssetId)) {
        continue;
      }
      requestedModels.current.add(model.mediaAssetId);
      const mediaId = model.mediaAssetId;
      fetch(api.media.fileUrl(mediaId))
        .then((response) => {
          if (!response.ok) {
            throw new Error(`Media ${mediaId} could not be loaded`);
          }
          return response.arrayBuffer();
        })
        .then((buffer) => parseGlbObject(buffer))
        .then((object) => {
          modelCache.current.set(mediaId, object);
          sceneRef.current?.setModelObject(mediaId, object);
        })
        .catch(() => {
          requestedModels.current.delete(mediaId);
        });
    }
  }, [config, modelKey]);

  const applyConfig = (next: TrackConfigV1): void => {
    setConfig(next);
    setSaveError(null);
  };

  const createTrack = async (): Promise<void> => {
    setCreating(true);
    setSaveError(null);
    try {
      const created = await api.tracks.create(projectId, {
        name: `Track ${trackList.length + 1}`,
        description: "",
        config: emptyTrackConfig(),
      });
      loadedTrackRef.current = null;
      setTrackId(created.id);
      setSavedHash(created.configHash);
      tracksQuery.reload();
    } catch (error) {
      setSaveError(error instanceof Error ? error.message : "The track could not be created");
    } finally {
      setCreating(false);
    }
  };

  const saveTrack = async (): Promise<void> => {
    if (!trackId || !config) {
      return;
    }
    if (!validation.valid) {
      setSaveError("Fix the validation issues before saving.");
      return;
    }
    const name = trackName.trim();
    if (!name) {
      setSaveError("Track name is required.");
      return;
    }
    setSaving(true);
    setSaveError(null);
    try {
      const saved = await api.tracks.update(trackId, { name, config });
      setTrackName(name);
      setSavedSignature(JSON.stringify({ name, config }));
      setSavedHash(saved.configHash);
      tracksQuery.reload();
    } catch (error) {
      setSaveError(error instanceof Error ? error.message : "The track could not be saved");
    } finally {
      setSaving(false);
    }
  };

  const handleAddSegment = (type: TrackSegmentType): void => {
    if (!config) {
      return;
    }
    const added = addSegment(config, type, nextPlacementIndex(config), effectiveStep);
    applyConfig(added.config);
    setSelectedId(added.segment.id);
  };

  const handleAddObstacle = (definition: ObstacleDefinition): void => {
    if (!config) {
      return;
    }
    const added = addObstacle(config, definition.key, nextPlacementIndex(config), effectiveStep);
    applyConfig(added.config);
    setSelectedId(added.obstacle.id);
  };

  const handleSegmentPatch = (
    id: string,
    patch: {
      position?: Vec3;
      rotationYawDegrees?: number;
      parameters?: Record<string, number>;
    },
  ): void => {
    if (!config) {
      return;
    }
    applyConfig(
      patchSegment(config, id, {
        ...patch,
        ...(patch.position ? { position: snapPositionForStep(patch.position, effectiveStep) } : {}),
      }),
    );
  };

  const handleObstaclePatch = (
    id: string,
    patch: {
      position?: Vec3;
      rotationYawDegrees?: number;
      parameters?: Record<string, number>;
    },
  ): void => {
    if (!config) {
      return;
    }
    applyConfig(
      patchObstacle(config, id, {
        ...patch,
        ...(patch.position ? { position: snapPositionForStep(patch.position, effectiveStep) } : {}),
      }),
    );
  };

  const handleModelPatch = (
    id: string,
    patch: Partial<Pick<TrackModelRef, "position" | "rotationYawDegrees" | "scale">>,
  ): void => {
    if (!config) {
      return;
    }
    applyConfig(
      patchModel(config, id, {
        ...patch,
        ...(patch.position ? { position: snapPositionForStep(patch.position, effectiveStep) } : {}),
      }),
    );
  };

  const handleDelete = (id: string): void => {
    if (!config) {
      return;
    }
    applyConfig(removeElement(config, id));
    if (selectedId === id) {
      setSelectedId(null);
    }
  };

  const handleGlbFile = async (event: ChangeEvent<HTMLInputElement>): Promise<void> => {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file || !config) {
      return;
    }
    setImportError(null);
    const buffer = await file.arrayBuffer();
    const report = validateGlb(buffer);
    setGlbReport({ name: file.name, report });
    if (!report.valid) {
      setImportError(formatGlbIssues(report));
      return;
    }
    if (!report.bounds) {
      setImportError("The model has no usable bounds.");
      return;
    }

    setImporting(true);
    try {
      const dataBase64 = await readFileAsBase64(file);
      const uploaded = await api.media.uploadGlb(projectId, { name: file.name, dataBase64 });
      const added = addModel(config, {
        mediaAssetId: uploaded.mediaAsset.id,
        name: uploaded.mediaAsset.name,
        bounds: report.bounds,
        triangleCount: report.triangleCount,
        step: effectiveStep,
      });
      applyConfig(added.config);
      setSelectedId(added.model.id);
      requestedModels.current.add(uploaded.mediaAsset.id);
      try {
        const object = await parseGlbObject(buffer);
        modelCache.current.set(uploaded.mediaAsset.id, object);
        sceneRef.current?.setModelObject(uploaded.mediaAsset.id, object);
      } catch {
        // Validation passed but the browser importer failed; keep the bounds
        // placeholder so the model is still visible and editable.
      }
    } catch (error) {
      setImportError(error instanceof Error ? error.message : "The model could not be uploaded");
    } finally {
      setImporting(false);
    }
  };

  if (tracksQuery.loading && !tracksQuery.data) {
    return (
      <div className="space-y-6">
        <Skeleton className="h-8 w-64" />
        <Skeleton className="h-96 w-full" />
      </div>
    );
  }

  const trackRecord = trackList.find((entry) => entry.id === trackId);
  const hashDisplay = savedHash ?? trackRecord?.configHash ?? null;

  return (
    <div className="space-y-6">
      <div>
        <Link
          to={`/projects/${projectId}`}
          className="inline-flex items-center gap-2 text-sm text-muted-foreground hover:text-foreground"
        >
          <ArrowLeft className="h-4 w-4" aria-hidden="true" />
          {project?.name ?? "Project"}
        </Link>
      </div>

      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <div className="flex flex-wrap items-center gap-3">
            <h1 className="text-2xl font-semibold tracking-tight">Track Builder</h1>
            <Badge variant="default">Phase 4</Badge>
            {dirty ? <Badge variant="secondary">Unsaved changes</Badge> : null}
          </div>
          <p className="mt-1 max-w-2xl text-sm text-muted-foreground">
            Six environments, ten segment types and thirteen obstacles share one deterministic
            geometry pipeline with the physics engine.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <select
            data-testid="track-select"
            aria-label="Saved track"
            value={trackId ?? ""}
            onChange={(event) => setTrackId(event.target.value || null)}
            className="h-9 rounded-lg border border-input bg-background/40 px-3 text-sm"
          >
            {trackList.length === 0 ? <option value="">No tracks yet</option> : null}
            {trackList.map((record) => (
              <option key={record.id} value={record.id}>
                {record.name}
              </option>
            ))}
          </select>
          <Button
            variant="outline"
            onClick={createTrack}
            disabled={creating}
            data-testid="new-track"
          >
            {creating ? <Loader2 className="h-4 w-4 animate-spin" /> : <Plus className="h-4 w-4" />}
            New track
          </Button>
          <Button
            onClick={saveTrack}
            disabled={!dirty || saving || !trackId}
            data-testid="save-track"
          >
            {saving ? <Loader2 className="h-4 w-4 animate-spin" /> : <Save className="h-4 w-4" />}
            Save
          </Button>
        </div>
      </div>

      {loadError ? <InlineError>Saved config error: {loadError}</InlineError> : null}
      {saveError ? <InlineError>{saveError}</InlineError> : null}
      {tracksQuery.error ? (
        <ErrorBanner message={tracksQuery.error} onRetry={tracksQuery.reload} />
      ) : null}

      {!trackId || !config ? (
        <Card>
          <CardContent className="p-6">
            <EmptyState
              icon={<MapIcon className="h-6 w-6" aria-hidden="true" />}
              title="No track in this project"
              description="Create a track document, then add segments, obstacles and models. Saving stores the full TrackConfigV1 with a canonical hash."
              action={
                <Button onClick={createTrack} disabled={creating}>
                  <Plus className="h-4 w-4" aria-hidden="true" />
                  Create first track
                </Button>
              }
            />
          </CardContent>
        </Card>
      ) : (
        <div className="grid gap-4 xl:grid-cols-[300px_minmax(0,1fr)_320px]">
          <div className="space-y-4">
            <Card>
              <CardHeader className="pb-3">
                <CardTitle className="text-base">Track document</CardTitle>
                <CardDescription>
                  {hashDisplay ? (
                    <span
                      data-testid="track-saved-hash"
                      title={hashDisplay}
                      className="font-mono text-[11px]"
                    >
                      {hashDisplay.slice(0, 16)}…
                    </span>
                  ) : (
                    "Not saved yet"
                  )}
                </CardDescription>
              </CardHeader>
              <CardContent className="space-y-3">
                <div className="space-y-1">
                  <span className="text-[11px] uppercase tracking-wide text-muted-foreground">
                    Name
                  </span>
                  <Input
                    data-testid="track-name"
                    value={trackName}
                    onChange={(event) => setTrackName(event.target.value)}
                    className="h-8 text-sm"
                  />
                </div>
                <div
                  data-testid="track-validation"
                  className={
                    validation.valid
                      ? "rounded-md border border-success/40 bg-success/10 px-3 py-2 text-xs text-success"
                      : "rounded-md border border-destructive/40 bg-destructive/5 px-3 py-2 text-xs text-destructive"
                  }
                >
                  {validation.valid
                    ? "Config valid for physics."
                    : `${validation.issues.length} validation issue(s)`}
                  {!validation.valid ? (
                    <ul className="mt-1 space-y-1">
                      {validation.issues.slice(0, 5).map((issue) => (
                        <li key={`${issue.path}-${issue.message}`}>
                          {issue.path}: {issue.message}
                        </li>
                      ))}
                    </ul>
                  ) : null}
                </div>
                <div className="grid grid-cols-2 gap-2">
                  <label className="flex items-center gap-2 text-xs text-muted-foreground">
                    <input
                      type="checkbox"
                      data-testid="snap-toggle"
                      checked={snapEnabled}
                      onChange={(event) => setSnapEnabled(event.target.checked)}
                      className="h-3.5 w-3.5 accent-[hsl(var(--primary))]"
                    />
                    Snap
                  </label>
                  <select
                    data-testid="snap-step"
                    aria-label="Snap step"
                    value={snapStep}
                    onChange={(event) => setSnapStep(Number(event.target.value))}
                    className="h-8 rounded-md border border-input bg-background/40 px-2 text-xs"
                  >
                    {SNAP_STEPS.map((step) => (
                      <option key={step} value={step}>
                        {step} m
                      </option>
                    ))}
                  </select>
                </div>
              </CardContent>
            </Card>

            <Card>
              <CardHeader className="pb-3">
                <CardTitle className="text-base">Environment</CardTitle>
                <CardDescription>
                  Floor, walls, fog and palette shared with physics.
                </CardDescription>
              </CardHeader>
              <CardContent className="grid grid-cols-2 gap-2">
                {TRACK_ENVIRONMENTS.map((environment) => (
                  <Button
                    key={environment.key}
                    size="sm"
                    variant={config.environment === environment.key ? "default" : "outline"}
                    data-testid={`environment-${environment.key}`}
                    aria-pressed={config.environment === environment.key}
                    title={environment.description}
                    onClick={() => applyConfig({ ...config, environment: environment.key })}
                    className="justify-start"
                  >
                    <span
                      className="mr-1.5 h-2.5 w-2.5 shrink-0 rounded-full"
                      style={{ backgroundColor: environment.accentColor }}
                    />
                    <span className="truncate">{environment.name}</span>
                  </Button>
                ))}
              </CardContent>
            </Card>

            <Card>
              <CardHeader className="pb-3">
                <CardTitle className="text-base">Track components</CardTitle>
                <CardDescription>Snapped to the current grid step.</CardDescription>
              </CardHeader>
              <CardContent className="grid grid-cols-2 gap-1.5">
                {SEGMENT_CATALOG.map((segment) => (
                  <Button
                    key={segment.type}
                    size="sm"
                    variant="outline"
                    data-testid={`add-segment-${segment.type}`}
                    title={segment.description}
                    onClick={() => handleAddSegment(segment.type)}
                    className="justify-start"
                  >
                    <Plus className="mr-1 h-3.5 w-3.5" aria-hidden="true" />
                    <span className="truncate">{segment.label}</span>
                  </Button>
                ))}
              </CardContent>
            </Card>

            <Card>
              <CardHeader className="pb-3">
                <CardTitle className="text-base">Obstacle library</CardTitle>
                <CardDescription>
                  Data-driven definitions; motion runs from simulation time.
                </CardDescription>
              </CardHeader>
              <CardContent className="max-h-80 space-y-1 overflow-y-auto pr-1">
                {OBSTACLE_DEFINITIONS.map((definition) => (
                  <button
                    key={definition.key}
                    type="button"
                    data-testid={`add-obstacle-${definition.key}`}
                    title={definition.description}
                    onClick={() => handleAddObstacle(definition)}
                    className="flex w-full items-center justify-between gap-2 rounded-md border border-border/70 px-2 py-1.5 text-left text-xs transition-colors hover:border-primary/40 hover:bg-primary/5"
                  >
                    <span className="min-w-0">
                      <span className="block truncate font-medium">{definition.name}</span>
                      <span className="block text-[10px] uppercase tracking-wide text-muted-foreground">
                        {definition.category.toLowerCase()} · difficulty {definition.difficulty}/5
                      </span>
                    </span>
                    <Plus className="h-3.5 w-3.5 shrink-0 text-primary" aria-hidden="true" />
                  </button>
                ))}
              </CardContent>
            </Card>

            <Card>
              <CardHeader className="pb-3">
                <CardTitle className="text-base">GLB models</CardTitle>
                <CardDescription>Validated for triangles and bounds before upload.</CardDescription>
              </CardHeader>
              <CardContent className="space-y-2">
                <input
                  ref={fileInputRef}
                  type="file"
                  accept=".glb,model/gltf-binary"
                  className="hidden"
                  data-testid="glb-input"
                  onChange={handleGlbFile}
                />
                <Button
                  variant="outline"
                  size="sm"
                  data-testid="import-glb"
                  disabled={importing}
                  onClick={() => fileInputRef.current?.click()}
                >
                  {importing ? (
                    <Loader2 className="h-4 w-4 animate-spin" />
                  ) : (
                    <Upload className="h-4 w-4" />
                  )}
                  Import .glb
                </Button>
                {importError ? <InlineError>{importError}</InlineError> : null}
                {glbReport ? <ReportPanel report={glbReport.report} name={glbReport.name} /> : null}
              </CardContent>
            </Card>

            <Card>
              <CardHeader className="pb-3">
                <CardTitle className="text-base">Scene list</CardTitle>
                <CardDescription>Click a row to select it.</CardDescription>
              </CardHeader>
              <CardContent className="max-h-56 space-y-1 overflow-y-auto pr-1">
                {config.segments.length === 0 &&
                config.obstacles.length === 0 &&
                config.models.length === 0 ? (
                  <p className="text-xs text-muted-foreground">
                    Nothing placed yet. Add a component to begin.
                  </p>
                ) : null}
                {config.segments.map((segment) => (
                  <button
                    key={segment.id}
                    type="button"
                    data-testid={`scene-item-${segment.id}`}
                    onClick={() => setSelectedId(segment.id)}
                    className={`flex w-full items-center justify-between rounded px-2 py-1 text-left text-xs ${
                      selectedId === segment.id ? "bg-primary/15 text-primary" : "hover:bg-muted/40"
                    }`}
                  >
                    <span className="truncate">{segment.id}</span>
                    <span className="text-[10px] uppercase text-muted-foreground">
                      {segment.type}
                    </span>
                  </button>
                ))}
                {config.obstacles.map((obstacle) => (
                  <button
                    key={obstacle.id}
                    type="button"
                    data-testid={`scene-item-${obstacle.id}`}
                    onClick={() => setSelectedId(obstacle.id)}
                    className={`flex w-full items-center justify-between rounded px-2 py-1 text-left text-xs ${
                      selectedId === obstacle.id
                        ? "bg-primary/15 text-primary"
                        : "hover:bg-muted/40"
                    }`}
                  >
                    <span className="truncate">{obstacle.id}</span>
                    <span className="text-[10px] uppercase text-muted-foreground">
                      {obstacle.key}
                    </span>
                  </button>
                ))}
                {config.models.map((model) => (
                  <button
                    key={model.id}
                    type="button"
                    data-testid={`scene-item-${model.id}`}
                    onClick={() => setSelectedId(model.id)}
                    className={`flex w-full items-center justify-between rounded px-2 py-1 text-left text-xs ${
                      selectedId === model.id ? "bg-primary/15 text-primary" : "hover:bg-muted/40"
                    }`}
                  >
                    <span className="truncate">{model.id}</span>
                    <span className="text-[10px] uppercase text-muted-foreground">model</span>
                  </button>
                ))}
              </CardContent>
            </Card>
          </div>

          <div className="space-y-3">
            <Card className="overflow-hidden">
              <div className="relative bg-[#060a14]">
                <canvas
                  ref={setCanvasNode}
                  data-testid="track-canvas"
                  aria-label="Track preview viewport"
                  className="block h-auto w-full cursor-grab touch-none active:cursor-grabbing"
                  onPointerDown={(event) => {
                    event.currentTarget.setPointerCapture(event.pointerId);
                    dragRef.current = { x: event.clientX, y: event.clientY, moved: false };
                  }}
                  onPointerMove={(event) => {
                    const drag = dragRef.current;
                    if (!drag) {
                      return;
                    }
                    const dx = event.clientX - drag.x;
                    const dy = event.clientY - drag.y;
                    if (Math.abs(dx) + Math.abs(dy) > 2) {
                      drag.moved = true;
                      dragRef.current = { x: event.clientX, y: event.clientY, moved: true };
                      sceneRef.current?.orbitBy(dx, dy);
                    }
                  }}
                  onPointerUp={(event) => {
                    const drag = dragRef.current;
                    dragRef.current = null;
                    if (!drag || drag.moved) {
                      return;
                    }
                    const picked = sceneRef.current?.pick(event.clientX, event.clientY) ?? null;
                    setSelectedId(picked);
                  }}
                  onPointerCancel={() => {
                    dragRef.current = null;
                  }}
                />
                {previewError ? (
                  <div className="absolute inset-0 grid place-items-center bg-background/80 px-6 text-center text-sm text-muted-foreground">
                    {previewError}
                  </div>
                ) : null}
                <div className="pointer-events-none absolute left-3 top-3 flex flex-wrap gap-1.5">
                  <Badge variant="outline" className="bg-background/70">
                    {config.environment}
                  </Badge>
                  <Badge variant="outline" className="bg-background/70">
                    {config.segments.length} segments
                  </Badge>
                  <Badge variant="outline" className="bg-background/70">
                    {config.obstacles.length} obstacles
                  </Badge>
                  {config.models.length > 0 ? (
                    <Badge variant="outline" className="bg-background/70">
                      {config.models.length} models
                    </Badge>
                  ) : null}
                </div>
              </div>
              <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border p-3">
                <div className="flex flex-wrap items-center gap-2">
                  <Button
                    size="sm"
                    variant={animate ? "default" : "outline"}
                    data-testid="track-animation"
                    aria-pressed={animate}
                    onClick={() => setAnimate((value) => !value)}
                  >
                    {animate ? <Pause className="h-3.5 w-3.5" /> : <Play className="h-3.5 w-3.5" />}
                    {animate ? "Pause motion" : "Play motion"}
                  </Button>
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => {
                      sceneRef.current?.setTime(0);
                      sceneRef.current?.resetView();
                    }}
                  >
                    <RotateCcw className="h-3.5 w-3.5" />
                    Reset view
                  </Button>
                </div>
                <p className="text-[11px] text-muted-foreground">
                  Drag to orbit · scroll to zoom · click to select
                </p>
              </div>
            </Card>

            <div className="grid gap-3 sm:grid-cols-3">
              <div className="rounded-lg border border-border/70 bg-background/40 px-3 py-2">
                <p className="text-[10px] uppercase tracking-wide text-muted-foreground">
                  Draw calls
                </p>
                <p data-testid="stat-draw-calls" className="font-mono text-sm">
                  {stats?.preview.drawCalls ?? "—"}
                </p>
              </div>
              <div className="rounded-lg border border-border/70 bg-background/40 px-3 py-2">
                <p className="text-[10px] uppercase tracking-wide text-muted-foreground">
                  Triangles
                </p>
                <p data-testid="stat-triangles" className="font-mono text-sm">
                  {stats ? stats.preview.triangles.toLocaleString("en-US") : "—"}
                </p>
              </div>
              <div className="rounded-lg border border-border/70 bg-background/40 px-3 py-2">
                <p className="text-[10px] uppercase tracking-wide text-muted-foreground">FPS</p>
                <p data-testid="stat-fps" className="font-mono text-sm">
                  {stats ? stats.fps.toFixed(0) : "—"}
                </p>
              </div>
            </div>
          </div>

          <div className="space-y-4">
            <TrackInspector
              config={config}
              selectedId={selectedId}
              snapStep={effectiveStep}
              onPatchSegment={handleSegmentPatch}
              onPatchObstacle={handleObstaclePatch}
              onPatchModel={handleModelPatch}
              onDelete={handleDelete}
              onClearSelection={() => setSelectedId(null)}
            />

            <Card>
              <CardHeader className="pb-3">
                <CardTitle className="flex items-center gap-2 text-base">
                  <Layers className="h-4 w-4 text-primary" aria-hidden="true" />
                  Preview stats
                </CardTitle>
                <CardDescription>Measured from the live renderer.</CardDescription>
              </CardHeader>
              <CardContent className="space-y-1 text-xs text-muted-foreground">
                <p>Segments: {config.segments.length}</p>
                <p>Obstacles: {config.obstacles.length}</p>
                <p>Models: {config.models.length}</p>
                <p>Simulation time: {stats?.time.toFixed(2) ?? "0.00"} s</p>
              </CardContent>
            </Card>
          </div>
        </div>
      )}
    </div>
  );
}
