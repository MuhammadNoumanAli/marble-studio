import {
  createDefaultCameraSequence,
  evaluateCamera,
  trackCameraAnchors,
  type CameraFrame,
  type CameraFrameContext,
} from "@marble-studio/camera-system";
import type { RaceResult } from "@marble-studio/race-engine";
import {
  CameraSequenceV1Schema,
  RenderOverlayOptionsSchema,
  type CameraSequenceV1,
  type RenderOverlayOptions,
  type TrackConfigV1,
  type Vec3,
} from "@marble-studio/shared-types";
import { createTransforms } from "@marble-studio/simulation-core";
import {
  TrackPreviewScene,
  collectRendererDiagnostics,
  type RendererDiagnostics,
} from "@marble-studio/three-engine";
import { createFrameEncoder, type EncoderDiagnostics, type FrameEncoder } from "./encoder.js";
import { OverlayCompositor, type LiveBoard } from "./overlay.js";
import {
  ACK_TIMEOUT_MS,
  AckTracker,
  PROGRESS_INTERVAL_MS,
  WINDOW_BYTES,
  WINDOW_FRAMES,
  frameTick,
  windowAllows,
  type CaptureCodecName,
  type CaptureDescriptor,
  type ConfigureMessage,
} from "./protocol.js";
import { TraceWindowReader, TraceWindowError } from "./trace-window.js";

export type RenderStatus =
  | "connecting"
  | "initializing"
  | "ready"
  | "capturing"
  | "done"
  | "completed"
  | "cancelled"
  | "failed"
  | "closed";

export interface RenderPageState {
  status: RenderStatus;
  jobId: string | null;
  codec: CaptureCodecName | null;
  framesSent: number;
  framesAcked: number;
  expectedFrames: number;
  error: string | null;
  errorCode: string | null;
  diagnostics: {
    renderer: RendererDiagnostics | null;
    encoder: EncoderDiagnostics | null;
  } | null;
  startedAt: string | null;
  finishedAt: string | null;
}

declare global {
  interface Window {
    __marbleRender?: RenderPageState;
  }
}

