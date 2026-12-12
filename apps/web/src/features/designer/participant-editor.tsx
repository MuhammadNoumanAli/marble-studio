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
  Input,
  Skeleton,
} from "@marble-studio/ui";
import {
  COUNTRY_REGION_LABELS,
  COUNTRY_REGION_ORDER,
  MAX_RACE_PARTICIPANTS,
  MIN_RACE_PARTICIPANTS,
  RaceParticipantListSchema,
  findCountry,
  searchCountries,
  type CountryRegion,
} from "@marble-studio/shared-types";
import {
  AlertTriangle,
  CheckCircle2,
  Flag,
  RotateCcw,
  Save,
  Search,
  Trash2,
  Users,
} from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { api } from "@/lib/api";
import type { RaceSummary } from "@/lib/types";
import { useApiQuery } from "@/lib/use-api-query";
import { ErrorBanner } from "../shared/error-banner";
import {
  MATERIAL_LABELS,
  MATERIAL_OPTIONS,
  createDraft,
  draftFromRecordList,
  draftSignature,
  draftsToInputs,
  isHexColor,
  type DraftParticipant,
} from "./draft";

function errorsForRow(fieldErrors: Record<string, string>, index: number): string[] {
  const prefix = `${index}.`;
  return Object.entries(fieldErrors)
    .filter(([key]) => key.startsWith(prefix))
    .map(([, message]) => message);
}

function ColorField({
  label,
  value,
  testId,
  invalid,
  onChange,
}: {
  label: string;
  value: string;
  testId: string;
  invalid: boolean;
  onChange: (value: string) => void;
}) {
  return (
    <div className="space-y-1">
      <p className="text-[11px] uppercase tracking-wide text-muted-foreground">{label}</p>
      <div className="flex items-center gap-1.5">
        <input
          type="color"
          aria-label={`${label} color picker`}
          value={isHexColor(value) ? value : "#000000"}
          onChange={(event) => onChange(event.target.value)}
          className="h-8 w-9 cursor-pointer rounded-md border border-input bg-background/40 p-0.5"
        />
        <Input
          data-testid={testId}
          value={value}
          onChange={(event) => onChange(event.target.value)}
          aria-label={`${label} hex value`}
          aria-invalid={invalid}
          spellCheck={false}
          className="h-8 w-24 font-mono text-xs"
        />
      </div>
    </div>
  );
}

function CountryPicker({
  drafts,
  onToggle,
  onClear,
}: {
  drafts: readonly DraftParticipant[];
  onToggle: (code: string) => void;
  onClear: () => void;
}) {
  const [search, setSearch] = useState("");
  const [region, setRegion] = useState<CountryRegion | "ALL">("ALL");
  const results = useMemo(() => searchCountries(search, region), [search, region]);
  const selected = useMemo(() => new Set(drafts.map((draft) => draft.countryCode)), [drafts]);
  const atCap = drafts.length >= MAX_RACE_PARTICIPANTS;

  return (
    <Card className="flex h-full flex-col">
      <CardHeader className="gap-3">
        <div className="flex items-center justify-between gap-2">
          <div>
            <CardTitle>Countries</CardTitle>
            <CardDescription>
              Search the {COUNTRY_REGION_ORDER.length}-region catalog and pick up to{" "}
              {MAX_RACE_PARTICIPANTS}.
            </CardDescription>
          </div>
          <Badge variant="outline">{results.length} shown</Badge>
        </div>
        <div className="relative">
          <Search
            className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground"
            aria-hidden="true"
          />
          <Input
            data-testid="designer-search"
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            placeholder="Search by name, alias or ISO code"
            aria-label="Search countries"
            className="pl-9"
          />
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <select
            aria-label="Filter countries by region"
            value={region}
            onChange={(event) => setRegion(event.target.value as CountryRegion | "ALL")}
            className="flex h-8 rounded-md border border-input bg-background/40 px-2 text-xs text-foreground shadow-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <option value="ALL">All regions</option>
            {COUNTRY_REGION_ORDER.map((option) => (
              <option key={option} value={option}>
                {COUNTRY_REGION_LABELS[option]}
              </option>
            ))}
          </select>
          <Button
            variant="ghost"
            size="sm"
            onClick={onClear}
            disabled={drafts.length === 0}
            data-testid="designer-clear"
          >
            Clear selection
          </Button>
          <span className="ml-auto text-xs text-muted-foreground">
            {drafts.length} / {MAX_RACE_PARTICIPANTS}
          </span>
        </div>
      </CardHeader>
      <CardContent className="min-h-0 flex-1 p-0">
        <div className="max-h-[26rem] overflow-y-auto border-t border-border/70 p-2">
          {results.length === 0 ? (
            <p className="px-2 py-6 text-center text-sm text-muted-foreground">
              No countries match “{search}” in this region.
            </p>
          ) : (
            <div className="grid gap-1 sm:grid-cols-2">
              {results.map((country) => {
                const checked = selected.has(country.code);
                return (
                  <label
                    key={country.code}
                    data-testid={`country-option-${country.code}`}
                    className="flex cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-sm transition-colors hover:bg-accent/60"
                  >
                    <input
                      type="checkbox"
                      data-testid={`country-checkbox-${country.code}`}
                      checked={checked}
                      disabled={!checked && atCap}
                      onChange={() => onToggle(country.code)}
                      className="h-4 w-4 rounded border-input accent-primary"
                    />
                    <img
                      src={country.flag}
                      alt=""
                      loading="lazy"
                      className="h-4 w-6 shrink-0 rounded-sm border border-border/60 bg-muted object-contain"
                    />
                    <span className="truncate">{country.name}</span>
                    <span className="ml-auto font-mono text-[11px] text-muted-foreground">
                      {country.code}
                    </span>
                  </label>
                );
              })}
            </div>
          )}
        </div>
      </CardContent>
    </Card>
  );
}

