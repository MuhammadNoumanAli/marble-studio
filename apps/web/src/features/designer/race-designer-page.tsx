import { Badge, Button, Card, CardContent, EmptyState, Skeleton, cn } from "@marble-studio/ui";
import type { RaceStatus } from "@marble-studio/shared-types";
import { ArrowLeft, Flag, Plus, Users } from "lucide-react";
import { useEffect, useState } from "react";
import { Link, useParams } from "react-router-dom";
import { api } from "@/lib/api";
import type { RaceSummary } from "@/lib/types";
import { useApiQuery } from "@/lib/use-api-query";
import { ErrorBanner } from "../shared/error-banner";
import { ParticipantEditor } from "./participant-editor";
import { RaceCreateDialog } from "./race-create-dialog";

function raceStatusVariant(status: RaceStatus): "success" | "warning" | "secondary" {
  switch (status) {
    case "READY":
      return "success";
    case "COMPLETED":
      return "success";
    case "SIMULATING":
      return "warning";
    case "DRAFT":
      return "warning";
    case "ARCHIVED":
      return "secondary";
  }
}

export function RaceDesignerPage() {
  const { projectId = "" } = useParams<{ projectId: string }>();
  const projectQuery = useApiQuery(() => api.projects.get(projectId), [projectId]);
  const racesQuery = useApiQuery(() => api.races.list(projectId), [projectId]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [createOpen, setCreateOpen] = useState(false);

  const races = racesQuery.data ?? [];

  useEffect(() => {
    if (races.length === 0) {
      setSelectedId(null);
      return;
    }
    setSelectedId((current) =>
      current && races.some((race) => race.id === current) ? current : (races[0]?.id ?? null),
    );
  }, [races]);

  const selectedRace = races.find((race) => race.id === selectedId) ?? null;
  const project = projectQuery.data;

  return (
    <div className="space-y-6">
      <div>
        <Link
          to={`/projects/${projectId}`}
          className="inline-flex items-center gap-2 text-sm text-muted-foreground hover:text-foreground"
        >
          <ArrowLeft className="h-4 w-4" aria-hidden="true" />
          {project ? project.name : "Project"}
        </Link>
      </div>

      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">Race Designer</h1>
          <p className="mt-1 max-w-2xl text-sm text-muted-foreground">
            Build the participant roster: search the country catalog, assign marble colors and
            materials, then save the exact appearance snapshot the simulation will replay.
          </p>
        </div>
        <Button onClick={() => setCreateOpen(true)} data-testid="designer-new-race">
          <Plus className="h-4 w-4" aria-hidden="true" />
          New race
        </Button>
      </div>

      {projectQuery.error ? (
        <ErrorBanner
          title="Project not available"
          message={projectQuery.error}
          onRetry={projectQuery.reload}
        />
      ) : null}
      {racesQuery.error ? (
        <ErrorBanner
          title="Races could not be loaded"
          message={racesQuery.error}
          onRetry={racesQuery.reload}
        />
      ) : null}

      {racesQuery.loading && !racesQuery.data ? (
        <Skeleton className="h-20 w-full" />
      ) : races.length === 0 ? (
        <EmptyState
          icon={<Flag className="h-6 w-6" aria-hidden="true" />}
          title="No races in this project"
          description="Create a race to configure its participants. Every race keeps its own seed and saved roster."
          action={
            <Button onClick={() => setCreateOpen(true)}>
              <Plus className="h-4 w-4" aria-hidden="true" />
              Create race
            </Button>
          }
        />
      ) : (
        <Card>
          <CardContent className="flex gap-2 overflow-x-auto p-3">
            {races.map((race) => {
              const active = race.id === selectedId;
              return (
                <button
                  key={race.id}
                  type="button"
                  data-testid={`race-option-${race.id}`}
                  aria-pressed={active}
                  onClick={() => setSelectedId(race.id)}
                  className={cn(
                    "min-w-52 shrink-0 rounded-lg border p-3 text-left transition-colors",
                    active
                      ? "border-primary/60 bg-primary/10"
                      : "border-border bg-background/40 hover:border-primary/30 hover:bg-accent/40",
                  )}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="truncate text-sm font-medium">{race.name}</span>
                    <Badge variant={raceStatusVariant(race.status)}>{race.status}</Badge>
                  </div>
                  <p className="mt-2 flex items-center gap-1.5 text-xs text-muted-foreground">
                    <Users className="h-3.5 w-3.5" aria-hidden="true" />
                    {race.participantCount} participants · {race.raceType}
                  </p>
                  <p className="mt-1 font-mono text-[11px] text-muted-foreground">
                    cfg {race.configHash.slice(0, 10)}…
                  </p>
                </button>
              );
            })}
          </CardContent>
        </Card>
      )}

      {selectedRace ? (
        <ParticipantEditor key={selectedRace.id} race={selectedRace} onSaved={racesQuery.reload} />
      ) : races.length === 0 ? null : (
        <Skeleton className="h-96 w-full" />
      )}

      <RaceCreateDialog
        projectId={projectId}
        open={createOpen}
        onOpenChange={setCreateOpen}
        onCreated={(race: RaceSummary) => {
          setSelectedId(race.id);
          racesQuery.reload();
        }}
      />
    </div>
  );
}
