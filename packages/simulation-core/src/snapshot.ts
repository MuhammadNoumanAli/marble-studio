import { toHex } from "@marble-studio/shared-types";

/** Floats per marble snapshot: position xyz + quaternion xyzw. */
export const SNAPSHOT_STRIDE = 7;

export function createTransforms(marbleCount: number): Float32Array {
  return new Float32Array(marbleCount * SNAPSHOT_STRIDE);
}

/** Linear position interpolation and shortest-arc quaternion slerp. */
export function interpolateTransforms(
  previous: Float32Array,
  current: Float32Array,
  alpha: number,
  out: Float32Array,
): void {
  const t = Math.min(1, Math.max(0, alpha));
  const count = Math.min(previous.length, current.length, out.length);
  for (let offset = 0; offset + SNAPSHOT_STRIDE <= count; offset += SNAPSHOT_STRIDE) {
    out[offset] = previous[offset]! + (current[offset]! - previous[offset]!) * t;
    out[offset + 1] = previous[offset + 1]! + (current[offset + 1]! - previous[offset + 1]!) * t;
    out[offset + 2] = previous[offset + 2]! + (current[offset + 2]! - previous[offset + 2]!) * t;

    const ax = previous[offset + 3]!;
    const ay = previous[offset + 4]!;
    const az = previous[offset + 5]!;
    const aw = previous[offset + 6]!;
    let bx = current[offset + 3]!;
    let by = current[offset + 4]!;
    let bz = current[offset + 5]!;
    let bw = current[offset + 6]!;

    let dot = ax * bx + ay * by + az * bz + aw * bw;
    if (dot < 0) {
      bx = -bx;
      by = -by;
      bz = -bz;
      bw = -bw;
      dot = -dot;
    }

    if (dot > 0.9995) {
      const qx = ax + (bx - ax) * t;
      const qy = ay + (by - ay) * t;
      const qz = az + (bz - az) * t;
      const qw = aw + (bw - aw) * t;
      const length = Math.hypot(qx, qy, qz, qw) || 1;
      out[offset + 3] = qx / length;
      out[offset + 4] = qy / length;
      out[offset + 5] = qz / length;
      out[offset + 6] = qw / length;
    } else {
      const theta = Math.acos(dot);
      const sinTheta = Math.sin(theta);
      const wa = Math.sin((1 - t) * theta) / sinTheta;
      const wb = Math.sin(t * theta) / sinTheta;
      out[offset + 3] = ax * wa + bx * wb;
      out[offset + 4] = ay * wa + by * wb;
      out[offset + 5] = az * wa + bz * wb;
      out[offset + 6] = aw * wa + bw * wb;
    }
  }
}

/**
 * SHA-256 over a versioned, little-endian snapshot record. Used by determinism
 * tests now and by the trace writer in a later phase.
 */
export async function snapshotChecksum(
  transforms: Float32Array,
  tick: number,
  marbleCount: number,
): Promise<string> {
  const headerBytes = 16;
  const buffer = new ArrayBuffer(headerBytes + transforms.length * 4);
  const view = new DataView(buffer);
  const bytes = new Uint8Array(buffer);
  bytes[0] = 0x4d; // M
  bytes[1] = 0x53; // S
  bytes[2] = 0x49; // I
  bytes[3] = 0x4d; // M
  view.setUint16(4, 1, true);
  view.setUint16(6, marbleCount, true);
  view.setUint32(8, tick >>> 0, true);
  view.setUint32(12, transforms.length, true);
  for (let index = 0; index < transforms.length; index += 1) {
    view.setFloat32(headerBytes + index * 4, transforms[index]!, true);
  }

  const subtle = globalThis.crypto?.subtle;
  if (!subtle) {
    throw new Error("Web Crypto is unavailable; Node 22+ or a secure browser context is required");
  }
  const digest = await subtle.digest("SHA-256", buffer);
  return toHex(new Uint8Array(digest));
}
