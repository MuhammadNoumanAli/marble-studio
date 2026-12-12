import { DEMO_ARENA, type ArenaDescriptor } from "@marble-studio/shared-types";
import * as THREE from "three";
import { collectRendererDiagnostics, type RendererDiagnostics } from "./diagnostics.js";
import type { QualityPreset } from "./quality.js";

export interface SimulationViewOptions {
  canvas: HTMLCanvasElement;
  preset: QualityPreset;
  marbleCount: number;
  arena?: ArenaDescriptor;
}

export interface RenderStats {
  renderMs: number;
  drawCalls: number;
  triangles: number;
}

const GOLDEN_ANGLE = 0.6180339887498949;

/** Deterministic, visually distinct color for a participant slot. */
export function marbleColor(index: number): THREE.Color {
  return new THREE.Color().setHSL((index * GOLDEN_ANGLE) % 1, 0.62, 0.58);
}

/**
 * Browser-only Three.js view of the arena and instanced marbles. The camera is
 * fixed in Phase 2; camera rigs arrive in Phase 6. No React and no database.
 */
export class SimulationView {
  readonly renderer: THREE.WebGLRenderer;
  readonly scene: THREE.Scene;
  readonly camera: THREE.PerspectiveCamera;
  readonly preset: QualityPreset;
  readonly arena: ArenaDescriptor;
  readonly marbleCount: number;

  private readonly marbles: THREE.InstancedMesh;
  private readonly disposables: Array<{ dispose(): void }> = [];
  private readonly matrix = new THREE.Matrix4();
  private readonly position = new THREE.Vector3();
  private readonly rotation = new THREE.Quaternion();
  private readonly scale = new THREE.Vector3(1, 1, 1);
  private contextLosses = 0;
  private readonly onContextLost = (event: Event): void => {
    event.preventDefault();
    this.contextLosses += 1;
  };

  constructor(options: SimulationViewOptions) {
    this.preset = options.preset;
    this.arena = options.arena ?? DEMO_ARENA;
    this.marbleCount = options.marbleCount;
    if (!Number.isInteger(this.marbleCount) || this.marbleCount < 1) {
      throw new RangeError("marbleCount must be a positive integer");
    }

    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color(0x060a14);
    this.scene.fog = new THREE.Fog(0x060a14, 48, 110);

    this.renderer = new THREE.WebGLRenderer({
      canvas: options.canvas,
      antialias: options.preset.antialias,
      alpha: false,
      powerPreference: "high-performance",
      stencil: false,
    });
    this.renderer.setPixelRatio(options.preset.devicePixelRatioCap);
    this.renderer.setSize(options.preset.width, options.preset.height, false);
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.1;
    if (options.preset.shadowMapSize > 0) {
      this.renderer.shadowMap.enabled = true;
      this.renderer.shadowMap.type = THREE.PCFShadowMap;
    }

    options.canvas.addEventListener("webglcontextlost", this.onContextLost, false);

    this.camera = new THREE.PerspectiveCamera(
      42,
      options.preset.width / options.preset.height,
      0.1,
      220,
    );
    this.camera.position.set(0, 21, 25);
    this.camera.lookAt(0, 0, 0);

    this.buildLights();
    this.buildArena();

    const geometry = this.track(
      new THREE.SphereGeometry(
        this.arena.marbleRadius,
        options.preset.marbleSegments[0],
        options.preset.marbleSegments[1],
      ),
    );
    const material = this.track(
      new THREE.MeshStandardMaterial({
        color: 0xffffff,
        roughness: 0.24,
        metalness: 0.12,
      }),
    );
    this.marbles = new THREE.InstancedMesh(geometry, material, this.marbleCount);
    this.marbles.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.marbles.castShadow = options.preset.shadowMapSize >= 1024;
    this.marbles.receiveShadow = options.preset.shadowMapSize >= 1024;
    // A single InstancedMesh is frustum-culled as one object; disable to avoid
    // culling the whole batch while some marbles are on screen.
    this.marbles.frustumCulled = false;
    for (let index = 0; index < this.marbleCount; index += 1) {
      this.marbles.setColorAt(index, marbleColor(index));
    }
    if (this.marbles.instanceColor) {
      this.marbles.instanceColor.needsUpdate = true;
    }
    this.scene.add(this.marbles);
  }

  get contextLossesCount(): number {
    return this.contextLosses;
  }

  diagnostics(): RendererDiagnostics {
    return collectRendererDiagnostics(this.renderer, this.contextLosses);
  }

  updateMarbles(transforms: Float32Array): void {
    if (transforms.length < this.marbleCount * 7) {
      throw new RangeError("Transform buffer does not cover every marble");
    }
    for (let index = 0; index < this.marbleCount; index += 1) {
      const offset = index * 7;
      this.position.set(transforms[offset]!, transforms[offset + 1]!, transforms[offset + 2]!);
      this.rotation.set(
        transforms[offset + 3]!,
        transforms[offset + 4]!,
        transforms[offset + 5]!,
        transforms[offset + 6]!,
      );
      this.matrix.compose(this.position, this.rotation, this.scale);
      this.marbles.setMatrixAt(index, this.matrix);
    }
    this.marbles.instanceMatrix.needsUpdate = true;
  }

