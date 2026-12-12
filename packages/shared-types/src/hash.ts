import { canonicalize } from "./json.js";

function getSubtleCrypto(): SubtleCrypto {
  const cryptoApi = globalThis.crypto;
  if (!cryptoApi?.subtle) {
    throw new Error(
      "Web Crypto is unavailable. Marble Studio requires Node 22+ or a browser with crypto.subtle.",
    );
  }
  return cryptoApi.subtle;
}

export function toHex(bytes: Uint8Array): string {
  let hex = "";
  for (const byte of bytes) {
    hex += byte.toString(16).padStart(2, "0");
  }
  return hex;
}

/** SHA-256 of a UTF-8 string, lowercase hex. Works in Node 22 and browsers. */
export async function sha256Hex(input: string): Promise<string> {
  const data = new TextEncoder().encode(input);
  const digest = await getSubtleCrypto().digest("SHA-256", data);
  return toHex(new Uint8Array(digest));
}

/** Canonical config hash: sha256(canonicalize(value)). */
export async function canonicalHash(value: unknown): Promise<string> {
  return sha256Hex(canonicalize(value));
}
