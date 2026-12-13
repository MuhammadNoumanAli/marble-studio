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

/**
 * Frees the GPU resources owned by a parsed GLB scene graph. Scenes receive
 * externally parsed models by reference, so the owner of the parse result is
 * responsible for disposing it when the model leaves the cache.
 */
export function disposeGlbObject(root: THREE.Object3D): void {
  root.traverse((object) => {
    const mesh = object as THREE.Mesh;
    mesh.geometry?.dispose();
    const material = mesh.material as THREE.Material | THREE.Material[] | undefined;
    if (Array.isArray(material)) {
      material.forEach((entry) => entry.dispose());
    } else {
      material?.dispose();
    }
  });
}
