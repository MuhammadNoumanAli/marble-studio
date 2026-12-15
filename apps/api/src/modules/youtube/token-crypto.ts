import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";

/**
 * AES-256-GCM token encryption for YouTube OAuth credentials (docs/01 §1.4 D).
 * Stored format: `v1:<iv base64>:<auth tag base64>:<ciphertext base64>`.
 * The AAD is fixed so a token cannot be transplanted between fields or formats.
 */
export const TOKEN_ENCRYPTION_VERSION = "v1";
const IV_BYTES = 12;
const TAG_BYTES = 16;
const KEY_BYTES = 32;
const AAD = Buffer.from("marble-studio:youtube-token:v1", "utf8");

export class TokenCryptoError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "TokenCryptoError";
  }
}

/** Accepts a base64/base64url-encoded 32-byte key or a 64-character hex key. */
export function parseTokenEncryptionKey(raw: string | undefined): Buffer {
  const value = raw?.trim();
  if (!value) {
    throw new TokenCryptoError(
      "TOKEN_ENCRYPTION_KEY is not configured. Set a base64-encoded 32-byte key before connecting YouTube accounts.",
    );
  }
  if (/^[0-9a-fA-F]{64}$/.test(value)) {
    return Buffer.from(value, "hex");
  }
  if (!/^[A-Za-z0-9+/_-]+={0,2}$/.test(value)) {
    throw new TokenCryptoError(
      "TOKEN_ENCRYPTION_KEY must be a base64-encoded 32-byte key or a 64-character hex string.",
    );
  }
  const normalized = value.replace(/-/g, "+").replace(/_/g, "/");
  const key = Buffer.from(normalized, "base64");
  if (key.length !== KEY_BYTES) {
    throw new TokenCryptoError(
      `TOKEN_ENCRYPTION_KEY must decode to exactly ${KEY_BYTES} bytes (got ${key.length}).`,
    );
  }
  return key;
}

export function encryptToken(plaintext: string, key: Buffer): string {
  if (key.length !== KEY_BYTES) {
    throw new TokenCryptoError(`Token encryption requires a ${KEY_BYTES}-byte key.`);
  }
  if (typeof plaintext !== "string" || plaintext.length === 0) {
    throw new TokenCryptoError("Cannot encrypt an empty token.");
  }
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv("aes-256-gcm", key, iv, { authTagLength: TAG_BYTES });
  cipher.setAAD(AAD);
  const ciphertext = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return [
    TOKEN_ENCRYPTION_VERSION,
    iv.toString("base64"),
    tag.toString("base64"),
    ciphertext.toString("base64"),
  ].join(":");
}

export function decryptToken(encoded: string, key: Buffer): string {
  if (key.length !== KEY_BYTES) {
    throw new TokenCryptoError(`Token decryption requires a ${KEY_BYTES}-byte key.`);
  }
  const parts = encoded.split(":");
  if (parts.length !== 4 || parts[0] !== TOKEN_ENCRYPTION_VERSION) {
    throw new TokenCryptoError("Stored token has an unsupported encryption format.");
  }
  const ivPart = parts[1] ?? "";
  const tagPart = parts[2] ?? "";
  const ciphertextPart = parts[3] ?? "";
  const iv = Buffer.from(ivPart, "base64");
  const tag = Buffer.from(tagPart, "base64");
  const ciphertext = Buffer.from(ciphertextPart, "base64");
  if (iv.length !== IV_BYTES || tag.length !== TAG_BYTES || ciphertext.length === 0) {
    throw new TokenCryptoError("Stored token is malformed.");
  }
  try {
    const decipher = createDecipheriv("aes-256-gcm", key, iv, { authTagLength: TAG_BYTES });
    decipher.setAAD(AAD);
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString("utf8");
  } catch {
    throw new TokenCryptoError(
      "Stored token could not be decrypted; TOKEN_ENCRYPTION_KEY may have changed.",
    );
  }
}
