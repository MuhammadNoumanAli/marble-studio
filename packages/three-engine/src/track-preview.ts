import {
  buildTrackSegment,
  getTrackEnvironment,
  MARBLE_RADIUS_M,
  multiplyQuat,
  type GeometryData,
  type Quat,
  type TrackColorRole,
  type TrackConfigV1,
  type TrackModelRef,
  type Vec3,
} from "@marble-studio/shared-types";
import {
  buildObstaclePlan,
  obstacleMotion,
  type ObstacleColorRole,
  type ObstaclePlan,
  type ObstacleRegistry,
  OBSTACLE_REGISTRY,
} from "@marble-studio/obstacle-library";
import * as THREE from "three";
import { collectRendererDiagnostics, type RendererDiagnostics } from "./diagnostics.js";

export interface TrackPreviewOptions {
  canvas: HTMLCanvasElement;
  width: number;
  height: number;
  devicePixelRatio?: number;
  track: TrackConfigV1;
  registry?: ObstacleRegistry;
  /**
   * Renderer overrides used by the offline render page. The editor keeps the
   * defaults; capture may disable antialiasing or preserve the drawing buffer.
   */
  renderer?: { antialias?: boolean; preserveDrawingBuffer?: boolean };
}

export interface TrackPreviewStats {
  renderMs: number;
  drawCalls: number;
  triangles: number;
  segments: number;
  obstacles: number;
  models: number;
  diagnostics: RendererDiagnostics;
}

interface ModelPlacement {
  wrapper: THREE.Group;
  /** True when the wrapper and its contents were created here and must be freed. */
  owned: boolean;
}

interface ObstacleView {
  plan: ObstaclePlan;
  group: THREE.Group;
}

const cameraStart = { yaw: -0.62, pitch: 0.68, distance: 33 };

function colorFrom(value: string): THREE.Color {
  return new THREE.Color(value);
}

function lighten(color: string, amount: number): THREE.Color {
  return new THREE.Color(color).offsetHSL(0, 0, amount);
}

function toBufferGeometry(data: GeometryData): THREE.BufferGeometry {
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.Float32BufferAttribute(data.positions, 3));
  geometry.setIndex(data.indices);
  geometry.computeVertexNormals();
  geometry.computeBoundingSphere();
  return geometry;
}

function disposeObject(root: THREE.Object3D): void {
  const geometries = new Set<THREE.BufferGeometry>();
  const materials = new Set<THREE.Material>();
  root.traverse((object) => {
    const mesh = object as THREE.Mesh;
    if (mesh.geometry) {
      geometries.add(mesh.geometry);
    }
    const material = mesh.material as THREE.Material | THREE.Material[] | undefined;
    if (Array.isArray(material)) {
      for (const entry of material) {
        materials.add(entry);
      }
    } else if (material) {
      materials.add(material);
    }
  });
  for (const geometry of geometries) {
    geometry.dispose();
  }
  for (const material of materials) {
    material.dispose();
  }
  root.clear();
}

function quatToThree(rotation: Quat, out: THREE.Quaternion): THREE.Quaternion {
  return out.set(rotation.x, rotation.y, rotation.z, rotation.w);
}

/**
 * Browser-only preview of a `TrackConfigV1`. Segment meshes are built from the
 * same pure geometry that feeds the Rapier colliders, and obstacle motion is
 * evaluated from an explicit simulation time, so the builder cannot drift from
 * a real run. No React and no database.
 */
export class TrackPreviewScene {
  readonly renderer: THREE.WebGLRenderer;
  readonly scene: THREE.Scene;
  readonly camera: THREE.PerspectiveCamera;

