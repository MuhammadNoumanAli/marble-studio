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
} from "@marble-studio/ui";
import {
  CAMERA_ANCHOR_LABELS,
  CAMERA_EASING_LABELS,
  CAMERA_RIG_LABELS,
  CAMERA_RIG_PRESETS,
  createCameraShot,
  createDefaultCameraSequence,
  evaluateCamera,
  nextShotId,
  sequenceDuration,
  shotStartTimes,
  trackCameraAnchors,
  type CameraAnchors,
  type Vec3,
} from "@marble-studio/camera-system";
import { rankLiveBoard, type SeriesHeatResult } from "@marble-studio/race-engine";
import {
  CAMERA_ANCHORS,
  CAMERA_ASPECT_KEYS,
  CAMERA_ASPECT_PRESETS,
  CAMERA_EASINGS,
  CAMERA_RIGS,
  CAMERA_TRANSITIONS,
  CameraSequenceV1Schema,
  canonicalize,
  getCountry,
  type CameraAnchor,
  type CameraAspect,
  type CameraEasing,
  type CameraPose,
  type CameraRig,
  type CameraSequenceV1,
  type CameraTransition,
  type TrackConfigV1,
} from "@marble-studio/shared-types";
import { verifyTraceBundle, type ParsedTrace } from "@marble-studio/simulation-core";
import { disposeGlbObject, parseGlbObject, TrackPreviewScene } from "@marble-studio/three-engine";
import {
  AlertTriangle,
  ArrowLeft,
  Camera,
  ChevronDown,
  ChevronUp,
  Loader2,
  Pause,
  Play,
  Plus,
  RotateCcw,
  Save,
  Trash2,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { Link, useParams, useSearchParams } from "react-router-dom";
import type * as THREE from "three";
import { ApiError, api } from "@/lib/api";
import type {
  CameraSequenceRecord,
  ProjectSummary,
  RaceParticipantRecord,
  RaceRunSummary,
  RaceSummary,
  RunEventRecord,
  StoredRunResult,
  TrackRecord,
} from "@/lib/types";
import { useApiQuery } from "@/lib/use-api-query";
import { activeHeat, hiddenForTick, NO_HEATS, writeFrameAtTick } from "../race/replay-sampling";
import { ErrorBanner } from "../shared/error-banner";
import { parseTrackConfig } from "../track/track-model";

const SPEEDS = [0.25, 0.5, 1, 2] as const;
const DEFAULT_DT = 1 / 60;
const END_OPTIONS = ["from", "to"] as const;

type ShotEnd = (typeof END_OPTIONS)[number];

interface NumberFieldProps {
  label: string;
  value: number;
  min: number;
  max: number;
  step: number;
  suffix?: string;
  testId: string;
  onChange: (value: number) => void;
}

function NumberField({ label, value, min, max, step, suffix, testId, onChange }: NumberFieldProps) {
  return (
    <label className="block space-y-1 text-xs">
      <span className="flex items-center justify-between text-muted-foreground">
        <span>{label}</span>
        <span className="font-mono tabular-nums">
          {value.toFixed(step < 1 ? 1 : 0)}
          {suffix ?? ""}
        </span>
      </span>
      <input
        type="range"
        aria-label={label}
        data-testid={testId}
        min={min}
        max={max}
        step={step}
        value={value}
        onChange={(event) => onChange(Number(event.target.value))}
        className="w-full accent-[hsl(var(--primary))]"
      />
    </label>
  );
}

function selectClass(): string {
  return "h-9 w-full rounded-lg border border-input bg-background/40 px-2 text-sm";
}

function labelClass(): string {
  return "block space-y-1 text-xs text-muted-foreground";
}

function standingRows(
  result: StoredRunResult | null,
  heats: readonly SeriesHeatResult[],
  tick: number,
  positions?: Float32Array | null,
): Array<ReturnType<typeof rankLiveBoard>[number]> {
  if (!result) {
    return [];
  }
  const heat = activeHeat(heats, tick);
  const standings = heat ? heat.standings : result.standings;
  const allowed = heat ? new Set(heat.participantIds) : null;
  return rankLiveBoard(
    standings
      .filter((standing) => !allowed || allowed.has(standing.participantId))
      .map((standing) => {
        const offset = standing.seedIndex * 7;
        const y = positions && positions.length >= offset + 2 ? positions[offset + 1]! : null;
        return {
          standing,
          eliminated: standing.eliminatedTick !== null && tick >= standing.eliminatedTick,
          finished: standing.finishedTick !== null && tick >= standing.finishedTick,
          y,
        };
      }),
    heat ? tick >= heat.endTick : tick >= Math.max(0, result.durationTicks - 1),
  );
}

export function CameraPage() {
  const { projectId = "" } = useParams<{ projectId: string }>();
  const [searchParams] = useSearchParams();
  const requestedRaceId = searchParams.get("race");

  const projectQuery = useApiQuery(() => api.projects.get(projectId), [projectId]);
  const racesQuery = useApiQuery(() => api.races.list(projectId), [projectId]);

  const [selectedRaceId, setSelectedRaceId] = useState<string | null>(requestedRaceId);
  const [selectedRunId, setSelectedRunId] = useState<string | null>(null);

  const raceQuery = useApiQuery(
    () => (selectedRaceId ? api.races.get(selectedRaceId) : Promise.resolve(null)),
    [selectedRaceId],
  );
  const participantsQuery = useApiQuery(
    () => (selectedRaceId ? api.races.participants.list(selectedRaceId) : Promise.resolve(null)),
    [selectedRaceId],
  );
  const runsQuery = useApiQuery(
    () => (selectedRaceId ? api.races.runs(selectedRaceId) : Promise.resolve(null)),
    [selectedRaceId],
  );
  const runQuery = useApiQuery(
    () => (selectedRunId ? api.runs.get(selectedRunId) : Promise.resolve(null)),
    [selectedRunId],
  );
  const eventsQuery = useApiQuery(
    () => (selectedRunId ? api.runs.events(selectedRunId) : Promise.resolve(null)),
    [selectedRunId],
  );
  const tracksQuery = useApiQuery(() => api.tracks.list(projectId), [projectId]);

  const [sequence, setSequence] = useState<CameraSequenceV1 | null>(null);
  const [savedRecord, setSavedRecord] = useState<CameraSequenceRecord | null>(null);
  const [cameraLoading, setCameraLoading] = useState(false);
  const [cameraError, setCameraError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [selectedShotIndex, setSelectedShotIndex] = useState(0);
  const [editingEnd, setEditingEnd] = useState<ShotEnd>("from");

  const [canvasNode, setCanvasNode] = useState<HTMLCanvasElement | null>(null);
  const [trace, setTrace] = useState<ParsedTrace | null>(null);
  const [traceLoading, setTraceLoading] = useState(false);
  const [traceError, setTraceError] = useState<string | null>(null);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [tick, setTick] = useState(0);
  const [cameraTime, setCameraTime] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [speed, setSpeed] = useState<number>(1);

  const sceneRef = useRef<TrackPreviewScene | null>(null);
  const traceRef = useRef<ParsedTrace | null>(null);
  const resultRef = useRef<StoredRunResult | null>(null);
  const heatsRef = useRef<readonly SeriesHeatResult[]>(NO_HEATS);
  const sequenceRef = useRef<CameraSequenceV1 | null>(null);
  /** Canonical JSON of the sequence as loaded, so an untouched default is not "dirty". */
  const loadedConfigRef = useRef<string>("");
  const anchorsRef = useRef<CameraAnchors>({
    field: { x: 0, y: 1, z: 0 },
    start: { x: 0, y: 1, z: 0 },
    finish: { x: 0, y: 1, z: 0 },
  });
  const timeRef = useRef(0);
  const playingRef = useRef(false);
  const speedRef = useRef(1);
  const leaderSeedRef = useRef<number | null>(null);
  const colorsRef = useRef<string[]>([]);
  const sampleRef = useRef<Float32Array>(new Float32Array(0));
  /** Most recent interpolated frame copied for the React-rendered HUD ordering. */
  const uiPositionsRef = useRef<Float32Array>(new Float32Array(0));
  const modelCache = useRef(new Map<string, THREE.Object3D>());
  const requestedModels = useRef(new Set<string>());

  const project = projectQuery.data as ProjectSummary | null;
  const races = useMemo(() => (racesQuery.data ?? []) as RaceSummary[], [racesQuery.data]);
  const race = raceQuery.data as RaceSummary | null;
  const run = runQuery.data as RaceRunSummary | null;
  const result = run?.result ?? null;
  const dt = run?.fixedTimestep ?? trace?.dtSeconds ?? DEFAULT_DT;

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
    if (selectedRaceId || races.length === 0) {
      return;
    }
    const requested = requestedRaceId
      ? races.find((entry) => entry.id === requestedRaceId)
      : undefined;
    setSelectedRaceId(requested?.id ?? races[0]!.id);
  }, [races, requestedRaceId, selectedRaceId]);

  useEffect(() => {
    setSelectedRunId(null);
    setTrace(null);
    traceRef.current = null;
    timeRef.current = 0;
    uiPositionsRef.current = new Float32Array(0);
    setCameraTime(0);
    setTick(0);
    setPlaying(false);
  }, [selectedRaceId]);

  useEffect(() => {
    if (selectedRunId || runs.length === 0) {
      return;
    }
    const candidate = runs.find((entry) => entry.status === "COMPLETED") ?? runs[0];
    if (candidate) {
      setSelectedRunId(candidate.id);
    }
  }, [runs, selectedRunId]);

  useEffect(() => {
    if (!selectedRaceId) {
      setSequence(null);
      setSavedRecord(null);
      return;
    }
    let active = true;
    setCameraLoading(true);
    setCameraError(null);
    setSavedRecord(null);
    loadedConfigRef.current = "";
    setSelectedShotIndex(0);
    api.cameras
      .get(selectedRaceId)
      .then((record) => {
        if (!active) {
          return;
        }
        setSavedRecord(record);
        loadedConfigRef.current = record.configJson;
        try {
          setSequence(CameraSequenceV1Schema.parse(JSON.parse(record.configJson)));
        } catch {
          const fallback = createDefaultCameraSequence();
          loadedConfigRef.current = canonicalize(fallback);
          setSequence(fallback);
          setCameraError(
            "The saved camera sequence could not be read; the default tour is shown instead.",
          );
        }
      })
      .catch((error: unknown) => {
        if (!active) {
          return;
        }
        const fallback = createDefaultCameraSequence();
        loadedConfigRef.current = canonicalize(fallback);
        setSequence(fallback);
        if (!(error instanceof ApiError) || error.status !== 404) {
          setCameraError(
            error instanceof Error
              ? `The saved camera sequence could not be loaded: ${error.message}`
              : "The saved camera sequence could not be loaded.",
          );
        }
      })
      .finally(() => {
        if (active) {
          setCameraLoading(false);
        }
      });
    return () => {
      active = false;
    };
  }, [selectedRaceId]);

  useEffect(() => {
    sequenceRef.current = sequence;
  }, [sequence]);

  useEffect(() => {
    if (sequence && selectedShotIndex >= sequence.shots.length) {
      setSelectedShotIndex(0);
    }
  }, [sequence, selectedShotIndex]);

  useEffect(() => {
    anchorsRef.current = trackConfig
      ? trackCameraAnchors(trackConfig)
      : {
          field: { x: 0, y: 1, z: 0 },
          start: { x: 0, y: 1, z: 0 },
          finish: { x: 0, y: 1, z: 0 },
        };
  }, [trackConfig]);

  useEffect(() => {
    resultRef.current = result;
    heatsRef.current = result?.series?.heats ?? NO_HEATS;
  }, [result]);

  useEffect(() => {
    playingRef.current = playing;
  }, [playing]);

  useEffect(() => {
    speedRef.current = speed;
  }, [speed]);

  useEffect(() => {
    colorsRef.current = colors;
    sceneRef.current?.setMarbles(colors);
  }, [colorsKey, participants.length]);

  useEffect(() => {
    if (!run || run.status !== "COMPLETED" || !run.traceChecksum) {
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

    const expectedChecksum = run.traceChecksum;
    const expectedTraceBytes = run.traceBytes ?? undefined;
    const expectedFrames = run.frameCount;
    const expectedDuration = run.durationTicks;
    const expectedSnapshots = run.result?.trace.snapshotCount;
    const participantCount = run.result?.standings.length;

    Promise.all([api.runs.trace(run.id), api.runs.rawEvents(run.id)])
      .then(([mst, eventsBytes]) =>
        verifyTraceBundle(mst, eventsBytes, {
          checksum: expectedChecksum,
          ...(expectedTraceBytes !== undefined ? { traceBytes: expectedTraceBytes } : {}),
          ...(participantCount !== undefined ? { participantCount } : {}),
        }),
      )
      .then((parsed) => {
        if (!active) {
          return;
        }
        if (expectedFrames !== null && parsed.frameCount !== expectedFrames) {
          throw new Error("Trace frame count does not match the stored run");
        }
        if (expectedDuration !== null && parsed.durationTicks !== expectedDuration) {
          throw new Error("Trace duration does not match the stored run");
        }
        if (expectedSnapshots !== undefined && parsed.snapshotCount !== expectedSnapshots) {
          throw new Error("Trace snapshot count does not match the stored run");
        }
        traceRef.current = parsed;
        timeRef.current = 0;
        uiPositionsRef.current = new Float32Array(0);
        setTick(0);
        setCameraTime(0);
        setPlaying(false);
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
  }, [run]);

  // Scene is rebuilt for a new canvas or track; timeline state lives in refs so
  // editing a shot never tears down the WebGL context.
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
      setPreviewError(error instanceof Error ? error.message : "WebGL preview unavailable");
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
      const currentSequence = sequenceRef.current;
      if (currentTrace && currentSequence) {
        const raceSeconds = currentTrace.durationTicks * currentTrace.dtSeconds;
        const maxSeconds = Math.min(sequenceDuration(currentSequence), raceSeconds);
        if (playingRef.current) {
          const next = timeRef.current + delta * speedRef.current;
          if (next >= maxSeconds) {
            timeRef.current = maxSeconds;
            playingRef.current = false;
            setPlaying(false);
          } else {
            timeRef.current = next;
          }
        }
        const time = Math.max(0, Math.min(maxSeconds, timeRef.current));
        const tickFloat = time / Math.max(1e-6, currentTrace.dtSeconds);
        const count = Math.min(currentTrace.marbleCount, colorsRef.current.length);
        if (count > 0) {
          if (sampleRef.current.length !== count * 7) {
            sampleRef.current = new Float32Array(count * 7);
          }
          writeFrameAtTick(currentTrace, tickFloat, sampleRef.current);
          // The leader anchor follows the highest active marble at this exact
          // frame, so the follow rig and the HUD agree with the standings.
          const rows = standingRows(
            resultRef.current,
            heatsRef.current,
            Math.floor(tickFloat),
            sampleRef.current,
          );
          const leader =
            rows.find((row) => !row.eliminated && !row.finished) ??
            rows.find((row) => !row.eliminated) ??
            rows[0];
          leaderSeedRef.current = leader ? leader.standing.seedIndex : null;
          const hidden = hiddenForTick(resultRef.current, heatsRef.current, Math.floor(tickFloat));
          scene.updateMarbles(sampleRef.current, hidden);
          const marbles: (Vec3 | null)[] = [];
          for (let index = 0; index < count; index += 1) {
            const offset = index * 7;
            marbles.push(
              hidden.has(index)
                ? null
                : {
                    x: sampleRef.current[offset]!,
                    y: sampleRef.current[offset + 1]!,
                    z: sampleRef.current[offset + 2]!,
                  },
            );
          }
          const cameraFrame = evaluateCamera(currentSequence, time, {
            ...anchorsRef.current,
            marbles,
            leaderSeedIndex: leaderSeedRef.current,
          });
          if (cameraFrame) {
            scene.setCameraPose(cameraFrame.position, cameraFrame.target, cameraFrame.fov);
          }
        }
        scene.setTime(time);
        if (now - lastUi > 100) {
          lastUi = now;
          uiPositionsRef.current = sampleRef.current.slice();
          setTick(Math.floor(tickFloat));
          setCameraTime(time);
        }
      }
      try {
        scene.render();
      } catch (error) {
        setPreviewError(error instanceof Error ? error.message : "Camera preview rendering failed");
      }
    };
    frame = requestAnimationFrame(loop);

    const observer = new ResizeObserver(() => {
      const rect = canvas.getBoundingClientRect();
      scene.resize(Math.max(320, Math.round(rect.width)), Math.max(240, Math.round(rect.height)));
    });
    observer.observe(canvas);
    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
      scene.dispose();
      sceneRef.current = null;
    };
  }, [canvasNode, trackConfig]);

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

  const seriesHeats = result?.series?.heats ?? NO_HEATS;
  const maxTick = trace ? Math.max(0, trace.durationTicks) : 0;
  const tickNow = Math.min(tick, maxTick);
  const liveBoard = useMemo(
    () => standingRows(result, seriesHeats, tickNow, uiPositionsRef.current).slice(0, 6),
    [result, seriesHeats, tickNow],
  );

  const participantBySeed = useMemo(() => {
    const map = new Map<number, RaceParticipantRecord>();
    for (const participant of participants) {
      map.set(participant.seedIndex, participant);
    }
    return map;
  }, [participants]);

  const eliminationBanner = useMemo(() => {
    const events = (eventsQuery.data?.events ?? []) as RunEventRecord[];
    const latest = events
      .filter(
        (event) =>
          event.type === "elimination" &&
          event.tick <= tickNow &&
          tickNow - event.tick <= 180 &&
          event.seedIndex !== undefined,
      )
      .at(-1);
    if (!latest || latest.seedIndex === undefined) {
      return null;
    }
    const participant = participantBySeed.get(latest.seedIndex);
    return participant?.displayName ?? `Seed ${latest.seedIndex}`;
  }, [eventsQuery.data, tickNow, participantBySeed]);

  const sequenceTotal = sequence ? sequenceDuration(sequence) : 0;
  const raceSeconds = trace ? Math.max(0, trace.durationTicks * trace.dtSeconds) : 0;
  const previewMax = Math.max(0, Math.min(sequenceTotal, raceSeconds || sequenceTotal));
  const shotStarts = sequence ? shotStartTimes(sequence) : [];
  const activeShot = sequence?.shots[selectedShotIndex] ?? null;
  const activeShotStart = shotStarts[selectedShotIndex] ?? 0;

  const dirty = useMemo(() => {
    if (!sequence) {
      return false;
    }
    return canonicalize(sequence) !== (savedRecord?.configJson ?? loadedConfigRef.current);
  }, [sequence, savedRecord]);

  const updateShot = (
    index: number,
    update: (shot: CameraSequenceV1["shots"][number]) => CameraSequenceV1["shots"][number],
  ): void => {
    setSequence((previous) => {
      if (!previous) {
        return previous;
      }
      return {
        ...previous,
        shots: previous.shots.map((shot, shotIndex) => (shotIndex === index ? update(shot) : shot)),
      };
    });
  };

  const updatePose = (patch: Partial<CameraPose>): void => {
    if (!activeShot) {
      return;
    }
    updateShot(selectedShotIndex, (shot) => {
      const next: CameraPose = { ...shot[editingEnd], ...patch };
      if (patch.anchor !== undefined) {
        next.marbleSeedIndex =
          patch.anchor === "marble" ? (shot[editingEnd].marbleSeedIndex ?? 0) : null;
      }
      return { ...shot, [editingEnd]: next };
    });
  };

  const changeRig = (rig: CameraRig): void => {
    if (!activeShot) {
      return;
    }
    updateShot(selectedShotIndex, (shot) => {
      const preset = createCameraShot(rig, shot.id, shot.name);
      return { ...shot, rig, from: preset.from, to: preset.to };
    });
  };

  const addShot = (): void => {
    setSequence((previous) => {
      if (!previous) {
        return previous;
      }
      const id = nextShotId(previous);
      const shot = createCameraShot("stadium", id, `Shot ${previous.shots.length + 1}`);
      return { ...previous, shots: [...previous.shots, shot] };
    });
    setSelectedShotIndex((index) => (sequence ? sequence.shots.length : index));
  };

  const removeShot = (index: number): void => {
    setSequence((previous) => {
      if (!previous || previous.shots.length <= 1) {
        return previous;
      }
      return { ...previous, shots: previous.shots.filter((_, shotIndex) => shotIndex !== index) };
    });
    setSelectedShotIndex((current) => (current >= index && current > 0 ? current - 1 : current));
  };

  const moveShot = (index: number, delta: number): void => {
    const target = index + delta;
    if (!sequence || target < 0 || target >= sequence.shots.length) {
      return;
    }
    setSequence((previous) => {
      if (!previous) {
        return previous;
      }
      const shots = [...previous.shots];
      const [moved] = shots.splice(index, 1);
      if (!moved) {
        return previous;
      }
      shots.splice(target, 0, moved);
      return { ...previous, shots };
    });
    setSelectedShotIndex(target);
  };

  const changeAspect = (aspect: CameraAspect): void => {
    setSequence((previous) => (previous ? { ...previous, aspect } : previous));
  };

  const toggleOverlay = (key: keyof CameraSequenceV1["overlays"]): void => {
    setSequence((previous) =>
      previous
        ? {
            ...previous,
            overlays: { ...previous.overlays, [key]: !previous.overlays[key] },
          }
        : previous,
    );
  };

  const save = async (): Promise<void> => {
    if (!selectedRaceId || !sequence) {
      return;
    }
    const parsed = CameraSequenceV1Schema.safeParse(sequence);
    if (!parsed.success) {
      setCameraError(parsed.error.issues[0]?.message ?? "The camera sequence is not valid");
      return;
    }
    setSaving(true);
    setCameraError(null);
    try {
      const record = await api.cameras.save(selectedRaceId, parsed.data);
      setSavedRecord(record);
      setSequence(parsed.data);
    } catch (error) {
      setCameraError(
        error instanceof Error ? error.message : "The camera sequence could not be saved",
      );
    } finally {
      setSaving(false);
    }
  };

  const resetSequence = (): void => {
    if (!sequence) {
      return;
    }
    setSequence(createDefaultCameraSequence(sequence.aspect, sequence.overlays));
    setSelectedShotIndex(0);
  };

  const seekShot = (index: number): void => {
    setSelectedShotIndex(index);
    const time = shotStarts[index] ?? 0;
    timeRef.current = time;
    setCameraTime(time);
    setPlaying(false);
  };

  const scrub = (value: number): void => {
    const clamped = Math.max(0, Math.min(previewMax, value));
    timeRef.current = clamped;
    setCameraTime(clamped);
    setPlaying(false);
  };

  const togglePlay = (): void => {
    if (!trace) {
      return;
    }
    if (!playing && timeRef.current >= previewMax) {
      timeRef.current = 0;
      setCameraTime(0);
    }
    setPlaying((value) => !value);
  };

  const restart = (): void => {
    timeRef.current = 0;
    setCameraTime(0);
    setPlaying(true);
  };

  if (projectQuery.loading && !project) {
    return (
      <div className="space-y-6">
        <Skeleton className="h-8 w-64" />
        <Skeleton className="h-96 w-full" />
      </div>
    );
  }

  const ready = Boolean(race?.track) && Boolean(trackConfig) && Boolean(trace) && Boolean(result);
  const aspect = sequence?.aspect ?? "landscape";
  const aspectPreset = CAMERA_ASPECT_PRESETS[aspect];

  return (
    <div className="space-y-6" data-testid="camera-page">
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
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-3">
            <h1 className="text-2xl font-semibold tracking-tight">Camera System</h1>
            <Badge variant="default">Phase 6</Badge>
            {race ? <Badge variant="outline">{race.name}</Badge> : null}
          </div>
          <p className="mt-1 max-w-2xl text-sm text-muted-foreground">
            Deterministic camera timeline over the stored trace. Preview and the future render
            runtime share one evaluator: the same sequence and time produce the same frame.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Badge variant={dirty ? "secondary" : "outline"} data-testid="camera-status">
            {saving
              ? "Saving…"
              : cameraLoading
                ? "Loading…"
                : dirty
                  ? "Unsaved changes"
                  : savedRecord
                    ? `Saved · ${savedRecord.configHash.slice(0, 8)}`
                    : "Not saved yet"}
          </Badge>
          <Button
            variant="outline"
            data-testid="camera-reset"
            onClick={resetSequence}
            disabled={!sequence}
          >
            <RotateCcw className="h-4 w-4" aria-hidden="true" />
            Default tour
          </Button>
          <Button
            data-testid="camera-save"
            onClick={() => void save()}
            disabled={!sequence || !selectedRaceId || saving}
          >
            {saving ? <Loader2 className="h-4 w-4 animate-spin" /> : <Save className="h-4 w-4" />}
            Save sequence
          </Button>
        </div>
      </div>

      {projectQuery.error ? (
        <ErrorBanner message={projectQuery.error} onRetry={projectQuery.reload} />
      ) : null}
      {racesQuery.error ? (
        <ErrorBanner message={racesQuery.error} onRetry={racesQuery.reload} />
      ) : null}
      {raceQuery.error ? (
        <ErrorBanner message={raceQuery.error} onRetry={raceQuery.reload} />
      ) : null}
      {runQuery.error ? <ErrorBanner message={runQuery.error} onRetry={runQuery.reload} /> : null}
      {tracksQuery.error ? (
        <ErrorBanner message={tracksQuery.error} onRetry={tracksQuery.reload} />
      ) : null}
      {participantsQuery.error ? (
        <ErrorBanner message={participantsQuery.error} onRetry={participantsQuery.reload} />
      ) : null}
      {runsQuery.error ? (
        <ErrorBanner message={runsQuery.error} onRetry={runsQuery.reload} />
      ) : null}
      {cameraError ? <InlineError>{cameraError}</InlineError> : null}
      {traceError ? <InlineError>{traceError}</InlineError> : null}
      {trackState.error ? <InlineError>Saved track error: {trackState.error}</InlineError> : null}

      {races.length === 0 ? (
        <Card>
          <CardContent className="p-6">
            <EmptyState
              icon={<Camera className="h-6 w-6" aria-hidden="true" />}
              title="No races to frame yet"
              description="Create a race, choose a track and simulate it before building a camera timeline."
              action={
                <Link
                  to={`/projects/${projectId}/races`}
                  className="text-sm font-medium text-primary hover:underline"
                >
                  Open Race Day
                </Link>
              }
            />
          </CardContent>
        </Card>
      ) : (
        <>
          <Card>
            <CardContent className="flex flex-wrap items-center gap-3 p-4">
              <label className="flex items-center gap-2 text-sm">
                <span className="text-muted-foreground">Race</span>
                <select
                  aria-label="Camera race"
                  data-testid="camera-race-select"
                  value={selectedRaceId ?? ""}
                  onChange={(event) => setSelectedRaceId(event.target.value || null)}
                  className="h-9 rounded-lg border border-input bg-background/40 px-3 text-sm"
                >
                  {races.map((entry) => (
                    <option key={entry.id} value={entry.id}>
                      {entry.name}
                    </option>
                  ))}
                </select>
              </label>
              <label className="flex items-center gap-2 text-sm">
                <span className="text-muted-foreground">Run</span>
                {runs.length > 0 ? (
                  <select
                    aria-label="Camera run"
                    data-testid="camera-run-select"
                    value={selectedRunId ?? ""}
                    onChange={(event) => setSelectedRunId(event.target.value || null)}
                    className="h-9 rounded-lg border border-input bg-background/40 px-3 text-sm"
                  >
                    {runs.map((entry) => (
                      <option key={entry.id} value={entry.id}>
                        {entry.status}
                        {entry.durationTicks !== null ? ` · ${entry.durationTicks} ticks` : ""}
                      </option>
                    ))}
                  </select>
                ) : (
                  <span className="text-sm text-muted-foreground">No runs</span>
                )}
              </label>
              <div className="ml-auto flex items-center gap-1 rounded-lg border border-border p-0.5">
                {CAMERA_ASPECT_KEYS.map((key) => (
                  <Button
                    key={key}
                    size="sm"
                    variant={aspect === key ? "default" : "ghost"}
                    data-testid={`camera-aspect-${key}`}
                    onClick={() => changeAspect(key)}
                    disabled={!sequence}
                  >
                    {CAMERA_ASPECT_PRESETS[key].label}
                  </Button>
                ))}
              </div>
            </CardContent>
          </Card>

          {!ready ? (
            <Card>
              <CardContent className="p-6">
                <EmptyState
                  icon={<AlertTriangle className="h-6 w-6" aria-hidden="true" />}
                  title="Simulate this race before framing it"
                  description={
                    race?.track
                      ? "The camera timeline evaluates the stored trace, so a completed run is required."
                      : "Assign a saved track on Race Day, simulate the race, then return here."
                  }
                  action={
                    <Link
                      to={`/projects/${projectId}/races`}
                      className="text-sm font-medium text-primary hover:underline"
                    >
                      Open Race Day
                    </Link>
                  }
                />
              </CardContent>
            </Card>
          ) : null}

          <div className="grid gap-4 xl:grid-cols-[minmax(0,1fr)_390px]">
            <div className="space-y-3">
              <Card className="overflow-hidden">
                <div
                  className={`relative mx-auto w-full overflow-hidden bg-[#060a14] ${
                    aspect === "vertical" ? "max-w-[380px]" : ""
                  }`}
                  data-testid="camera-preview"
                  data-aspect={aspect}
                >
                  <canvas
                    ref={setCanvasNode}
                    data-testid="camera-canvas"
                    aria-label="Camera timeline preview"
                    className="block w-full"
                    style={{ aspectRatio: aspect === "vertical" ? "9 / 16" : "16 / 9" }}
                  />
                  {sequence?.overlays.title ? (
                    <div
                      data-testid="camera-overlay-title"
                      className="pointer-events-none absolute left-3 top-3 rounded-md bg-background/70 px-2 py-1 text-xs font-semibold uppercase tracking-wide"
                    >
                      {race?.name ?? "Marble Race"}
                    </div>
                  ) : null}
                  {sequence?.overlays.leaderboard && liveBoard.length > 0 ? (
                    <div
                      data-testid="camera-overlay-leaderboard"
                      className="pointer-events-none absolute right-2 top-2 w-44 space-y-0.5 rounded-md bg-background/70 p-2"
                    >
                      {liveBoard.map((row, index) => (
                        <div
                          key={row.standing.participantId}
                          className="flex items-center gap-1.5 text-[10px]"
                        >
                          <span className="w-3 text-right font-mono text-muted-foreground">
                            {index + 1}
                          </span>
                          <img
                            src={getCountry(row.standing.countryCode).flag}
                            alt=""
                            className="h-2.5 w-4 rounded-sm object-cover"
                          />
                          <span
                            className={`min-w-0 flex-1 truncate ${
                              row.eliminated ? "line-through opacity-60" : ""
                            }`}
                          >
                            {row.standing.displayName}
                          </span>
                        </div>
                      ))}
                    </div>
                  ) : null}
                  {sequence?.overlays.eliminations && eliminationBanner ? (
                    <div
                      data-testid="camera-overlay-eliminations"
                      className="pointer-events-none absolute bottom-3 left-1/2 -translate-x-1/2 rounded-md border border-destructive/60 bg-destructive/20 px-3 py-1 text-xs font-semibold text-destructive-foreground"
                    >
                      ELIMINATED · {eliminationBanner}
                    </div>
                  ) : null}
                  {!sequence ? (
                    <div className="absolute inset-0 grid place-items-center bg-background/60 px-6 text-center text-sm text-muted-foreground">
                      {cameraLoading ? (
                        <span className="flex items-center gap-2">
                          <Loader2 className="h-4 w-4 animate-spin" /> Loading sequence…
                        </span>
                      ) : (
                        "A camera sequence could not be prepared."
                      )}
                    </div>
                  ) : null}
                  {traceLoading ? (
                    <div className="absolute inset-0 grid place-items-center bg-background/60 text-sm text-muted-foreground">
                      <span className="flex items-center gap-2">
                        <Loader2 className="h-4 w-4 animate-spin" /> Verifying trace…
                      </span>
                    </div>
                  ) : null}
                  {previewError ? (
                    <div className="absolute inset-0 grid place-items-center bg-background/80 px-6 text-center text-sm text-muted-foreground">
                      {previewError}
                    </div>
                  ) : null}
                </div>
                <div className="space-y-3 border-t border-border p-3">
                  <div className="flex flex-wrap items-center gap-2">
                    <Button
                      size="sm"
                      data-testid="camera-play"
                      onClick={togglePlay}
                      disabled={!trace || !sequence}
                    >
                      {playing ? (
                        <Pause className="h-3.5 w-3.5" />
                      ) : (
                        <Play className="h-3.5 w-3.5" />
                      )}
                      {playing ? "Pause" : "Play"}
                    </Button>
                    <Button
                      size="sm"
                      variant="outline"
                      data-testid="camera-restart"
                      onClick={restart}
                      disabled={!trace || !sequence}
                    >
                      <RotateCcw className="h-3.5 w-3.5" />
                      Restart
                    </Button>
                    <select
                      aria-label="Camera preview speed"
                      data-testid="camera-speed"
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
                    <span
                      data-testid="camera-shot-readout"
                      className="ml-auto text-[11px] text-muted-foreground"
                    >
                      {activeShot
                        ? `Shot ${selectedShotIndex + 1} · ${activeShot.name} · ${CAMERA_RIG_LABELS[activeShot.rig]}`
                        : "No shot selected"}
                    </span>
                  </div>
                  <input
                    type="range"
                    aria-label="Camera timeline position"
                    data-testid="camera-scrub"
                    min={0}
                    max={Math.max(0.01, previewMax)}
                    step={0.01}
                    value={Math.min(cameraTime, previewMax)}
                    disabled={!trace || !sequence}
                    onChange={(event) => scrub(Number(event.target.value))}
                    className="w-full accent-[hsl(var(--primary))]"
                  />
                  <p data-testid="camera-time" className="text-[11px] text-muted-foreground">
                    Camera {Math.min(cameraTime, previewMax).toFixed(2)} /{" "}
                    {sequenceTotal.toFixed(2)} s · Race{" "}
                    {Math.min(raceSeconds, tickNow * dt).toFixed(2)} / {raceSeconds.toFixed(2)} s ·{" "}
                    {aspectPreset.width}×{aspectPreset.height}
                  </p>
                </div>
              </Card>

              <Card>
                <CardHeader className="pb-2">
                  <CardTitle className="text-base">Timeline</CardTitle>
                  <CardDescription>
                    Click a block to jump to its first frame. Camera time is evaluated in seconds,
                    so playback speed and slow motion never change the framing.
                  </CardDescription>
                </CardHeader>
                <CardContent>
                  <div className="flex h-10 w-full gap-1" data-testid="camera-timeline">
                    {sequence?.shots.map((shot, index) => {
                      const start = shotStarts[index] ?? 0;
                      const current = cameraTime >= start && cameraTime < start + shot.durationSec;
                      return (
                        <button
                          key={shot.id}
                          type="button"
                          data-testid={`camera-block-${index}`}
                          onClick={() => seekShot(index)}
                          style={{
                            width: `${(shot.durationSec / Math.max(1, sequenceTotal)) * 100}%`,
                          }}
                          className={`min-w-0 truncate rounded border px-1 text-[10px] ${
                            index === selectedShotIndex
                              ? "border-primary bg-primary/20"
                              : current
                                ? "border-primary/40 bg-primary/10"
                                : "border-border bg-muted/30"
                          }`}
                          title={`${shot.name} · ${shot.durationSec}s`}
                        >
                          {index + 1}
                        </button>
                      );
                    })}
                  </div>
                </CardContent>
              </Card>
            </div>

            <div className="space-y-4">
              <Card>
                <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
                  <div>
                    <CardTitle className="text-base">Shots</CardTitle>
                    <CardDescription>
                      {sequence?.shots.length ?? 0} in this sequence
                    </CardDescription>
                  </div>
                  <Button
                    size="sm"
                    variant="outline"
                    data-testid="camera-shot-add"
                    onClick={addShot}
                    disabled={!sequence}
                  >
                    <Plus className="h-3.5 w-3.5" />
                    Add
                  </Button>
                </CardHeader>
                <CardContent className="space-y-1" data-testid="camera-shot-list">
                  {sequence?.shots.map((shot, index) => (
                    <div
                      key={shot.id}
                      data-testid={`camera-shot-${index}`}
                      className={`rounded-lg border p-2 ${
                        index === selectedShotIndex
                          ? "border-primary/60 bg-primary/5"
                          : "border-border"
                      }`}
                    >
                      <button
                        type="button"
                        className="flex w-full items-center gap-2 text-left"
                        onClick={() => setSelectedShotIndex(index)}
                      >
                        <span className="w-4 text-right font-mono text-[10px] text-muted-foreground">
                          {index + 1}
                        </span>
                        <span className="min-w-0 flex-1">
                          <span className="block truncate text-xs font-medium">{shot.name}</span>
                          <span className="block text-[10px] text-muted-foreground">
                            {CAMERA_RIG_LABELS[shot.rig]} · {shot.durationSec}s ·{" "}
                            {CAMERA_EASING_LABELS[shot.easing]}
                          </span>
                        </span>
                      </button>
                      <div className="mt-1 flex items-center gap-1">
                        <Button
                          size="sm"
                          variant="ghost"
                          aria-label={`Move ${shot.name} up`}
                          onClick={() => moveShot(index, -1)}
                          disabled={index === 0}
                        >
                          <ChevronUp className="h-3 w-3" />
                        </Button>
                        <Button
                          size="sm"
                          variant="ghost"
                          aria-label={`Move ${shot.name} down`}
                          onClick={() => moveShot(index, 1)}
                          disabled={index === (sequence?.shots.length ?? 1) - 1}
                        >
                          <ChevronDown className="h-3 w-3" />
                        </Button>
                        <Button
                          size="sm"
                          variant="ghost"
                          aria-label={`Delete ${shot.name}`}
                          data-testid={`camera-shot-delete-${index}`}
                          onClick={() => removeShot(index)}
                          disabled={(sequence?.shots.length ?? 0) <= 1}
                        >
                          <Trash2 className="h-3 w-3" />
                        </Button>
                        <span className="ml-auto font-mono text-[10px] text-muted-foreground">
                          {(shotStarts[index] ?? 0).toFixed(1)}s
                        </span>
                      </div>
                    </div>
                  ))}
                </CardContent>
              </Card>

              {activeShot ? (
                <Card>
                  <CardHeader className="pb-2">
                    <CardTitle className="text-base">Shot inspector</CardTitle>
                    <CardDescription>
                      {activeShot.id} · {activeShot.durationSec}s · starts at{" "}
                      {activeShotStart.toFixed(1)}s
                    </CardDescription>
                  </CardHeader>
                  <CardContent className="space-y-3">
                    <label className={labelClass()}>
                      Name
                      <input
                        data-testid="camera-shot-name"
                        value={activeShot.name}
                        maxLength={60}
                        onChange={(event) =>
                          updateShot(selectedShotIndex, (shot) => ({
                            ...shot,
                            name: event.target.value,
                          }))
                        }
                        className={selectClass()}
                      />
                    </label>
                    <div className="grid grid-cols-2 gap-2">
                      <label className={labelClass()}>
                        Rig
                        <select
                          data-testid="camera-shot-rig"
                          value={activeShot.rig}
                          onChange={(event) => changeRig(event.target.value as CameraRig)}
                          className={selectClass()}
                        >
                          {CAMERA_RIGS.map((rig) => (
                            <option key={rig} value={rig}>
                              {CAMERA_RIG_LABELS[rig]}
                            </option>
                          ))}
                        </select>
                      </label>
                      <label className={labelClass()}>
                        Duration (s)
                        <input
                          type="number"
                          data-testid="camera-shot-duration"
                          min={0.5}
                          max={60}
                          step={0.5}
                          value={activeShot.durationSec}
                          onChange={(event) =>
                            updateShot(selectedShotIndex, (shot) => ({
                              ...shot,
                              durationSec: Number(event.target.value),
                            }))
                          }
                          className={selectClass()}
                        />
                      </label>
                      <label className={labelClass()}>
                        Easing
                        <select
                          data-testid="camera-shot-easing"
                          value={activeShot.easing}
                          onChange={(event) =>
                            updateShot(selectedShotIndex, (shot) => ({
                              ...shot,
                              easing: event.target.value as CameraEasing,
                            }))
                          }
                          className={selectClass()}
                        >
                          {CAMERA_EASINGS.map((easing) => (
                            <option key={easing} value={easing}>
                              {CAMERA_EASING_LABELS[easing]}
                            </option>
                          ))}
                        </select>
                      </label>
                      <label className={labelClass()}>
                        Transition
                        <select
                          data-testid="camera-shot-transition"
                          value={activeShot.transition}
                          onChange={(event) =>
                            updateShot(selectedShotIndex, (shot) => ({
                              ...shot,
                              transition: event.target.value as CameraTransition,
                            }))
                          }
                          className={selectClass()}
                        >
                          {CAMERA_TRANSITIONS.map((transition) => (
                            <option key={transition} value={transition}>
                              {transition === "cut" ? "Cut" : "Smooth"}
                            </option>
                          ))}
                        </select>
                      </label>
                    </div>
                    {activeShot.transition === "smooth" ? (
                      <label className={labelClass()}>
                        Transition (s)
                        <input
                          type="number"
                          data-testid="camera-shot-transition-sec"
                          min={0}
                          max={5}
                          step={0.1}
                          value={activeShot.transitionSec}
                          onChange={(event) =>
                            updateShot(selectedShotIndex, (shot) => ({
                              ...shot,
                              transitionSec: Number(event.target.value),
                            }))
                          }
                          className={selectClass()}
                        />
                      </label>
                    ) : null}

                    <div className="flex gap-1 rounded-lg border border-border p-0.5">
                      {END_OPTIONS.map((end) => (
                        <Button
                          key={end}
                          size="sm"
                          variant={editingEnd === end ? "default" : "ghost"}
                          data-testid={`camera-end-${end}`}
                          onClick={() => setEditingEnd(end)}
                        >
                          {end === "from" ? "Shot start" : "Shot end"}
                        </Button>
                      ))}
                    </div>

                    <div className="grid grid-cols-2 gap-2">
                      <label className={labelClass()}>
                        Anchor
                        <select
                          data-testid="camera-anchor"
                          value={activeShot[editingEnd].anchor}
                          onChange={(event) =>
                            updatePose({ anchor: event.target.value as CameraAnchor })
                          }
                          className={selectClass()}
                        >
                          {CAMERA_ANCHORS.map((anchor) => (
                            <option key={anchor} value={anchor}>
                              {CAMERA_ANCHOR_LABELS[anchor]}
                            </option>
                          ))}
                        </select>
                      </label>
                      <label className={labelClass()}>
                        Marble seed
                        <input
                          type="number"
                          data-testid="camera-marble-seed"
                          min={0}
                          max={63}
                          step={1}
                          disabled={activeShot[editingEnd].anchor !== "marble"}
                          value={activeShot[editingEnd].marbleSeedIndex ?? 0}
                          onChange={(event) =>
                            updatePose({ marbleSeedIndex: Number(event.target.value) })
                          }
                          className={selectClass()}
                        />
                      </label>
                    </div>

                    <NumberField
                      label="Yaw"
                      testId="camera-yaw"
                      value={activeShot[editingEnd].yawDeg}
                      min={-180}
                      max={180}
                      step={1}
                      suffix="°"
                      onChange={(value) => updatePose({ yawDeg: value })}
                    />
                    <NumberField
                      label="Pitch"
                      testId="camera-pitch"
                      value={activeShot[editingEnd].pitchDeg}
                      min={2}
                      max={89}
                      step={1}
                      suffix="°"
                      onChange={(value) => updatePose({ pitchDeg: value })}
                    />
                    <NumberField
                      label="Distance"
                      testId="camera-distance"
                      value={activeShot[editingEnd].distance}
                      min={2}
                      max={120}
                      step={0.5}
                      suffix=" m"
                      onChange={(value) => updatePose({ distance: value })}
                    />
                    <NumberField
                      label="Zoom"
                      testId="camera-zoom"
                      value={activeShot[editingEnd].zoom}
                      min={0.5}
                      max={4}
                      step={0.1}
                      suffix="×"
                      onChange={(value) => updatePose({ zoom: value })}
                    />
                    <NumberField
                      label="Field of view"
                      testId="camera-fov"
                      value={activeShot[editingEnd].fov}
                      min={20}
                      max={90}
                      step={1}
                      suffix="°"
                      onChange={(value) => updatePose({ fov: value })}
                    />
                    <p className="text-[10px] text-muted-foreground">
                      {CAMERA_RIG_PRESETS[activeShot.rig].description} Rig presets replace both
                      endpoints; edit the start and end poses independently afterwards.
                    </p>
                  </CardContent>
                </Card>
              ) : null}

              {sequence ? (
                <Card>
                  <CardHeader className="pb-2">
                    <CardTitle className="text-base">HUD preview</CardTitle>
                    <CardDescription>
                      Preview overlays only; the Phase 7 compositor draws the final graphics.
                    </CardDescription>
                  </CardHeader>
                  <CardContent className="space-y-2">
                    {(["title", "leaderboard", "eliminations"] as const).map((key) => (
                      <label key={key} className="flex items-center justify-between text-sm">
                        <span className="capitalize">{key}</span>
                        <input
                          type="checkbox"
                          data-testid={`camera-overlay-toggle-${key}`}
                          checked={sequence.overlays[key]}
                          onChange={() => toggleOverlay(key)}
                          className="h-4 w-4 accent-[hsl(var(--primary))]"
                        />
                      </label>
                    ))}
                    <p className="pt-1 text-[10px] text-muted-foreground">
                      Vertical framing uses the 9:16 aspect only; the camera evaluation and shot
                      counts are identical in both presets.
                    </p>
                  </CardContent>
                </Card>
              ) : null}
            </div>
          </div>
        </>
      )}
    </div>
  );
}
