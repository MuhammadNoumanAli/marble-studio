import {
  COUNTRIES,
  type Country,
  type CountryRegion,
  defaultMarbleColors,
  findCountry,
  listCountries,
  type MarbleMaterial,
} from "@marble-studio/shared-types";
import {
  buildFlagAtlas,
  collectRendererDiagnostics,
  createFlagMarbleBatch,
  disposeFlagAtlas,
  loadFlagBitmaps,
  type FlagAtlasSet,
  type FlagMarbleAssignment,
  type RendererDiagnostics,
} from "@marble-studio/three-engine";
import * as THREE from "three";

export interface FlagLabStats {
  countries: number;
  atlases: number;
  texturesLoaded: number;
  drawCalls: number;
  triangles: number;
  diagnostics: RendererDiagnostics;
}

export interface FlagLabOptions {
  galleryCanvas: HTMLCanvasElement;
  focusCanvas: HTMLCanvasElement;
}

const GALLERY_WIDTH = 1280;
const GALLERY_HEIGHT = 720;
const FOCUS_WIDTH = 640;
const FOCUS_HEIGHT = 360;
const MARBLE_RADIUS = 0.58;
const GRID_SPACING = 1.38;

function setupLights(scene: THREE.Scene, strength = 1): void {
  scene.add(new THREE.HemisphereLight(0xbfd6ff, 0x0a0d16, 1.35 * strength));

  const key = new THREE.DirectionalLight(0xffffff, 2.8 * strength);
  key.position.set(6, 9, 7);
  scene.add(key);

  const fill = new THREE.DirectionalLight(0x6c8cff, 1.2 * strength);
  fill.position.set(-8, 4, -3);
  scene.add(fill);

  const rim = new THREE.DirectionalLight(0xffd9a0, 0.9 * strength);
  rim.position.set(0, -5, -8);
  scene.add(rim);
}

function createRenderer(
  canvas: HTMLCanvasElement,
  width: number,
  height: number,
): THREE.WebGLRenderer {
  const renderer = new THREE.WebGLRenderer({
    canvas,
    antialias: true,
    alpha: false,
    powerPreference: "high-performance",
    stencil: false,
  });
  renderer.setPixelRatio(1);
  renderer.setSize(width, height, false);
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.08;
  return renderer;
}

/**
 * Browser-only Flag Lab: an orthographic orientation grid of every catalog
 * marble plus a larger focus sphere that can be compared with the source PNG.
 * No React, no database.
 */
export class FlagLabScene {
  private readonly galleryRenderer: THREE.WebGLRenderer;
  private readonly focusRenderer: THREE.WebGLRenderer;
  private readonly galleryScene = new THREE.Scene();
  private readonly focusScene = new THREE.Scene();
  private readonly galleryCamera: THREE.OrthographicCamera;
  private readonly focusCamera: THREE.PerspectiveCamera;
  private atlas: FlagAtlasSet | null = null;
  private galleryBatches: THREE.InstancedMesh[] = [];
  private focusBatch: THREE.InstancedMesh | null = null;
  private preset: MarbleMaterial = "glass";
  private region: CountryRegion | "ALL" = "ALL";
  private focusCode = "US";
  private spinning = false;
  private spinAngle = 0;
  private lastTime = 0;
  private galleryDirty = true;
  private focusDirty = true;
  private frameId = 0;
  private texturesLoaded = 0;

  constructor(options: FlagLabOptions) {
    this.galleryRenderer = createRenderer(options.galleryCanvas, GALLERY_WIDTH, GALLERY_HEIGHT);
    this.focusRenderer = createRenderer(options.focusCanvas, FOCUS_WIDTH, FOCUS_HEIGHT);

    this.galleryScene.background = new THREE.Color(0x060a14);
    this.focusScene.background = new THREE.Color(0x0a1220);

    this.galleryCamera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0.1, 200);
    this.galleryCamera.position.set(0, 0, 60);
    this.galleryCamera.lookAt(0, 0, 0);

