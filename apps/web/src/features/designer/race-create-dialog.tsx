import { Button, Dialog, InlineError, Input, Label, Textarea } from "@marble-studio/ui";
import {
  RaceCreateSchema,
  RaceType,
  type RaceCreate,
  type RaceType as RaceTypeValue,
} from "@marble-studio/shared-types";
import { useEffect, useId, useState, type FormEvent } from "react";
import { api } from "@/lib/api";
import type { RaceSummary } from "@/lib/types";

const RACE_TYPE_LABELS: Readonly<Record<RaceTypeValue, string>> = {
  LAST_STANDING: "Last standing",
  FINISH_LINE: "Finish line",
  MULTI_ROUND: "Multi round",
  SURVIVAL: "Survival",
  TOURNAMENT: "Tournament",
};

const RACE_TYPE_OPTIONS: readonly RaceTypeValue[] = [
  RaceType.LAST_STANDING,
  RaceType.FINISH_LINE,
  RaceType.MULTI_ROUND,
  RaceType.SURVIVAL,
  RaceType.TOURNAMENT,
];

function issueMap(issues: Array<{ path: PropertyKey[]; message: string }>): Record<string, string> {
  const result: Record<string, string> = {};
  for (const issue of issues) {
    const key = issue.path[0];
    if (typeof key === "string" && !result[key]) {
      result[key] = issue.message;
    }
  }
  return result;
}

export function RaceCreateDialog({
  projectId,
  open,
  onOpenChange,
  onCreated,
}: {
  projectId: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onCreated: (race: RaceSummary) => void;
}) {
  const formId = useId();
  const nameId = useId();
  const descriptionId = useId();
  const typeId = useId();
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [raceType, setRaceType] = useState<RaceTypeValue>(RaceType.LAST_STANDING);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    if (open) {
      setName("");
      setDescription("");
      setRaceType(RaceType.LAST_STANDING);
      setFieldErrors({});
      setSubmitError(null);
      setSubmitting(false);
    }
  }, [open]);

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setSubmitError(null);

    const parsed = RaceCreateSchema.safeParse({ name, description, raceType });
    if (!parsed.success) {
      setFieldErrors(issueMap(parsed.error.issues));
      return;
    }

    setFieldErrors({});
    setSubmitting(true);
    try {
      const input: RaceCreate = parsed.data;
      const race = await api.races.create(projectId, input);
      onOpenChange(false);
      onCreated(race);
    } catch (error) {
      setSubmitError(error instanceof Error ? error.message : "The race could not be created");
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title="Create race"
      description="Races own a participant roster, seed and appearance snapshot."
      footer={
        <>
          <Button variant="outline" onClick={() => onOpenChange(false)} disabled={submitting}>
            Cancel
          </Button>
          <Button
            type="submit"
            form={formId}
            disabled={submitting}
            data-testid="race-create-submit"
          >
            {submitting ? "Creating…" : "Create race"}
          </Button>
        </>
      }
    >
      <form id={formId} className="space-y-4" onSubmit={handleSubmit} noValidate>
        <div className="space-y-2">
          <Label htmlFor={nameId}>Race name</Label>
          <Input
            id={nameId}
            data-testid="race-name"
            value={name}
            onChange={(event) => setName(event.target.value)}
            placeholder="Opening heat"
            aria-invalid={Boolean(fieldErrors.name)}
          />
          {fieldErrors.name ? <InlineError>{fieldErrors.name}</InlineError> : null}
        </div>
        <div className="space-y-2">
          <Label htmlFor={typeId}>Race type</Label>
          <select
            id={typeId}
            data-testid="race-type"
            value={raceType}
            onChange={(event) => setRaceType(event.target.value as RaceTypeValue)}
            className="flex h-9 w-full rounded-lg border border-input bg-background/40 px-3 text-sm text-foreground shadow-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            {RACE_TYPE_OPTIONS.map((option) => (
              <option key={option} value={option}>
                {RACE_TYPE_LABELS[option]}
              </option>
            ))}
          </select>
          {fieldErrors.raceType ? <InlineError>{fieldErrors.raceType}</InlineError> : null}
        </div>
        <div className="space-y-2">
          <Label htmlFor={descriptionId}>Description (optional)</Label>
          <Textarea
            id={descriptionId}
            data-testid="race-description"
            value={description}
            onChange={(event) => setDescription(event.target.value)}
            placeholder="Notes about this race"
            aria-invalid={Boolean(fieldErrors.description)}
          />
          {fieldErrors.description ? <InlineError>{fieldErrors.description}</InlineError> : null}
        </div>
        {submitError ? <InlineError>{submitError}</InlineError> : null}
      </form>
    </Dialog>
  );
}
