import {
  THUMBNAIL_HEIGHT,
  THUMBNAIL_WIDTH,
  ThumbnailConfigV1Schema,
  canonicalize,
  createDefaultThumbnailConfig,
  type ThumbnailConfigV1,
  type ThumbnailLayerType,
} from "@marble-studio/shared-types";
import {
  Badge,
  Button,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  Skeleton,
  cn,
} from "@marble-studio/ui";
import {
  AlertTriangle,
  ArrowDown,
  ArrowLeft,
  ArrowUp,
  Box,
  Circle,
  Copy,
  Download,
  Eye,
  EyeOff,
  Flag,
  Image as ImageIcon,
  Layers,
  Loader2,
  Lock,
  Magnet,
  Plus,
  Redo2,
  Save,
  Trash2,
  Trophy,
  Type,
  Undo2,
  Unlock,
  Upload,
} from "lucide-react";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Link, useParams, useSearchParams } from "react-router-dom";
import { api } from "@/lib/api";
import { formatBytes, formatDate } from "@/lib/format";
import type {
  ProjectSummary,
  RaceSummary,
  ThumbnailAssetRecord,
  ThumbnailRecord,
} from "@/lib/types";
import { useApiQuery } from "@/lib/use-api-query";
import { ErrorBanner } from "../shared/error-banner";
import { TraceStillPanel } from "./trace-still-panel";
import { ThumbnailInspector } from "./thumbnail-inspector";
import {
  addGuide,
  addLayer,
  commitHistory,
  createHistory,
  createLayer,
  draftKey,
  duplicateLayer,
  findLayer,
  parseDraft,
  parseStoredConfig,
  redoHistory,
  removeLayer,
  reorderLayer,
  serializeDraft,
  setGuides,
  undoHistory,
  updateLayer,
  type HistoryState,
  type ThumbnailDraft,
} from "./thumbnail-model";
import {
  ThumbnailAssetCache,
  blobToBase64,
  ensureThumbnailFontsLoaded,
  exportThumbnailBlob,
} from "./thumbnail-renderer";
import { ThumbnailStage, type StageZoom } from "./thumbnail-stage";

interface SavedExportInfo {
  format: string;
  bytes: number;
  checksum: string;
  width: number;
  height: number;
  url: string | null;
  exportedAt: string | null;
}

interface StudioDiagnostics {
  thumbnailId: string | null;
  dirty: boolean;
  layerCount: number;
  selectedId: string | null;
  savedConfigHash: string;
  fontsLoaded: boolean;
  draftSavedAt: string | null;
  lastExport: SavedExportInfo | null;
}

declare global {
  interface Window {
    __thumbnailStudio?: StudioDiagnostics;
  }
}

type Notice = { kind: "success" | "warning" | "error"; text: string };

const ADD_LAYER_BUTTONS: ReadonlyArray<{
  type: ThumbnailLayerType;
  label: string;
  icon: typeof Type;
}> = [
  { type: "text", label: "Text", icon: Type },
  { type: "flag", label: "Flag badge", icon: Flag },
  { type: "marble", label: "Marble", icon: Circle },
  { type: "winner", label: "Winner", icon: Trophy },
  { type: "shape", label: "Shape", icon: Box },
  { type: "obstacle", label: "Obstacle", icon: Layers },
  { type: "background", label: "Background", icon: ImageIcon },
];

function errorMessage(error: unknown): string {
  if (error instanceof Error) {
    return error.message;
  }
  return String(error);
}

