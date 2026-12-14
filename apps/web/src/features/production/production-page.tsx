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
  Skeleton,
  buttonVariants,
  cn,
  type BadgeProps,
} from "@marble-studio/ui";
import {
  RENDER_PRESETS,
  isActiveRenderStatus,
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
import type { ProjectSummary, RaceSummary, RenderJobRecord } from "@/lib/types";
import { useApiQuery } from "@/lib/use-api-query";
import { ErrorBanner } from "../shared/error-banner";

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
  const [creating, setCreating] = useState(false);
  const [cancellingId, setCancellingId] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [overlay, setOverlay] = useState<Record<string, JobOverlay>>({});

  const reloadJobs = jobsQuery.reload;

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
      await api.renderJobs.create(raceId, { preset });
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
            <Badge variant="default">Phase 7</Badge>
          </div>
          <p className="mt-1 max-w-3xl text-sm text-muted-foreground">
            Queue an offline render of a completed simulation. The worker captures every frame in
            headless Chromium, streams it to FFmpeg, muxes an MP4 and validates the result with
            ffprobe. Only one job renders at a time.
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

          {activeJob ? (
            <p className="text-xs text-warning" data-testid="render-active-hint">
              Render job {activeJob.id} is {activeJob.status}. Wait for it to finish or cancel it
              before queueing another.
            </p>
          ) : null}
        </CardContent>
      </Card>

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
    </div>
  );
}
