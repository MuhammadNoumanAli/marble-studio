import {
  Badge,
  Button,
  buttonVariants,
  Card,
  CardContent,
  EmptyState,
  InlineError,
  Skeleton,
} from "@marble-studio/ui";
import { MIN_RACE_PARTICIPANTS, type RaceType } from "@marble-studio/shared-types";
import { ArrowLeft, Flag, Loader2, Play, Trophy, Wand2 } from "lucide-react";
import { useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { api } from "@/lib/api";
import type { ProjectSummary, RaceSummary, TrackRecord } from "@/lib/types";
import { useApiQuery } from "@/lib/use-api-query";
import { ErrorBanner } from "../shared/error-banner";

const MODE_LABELS: Readonly<Record<RaceType, string>> = {
  LAST_STANDING: "Last standing",
  FINISH_LINE: "Finish line",
  MULTI_ROUND: "Multi round",
  SURVIVAL: "Survival",
  TOURNAMENT: "Tournament",
};

export function RaceDayPage() {
  const { projectId = "" } = useParams<{ projectId: string }>();
  const navigate = useNavigate();
  const projectQuery = useApiQuery(() => api.projects.get(projectId), [projectId]);
  const racesQuery = useApiQuery(() => api.races.list(projectId), [projectId]);
  const tracksQuery = useApiQuery(() => api.tracks.list(projectId), [projectId]);
  const [busyRaceId, setBusyRaceId] = useState<string | null>(null);
  const [associating, setAssociating] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  const project = projectQuery.data as ProjectSummary | null;
  const races = (racesQuery.data ?? []) as RaceSummary[];
  const tracks = (tracksQuery.data ?? []) as TrackRecord[];

  const loading = racesQuery.loading && !racesQuery.data;
  if (loading) {
    return (
      <div className="space-y-6">
        <Skeleton className="h-8 w-64" />
        <Skeleton className="h-40 w-full" />
      </div>
    );
  }

  const assignTrack = async (race: RaceSummary, trackId: string): Promise<void> => {
    setAssociating(race.id);
    setActionError(null);
    try {
      await api.races.update(race.id, { trackId: trackId || null });
      racesQuery.reload();
    } catch (error) {
      setActionError(error instanceof Error ? error.message : "The track could not be assigned");
    } finally {
      setAssociating(null);
    }
  };

  const simulate = async (race: RaceSummary): Promise<void> => {
    setBusyRaceId(race.id);
    setActionError(null);
    try {
      const run = await api.races.simulate(race.id);
      navigate(`/projects/${projectId}/races/${race.id}?run=${run.id}`);
    } catch (error) {
      setActionError(error instanceof Error ? error.message : "The race could not be simulated");
      setBusyRaceId(null);
    }
  };

  return (
    <div className="space-y-6" data-testid="race-day-page">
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
            <h1 className="text-2xl font-semibold tracking-tight">Race Day</h1>
            <Badge variant="default">Phase 5</Badge>
          </div>
          <p className="mt-1 max-w-2xl text-sm text-muted-foreground">
            Run races on a saved track at a fixed 60 Hz, then replay the deterministic trace and
            review the persisted standings. Simulating the same race, track and roster reuses the
            existing run.
          </p>
        </div>
        <Link
          to={`/projects/${projectId}/designer`}
          className={buttonVariants({ variant: "outline" })}
        >
          <Wand2 className="h-4 w-4" aria-hidden="true" />
          Race Designer
        </Link>
      </div>

      {racesQuery.error ? (
        <ErrorBanner message={racesQuery.error} onRetry={racesQuery.reload} />
      ) : null}
      {tracksQuery.error ? (
        <ErrorBanner message={tracksQuery.error} onRetry={tracksQuery.reload} />
      ) : null}
      {actionError ? <InlineError>{actionError}</InlineError> : null}

      {races.length === 0 ? (
        <Card>
          <CardContent className="p-6">
            <EmptyState
              icon={<Flag className="h-6 w-6" aria-hidden="true" />}
              title="No races in this project"
              description="Create a race and a country roster in the Race Designer, connect a saved track, then come back to simulate it."
              action={
                <Link to={`/projects/${projectId}/designer`} className={buttonVariants()}>
                  Open Race Designer
                </Link>
              }
            />
          </CardContent>
        </Card>
      ) : (
        <div className="space-y-3">
          {races.map((race) => {
            const ready = Boolean(race.track) && race.participantCount >= MIN_RACE_PARTICIPANTS;
            const busy = busyRaceId === race.id;
            return (
              <Card key={race.id} data-testid={`race-row-${race.id}`}>
                <CardContent className="flex flex-col gap-4 p-4 lg:flex-row lg:items-center">
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <p className="truncate font-medium">{race.name}</p>
                      <Badge variant="outline">{MODE_LABELS[race.raceType]}</Badge>
                      {race.track ? (
                        <Badge variant="secondary">{race.track.name}</Badge>
                      ) : (
                        <Badge variant="destructive">No track</Badge>
                      )}
                    </div>
                    <p className="mt-1 text-xs text-muted-foreground">
                      {race.participantCount} countries · {race._count.simulationRuns} run
                      {race._count.simulationRuns === 1 ? "" : "s"} · seed{" "}
                      <span className="font-mono">{race.seed.slice(0, 10)}…</span>
                    </p>
                    {!ready ? (
                      <p className="mt-1 text-xs text-warning">
                        {!race.track
                          ? "Assign a saved track before simulating."
                          : `Select at least ${MIN_RACE_PARTICIPANTS} countries in the Race Designer.`}
                      </p>
                    ) : null}
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    <select
                      aria-label={`Track for ${race.name}`}
                      data-testid={`race-track-${race.id}`}
                      value={race.track?.id ?? ""}
                      disabled={associating === race.id}
                      onChange={(event) => void assignTrack(race, event.target.value)}
                      className="h-9 min-w-40 rounded-lg border border-input bg-background/40 px-3 text-sm"
                    >
                      <option value="">No track</option>
                      {tracks.map((track) => (
                        <option key={track.id} value={track.id}>
                          {track.name}
                        </option>
                      ))}
                    </select>
                    <Button
                      size="sm"
                      data-testid={`race-simulate-${race.id}`}
                      disabled={!ready || busy}
                      onClick={() => void simulate(race)}
                    >
                      {busy ? (
                        <Loader2 className="h-4 w-4 animate-spin" />
                      ) : (
                        <Play className="h-4 w-4" />
                      )}
                      {busy ? "Simulating…" : "Simulate"}
                    </Button>
                    <Link
                      to={`/projects/${projectId}/races/${race.id}`}
                      className={buttonVariants({ variant: "outline", size: "sm" })}
                      data-testid={`race-open-${race.id}`}
                    >
                      <Trophy className="h-4 w-4" aria-hidden="true" />
                      Replay
                    </Link>
                  </div>
                </CardContent>
              </Card>
            );
          })}
        </div>
      )}

      <Card>
        <CardContent className="p-5 text-sm text-muted-foreground">
          <p className="font-medium text-foreground">Deterministic by construction</p>
          <p className="mt-1">
            The worker uses the same TrackConfigV1 colliders, obstacle motion and sensor layout as
            the builder. A race with no changes reuses its completed run; forcing a new run keeps
            the same seed and must produce the same trace checksum.
          </p>
        </CardContent>
      </Card>
    </div>
  );
}