class CancelledError extends Error {
  constructor(message = "The capture was cancelled") {
    super(message);
    this.name = "CancelledError";
  }
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function requireParam(params: URLSearchParams, name: string): string {
  const value = params.get(name);
  if (!value) {
    throw new Error(`The render page needs a "${name}" query parameter`);
  }
  return value;
}

function setStatusText(text: string): void {
  const element = document.getElementById("render-status");
  if (element) {
    element.textContent = text;
  }
}

const params = new URLSearchParams(window.location.search);
const state: RenderPageState = {
  status: "connecting",
  jobId: params.get("jobId"),
  codec: null,
  framesSent: 0,
  framesAcked: 0,
  expectedFrames: 0,
  error: null,
  errorCode: null,
  diagnostics: null,
  startedAt: null,
  finishedAt: null,
};
window.__marbleRender = state;

let socket: WebSocket | null = null;
let descriptor: (CaptureDescriptor & { maxFrameBytes: number }) | null = null;
let tracker: AckTracker | null = null;
let encoder: FrameEncoder | null = null;
let scene: TrackPreviewScene | null = null;
let overlay: OverlayCompositor | null = null;
let trace: TraceWindowReader | null = null;
let captureContext: CanvasRenderingContext2D | null = null;
let failed = false;
let cancelled = false;
let completed = false;
let watchdog: number | null = null;
let advisoryFrames = WINDOW_FRAMES;
let advisoryBytes = WINDOW_BYTES;
const waiters: Array<() => void> = [];

function notifyWaiters(): void {
  const pending = waiters.splice(0);
  for (const resolve of pending) {
    resolve();
  }
}

function send(message: Record<string, unknown>): void {
  if (socket && socket.readyState === WebSocket.OPEN) {
    socket.send(JSON.stringify(message));
  }
}

function fatal(error: unknown, code = "RENDER_PAGE_FAILED"): void {
  if (failed || cancelled || completed) {
    return;
  }
  failed = true;
  state.status = "failed";
  state.error = errorText(error);
  state.errorCode = code;
  state.finishedAt = new Date().toISOString();
  setStatusText(`Render failed: ${code} — ${state.error}`);
  console.error(`[render] ${code}: ${state.error}`);
  encoder?.abort();
  notifyWaiters();
  send({ type: "error", code, message: state.error, fatal: true });
  window.setTimeout(() => {
    try {
      socket?.close(1011, code.slice(0, 120));
    } catch {
      // Already closed.
    }
  }, 50);
}

function cancel(reason: string): void {
  if (cancelled || completed) {
    return;
  }
  cancelled = true;
  state.status = "cancelled";
  state.finishedAt = new Date().toISOString();
  setStatusText(`Render cancelled: ${reason}`);
  encoder?.abort();
  notifyWaiters();
  try {
    socket?.close(1000, "cancelled");
  } catch {
    // Already closed.
  }
}

function closeComplete(): void {
  if (completed) {
    return;
  }
  completed = true;
  state.status = "completed";
  state.finishedAt = new Date().toISOString();
  setStatusText("Render complete");
  try {
    socket?.close(1000, "complete");
  } catch {
    // Already closed.
  }
}

function startWatchdog(): void {
  if (watchdog !== null) {
    return;
  }
  watchdog = window.setInterval(() => {
    if (!tracker || failed || cancelled || completed) {
      return;
    }
    if (tracker.outstandingBytes > 0 && Date.now() - tracker.lastAckAt > ACK_TIMEOUT_MS) {
      fatal(
        new Error(
          `No acknowledgement for ${Date.now() - tracker.lastAckAt} ms with ${tracker.outstandingBytes} bytes outstanding`,
        ),
        "STREAM_STALLED",
      );
    }
  }, 1000);
}

function stopWatchdog(): void {
  if (watchdog !== null) {
    window.clearInterval(watchdog);
    watchdog = null;
  }
}

async function waitForWindow(payloadBytes: number): Promise<void> {
  while (!cancelled && !failed) {
    const current = tracker;
    if (!current) {
      throw new Error("The capture window was used before configure");
    }
    if (
      windowAllows({
        inFlight: current.inFlight,
        outstandingBytes: current.outstandingBytes,
        payloadBytes,
        bufferedBytes: socket?.bufferedAmount ?? 0,
        windowBytes: Math.min(WINDOW_BYTES, advisoryBytes),
      }) &&
      current.inFlight < Math.min(WINDOW_FRAMES, advisoryFrames)
    ) {
      return;
    }
    await new Promise<void>((resolve) => {
      let settled = false;
      const finish = (): void => {
        if (!settled) {
          settled = true;
          resolve();
        }
      };
      waiters.push(finish);
      window.setTimeout(finish, 100);
    });
  }
  throw new CancelledError();
}

function readyDiagnostics(): void {
  if (!scene || !encoder) {
    return;
  }
  const renderer = collectRendererDiagnostics(scene.renderer);
  state.diagnostics = { renderer, encoder: encoder.diagnostics };
  if (renderer.webglVersion < 2) {
    throw Object.assign(new Error("WebGL2 is required for the render page"), {
      code: "READY_WEBGL2",
    });
  }
  if (renderer.maxTextureSize < 2048) {
    throw Object.assign(
      new Error(`MAX_TEXTURE_SIZE is ${renderer.maxTextureSize}; at least 2048 is required`),
      { code: "READY_TEXTURE" },
    );
  }
  if (!captureContext) {
    throw Object.assign(new Error("The capture canvas has no 2D context"), {
      code: "READY_CANVAS",
    });
  }
}

interface CaptureContext {
  descriptor: CaptureDescriptor & { maxFrameBytes: number };
  trace: TraceWindowReader;
  scene: TrackPreviewScene;
  encoder: FrameEncoder;
  overlay: OverlayCompositor;
  captureContext: CanvasRenderingContext2D;
  canvas: HTMLCanvasElement;
  sequence: CameraSequenceV1;
  shotNames: Map<string, string>;
  anchors: ReturnType<typeof trackCameraAnchors>;
  slotSeedIndex: number[];
  marblesBySeed: Array<Vec3 | null>;
  marbleVectors: Vec3[];
  frameContext: CameraFrameContext;
  canvasWidth: number;
  canvasHeight: number;
}

function resolveOverlayOptions(
  raw: RenderOverlayOptions | undefined,
  sequence: CameraSequenceV1,
): RenderOverlayOptions {
  if (raw) {
    const parsed = RenderOverlayOptionsSchema.safeParse(raw);
    if (parsed.success) {
      return parsed.data;
    }
    throw Object.assign(
      new Error(
        `The overlay options are invalid: ${parsed.error.issues
          .map((issue) => issue.message)
          .join("; ")}`,
      ),
      { code: "OVERLAY_OPTIONS_INVALID" },
    );
  }
  return {
    title: sequence.overlays.title,
    leaderboard: sequence.overlays.leaderboard,
    eliminations: sequence.overlays.eliminations,
    labels: false,
    winner: false,
    intro: false,
    outro: false,
  };
}

async function begin(configure: ConfigureMessage): Promise<void> {
  if (descriptor) {
    fatal(new Error("The worker sent configure twice"), "PROTOCOL_INVALID");
    return;
  }
  if (configure.protocolVersion !== Number(params.get("protocolVersion") ?? 1)) {
    fatal(
      new Error(
        `Protocol version ${configure.protocolVersion} does not match the page query parameter`,
      ),
      "PROTOCOL_INVALID",
    );
    return;
  }
  descriptor = configure;
  state.status = "initializing";
  state.expectedFrames = configure.expectedFrames;
  state.startedAt = new Date().toISOString();
  setStatusText("Initializing render page…");

  if (configure.startFrame < 0 || configure.startFrame >= configure.expectedFrames) {
    fatal(
      new Error(
        `Start frame ${configure.startFrame} is outside 0..${configure.expectedFrames - 1}`,
      ),
      "START_FRAME_INVALID",
    );
    return;
  }

  const traceUrl = new URL(configure.traceUrl, configure.apiOrigin).toString();
  trace = await TraceWindowReader.open({
    traceUrl,
    token: configure.pageToken,
    expectedRunId: configure.runId,
    expectedSnapshotCount: configure.snapshotCount,
    expectedSnapshotIntervalTicks: configure.snapshotIntervalTicks,
    expectedParticipantCount: configure.participants.length,
  });
  if (cancelled) {
    throw new CancelledError();
  }

  const participantsBySeed = new Map(
    configure.participants.map((entry) => [entry.seedIndex, entry]),
  );
  for (const participant of trace.participants) {
    if (!participantsBySeed.has(participant.seedIndex)) {
      fatal(
        new Error(`The trace marble for seed ${participant.seedIndex} has no race participant`),
        "TRACE_PARTICIPANT_MISMATCH",
      );
      return;
    }
  }
  const colors = trace.participants.map(
    (participant) => participantsBySeed.get(participant.seedIndex)!.colorPrimary,
  );

  const trackDescriptor = configure.track as { config?: unknown } | null;
  const track = trackDescriptor?.config as TrackConfigV1 | undefined;
  if (!track || !Array.isArray(track.segments) || track.segments.length === 0) {
    fatal(new Error("The job descriptor has no usable track geometry"), "SCENE_INIT");
    return;
  }

  let sequence: CameraSequenceV1;
  if (configure.camera) {
    const parsed = CameraSequenceV1Schema.safeParse(configure.camera.config);
    if (!parsed.success) {
      fatal(
        new Error(
          `The saved camera sequence is invalid: ${parsed.error.issues
            .map((issue) => issue.message)
            .join("; ")}`,
        ),
        "CAMERA_INVALID",
      );
      return;
    }
    sequence = parsed.data;
  } else {
    sequence = createDefaultCameraSequence("landscape");
  }

  const sceneCanvas = document.createElement("canvas");
  sceneCanvas.width = configure.width;
  sceneCanvas.height = configure.height;
  try {
    scene = new TrackPreviewScene({
      canvas: sceneCanvas,
      width: configure.width,
      height: configure.height,
      devicePixelRatio: 1,
      track,
      renderer: { antialias: true, preserveDrawingBuffer: false },
    });
  } catch (error) {
    fatal(error, "SCENE_INIT");
    return;
  }
  scene.setMarbles(colors);

  const canvas = document.createElement("canvas");
  canvas.width = configure.width;
  canvas.height = configure.height;
  captureContext = canvas.getContext("2d", { alpha: false });
  if (!captureContext) {
    fatal(new Error("The capture canvas has no 2D context"), "READY_CANVAS");
    return;
  }

  const result = configure.result as RaceResult;
  if (
    !result ||
    !Array.isArray(result.standings) ||
    !Number.isFinite(result.durationTicks) ||
    !Number.isFinite(result.raceStartTick)
  ) {
    fatal(new Error("The job descriptor has no usable race result"), "RESULT_INVALID");
    return;
  }
  overlay = new OverlayCompositor({
    projectName: configure.projectName,
    raceName: configure.raceName,
    result,
    participants: configure.participants,
    width: configure.width,
    height: configure.height,
    overlays: resolveOverlayOptions(configure.overlays, sequence),
    outroStartTick: configure.outroStartTick ?? null,
  });

  encoder = await createFrameEncoder({
    width: configure.width,
    height: configure.height,
    fps: configure.fps,
    bitrate: configure.bitrate,
  });
  if (cancelled) {
    throw new CancelledError();
  }
  state.codec = encoder.kind;

  const ready = readyDiagnosticsSafely();
  if (!ready) {
    return;
  }

  tracker = new AckTracker(configure.startFrame);
  startWatchdog();
  send({
    type: "ready",
    codec: encoder.kind,
    startFrame: configure.startFrame,
    diagnostics: {
      renderer: state.diagnostics?.renderer,
      encoder: encoder.diagnostics,
      trace: {
        snapshotCount: trace.snapshotCount,
        interval: trace.interval,
        marbles: trace.marbleCount,
        bytes: trace.totalBytes,
      },
    },
  });
  state.status = "ready";
  setStatusText(
    `Ready: ${encoder.kind}${encoder.diagnostics.codec ? ` ${encoder.diagnostics.codec}` : ""}`,
  );

  const slotSeedIndex = trace.participants.map((participant) => participant.seedIndex);
  const maxSeed = Math.max(...slotSeedIndex);
  const marbleVectors: Vec3[] = slotSeedIndex.map(() => ({ x: 0, y: 0, z: 0 }));
  const marblesBySeed: Array<Vec3 | null> = new Array(maxSeed + 1).fill(null);
  slotSeedIndex.forEach((seed, slot) => {
    marblesBySeed[seed] = marbleVectors[slot]!;
  });
  const anchors = trackCameraAnchors(track);

  const context: CaptureContext = {
    descriptor: configure,
    trace,
    scene,
    encoder,
    overlay,
    captureContext,
    canvas,
    sequence,
    shotNames: new Map(sequence.shots.map((shot) => [shot.id, shot.name])),
    anchors,
    slotSeedIndex,
    marblesBySeed,
    marbleVectors,
    frameContext: {
      field: anchors.field,
      start: anchors.start,
      finish: anchors.finish,
      marbles: marblesBySeed,
      leaderSeedIndex: null,
    },
    canvasWidth: configure.width,
    canvasHeight: configure.height,
  };

  state.status = "capturing";
  try {
    await captureFrames(context);
  } catch (error) {
    if (error instanceof CancelledError || cancelled) {
      return;
    }
    if (!failed) {
      fatal(error, errorCodeFor(error));
    }
  }
}

function errorCodeFor(error: unknown): string {
  if (error instanceof TraceWindowError) {
    return error.code;
  }
  const code = (error as { code?: unknown } | null)?.code;
  return typeof code === "string" ? code : "CAPTURE_FAILED";
}

function readyDiagnosticsSafely(): boolean {
  try {
    readyDiagnostics();
    return true;
  } catch (error) {
    fatal(error, errorCodeFor(error));
    return false;
  }
}

async function captureFrames(context: CaptureContext): Promise<void> {
  const { descriptor: job, trace: reader, scene: preview, encoder: codec } = context;
  const { startFrame, expectedFrames, fps, segmentFrames, maxFrameBytes } = job;
  const transforms = createTransforms(reader.marbleCount);
  const totalFrames = expectedFrames - startFrame;
  let lastPayloadBytes = Math.max(256 * 1024, Math.ceil(job.bitrate / 8 / fps) * 2);
  let sentBytes = 0;
  let lastProgressAt = performance.now();
  let lastCaptureMs = 0;
  const board: LiveBoard = {
    entries: [],
    hidden: new Set<number>(),
    leaderSeedIndex: null,
    settled: false,
    heat: null,
  };
  let cameraFrame: CameraFrame | null = null;

  for (let index = startFrame; index < expectedFrames; index += 1) {
    if (cancelled || failed) {
      throw new CancelledError();
    }
    await waitForWindow(Math.min(maxFrameBytes, Math.ceil(lastPayloadBytes * 1.2)));
    if (cancelled || failed) {
      throw new CancelledError();
    }

    const captureStart = performance.now();
    const tick = frameTick(index, fps);
    const timeSeconds = tick / 60;
    await reader.transformsAtTick(tick, transforms);

    const live = context.overlay.evaluate(tick, transforms, context.slotSeedIndex);
    board.entries = live.entries;
    board.hidden = live.hidden;
    board.leaderSeedIndex = live.leaderSeedIndex;
    board.settled = live.settled;
    board.heat = live.heat;

    for (let slot = 0; slot < context.slotSeedIndex.length; slot += 1) {
      const vector = context.marbleVectors[slot]!;
      vector.x = transforms[slot * 7]!;
      vector.y = transforms[slot * 7 + 1]!;
      vector.z = transforms[slot * 7 + 2]!;
    }
    context.frameContext.leaderSeedIndex = live.leaderSeedIndex;
    cameraFrame = evaluateCamera(context.sequence, timeSeconds, context.frameContext);
    if (cameraFrame) {
      preview.setCameraPose(cameraFrame.position, cameraFrame.target, cameraFrame.fov);
    }
    preview.setTime(timeSeconds);
    preview.updateMarbles(transforms, live.hidden);
    preview.render();

    const ctx = context.captureContext;
    ctx.clearRect(0, 0, context.canvasWidth, context.canvasHeight);
    ctx.drawImage(preview.renderer.domElement, 0, 0, context.canvasWidth, context.canvasHeight);
    context.overlay.draw(
      ctx,
      tick,
      board,
      cameraFrame ? (context.shotNames.get(cameraFrame.shotId) ?? null) : null,
      {
        cameraFrame,
        marblesBySeed: context.marblesBySeed,
        aspect: context.canvasWidth < context.canvasHeight ? "vertical" : "landscape",
      },
    );

    const payload = await codec.encode(context.canvas, index, index % segmentFrames === 0);
    lastCaptureMs = performance.now() - captureStart;
    if (payload.byteLength === 0) {
      throw new Error(`Frame ${index} encoded to an empty payload`);
    }
    if (payload.byteLength > maxFrameBytes) {
      throw Object.assign(
        new Error(`Frame ${index} is ${payload.byteLength} bytes; the limit is ${maxFrameBytes}`),
        { code: "FRAME_TOO_LARGE" },
      );
    }

    await waitForWindow(payload.byteLength);
    if (cancelled || failed) {
      throw new CancelledError();
    }
    const message = new Uint8Array(4 + payload.byteLength);
    new DataView(message.buffer).setUint32(0, index, true);
    message.set(payload, 4);
    try {
      socket!.send(message);
    } catch (error) {
      throw new Error(`The frame socket rejected frame ${index}: ${errorText(error)}`);
    }
    tracker!.recordSent(index, payload.byteLength);
    sentBytes += payload.byteLength;
    lastPayloadBytes = payload.byteLength;
    state.framesSent = index - startFrame + 1;
    state.framesAcked = Math.max(0, tracker!.highestAcked - startFrame + 1);

    const now = performance.now();
    if (now - lastProgressAt >= PROGRESS_INTERVAL_MS) {
      lastProgressAt = now;
      send({
        type: "progress",
        frameIndex: index,
        encodedBytes: sentBytes,
        captureMs: Math.round(lastCaptureMs * 100) / 100,
        sentFrames: state.framesSent,
        totalFrames,
      });
      setStatusText(
        `Capturing ${state.framesSent}/${totalFrames} frames (${codec.kind}) — ${lastCaptureMs.toFixed(1)} ms last frame`,
      );
    }
  }

  await codec.finish();
  if (cancelled || failed) {
    throw new CancelledError();
  }
  state.status = "done";
  setStatusText(`Capture complete: ${totalFrames} frames; waiting for the worker to mux`);
  send({ type: "done", lastFrame: expectedFrames - 1, frames: totalFrames });
  // The worker sends shutdown after it has durably closed the final segment.
  window.setTimeout(() => {
    if (!completed && !failed && !cancelled) {
      closeComplete();
    }
  }, 30_000);
}

function handleAck(message: Record<string, unknown>): void {
  if (!tracker) {
    fatal(new Error("The worker acknowledged before configure"), "PROTOCOL_INVALID");
    return;
  }
  const error = tracker.applyAck(Number(message.highestFrame), Number(message.acceptedBytes));
  if (error) {
    fatal(new Error(error), "PROTOCOL_INVALID");
    return;
  }
  state.framesAcked = Math.max(0, tracker.highestAcked - (descriptor?.startFrame ?? 0) + 1);
  notifyWaiters();
}

function handleWindow(message: Record<string, unknown>): void {
  const frames = Number(message.availableFrames);
  const bytes = Number(message.availableBytes);
  if (Number.isFinite(frames) && frames >= 0) {
    advisoryFrames = Math.min(WINDOW_FRAMES, Math.max(0, Math.floor(frames)));
  }
  if (Number.isFinite(bytes) && bytes >= 0) {
    advisoryBytes = Math.min(WINDOW_BYTES, Math.floor(bytes));
  }
  notifyWaiters();
}

function handleMessage(raw: string): void {
  let message: Record<string, unknown>;
  try {
    message = JSON.parse(raw) as Record<string, unknown>;
  } catch {
    fatal(new Error("The worker sent invalid JSON"), "PROTOCOL_INVALID");
    return;
  }
  switch (message.type) {
    case "configure":
      void begin(message as unknown as ConfigureMessage).catch((error: unknown) => {
        if (!(error instanceof CancelledError) && !cancelled && !failed) {
          fatal(error, errorCodeFor(error));
        }
      });
      return;
    case "ack":
      handleAck(message);
      return;
    case "window":
      handleWindow(message);
      return;
    case "cancel":
      cancel(typeof message.reason === "string" ? message.reason : "Cancelled by the worker");
      return;
    case "shutdown":
      stopWatchdog();
      closeComplete();
      return;
    case "error":
      fatal(
        new Error(
          typeof message.message === "string" ? message.message : "The worker reported an error",
        ),
        typeof message.code === "string" ? message.code : "WORKER_ERROR",
      );
      return;
    default:
      // The worker never sends binary or unknown control messages today.
      return;
  }
}

function cleanup(): void {
  stopWatchdog();
  notifyWaiters();
  if (scene) {
    try {
      scene.dispose();
    } catch {
      // The WebGL context may already be lost.
    }
    scene = null;
  }
  if (encoder) {
    encoder.abort();
    encoder = null;
  }
  if (!completed && !failed && !cancelled && state.status !== "closed") {
    state.status = "closed";
    setStatusText("The render socket closed before the job completed");
    state.error = state.error ?? "The render socket closed";
    state.errorCode = state.errorCode ?? "SOCKET_CLOSED";
  }
}

try {
  const jobId = requireParam(params, "jobId");
  const token = requireParam(params, "token");
  const wsUrl = requireParam(params, "ws");
  const protocolVersion = Number(params.get("protocolVersion") ?? 1);
  state.jobId = jobId;
  setStatusText("Connecting to the render worker…");

  socket = new WebSocket(wsUrl);
  socket.binaryType = "arraybuffer";
  socket.onopen = () => {
    setStatusText("Handshaking with the render worker…");
    socket?.send(JSON.stringify({ type: "hello", jobId, token, protocolVersion }));
  };
  socket.onmessage = (event) => {
    if (typeof event.data !== "string") {
      fatal(new Error("The worker sent a binary frame, which has no meaning"), "PROTOCOL_INVALID");
      return;
    }
    handleMessage(event.data);
  };
  socket.onerror = () => {
    if (!completed && !failed && !cancelled) {
      state.error = state.error ?? "The render socket errored";
      state.errorCode = state.errorCode ?? "SOCKET_ERROR";
    }
  };
  socket.onclose = () => {
    cleanup();
  };
} catch (error) {
  fatal(error, "MISSING_CONTEXT");
}
