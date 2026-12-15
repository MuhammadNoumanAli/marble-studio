import type { ThumbnailAssetRecord } from "@/lib/types";
import { Camera, Loader2 } from "lucide-react";
import { useEffect, useState } from "react";
import { api } from "@/lib/api";
import { formatBytes } from "@/lib/format";
import { useApiQuery } from "@/lib/use-api-query";
import { captureTraceStill, defaultStillTick } from "./trace-still";
import { blobToBase64 } from "./thumbnail-renderer";

interface TraceStillPanelProps {
  projectId: string;
  raceId: string | null;
  onAsset: (asset: ThumbnailAssetRecord) => void;
}

export function TraceStillPanel({ projectId, raceId, onAsset }: TraceStillPanelProps) {
  const runsQuery = useApiQuery(
    () => (raceId ? api.races.runs(raceId) : Promise.resolve([])),
    [raceId],
  );
  const completedRuns = (runsQuery.data ?? []).filter(
    (run) => run.status === "COMPLETED" && run.result,
  );
  const [runId, setRunId] = useState("");
  const [tick, setTick] = useState(0);
  const [capturing, setCapturing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  useEffect(() => {
    setError(null);
    setNotice(null);
    if (!raceId) {
      setRunId("");
      return;
    }
    if (completedRuns.length === 0) {
      setRunId("");
      return;
    }
    const current = completedRuns.find((run) => run.id === runId) ?? completedRuns[0]!;
    if (current.id !== runId) {
      setRunId(current.id);
    }
    setTick(defaultStillTick(current));
  }, [raceId, runsQuery.data]);

  const selectedRun = completedRuns.find((run) => run.id === runId) ?? null;
  const durationTicks = selectedRun?.result?.durationTicks ?? 0;

  const capture = async () => {
    if (!raceId || !selectedRun) {
      return;
    }
    setCapturing(true);
    setError(null);
    setNotice(null);
    try {
      const still = await captureTraceStill({
        projectId,
        raceId,
        runId: selectedRun.id,
        tick,
      });
      const dataBase64 = await blobToBase64(still.blob);
      const uploaded = await api.thumbnails.uploadAsset(projectId, {
        name: `trace-still-${raceId.slice(0, 6)}-${selectedRun.id.slice(0, 6)}-t${still.tick}.jpg`,
        mimeType: "image/jpeg",
        dataBase64,
        metadata: {
          source: "trace-still",
          raceId,
          runId: selectedRun.id,
          tick: still.tick,
        },
      });
      onAsset(uploaded.asset);
      setNotice(
        `Captured tick ${still.tick} (${(still.tick / 60).toFixed(2)} s) as ${formatBytes(still.blob.size)} and added it as an image layer.`,
      );
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : String(caught));
    } finally {
      setCapturing(false);
    }
  };

  if (!raceId) {
    return (
      <p className="text-xs text-muted-foreground">
        Bind a race to this thumbnail to capture a still from a completed trace.
      </p>
    );
  }

  return (
    <div className="space-y-2 text-xs" data-testid="trace-still-panel">
      {runsQuery.loading ? (
        <p className="flex items-center gap-2 text-muted-foreground">
          <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
          Loading completed runs…
        </p>
      ) : runsQuery.error ? (
        <p className="text-destructive">{runsQuery.error}</p>
      ) : completedRuns.length === 0 ? (
        <p className="text-muted-foreground">
          No completed simulation runs exist for this race yet. Run it on Race Day first.
        </p>
      ) : (
        <>
          <label className="block space-y-1">
            <span className="text-[11px] font-medium uppercase tracking-wide text-muted-foreground">
              Completed run
            </span>
            <select
              value={runId}
              data-testid="trace-run-select"
              onChange={(event) => {
                const nextId = event.target.value;
                setRunId(nextId);
                const nextRun = completedRuns.find((run) => run.id === nextId);
                if (nextRun) {
                  setTick(defaultStillTick(nextRun));
                }
              }}
              className="h-8 w-full rounded-lg border border-input bg-background/40 px-2 text-xs"
            >
              {completedRuns.map((run) => (
                <option key={run.id} value={run.id}>
                  {run.seed} · {run.result?.winner?.displayName ?? "No winner"} ·{" "}
                  {run.result ? `${(run.result.durationTicks / 60).toFixed(1)} s` : ""}
                </option>
              ))}
            </select>
          </label>
          <label className="block space-y-1">
            <span className="flex items-center justify-between text-[11px] font-medium uppercase tracking-wide text-muted-foreground">
              <span>Still tick</span>
              <span className="font-mono normal-case tabular-nums">
                {Math.round(tick)} / {durationTicks} · {(tick / 60).toFixed(2)} s
              </span>
            </span>
            <input
              type="range"
              aria-label="Still tick"
              data-testid="trace-still-tick"
              min={0}
              max={Math.max(1, durationTicks)}
              step={1}
              value={Math.min(tick, Math.max(1, durationTicks))}
              onChange={(event) => setTick(Number(event.target.value))}
              className="w-full accent-[hsl(var(--primary))]"
            />
          </label>
          <button
            type="button"
            data-testid="thumbnail-capture-still"
            disabled={capturing || !selectedRun}
            onClick={() => void capture()}
            className="inline-flex h-8 w-full items-center justify-center gap-2 rounded-lg bg-primary px-3 text-xs font-medium text-primary-foreground hover:bg-primary/90 disabled:opacity-50"
          >
            {capturing ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
            ) : (
              <Camera className="h-3.5 w-3.5" aria-hidden="true" />
            )}
            {capturing ? "Capturing still…" : "Capture still from trace"}
          </button>
        </>
      )}
      {error ? (
        <p role="alert" className="text-destructive">
          {error}
        </p>
      ) : null}
      {notice ? <p className="text-muted-foreground">{notice}</p> : null}
    </div>
  );
}
