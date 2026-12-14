import { timingSafeEqual } from "node:crypto";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { WebSocket, WebSocketServer } from "ws";
import type { RenderOverlayOptions } from "@marble-studio/shared-types";
import type { EncoderSelection } from "../media/ffmpeg.js";
import { MediaError } from "../media/ffmpeg.js";
import type { SegmentRecord } from "../types.js";
import {
  createSinkFromScan,
  type CaptureCodec,
  type FrameSink,
  type ScanResult,
  type SinkOptions,
} from "./sinks.js";

export class CaptureCancelledError extends Error {
  constructor(message = "The render was cancelled") {
    super(message);
    this.name = "CaptureCancelledError";
  }
}

export interface CaptureJobDescriptor {
  jobId: string;
  runId: string;
  raceName: string;
  projectName: string;
  width: number;
  height: number;
  fps: number;
  expectedFrames: number;
  bitrate: number;
  segmentFrames: number;
  segmentSeconds: number;
  apiOrigin: string;
  tracePath: string;
  eventsPath: string;
  traceUrl: string;
  eventsUrl: string;
  pageToken: string;
  traceChecksum: string;
  traceBytes: number;
  snapshotCount: number;
  snapshotIntervalTicks: number;
  startFrame: number;
  preferredCodec: CaptureCodec | "auto";
  track: unknown;
  participants: unknown;
  camera: unknown;
  result: unknown;
  /** Phase 8 overlay switches; defaults on when omitted. */
  overlays?: RenderOverlayOptions;
  /** Tick where the outro card starts, aligned with the audio outro bed. */
  outroStartTick?: number;
}

export interface CaptureSessionOptions {
  descriptor: CaptureJobDescriptor;
  segmentsDir: string;
  ffmpegPath: string;
  ffprobePath: string;
  encoder: EncoderSelection | null;
  scan: ScanResult;
  protocolVersion: number;
  maxFrameBytes: number;
  log: (line: string) => void;
  onProgress: (frames: number) => void;
  onSegment: (record: SegmentRecord) => void;
  beforeSegment?: () => Promise<void>;
}

export interface CaptureResult {
  codec: CaptureCodec;
  records: SegmentRecord[];
  frames: number;
}

interface Deferred<T> {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (error: Error) => void;
}

function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  // The runner attaches its own handlers; keep Node from reporting an
  // unhandled rejection between construction and the first await.
  promise.catch(() => undefined);
  return { promise, resolve, reject };
}

function withTimeout<T>(
  promise: Promise<T>,
  timeoutMs: number,
  code: string,
  message: string,
): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<T>((_, reject) => {
    timer = setTimeout(() => reject(new MediaError(code, message)), timeoutMs);
  });
  return Promise.race([promise, timeout]).finally(() => {
    if (timer) {
      clearTimeout(timer);
    }
  });
}

function tokensEqual(left: string, right: string): boolean {
  const a = Buffer.from(left);
  const b = Buffer.from(right);
  return a.length === b.length && timingSafeEqual(a, b);
}

interface ReadyInfo {
  codec: CaptureCodec;
  startFrame: number;
  diagnostics?: Record<string, unknown>;
}

interface DoneInfo {
  lastFrame: number;
  frames: number;
}

export class CaptureSession {
  readonly ready = deferred<ReadyInfo>();
  readonly done = deferred<DoneInfo>();
  private readonly closed = deferred<void>();
  private socket: WebSocket | null = null;
  private sink: FrameSink | null = null;
  private chain: Promise<void> = Promise.resolve();
  private acceptedBytes = 0;
  private lastAckAt = 0;
  private framesSinceAck = 0;
  private cancelled = false;
  private completed = false;
  private failed = false;
  private progressFrames = 0;

  constructor(
    private readonly options: CaptureSessionOptions,
    private readonly sendConfigure: (socket: WebSocket) => void,
  ) {}

  waitForReady(timeoutMs = 90_000): Promise<ReadyInfo> {
    return withTimeout(
      this.ready.promise,
      timeoutMs,
      "PAGE_READY_TIMEOUT",
      "The render page did not report ready",
    );
  }

  waitForDone(timeoutMs: number): Promise<DoneInfo> {
    return withTimeout(
      this.done.promise,
      timeoutMs,
      "RENDER_TIMEOUT",
      "The render page did not finish within the job budget",
    );
  }

  waitForClose(timeoutMs = 10_000): Promise<void> {
    return withTimeout(
      this.closed.promise,
      timeoutMs,
      "PAGE_CLOSE_TIMEOUT",
      "The page did not close",
    ).catch(() => undefined);
  }

  get framesAccepted(): number {
    return this.progressFrames;
  }

  get currentSink(): FrameSink | null {
    return this.sink;
  }