  private track: TrackConfigV1;
  private readonly registry: ObstacleRegistry;
  private readonly environmentGroup = new THREE.Group();
  private readonly segmentGroup = new THREE.Group();
  private readonly obstacleGroup = new THREE.Group();
  private readonly modelGroup = new THREE.Group();
  private readonly marbleGroup = new THREE.Group();
  private readonly segmentObjects = new Map<string, THREE.Object3D>();
  private readonly obstacleObjects = new Map<string, THREE.Object3D>();
  private readonly modelPlacements: ModelPlacement[] = [];
  private readonly modelObjects = new Map<string, THREE.Object3D>();
  private readonly obstacleViews: ObstacleView[] = [];
  private readonly orbit = { ...cameraStart, target: new THREE.Vector3(0, 0.4, 0) };
  private readonly raycaster = new THREE.Raycaster();
  private readonly pointer = new THREE.Vector2();
  private readonly motionQuaternion = new THREE.Quaternion();
  private readonly marbleMatrix = new THREE.Matrix4();
  private readonly marblePosition = new THREE.Vector3();
  private readonly marbleRotation = new THREE.Quaternion();
  private readonly marbleScale = new THREE.Vector3(1, 1, 1);
  private marbles: THREE.InstancedMesh | null = null;
  private marbleCount = 0;
  private selection: THREE.Box3Helper | null = null;
  private selectedId: string | null = null;
  private elapsedSeconds = 0;

  constructor(options: TrackPreviewOptions) {
    this.track = options.track;
    this.registry = options.registry ?? OBSTACLE_REGISTRY;

    this.scene = new THREE.Scene();
    this.renderer = new THREE.WebGLRenderer({
      canvas: options.canvas,
      antialias: options.renderer?.antialias ?? true,
      alpha: false,
      powerPreference: "high-performance",
      stencil: false,
      preserveDrawingBuffer: options.renderer?.preserveDrawingBuffer ?? false,
    });
    this.renderer.setPixelRatio(Math.min(options.devicePixelRatio ?? 1, 2));
    this.renderer.setSize(options.width, options.height, false);
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.06;

    this.camera = new THREE.PerspectiveCamera(44, options.width / options.height, 0.1, 320);

    this.scene.add(
      this.environmentGroup,
      this.segmentGroup,
      this.obstacleGroup,
      this.modelGroup,
      this.marbleGroup,
    );
    this.buildLights();
    this.rebuild();
  }

  get timeSeconds(): number {
    return this.elapsedSeconds;
  }

  get environmentKey(): TrackConfigV1["environment"] {
    return this.track.environment;
  }

  setTrack(track: TrackConfigV1): void {
    this.track = track;
    this.rebuild();
  }

  /** Applies obstacle motion for an explicit simulation time. */
  setTime(seconds: number): void {
    this.elapsedSeconds = Math.max(0, seconds);
    this.applyObstacleMotion();
  }

  advance(deltaSeconds: number): void {
    this.setTime(this.elapsedSeconds + deltaSeconds);
  }

  orbitBy(deltaX: number, deltaY: number): void {
    this.orbit.yaw -= deltaX * 0.006;
    this.orbit.pitch = THREE.MathUtils.clamp(this.orbit.pitch + deltaY * 0.005, 0.14, 1.45);
    this.updateCamera();
  }

  zoomBy(factor: number): void {
    this.orbit.distance = THREE.MathUtils.clamp(this.orbit.distance * factor, 7, 90);
    this.updateCamera();
  }

  /**
   * Applies an explicit camera pose from the shared camera timeline. This
   * bypasses the orbit controller, so a timeline preview and the render
   * runtime can drive the same scene without pointer input.
   */
  setCameraPose(position: Vec3, target: Vec3, fovDeg: number): void {
    this.camera.position.set(position.x, position.y, position.z);
    this.camera.up.set(0, 1, 0);
    this.camera.lookAt(target.x, target.y, target.z);
    if (this.camera.fov !== fovDeg) {
      this.camera.fov = fovDeg;
      this.camera.updateProjectionMatrix();
    }
  }

  resetView(): void {
    this.orbit.yaw = cameraStart.yaw;
    this.orbit.pitch = cameraStart.pitch;
    this.orbit.distance = cameraStart.distance;
    this.updateCamera();
  }

  resize(width: number, height: number): void {
    this.renderer.setSize(width, height, false);
    this.camera.aspect = width / height;
    this.camera.updateProjectionMatrix();
  }

  /** Shows the selected element with a world-space bounding box. */
  select(id: string | null): void {
    this.selectedId = id;
    this.refreshSelection();
  }

