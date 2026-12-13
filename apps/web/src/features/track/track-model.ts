import {
  TrackConfigV1Schema,
  createEmptyTrackConfig,
  createTrackSegment,
  nextElementId,
  snapPosition,
  snapToStep,
  type TrackConfigV1,
  type TrackModelRef,
  type TrackObstacleInstance,
  type TrackSegment,
  type TrackSegmentType,
  type Vec3,
} from "@marble-studio/shared-types";
import {
  createObstacleInstance,
  getObstacleDefinition,
  validateTrackObstacles,
} from "@marble-studio/obstacle-library";

export interface TrackIssue {
  path: string;
  message: string;
}

export interface TrackValidation {
  valid: boolean;
  issues: TrackIssue[];
}

export function parseTrackConfig(json: string): TrackConfigV1 {
  let value: unknown;
  try {
    value = JSON.parse(json);
  } catch {
    throw new Error("The saved track config is not valid JSON");
  }
  const parsed = TrackConfigV1Schema.safeParse(value);
  if (!parsed.success) {
    throw new Error(
      parsed.error.issues
        .map((issue) => `${issue.path.map(String).join(".") || "(root)"}: ${issue.message}`)
        .join("\n"),
    );
  }
  return parsed.data;
}

export function emptyTrackConfig(): TrackConfigV1 {
  return createEmptyTrackConfig();
}

export function trackElementIds(config: TrackConfigV1): string[] {
  return [
    ...config.segments.map((segment) => segment.id),
    ...config.obstacles.map((obstacle) => obstacle.id),
    ...config.models.map((model) => model.id),
  ];
}

function dropPosition(index: number, y: number, step: number): Vec3 {
  // Four columns spaced by five metres keep the stock segment lengths from
  // starting on top of each other when a palette is clicked repeatedly.
  const column = index % 4;
  const row = Math.floor(index / 4) % 5;
  return snapPosition(
    {
      x: (column - 1.5) * 5,
      y,
      z: (row - 2) * 5,
    },
    step,
  );
}

/** Next free cell in the drop grid across segments, obstacles and models. */
export function nextPlacementIndex(config: TrackConfigV1): number {
  return config.segments.length + config.obstacles.length + config.models.length;
}

export function addSegment(
  config: TrackConfigV1,
  type: TrackSegmentType,
  index: number,
  step: number,
): { config: TrackConfigV1; segment: TrackSegment } {
  const id = nextElementId(type, trackElementIds(config));
  const segment = createTrackSegment(type, id, dropPosition(index, 0.15, step));
  return {
    config: { ...config, segments: [...config.segments, segment] },
    segment,
  };
}

export function addObstacle(
  config: TrackConfigV1,
  key: string,
  index: number,
  step: number,
): { config: TrackConfigV1; obstacle: TrackObstacleInstance } {
  const definition = getObstacleDefinition(key);
  if (!definition) {
    throw new Error(`Unknown obstacle definition "${key}"`);
  }
  const id = nextElementId(key, trackElementIds(config));
  const position = dropPosition(index, definition.defaultElevation, step);
  const obstacle = createObstacleInstance(key, id, position);
  return {
    config: { ...config, obstacles: [...config.obstacles, obstacle] },
    obstacle,
  };
}

export function patchSegment(
  config: TrackConfigV1,
  id: string,
  patch: {
    position?: Vec3;
    rotationYawDegrees?: number;
    parameters?: Record<string, number>;
  },
): TrackConfigV1 {
  return {
    ...config,
    segments: config.segments.map((segment) => {
      if (segment.id !== id) {
        return segment;
      }
      return {
        ...segment,
        ...(patch.position ? { position: patch.position } : {}),
        ...(patch.rotationYawDegrees !== undefined
          ? { rotationYawDegrees: patch.rotationYawDegrees }
          : {}),
        ...(patch.parameters ? { parameters: { ...segment.parameters, ...patch.parameters } } : {}),
      } as TrackSegment;
    }),
  };
}

export function patchObstacle(
  config: TrackConfigV1,
  id: string,
  patch: {
    position?: Vec3;
    rotationYawDegrees?: number;
    parameters?: Record<string, number>;
  },
): TrackConfigV1 {
  return {
    ...config,
    obstacles: config.obstacles.map((obstacle) => {
      if (obstacle.id !== id) {
        return obstacle;
      }
      return {
        ...obstacle,
        ...(patch.position ? { position: patch.position } : {}),
        ...(patch.rotationYawDegrees !== undefined
          ? { rotationYawDegrees: patch.rotationYawDegrees }
          : {}),
        ...(patch.parameters
          ? { parameters: { ...obstacle.parameters, ...patch.parameters } }
          : {}),
      } as TrackObstacleInstance;
    }),
  };
}

export function patchModel(
  config: TrackConfigV1,
  id: string,
  patch: Partial<Pick<TrackModelRef, "position" | "rotationYawDegrees" | "scale">>,
): TrackConfigV1 {
  return {
    ...config,
    models: config.models.map((model) => (model.id === id ? { ...model, ...patch } : model)),
  };
}

export function removeElement(config: TrackConfigV1, id: string): TrackConfigV1 {
  return {
    ...config,
    segments: config.segments.filter((segment) => segment.id !== id),
    obstacles: config.obstacles.filter((obstacle) => obstacle.id !== id),
    models: config.models.filter((model) => model.id !== id),
  };
}

export function addModel(
  config: TrackConfigV1,
  input: {
    mediaAssetId: string;
    name: string;
    bounds: TrackModelRef["bounds"];
    triangleCount: number;
    step: number;
  },
): { config: TrackConfigV1; model: TrackModelRef } {
  const id = nextElementId("model", trackElementIds(config));
  const model: TrackModelRef = {
    id,
    name: input.name,
    mediaAssetId: input.mediaAssetId,
    triangleCount: input.triangleCount,
    bounds: input.bounds,
    position: dropPosition(nextPlacementIndex(config), 0, input.step),
    rotationYawDegrees: 0,
    scale: 1,
  };
  return { config: { ...config, models: [...config.models, model] }, model };
}

export function snapPositionForStep(position: Vec3, step: number): Vec3 {
  return snapPosition(position, step);
}

export function snapScalar(value: number, step: number): number {
  return snapToStep(value, step);
}

/**
 * Local pre-flight check used by the builder before a request is sent. The API
 * runs the same schema and registry checks, so this only shortens the loop.
 */
export function validateConfig(config: TrackConfigV1): TrackValidation {
  const issues: TrackIssue[] = [];
  const schema = TrackConfigV1Schema.safeParse(config);
  if (!schema.success) {
    for (const issue of schema.error.issues) {
      issues.push({
        path: issue.path.map(String).join(".") || "(root)",
        message: issue.message,
      });
    }
  }
  const obstacles = validateTrackObstacles(config);
  for (const error of obstacles.errors) {
    issues.push({ path: error.path, message: error.message });
  }
  return { valid: issues.length === 0, issues };
}
