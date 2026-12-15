import {
  createDefaultCameraSequence,
  evaluateCamera,
  trackCameraAnchors,
} from "@marble-studio/camera-system";
import {
  CameraSequenceV1Schema,
  THUMBNAIL_HEIGHT,
  THUMBNAIL_WIDTH,
  type CameraSequenceV1,
  type TrackConfigV1,
  type Vec3,
} from "@marble-studio/shared-types";
import { createTransforms } from "@marble-studio/simulation-core";
import { TrackPreviewScene } from "@marble-studio/three-engine";
import { API_ORIGIN, ApiError, api } from "@/lib/api";
import type { RaceRunSummary } from "@/lib/types";
import { TraceWindowReader } from "@/render/trace-window";
import { hiddenForTick } from "../race/replay-sampling";
import { parseTrackConfig } from "../track/track-model";

export interface TraceStillOptions {
  projectId: string;
  raceId: string;
  runId: string;
  tick: number;
}

export interface TraceStillResult {
  blob: Blob;
  mimeType: "image/jpeg";
  width: number;
  height: number;
  tick: number;
  runId: string;
}

/** A sensible still tick: halfway through the racing window after the countdown. */
export function defaultStillTick(run: RaceRunSummary): number {
  const result = run.result;
  if (!result) {
    return 0;
  }
  const start = result.raceStartTick ?? 0;
  const span = Math.max(1, result.durationTicks - start);
  return Math.max(0, Math.min(result.durationTicks, Math.round(start + span * 0.55)));
}

function leaderSeedAt(run: RaceRunSummary, tick: number): number | null {
  const result = run.result;
  if (!result) {
    return null;
  }
  const active = result.standings.filter(
    (standing) => standing.eliminatedTick === null || tick < standing.eliminatedTick,
  );
  if (active.length === 0) {
    return null;
  }
  const finished = active
    .filter((standing) => standing.finishedTick !== null && tick >= standing.finishedTick)
    .sort((left, right) => (left.finishOrder ?? 9999) - (right.finishOrder ?? 9999));
  return (finished[0] ?? active[0])!.seedIndex;
}

async function resolveCamera(raceId: string): Promise<CameraSequenceV1> {
  try {
    const record = await api.cameras.get(raceId);
    const parsed = CameraSequenceV1Schema.safeParse(JSON.parse(record.configJson));
    if (parsed.success) {
      return parsed.data;
    }
  } catch (error) {
    if (!(error instanceof ApiError) || error.status !== 404) {
      throw error;
    }
  }
  return createDefaultCameraSequence("landscape");
}

/**
 * Renders one snapshot of a completed run through the shared track preview and
 * camera timeline. Only the trace window around `tick` is fetched over Range.
 */
export async function captureTraceStill(options: TraceStillOptions): Promise<TraceStillResult> {
  const { projectId, raceId, runId, tick } = options;
  const [race, participants, run, sequence] = await Promise.all([
    api.races.get(raceId),
    api.races.participants.list(raceId),
    api.runs.get(runId),
    resolveCamera(raceId),
  ]);
  if (!run.result) {
    throw new Error("The selected run has no stored race result");
  }
  if (!race.track) {
    throw new Error("The race has no saved track, so a still cannot be rendered");
  }
  if (race.projectId !== projectId) {
    throw new Error("The race does not belong to this project");
  }
  const trackRecord = await api.tracks.get(race.track.id);
  const track: TrackConfigV1 = parseTrackConfig(trackRecord.configJson);

  const result = run.result;
  const snapshotCount = result.trace.snapshotCount;
  if (!snapshotCount || snapshotCount <= 0) {
    throw new Error("The run trace has no snapshots");
  }
  const snapshotIntervalTicks = Math.max(1, Math.round(result.durationTicks / snapshotCount));
  const clampedTick = Math.max(0, Math.min(result.durationTicks, Math.round(tick)));

  const reader = await TraceWindowReader.open({
    traceUrl: `${API_ORIGIN}/api/runs/${run.id}/trace`,
    token: "",
    expectedRunId: `trace_${run.configHash.slice(0, 32)}`,
    expectedSnapshotCount: snapshotCount,
    expectedSnapshotIntervalTicks: snapshotIntervalTicks,
    expectedParticipantCount: participants.length,
  });

  const participantBySeed = new Map(participants.map((entry) => [entry.seedIndex, entry]));
  const colors = reader.participants.map(
    (participant) =>
      participantBySeed.get(participant.seedIndex)?.colorPrimary ??
      result.standings.find((standing) => standing.seedIndex === participant.seedIndex)
        ?.colorPrimary ??
      "#3b82f6",
  );
  const transforms = createTransforms(reader.marbleCount);
  await reader.transformsAtTick(clampedTick, transforms);

  const maxSeed = Math.max(...reader.participants.map((participant) => participant.seedIndex));
  const marblesBySeed: Array<Vec3 | null> = new Array(maxSeed + 1).fill(null);
  reader.participants.forEach((participant, slot) => {
    marblesBySeed[participant.seedIndex] = {
      x: transforms[slot * 7] ?? 0,
      y: transforms[slot * 7 + 1] ?? 0,
      z: transforms[slot * 7 + 2] ?? 0,
    };
  });
  const anchors = trackCameraAnchors(track);
  const timeSeconds = clampedTick / 60;
  const cameraFrame = evaluateCamera(sequence, timeSeconds, {
    field: anchors.field,
    start: anchors.start,
    finish: anchors.finish,
    marbles: marblesBySeed,
    leaderSeedIndex: leaderSeedAt(run, clampedTick),
  });

  const sceneCanvas = document.createElement("canvas");
  sceneCanvas.width = THUMBNAIL_WIDTH;
  sceneCanvas.height = THUMBNAIL_HEIGHT;
  const scene = new TrackPreviewScene({
    canvas: sceneCanvas,
    width: THUMBNAIL_WIDTH,
    height: THUMBNAIL_HEIGHT,
    devicePixelRatio: 1,
    track,
    renderer: { antialias: true, preserveDrawingBuffer: true },
  });
  try {
    scene.setMarbles(colors);
    if (cameraFrame) {
      scene.setCameraPose(cameraFrame.position, cameraFrame.target, cameraFrame.fov);
    }
    scene.setTime(timeSeconds);
    scene.updateMarbles(transforms, hiddenForTick(result, result.series?.heats ?? [], clampedTick));
    scene.render();

    const output = document.createElement("canvas");
    output.width = THUMBNAIL_WIDTH;
    output.height = THUMBNAIL_HEIGHT;
    const ctx = output.getContext("2d", { alpha: false });
    if (!ctx) {
      throw new Error("The browser could not create a 2D canvas context");
    }
    ctx.fillStyle = "#070b18";
    ctx.fillRect(0, 0, output.width, output.height);
    ctx.drawImage(scene.renderer.domElement, 0, 0, output.width, output.height);

    const blob = await new Promise<Blob>((resolve, reject) => {
      output.toBlob(
        (value) => {
          if (value) {
            resolve(value);
          } else {
            reject(new Error("The trace still could not be encoded"));
          }
        },
        "image/jpeg",
        0.92,
      );
    });
    return {
      blob,
      mimeType: "image/jpeg",
      width: THUMBNAIL_WIDTH,
      height: THUMBNAIL_HEIGHT,
      tick: clampedTick,
      runId: run.id,
    };
  } finally {
    scene.dispose();
  }
}