function localStorageGet(key: string): string | null {
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

function localStorageSet(key: string, value: string): boolean {
  try {
    window.localStorage.setItem(key, value);
    return true;
  } catch {
    return false;
  }
}

function localStorageRemove(key: string): void {
  try {
    window.localStorage.removeItem(key);
  } catch {
    // Storage may be disabled; the in-memory editor still works.
  }
}

function safeFileName(value: string): string {
  const cleaned = value
    .trim()
    .replace(/[^a-zA-Z0-9._-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60);
  return cleaned || "thumbnail";
}

function triggerDownload(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 4000);
}

function validationMessage(config: ThumbnailConfigV1): string | null {
  const parsed = ThumbnailConfigV1Schema.safeParse(config);
  if (parsed.success) {
    return null;
  }
  return parsed.error.issues
    .map((issue) => `${issue.path.map(String).join(".") || "config"}: ${issue.message}`)
    .join("; ");
}

function exportInfoFromRecord(record: ThumbnailRecord): SavedExportInfo | null {
  if (!record.exportUrl || !record.exportFormat) {
    return null;
  }
  return {
    format: record.exportFormat,
    bytes: record.exportBytes ?? 0,
    checksum: record.exportChecksum ?? "",
    width: record.width,
    height: record.height,
    url: api.thumbnails.fileUrl(record.id),
    exportedAt: record.exportedAt,
  };
}

export function ThumbnailStudioPage() {
  const { projectId = "" } = useParams<{ projectId: string }>();
  const [searchParams, setSearchParams] = useSearchParams();
  const projectQuery = useApiQuery(() => api.projects.get(projectId), [projectId]);
  const thumbnailsQuery = useApiQuery(() => api.thumbnails.list(projectId), [projectId]);
  const racesQuery = useApiQuery(() => api.races.list(projectId), [projectId]);

  const project = projectQuery.data as ProjectSummary | null;
  const races = (racesQuery.data ?? []) as RaceSummary[];
  const thumbnails = thumbnailsQuery.data ?? [];

  const assets = useMemo(() => new ThumbnailAssetCache(), []);
  const initializedRef = useRef(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const draftSnapshotRef = useRef<ThumbnailDraft | null>(null);

  const flushDraftSnapshot = useCallback(() => {
    const draft = draftSnapshotRef.current;
    if (!draft) {
      return;
    }
    localStorageSet(draftKey(draft.projectId, draft.thumbnailId), serializeDraft(draft));
  }, []);

  const [editorLoaded, setEditorLoaded] = useState(false);
  const [thumbnailId, setThumbnailId] = useState<string | null>(null);
  const [name, setName] = useState("");
  const [raceId, setRaceId] = useState<string | null>(null);
  const [savedName, setSavedName] = useState("");
  const [savedRaceId, setSavedRaceId] = useState<string | null>(null);
  const [savedConfigHash, setSavedConfigHash] = useState("");
  const [savedConfigJson, setSavedConfigJson] = useState("");
  const [savedExport, setSavedExport] = useState<SavedExportInfo | null>(null);
  const [history, setHistory] = useState<HistoryState<ThumbnailConfigV1>>(() =>
    createHistory(createDefaultThumbnailConfig()),
  );
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [zoom, setZoom] = useState<StageZoom>("fit");
  const [showGuides, setShowGuides] = useState(true);
  const [snapEnabled, setSnapEnabled] = useState(true);
  const [draftSavedAt, setDraftSavedAt] = useState<string | null>(null);
  const [notice, setNotice] = useState<Notice | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [exporting, setExporting] = useState<"png" | "jpeg" | null>(null);
  const [uploadingImage, setUploadingImage] = useState(false);
  const [fontsLoaded, setFontsLoaded] = useState(false);
  const [fontError, setFontError] = useState<string | null>(null);
  const [lastExport, setLastExport] = useState<SavedExportInfo | null>(null);

  const config = history.present;
  const selectedLayer = selectedId ? findLayer(config, selectedId) : null;
  const canonicalConfigJson = useMemo(() => canonicalize(config), [config]);
  const dirty =
    editorLoaded &&
    (thumbnailId === null ||
      canonicalConfigJson !== savedConfigJson ||
      name !== savedName ||
      raceId !== savedRaceId);

  const openSaved = useCallback(
    (record: ThumbnailRecord, options: { skipDraft?: boolean } = {}) => {
      flushDraftSnapshot();
      const parsed = parseStoredConfig(record.configJson);
      if (!parsed.ok) {
        setActionError(`Thumbnail "${record.name}" could not be loaded: ${parsed.error}`);
        return;
      }
      const key = draftKey(projectId, record.id);
      let configToUse = parsed.config;
      let nameToUse = record.name;
      let raceToUse = record.raceId;
      let restoredNotice: Notice | null = null;
      if (options.skipDraft) {
        localStorageRemove(key);
      } else {
        const raw = localStorageGet(key);
        const draft = parseDraft(raw);
        if (
          draft &&
          draft.projectId === projectId &&
          draft.thumbnailId === record.id &&
          draft.baseConfigHash === record.configHash
        ) {
          const differs =
            canonicalize(draft.config) !== canonicalize(parsed.config) ||
            draft.name !== record.name ||
            draft.raceId !== record.raceId;
          if (differs) {
            configToUse = draft.config;
            nameToUse = draft.name;
            raceToUse = draft.raceId;
            setDraftSavedAt(draft.savedAt);
            restoredNotice = {
              kind: "warning",
              text: `Restored an unsaved local draft from ${formatDate(draft.savedAt)}. Save to keep it, or discard the draft.`,
            };
          } else {
            setDraftSavedAt(null);
          }
        } else {
          if (raw) {
            localStorageRemove(key);
          }
          setDraftSavedAt(null);
        }
      }
      setThumbnailId(record.id);
      setName(nameToUse);
      setRaceId(raceToUse);
      setSavedName(record.name);
      setSavedRaceId(record.raceId);
      setSavedConfigHash(record.configHash);
      setSavedConfigJson(canonicalize(parsed.config));
      const exported = exportInfoFromRecord(record);
      setSavedExport(exported);
      setLastExport(exported);
      setHistory(createHistory(configToUse));
      setSelectedId(null);
      setActionError(null);
      setNotice(restoredNotice);
      setEditorLoaded(true);
      setSearchParams({ thumbnail: record.id }, { replace: true });
    },
    [flushDraftSnapshot, projectId, setSearchParams],
  );

  const beginNew = useCallback(
    (options: { skipDraft?: boolean } = {}) => {
      flushDraftSnapshot();
      const defaultRace = races[0] ?? null;
      const defaultConfig = createDefaultThumbnailConfig({
        projectName: project?.name,
        raceName: defaultRace?.name,
      });
      const defaultName = `${project?.name ?? "Marble Studio"} thumbnail`.slice(0, 80);
      const defaultRaceId = defaultRace?.id ?? null;
      let configToUse = defaultConfig;
      let nameToUse = defaultName;
      let raceToUse = defaultRaceId;
      let restoredNotice: Notice | null = null;
      const key = draftKey(projectId, null);
      if (options.skipDraft) {
        localStorageRemove(key);
      } else {
        const raw = localStorageGet(key);
        const draft = parseDraft(raw);
        if (draft && draft.projectId === projectId && draft.thumbnailId === null) {
          const differs =
            canonicalize(draft.config) !== canonicalize(defaultConfig) ||
            draft.name !== defaultName ||
            draft.raceId !== defaultRaceId;
          if (differs) {
            configToUse = draft.config;
            nameToUse = draft.name;
            raceToUse = draft.raceId;
            setDraftSavedAt(draft.savedAt);
            restoredNotice = {
              kind: "warning",
              text: `Restored an unsaved local draft from ${formatDate(draft.savedAt)}. Save to keep it, or discard the draft.`,
            };
          } else {
            setDraftSavedAt(null);
          }
        } else {
          if (raw) {
            localStorageRemove(key);
          }
          setDraftSavedAt(null);
        }
      }
      setThumbnailId(null);
      setName(nameToUse);
      setRaceId(raceToUse);
      setSavedName(defaultName);
      setSavedRaceId(defaultRaceId);
      setSavedConfigHash("");
      setSavedConfigJson(canonicalize(defaultConfig));
      setSavedExport(null);
      setLastExport(null);
      setHistory(createHistory(configToUse));
      setSelectedId(null);
      setActionError(null);
      setNotice(restoredNotice);
      setEditorLoaded(true);
      setSearchParams({}, { replace: true });
    },
    [flushDraftSnapshot, project?.name, projectId, races, setSearchParams],
  );

  // Load fonts once so canvas preview and exports use the bundled OFL faces.
  useEffect(() => {
    let active = true;
    ensureThumbnailFontsLoaded()
      .then(() => {
        if (active) {
          setFontsLoaded(true);
        }
      })
      .catch((error: unknown) => {
        if (active) {
          setFontError(errorMessage(error));
        }
      });
    return () => {
      active = false;
    };
  }, []);

  // Pick the requested thumbnail (or the most recent one, or a fresh draft) once.
  useEffect(() => {
    if (!project || !thumbnailsQuery.data || racesQuery.loading || initializedRef.current) {
      return;
    }
    initializedRef.current = true;
    const requestedId = searchParams.get("thumbnail");
    const requested = requestedId
      ? thumbnailsQuery.data.find((entry) => entry.id === requestedId)
      : null;
    if (requested) {
      openSaved(requested);
      return;
    }
    if (!requestedId && thumbnailsQuery.data.length > 0) {
      openSaved(thumbnailsQuery.data[0]!);
      return;
    }
    beginNew();
  }, [project, thumbnailsQuery.data, racesQuery.loading]);

  // Clear a dangling selection after undo/redo removes a layer.
  useEffect(() => {
    if (selectedId && !findLayer(config, selectedId)) {
      setSelectedId(null);
    }
  }, [config, selectedId]);

  // Keep the newest unsaved snapshot available synchronously for flushes on
  // navigation, record switches and unmount before the 250 ms debounce fires.
  useLayoutEffect(() => {
    draftSnapshotRef.current =
      editorLoaded && dirty
        ? {
            version: 1,
            projectId,
            thumbnailId,
            name,
            raceId,
            config,
            baseConfigHash: savedConfigHash,
            savedAt: new Date().toISOString(),
          }
        : null;
  }, [editorLoaded, dirty, projectId, thumbnailId, name, raceId, config, savedConfigHash]);

  // Autosave drafts for accidental navigation; remove once saved.
  useEffect(() => {
    if (!editorLoaded) {
      return;
    }
    const key = draftKey(projectId, thumbnailId);
    if (!dirty) {
      localStorageRemove(key);
      setDraftSavedAt(null);
      return;
    }
    const draft = draftSnapshotRef.current;
    if (!draft) {
      return;
    }
    const timer = window.setTimeout(() => {
      if (localStorageSet(key, serializeDraft(draft))) {
        setDraftSavedAt(draft.savedAt);
      }
    }, 250);
    return () => window.clearTimeout(timer);
  }, [editorLoaded, dirty, projectId, thumbnailId, name, raceId, config, savedConfigHash]);

  // Flush the very latest edit if the editor unmounts before the debounce fires.
  useEffect(
    () => () => {
      flushDraftSnapshot();
    },
    [flushDraftSnapshot],
  );

  // Warn on tab close when there are unsaved edits.
  useEffect(() => {
    if (!dirty) {
      return;
    }
    const handler = (event: BeforeUnloadEvent) => {
      flushDraftSnapshot();
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", handler);
    return () => window.removeEventListener("beforeunload", handler);
  }, [dirty, flushDraftSnapshot]);

  const pushConfig = useCallback((next: ThumbnailConfigV1) => {
    setHistory((state) => commitHistory(state, next));
  }, []);

  const handleFontError = useCallback((message: string) => {
    setFontError(message);
  }, []);

  const handlePatch = useCallback(
    (patch: Record<string, unknown>) => {
      if (!selectedId) {
        return;
      }
      setHistory((state) => commitHistory(state, updateLayer(state.present, selectedId, patch)));
    },
    [selectedId],
  );

  const handleUndo = useCallback(() => {
    setHistory((state) => undoHistory(state));
  }, []);

  const handleRedo = useCallback(() => {
    setHistory((state) => redoHistory(state));
  }, []);

  const handleAddLayer = useCallback(
    (type: ThumbnailLayerType) => {
      try {
        const layer = createLayer(type, config);
        pushConfig(addLayer(config, layer));
        setSelectedId(layer.id);
        setNotice(null);
      } catch (error) {
        setActionError(errorMessage(error));
      }
    },
    [config, pushConfig],
  );

  const handleDuplicateSelected = useCallback(() => {
    if (!selectedId) {
      return;
    }
    try {
      const existing = new Set(config.layers.map((layer) => layer.id));
      const next = duplicateLayer(config, selectedId);
      const added = next.layers.find((layer) => !existing.has(layer.id));
      pushConfig(next);
      if (added) {
        setSelectedId(added.id);
      }
    } catch (error) {
      setActionError(errorMessage(error));
    }
  }, [config, pushConfig, selectedId]);

  const handleDeleteSelected = useCallback(() => {
    if (!selectedId) {
      return;
    }
    pushConfig(removeLayer(config, selectedId));
    setSelectedId(null);
  }, [config, pushConfig, selectedId]);

  const persist = useCallback(async (): Promise<ThumbnailRecord> => {
    const invalid = validationMessage(config);
    if (invalid) {
      throw new Error(`The thumbnail config is invalid: ${invalid}`);
    }
    const parsed = ThumbnailConfigV1Schema.parse(config);
    const trimmedName = name.trim() || "Untitled thumbnail";
    let record: ThumbnailRecord;
    if (thumbnailId) {
      record = await api.thumbnails.update(thumbnailId, {
        name: trimmedName,
        raceId,
        config: parsed,
      });
    } else {
      record = await api.thumbnails.create(projectId, {
        name: trimmedName,
        raceId,
        config: parsed,
      });
      setThumbnailId(record.id);
      localStorageRemove(draftKey(projectId, null));
      setSearchParams({ thumbnail: record.id }, { replace: true });
    }
    setName(trimmedName);
    setSavedName(trimmedName);
    setSavedRaceId(raceId);
    setSavedConfigHash(record.configHash);
    setSavedConfigJson(canonicalize(parsed));
    const exported = exportInfoFromRecord(record);
    setSavedExport(exported);
    setLastExport(exported);
    localStorageRemove(draftKey(projectId, record.id));
    thumbnailsQuery.reload();
    return record;
  }, [config, name, projectId, raceId, setSearchParams, thumbnailId, thumbnailsQuery]);

  const handleSave = useCallback(async () => {
    if (saving) {
      return;
    }
    setSaving(true);
    setActionError(null);
    setNotice(null);
    try {
      const record = await persist();
      setNotice({
        kind: "success",
        text: `Saved "${record.name}" (v${record.configVersion}, hash ${record.configHash.slice(0, 12)}…).`,
      });
    } catch (error) {
      setActionError(errorMessage(error));
    } finally {
      setSaving(false);
    }
  }, [persist, saving]);

  const handleExport = useCallback(
    async (format: "png" | "jpeg") => {
      if (exporting) {
        return;
      }
      setExporting(format);
      setActionError(null);
      setNotice(null);
      try {
        const record = await persist();
        const blob = await exportThumbnailBlob(config, assets, format);
        const dataBase64 = await blobToBase64(blob);
        const exported = await api.thumbnails.exportImage(record.id, {
          format,
          width: THUMBNAIL_WIDTH,
          height: THUMBNAIL_HEIGHT,
          dataBase64,
          configHash: record.configHash,
        });
        const info: SavedExportInfo = {
          format: exported.exportFormat ?? format,
          bytes: exported.exportBytes ?? blob.size,
          checksum: exported.exportChecksum ?? "",
          width: exported.width,
          height: exported.height,
          url: exported.exportUrl ? api.thumbnails.fileUrl(exported.id) : null,
          exportedAt: exported.exportedAt,
        };
        setSavedExport(info);
        setLastExport(info);
        thumbnailsQuery.reload();
        triggerDownload(blob, `${safeFileName(name)}.${format === "png" ? "png" : "jpg"}`);
        const overTarget = format === "png" && blob.size > 2 * 1024 * 1024;
        setNotice({
          kind: overTarget ? "warning" : "success",
          text: `Exported ${format.toUpperCase()} exactly ${exported.width}×${exported.height} · ${formatBytes(blob.size)} · SHA-256 ${info.checksum.slice(0, 16)}…${overTarget ? " (over the 2 MB PNG target)" : ""}`,
        });
      } catch (error) {
        setActionError(errorMessage(error));
      } finally {
        setExporting(null);
      }
    },
    [assets, config, exporting, name, persist, thumbnailsQuery],
  );

  const addImageAsset = useCallback(
    (asset: ThumbnailAssetRecord) => {
      try {
        const layer = createLayer("image", config, {
          assetId: asset.id,
          assetName: asset.name,
          assetWidth: asset.width,
          assetHeight: asset.height,
        });
        pushConfig(addLayer(config, layer));
        setSelectedId(layer.id);
        setNotice({
          kind: "success",
          text: `Added image "${asset.name}" (${asset.width}×${asset.height}) as a new layer.`,
        });
      } catch (error) {
        setActionError(errorMessage(error));
      }
    },
    [config, pushConfig],
  );

  const handleImageFile = useCallback(
    async (file: File) => {
      if (file.type !== "image/png" && file.type !== "image/jpeg") {
        setActionError("Thumbnail images must be PNG or JPEG files");
        return;
      }
      if (file.size > 12 * 1024 * 1024) {
        setActionError(`Image is ${formatBytes(file.size)}; the limit is 12 MB`);
        return;
      }
      setUploadingImage(true);
      setActionError(null);
      try {
        const dataBase64 = await blobToBase64(file);
        const uploaded = await api.thumbnails.uploadAsset(projectId, {
          name: file.name,
          mimeType: file.type as "image/png" | "image/jpeg",
          dataBase64,
          metadata: { source: "upload" },
        });
        addImageAsset(uploaded.asset);
      } catch (error) {
        setActionError(errorMessage(error));
      } finally {
        setUploadingImage(false);
      }
    },
    [addImageAsset, projectId],
  );

  const handleDiscardDraft = useCallback(() => {
    if (thumbnailId) {
      const record = thumbnails.find((entry) => entry.id === thumbnailId);
      if (record) {
        openSaved(record, { skipDraft: true });
        return;
      }
      api.thumbnails
        .get(thumbnailId)
        .then((fresh) => openSaved(fresh, { skipDraft: true }))
        .catch((error: unknown) => setActionError(errorMessage(error)));
      return;
    }
    localStorageRemove(draftKey(projectId, null));
    beginNew({ skipDraft: true });
  }, [beginNew, openSaved, projectId, thumbnailId, thumbnails]);

  const handleDeleteSaved = useCallback(
    async (record: ThumbnailRecord) => {
      if (!window.confirm(`Delete thumbnail "${record.name}" and its exported files?`)) {
        return;
      }
      setActionError(null);
      try {
        await api.thumbnails.remove(record.id);
        thumbnailsQuery.reload();
        if (thumbnailId === record.id) {
          beginNew();
        }
        localStorageRemove(draftKey(projectId, record.id));
      } catch (error) {
        setActionError(errorMessage(error));
      }
    },
    [beginNew, projectId, thumbnailId, thumbnailsQuery],
  );

  // Keyboard shortcuts for undo/redo, duplicate and save.
  const shortcutsRef = useRef({
    undo: handleUndo,
    redo: handleRedo,
    duplicate: handleDuplicateSelected,
    save: handleSave,
  });
  shortcutsRef.current = {
    undo: handleUndo,
    redo: handleRedo,
    duplicate: handleDuplicateSelected,
    save: handleSave,
  };
  useEffect(() => {
    const handler = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.tagName === "SELECT" ||
          target.isContentEditable)
      ) {
        return;
      }
      if (!event.ctrlKey && !event.metaKey) {
        return;
      }
      const key = event.key.toLowerCase();
      if (key === "z" && !event.shiftKey) {
        event.preventDefault();
        shortcutsRef.current.undo();
      } else if ((key === "z" && event.shiftKey) || key === "y") {
        event.preventDefault();
        shortcutsRef.current.redo();
      } else if (key === "d") {
        event.preventDefault();
        shortcutsRef.current.duplicate();
      } else if (key === "s") {
        event.preventDefault();
        void shortcutsRef.current.save();
      }
    };
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, []);

  useEffect(() => {
    window.__thumbnailStudio = {
      thumbnailId,
      dirty,
      layerCount: config.layers.length,
      selectedId,
      savedConfigHash,
      fontsLoaded,
      draftSavedAt,
      lastExport,
    };
  }, [
    thumbnailId,
    dirty,
    config.layers.length,
    selectedId,
    savedConfigHash,
    fontsLoaded,
    draftSavedAt,
    lastExport,
  ]);

  const orderedLayers = useMemo(() => [...config.layers].reverse(), [config.layers]);

  if (projectQuery.loading && !project) {
    return (
      <div className="space-y-6">
        <Skeleton className="h-8 w-64" />
        <div className="grid gap-4 lg:grid-cols-[220px_minmax(0,1fr)_320px]">
          <Skeleton className="h-96 w-full" />
          <Skeleton className="h-96 w-full" />
          <Skeleton className="h-96 w-full" />
        </div>
      </div>
    );
  }

  if (!project) {
    return (
      <div className="space-y-4">
        <Link
          to="/projects"
          className="inline-flex items-center gap-2 text-sm text-muted-foreground hover:text-foreground"
        >
          <ArrowLeft className="h-4 w-4" aria-hidden="true" />
          All projects
        </Link>
        <ErrorBanner
          title="Project not available"
          message={projectQuery.error ?? "The project could not be loaded."}
          onRetry={projectQuery.reload}
        />
      </div>
    );
  }

  const busy = saving || exporting !== null || uploadingImage;

  return (
    <div className="space-y-4" data-testid="thumbnail-studio">
      <div>
        <Link
          to={`/projects/${project.id}`}
          className="inline-flex items-center gap-2 text-sm text-muted-foreground hover:text-foreground"
        >
          <ArrowLeft className="h-4 w-4" aria-hidden="true" />
          {project.name}
        </Link>
      </div>

      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="text-2xl font-semibold tracking-tight">Thumbnail Studio</h1>
            <Badge variant="outline">1280×720</Badge>
            {editorLoaded ? (
              <Badge variant={dirty ? "warning" : "success"} data-testid="thumbnail-dirty-badge">
                {dirty ? "Unsaved changes" : "Saved"}
              </Badge>
            ) : null}
          </div>
          <p className="mt-1 max-w-2xl text-sm text-muted-foreground">
            Compose layered thumbnails with flags, marble cutouts, text, glow, shadows and winner
            emphasis. Undo/redo, guides, zoom and local draft autosave keep every edit recoverable.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button
            variant="outline"
            size="sm"
            data-testid="thumbnail-new"
            onClick={() => beginNew()}
            disabled={!editorLoaded}
          >
            <Plus className="h-4 w-4" aria-hidden="true" />
            New
          </Button>
          <Button
            variant="outline"
            size="sm"
            data-testid="thumbnail-save"
            onClick={() => void handleSave()}
            disabled={!editorLoaded || saving || exporting !== null}
          >
            {saving ? (
              <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
            ) : (
              <Save className="h-4 w-4" aria-hidden="true" />
            )}
            {saving ? "Saving…" : "Save"}
          </Button>
          <Button
            size="sm"
            data-testid="export-png"
            onClick={() => void handleExport("png")}
            disabled={!editorLoaded || busy}
          >
            {exporting === "png" ? (
              <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
            ) : (
              <Download className="h-4 w-4" aria-hidden="true" />
            )}
            Export PNG
          </Button>
          <Button
            variant="secondary"
            size="sm"
            data-testid="export-jpeg"
            onClick={() => void handleExport("jpeg")}
            disabled={!editorLoaded || busy}
          >
            {exporting === "jpeg" ? (
              <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
            ) : (
              <Download className="h-4 w-4" aria-hidden="true" />
            )}
            Export JPG
          </Button>
        </div>
      </div>

      {thumbnailsQuery.error ? (
        <ErrorBanner
          title="Thumbnails could not be loaded"
          message={thumbnailsQuery.error}
          onRetry={thumbnailsQuery.reload}
        />
      ) : null}
      {fontError ? (
        <div
          role="alert"
          className="flex items-start gap-2 rounded-lg border border-destructive/40 bg-destructive/10 px-3 py-2 text-sm text-destructive"
          data-testid="font-error"
        >
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
          <span>{fontError}</span>
        </div>
      ) : null}
      {actionError ? (
        <div
          role="alert"
          className="flex items-start justify-between gap-3 rounded-lg border border-destructive/40 bg-destructive/10 px-3 py-2 text-sm text-destructive"
          data-testid="thumbnail-error"
        >
          <span className="flex items-start gap-2">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
            {actionError}
          </span>
          <button
            type="button"
            className="text-xs underline underline-offset-2"
            onClick={() => setActionError(null)}
          >
            Dismiss
          </button>
        </div>
      ) : null}
      {notice ? (
        <div
          role="status"
          data-testid="thumbnail-notice"
          className={cn(
            "flex items-start justify-between gap-3 rounded-lg border px-3 py-2 text-sm",
            notice.kind === "success" && "border-success/40 bg-success/10 text-success",
            notice.kind === "warning" && "border-warning/50 bg-warning/10 text-warning",
            notice.kind === "error" && "border-destructive/40 bg-destructive/10 text-destructive",
          )}
        >
          <span className="break-all">{notice.text}</span>
          <span className="flex shrink-0 items-center gap-2">
            {draftSavedAt && dirty ? (
              <button
                type="button"
                className="text-xs underline underline-offset-2"
                data-testid="discard-draft"
                onClick={handleDiscardDraft}
              >
                Discard draft
              </button>
            ) : null}
            <button
              type="button"
              className="text-xs underline underline-offset-2"
              onClick={() => setNotice(null)}
            >
              Dismiss
            </button>
          </span>
        </div>
      ) : null}

      {editorLoaded ? (
        <div className="grid gap-4 lg:grid-cols-[220px_minmax(0,1fr)_320px]">
          <div className="space-y-4">
            <Card>
              <CardHeader className="space-y-1 p-4">
                <CardTitle className="text-sm">Saved thumbnails</CardTitle>
                <CardDescription className="text-xs">
                  {thumbnails.length} saved · configs reload exactly
                </CardDescription>
              </CardHeader>
              <CardContent className="space-y-1.5 p-4 pt-0">
                {thumbnails.length === 0 ? (
                  <p className="text-xs text-muted-foreground">
                    No saved thumbnails yet. Compose one and press Save.
                  </p>
                ) : (
                  thumbnails.map((record) => (
                    <div
                      key={record.id}
                      data-testid="saved-thumbnail-list"
                      className={cn(
                        "flex items-center gap-1 rounded-md border px-2 py-1.5 text-xs transition-colors",
                        thumbnailId === record.id
                          ? "border-primary/60 bg-primary/10"
                          : "border-border/70 hover:border-border",
                      )}
                    >
                      <button
                        type="button"
                        className="min-w-0 flex-1 text-left"
                        data-testid={`saved-thumbnail-${record.id}`}
                        onClick={() => openSaved(record)}
                      >
                        <span className="block truncate font-medium">{record.name}</span>
                        <span className="block truncate text-[11px] text-muted-foreground">
                          {record.exportFormat ? `${record.exportFormat.toUpperCase()} · ` : ""}
                          {formatDate(record.updatedAt)}
                        </span>
                      </button>
                      <button
                        type="button"
                        aria-label={`Delete ${record.name}`}
                        data-testid={`delete-thumbnail-${record.id}`}
                        onClick={() => void handleDeleteSaved(record)}
                        className="rounded p-1 text-muted-foreground hover:bg-destructive/10 hover:text-destructive"
                      >
                        <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                      </button>
                    </div>
                  ))
                )}
              </CardContent>
            </Card>

            <Card>
              <CardHeader className="space-y-1 p-4">
                <CardTitle className="text-sm">Add layer</CardTitle>
                <CardDescription className="text-xs">
                  New layers land on top of the stack.
                </CardDescription>
              </CardHeader>
              <CardContent className="grid grid-cols-2 gap-1.5 p-4 pt-0">
                {ADD_LAYER_BUTTONS.map((entry) => {
                  const Icon = entry.icon;
                  return (
                    <button
                      key={entry.type}
                      type="button"
                      data-testid={`add-layer-${entry.type}`}
                      onClick={() => handleAddLayer(entry.type)}
                      className="flex items-center gap-1.5 rounded-md border border-border px-2 py-1.5 text-left text-xs hover:border-primary/50 hover:bg-primary/5"
                    >
                      <Icon className="h-3.5 w-3.5 text-primary" aria-hidden="true" />
                      <span className="truncate">{entry.label}</span>
                    </button>
                  );
                })}
              </CardContent>
            </Card>

            <Card>
              <CardHeader className="space-y-1 p-4">
                <CardTitle className="text-sm">Images &amp; trace still</CardTitle>
                <CardDescription className="text-xs">
                  Import a PNG/JPG or capture a frame from a completed run trace.
                </CardDescription>
              </CardHeader>
              <CardContent className="space-y-3 p-4 pt-0">
                <input
                  ref={fileInputRef}
                  type="file"
                  accept="image/png,image/jpeg"
                  className="hidden"
                  data-testid="thumbnail-image-input"
                  onChange={(event) => {
                    const file = event.target.files?.[0];
                    event.target.value = "";
                    if (file) {
                      void handleImageFile(file);
                    }
                  }}
                />
                <Button
                  size="sm"
                  variant="outline"
                  className="w-full"
                  data-testid="thumbnail-upload-image"
                  disabled={uploadingImage || busy}
                  onClick={() => fileInputRef.current?.click()}
                >
                  {uploadingImage ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                  ) : (
                    <Upload className="h-3.5 w-3.5" aria-hidden="true" />
                  )}
                  {uploadingImage ? "Uploading…" : "Upload image"}
                </Button>
                <TraceStillPanel projectId={projectId} raceId={raceId} onAsset={addImageAsset} />
              </CardContent>
            </Card>
          </div>

          <div className="min-w-0 space-y-3">
            <Card>
              <CardContent className="space-y-3 p-3">
                <div className="grid gap-2 sm:grid-cols-[minmax(0,1fr)_180px]">
                  <label className="block space-y-1 text-xs">
                    <span className="text-[11px] font-medium uppercase tracking-wide text-muted-foreground">
                      Thumbnail name
                    </span>
                    <input
                      value={name}
                      maxLength={80}
                      data-testid="thumbnail-name"
                      onChange={(event) => setName(event.target.value)}
                      className="h-8 w-full rounded-lg border border-input bg-background/40 px-2 text-sm"
                    />
                  </label>
                  <label className="block space-y-1 text-xs">
                    <span className="text-[11px] font-medium uppercase tracking-wide text-muted-foreground">
                      Linked race
                    </span>
                    <select
                      value={raceId ?? ""}
                      data-testid="thumbnail-race"
                      onChange={(event) => setRaceId(event.target.value || null)}
                      className="h-8 w-full rounded-lg border border-input bg-background/40 px-2 text-xs"
                    >
                      <option value="">No race</option>
                      {races.map((race) => (
                        <option key={race.id} value={race.id}>
                          {race.name}
                        </option>
                      ))}
                    </select>
                  </label>
                </div>

                <div className="flex flex-wrap items-center gap-1.5">
                  <Button
                    size="sm"
                    variant="outline"
                    data-testid="undo"
                    disabled={history.past.length === 0}
                    onClick={handleUndo}
                  >
                    <Undo2 className="h-3.5 w-3.5" aria-hidden="true" />
                    Undo
                  </Button>
                  <Button
                    size="sm"
                    variant="outline"
                    data-testid="redo"
                    disabled={history.future.length === 0}
                    onClick={handleRedo}
                  >
                    <Redo2 className="h-3.5 w-3.5" aria-hidden="true" />
                    Redo
                  </Button>
                  <span className="mx-1 h-5 w-px bg-border" aria-hidden="true" />
                  <Button
                    size="sm"
                    variant={showGuides ? "default" : "outline"}
                    data-testid="toggle-guides"
                    aria-pressed={showGuides}
                    onClick={() => setShowGuides((value) => !value)}
                  >
                    Guides
                  </Button>
                  <Button
                    size="sm"
                    variant={snapEnabled ? "default" : "outline"}
                    data-testid="toggle-snap"
                    aria-pressed={snapEnabled}
                    onClick={() => setSnapEnabled((value) => !value)}
                  >
                    <Magnet className="h-3.5 w-3.5" aria-hidden="true" />
                    Snap
                  </Button>
                  <Button
                    size="sm"
                    variant="outline"
                    data-testid="add-guide-v"
                    onClick={() => pushConfig(addGuide(config, "x"))}
                  >
                    + V guide
                  </Button>
                  <Button
                    size="sm"
                    variant="outline"
                    data-testid="add-guide-h"
                    onClick={() => pushConfig(addGuide(config, "y"))}
                  >
                    + H guide
                  </Button>
                  {config.guides.length > 0 ? (
                    <Button
                      size="sm"
                      variant="ghost"
                      data-testid="clear-guides"
                      onClick={() => pushConfig(setGuides(config, []))}
                    >
                      Clear guides
                    </Button>
                  ) : null}
                </div>

                <ThumbnailStage
                  config={config}
                  selectedId={selectedId}
                  onSelect={setSelectedId}
                  onTransientConfig={(next) => setHistory((state) => ({ ...state, present: next }))}
                  onCommitTransient={(previous) =>
                    setHistory((state) => {
                      if (state.present === previous) {
                        return state;
                      }
                      const past = [...state.past, previous];
                      if (past.length > 60) {
                        past.splice(0, past.length - 60);
                      }
                      return { past, present: state.present, future: [] };
                    })
                  }
                  onCommitConfig={pushConfig}
                  zoom={zoom}
                  onZoomChange={setZoom}
                  showGuides={showGuides}
                  snapEnabled={snapEnabled}
                  assets={assets}
                  onFontError={handleFontError}
                />

                <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
                  <span data-testid="thumbnail-status">
                    {dirty ? "Unsaved changes" : "All changes saved"}
                    {draftSavedAt && dirty
                      ? ` · Draft saved locally ${new Date(draftSavedAt).toLocaleTimeString()}`
                      : ""}
                  </span>
                  {savedExport?.url ? (
                    <a
                      href={savedExport.url}
                      target="_blank"
                      rel="noreferrer"
                      data-testid="latest-export-link"
                      className="inline-flex items-center gap-1 text-primary hover:underline"
                    >
                      Latest {savedExport.format.toUpperCase()} · {formatBytes(savedExport.bytes)} ·{" "}
                      {savedExport.checksum.slice(0, 10)}…
                    </a>
                  ) : (
                    <span>No export rendered for the saved config yet</span>
                  )}
                </div>
              </CardContent>
            </Card>

            <Card>
              <CardHeader className="space-y-1 p-4 pb-2">
                <CardTitle className="text-sm">Layers</CardTitle>
                <CardDescription className="text-xs">
                  Top of the list paints last. Click a layer to select it on the canvas.
                </CardDescription>
              </CardHeader>
              <CardContent className="p-4 pt-0">
                <div className="space-y-1" data-testid="layer-list">
                  {orderedLayers.map((layer) => {
                    const selected = layer.id === selectedId;
                    return (
                      <div
                        key={layer.id}
                        data-testid={`layer-item-${layer.id}`}
                        data-layer-type={layer.type}
                        className={cn(
                          "rounded-md border px-2 py-1.5 text-xs transition-colors",
                          selected
                            ? "border-primary/70 bg-primary/10"
                            : "border-border/70 bg-background/30 hover:border-border",
                        )}
                      >
                        <div className="flex items-center gap-1.5">
                          <button
                            type="button"
                            className="flex min-w-0 flex-1 items-center gap-2 text-left"
                            onClick={() => setSelectedId(layer.id)}
                          >
                            <span className="rounded bg-muted px-1 py-0.5 font-mono text-[10px] uppercase text-muted-foreground">
                              {layer.type}
                            </span>
                            <span
                              className={cn(
                                "truncate font-medium",
                                !layer.visible && "text-muted-foreground line-through",
                              )}
                            >
                              {layer.name}
                            </span>
                          </button>
                          <button
                            type="button"
                            aria-label={`Toggle visibility of ${layer.name}`}
                            title="Toggle visibility"
                            data-testid="layer-toggle-visible"
                            className="rounded p-1 text-muted-foreground hover:bg-accent hover:text-foreground"
                            onClick={() =>
                              pushConfig(updateLayer(config, layer.id, { visible: !layer.visible }))
                            }
                          >
                            {layer.visible ? (
                              <Eye className="h-3.5 w-3.5" aria-hidden="true" />
                            ) : (
                              <EyeOff className="h-3.5 w-3.5" aria-hidden="true" />
                            )}
                          </button>
                          <button
                            type="button"
                            aria-label={`Toggle lock of ${layer.name}`}
                            title="Toggle lock"
                            data-testid="layer-toggle-lock"
                            className="rounded p-1 text-muted-foreground hover:bg-accent hover:text-foreground"
                            onClick={() =>
                              pushConfig(updateLayer(config, layer.id, { locked: !layer.locked }))
                            }
                          >
                            {layer.locked ? (
                              <Lock className="h-3.5 w-3.5 text-warning" aria-hidden="true" />
                            ) : (
                              <Unlock className="h-3.5 w-3.5" aria-hidden="true" />
                            )}
                          </button>
                        </div>
                        {selected ? (
                          <div className="mt-1.5 flex flex-wrap gap-1">
                            <button
                              type="button"
                              data-testid="layer-move-up"
                              className="inline-flex items-center gap-1 rounded border border-border px-1.5 py-0.5 hover:bg-accent disabled:opacity-40"
                              disabled={config.layers[config.layers.length - 1]?.id === layer.id}
                              onClick={() => pushConfig(reorderLayer(config, layer.id, 1))}
                            >
                              <ArrowUp className="h-3 w-3" aria-hidden="true" />
                              Up
                            </button>
                            <button
                              type="button"
                              data-testid="layer-move-down"
                              className="inline-flex items-center gap-1 rounded border border-border px-1.5 py-0.5 hover:bg-accent disabled:opacity-40"
                              disabled={config.layers[0]?.id === layer.id}
                              onClick={() => pushConfig(reorderLayer(config, layer.id, -1))}
                            >
                              <ArrowDown className="h-3 w-3" aria-hidden="true" />
                              Down
                            </button>
                            <button
                              type="button"
                              data-testid="layer-duplicate"
                              className="inline-flex items-center gap-1 rounded border border-border px-1.5 py-0.5 hover:bg-accent"
                              onClick={handleDuplicateSelected}
                            >
                              <Copy className="h-3 w-3" aria-hidden="true" />
                              Duplicate
                            </button>
                            <button
                              type="button"
                              data-testid="layer-delete"
                              className="inline-flex items-center gap-1 rounded border border-destructive/50 px-1.5 py-0.5 text-destructive hover:bg-destructive/10"
                              onClick={handleDeleteSelected}
                            >
                              <Trash2 className="h-3 w-3" aria-hidden="true" />
                              Delete
                            </button>
                          </div>
                        ) : null}
                      </div>
                    );
                  })}
                </div>
              </CardContent>
            </Card>
          </div>

          <div className="min-w-0">
            <div className="max-h-[calc(100vh-180px)] space-y-3 overflow-y-auto pr-1">
              <ThumbnailInspector config={config} layer={selectedLayer} onPatch={handlePatch} />
            </div>
          </div>
        </div>
      ) : (
        <div className="grid gap-4 lg:grid-cols-[220px_minmax(0,1fr)_320px]">
          <Skeleton className="h-96 w-full" />
          <Skeleton className="h-96 w-full" />
          <Skeleton className="h-96 w-full" />
        </div>
      )}
    </div>
  );
}
