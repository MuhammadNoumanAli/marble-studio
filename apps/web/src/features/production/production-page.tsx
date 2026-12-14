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
  buttonVariants,
  cn,
  type BadgeProps,
} from "@marble-studio/ui";
import type { MixSummary, PreviewSchedule } from "@marble-studio/audio-engine";
import {
  DEFAULT_RENDER_AUDIO_OPTIONS,
  DEFAULT_RENDER_OVERLAY_OPTIONS,
  RENDER_PRESETS,
  isActiveRenderStatus,
  type RenderAudioOptions,
  type RenderOverlayOptions,
  type RenderPreset,
} from "@marble-studio/shared-types";
import {
  ArrowLeft,
  Ban,
  Clapperboard,
  Download,
  FileText,
  Film,
  Loader2,
  RefreshCw,
  Video,
} from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { Link, useParams } from "react-router-dom";
import { io } from "socket.io-client";
import { API_ORIGIN, api } from "@/lib/api";
import { formatBytes, formatDate } from "@/lib/format";
import type { ProjectSummary, RaceRunSummary, RaceSummary, RenderJobRecord } from "@/lib/types";
import { useApiQuery } from "@/lib/use-api-query";
import { ErrorBanner } from "../shared/error-banner";
import { buildPreviewTimeline } from "./audio-preview.js";
import { AudioPreviewPanel } from "./audio-preview-panel.js";
import { StoragePanel } from "./storage-panel.js";

type BadgeVariant = NonNullable<BadgeProps["variant"]>;

interface JobOverlay {
  status: string;
  stage: string | null;
  progress: number;
  errorMessage: string | null;
}

interface JobUpdateEvent {
  id: string;
  raceId: string;
  projectId: string;
  status: string;
  stage: string | null;
  progress: number;
  errorMessage: string | null;
}

interface JobProgressEvent {
  id: string;
  status: string;
  stage: string | null;
  progress: number;
}

const TERMINAL_STATUSES = new Set(["COMPLETED", "FAILED", "CANCELLED"]);

const OVERLAY_TOGGLES: ReadonlyArray<{
  key: keyof RenderOverlayOptions;
  label: string;
  hint: string;
}> = [
  { key: "title", label: "Title", hint: "Project and race panel" },
  { key: "leaderboard", label: "Leaderboard", hint: "Live order, top 6" },
  { key: "eliminations", label: "Eliminations", hint: "Out banner on elimination" },
  { key: "labels", label: "Marble labels", hint: "Names tracked to the marbles" },
  { key: "winner", label: "Winner", hint: "Gold winner celebration" },
  { key: "intro", label: "Intro card", hint: "Roster and countdown card" },
  { key: "outro", label: "Outro card", hint: "Final results card" },
];

const MUSIC_SLOTS: ReadonlyArray<{
  slot: "intro" | "race" | "outro";
  label: string;
  option: "introTrackId" | "raceTrackId" | "outroTrackId";
}> = [
  { slot: "intro", label: "Intro music", option: "introTrackId" },
  { slot: "race", label: "Race music", option: "raceTrackId" },
  { slot: "outro", label: "Outro music", option: "outroTrackId" },
];

function latestCompletedRun(runs: readonly RaceRunSummary[]): RaceRunSummary | null {
  const completed = runs.filter((run) => run.status === "COMPLETED" && run.result);
  completed.sort((left, right) => {
    const leftAt = left.finishedAt ?? left.createdAt;
    const rightAt = right.finishedAt ?? right.createdAt;
    return rightAt.localeCompare(leftAt);
  });
  return completed[0] ?? null;
}

const STAGE_LABELS: Readonly<Record<string, string>> = {
  CLAIMED: "Claimed",
  VERIFY: "Verifying trace",
  ENCODER: "Probing encoder",
  LAUNCH: "Launching browser",
  CAPTURE: "Capturing frames",
  MUX: "Muxing video",
  VALIDATE: "Validating export",
  COMPLETED: "Completed",
  CANCELLED: "Cancelled",
  CANCEL_REQUESTED: "Cancel requested",
  REQUEUED: "Requeued",
  WORKER_LOST: "Worker lost",
};

