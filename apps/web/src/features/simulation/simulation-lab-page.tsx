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
} from "@marble-studio/ui";
import {
  Cpu,
  Gauge,
  Layers,
  Orbit,
  Pause,
  Play,
  RotateCcw,
  SkipForward,
  TriangleAlert,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { OFFERED_PRESETS, type QualityPresetName } from "@marble-studio/three-engine";
import { SimulationSession, type SimulationTelemetry } from "@/engine/simulation-session";

const SEED = "5eed0000c0ffee01";
const MARBLE_COUNTS = [10, 20, 50, 100] as const;

function formatMs(value: number): string {
  return Number.isFinite(value) ? `${value.toFixed(2)} ms` : "—";
}

function Stat({ label, value, testId }: { label: string; value: string; testId?: string }) {
  return (
    <div className="rounded-lg border border-border/70 bg-background/40 px-4 py-3">
      <p className="text-[11px] uppercase tracking-wide text-muted-foreground">{label}</p>
      <p data-testid={testId} className="mt-1 truncate font-mono text-sm font-medium">
        {value}
      </p>
    </div>
  );
}

function classificationVariant(
  rendererClass: SimulationTelemetry["classification"]["rendererClass"],
): "success" | "destructive" | "secondary" {
  if (rendererClass === "hardware-verified") {
    return "success";
  }
  if (rendererClass === "software") {
    return "destructive";
  }
  return "secondary";
}

export function SimulationLabPage() {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const sessionRef = useRef<SimulationSession | null>(null);
  const [marbleCount, setMarbleCount] = useState<number>(10);
  const [preset, setPreset] = useState<QualityPresetName>("low");
  const [telemetry, setTelemetry] = useState<SimulationTelemetry | null>(null);
  const [status, setStatus] = useState<"loading" | "ready" | "error">("loading");
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) {
      return;
    }

    let cancelled = false;
    let unsubscribe: (() => void) | undefined;
    setStatus("loading");
    setError(null);

    SimulationSession.create({ canvas, marbleCount, preset, seed: SEED })
      .then((session) => {
        if (cancelled) {
          session.dispose();
          return;
        }
        sessionRef.current = session;
        unsubscribe = session.subscribe(setTelemetry);
        setStatus("ready");
        session.start();
      })
      .catch((reason: unknown) => {
        if (cancelled) {
          return;
        }
        setError(reason instanceof Error ? reason.message : "The simulation could not start");
        setStatus("error");
      });

    return () => {
      cancelled = true;
      unsubscribe?.();
      sessionRef.current?.dispose();
      sessionRef.current = null;
    };
  }, [marbleCount, preset]);

  const running = telemetry?.state === "running";
  const ready = status === "ready";
  const software = telemetry?.classification.rendererClass === "software";

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <div className="flex flex-wrap items-center gap-3">
            <h1 className="text-2xl font-semibold tracking-tight">Simulation Lab</h1>
            <Badge variant="default">Phase 2</Badge>
          </div>
          <p className="mt-1 max-w-2xl text-sm text-muted-foreground">
            Fixed 60 Hz Rapier physics with interpolated Three.js rendering. The camera is fixed in
            this phase; rigs arrive in Phase 6.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <Badge data-testid="sim-state" variant={running ? "success" : "secondary"}>
            {running ? "Running" : "Paused"}
          </Badge>
          <Badge variant="outline">Seed {SEED}</Badge>
        </div>
      </div>

      {error ? <InlineError>{error}</InlineError> : null}

      <Card className="overflow-hidden">
        <div className="relative bg-[#060a14]">
          <canvas
            key={`${marbleCount}-${preset}`}
            ref={canvasRef}
            className="block h-auto w-full"
            aria-label="Marble simulation viewport"
          />
          {status === "loading" ? (
            <div className="absolute inset-0 grid place-items-center bg-background/70 text-sm text-muted-foreground">
              Initializing Rapier and WebGL…
            </div>
          ) : null}
          {status === "error" ? (
            <div className="absolute inset-0 grid place-items-center bg-background/80 px-6 text-center text-sm text-muted-foreground">
              The viewport could not start. The error is shown above; no placeholder scene is drawn.
            </div>
          ) : null}
        </div>
        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border p-4">
          <div className="flex flex-wrap gap-2">
            <Button
              variant="outline"
              onClick={() => (running ? sessionRef.current?.pause() : sessionRef.current?.start())}
              disabled={!ready}
            >
              {running ? (
                <Pause className="h-4 w-4" aria-hidden="true" />
              ) : (
                <Play className="h-4 w-4" aria-hidden="true" />
              )}
              {running ? "Pause" : "Resume"}
            </Button>
            <Button
              variant="outline"
              onClick={() => sessionRef.current?.stepOnce()}
              disabled={!ready || running}
            >
              <SkipForward className="h-4 w-4" aria-hidden="true" />
              Step
            </Button>
            <Button variant="outline" onClick={() => sessionRef.current?.reset()} disabled={!ready}>
              <RotateCcw className="h-4 w-4" aria-hidden="true" />
              Reset
            </Button>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-xs uppercase tracking-wide text-muted-foreground">Marbles</span>
            {MARBLE_COUNTS.map((count) => (
              <Button
                key={count}
                size="sm"
                variant={count === marbleCount ? "default" : "outline"}
                aria-pressed={count === marbleCount}
                onClick={() => setMarbleCount(count)}
              >
                {count}
              </Button>
            ))}
            <span className="ml-2 text-xs uppercase tracking-wide text-muted-foreground">
              Preset
            </span>
            {OFFERED_PRESETS.map((item) => (
              <Button
                key={item.name}
                size="sm"
                variant={item.name === preset ? "default" : "outline"}
                aria-pressed={item.name === preset}
                onClick={() => setPreset(item.name)}
              >
                {item.label}
              </Button>
            ))}
          </div>
        </div>
      </Card>

      {software ? (
        <div className="flex items-start gap-3 rounded-xl border border-warning/40 bg-warning/10 px-4 py-3 text-sm">
          <TriangleAlert className="mt-0.5 h-4 w-4 shrink-0 text-warning" aria-hidden="true" />
          <p>
            The renderer is classified as {telemetry?.classification.label} (
            {telemetry?.diagnostics.rendererString}). Frame times are measured and reported
            honestly; this matters for Phase 7 capture.
          </p>
        </div>
      ) : null}

      {telemetry ? (
        <div className="grid gap-4 lg:grid-cols-3">
          <Card>
            <CardHeader>
              <CardTitle className="flex items-center gap-2">
                <Gauge className="h-4 w-4 text-primary" aria-hidden="true" />
                Frame
              </CardTitle>
              <CardDescription>
                {telemetry.preset.label} · {telemetry.preset.width}×{telemetry.preset.height} ·{" "}
                {telemetry.preset.targetFps} FPS target
              </CardDescription>
            </CardHeader>
            <CardContent className="grid gap-2 sm:grid-cols-2">
              <Stat label="FPS" value={telemetry.fps.toFixed(1)} testId="stat-fps" />
              <Stat
                label="Frame p95"
                value={telemetry.frameP95Ms === null ? "—" : formatMs(telemetry.frameP95Ms)}
                testId="stat-frame-p95"
              />
              <Stat label="Physics step" value={formatMs(telemetry.simMs)} testId="stat-sim-ms" />
              <Stat label="Render" value={formatMs(telemetry.renderMs)} testId="stat-render-ms" />
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle className="flex items-center gap-2">
                <Layers className="h-4 w-4 text-primary" aria-hidden="true" />
                Scene
              </CardTitle>
              <CardDescription>
                Values come from the live renderer and physics world.
              </CardDescription>
            </CardHeader>
            <CardContent className="grid gap-2 sm:grid-cols-2">
              <Stat label="Marbles" value={String(marbleCount)} testId="stat-marbles" />
              <Stat label="Bodies" value={String(telemetry.bodyCount)} testId="stat-bodies" />
              <Stat
                label="Draw calls"
                value={String(telemetry.drawCalls)}
                testId="stat-draw-calls"
              />
              <Stat
                label="Triangles"
                value={telemetry.triangles.toLocaleString("en-US")}
                testId="stat-triangles"
              />
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle className="flex items-center gap-2">
                <Cpu className="h-4 w-4 text-primary" aria-hidden="true" />
                Renderer
              </CardTitle>
              <CardDescription>
                <Badge variant={classificationVariant(telemetry.classification.rendererClass)}>
                  {telemetry.classification.label}
                </Badge>
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-2">
              <Stat
                label="WebGL"
                value={`WebGL ${telemetry.diagnostics.webglVersion} · ${telemetry.diagnostics.maxTextureSize} max texture`}
                testId="stat-webgl"
              />
              <Stat
                label="GPU"
                value={telemetry.diagnostics.rendererString}
                testId="stat-renderer"
              />
              <Stat label="Tick" value={String(telemetry.tick)} testId="stat-tick" />
              <Stat
                label="Simulation time"
                value={`${telemetry.simulationSeconds.toFixed(2)} s`}
                testId="stat-sim-time"
              />
            </CardContent>
          </Card>
        </div>
      ) : (
        <EmptyState
          icon={<Orbit className="h-6 w-6" aria-hidden="true" />}
          title="Waiting for the first frame"
          description="Measured frame, physics and renderer values appear after the WebGL context and physics world initialize."
        />
      )}

      <p className="text-xs text-muted-foreground">
        Simulation time advances only in fixed 1/60 s steps. Rendering interpolates between the last
        two snapshots, so the display refresh rate never changes race state.
      </p>
    </div>
  );
}
