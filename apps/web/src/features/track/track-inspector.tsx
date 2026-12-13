import {
  Badge,
  Button,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  InlineError,
  Input,
} from "@marble-studio/ui";
import { Gauge, Info, MousePointerClick, Trash2 } from "lucide-react";
import {
  getSegmentDefinition,
  snapToStep,
  type TrackConfigV1,
  type TrackModelRef,
  type Vec3,
} from "@marble-studio/shared-types";
import { getObstacleDefinition } from "@marble-studio/obstacle-library";

type SegmentPatch = {
  position?: Vec3;
  rotationYawDegrees?: number;
  parameters?: Record<string, number>;
};
type ObstaclePatch = SegmentPatch;
type ModelPatch = Partial<Pick<TrackModelRef, "position" | "rotationYawDegrees" | "scale">>;

function NumberField({
  label,
  value,
  step,
  testId,
  onCommit,
  min,
  max,
}: {
  label: string;
  value: number;
  step: number;
  testId: string;
  onCommit: (value: number) => void;
  min?: number;
  max?: number;
}) {
  return (
    <label className="block space-y-1">
      <span className="text-[11px] uppercase tracking-wide text-muted-foreground">{label}</span>
      <Input
        type="number"
        data-testid={testId}
        value={value}
        min={min}
        max={max}
        step={step}
        onChange={(event) => {
          const parsed = Number(event.target.value);
          if (event.target.value !== "" && Number.isFinite(parsed)) {
            onCommit(parsed);
          }
        }}
        className="h-8 font-mono text-xs"
      />
    </label>
  );
}

function PositionFields({
  position,
  snapStep,
  testPrefix,
  onChange,
}: {
  position: Vec3;
  snapStep: number;
  testPrefix: string;
  onChange: (position: Vec3) => void;
}) {
  const setAxis = (axis: keyof Vec3, value: number): void => {
    onChange({ ...position, [axis]: value });
  };
  const snapAxis = (axis: keyof Vec3, value: number): void => {
    const snapped = snapToStep(value, snapStep);
    if (snapped !== value) {
      onChange({ ...position, [axis]: snapped });
    }
  };
  return (
    <div className="grid grid-cols-3 gap-2">
      {(["x", "y", "z"] as const).map((axis) => (
        <label key={axis} className="block space-y-1">
          <span className="text-[11px] uppercase tracking-wide text-muted-foreground">
            {axis.toUpperCase()}
          </span>
          <Input
            type="number"
            data-testid={`${testPrefix}-${axis}`}
            value={position[axis]}
            step={snapStep > 0 ? snapStep : 0.1}
            onChange={(event) => {
              const parsed = Number(event.target.value);
              if (event.target.value !== "" && Number.isFinite(parsed)) {
                setAxis(axis, parsed);
              }
            }}
            onBlur={(event) => {
              const parsed = Number(event.target.value);
              if (Number.isFinite(parsed)) {
                snapAxis(axis, parsed);
              }
            }}
            className="h-8 font-mono text-xs"
          />
        </label>
      ))}
    </div>
  );
}

function Header({
  kind,
  title,
  subtitle,
  onDelete,
}: {
  kind: string;
  title: string;
  subtitle?: string;
  onDelete: () => void;
}) {
  return (
    <div className="flex items-start justify-between gap-3">
      <div className="min-w-0">
        <div className="flex items-center gap-2">
          <Badge variant="outline">{kind}</Badge>
        </div>
        <p data-testid="inspector-title" className="mt-2 truncate font-medium">
          {title}
        </p>
        {subtitle ? <p className="mt-0.5 text-xs text-muted-foreground">{subtitle}</p> : null}
      </div>
      <Button
        variant="destructive"
        size="sm"
        data-testid="delete-element"
        onClick={onDelete}
        aria-label="Delete element"
      >
        <Trash2 className="h-4 w-4" aria-hidden="true" />
      </Button>
    </div>
  );
}

