import {
  Badge,
  Button,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  InlineError,
  cn,
} from "@marble-studio/ui";
import type { MixSummary, PreviewSchedule } from "@marble-studio/audio-engine";
import type { AudioCatalogView } from "@marble-studio/shared-types";
import { Loader2, Play, Square } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import {
  DEFAULT_PREVIEW_MIX,
  WebAudioPreview,
  busAudible,
  type PreviewMixState,
} from "./audio-preview.js";

export interface AudioPreviewPanelProps {
  schedule: PreviewSchedule | null;
  summary: MixSummary | null;
  error: string | null;
  catalog: AudioCatalogView | null;
}

function formatTransport(seconds: number): string {
  const value = Math.max(0, seconds);
  return `${value.toFixed(1)} s`;
}

interface MixToggleProps {
  label: string;
  active: boolean;
  testId: string;
  onClick: () => void;
  title: string;
}

function MixToggle({ label, active, testId, onClick, title }: MixToggleProps) {
  return (
    <button
      type="button"
      data-testid={testId}
      aria-pressed={active}
      title={title}
      onClick={onClick}
      className={cn(
        "rounded-md border px-2 py-1 text-[11px] font-medium transition-colors",
        active
          ? "border-primary bg-primary/15 text-foreground"
          : "border-border text-muted-foreground hover:bg-accent hover:text-foreground",
      )}
    >
      {label}
    </button>
  );
}

