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
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@marble-studio/ui";
import { getCountry, MIN_RACE_PARTICIPANTS, type TrackConfigV1 } from "@marble-studio/shared-types";
import type { RaceStanding } from "@marble-studio/race-engine";
import { readTrace, type ParsedTrace } from "@marble-studio/simulation-core";
import { TrackPreviewScene, disposeGlbObject, parseGlbObject } from "@marble-studio/three-engine";
import {
  AlertTriangle,
  ArrowLeft,
  CheckCircle2,
  Flag,
  Gauge,
  Loader2,
  Pause,
  Play,
  RotateCcw,
  SkipForward,
  Skull,
  Sparkles,
  Trophy,
  Users,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { Link, useParams, useSearchParams } from "react-router-dom";
import type * as THREE from "three";
import { api } from "@/lib/api";
import { formatBytes, formatDate } from "@/lib/format";
import type {
  ProjectSummary,
  RaceParticipantRecord,
  RaceRunSummary,
  RaceSummary,
  RunEventRecord,
  StoredRunResult,
  TrackRecord,
} from "@/lib/types";
import { useApiQuery } from "@/lib/use-api-query";
import { parseTrackConfig } from "../track/track-model";
import { ErrorBanner } from "../shared/error-banner";

const DEFAULT_DT = 1 / 60;
const SPEEDS = [0.25, 0.5, 1, 2, 4] as const;

const MODE_LABELS: Readonly<Record<string, string>> = {
  LAST_STANDING: "Last standing",
  FINISH_LINE: "Finish line",
  MULTI_ROUND: "Multi round",
  SURVIVAL: "Survival",
  TOURNAMENT: "Tournament",
};

/** Hides marbles after the tick where physics disabled their bodies. */
function hiddenForTick(result: StoredRunResult | null, tick: number): ReadonlySet<number> {
  const hidden = new Set<number>();
  if (!result) {
    return hidden;
  }
  for (const standing of result.standings) {
    const offTick =
      standing.finishedTick !== null ? standing.finishedTick : standing.eliminatedTick;
    if (offTick !== null && tick >= offTick) {
      hidden.add(standing.seedIndex);
    }
  }
  return hidden;
}

/** Writes the frame at `playhead` into `out`, interpolating positions and quaternions. */
function writeInterpolatedFrame(
  trace: ParsedTrace,
  marbleCount: number,
  playhead: number,
  out: Float32Array,
): void {
  const stride = marbleCount * 7;
  const last = trace.frameCount - 1;
  const a = Math.max(0, Math.min(last, Math.floor(playhead)));
  const b = Math.min(last, a + 1);
  const alpha = Math.max(0, Math.min(1, playhead - a));
  const frameA = trace.frames.subarray(a * stride, (a + 1) * stride);
  const frameB = trace.frames.subarray(b * stride, (b + 1) * stride);
  if (a === b || alpha <= 0) {
    out.set(frameA);
    return;
  }
  for (let index = 0; index < marbleCount; index += 1) {
    const offset = index * 7;
    out[offset] = frameA[offset]! + (frameB[offset]! - frameA[offset]!) * alpha;
    out[offset + 1] = frameA[offset + 1]! + (frameB[offset + 1]! - frameA[offset + 1]!) * alpha;
    out[offset + 2] = frameA[offset + 2]! + (frameB[offset + 2]! - frameA[offset + 2]!) * alpha;
    let qx = frameA[offset + 3]! + (frameB[offset + 3]! - frameA[offset + 3]!) * alpha;
    let qy = frameA[offset + 4]! + (frameB[offset + 4]! - frameA[offset + 4]!) * alpha;
    let qz = frameA[offset + 5]! + (frameB[offset + 5]! - frameA[offset + 5]!) * alpha;
    let qw = frameA[offset + 6]! + (frameB[offset + 6]! - frameA[offset + 6]!) * alpha;
    const length = Math.hypot(qx, qy, qz, qw) || 1;
    qx /= length;
    qy /= length;
    qz /= length;
    qw /= length;
    out[offset + 3] = qx;
    out[offset + 4] = qy;
    out[offset + 5] = qz;
    out[offset + 6] = qw;
  }
}

function standingTime(standing: RaceStanding, durationSeconds: number, dt: number): string {
  if (standing.finishedTick !== null) {
    return `${(standing.finishedTick * dt).toFixed(2)} s`;
  }
  if (standing.eliminatedTick !== null) {
    return `${(standing.eliminatedTick * dt).toFixed(2)} s`;
  }
  if (standing.status === "WINNER") {
    return `${durationSeconds.toFixed(2)} s`;
  }
  return "—";
}

function eventLabel(event: RunEventRecord): string {
  switch (event.type) {
    case "race.countdown":
      return "Countdown";
    case "race.start":
      return "Race started";
    case "elimination":
      return "Eliminated";
    case "finish":
      return "Crossed the finish line";
    case "winner":
      return "Race winner";
    case "celebration":
      return "Celebration";
    case "race.end":
      return "Race ended";
    case "series.round":
      return "Series round";
    case "series.end":
      return "Series complete";
    default:
      return event.type;
  }
}

function EventIcon({ type }: { type: RunEventRecord["type"] }) {
  const className = "h-3.5 w-3.5 shrink-0";
  if (type === "elimination") {
    return <Skull className={`${className} text-destructive`} aria-hidden="true" />;
  }
  if (type === "finish") {
    return <Flag className={`${className} text-success`} aria-hidden="true" />;
  }
  if (type === "winner" || type === "celebration") {
    return <Trophy className={`${className} text-warning`} aria-hidden="true" />;
  }
  return <Sparkles className={`${className} text-primary`} aria-hidden="true" />;
}

export function RaceReplayPage() {
  const { projectId = "", raceId = "" } = useParams<{ projectId: string; raceId: string }>();
  const [searchParams] = useSearchParams();
  const requestedRunId = searchParams.get("run");

  const projectQuery = useApiQuery(() => api.projects.get(projectId), [projectId]);
  const raceQuery = useApiQuery(() => api.races.get(raceId), [raceId]);
  const participantsQuery = useApiQuery(() => api.races.participants.list(raceId), [raceId]);
  const tracksQuery = useApiQuery(() => api.tracks.list(projectId), [projectId]);
  const runsQuery = useApiQuery(() => api.races.runs(raceId), [raceId]);

  const [selectedRunId, setSelectedRunId] = useState<string | null>(requestedRunId);
  const runQuery = useApiQuery(
    () => (selectedRunId ? api.runs.get(selectedRunId) : Promise.resolve(null)),
    [selectedRunId],
  );
  const eventsQuery = useApiQuery(
    () => (selectedRunId ? api.runs.events(selectedRunId) : Promise.resolve(null)),
    [selectedRunId],
  );

  const [canvasNode, setCanvasNode] = useState<HTMLCanvasElement | null>(null);
  const sceneRef = useRef<TrackPreviewScene | null>(null);
  const traceRef = useRef<ParsedTrace | null>(null);
  const colorsRef = useRef<string[]>([]);
  const marbleCountRef = useRef(0);
  const resultRef = useRef<StoredRunResult | null>(null);
  const playheadRef = useRef(0);
  const playingRef = useRef(false);
  const speedRef = useRef(1);
  const sampleRef = useRef<Float32Array>(new Float32Array(0));
  const modelCache = useRef(new Map<string, THREE.Object3D>());
  const requestedModels = useRef(new Set<string>());

  const [tick, setTick] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [speed, setSpeed] = useState<number>(1);
  const [trace, setTrace] = useState<ParsedTrace | null>(null);
  const [traceLoading, setTraceLoading] = useState(false);
  const [traceError, setTraceError] = useState<string | null>(null);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const project = projectQuery.data as ProjectSummary | null;
  const race = raceQuery.data as RaceSummary | null;
  const run = runQuery.data as RaceRunSummary | null;
  const result = run?.result ?? null;
  const dt = run?.fixedTimestep ?? DEFAULT_DT;

  const participants = useMemo(
    () =>
      [...((participantsQuery.data ?? []) as RaceParticipantRecord[])].sort(
        (left, right) => left.seedIndex - right.seedIndex,
      ),
    [participantsQuery.data],
  );
  const colors = useMemo(
    () => participants.map((participant) => participant.colorPrimary),
    [participants],
  );
  const colorsKey = colors.join("|");

  const runs = useMemo(() => [...((runsQuery.data ?? []) as RaceRunSummary[])], [runsQuery.data]);

  const trackRecord = useMemo((): TrackRecord | null => {
    if (!race?.track) {
      return null;
    }
    return (tracksQuery.data ?? []).find((entry) => entry.id === race.track?.id) ?? null;
  }, [race, tracksQuery.data]);

  const trackState = useMemo((): { config: TrackConfigV1 | null; error: string | null } => {
    if (!trackRecord) {
      return { config: null, error: null };
    }
    try {
      return { config: parseTrackConfig(trackRecord.configJson), error: null };
    } catch (error) {
      return {
        config: null,
        error: error instanceof Error ? error.message : "The saved track config could not be read",
      };
    }
  }, [trackRecord]);
  const trackConfig = trackState.config;

  useEffect(() => {
    setSelectedRunId(requestedRunId);
  }, [raceId, requestedRunId]);

  useEffect(() => {
    if (selectedRunId) {
      return;
    }
    const candidate = runs.find((entry) => entry.status === "COMPLETED") ?? runs[0];
    if (candidate) {
      setSelectedRunId(candidate.id);
    }
  }, [runs, selectedRunId]);

  useEffect(() => {
    colorsRef.current = colors;
    marbleCountRef.current = participants.length;
    sceneRef.current?.setMarbles(colors);
  }, [colorsKey, participants.length]);

  useEffect(() => {
    resultRef.current = result;
  }, [result]);

  useEffect(() => {
    playingRef.current = playing;
  }, [playing]);

  useEffect(() => {
    speedRef.current = speed;
  }, [speed]);

  useEffect(() => {
    playheadRef.current = 0;
    setTick(0);
    setPlaying(false);
  }, [selectedRunId]);

  useEffect(() => {
    if (!run || run.status !== "COMPLETED") {
      traceRef.current = null;
      setTrace(null);
      setTraceError(null);
      setTraceLoading(false);
      return;
    }
    let active = true;
    setTraceLoading(true);
    setTraceError(null);
    setTrace(null);
    api.runs
      .trace(run.id)
      .then(readTrace)
      .then((parsed) => {
        if (!active) {
          return;
        }
        if (run.frameCount !== null && parsed.frameCount !== run.frameCount) {
          throw new Error("Trace frame count does not match the stored run");
        }
        if (run.traceChecksum && parsed.checksum !== run.traceChecksum) {
          throw new Error("Trace checksum does not match the stored run");
        }
        traceRef.current = parsed;
        playheadRef.current = 0;
        setTick(0);
        setTrace(parsed);
        setTraceLoading(false);
      })
      .catch((error: unknown) => {
        if (!active) {
          return;
        }
        traceRef.current = null;
        setTrace(null);
        setTraceLoading(false);
        setTraceError(error instanceof Error ? error.message : "The trace could not be read");
      });
    return () => {
      active = false;
    };
  }, [run?.id, run?.status, run?.frameCount, run?.traceChecksum]);

  // The scene is rebuilt only for a new canvas or track; playback state lives in refs.
  useEffect(() => {
    const canvas = canvasNode;
    if (!canvas || !trackConfig) {
      return;
    }
    let scene: TrackPreviewScene;
    try {
      scene = new TrackPreviewScene({
        canvas,
        width: 1280,
        height: 720,
        track: trackConfig,
      });
    } catch (error) {
      setPreviewError(error instanceof Error ? error.message : "WebGL replay unavailable");
      return;
    }
    sceneRef.current = scene;
    setPreviewError(null);
    scene.setMarbles(colorsRef.current);
    for (const [mediaAssetId, object] of modelCache.current) {
      scene.setModelObject(mediaAssetId, object);
    }

    let frame = 0;
    let last = performance.now();
    let lastUi = 0;
    const loop = (now: number): void => {
      frame = requestAnimationFrame(loop);
      const delta = Math.min(0.1, Math.max(0, (now - last) / 1000));
      last = now;
      const currentTrace = traceRef.current;
      if (currentTrace) {
        const lastFrame = Math.max(0, currentTrace.frameCount - 1);
        if (playingRef.current) {
          const nextTick = playheadRef.current + (delta / dt) * speedRef.current;
          if (nextTick >= lastFrame) {
            playheadRef.current = lastFrame;
            playingRef.current = false;
            setPlaying(false);
          } else {
            playheadRef.current = nextTick;
          }
        }
        const playhead = Math.max(0, Math.min(lastFrame, playheadRef.current));
        const count = marbleCountRef.current;
        if (count > 0) {
          if (sampleRef.current.length !== count * 7) {
            sampleRef.current = new Float32Array(count * 7);
          }
          writeInterpolatedFrame(currentTrace, count, playhead, sampleRef.current);
          scene.updateMarbles(
            sampleRef.current,
            hiddenForTick(resultRef.current, Math.floor(playhead)),
          );
        }
        if (now - lastUi > 100) {
          lastUi = now;
          setTick(Math.floor(playhead));
        }
      }
      try {
        scene.render();
      } catch (error) {
        setPreviewError(error instanceof Error ? error.message : "Replay rendering failed");
      }
    };
    frame = requestAnimationFrame(loop);

    const observer = new ResizeObserver(() => {
      const width = Math.max(360, canvas.clientWidth || 1280);
      scene.resize(width, Math.round((width * 9) / 16));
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
  }, [canvasNode, trackConfig, dt]);

  // Model visuals are optional in replay; bounds placeholders are kept if a GLB fails.
  const modelKey = trackConfig?.models.map((model) => model.mediaAssetId).join("|") ?? "";
  useEffect(() => {
    if (!trackConfig) {
      return;
    }
    for (const model of trackConfig.models) {
      if (requestedModels.current.has(model.mediaAssetId)) {
        continue;
      }
      requestedModels.current.add(model.mediaAssetId);
      const mediaAssetId = model.mediaAssetId;
      fetch(api.media.fileUrl(mediaAssetId))
        .then((response) => {
          if (!response.ok) {
            throw new Error(`Media ${mediaAssetId} could not be loaded`);
          }
          return response.arrayBuffer();
        })
        .then((buffer) => parseGlbObject(buffer))
        .then((object) => {
          modelCache.current.set(mediaAssetId, object);
          sceneRef.current?.setModelObject(mediaAssetId, object);
        })
        .catch(() => {
          requestedModels.current.delete(mediaAssetId);
        });
    }
  }, [trackConfig, modelKey]);

  useEffect(
    () => () => {
      for (const object of modelCache.current.values()) {
        disposeGlbObject(object);
      }
      modelCache.current.clear();
      requestedModels.current.clear();
    },
    [],
  );

  const maxFrame = trace ? Math.max(0, trace.frameCount - 1) : 0;
  const durationSeconds = result?.durationSeconds ?? maxFrame * dt;
  const currentSeconds = Math.min(tick * dt, durationSeconds);
  const countdownTicks = result ? Math.round(result.countdownSeconds / dt) : 0;
  const countdownValue =
    countdownTicks > 0 && tick < countdownTicks ? Math.ceil((countdownTicks - tick) / (1 / dt)) : 0;

  const liveBoard = useMemo(() => {
    if (!result) {
      return [];
    }
    const marbleCount = trace?.marbleCount ?? 0;
    const frameIndex = trace ? Math.max(0, Math.min(trace.frameCount - 1, tick)) : 0;
    return result.standings
      .map((standing) => {
        const eliminated = standing.eliminatedTick !== null && tick >= standing.eliminatedTick;
        const finished = standing.finishedTick !== null && tick >= standing.finishedTick;
        const y =
          trace && marbleCount > 0 && !eliminated && !finished
            ? (trace.frames[(frameIndex * marbleCount + standing.seedIndex) * 7 + 1] ?? null)
            : null;
        return { standing, eliminated, finished, y };
      })
      .sort((left, right) => {
        const rank = (row: { eliminated: boolean; finished: boolean }): number =>
          row.finished ? 0 : row.eliminated ? 2 : 1;
        const byRank = rank(left) - rank(right);
        if (byRank !== 0) {
          return byRank;
        }
        if (left.finished && right.finished) {
          return (left.standing.finishedTick ?? 0) - (right.standing.finishedTick ?? 0);
        }
        if (!left.eliminated && !right.eliminated) {
          return (right.y ?? -Infinity) - (left.y ?? -Infinity);
        }
        if (left.eliminated && right.eliminated) {
          return (left.standing.eliminatedTick ?? 0) - (right.standing.eliminatedTick ?? 0);
        }
        return left.standing.seedIndex - right.standing.seedIndex;
      });
  }, [result, trace, tick]);

  const visibleEvents = useMemo(() => {
    const events = eventsQuery.data?.events ?? [];
    return events
      .filter((event) => event.tick <= tick)
      .slice(-40)
      .reverse();
  }, [eventsQuery.data, tick]);

  const participantBySeed = useMemo(() => {
    const map = new Map<number, RaceParticipantRecord>();
    for (const participant of participants) {
      map.set(participant.seedIndex, participant);
    }
    return map;
  }, [participants]);

  const winner = result?.winner ?? null;
  const winnerFlag = winner ? getCountry(winner.countryCode).flag : null;
  const winnerCountry = winner ? getCountry(winner.countryCode) : null;
  const winnerTime = winner
    ? winner.finishedTick !== null
      ? (winner.finishedTick * dt).toFixed(2)
      : (result?.durationSeconds ?? 0).toFixed(2)
    : null;

  const simulate = async (force: boolean): Promise<void> => {
    setBusy(true);
    setActionError(null);
    try {
      const created = await api.races.simulate(raceId, force ? { force: true } : {});
      setSelectedRunId(created.id);
      runsQuery.reload();
      raceQuery.reload();
      participantsQuery.reload();
    } catch (error) {
      setActionError(error instanceof Error ? error.message : "The race could not be simulated");
    } finally {
      setBusy(false);
    }
  };

  const togglePlay = (): void => {
    if (!trace) {
      return;
    }
    if (!playing && playheadRef.current >= maxFrame) {
      playheadRef.current = 0;
      setTick(0);
    }
    setPlaying((value) => !value);
  };

  const restart = (): void => {
    playheadRef.current = 0;
    setTick(0);
    setPlaying(true);
  };

  const skipToEnd = (): void => {
    if (!trace) {
      return;
    }
    playheadRef.current = maxFrame;
    setTick(maxFrame);
    setPlaying(false);
  };

  const scrub = (value: number): void => {
    playheadRef.current = value;
    setTick(value);
    setPlaying(false);
  };

  if (raceQuery.loading && !race) {
    return (
      <div className="space-y-6">
        <Skeleton className="h-8 w-64" />
        <Skeleton className="h-96 w-full" />
      </div>
    );
  }

  if (!race) {
    return (
      <div className="space-y-4">
        <Link
          to={`/projects/${projectId}/races`}
          className="inline-flex items-center gap-2 text-sm text-muted-foreground hover:text-foreground"
        >
          <ArrowLeft className="h-4 w-4" aria-hidden="true" />
          Race Day
        </Link>
        <ErrorBanner
          title="Race not available"
          message={raceQuery.error ?? "The race could not be loaded."}
          onRetry={raceQuery.reload}
        />
      </div>
    );
  }

  const ready = Boolean(race.track) && race.participantCount >= MIN_RACE_PARTICIPANTS;

  return (
    <div className="space-y-6" data-testid="race-replay-page">
      <div>
        <Link
          to={`/projects/${projectId}/races`}
          className="inline-flex items-center gap-2 text-sm text-muted-foreground hover:text-foreground"
        >
          <ArrowLeft className="h-4 w-4" aria-hidden="true" />
          {project?.name ?? "Project"} · Race Day
        </Link>
      </div>

      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <div className="flex flex-wrap items-center gap-3">
            <h1 className="text-2xl font-semibold tracking-tight">{race.name}</h1>
            <Badge variant="default">Phase 5</Badge>
            <Badge variant="outline">{MODE_LABELS[race.raceType] ?? race.raceType}</Badge>
            {race.track ? <Badge variant="secondary">{race.track.name}</Badge> : null}
          </div>
          <p className="mt-1 max-w-2xl text-sm text-muted-foreground">
            {race.participantCount} countries · fixed 60 Hz · deterministic replay from the stored
            trace.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button
            data-testid="race-simulate"
            onClick={() => void simulate(false)}
            disabled={busy || !ready}
          >
            {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <Play className="h-4 w-4" />}
            {run ? "Simulate (reuse)" : "Simulate race"}
          </Button>
          <Button
            variant="outline"
            data-testid="race-force"
            onClick={() => void simulate(true)}
            disabled={busy || !ready}
          >
            <RotateCcw className="h-4 w-4" aria-hidden="true" />
            Re-run (force)
          </Button>
        </div>
      </div>

      {raceQuery.error ? (
        <ErrorBanner message={raceQuery.error} onRetry={raceQuery.reload} />
      ) : null}
      {participantsQuery.error ? (
        <ErrorBanner message={participantsQuery.error} onRetry={participantsQuery.reload} />
      ) : null}
      {runsQuery.error ? (
        <ErrorBanner message={runsQuery.error} onRetry={runsQuery.reload} />
      ) : null}
      {tracksQuery.error ? (
        <ErrorBanner message={tracksQuery.error} onRetry={tracksQuery.reload} />
      ) : null}
      {runQuery.error ? <ErrorBanner message={runQuery.error} onRetry={runQuery.reload} /> : null}
      {actionError ? <InlineError>{actionError}</InlineError> : null}
      {trackState.error ? <InlineError>Saved track error: {trackState.error}</InlineError> : null}
      {traceError ? <InlineError>{traceError}</InlineError> : null}

      {!ready ? (
        <Card>
          <CardContent className="p-6">
            <EmptyState
              icon={<AlertTriangle className="h-6 w-6" aria-hidden="true" />}
              title="This race is not ready to simulate"
              description={
                race.track
                  ? `Select at least ${MIN_RACE_PARTICIPANTS} countries in the Race Designer.`
                  : "Assign a saved track on the Race Day page, then run the race."
              }
              action={
                <Link
                  to={
                    race.track ? `/projects/${projectId}/designer` : `/projects/${projectId}/races`
                  }
                  className="text-sm font-medium text-primary hover:underline"
                >
                  {race.track ? "Open Race Designer" : "Open Race Day"}
                </Link>
              }
            />
          </CardContent>
        </Card>
      ) : null}

      <Card>
        <CardContent className="flex flex-wrap items-center gap-3 p-4">
          <div className="flex items-center gap-2 text-sm">
            <span className="text-muted-foreground">Run</span>
            {runs.length > 0 ? (
              <select
                aria-label="Simulation run"
                data-testid="race-run-select"
                value={selectedRunId ?? ""}
                onChange={(event) => setSelectedRunId(event.target.value || null)}
                className="h-9 rounded-lg border border-input bg-background/40 px-3 text-sm"
              >
                {runs.map((entry) => (
                  <option key={entry.id} value={entry.id}>
                    {formatDate(entry.createdAt)} · {entry.status}
                    {entry.frameCount !== null ? ` · ${entry.frameCount} frames` : ""}
                  </option>
                ))}
              </select>
            ) : (
              <span className="text-sm text-muted-foreground">No runs yet</span>
            )}
          </div>
          {run ? (
            <Badge
              data-testid="race-run-status"
              variant={
                run.status === "COMPLETED"
                  ? "default"
                  : run.status === "FAILED"
                    ? "destructive"
                    : "secondary"
              }
            >
              {run.status}
            </Badge>
          ) : null}
          {run?.reused ? <Badge variant="secondary">Reused existing run</Badge> : null}
          {run?.traceChecksum ? (
            <span className="ml-auto font-mono text-[11px] text-muted-foreground">
              checksum {run.traceChecksum.slice(0, 16)}…
            </span>
          ) : null}
          {run?.traceBytes ? (
            <span className="text-[11px] text-muted-foreground">
              trace {formatBytes(run.traceBytes)}
            </span>
          ) : null}
        </CardContent>
      </Card>

      {run?.status === "FAILED" && run.errorMessage ? (
        <Card>
          <CardContent className="p-4 text-sm text-destructive">{run.errorMessage}</CardContent>
        </Card>
      ) : null}

      {!trackConfig ? (
        <Card>
          <CardContent className="p-6">
            <EmptyState
              icon={<Flag className="h-6 w-6" aria-hidden="true" />}
              title="No saved track for this race"
              description="Assign a track on the Race Day page so the replay can build the same colliders, obstacles and sensors used by physics."
              action={
                <Link
                  to={`/projects/${projectId}/races`}
                  className="text-sm font-medium text-primary hover:underline"
                >
                  Choose a track
                </Link>
              }
            />
          </CardContent>
        </Card>
      ) : (
        <div className="grid gap-4 xl:grid-cols-[minmax(0,1fr)_340px]">
          <div className="space-y-3">
            <Card className="overflow-hidden">
              <div className="relative bg-[#060a14]">
                <canvas
                  ref={setCanvasNode}
                  data-testid="race-canvas"
                  aria-label="Race replay viewport"
                  className="block h-auto w-full touch-none cursor-grab active:cursor-grabbing"
                />
                {traceLoading ? (
                  <div className="absolute inset-0 grid place-items-center bg-background/60 text-sm text-muted-foreground">
                    <span className="flex items-center gap-2">
                      <Loader2 className="h-4 w-4 animate-spin" /> Loading trace…
                    </span>
                  </div>
                ) : null}
                {!trace && !traceLoading && run?.status !== "COMPLETED" ? (
                  <div className="absolute inset-0 grid place-items-center bg-background/60 px-6 text-center text-sm text-muted-foreground">
                    Simulate the race to record a deterministic trace, then scrub through it here.
                  </div>
                ) : null}
                {previewError ? (
                  <div className="absolute inset-0 grid place-items-center bg-background/80 px-6 text-center text-sm text-muted-foreground">
                    {previewError}
                  </div>
                ) : null}
                <div className="pointer-events-none absolute left-3 top-3 flex flex-wrap gap-1.5">
                  <Badge variant="outline" className="bg-background/70">
                    {trackConfig.environment}
                  </Badge>
                  <Badge variant="outline" className="bg-background/70">
                    <Users className="mr-1 h-3 w-3" aria-hidden="true" />
                    {race.participantCount}
                  </Badge>
                  <Badge variant="outline" className="bg-background/70">
                    <Gauge className="mr-1 h-3 w-3" aria-hidden="true" />
                    60 Hz
                  </Badge>
                </div>
                <div className="pointer-events-none absolute bottom-3 left-3 rounded-md bg-background/70 px-2 py-1 font-mono text-[11px]">
                  {currentSeconds.toFixed(2)} / {durationSeconds.toFixed(2)} s
                </div>
                {countdownValue > 0 ? (
                  <div
                    data-testid="race-countdown"
                    className="pointer-events-none absolute inset-0 grid place-items-center"
                  >
                    <span className="text-7xl font-black text-white/80 drop-shadow-[0_4px_18px_rgba(0,0,0,0.65)]">
                      {countdownValue}
                    </span>
                  </div>
                ) : null}
              </div>
              <div className="space-y-3 border-t border-border p-3">
                <div className="flex flex-wrap items-center gap-2">
                  <Button size="sm" data-testid="race-play" onClick={togglePlay} disabled={!trace}>
                    {playing ? <Pause className="h-3.5 w-3.5" /> : <Play className="h-3.5 w-3.5" />}
                    {playing ? "Pause" : "Play"}
                  </Button>
                  <Button
                    size="sm"
                    variant="outline"
                    data-testid="race-restart"
                    onClick={restart}
                    disabled={!trace}
                  >
                    <RotateCcw className="h-3.5 w-3.5" />
                    Restart
                  </Button>
                  <Button
                    size="sm"
                    variant="outline"
                    data-testid="race-skip"
                    onClick={skipToEnd}
                    disabled={!trace}
                  >
                    <SkipForward className="h-3.5 w-3.5" />
                    End
                  </Button>
                  <select
                    aria-label="Playback speed"
                    data-testid="race-speed"
                    value={speed}
                    onChange={(event) => setSpeed(Number(event.target.value))}
                    className="h-8 rounded-md border border-input bg-background/40 px-2 text-xs"
                  >
                    {SPEEDS.map((option) => (
                      <option key={option} value={option}>
                        {option}×
                      </option>
                    ))}
                  </select>
                  <span className="ml-auto text-[11px] text-muted-foreground">
                    Drag to orbit · scroll to zoom
                  </span>
                </div>
                <input
                  type="range"
                  aria-label="Replay position"
                  data-testid="race-scrub"
                  min={0}
                  max={maxFrame}
                  step={1}
                  value={Math.min(tick, maxFrame)}
                  disabled={!trace}
                  onChange={(event) => scrub(Number(event.target.value))}
                  className="w-full accent-[hsl(var(--primary))]"
                />
                <p data-testid="race-tick" className="text-[11px] text-muted-foreground">
                  Tick {Math.min(tick, maxFrame).toLocaleString("en-US")} /{" "}
                  {maxFrame.toLocaleString("en-US")}
                  {trace ? ` · frame ${Math.min(tick, maxFrame) + 1} of ${trace.frameCount}` : ""}
                </p>
              </div>
            </Card>

            {result ? (
              <Card data-testid="race-results">
                <CardHeader className="pb-3">
                  <CardTitle className="flex items-center gap-2 text-base">
                    <Trophy className="h-4 w-4 text-primary" aria-hidden="true" />
                    Final results
                  </CardTitle>
                  <CardDescription>
                    {result.completed ? "Completed" : "Not completed"} ·{" "}
                    {result.completionReason.replaceAll("_", " ").toLowerCase()} ·{" "}
                    {result.activeCount} active · {result.eliminatedCount} eliminated ·{" "}
                    {result.finishedCount} finished
                  </CardDescription>
                </CardHeader>
                <CardContent className="space-y-4">
                  {winner ? (
                    <div
                      data-testid="race-winner"
                      className="flex items-center gap-4 rounded-xl border border-primary/40 bg-gradient-to-r from-primary/15 via-primary/5 to-transparent p-4"
                    >
                      {winnerFlag ? (
                        <img
                          src={winnerFlag}
                          alt=""
                          className="h-10 w-14 rounded-md object-cover ring-1 ring-border"
                        />
                      ) : null}
                      <div className="min-w-0">
                        <p className="text-[10px] uppercase tracking-wide text-muted-foreground">
                          Winner
                        </p>
                        <p className="truncate text-xl font-semibold">{winner.displayName}</p>
                        <p className="text-sm text-muted-foreground">
                          {winnerCountry?.name ?? winner.countryCode} · {winnerTime} s
                        </p>
                      </div>
                      <Trophy className="ml-auto h-8 w-8 text-primary" aria-hidden="true" />
                    </div>
                  ) : (
                    <div
                      data-testid="race-winner"
                      className="rounded-xl border border-border bg-muted/30 p-4 text-sm text-muted-foreground"
                    >
                      No winner — every marble was eliminated.
                    </div>
                  )}

                  <div className="overflow-x-auto">
                    <Table data-testid="race-standings">
                      <TableHeader>
                        <TableRow>
                          <TableHead className="w-12">#</TableHead>
                          <TableHead>Country</TableHead>
                          <TableHead>Status</TableHead>
                          <TableHead>Time</TableHead>
                        </TableRow>
                      </TableHeader>
                      <TableBody>
                        {result.standings.map((standing) => (
                          <TableRow key={standing.participantId}>
                            <TableCell className="font-mono tabular-nums">
                              {standing.placement}
                            </TableCell>
                            <TableCell>
                              <span className="flex items-center gap-2">
                                <img
                                  src={getCountry(standing.countryCode).flag}
                                  alt=""
                                  className="h-4 w-6 rounded-sm object-cover ring-1 ring-border/70"
                                />
                                <span className="truncate">{standing.displayName}</span>
                              </span>
                            </TableCell>
                            <TableCell>
                              <Badge
                                variant={
                                  standing.status === "WINNER"
                                    ? "default"
                                    : standing.status === "ELIMINATED"
                                      ? "destructive"
                                      : "outline"
                                }
                              >
                                {standing.status}
                              </Badge>
                            </TableCell>
                            <TableCell className="font-mono text-xs tabular-nums">
                              {standingTime(standing, result.durationSeconds, dt)}
                            </TableCell>
                          </TableRow>
                        ))}
                      </TableBody>
                    </Table>
                  </div>
                </CardContent>
              </Card>
            ) : null}
          </div>

          <div className="space-y-4">
            <Card>
              <CardHeader className="pb-3">
                <CardTitle className="text-base">Live leaderboard</CardTitle>
                <CardDescription>
                  Finished marbles first, then active marbles by height, then eliminations.
                </CardDescription>
              </CardHeader>
              <CardContent className="max-h-96 space-y-1 overflow-y-auto pr-1">
                {liveBoard.length === 0 ? (
                  <p className="text-xs text-muted-foreground">
                    Simulate the race to rank marbles.
                  </p>
                ) : (
                  liveBoard.map((row, index) => (
                    <div
                      key={row.standing.participantId}
                      data-testid={`live-row-${row.standing.seedIndex}`}
                      className={`flex items-center gap-2 rounded px-2 py-1 text-xs ${
                        row.eliminated ? "text-muted-foreground line-through" : ""
                      }`}
                    >
                      <span className="w-5 shrink-0 text-right font-mono text-[10px] text-muted-foreground">
                        {index + 1}
                      </span>
                      <img
                        src={getCountry(row.standing.countryCode).flag}
                        alt=""
                        className="h-3.5 w-5 shrink-0 rounded-sm object-cover ring-1 ring-border/60"
                      />
                      <span className="min-w-0 flex-1 truncate">{row.standing.displayName}</span>
                      {row.finished ? (
                        <CheckCircle2
                          className="h-3 w-3 shrink-0 text-success"
                          aria-hidden="true"
                        />
                      ) : row.eliminated ? (
                        <Skull className="h-3 w-3 shrink-0 text-destructive" aria-hidden="true" />
                      ) : (
                        <Badge variant="outline" className="shrink-0 px-1.5 py-0 text-[9px]">
                          RACING
                        </Badge>
                      )}
                    </div>
                  ))
                )}
              </CardContent>
            </Card>

            <Card>
              <CardHeader className="pb-3">
                <CardTitle className="text-base">Race events</CardTitle>
                <CardDescription>
                  {eventsQuery.data?.events.length ?? 0} recorded · showing events up to the
                  playhead.
                </CardDescription>
              </CardHeader>
              <CardContent
                className="max-h-80 space-y-1 overflow-y-auto pr-1"
                data-testid="race-events"
              >
                {visibleEvents.length === 0 ? (
                  <p className="text-xs text-muted-foreground">No events at this tick yet.</p>
                ) : (
                  visibleEvents.map((event, index) => {
                    const participant =
                      event.seedIndex !== undefined
                        ? participantBySeed.get(event.seedIndex)
                        : undefined;
                    return (
                      <div
                        key={`${event.tick}-${event.type}-${event.seedIndex ?? "x"}-${index}`}
                        className="flex items-center gap-2 rounded px-2 py-1 text-xs"
                      >
                        <EventIcon type={event.type} />
                        <span className="min-w-0 flex-1 truncate">
                          {eventLabel(event)}
                          {participant ? (
                            <span className="text-muted-foreground">
                              {" "}
                              · {participant.displayName}
                            </span>
                          ) : null}
                        </span>
                        <span className="shrink-0 font-mono text-[10px] text-muted-foreground">
                          {event.seconds.toFixed(2)}s
                        </span>
                      </div>
                    );
                  })
                )}
              </CardContent>
            </Card>
          </div>
        </div>
      )}
    </div>
  );
}