  attach(socket: WebSocket): void {
    this.socket = socket;
    socket.on("message", (data, isBinary) => {
      if (isBinary) {
        const buffer = Buffer.isBuffer(data) ? data : Buffer.from(data as ArrayBuffer);
        this.chain = this.chain
          .then(() => this.onFrame(buffer))
          .catch((error: unknown) => this.fail(error));
        return;
      }
      this.onControl(data.toString());
    });
    socket.on("close", () => {
      this.closed.resolve();
      if (!this.completed && !this.cancelled) {
        this.fail(
          new MediaError(
            "PAGE_DISCONNECTED",
            "The render page closed its WebSocket before reporting done",
          ),
        );
      }
    });
    socket.on("error", (error) => {
      this.options.log(`Render page socket error: ${error.message}`);
    });
    this.sendConfigure(socket);
  }

  cancel(reason: string): void {
    if (this.cancelled || this.completed) {
      return;
    }
    this.cancelled = true;
    this.options.log(`Capture cancel requested: ${reason}`);
    try {
      this.socket?.send(JSON.stringify({ type: "cancel", reason, deadlineMs: 5000 }));
    } catch {
      // The socket may already be closing.
    }
    this.done.reject(new CaptureCancelledError(reason));
    void (async () => {
      await this.sink?.abort().catch(() => undefined);
      this.socket?.close(1000, "cancelled");
    })();
  }

  /**
   * Requests a safe stop at the next segment boundary (disk pressure). The
   * open segment is closed and kept; no new segment is started.
   */
  stopAtBoundary(code: string, message: string): void {
    if (this.cancelled || this.completed) {
      return;
    }
    this.options.log(`Capture stopping at next segment boundary [${code}]: ${message}`);
    this.sink?.stopAtBoundary(new MediaError(code, message));
  }

  async shutdown(): Promise<void> {
    this.completed = true;
    try {
      this.socket?.send(JSON.stringify({ type: "shutdown" }));
    } catch {
      // Already closed.
    }
    await this.waitForClose(3000);
    this.socket?.close(1000, "complete");
  }

  private onControl(raw: string): void {
    let message: Record<string, unknown>;
    try {
      message = JSON.parse(raw) as Record<string, unknown>;
    } catch {
      this.fail(new MediaError("PROTOCOL_INVALID", "The render page sent invalid JSON"));
      return;
    }
    const type = message.type;
    if (type === "ready") {
      void this.onReady(message);
      return;
    }
    if (type === "progress") {
      this.options.onProgress(this.progressFrames);
      return;
    }
    if (type === "error") {
      const code = typeof message.code === "string" ? message.code : "PAGE_ERROR";
      const detail = typeof message.message === "string" ? message.message : "Render page error";
      const fatal = message.fatal !== false;
      this.options.log(`Page error ${code}: ${detail}`);
      if (fatal) {
        this.fail(new MediaError(code, detail));
      }
      return;
    }
    if (type === "done") {
      void this.onDone(message);
      return;
    }
    this.options.log(`Ignoring unknown page message type ${String(type)}`);
  }

  private async onReady(message: Record<string, unknown>): Promise<void> {
    if (this.sink || this.cancelled) {
      return;
    }
    const codec = message.codec;
    if (codec !== "h264" && codec !== "jpeg") {
      this.fail(new MediaError("PAGE_CODEC", "The page did not report a supported codec"));
      return;
    }
    const startFrame = Number(message.startFrame);
    if (!Number.isInteger(startFrame) || startFrame < 0) {
      this.fail(new MediaError("PAGE_START_FRAME", "The page reported an invalid start frame"));
      return;
    }
    const descriptor = this.options.descriptor;
    if (startFrame !== descriptor.startFrame) {
      this.fail(
        new MediaError(
          "PAGE_START_FRAME",
          `The page starts at frame ${startFrame}; the worker expects ${descriptor.startFrame}`,
        ),
      );
      return;
    }
    if (descriptor.preferredCodec !== "auto" && codec !== descriptor.preferredCodec) {
      this.fail(
        new MediaError(
          "CODEC_MISMATCH",
          `The page reports ${codec} but the resumed segments require ${descriptor.preferredCodec}`,
        ),
      );
      return;
    }
    const sinkOptions: SinkOptions = {
      dir: this.options.segmentsDir,
      width: descriptor.width,
      height: descriptor.height,
      fps: descriptor.fps,
      bitrate: descriptor.bitrate,
      expectedFrames: descriptor.expectedFrames,
      segmentFrames: descriptor.segmentFrames,
      segmentSeconds: descriptor.segmentSeconds,
      ffmpegPath: this.options.ffmpegPath,
      ffprobePath: this.options.ffprobePath,
      encoder: this.options.encoder,
      log: this.options.log,
      onSegment: this.options.onSegment,
      ...(this.options.beforeSegment ? { beforeSegment: this.options.beforeSegment } : {}),
    };
    try {
      this.sink = createSinkFromScan(sinkOptions, this.options.scan, codec);
      if (!this.sink) {
        this.fail(
          new MediaError(
            "CAPTURE_COMPLETE",
            "All frames are already recorded; the worker should mux without a page",
          ),
        );
        return;
      }
    } catch (error) {
      this.fail(error);
      return;
    }
    this.progressFrames = this.sink.nextFrame;
    if (typeof message.diagnostics === "object" && message.diagnostics) {
      this.options.log(`Page ready: ${JSON.stringify(message.diagnostics)}`);
    }
    this.options.log(`Page ready with ${codec} at frame ${startFrame}`);
    this.ready.resolve({
      codec,
      startFrame,
      diagnostics: message.diagnostics as Record<string, unknown> | undefined,
    });
    this.sendAck(true);
  }