function statusVariant(status: string): BadgeVariant {
  switch (status) {
    case "COMPLETED":
      return "success";
    case "FAILED":
      return "destructive";
    case "CANCELLED":
      return "secondary";
    case "CANCELLING":
      return "warning";
    case "QUEUED":
      return "outline";
    default:
      return "default";
  }
}

function statusLabel(status: string): string {
  return status === "CANCELLING" ? "CANCEL REQUESTED" : status;
}

function progressTone(status: string): string {
  if (status === "COMPLETED") {
    return "bg-success";
  }
  if (status === "FAILED") {
    return "bg-destructive";
  }
  if (status === "CANCELLED" || status === "CANCELLING") {
    return "bg-warning";
  }
  return "bg-primary";
}

export function ProductionPage() {
  const { projectId = "" } = useParams<{ projectId: string }>();
  const projectQuery = useApiQuery(() => api.projects.get(projectId), [projectId]);
  const racesQuery = useApiQuery(() => api.races.list(projectId), [projectId]);
  const jobsQuery = useApiQuery(() => api.renderJobs.list(), []);
  const [raceId, setRaceId] = useState("");
  const [preset, setPreset] = useState<RenderPreset>("DRAFT");
  const [overlayOptions, setOverlayOptions] = useState<RenderOverlayOptions>({
    ...DEFAULT_RENDER_OVERLAY_OPTIONS,
  });
  const [audioOptions, setAudioOptions] = useState<RenderAudioOptions>({
    ...DEFAULT_RENDER_AUDIO_OPTIONS,
  });
  const [filename, setFilename] = useState("");
  const [creating, setCreating] = useState(false);
  const [cancellingId, setCancellingId] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [overlay, setOverlay] = useState<Record<string, JobOverlay>>({});

  const reloadJobs = jobsQuery.reload;
  const catalogQuery = useApiQuery(() => api.audio.assets(), []);
  const runsQuery = useApiQuery(
    () => (raceId ? api.races.runs(raceId) : Promise.resolve([])),
    [raceId],
  );
  const latestRun = useMemo(() => latestCompletedRun(runsQuery.data ?? []), [runsQuery.data]);
  const eventsQuery = useApiQuery(
    () => (latestRun ? api.runs.events(latestRun.id) : Promise.resolve(null)),
    [latestRun?.id],
  );

  const preview = useMemo<{
    schedule: PreviewSchedule | null;
    summary: MixSummary | null;
    error: string | null;
  }>(() => {
    const catalog = catalogQuery.data;
    const run = latestRun;
    const events = eventsQuery.data?.events;
    if (!catalog || !run?.result || !events) {
      return { schedule: null, summary: null, error: null };
    }
    try {
      const built = buildPreviewTimeline({
        result: {
          durationTicks: run.result.durationTicks,
          raceStartTick: run.result.raceStartTick,
          countdownTicks: run.result.countdownTicks,
        },
        events,
        options: audioOptions,
        catalog,
      });
      return { schedule: built.schedule, summary: built.summary, error: null };
    } catch (error) {
      return {
        schedule: null,
        summary: null,
        error: error instanceof Error ? error.message : String(error),
      };
    }
  }, [audioOptions, catalogQuery.data, eventsQuery.data, latestRun]);

  useEffect(() => {
    const socket = io(`${API_ORIGIN}/events`, {
      transports: ["websocket"],
      reconnectionDelayMax: 5000,
    });
    let reloadTimer: number | null = null;
    const scheduleReload = (): void => {
      if (reloadTimer !== null) {
        return;
      }
      reloadTimer = window.setTimeout(() => {
        reloadTimer = null;
        reloadJobs();
      }, 600);
    };
    socket.on("job.updated", (event: JobUpdateEvent) => {
      if (event.projectId !== projectId) {
        return;
      }
      setOverlay((previous) => ({
        ...previous,
        [event.id]: {
          status: event.status,
          stage: event.stage,
          progress: event.progress,
          errorMessage: event.errorMessage,
        },
      }));
      if (TERMINAL_STATUSES.has(event.status)) {
        scheduleReload();
      }
    });
    socket.on("job.progress", (event: JobProgressEvent) => {
      setOverlay((previous) => {
        const current = previous[event.id];
        if (!current) {
          return previous;
        }
        return {
          ...previous,
          [event.id]: {
            ...current,
            status: event.status,
            stage: event.stage,
            progress: event.progress,
          },
        };
      });
    });
    return () => {
      if (reloadTimer !== null) {
        window.clearTimeout(reloadTimer);
      }
      socket.disconnect();
    };
  }, [projectId, reloadJobs]);

  const races = (racesQuery.data ?? []) as RaceSummary[];

  useEffect(() => {
    if (raceId !== "" || races.length === 0) {
      return;
    }
    const ready = races.find((race) => race.track && race._count.simulationRuns > 0) ?? races[0]!;
    setRaceId(ready.id);
  }, [races, raceId]);

  const projectJobs = useMemo<RenderJobRecord[]>(() => {
    const base = jobsQuery.data ?? [];
    return base
      .filter((job) => job.projectId === projectId)
      .map((job) => {
        const patch = overlay[job.id];
        return patch ? { ...job, ...patch } : job;
      });
  }, [jobsQuery.data, overlay, projectId]);

  const activeJob = projectJobs.find((job) => isActiveRenderStatus(job.status)) ?? null;
  const completedCount = projectJobs.filter((job) => job.status === "COMPLETED").length;
  const failedCount = projectJobs.filter((job) => job.status === "FAILED").length;

  if (
    (projectQuery.loading && !projectQuery.data) ||
    (racesQuery.loading && !racesQuery.data) ||
    (jobsQuery.loading && !jobsQuery.data)
  ) {
    return (
      <div className="space-y-6">
        <Skeleton className="h-8 w-64" />
        <Skeleton className="h-40 w-full" />
        <Skeleton className="h-56 w-full" />
      </div>
    );
  }

  const project = projectQuery.data as ProjectSummary | null;

  const createJob = async (): Promise<void> => {
    if (!raceId) {
      setActionError("Select a race before queueing a render");
      return;
    }
    if (activeJob) {
      setActionError(`Render job ${activeJob.id} is still ${activeJob.status}`);
      return;
    }
    setCreating(true);
    setActionError(null);
    try {
      await api.renderJobs.create(raceId, {
        preset,
        options: {
          overlays: overlayOptions,
          audio: audioOptions,
          filename: filename.trim() === "" ? null : filename.trim(),
        },
      });
      reloadJobs();
    } catch (error) {
      setActionError(error instanceof Error ? error.message : "The render job could not be queued");
    } finally {
      setCreating(false);
    }
  };

  const cancelJob = async (job: RenderJobRecord): Promise<void> => {
    setCancellingId(job.id);
    setActionError(null);
    try {
      await api.renderJobs.cancel(job.id);
      reloadJobs();
    } catch (error) {
      setActionError(
        error instanceof Error ? error.message : "The render job could not be cancelled",
      );
    } finally {
      setCancellingId(null);
    }
  };

  const catalog = catalogQuery.data;
  const musicAssets = (catalog?.assets ?? []).filter(
    (asset) => asset.kind === "music" && asset.selectable,
  );

  return (
    <div className="space-y-6" data-testid="production-page">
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
            <h1 className="text-2xl font-semibold tracking-tight">Video Production</h1>
            <Badge variant="default">Phase 8</Badge>
          </div>
          <p className="mt-1 max-w-3xl text-sm text-muted-foreground">
            Queue an offline render of a completed simulation with intro, countdown, labels,
            eliminations, leaderboard, winner and outro overlays plus a mixed music and SFX
            soundtrack. The worker captures every frame in headless Chromium, mixes audio with
            FFmpeg, muxes a faststart MP4 and validates the result with ffprobe. Only one job
            renders at a time.
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Link
            to={`/projects/${projectId}/races`}
            className={buttonVariants({ variant: "outline", size: "sm" })}
          >
            <Video className="h-4 w-4" aria-hidden="true" />
            Race Day
          </Link>
          <Link
            to={`/projects/${projectId}/cameras`}
            className={buttonVariants({ variant: "outline", size: "sm" })}
          >
            <Film className="h-4 w-4" aria-hidden="true" />
            Camera Timeline
          </Link>
          <Button
            variant="ghost"
            size="sm"
            onClick={reloadJobs}
            disabled={jobsQuery.loading}
            aria-label="Refresh render jobs"
          >
            <RefreshCw className={cn("h-4 w-4", jobsQuery.loading && "animate-spin")} />
            Refresh
          </Button>
        </div>
      </div>

      {projectQuery.error ? (
        <ErrorBanner message={projectQuery.error} onRetry={projectQuery.reload} />
      ) : null}
      {racesQuery.error ? (
        <ErrorBanner message={racesQuery.error} onRetry={racesQuery.reload} />
      ) : null}
      {jobsQuery.error ? (
        <ErrorBanner message={jobsQuery.error} onRetry={jobsQuery.reload} />
      ) : null}
      {actionError ? <InlineError>{actionError}</InlineError> : null}

      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        {[
          { label: "Jobs", value: projectJobs.length },
          { label: "Completed", value: completedCount },
          { label: "Active", value: activeJob ? 1 : 0 },
          { label: "Failed", value: failedCount },
        ].map((stat) => (
          <Card key={stat.label}>
            <CardContent className="p-4">
              <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
                {stat.label}
              </p>
              <p className="mt-1 text-2xl font-semibold tabular-nums">{stat.value}</p>
            </CardContent>
          </Card>
        ))}
      </div>

      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2 text-base">
            <Clapperboard className="h-4 w-4" aria-hidden="true" />
            Queue a render
          </CardTitle>
          <CardDescription>
            The latest completed simulation for the selected race is rendered with its saved track
            and camera timeline. Vertical Shorts force the 1080×1920 geometry.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="grid gap-3 md:grid-cols-[minmax(0,1fr)_auto] md:items-end">
            <label className="block space-y-1 text-xs">
              <span className="text-muted-foreground">Race</span>
              <select
                data-testid="render-race-select"
                value={raceId}
                onChange={(event) => setRaceId(event.target.value)}
                disabled={Boolean(activeJob) || races.length === 0}
                className="h-9 w-full rounded-lg border border-border bg-transparent px-3 text-sm text-foreground"
              >
                <option value="">Select a race…</option>
                {races.map((race) => (
                  <option key={race.id} value={race.id}>
                    {race.name}
                    {race.track ? "" : " — no track"}
                    {race._count.simulationRuns > 0 ? "" : " — not simulated"}
                  </option>
                ))}
              </select>
            </label>
            <Button
              onClick={() => void createJob()}
              disabled={creating || Boolean(activeJob) || races.length === 0}
              data-testid="render-create"
            >
              {creating ? (
                <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
              ) : (
                <Clapperboard className="h-4 w-4" aria-hidden="true" />
              )}
              Queue render
            </Button>
          </div>

          <div className="grid gap-2 sm:grid-cols-2 xl:grid-cols-4">
            {Object.values(RENDER_PRESETS).map((definition) => {
              const selected = preset === definition.key;
              return (
                <button
                  key={definition.key}
                  type="button"
                  data-testid={`render-preset-${definition.key}`}
                  aria-pressed={selected}
                  disabled={Boolean(activeJob)}
                  onClick={() => setPreset(definition.key)}
                  className={cn(
                    "rounded-lg border p-3 text-left transition-colors",
                    selected
                      ? "border-primary bg-primary/10"
                      : "border-border bg-transparent hover:bg-accent",
                  )}
                >
                  <span className="block text-sm font-medium">{definition.label}</span>
                  <span className="mt-1 block text-xs text-muted-foreground">
                    {definition.width}×{definition.height} @ {definition.fps} fps
                  </span>
                  <span className="mt-1 block text-[11px] text-muted-foreground">
                    {definition.type === "SHORTS" ? "Vertical short" : "Long form"} ·{" "}
                    {Math.round(definition.videoBitrate / 1_000_000)} Mbps
                  </span>
                </button>
              );
            })}
          </div>

          <Input
            data-testid="render-filename"
            value={filename}
            onChange={(event) => setFilename(event.target.value)}
            disabled={Boolean(activeJob)}
            placeholder="Optional download name, e.g. finals-race-day"
            aria-label="Download filename"
            className="max-w-md"
          />

          <div className="grid gap-4 lg:grid-cols-2">
            <div className="rounded-lg border border-border p-3">
              <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                Overlays
              </p>
              <div className="mt-2 grid gap-2 sm:grid-cols-2">
                {OVERLAY_TOGGLES.map((toggle) => (
                  <label
                    key={toggle.key}
                    className="flex items-start gap-2 text-xs"
                    title={toggle.hint}
                  >
                    <input
                      type="checkbox"
                      data-testid={`render-overlay-${toggle.key}`}
                      checked={overlayOptions[toggle.key]}
                      disabled={Boolean(activeJob)}
                      onChange={(event) =>
                        setOverlayOptions((previous) => ({
                          ...previous,
                          [toggle.key]: event.target.checked,
                        }))
                      }
                      className="mt-0.5 h-3.5 w-3.5"
                    />
                    <span>
                      <span className="block font-medium text-foreground">{toggle.label}</span>
                      <span className="block text-[11px] text-muted-foreground">{toggle.hint}</span>
                    </span>
                  </label>
                ))}
              </div>
            </div>

            <div className="space-y-3 rounded-lg border border-border p-3">
              <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                Audio
              </p>
              <div className="flex flex-wrap gap-4 text-xs">
                <label className="flex items-center gap-2">
                  <input
                    type="checkbox"
                    data-testid="render-audio-music"
                    checked={audioOptions.music}
                    disabled={Boolean(activeJob)}
                    onChange={(event) =>
                      setAudioOptions((previous) => ({
                        ...previous,
                        music: event.target.checked,
                      }))
                    }
                    className="h-3.5 w-3.5"
                  />
                  Music beds
                </label>
                <label className="flex items-center gap-2">
                  <input
                    type="checkbox"
                    data-testid="render-audio-sfx"
                    checked={audioOptions.sfx}
                    disabled={Boolean(activeJob)}
                    onChange={(event) =>
                      setAudioOptions((previous) => ({
                        ...previous,
                        sfx: event.target.checked,
                      }))
                    }
                    className="h-3.5 w-3.5"
                  />
                  Sound effects
                </label>
                <label className="flex items-center gap-2">
                  <input
                    type="checkbox"
                    data-testid="render-audio-ducking"
                    checked={audioOptions.ducking}
                    disabled={Boolean(activeJob)}
                    onChange={(event) =>
                      setAudioOptions((previous) => ({
                        ...previous,
                        ducking: event.target.checked,
                      }))
                    }
                    className="h-3.5 w-3.5"
                  />
                  Duck music under announcements
                </label>
              </div>

              {!audioOptions.music && !audioOptions.sfx ? (
                <p className="text-[11px] text-muted-foreground">
                  Audio is muted; the export will have no audio stream.
                </p>
              ) : null}

              <div className="grid gap-2 sm:grid-cols-3">
                {MUSIC_SLOTS.map((entry) => (
                  <label key={entry.slot} className="block space-y-1 text-xs">
                    <span className="text-muted-foreground">{entry.label}</span>
                    <select
                      data-testid={`render-audio-${entry.slot}-track`}
                      value={audioOptions[entry.option] ?? ""}
                      disabled={Boolean(activeJob) || !audioOptions.music}
                      onChange={(event) =>
                        setAudioOptions((previous) => ({
                          ...previous,
                          [entry.option]: event.target.value === "" ? null : event.target.value,
                        }))
                      }
                      className="h-8 w-full rounded-lg border border-border bg-transparent px-2 text-xs text-foreground"
                    >
                      <option value="">Catalog default</option>
                      {musicAssets
                        .filter((asset) => asset.category === entry.slot)
                        .map((asset) => (
                          <option key={asset.id} value={asset.id}>
                            {asset.name}
                          </option>
                        ))}
                    </select>
                  </label>
                ))}
              </div>

              <div className="grid gap-2 sm:grid-cols-2">
                <label className="block space-y-1 text-xs">
                  <span className="flex items-center justify-between text-muted-foreground">
                    <span>Music volume</span>
                    <span className="tabular-nums">{audioOptions.musicVolume.toFixed(2)}</span>
                  </span>
                  <input
                    type="range"
                    data-testid="render-audio-music-volume"
                    min={0}
                    max={1}
                    step={0.05}
                    value={audioOptions.musicVolume}
                    disabled={Boolean(activeJob) || !audioOptions.music}
                    onChange={(event) =>
                      setAudioOptions((previous) => ({
                        ...previous,
                        musicVolume: Number(event.target.value),
                      }))
                    }
                    className="w-full"
                  />
                </label>
                <label className="block space-y-1 text-xs">
                  <span className="flex items-center justify-between text-muted-foreground">
                    <span>SFX volume</span>
                    <span className="tabular-nums">{audioOptions.sfxVolume.toFixed(2)}</span>
                  </span>
                  <input
                    type="range"
                    data-testid="render-audio-sfx-volume"
                    min={0}
                    max={1}
                    step={0.05}
                    value={audioOptions.sfxVolume}
                    disabled={Boolean(activeJob) || !audioOptions.sfx}
                    onChange={(event) =>
                      setAudioOptions((previous) => ({
                        ...previous,
                        sfxVolume: Number(event.target.value),
                      }))
                    }
                    className="w-full"
                  />
                </label>
              </div>
              {catalogQuery.error ? (
                <p className="text-[11px] text-destructive">
                  Audio catalog unavailable: {catalogQuery.error}
                </p>
              ) : !catalog ? (
                <p className="text-[11px] text-muted-foreground">Loading audio catalog…</p>
              ) : null}
            </div>
          </div>

          {activeJob ? (
            <p className="text-xs text-warning" data-testid="render-active-hint">
              Render job {activeJob.id} is {activeJob.status}. Wait for it to finish or cancel it
              before queueing another.
            </p>
          ) : null}
        </CardContent>
      </Card>

      <AudioPreviewPanel
        schedule={preview.schedule}
        summary={preview.summary}
        error={preview.error ?? eventsQuery.error}
        catalog={catalog ?? null}
      />

      {projectJobs.length === 0 ? (
        <Card>
          <CardContent className="p-6">
            <EmptyState
              icon={<Clapperboard className="h-6 w-6" aria-hidden="true" />}
              title="No render jobs yet"
              description="Simulate a race, then queue a render above. Every job records its stage, progress, log file and validated MP4."
              action={
                <Link
                  to={`/projects/${projectId}/races`}
                  className={buttonVariants({ variant: "outline" })}
                >
                  Go to Race Day
                </Link>
              }
            />
          </CardContent>
        </Card>
      ) : (
        <div className="space-y-3">
          {projectJobs.map((job) => {
            const percent = Math.round(Math.min(1, Math.max(0, job.progress)) * 100);
            const active = isActiveRenderStatus(job.status);
            const busy = cancellingId === job.id;
            return (
              <Card key={job.id} data-testid={`render-job-row-${job.id}`}>
                <CardContent className="space-y-4 p-4">
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <Film className="h-4 w-4 text-primary" aria-hidden="true" />
                        <p className="truncate font-medium">{job.raceName}</p>
                        <Badge
                          variant={statusVariant(job.status)}
                          data-testid={`render-status-${job.id}`}
                        >
                          {statusLabel(job.status)}
                        </Badge>
                        {job.stage ? (
                          <span className="text-xs text-muted-foreground">
                            {STAGE_LABELS[job.stage] ?? job.stage}
                          </span>
                        ) : null}
                      </div>
                      <p className="mt-1 text-xs text-muted-foreground">
                        {job.preset} · {job.width}×{job.height} @ {job.fps} fps · attempt{" "}
                        {job.attempt + 1}/{job.maxAttempts}
                        {job.durationSec !== null ? ` · ${job.durationSec.toFixed(1)} s race` : ""}
                        {job.options.audio.music || job.options.audio.sfx
                          ? " · audio mix"
                          : " · muted export"}
                        {job.export ? ` · ${formatBytes(job.export.bytes)}` : ""}
                      </p>
                    </div>
                    <div className="flex flex-wrap gap-2">
                      {active ? (
                        <Button
                          variant="outline"
                          size="sm"
                          onClick={() => void cancelJob(job)}
                          disabled={busy}
                          data-testid={`render-cancel-${job.id}`}
                        >
                          {busy ? (
                            <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                          ) : (
                            <Ban className="h-3.5 w-3.5" aria-hidden="true" />
                          )}
                          Cancel
                        </Button>
                      ) : null}
                      <a
                        className={buttonVariants({ variant: "ghost", size: "sm" })}
                        href={`${API_ORIGIN}${job.logsUrl}`}
                        target="_blank"
                        rel="noreferrer"
                        data-testid={`render-logs-${job.id}`}
                      >
                        <FileText className="h-3.5 w-3.5" aria-hidden="true" />
                        Logs
                      </a>
                      {job.downloadUrl ? (
                        <a
                          className={buttonVariants({ size: "sm" })}
                          href={`${API_ORIGIN}${job.downloadUrl}`}
                          data-testid={`render-download-${job.id}`}
                        >
                          <Download className="h-3.5 w-3.5" aria-hidden="true" />
                          Download MP4
                        </a>
                      ) : null}
                      <Link
                        to={`/projects/${projectId}/races/${job.raceId}`}
                        className={buttonVariants({ variant: "ghost", size: "sm" })}
                      >
                        Open race
                      </Link>
                    </div>
                  </div>

                  <div>
                    <div className="flex items-center justify-between text-[11px] text-muted-foreground">
                      <span>{percent}%</span>
                      <span>
                        {job.status === "COMPLETED"
                          ? job.export
                            ? `${job.width}×${job.height} · ${job.fps} fps · ${job.export.durationSec.toFixed(2)} s`
                            : "Export recorded"
                          : active
                            ? "Rendering…"
                            : job.status}
                      </span>
                    </div>
                    <div className="mt-1 h-2 w-full overflow-hidden rounded-full bg-secondary">
                      <div
                        className={cn(
                          "h-full rounded-full transition-[width]",
                          progressTone(job.status),
                        )}
                        style={{ width: `${job.status === "COMPLETED" ? 100 : percent}%` }}
                      />
                    </div>
                  </div>

                  {job.errorMessage ? (
                    <p className="rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-xs text-destructive">
                      {job.errorMessage}
                    </p>
                  ) : null}

                  <div className="flex flex-wrap gap-x-4 gap-y-1 text-[11px] text-muted-foreground">
                    <span>Queued {formatDate(job.queuedAt)}</span>
                    {job.startedAt ? <span>Started {formatDate(job.startedAt)}</span> : null}
                    {job.finishedAt ? <span>Finished {formatDate(job.finishedAt)}</span> : null}
                    {job.workerId ? <span>Worker {job.workerId}</span> : null}
                  </div>
                </CardContent>
              </Card>
            );
          })}
        </div>
      )}

      <StoragePanel projectId={projectId} reloadSignal={completedCount} />
    </div>
  );
}
