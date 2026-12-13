import type * as THREE from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";

/**
 * Parses an embedded GLB into a Three.js scene without touching the DOM for
 * external resources. Callers validate the same bytes with `validateGlb`
 * first; the loader is only responsible for geometry and materials.
 */
export async function parseGlbObject(data: ArrayBuffer): Promise<THREE.Group> {
  const loader = new GLTFLoader();
  return new Promise<THREE.Group>((resolve, reject) => {
    loader.parse(
      data,
      "",
      (gltf) => resolve(gltf.scene),
      (error: unknown) =>
        reject(error instanceof Error ? error : new Error(`GLB parse failed: ${String(error)}`)),
    );
  });
}
