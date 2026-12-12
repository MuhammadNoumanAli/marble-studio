import type { MarbleMaterial } from "@marble-studio/shared-types";
import * as THREE from "three";
import { FLAG_BAND_CENTER_U, FLAG_BAND_CENTER_V, type FlagMarbleAssignment } from "./flag-atlas.js";

export interface MarblePresetDefinition {
  id: MarbleMaterial;
  label: string;
  description: string;
  roughness: number;
  metalness: number;
  clearcoat: number;
  clearcoatRoughness: number;
  ior: number;
}

/**
 * Appearance presets from the Phase 3 brief. Values lean on clearcoat rather
 * than transmission: transmission needs a backdrop and is materially more
 * expensive at 100 marbles, which docs/08 only allows once measured.
 */
export const MARBLE_MATERIAL_PRESETS: Readonly<Record<MarbleMaterial, MarblePresetDefinition>> = {
  glass: {
    id: "glass",
    label: "Glass",
    description: "High clearcoat and a tight highlight; reads as polished glass.",
    roughness: 0.08,
    metalness: 0,
    clearcoat: 1,
    clearcoatRoughness: 0.03,
    ior: 1.52,
  },
  glossy: {
    id: "glossy",
    label: "Glossy",
    description: "Soft clearcoat with a broader highlight.",
    roughness: 0.3,
    metalness: 0.06,
    clearcoat: 0.5,
    clearcoatRoughness: 0.18,
    ior: 1.45,
  },
  matte: {
    id: "matte",
    label: "Matte",
    description: "Diffuse surface, no clearcoat; the flag stays fully readable.",
    roughness: 0.88,
    metalness: 0,
    clearcoat: 0,
    clearcoatRoughness: 1,
    ior: 1.4,
  },
};

export const MARBLE_MATERIAL_ORDER: readonly MarbleMaterial[] = ["glass", "glossy", "matte"];

export function isMarbleMaterial(value: string): value is MarbleMaterial {
  return value === "glass" || value === "glossy" || value === "matte";
}

/**
 * Creates a clearcoated MeshPhysicalMaterial whose map is a flag atlas.
 * Per-instance attributes supply the UV rectangle, band spans and secondary
 * color; the fragment shader keeps the sphere outside the band in the
 * secondary color instead of stretching the flag around the whole marble.
 */
export function createFlagMarbleMaterial(
  preset: MarbleMaterial,
  atlas: THREE.Texture,
): THREE.MeshPhysicalMaterial {
  const definition = MARBLE_MATERIAL_PRESETS[preset];
  const material = new THREE.MeshPhysicalMaterial({
    map: atlas,
    color: 0xffffff,
    roughness: definition.roughness,
    metalness: definition.metalness,
    clearcoat: definition.clearcoat,
    clearcoatRoughness: definition.clearcoatRoughness,
    ior: definition.ior,
    envMapIntensity: 0.65,
  });

  material.onBeforeCompile = (shader) => {
    shader.vertexShader = shader.vertexShader
      .replace(
        "#include <common>",
        `#include <common>
attribute vec4 flagUvRect;
attribute vec2 flagBand;
attribute vec3 flagSecondary;
varying vec4 vFlagUvRect;
varying vec2 vFlagBand;
varying vec3 vFlagSecondary;`,
      )
      .replace(
        "#include <begin_vertex>",
        `#include <begin_vertex>
vFlagUvRect = flagUvRect;
vFlagBand = flagBand;
vFlagSecondary = flagSecondary;`,
      );

    shader.fragmentShader = shader.fragmentShader
      .replace(
        "#include <common>",
        `#include <common>
varying vec4 vFlagUvRect;
varying vec2 vFlagBand;
varying vec3 vFlagSecondary;`,
      )
      .replace(
        "#include <map_fragment>",
        `#ifdef USE_MAP
  vec2 sphereUv = vMapUv;
  float uMin = ${FLAG_BAND_CENTER_U.toFixed(6)} - vFlagBand.x * 0.5;
  float vMin = ${FLAG_BAND_CENTER_V.toFixed(6)} - vFlagBand.y * 0.5;
  float inside = step(uMin, sphereUv.x) * step(sphereUv.x, uMin + vFlagBand.x)
    * step(vMin, sphereUv.y) * step(sphereUv.y, vMin + vFlagBand.y);
  vec2 local = clamp(vec2(
    (sphereUv.x - uMin) / max(vFlagBand.x, 1e-5),
    (sphereUv.y - vMin) / max(vFlagBand.y, 1e-5)
  ), 0.0, 1.0);
  vec2 flagUv = vec2(
    mix(vFlagUvRect.x, vFlagUvRect.z, local.x),
    mix(vFlagUvRect.y, vFlagUvRect.w, local.y)
  );
  vec4 flagTexel = texture2D(map, flagUv);
  diffuseColor.rgb = mix(vFlagSecondary, flagTexel.rgb, flagTexel.a * inside);
#endif`,
      );
  };

  // Presets differ in uniforms only, but keep the cache key explicit so a
  // future shader change for one preset cannot leak into another.
  material.customProgramCacheKey = () => `flag-marble-${preset}`;
  return material;
}

/** Writes one interleaved attribute set per marble instance. */
export function applyFlagAttributes(
  geometry: THREE.BufferGeometry,
  assignments: readonly FlagMarbleAssignment[],
): void {
  const uvs = new Float32Array(assignments.length * 4);
  const bands = new Float32Array(assignments.length * 2);
  const colors = new Float32Array(assignments.length * 3);
  const color = new THREE.Color();

  assignments.forEach((assignment, index) => {
    uvs[index * 4] = assignment.uvRect[0];
    uvs[index * 4 + 1] = assignment.uvRect[1];
    uvs[index * 4 + 2] = assignment.uvRect[2];
    uvs[index * 4 + 3] = assignment.uvRect[3];
    bands[index * 2] = assignment.aspectScale;
    bands[index * 2 + 1] = assignment.bandSpan;
    color.set(assignment.secondaryColor).toArray(colors, index * 3);
  });

  geometry.setAttribute("flagUvRect", new THREE.InstancedBufferAttribute(uvs, 4));
  geometry.setAttribute("flagBand", new THREE.InstancedBufferAttribute(bands, 2));
  geometry.setAttribute("flagSecondary", new THREE.InstancedBufferAttribute(colors, 3));
}

export interface FlagMarbleBatchOptions {
  texture: THREE.Texture;
  assignments: readonly FlagMarbleAssignment[];
  preset: MarbleMaterial;
  radius?: number;
  segments?: [number, number];
}

/**
 * One InstancedMesh per atlas and material preset. Positions are identity
 * until the caller writes `instanceMatrix`; the batch owns its geometry and
 * material and must be disposed with the scene.
 */
export function createFlagMarbleBatch(options: FlagMarbleBatchOptions): THREE.InstancedMesh {
  const count = options.assignments.length;
  if (count === 0) {
    throw new RangeError("A flag marble batch needs at least one assignment");
  }
  const segments = options.segments ?? [24, 18];
  const geometry = new THREE.SphereGeometry(options.radius ?? 0.5, segments[0], segments[1]);
  applyFlagAttributes(geometry, options.assignments);

  const material = createFlagMarbleMaterial(options.preset, options.texture);
  const mesh = new THREE.InstancedMesh(geometry, material, count);
  mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  mesh.frustumCulled = false;
  mesh.name = `flag-marbles-${options.preset}-${options.assignments[0]?.atlasIndex ?? 0}`;
  return mesh;
}