export function TrackInspector({
  config,
  selectedId,
  snapStep,
  onPatchSegment,
  onPatchObstacle,
  onPatchModel,
  onDelete,
  onClearSelection,
}: {
  config: TrackConfigV1;
  selectedId: string | null;
  snapStep: number;
  onPatchSegment: (id: string, patch: SegmentPatch) => void;
  onPatchObstacle: (id: string, patch: ObstaclePatch) => void;
  onPatchModel: (id: string, patch: ModelPatch) => void;
  onDelete: (id: string) => void;
  onClearSelection: () => void;
}) {
  const segment = config.segments.find((entry) => entry.id === selectedId);
  const obstacle = config.obstacles.find((entry) => entry.id === selectedId);
  const model = config.models.find((entry) => entry.id === selectedId);

  if (segment) {
    const definition = getSegmentDefinition(segment.type);
    const parameters = segment.parameters as Record<string, number>;
    return (
      <Card data-testid="inspector">
        <CardHeader>
          <Header
            kind={definition.label}
            title={segment.id}
            subtitle={definition.description}
            onDelete={() => onDelete(segment.id)}
          />
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="space-y-2">
            <p className="text-[11px] uppercase tracking-wide text-muted-foreground">Position</p>
            <PositionFields
              position={segment.position}
              snapStep={snapStep}
              testPrefix="inspector-position"
              onChange={(position) => onPatchSegment(segment.id, { position })}
            />
          </div>
          <div className="space-y-2">
            <p className="text-[11px] uppercase tracking-wide text-muted-foreground">Yaw</p>
            <Input
              type="number"
              data-testid="inspector-yaw"
              value={segment.rotationYawDegrees}
              min={-360}
              max={360}
              step={15}
              onChange={(event) => {
                const parsed = Number(event.target.value);
                if (Number.isFinite(parsed)) {
                  onPatchSegment(segment.id, { rotationYawDegrees: parsed });
                }
              }}
              className="h-8 font-mono text-xs"
            />
          </div>
          <div className="space-y-2">
            <p className="text-[11px] uppercase tracking-wide text-muted-foreground">Parameters</p>
            <div className="grid grid-cols-2 gap-2">
              {definition.fields.map((field) => (
                <NumberField
                  key={field.key}
                  label={field.unit ? `${field.label} (${field.unit})` : field.label}
                  value={parameters[field.key] ?? 0}
                  min={field.min}
                  max={field.max}
                  step={field.step}
                  testId={`inspector-param-${field.key}`}
                  onCommit={(value) =>
                    onPatchSegment(segment.id, { parameters: { [field.key]: value } })
                  }
                />
              ))}
            </div>
          </div>
          <Button variant="ghost" size="sm" onClick={onClearSelection}>
            Clear selection
          </Button>
        </CardContent>
      </Card>
    );
  }

  if (obstacle) {
    const definition = getObstacleDefinition(obstacle.key);
    const parameters = obstacle.parameters;
    return (
      <Card data-testid="inspector">
        <CardHeader>
          <Header
            kind={definition?.category ?? "OBSTACLE"}
            title={obstacle.id}
            subtitle={definition?.description}
            onDelete={() => onDelete(obstacle.id)}
          />
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="flex items-center gap-2 text-xs text-muted-foreground">
            <Gauge className="h-3.5 w-3.5" aria-hidden="true" />
            Difficulty {definition?.difficulty ?? "?"}/5 ·{" "}
            {definition?.kinematic ? "kinematic" : "static"}
            {definition?.trigger ? " · trigger" : ""}
          </div>
          <div className="space-y-2">
            <p className="text-[11px] uppercase tracking-wide text-muted-foreground">Position</p>
            <PositionFields
              position={obstacle.position}
              snapStep={snapStep}
              testPrefix="inspector-position"
              onChange={(position) => onPatchObstacle(obstacle.id, { position })}
            />
          </div>
          <div className="space-y-2">
            <p className="text-[11px] uppercase tracking-wide text-muted-foreground">Yaw</p>
            <Input
              type="number"
              data-testid="inspector-yaw"
              value={obstacle.rotationYawDegrees}
              min={-360}
              max={360}
              step={15}
              onChange={(event) => {
                const parsed = Number(event.target.value);
                if (Number.isFinite(parsed)) {
                  onPatchObstacle(obstacle.id, { rotationYawDegrees: parsed });
                }
              }}
              className="h-8 font-mono text-xs"
            />
          </div>
          {definition ? (
            <div className="space-y-2">
              <p className="text-[11px] uppercase tracking-wide text-muted-foreground">
                Parameters
              </p>
              <div className="grid grid-cols-2 gap-2">
                {definition.fields.map((field) => {
                  const raw = parameters[field.key];
                  const numeric = typeof raw === "number" ? raw : raw ? 1 : 0;
                  return (
                    <NumberField
                      key={field.key}
                      label={field.unit ? `${field.label} (${field.unit})` : field.label}
                      value={numeric}
                      min={field.min}
                      max={field.max}
                      step={field.step}
                      testId={`inspector-param-${field.key}`}
                      onCommit={(value) =>
                        onPatchObstacle(obstacle.id, { parameters: { [field.key]: value } })
                      }
                    />
                  );
                })}
              </div>
            </div>
          ) : (
            <InlineError>Obstacle key "{obstacle.key}" is not in the library.</InlineError>
          )}
          <Button variant="ghost" size="sm" onClick={onClearSelection}>
            Clear selection
          </Button>
        </CardContent>
      </Card>
    );
  }

  if (model) {
    return (
      <Card data-testid="inspector">
        <CardHeader>
          <Header
            kind="MODEL"
            title={model.id}
            subtitle={`${model.triangleCount.toLocaleString("en-US")} triangles`}
            onDelete={() => onDelete(model.id)}
          />
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="space-y-2">
            <p className="text-[11px] uppercase tracking-wide text-muted-foreground">Position</p>
            <PositionFields
              position={model.position}
              snapStep={snapStep}
              testPrefix="inspector-position"
              onChange={(position) => onPatchModel(model.id, { position })}
            />
          </div>
          <div className="grid grid-cols-2 gap-2">
            <NumberField
              label="Yaw"
              value={model.rotationYawDegrees}
              step={15}
              testId="inspector-yaw"
              onCommit={(value) => onPatchModel(model.id, { rotationYawDegrees: value })}
            />
            <NumberField
              label="Scale"
              value={model.scale}
              step={0.05}
              min={0.05}
              max={20}
              testId="inspector-param-scale"
              onCommit={(value) => onPatchModel(model.id, { scale: value })}
            />
          </div>
          <p className="text-xs text-muted-foreground">
            Bounds {model.bounds.min.x.toFixed(2)},{model.bounds.min.y.toFixed(2)},
            {model.bounds.min.z.toFixed(2)} → {model.bounds.max.x.toFixed(2)},
            {model.bounds.max.y.toFixed(2)},{model.bounds.max.z.toFixed(2)}
          </p>
          <Button variant="ghost" size="sm" onClick={onClearSelection}>
            Clear selection
          </Button>
        </CardContent>
      </Card>
    );
  }

  return (
    <Card data-testid="inspector-empty">
      <CardHeader>
        <CardTitle className="flex items-center gap-2 text-base">
          <MousePointerClick className="h-4 w-4 text-primary" aria-hidden="true" />
          Inspector
        </CardTitle>
        <CardDescription>
          Select a segment, obstacle or model in the viewport, or use the scene list below.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-2 text-xs text-muted-foreground">
        <p className="flex items-start gap-2">
          <Info className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          Drag to orbit, scroll to zoom. Obstacle motion uses simulation time, so the preview and
          physics agree.
        </p>
        <div className="grid grid-cols-3 gap-2 pt-2 text-center">
          <div className="rounded-md border border-border/70 py-2">
            <p className="font-mono text-sm text-foreground">{config.segments.length}</p>
            <p>segments</p>
          </div>
          <div className="rounded-md border border-border/70 py-2">
            <p className="font-mono text-sm text-foreground">{config.obstacles.length}</p>
            <p>obstacles</p>
          </div>
          <div className="rounded-md border border-border/70 py-2">
            <p className="font-mono text-sm text-foreground">{config.models.length}</p>
            <p>models</p>
          </div>
        </div>
      </CardContent>
    </Card>
  );
}