export function AudioPreviewPanel({ schedule, summary, error, catalog }: AudioPreviewPanelProps) {
  const previewRef = useRef<WebAudioPreview | null>(null);
  const [mix, setMix] = useState<PreviewMixState>({ ...DEFAULT_PREVIEW_MIX });
  const [ready, setReady] = useState(false);
  const [playing, setPlaying] = useState(false);
  const [starting, setStarting] = useState(false);
  const [elapsed, setElapsed] = useState(0);
  const [playError, setPlayError] = useState<string | null>(null);

  useEffect(() => {
    if (!catalog) {
      return;
    }
    const preview = new WebAudioPreview({
      catalog,
      onEnded: () => {
        setPlaying(false);
        setElapsed(0);
      },
    });
    preview.setMix(mix);
    previewRef.current = preview;
    setReady(true);
    return () => {
      preview.dispose();
      previewRef.current = null;
      setReady(false);
      setPlaying(false);
    };
    // The preview instance follows the catalog and keeps the latest mix via the
    // setMix effect below; recreating on every mix change would drop audio.
  }, [catalog]);

  useEffect(() => {
    previewRef.current?.setMix(mix);
  }, [mix]);

  useEffect(() => {
    previewRef.current?.stop();
    setPlaying(false);
    setStarting(false);
    setElapsed(0);
    setPlayError(null);
  }, [schedule]);

  useEffect(() => {
    if (!playing) {
      return;
    }
    const timer = window.setInterval(() => {
      const preview = previewRef.current;
      if (!preview) {
        return;
      }
      setElapsed(preview.elapsedSec);
      if (!preview.isPlaying) {
        setPlaying(false);
      }
    }, 100);
    return () => window.clearInterval(timer);
  }, [playing]);

  const start = async (): Promise<void> => {
    const preview = previewRef.current;
    if (!preview || !schedule || !schedule.hasAudio) {
      return;
    }
    setPlayError(null);
    setElapsed(0);
    setStarting(true);
    try {
      await preview.play(schedule);
      setPlaying(preview.isPlaying);
    } catch (caught) {
      setPlayError(caught instanceof Error ? caught.message : "The audio preview could not start");
      setPlaying(false);
    } finally {
      setStarting(false);
    }
  };

  const stop = (): void => {
    previewRef.current?.stop();
    setPlaying(false);
    setElapsed(0);
  };

  const audible = busAudible(mix);
  const cues = schedule?.cues ?? [];
  const visibleCues = cues.slice(0, 40);
  const durationSec = schedule?.durationSec ?? summary?.durationSec ?? 0;
  const canPlay = Boolean(schedule?.hasAudio && catalog && ready);

  return (
    <Card data-testid="audio-preview-panel">
      <CardHeader>
        <CardTitle className="flex items-center gap-2 text-base">
          Audio preview
          {schedule ? (
            <Badge variant={schedule.hasAudio ? "success" : "secondary"}>
              {schedule.hasAudio ? "AUDIO ON" : "MUTED"}
            </Badge>
          ) : null}
        </CardTitle>
        <CardDescription>
          Plays the same cue timeline the worker mixes into the MP4 (48 kHz stereo, cue sample =
          tick × 800). Mute and solo affect preview playback only.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        {error ? <InlineError>{error}</InlineError> : null}
        {schedule && !schedule.hasAudio ? (
          <p className="text-xs text-muted-foreground" data-testid="audio-preview-muted">
            Audio is muted; the export will have no audio stream.
          </p>
        ) : null}

        <div className="flex flex-wrap items-center gap-3">
          <Button
            size="sm"
            variant={playing ? "outline" : "default"}
            data-testid="audio-preview-play"
            disabled={!canPlay || starting}
            onClick={() => void (playing ? stop() : start())}
          >
            {starting ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
            ) : playing ? (
              <Square className="h-3.5 w-3.5" aria-hidden="true" />
            ) : (
              <Play className="h-3.5 w-3.5" aria-hidden="true" />
            )}
            {playing ? "Stop" : "Play preview"}
          </Button>
          <span
            className="font-mono text-xs tabular-nums text-muted-foreground"
            data-testid="audio-preview-transport"
          >
            {formatTransport(elapsed)} / {formatTransport(durationSec)}
          </span>
          <span className="text-[11px] text-muted-foreground" data-testid="audio-preview-summary">
            {summary
              ? `${summary.cueCount} cue(s) · ${summary.musicTracks.length} bed(s) · ${summary.duckCount} duck window(s)`
              : "Waiting for a completed simulation…"}
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-4">
          <div className="flex items-center gap-2">
            <span className="text-xs text-muted-foreground">
              Music {audible.music ? "on" : "off"}
            </span>
            <MixToggle
              label={mix.musicMuted ? "Muted" : "Mute"}
              active={mix.musicMuted}
              testId="audio-preview-music-mute"
              title="Mute the music bus"
              onClick={() =>
                setMix((previous) => ({ ...previous, musicMuted: !previous.musicMuted }))
              }
            />
            <MixToggle
              label="Solo"
              active={mix.musicSolo}
              testId="audio-preview-music-solo"
              title="Solo the music bus"
              onClick={() =>
                setMix((previous) => ({ ...previous, musicSolo: !previous.musicSolo }))
              }
            />
          </div>
          <div className="flex items-center gap-2">
            <span className="text-xs text-muted-foreground">SFX {audible.sfx ? "on" : "off"}</span>
            <MixToggle
              label={mix.sfxMuted ? "Muted" : "Mute"}
              active={mix.sfxMuted}
              testId="audio-preview-sfx-mute"
              title="Mute the sound-effect bus"
              onClick={() => setMix((previous) => ({ ...previous, sfxMuted: !previous.sfxMuted }))}
            />
            <MixToggle
              label="Solo"
              active={mix.sfxSolo}
              testId="audio-preview-sfx-solo"
              title="Solo the sound-effect bus"
              onClick={() => setMix((previous) => ({ ...previous, sfxSolo: !previous.sfxSolo }))}
            />
          </div>
        </div>

        {playError ? <InlineError>{playError}</InlineError> : null}

        {schedule && schedule.hasAudio ? (
          <div
            className="overflow-x-auto rounded-lg border border-border"
            data-testid="audio-preview-cues"
          >
            <table className="w-full text-left text-xs">
              <thead className="bg-secondary/50 text-[11px] uppercase tracking-wide text-muted-foreground">
                <tr>
                  <th className="px-3 py-2 font-medium">Cue</th>
                  <th className="px-3 py-2 font-medium">Tick</th>
                  <th className="px-3 py-2 font-medium">Time</th>
                  <th className="px-3 py-2 font-medium">Sample</th>
                  <th className="px-3 py-2 font-medium">Gain</th>
                </tr>
              </thead>
              <tbody>
                {visibleCues.length === 0 ? (
                  <tr>
                    <td className="px-3 py-3 text-muted-foreground" colSpan={5}>
                      No sound-effect cues in this timeline.
                    </td>
                  </tr>
                ) : (
                  visibleCues.map((cue) => {
                    const summaryCue = summary?.cueSamples.find(
                      (entry) => entry.startSample === cue.startSample && entry.kind === cue.kind,
                    );
                    return (
                      <tr key={cue.id} className="border-t border-border/60">
                        <td className="px-3 py-1.5 font-medium">{cue.kind}</td>
                        <td className="px-3 py-1.5 tabular-nums text-muted-foreground">
                          {summaryCue?.tick ?? Math.round(cue.startSec * 60)}
                        </td>
                        <td className="px-3 py-1.5 tabular-nums">{cue.startSec.toFixed(3)} s</td>
                        <td className="px-3 py-1.5 tabular-nums text-muted-foreground">
                          {cue.startSample}
                        </td>
                        <td className="px-3 py-1.5 tabular-nums">{cue.gain.toFixed(2)}</td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
            {cues.length > visibleCues.length ? (
              <p className="px-3 py-2 text-[11px] text-muted-foreground">
                Showing the first {visibleCues.length} of {cues.length} cues.
              </p>
            ) : null}
          </div>
        ) : null}
      </CardContent>
    </Card>
  );
}