  private async onFrame(buffer: Buffer): Promise<void> {
    if (this.cancelled) {
      return;
    }
    if (!this.sink) {
      throw new MediaError("PAGE_FRAME_EARLY", "The page sent a frame before it was ready");
    }
    if (buffer.byteLength < 5) {
      throw new MediaError("FRAME_FORMAT", "Binary frame is shorter than its index header");
    }
    if (buffer.byteLength - 4 > this.options.maxFrameBytes) {
      throw new MediaError(
        "FRAME_TOO_LARGE",
        `Frame payload is ${buffer.byteLength - 4} bytes; the limit is ${this.options.maxFrameBytes}`,
      );
    }
    const frameIndex = buffer.readUInt32LE(0);
    const payload = buffer.subarray(4);
    if (frameIndex >= this.options.descriptor.expectedFrames) {
      throw new MediaError(
        "FRAME_INDEX",
        `Frame ${frameIndex} is outside the expected range of ${this.options.descriptor.expectedFrames}`,
      );
    }
    if (frameIndex !== this.sink.nextFrame) {
      throw new MediaError(
        "FRAME_ORDER",
        `Expected frame ${this.sink.nextFrame} but received ${frameIndex}`,
      );
    }
    await this.sink.write(frameIndex, payload);
    this.acceptedBytes += payload.byteLength;
    this.progressFrames = this.sink.nextFrame;
    this.framesSinceAck += 1;
    this.options.onProgress(this.progressFrames);
    if (this.framesSinceAck >= 4 || Date.now() - this.lastAckAt >= 250) {
      this.sendAck();
    }
  }

  private async onDone(message: Record<string, unknown>): Promise<void> {
    if (this.cancelled) {
      return;
    }
    try {
      await this.chain;
      if (!this.sink) {
        throw new MediaError("PAGE_DONE_EARLY", "The page finished before it was ready");
      }
      await this.sink.finish();
      const lastFrame = Number(message.lastFrame);
      const frames = Number(message.frames);
      const expectedThisSession =
        this.options.descriptor.expectedFrames - this.options.descriptor.startFrame;
      if (frames !== expectedThisSession) {
        throw new MediaError(
          "FRAME_COUNT",
          `The page encoded ${frames} frames; expected ${expectedThisSession} for this session`,
        );
      }
      if (lastFrame !== this.options.descriptor.expectedFrames - 1) {
        throw new MediaError(
          "FRAME_COUNT",
          `The page's last frame is ${lastFrame}; expected ${this.options.descriptor.expectedFrames - 1}`,
        );
      }
      if (this.sink.nextFrame !== this.options.descriptor.expectedFrames) {
        throw new MediaError(
          "FRAME_COUNT",
          `The worker accepted ${this.sink.nextFrame} frames; expected ${this.options.descriptor.expectedFrames}`,
        );
      }
      this.sendAck(true);
      this.completed = true;
      this.options.log(`Capture complete: ${this.sink.nextFrame} frames via ${this.sink.codec}`);
      this.done.resolve({
        lastFrame,
        frames,
      });
      await this.shutdown();
    } catch (error) {
      this.fail(error);
    }
  }

  private sendAck(force = false): void {
    if (!this.socket || this.socket.readyState !== WebSocket.OPEN) {
      return;
    }
    if (!force && this.framesSinceAck === 0) {
      return;
    }
    this.framesSinceAck = 0;
    this.lastAckAt = Date.now();
    this.socket.send(
      JSON.stringify({
        type: "ack",
        highestFrame: this.progressFrames - 1,
        acceptedBytes: this.acceptedBytes,
      }),
    );
  }