export function ParticipantEditor({ race, onSaved }: { race: RaceSummary; onSaved: () => void }) {
  const query = useApiQuery(() => api.races.participants.list(race.id), [race.id]);
  const [drafts, setDrafts] = useState<DraftParticipant[]>([]);
  const [baseline, setBaseline] = useState("");
  const [initialized, setInitialized] = useState(false);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [saveError, setSaveError] = useState<string | null>(null);
  const [savedHash, setSavedHash] = useState(race.configHash);
  const [savedAt, setSavedAt] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [pickerError, setPickerError] = useState<string | null>(null);

  useEffect(() => {
    if (!query.data) {
      return;
    }
    const next = draftFromRecordList(query.data);
    setDrafts(next);
    setBaseline(draftSignature(next));
    setFieldErrors({});
    setSaveError(null);
    setInitialized(true);
  }, [query.data]);

  const signature = draftSignature(drafts);
  const dirty = initialized && signature !== baseline;
  const withinLimits =
    drafts.length >= MIN_RACE_PARTICIPANTS && drafts.length <= MAX_RACE_PARTICIPANTS;

  const updateDraft = (index: number, patch: Partial<DraftParticipant>) => {
    setDrafts((current) =>
      current.map((draft, position) => (position === index ? { ...draft, ...patch } : draft)),
    );
    setFieldErrors((current) => {
      const next = { ...current };
      for (const key of Object.keys(next)) {
        if (key.startsWith(`${index}.`)) {
          delete next[key];
        }
      }
      return next;
    });
  };

  const removeCountry = (code: string) => {
    setDrafts((current) => current.filter((draft) => draft.countryCode !== code));
    setFieldErrors({});
  };

  const toggleCountry = (code: string) => {
    if (drafts.some((draft) => draft.countryCode === code)) {
      removeCountry(code);
      setPickerError(null);
      return;
    }
    if (drafts.length >= MAX_RACE_PARTICIPANTS) {
      setPickerError(
        `At most ${MAX_RACE_PARTICIPANTS} countries can race. Remove one before adding another.`,
      );
      return;
    }
    setDrafts((current) => [...current, createDraft(code)]);
    setPickerError(null);
  };

  const reload = () => {
    setSaveError(null);
    setPickerError(null);
    setFieldErrors({});
    query.reload();
  };

  const save = async () => {
    setSaveError(null);
    const parsed = RaceParticipantListSchema.safeParse(draftsToInputs(drafts));
    if (!parsed.success) {
      const errors: Record<string, string> = {};
      for (const issue of parsed.error.issues) {
        const [index, field] = issue.path;
        if (typeof index === "number" && typeof field === "string") {
          errors[`${index}.${field}`] ??= issue.message;
        }
      }
      setFieldErrors(errors);
      setSaveError(parsed.error.issues[0]?.message ?? "The participant list is invalid");
      return;
    }

    setSaving(true);
    setFieldErrors({});
    try {
      const result = await api.races.participants.replace(race.id, parsed.data);
      const next = draftFromRecordList(result.participants);
      setDrafts(next);
      setBaseline(draftSignature(next));
      setSavedHash(result.configHash);
      setSavedAt(new Date().toISOString());
      onSaved();
    } catch (error) {
      setSaveError(error instanceof Error ? error.message : "The roster could not be saved");
    } finally {
      setSaving(false);
    }
  };

  if (query.loading && !initialized) {
    return (
      <Card>
        <CardContent className="space-y-3 p-6">
          <Skeleton className="h-8 w-48" />
          <Skeleton className="h-24 w-full" />
          <Skeleton className="h-24 w-full" />
        </CardContent>
      </Card>
    );
  }

  if (query.error && !initialized) {
    return <ErrorBanner message={query.error} onRetry={reload} />;
  }

  return (
    <div className="space-y-4">
      {query.error ? <ErrorBanner message={query.error} onRetry={reload} /> : null}

      <Card>
        <CardHeader className="gap-3">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <CardTitle>Participants</CardTitle>
              <CardDescription>
                Order sets the deterministic spawn index. Colors, material and size save exactly as
                edited.
              </CardDescription>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <span
                data-testid="designer-selected-count"
                className="rounded-md border border-border bg-background/40 px-2 py-1 font-mono text-xs tabular-nums"
              >
                {drafts.length} / {MAX_RACE_PARTICIPANTS}
              </span>
              {dirty ? (
                <Badge variant="warning">Unsaved changes</Badge>
              ) : (
                <Badge variant="success">Saved</Badge>
              )}
              <Button
                variant="outline"
                size="sm"
                onClick={reload}
                disabled={saving}
                data-testid="designer-reload"
              >
                <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
                Reload
              </Button>
              <Button
                size="sm"
                onClick={save}
                disabled={saving || !dirty || !withinLimits}
                data-testid="designer-save"
              >
                <Save className="h-3.5 w-3.5" aria-hidden="true" />
                {saving ? "Saving…" : "Save roster"}
              </Button>
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted-foreground">
            <span>
              {drafts.length < MIN_RACE_PARTICIPANTS
                ? `Add at least ${MIN_RACE_PARTICIPANTS} countries to save.`
                : drafts.length > MAX_RACE_PARTICIPANTS
                  ? `Remove entries above ${MAX_RACE_PARTICIPANTS} before saving.`
                  : "Count is within the 2–100 participant range."}
            </span>
            <span className="inline-flex items-center gap-1">
              <CheckCircle2 className="h-3.5 w-3.5 text-primary" aria-hidden="true" />
              Config{" "}
              <span
                data-testid="designer-saved-hash"
                title={savedHash}
                className="font-mono text-foreground"
              >
                {savedHash.slice(0, 12)}…
              </span>
              {savedAt ? `· saved ${new Date(savedAt).toLocaleTimeString()}` : ""}
            </span>
          </div>
        </CardHeader>
        <CardContent className="space-y-3">
          {saveError ? (
            <div data-testid="designer-error">
              <div className="flex items-start gap-2 rounded-lg border border-destructive/40 bg-destructive/5 p-3">
                <AlertTriangle
                  className="mt-0.5 h-4 w-4 shrink-0 text-destructive"
                  aria-hidden="true"
                />
                <InlineError>{saveError}</InlineError>
              </div>
            </div>
          ) : null}
          {pickerError ? <InlineError>{pickerError}</InlineError> : null}

          {drafts.length === 0 ? (
            <EmptyState
              icon={<Flag className="h-6 w-6" aria-hidden="true" />}
              title="No countries selected"
              description="Use the country list to add participants. Flags, starter colors and glass material are assigned automatically."
            />
          ) : (
            <ul className="divide-y divide-border/70 rounded-lg border border-border/70">
              {drafts.map((draft, index) => {
                const country = findCountry(draft.countryCode);
                const rowErrors = errorsForRow(fieldErrors, index);
                return (
                  <li
                    key={draft.countryCode}
                    data-testid={`participant-row-${draft.countryCode}`}
                    className="flex flex-wrap items-end gap-3 p-3"
                  >
                    <div className="flex min-w-0 flex-[1_1_11rem] items-center gap-2.5">
                      <span className="w-6 shrink-0 text-center font-mono text-[11px] text-muted-foreground">
                        {index + 1}
                      </span>
                      {country ? (
                        <img
                          src={country.flag}
                          alt=""
                          className="h-7 w-11 shrink-0 rounded border border-border/60 bg-muted object-contain"
                        />
                      ) : null}
                      <div className="min-w-0">
                        <p className="truncate text-sm font-medium">
                          {country?.name ?? draft.countryCode}
                        </p>
                        <p className="font-mono text-[11px] text-muted-foreground">
                          {draft.countryCode} · size {draft.marbleSize.toFixed(2)} m
                        </p>
                      </div>
                    </div>

                    <ColorField
                      label="Primary"
                      value={draft.colorPrimary}
                      testId={`participant-primary-${draft.countryCode}`}
                      invalid={Boolean(fieldErrors[`${index}.colorPrimary`])}
                      onChange={(value) => updateDraft(index, { colorPrimary: value })}
                    />
                    <ColorField
                      label="Secondary"
                      value={draft.colorSecondary}
                      testId={`participant-secondary-${draft.countryCode}`}
                      invalid={Boolean(fieldErrors[`${index}.colorSecondary`])}
                      onChange={(value) => updateDraft(index, { colorSecondary: value })}
                    />

                    <div className="space-y-1">
                      <p className="text-[11px] uppercase tracking-wide text-muted-foreground">
                        Material
                      </p>
                      <select
                        data-testid={`participant-material-${draft.countryCode}`}
                        aria-label={`${draft.countryCode} material`}
                        value={draft.material}
                        onChange={(event) =>
                          updateDraft(index, {
                            material: event.target.value as DraftParticipant["material"],
                          })
                        }
                        className="h-8 rounded-md border border-input bg-background/40 px-2 text-xs text-foreground shadow-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                      >
                        {MATERIAL_OPTIONS.map((option) => (
                          <option key={option} value={option}>
                            {MATERIAL_LABELS[option]}
                          </option>
                        ))}
                      </select>
                    </div>

                    <div className="space-y-1">
                      <p className="text-[11px] uppercase tracking-wide text-muted-foreground">
                        Size (m)
                      </p>
                      <Input
                        data-testid={`participant-size-${draft.countryCode}`}
                        type="number"
                        min={0.12}
                        max={0.4}
                        step={0.01}
                        value={Number.isFinite(draft.marbleSize) ? draft.marbleSize : ""}
                        aria-label={`${draft.countryCode} marble size`}
                        onChange={(event) =>
                          updateDraft(index, { marbleSize: Number(event.target.value) })
                        }
                        className="h-8 w-20 tabular-nums"
                      />
                    </div>

                    <Button
                      variant="ghost"
                      size="icon"
                      aria-label={`Remove ${country?.name ?? draft.countryCode}`}
                      data-testid={`participant-remove-${draft.countryCode}`}
                      onClick={() => removeCountry(draft.countryCode)}
                      className="ml-auto"
                    >
                      <Trash2 className="h-4 w-4 text-destructive" aria-hidden="true" />
                    </Button>

                    {rowErrors.length > 0 ? (
                      <p
                        data-testid={`participant-error-${draft.countryCode}`}
                        role="alert"
                        className="w-full text-xs text-destructive"
                      >
                        {rowErrors.join(" · ")}
                      </p>
                    ) : null}
                  </li>
                );
              })}
            </ul>
          )}
        </CardContent>
      </Card>

      <div className="grid gap-4 xl:grid-cols-[minmax(0,440px)_minmax(0,1fr)]">
        <CountryPicker drafts={drafts} onToggle={toggleCountry} onClear={() => setDrafts([])} />
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <Users className="h-4 w-4" aria-hidden="true" />
              Roster summary
            </CardTitle>
            <CardDescription>
              The saved snapshot is what the simulation and renderer load; nothing is regenerated
              from the catalog after saving.
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-2 text-sm">
            <p>
              <span className="text-muted-foreground">Race:</span> {race.name}{" "}
              <Badge variant="outline">{race.raceType}</Badge>
            </p>
            <p>
              <span className="text-muted-foreground">Participants:</span>{" "}
              <span className="font-mono">{drafts.length}</span>
            </p>
            <p>
              <span className="text-muted-foreground">Seed order:</span>{" "}
              <span className="break-words font-mono text-xs">
                {drafts.length > 0 ? drafts.map((draft) => draft.countryCode).join(" → ") : "—"}
              </span>
            </p>
            <p className="text-xs text-muted-foreground">
              Bodies are capped at {MAX_RACE_PARTICIPANTS} participants; requests above the cap are
              rejected by the API instead of being truncated.
            </p>
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