  render(): RenderStats {
    const start = performance.now();
    this.renderer.render(this.scene, this.camera);
    const renderMs = performance.now() - start;
    const info = this.renderer.info.render;
    return {
      renderMs,
      drawCalls: info.calls,
      triangles: info.triangles,
    };
  }

  dispose(): void {
    const canvas = this.renderer.domElement;
    canvas.removeEventListener("webglcontextlost", this.onContextLost, false);
    for (const disposable of this.disposables) {
      disposable.dispose();
    }
    this.disposables.length = 0;
    this.renderer.dispose();
  }

  private buildLights(): void {
    const hemisphere = new THREE.HemisphereLight(0xbcd4ff, 0x0a0d16, 1.25);
    this.scene.add(hemisphere);

    const key = new THREE.DirectionalLight(0xffffff, 2.6);
    key.position.set(12, 20, 8);
    if (this.preset.shadowMapSize > 0) {
      key.castShadow = true;
      key.shadow.mapSize.set(this.preset.shadowMapSize, this.preset.shadowMapSize);
      key.shadow.camera.left = -16;
      key.shadow.camera.right = 16;
      key.shadow.camera.top = 16;
      key.shadow.camera.bottom = -16;
      key.shadow.camera.near = 1;
      key.shadow.camera.far = 60;
      key.shadow.bias = -0.0005;
    }
    this.scene.add(key);

    const fill = new THREE.DirectionalLight(0x5c7cff, 1.1);
    fill.position.set(-14, 11, -12);
    this.scene.add(fill);
  }

  private buildArena(): void {
    const floorMaterial = this.track(
      new THREE.MeshStandardMaterial({ color: 0x1a2438, roughness: 0.88, metalness: 0.12 }),
    );
    const floor = new THREE.Mesh(
      this.track(
        new THREE.BoxGeometry(
          this.arena.floor.halfExtents.x * 2,
          this.arena.floor.halfExtents.y * 2,
          this.arena.floor.halfExtents.z * 2,
        ),
      ),
      floorMaterial,
    );
    floor.position.set(
      this.arena.floor.center.x,
      this.arena.floor.center.y,
      this.arena.floor.center.z,
    );
    floor.receiveShadow = this.preset.shadowMapSize > 0;
    this.scene.add(floor);

    const wallMaterial = this.track(
      new THREE.MeshStandardMaterial({
        color: 0x101a2d,
        roughness: 0.55,
        metalness: 0.35,
      }),
    );
    for (const wall of this.arena.walls) {
      const mesh = new THREE.Mesh(
        this.track(
          new THREE.BoxGeometry(
            wall.halfExtents.x * 2,
            wall.halfExtents.y * 2,
            wall.halfExtents.z * 2,
          ),
        ),
        wallMaterial,
      );
      mesh.position.set(wall.center.x, wall.center.y, wall.center.z);
      mesh.castShadow = this.preset.shadowMapSize > 0;
      mesh.receiveShadow = this.preset.shadowMapSize > 0;
      this.scene.add(mesh);
    }

    const blockMaterial = this.track(
      new THREE.MeshStandardMaterial({ color: 0x2b3f6b, roughness: 0.45, metalness: 0.35 }),
    );
    for (const box of this.arena.boxes) {
      const mesh = new THREE.Mesh(
        this.track(
          new THREE.BoxGeometry(
            box.halfExtents.x * 2,
            box.halfExtents.y * 2,
            box.halfExtents.z * 2,
          ),
        ),
        blockMaterial,
      );
      mesh.position.set(box.center.x, box.center.y, box.center.z);
      mesh.castShadow = this.preset.shadowMapSize > 0;
      mesh.receiveShadow = this.preset.shadowMapSize > 0;
      this.scene.add(mesh);
    }

    const pedestalMaterial = this.track(
      new THREE.MeshStandardMaterial({ color: 0x3a5488, roughness: 0.32, metalness: 0.55 }),
    );
    for (const cylinder of this.arena.cylinders) {
      const mesh = new THREE.Mesh(
        this.track(
          new THREE.CylinderGeometry(cylinder.radius, cylinder.radius, cylinder.halfHeight * 2, 48),
        ),
        pedestalMaterial,
      );
      mesh.position.set(cylinder.center.x, cylinder.center.y, cylinder.center.z);
      mesh.castShadow = this.preset.shadowMapSize > 0;
      mesh.receiveShadow = this.preset.shadowMapSize > 0;
      this.scene.add(mesh);
    }

    const rim = new THREE.Mesh(
      this.track(new THREE.TorusGeometry(2.6, 0.05, 8, 72)),
      this.track(new THREE.MeshBasicMaterial({ color: 0x5f8fff, transparent: true, opacity: 0.7 })),
    );
    rim.rotation.x = Math.PI / 2;
    rim.position.y = 0.53;
    this.scene.add(rim);

    const grid = new THREE.GridHelper(
      this.arena.bounds.width,
      this.arena.bounds.width,
      0x2a3d60,
      0x16223a,
    );
    grid.position.y = 0.015;
    const gridMaterial = grid.material as THREE.Material;
    gridMaterial.transparent = true;
    gridMaterial.opacity = 0.35;
    this.disposables.push(gridMaterial, grid.geometry);
    this.scene.add(grid);
  }

  private track<T extends { dispose(): void }>(resource: T): T {
    this.disposables.push(resource);
    return resource;
  }
}