  private fail(error: unknown): void {
    if (this.cancelled || this.completed || this.failed) {
      return;
    }
    this.failed = true;
    const mediaError =
      error instanceof MediaError
        ? error
        : new MediaError("CAPTURE_FAILED", error instanceof Error ? error.message : String(error));
    if (!(error instanceof MediaError) && error instanceof Error) {
      this.options.log(`Capture failure: ${error.stack ?? error.message}`);
    }
    this.done.reject(mediaError);
    void this.sink?.abort().catch(() => undefined);
    this.socket?.close(1011, mediaError.code.slice(0, 120));
  }
}

export interface ServerHealth {
  workerId: string;
  busy: boolean;
  jobId: string | null;
  ffmpeg: string;
  ffprobe: string;
  encoder: string | null;
  startedAt: string;
}

export class RenderCaptureServer {
  private readonly http: Server;
  private readonly wss: WebSocketServer;
  private session: CaptureSession | null = null;
  private sessionJobId: string | null = null;

  constructor(
    private readonly options: {
      port: number;
      maxFrameBytes: number;
      protocolVersion: number;
      health: () => ServerHealth;
      log: (line: string) => void;
    },
  ) {
    this.http = createServer((request, response) => {
      this.handleHttp(request, response);
    });
    this.wss = new WebSocketServer({
      server: this.http,
      path: "/render",
      maxPayload: options.maxFrameBytes + 4,
      perMessageDeflate: false,
    });
    this.wss.on("connection", (socket) => this.onConnection(socket));
    this.wss.on("error", (error) => options.log(`WebSocket server error: ${error.message}`));
  }

  get jobId(): string | null {
    return this.sessionJobId;
  }

  async start(): Promise<void> {
    await new Promise<void>((resolve, reject) => {
      this.http.once("error", reject);
      this.http.listen(this.options.port, "127.0.0.1", () => {
        this.http.off("error", reject);
        resolve();
      });
    });
    this.options.log(`Capture server listening on ws://127.0.0.1:${this.options.port}/render`);
  }

  prepareSession(options: CaptureSessionOptions): CaptureSession {
    if (this.session) {
      throw new Error(`A capture session for job ${this.sessionJobId} is already active`);
    }
    const session = new CaptureSession(options, (socket) => {
      socket.send(
        JSON.stringify({
          type: "configure",
          protocolVersion: this.options.protocolVersion,
          maxFrameBytes: this.options.maxFrameBytes,
          ...options.descriptor,
        }),
      );
    });
    this.session = session;
    this.sessionJobId = options.descriptor.jobId;
    this.currentToken = options.descriptor.pageToken;
    return session;
  }

  releaseSession(): void {
    this.session = null;
    this.sessionJobId = null;
  }

  async stop(): Promise<void> {
    if (this.stopped) {
      return;
    }
    this.stopped = true;
    if (this.session) {
      this.session.cancel("Worker shutting down");
      this.session = null;
    }
    await new Promise<void>((resolve) => {
      this.wss.close(() => resolve());
    });
    await new Promise<void>((resolve) => {
      this.http.close(() => resolve());
    });
  }

  private handleHttp(request: IncomingMessage, response: ServerResponse): void {
    const url = request.url ?? "/";
    if (url === "/health" || url === "/") {
      response.writeHead(200, { "content-type": "application/json", "cache-control": "no-store" });
      response.end(JSON.stringify(this.options.health()));
      return;
    }
    response.writeHead(404, { "content-type": "application/json" });
    response.end(JSON.stringify({ message: "Not found" }));
  }

  private onConnection(socket: WebSocket): void {
    const timer = setTimeout(() => {
      socket.close(1008, "hello timeout");
    }, 15_000);
    let hello = false;
    socket.on("message", (data, isBinary) => {
      if (hello || isBinary) {
        return;
      }
      let message: Record<string, unknown>;
      try {
        message = JSON.parse(data.toString()) as Record<string, unknown>;
      } catch {
        socket.close(1008, "invalid hello");
        return;
      }
      if (message.type !== "hello") {
        return;
      }
      hello = true;
      if (!this.session || this.sessionJobId !== String(message.jobId)) {
        socket.close(1008, "no matching job");
        return;
      }
      const protocol = Number(message.protocolVersion);
      if (protocol !== this.options.protocolVersion) {
        socket.close(1008, "protocol mismatch");
        return;
      }
      const token = typeof message.token === "string" ? message.token : "";
      if (!tokensEqual(token, this.sessionToken())) {
        socket.close(1008, "invalid token");
        return;
      }
      clearTimeout(timer);
      // The hello listener is replaced by the session's own control listener.
      socket.removeAllListeners("message");
      this.session.attach(socket);
    });
    socket.on("close", () => clearTimeout(timer));
  }

  private sessionToken(): string {
    return this.currentToken;
  }

  private currentToken = "";
  private stopped = false;
}