  /** Registers a parsed GLB object for a media asset; the caller owns it. */
  setModelObject(mediaAssetId: string, object: THREE.Object3D): void {
    this.modelObjects.set(mediaAssetId, object);
    this.rebuildModels();
  }

  removeModelObject(mediaAssetId: string): void {
    this.modelObjects.delete(mediaAssetId);
    this.rebuildModels();
  }

  /** Installs the replay marble batch; colors follow participant seed order. */
  setMarbles(colors: readonly string[]): void {
    this.clearMarbles();
    if (colors.length === 0) {
      return;
    }
    const geometry = new THREE.SphereGeometry(MARBLE_RADIUS_M, 20, 14);
    const material = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      roughness: 0.22,
      metalness: 0.1,
    });
    const mesh = new THREE.InstancedMesh(geometry, material, colors.length);
    mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    // One batch is culled as a single object, so never cull the whole field.
    mesh.frustumCulled = false;
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    colors.forEach((color, index) => {
      mesh.setColorAt(index, colorFrom(color));
    });
    if (mesh.instanceColor) {
      mesh.instanceColor.needsUpdate = true;
    }
    this.marbles = mesh;
    this.marbleCount = colors.length;
    this.marbleGroup.add(mesh);
  }

  /**
   * Applies one trace frame (`pos3 + quat4` per marble). Marbles listed in
   * `hidden` are scaled to zero, matching the physics bodies that are disabled
   * after an elimination or a finish.
   */
  updateMarbles(transforms: Float32Array, hidden?: ReadonlySet<number>): void {
    const mesh = this.marbles;
    if (!mesh) {
      return;
    }
    if (transforms.length < this.marbleCount * 7) {
      throw new RangeError("Transform buffer does not cover every marble");
    }
    for (let index = 0; index < this.marbleCount; index += 1) {
      const offset = index * 7;
      this.marblePosition.set(
        transforms[offset]!,
        transforms[offset + 1]!,
        transforms[offset + 2]!,
      );
      this.marbleRotation.set(
        transforms[offset + 3]!,
        transforms[offset + 4]!,
        transforms[offset + 5]!,
        transforms[offset + 6]!,
      );
      this.marbleScale.setScalar(hidden?.has(index) ? 0 : 1);
      this.marbleMatrix.compose(this.marblePosition, this.marbleRotation, this.marbleScale);
      mesh.setMatrixAt(index, this.marbleMatrix);
    }
    mesh.instanceMatrix.needsUpdate = true;
  }

  clearMarbles(): void {
    if (this.marbles) {
      this.marbles.removeFromParent();
      this.marbles.geometry.dispose();
      (this.marbles.material as THREE.Material).dispose();
      this.marbles.dispose();
      this.marbles = null;
    }
    this.marbleCount = 0;
  }

  /** Returns the element id under a canvas client coordinate, if any. */
  pick(clientX: number, clientY: number): string | null {
    const rect = this.renderer.domElement.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) {
      return null;
    }
    this.pointer.set(
      ((clientX - rect.left) / rect.width) * 2 - 1,
      -((clientY - rect.top) / rect.height) * 2 + 1,
    );
    this.raycaster.setFromCamera(this.pointer, this.camera);
    const targets = [
      ...this.segmentGroup.children,
      ...this.obstacleGroup.children,
      ...this.modelGroup.children,
    ];
    const hits = this.raycaster.intersectObjects(targets, true);
    for (const hit of hits) {
      let cursor: THREE.Object3D | null = hit.object;
      while (cursor && cursor.userData.elementId === undefined) {
        cursor = cursor.parent;
      }
      if (cursor) {
        return cursor.userData.elementId as string;
      }
    }
    return null;
  }

  render(): TrackPreviewStats {
    const start = performance.now();
    this.renderer.render(this.scene, this.camera);
    const renderMs = performance.now() - start;
    const info = this.renderer.info.render;
    return {
      renderMs,
      drawCalls: info.calls,
      triangles: info.triangles,
      segments: this.segmentObjects.size,
      obstacles: this.obstacleViews.length,
      models: this.modelPlacements.length,
      diagnostics: collectRendererDiagnostics(this.renderer),
    };
  }

  dispose(): void {
    this.select(null);
    this.clearMarbles();
    disposeObject(this.environmentGroup);
    disposeObject(this.segmentGroup);
    disposeObject(this.obstacleGroup);
    for (const placement of this.modelPlacements) {
      if (placement.owned) {
        disposeObject(placement.wrapper);
      } else {
        placement.wrapper.clear();
      }
    }
    this.modelPlacements.length = 0;
    this.modelObjects.clear();
    this.segmentObjects.clear();
    this.obstacleObjects.clear();
    this.obstacleViews.length = 0;
    this.renderer.dispose();
  }

  private buildLights(): void {
    this.scene.add(new THREE.HemisphereLight(0xbfd6ff, 0x0a0d16, 1.2));

    const key = new THREE.DirectionalLight(0xffffff, 2.4);
    key.position.set(14, 22, 10);
    this.scene.add(key);

    const fill = new THREE.DirectionalLight(0x6c8cff, 0.9);
    fill.position.set(-14, 9, -12);
    this.scene.add(fill);

    const rim = new THREE.DirectionalLight(0xffd9a0, 0.55);
    rim.position.set(0, 6, -18);
    this.scene.add(rim);
  }

  private rebuild(): void {
    this.buildEnvironment();
    this.buildSegments();
    this.buildObstacles();
    this.rebuildModels();
    this.applyObstacleMotion();
    this.resetView();
    this.refreshSelection();
  }

  private buildEnvironment(): void {
    disposeObject(this.environmentGroup);
    const environment = getTrackEnvironment(this.track.environment);
    this.scene.background = colorFrom(environment.background);
    this.scene.fog = new THREE.Fog(environment.fogColor, environment.fogNear, environment.fogFar);

    const floorMaterial = new THREE.MeshStandardMaterial({
      color: colorFrom(environment.floorColor),
      roughness: 0.9,
      metalness: 0.08,
    });
    const floor = new THREE.Mesh(
      new THREE.BoxGeometry(
        environment.floor.halfExtents.x * 2,
        environment.floor.halfExtents.y * 2,
        environment.floor.halfExtents.z * 2,
      ),
      floorMaterial,
    );
    floor.position.set(
      environment.floor.center.x,
      environment.floor.center.y,
      environment.floor.center.z,
    );
    this.environmentGroup.add(floor);

    const wallMaterial = new THREE.MeshStandardMaterial({
      color: colorFrom(environment.wallColor),
      roughness: 0.7,
      metalness: 0.25,
    });
    for (const wall of environment.walls) {
      const mesh = new THREE.Mesh(
        new THREE.BoxGeometry(
          wall.halfExtents.x * 2,
          wall.halfExtents.y * 2,
          wall.halfExtents.z * 2,
        ),
        wallMaterial,
      );
      mesh.position.set(wall.center.x, wall.center.y, wall.center.z);
      this.environmentGroup.add(mesh);
    }

    const grid = new THREE.GridHelper(
      environment.bounds.width,
      Math.round(environment.bounds.width),
      colorFrom(environment.accentColor),
      colorFrom(environment.wallColor),
    );
    grid.position.y = 0.02;
    const gridMaterial = grid.material as THREE.Material;
    gridMaterial.transparent = true;
    gridMaterial.opacity = 0.28;
    this.environmentGroup.add(grid);
  }

  private segmentMaterial(role: TrackColorRole): THREE.MeshStandardMaterial {
    const environment = getTrackEnvironment(this.track.environment);
    const color =
      role === "surface"
        ? environment.surfaceColor
        : role === "accent"
          ? environment.accentColor
          : environment.hazardColor;
    return new THREE.MeshStandardMaterial({
      color: colorFrom(color),
      roughness: role === "hazard" ? 0.45 : 0.62,
      metalness: role === "accent" ? 0.4 : 0.18,
      side: THREE.DoubleSide,
    });
  }

  private buildSegments(): void {
    disposeObject(this.segmentGroup);
    this.segmentObjects.clear();
    const materials = new Map<TrackColorRole, THREE.MeshStandardMaterial>();

    for (const segment of this.track.segments) {
      const build = buildTrackSegment(segment);
      const holder = new THREE.Group();
      holder.position.set(build.position.x, build.position.y, build.position.z);
      holder.quaternion.set(build.rotation.x, build.rotation.y, build.rotation.z, build.rotation.w);
      holder.userData.elementId = segment.id;

      for (const part of build.meshes) {
        let material = materials.get(part.colorRole);
        if (!material) {
          material = this.segmentMaterial(part.colorRole);
          materials.set(part.colorRole, material);
        }
        const mesh = new THREE.Mesh(toBufferGeometry(part.geometry), material);
        holder.add(mesh);
      }
      this.segmentGroup.add(holder);
      this.segmentObjects.set(segment.id, holder);
    }
  }

  private obstacleColor(role: ObstacleColorRole): THREE.Color {
    const environment = getTrackEnvironment(this.track.environment);
    switch (role) {
      case "body":
        return lighten(environment.surfaceColor, 0.16);
      case "accent":
        return colorFrom(environment.accentColor);
      case "hazard":
        return colorFrom(environment.hazardColor);
    }
  }

  private buildObstacles(): void {
    disposeObject(this.obstacleGroup);
    this.obstacleObjects.clear();
    this.obstacleViews.length = 0;
    const materials = new Map<ObstacleColorRole, THREE.MeshStandardMaterial>();

    for (const instance of this.track.obstacles) {
      const plan = buildObstaclePlan(instance, this.registry);
      const holder = new THREE.Group();
      holder.position.set(instance.position.x, instance.position.y, instance.position.z);
      holder.quaternion.set(
        plan.baseRotation.x,
        plan.baseRotation.y,
        plan.baseRotation.z,
        plan.baseRotation.w,
      );
      holder.userData.elementId = instance.id;

      for (const part of plan.parts) {
        const visual = part.visual;
        let material = materials.get(visual.colorRole);
        if (!material) {
          material = new THREE.MeshStandardMaterial({
            color: this.obstacleColor(visual.colorRole),
            roughness: 0.45,
            metalness: 0.35,
          });
          materials.set(visual.colorRole, material);
        }

        let geometry: THREE.BufferGeometry;
        switch (visual.shape) {
          case "box":
            geometry = new THREE.BoxGeometry(visual.size.x, visual.size.y, visual.size.z);
            break;
          case "cylinder":
            geometry = new THREE.CylinderGeometry(visual.radius, visual.radius, visual.height, 28);
            break;
          case "torus":
            geometry = new THREE.TorusGeometry(visual.radius, visual.tube, 12, 48);
            break;
          case "mesh":
            geometry = toBufferGeometry(visual.geometry);
            break;
        }
        const mesh = new THREE.Mesh(geometry, material);
        mesh.position.set(visual.offset.x, visual.offset.y, visual.offset.z);
        if (visual.rotation) {
          mesh.quaternion.set(
            visual.rotation.x,
            visual.rotation.y,
            visual.rotation.z,
            visual.rotation.w,
          );
        }
        holder.add(mesh);
      }

      this.obstacleGroup.add(holder);
      this.obstacleObjects.set(instance.id, holder);
      this.obstacleViews.push({ plan, group: holder });
    }
  }

  private rebuildModels(): void {
    for (const placement of this.modelPlacements) {
      placement.wrapper.removeFromParent();
      if (placement.owned) {
        disposeObject(placement.wrapper);
      } else {
        placement.wrapper.clear();
      }
    }
    this.modelPlacements.length = 0;

    const environment = getTrackEnvironment(this.track.environment);
    for (const model of this.track.models) {
      const wrapper = new THREE.Group();
      wrapper.position.set(model.position.x, model.position.y, model.position.z);
      const yaw = (model.rotationYawDegrees * Math.PI) / 360;
      wrapper.quaternion.set(0, Math.sin(yaw), 0, Math.cos(yaw));
      wrapper.scale.setScalar(model.scale);
      wrapper.userData.elementId = model.id;

      const object = this.modelObjects.get(model.mediaAssetId);
      if (object) {
        wrapper.add(object);
        this.modelPlacements.push({ wrapper, owned: false });
      } else {
        this.addPlaceholder(wrapper, model, environment.accentColor);
        this.modelPlacements.push({ wrapper, owned: true });
      }
      this.modelGroup.add(wrapper);
    }
  }

  private addPlaceholder(wrapper: THREE.Group, model: TrackModelRef, accent: string): void {
    const size = {
      x: model.bounds.max.x - model.bounds.min.x,
      y: model.bounds.max.y - model.bounds.min.y,
      z: model.bounds.max.z - model.bounds.min.z,
    };
    const center = {
      x: (model.bounds.min.x + model.bounds.max.x) / 2,
      y: (model.bounds.min.y + model.bounds.max.y) / 2,
      z: (model.bounds.min.z + model.bounds.max.z) / 2,
    };
    const geometry = new THREE.BoxGeometry(
      Math.max(0.05, size.x),
      Math.max(0.05, size.y),
      Math.max(0.05, size.z),
    );
    const material = new THREE.MeshStandardMaterial({
      color: colorFrom(accent),
      transparent: true,
      opacity: 0.28,
      roughness: 0.5,
      metalness: 0.1,
      depthWrite: false,
    });
    const mesh = new THREE.Mesh(geometry, material);
    mesh.position.set(center.x, center.y, center.z);
    const edges = new THREE.LineSegments(
      new THREE.EdgesGeometry(geometry),
      new THREE.LineBasicMaterial({ color: colorFrom(accent), transparent: true, opacity: 0.8 }),
    );
    edges.position.copy(mesh.position);
    wrapper.add(mesh, edges);
  }

  private applyObstacleMotion(): void {
    for (const view of this.obstacleViews) {
      if (!view.plan.definition.kinematic) {
        continue;
      }
      const motion = obstacleMotion(view.plan, this.elapsedSeconds);
      const base = view.plan.instance.position;
      view.group.position.set(
        base.x + motion.offset.x,
        base.y + motion.offset.y,
        base.z + motion.offset.z,
      );
      const rotation = multiplyQuat(view.plan.baseRotation, motion.rotation);
      quatToThree(rotation, this.motionQuaternion);
      view.group.quaternion.copy(this.motionQuaternion);
    }
    this.refreshSelection();
  }

  private refreshSelection(): void {
    if (this.selection) {
      this.selection.removeFromParent();
      this.selection.geometry.dispose();
      (this.selection.material as THREE.Material).dispose();
      this.selection = null;
    }
    if (!this.selectedId) {
      return;
    }
    const object =
      this.segmentObjects.get(this.selectedId) ??
      this.obstacleObjects.get(this.selectedId) ??
      this.modelPlacements.find(
        (placement) => placement.wrapper.userData.elementId === this.selectedId,
      )?.wrapper;
    if (!object) {
      return;
    }
    const box = new THREE.Box3().setFromObject(object);
    if (box.isEmpty()) {
      return;
    }
    this.selection = new THREE.Box3Helper(box, new THREE.Color(0x9fc0ff));
    const material = this.selection.material as THREE.LineBasicMaterial;
    material.depthTest = false;
    material.transparent = true;
    material.opacity = 0.9;
    this.selection.renderOrder = 999;
    this.scene.add(this.selection);
  }

  private updateCamera(): void {
    const horizontal = Math.cos(this.orbit.pitch) * this.orbit.distance;
    this.camera.position.set(
      this.orbit.target.x + horizontal * Math.sin(this.orbit.yaw),
      this.orbit.target.y + Math.sin(this.orbit.pitch) * this.orbit.distance,
      this.orbit.target.z + horizontal * Math.cos(this.orbit.yaw),
    );
    this.camera.lookAt(this.orbit.target);
  }
}

/** Converts a validated GLB report bounds object into the track model schema. */
export function modelBoundsFromGlb(bounds: { min: Vec3; max: Vec3 }): TrackModelRef["bounds"] {
  return { min: { ...bounds.min }, max: { ...bounds.max } };
}