    this.focusCamera = new THREE.PerspectiveCamera(34, FOCUS_WIDTH / FOCUS_HEIGHT, 0.1, 50);
    this.focusCamera.position.set(0, 0, 3.35);
    this.focusCamera.lookAt(0, 0, 0);

    setupLights(this.galleryScene, 1);
    setupLights(this.focusScene, 0.9);
  }

  async load(): Promise<FlagLabStats> {
    const entries = COUNTRIES.map((country) => ({
      code: country.code,
      url: country.flag,
      aspect: country.aspect,
    }));

    const bitmaps = await loadFlagBitmaps(entries);
    this.texturesLoaded = bitmaps.length;
    const maxAnisotropy = Math.max(
      this.galleryRenderer.capabilities.getMaxAnisotropy(),
      this.focusRenderer.capabilities.getMaxAnisotropy(),
    );

    this.atlas = buildFlagAtlas(
      COUNTRIES.map((country, index) => {
        const image = bitmaps[index];
        if (!image) {
          throw new Error(`Flag bitmap missing for ${country.code}`);
        }
        return {
          code: country.code,
          image,
          aspect: country.aspect,
          secondaryColor: defaultMarbleColors(country.code).secondary,
        };
      }),
      { maxAnisotropy },
    );

    for (const bitmap of bitmaps) {
      bitmap.close();
    }

    this.rebuildGallery();
    this.rebuildFocus();
    this.start();
    return this.stats();
  }

  stats(): FlagLabStats {
    this.galleryRenderer.render(this.galleryScene, this.galleryCamera);
    const info = this.galleryRenderer.info.render;
    return {
      countries: COUNTRIES.length,
      atlases: this.atlas?.atlasCount ?? 0,
      texturesLoaded: this.texturesLoaded,
      drawCalls: info.calls,
      triangles: info.triangles,
      diagnostics: collectRendererDiagnostics(this.galleryRenderer),
    };
  }

  setPreset(preset: MarbleMaterial): void {
    if (preset === this.preset) {
      return;
    }
    this.preset = preset;
    this.rebuildGallery();
    this.rebuildFocus();
  }

  setRegion(region: CountryRegion | "ALL"): void {
    if (region === this.region) {
      return;
    }
    this.region = region;
    this.rebuildGallery();
  }

  setFocus(code: string): void {
    if (!findCountry(code)) {
      return;
    }
    this.focusCode = code;
    this.rebuildFocus();
  }

  setSpinning(spinning: boolean): void {
    this.spinning = spinning;
    this.lastTime = performance.now();
  }

  focusCountry(): Country {
    return findCountry(this.focusCode) ?? COUNTRIES[0]!;
  }

  /** PNG data URLs of the packed atlases, for the review panel. */
  atlasPreviews(): { index: number; dataUrl: string }[] {
    if (!this.atlas) {
      return [];
    }
    return this.atlas.textures.map((texture, index) => ({
      index,
      dataUrl: (texture.image as HTMLCanvasElement).toDataURL("image/png"),
    }));
  }

  private start(): void {
    cancelAnimationFrame(this.frameId);
    this.lastTime = performance.now();
    const tick = (now: number): void => {
      this.frameId = requestAnimationFrame(tick);
      const delta = Math.min(0.1, Math.max(0, (now - this.lastTime) / 1000));
      this.lastTime = now;

      if (this.galleryDirty) {
        this.galleryRenderer.render(this.galleryScene, this.galleryCamera);
        this.galleryDirty = false;
      }
      if (this.focusDirty || this.spinning) {
        if (this.spinning && this.focusBatch) {
          this.spinAngle = (this.spinAngle + delta * 0.45) % (Math.PI * 2);
          this.focusBatch.rotation.y = this.spinAngle;
        }
        this.focusRenderer.render(this.focusScene, this.focusCamera);
        this.focusDirty = false;
      }
    };
    this.frameId = requestAnimationFrame(tick);
  }

  private disposeBatches(batches: THREE.InstancedMesh[], scene: THREE.Scene): void {
    for (const mesh of batches) {
      scene.remove(mesh);
      mesh.geometry.dispose();
      const material = mesh.material as THREE.Material;
      material.dispose();
    }
  }

  private rebuildGallery(): void {
    this.disposeBatches(this.galleryBatches, this.galleryScene);
    this.galleryBatches = [];
    if (!this.atlas) {
      return;
    }

    const countries = this.region === "ALL" ? COUNTRIES : listCountries(this.region);
    const columns = Math.max(4, Math.ceil(Math.sqrt(countries.length * 1.75)));
    const rows = Math.ceil(countries.length / columns);
    const positions = new Map<string, { x: number; y: number }>();

    countries.forEach((country, index) => {
      const column = index % columns;
      const row = Math.floor(index / columns);
      positions.set(country.code, {
        x: (column - (columns - 1) / 2) * GRID_SPACING,
        y: ((rows - 1) / 2 - row) * GRID_SPACING,
      });
    });

    const byAtlas = new Map<number, { assignment: FlagMarbleAssignment; country: Country }[]>();
    for (const country of countries) {
      const assignment = this.atlas.assignments.get(country.code);
      if (!assignment) {
        continue;
      }
      const bucket = byAtlas.get(assignment.atlasIndex) ?? [];
      bucket.push({ assignment, country });
      byAtlas.set(assignment.atlasIndex, bucket);
    }

    const matrix = new THREE.Matrix4();
    for (const [atlasIndex, bucket] of [...byAtlas.entries()].sort((a, b) => a[0] - b[0])) {
      const texture = this.atlas.textures[atlasIndex];
      if (!texture) {
        continue;
      }
      const mesh = createFlagMarbleBatch({
        texture,
        assignments: bucket.map((item) => item.assignment),
        preset: this.preset,
        radius: MARBLE_RADIUS,
        segments: [24, 18],
      });
      bucket.forEach((item, index) => {
        const position = positions.get(item.country.code) ?? { x: 0, y: 0 };
        matrix.makeTranslation(position.x, position.y, 0);
        mesh.setMatrixAt(index, matrix);
      });
      mesh.instanceMatrix.needsUpdate = true;
      this.galleryScene.add(mesh);
      this.galleryBatches.push(mesh);
    }

    const aspect = GALLERY_WIDTH / GALLERY_HEIGHT;
    const contentWidth = columns * GRID_SPACING;
    const contentHeight = rows * GRID_SPACING;
    const viewHeight = Math.max(contentHeight + 2.4, contentWidth / aspect + 2.4);
    const viewWidth = viewHeight * aspect;
    this.galleryCamera.left = -viewWidth / 2;
    this.galleryCamera.right = viewWidth / 2;
    this.galleryCamera.top = viewHeight / 2;
    this.galleryCamera.bottom = -viewHeight / 2;
    this.galleryCamera.updateProjectionMatrix();
    this.galleryDirty = true;
  }

  private rebuildFocus(): void {
    if (this.focusBatch) {
      this.disposeBatches([this.focusBatch], this.focusScene);
      this.focusBatch = null;
    }
    if (!this.atlas) {
      return;
    }
    const assignment = this.atlas.assignments.get(this.focusCode);
    if (!assignment) {
      return;
    }

    const mesh = createFlagMarbleBatch({
      texture: this.atlas.textures[assignment.atlasIndex]!,
      assignments: [assignment],
      preset: this.preset,
      radius: 1,
      segments: [48, 32],
    });
    mesh.rotation.y = this.spinAngle;
    this.focusScene.add(mesh);
    this.focusBatch = mesh;
    this.focusDirty = true;
  }

  dispose(): void {
    cancelAnimationFrame(this.frameId);
    this.disposeBatches(this.galleryBatches, this.galleryScene);
    this.galleryBatches = [];
    if (this.focusBatch) {
      this.disposeBatches([this.focusBatch], this.focusScene);
      this.focusBatch = null;
    }
    disposeFlagAtlas(this.atlas);
    this.atlas = null;
    this.galleryRenderer.dispose();
    this.focusRenderer.dispose();
  }
}
