import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";

/**
 * AES-256-GCM encryption for YouTube OAuth credentials and resumable upload
 * session URLs (docs/01 §1.4 D, docs/phase-10.1-hardening.md).
 *
 * Legacy format (v1, tokens only):
 *   `v1:<iv base64>:<auth tag base64>:<ciphertext base64>`
 *   AAD: `marble-studio:youtube-token:v1`
 *
 * Keyring format (v2, tokens and upload sessions):
 *   `v2:<keyId>:<iv base64>:<auth tag base64>:<ciphertext base64>`
 *   AAD: `marble-studio:<context>:v2:<keyId>`
 *
 * The context in the AAD prevents ciphertext from being transplanted between
 * token fields and upload session URIs (or between stores), and the key id
 * allows multiple historical keys to decrypt while one active key encrypts.
 */
export const TOKEN_ENCRYPTION_VERSION = "v1";
export const TOKEN_KEYRING_VERSION = "v2";
export const DEFAULT_TOKEN_KEY_ID = "default";
export const TOKEN_KEY_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const IV_BYTES = 12;
const TAG_BYTES = 16;
const KEY_BYTES = 32;
const LEGACY_AAD = Buffer.from("marble-studio:youtube-token:v1", "utf8");

export type TokenCryptoContext = "youtube-token" | "youtube-upload-session";

const SUPPORTED_CONTEXTS: ReadonlySet<string> = new Set<TokenCryptoContext>([
  "youtube-token",
  "youtube-upload-session",
]);

export class TokenCryptoError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "TokenCryptoError";
  }
}

export interface TokenKeyring {
  readonly activeKeyId: string;
  readonly keys: ReadonlyMap<string, Buffer>;
  /** Key used for legacy v1 token ciphertext, when historical key material is available. */
  readonly legacyV1Key: Buffer | null;
}

function parseKeyMaterial(raw: string, label: string): Buffer {
  const value = raw.trim();
  if (!value) {
    throw new TokenCryptoError(`${label} is not configured.`);
  }
  if (/^[0-9a-fA-F]{64}$/.test(value)) {
    return Buffer.from(value, "hex");
  }
  if (!/^[A-Za-z0-9+/_-]+={0,2}$/.test(value)) {
    throw new TokenCryptoError(
      `${label} must be a base64-encoded 32-byte key or a 64-character hex string.`,
    );
  }
  const normalized = value.replace(/-/g, "+").replace(/_/g, "/");
  const key = Buffer.from(normalized, "base64");
  if (key.length !== KEY_BYTES) {
    throw new TokenCryptoError(
      `${label} must decode to exactly ${KEY_BYTES} bytes (got ${key.length}).`,
    );
  }
  return key;
}

/** Accepts a base64/base64url-encoded 32-byte key or a 64-character hex key. */
export function parseTokenEncryptionKey(raw: string | undefined): Buffer {
  const value = raw?.trim();
  if (!value) {
    throw new TokenCryptoError(
      "TOKEN_ENCRYPTION_KEY is not configured. Set a base64-encoded 32-byte key before connecting YouTube accounts.",
    );
  }
  return parseKeyMaterial(value, "TOKEN_ENCRYPTION_KEY");
}

function parseKeyringEntries(raw: string): Map<string, Buffer> {
  const trimmed = raw.trim();
  if (!trimmed) {
    return new Map();
  }
  const entries = new Map<string, Buffer>();
  const addEntry = (keyIdRaw: string, materialRaw: string): void => {
    const keyId = keyIdRaw.trim();
    if (!TOKEN_KEY_ID_PATTERN.test(keyId)) {
      throw new TokenCryptoError(
        `Encryption key id "${keyId}" is invalid. Use 1-64 letters, digits, dots, underscores or hyphens starting with a letter or digit.`,
      );
    }
    if (entries.has(keyId)) {
      throw new TokenCryptoError(`Encryption key id "${keyId}" is configured more than once.`);
    }
    entries.set(keyId, parseKeyMaterial(materialRaw, `TOKEN_ENCRYPTION_KEYS key "${keyId}"`));
  };

  if (trimmed.startsWith("{")) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      throw new TokenCryptoError(
        "TOKEN_ENCRYPTION_KEYS is not valid JSON. Use a JSON object or comma-separated keyId:key pairs.",
      );
    }
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      throw new TokenCryptoError("TOKEN_ENCRYPTION_KEYS must be a JSON object of keyId to key.");
    }
    for (const [keyId, material] of Object.entries(parsed as Record<string, unknown>)) {
      if (typeof material !== "string") {
        throw new TokenCryptoError(
          `TOKEN_ENCRYPTION_KEYS key "${keyId}" must be a base64 or hex key string.`,
        );
      }
      addEntry(keyId, material);
    }
    if (entries.size === 0) {
      throw new TokenCryptoError("TOKEN_ENCRYPTION_KEYS does not contain any keys.");
    }
    return entries;
  }

  for (const segment of trimmed.split(/[,\n]/)) {
    const pair = segment.trim();
    if (!pair) {
      continue;
    }
    const separator = pair.indexOf(":");
    if (separator <= 0 || separator === pair.length - 1) {
      throw new TokenCryptoError('TOKEN_ENCRYPTION_KEYS entries must use the "keyId:key" format.');
    }
    addEntry(pair.slice(0, separator), pair.slice(separator + 1));
  }
  if (entries.size === 0) {
    throw new TokenCryptoError("TOKEN_ENCRYPTION_KEYS does not contain any keys.");
  }
  return entries;
}

/**
 * Builds the encryption keyring from environment values.
 * - TOKEN_ENCRYPTION_KEYS: JSON object or comma/newline separated `keyId:key` pairs.
 * - TOKEN_ENCRYPTION_ACTIVE_KEY_ID: key used for new ciphertext (required when >1 key).
 * - TOKEN_ENCRYPTION_KEY: legacy single key; maps to key id "default" and decrypts v1.
 */
export function parseTokenKeyring(input: {
  legacyKey?: string;
  keys?: string;
  activeKeyId?: string;
}): TokenKeyring {
  const legacyRaw = input.legacyKey?.trim() ?? "";
  const keysRaw = input.keys?.trim() ?? "";
  const activeRaw = input.activeKeyId?.trim() ?? "";
  let legacyKey: Buffer | null = null;
  if (legacyRaw) {
    legacyKey = parseTokenEncryptionKey(legacyRaw);
  }
  const keys = keysRaw ? parseKeyringEntries(keysRaw) : new Map<string, Buffer>();
  if (legacyKey) {
    const existing = keys.get(DEFAULT_TOKEN_KEY_ID);
    if (existing && !existing.equals(legacyKey)) {
      throw new TokenCryptoError(
        `TOKEN_ENCRYPTION_KEYS key "${DEFAULT_TOKEN_KEY_ID}" conflicts with the existing TOKEN_ENCRYPTION_KEY. Give the legacy key a distinct id or use the same key material.`,
      );
    }
    if (!existing) {
      keys.set(DEFAULT_TOKEN_KEY_ID, legacyKey);
    }
  }
  if (keys.size === 0) {
    throw new TokenCryptoError(
      "YouTube token encryption is not configured. Set TOKEN_ENCRYPTION_KEY or TOKEN_ENCRYPTION_KEYS before connecting YouTube accounts.",
    );
  }
  let activeKeyId: string;
  if (activeRaw) {
    if (!TOKEN_KEY_ID_PATTERN.test(activeRaw)) {
      throw new TokenCryptoError(
        `TOKEN_ENCRYPTION_ACTIVE_KEY_ID "${activeRaw}" is invalid. Use 1-64 letters, digits, dots, underscores or hyphens starting with a letter or digit.`,
      );
    }
    if (!keys.has(activeRaw)) {
      throw new TokenCryptoError(
        `TOKEN_ENCRYPTION_ACTIVE_KEY_ID "${activeRaw}" is not present in TOKEN_ENCRYPTION_KEYS.`,
      );
    }
    activeKeyId = activeRaw;
  } else if (keys.size === 1) {
    activeKeyId = [...keys.keys()][0]!;
  } else {
    throw new TokenCryptoError(
      "TOKEN_ENCRYPTION_ACTIVE_KEY_ID must be set when TOKEN_ENCRYPTION_KEYS contains more than one key.",
    );
  }
  const legacyV1Key = legacyKey ?? keys.get(DEFAULT_TOKEN_KEY_ID) ?? keys.get("legacy") ?? null;
  return { activeKeyId, keys, legacyV1Key };
}

/** Returns the key id of a v2 ciphertext, or null for legacy v1 / malformed input. */
export function storedTokenKeyId(encoded: string): string | null {
  const parts = encoded.split(":");
  if (parts.length !== 5 || parts[0] !== TOKEN_KEYRING_VERSION) {
    return null;
  }
  const keyId = parts[1] ?? "";
  return TOKEN_KEY_ID_PATTERN.test(keyId) ? keyId : null;
}

function assertContext(context: string): asserts context is TokenCryptoContext {
  if (!SUPPORTED_CONTEXTS.has(context)) {
    throw new TokenCryptoError(`Unsupported encryption context "${context}".`);
  }
}

function keyringAad(context: TokenCryptoContext, keyId: string): Buffer {
  return Buffer.from(`marble-studio:${context}:v2:${keyId}`, "utf8");
}

function decryptParts(
  key: Buffer,
  iv: Buffer,
  tag: Buffer,
  ciphertext: Buffer,
  aad: Buffer,
  failureMessage: string,
): string {
  try {
    const decipher = createDecipheriv("aes-256-gcm", key, iv, { authTagLength: TAG_BYTES });
    decipher.setAAD(aad);
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString("utf8");
  } catch {
    throw new TokenCryptoError(failureMessage);
  }
}

/** Legacy v1 token encryption helper retained for compatibility and low-level tests. */
export function encryptToken(plaintext: string, key: Buffer): string {
  if (key.length !== KEY_BYTES) {
    throw new TokenCryptoError(`Token encryption requires a ${KEY_BYTES}-byte key.`);
  }
  if (typeof plaintext !== "string" || plaintext.length === 0) {
    throw new TokenCryptoError("Cannot encrypt an empty token.");
  }
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv("aes-256-gcm", key, iv, { authTagLength: TAG_BYTES });
  cipher.setAAD(LEGACY_AAD);
  const ciphertext = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return [
    TOKEN_ENCRYPTION_VERSION,
    iv.toString("base64"),
    tag.toString("base64"),
    ciphertext.toString("base64"),
  ].join(":");
}

/**
 * Encrypts with the keyring's active key using a context-bound AAD.
 * Production code uses this; `encryptToken` only produces legacy v1 values.
 */
export function encryptWithKeyring(
  plaintext: string,
  keyring: TokenKeyring,
  context: TokenCryptoContext = "youtube-token",
): string {
  assertContext(context);
  if (typeof plaintext !== "string" || plaintext.length === 0) {
    throw new TokenCryptoError("Cannot encrypt an empty value.");
  }
  const key = keyring.keys.get(keyring.activeKeyId);
  if (!key) {
    throw new TokenCryptoError(
      `Active encryption key "${keyring.activeKeyId}" is not available in the keyring.`,
    );
  }
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv("aes-256-gcm", key, iv, { authTagLength: TAG_BYTES });
  cipher.setAAD(keyringAad(context, keyring.activeKeyId));
  const ciphertext = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return [
    TOKEN_KEYRING_VERSION,
    keyring.activeKeyId,
    iv.toString("base64"),
    tag.toString("base64"),
    ciphertext.toString("base64"),
  ].join(":");
}

export function decryptWithKeyring(
  encoded: string,
  keyring: TokenKeyring,
  context: TokenCryptoContext = "youtube-token",
): string {
  assertContext(context);
  const parts = encoded.split(":");
  if (parts[0] === TOKEN_ENCRYPTION_VERSION) {
    if (context !== "youtube-token") {
      throw new TokenCryptoError(
        "Legacy v1 ciphertext is only valid for YouTube token encryption.",
      );
    }
    if (parts.length !== 4) {
      throw new TokenCryptoError("Stored token is malformed.");
    }
    if (!keyring.legacyV1Key) {
      throw new TokenCryptoError(
        "Stored token uses the legacy v1 encryption format, but no legacy key is configured. Keep the original TOKEN_ENCRYPTION_KEY to decrypt it.",
      );
    }
    const iv = Buffer.from(parts[1] ?? "", "base64");
    const tag = Buffer.from(parts[2] ?? "", "base64");
    const ciphertext = Buffer.from(parts[3] ?? "", "base64");
    if (iv.length !== IV_BYTES || tag.length !== TAG_BYTES || ciphertext.length === 0) {
      throw new TokenCryptoError("Stored token is malformed.");
    }
    return decryptParts(
      keyring.legacyV1Key,
      iv,
      tag,
      ciphertext,
      LEGACY_AAD,
      "Stored token could not be decrypted; the legacy TOKEN_ENCRYPTION_KEY may have changed.",
    );
  }
  if (parts[0] === TOKEN_KEYRING_VERSION) {
    if (parts.length !== 5) {
      throw new TokenCryptoError("Stored value is malformed.");
    }
    const keyId = parts[1] ?? "";
    if (!TOKEN_KEY_ID_PATTERN.test(keyId)) {
      throw new TokenCryptoError("Stored value has an invalid encryption key id.");
    }
    const key = keyring.keys.get(keyId);
    if (!key) {
      throw new TokenCryptoError(
        `Stored value was encrypted with key "${keyId}", which is not configured. Add the historical key to TOKEN_ENCRYPTION_KEYS to decrypt it.`,
      );
    }
    const iv = Buffer.from(parts[2] ?? "", "base64");
    const tag = Buffer.from(parts[3] ?? "", "base64");
    const ciphertext = Buffer.from(parts[4] ?? "", "base64");
    if (iv.length !== IV_BYTES || tag.length !== TAG_BYTES || ciphertext.length === 0) {
      throw new TokenCryptoError("Stored value is malformed.");
    }
    return decryptParts(
      key,
      iv,
      tag,
      ciphertext,
      keyringAad(context, keyId),
      `Stored value could not be decrypted with key "${keyId}".`,
    );
  }
  throw new TokenCryptoError("Stored value has an unsupported encryption format.");
}

/**
 * Single-key compatibility helper used by older tests and tooling. Production
 * code decrypts through the keyring. Supports legacy v1 and v2 token envelopes
 * with the supplied key material.
 */
export function decryptToken(encoded: string, key: Buffer): string {
  if (key.length !== KEY_BYTES) {
    throw new TokenCryptoError(`Token decryption requires a ${KEY_BYTES}-byte key.`);
  }
  const parts = encoded.split(":");
  if (parts[0] === TOKEN_ENCRYPTION_VERSION) {
    if (parts.length !== 4) {
      throw new TokenCryptoError("Stored token has an unsupported encryption format.");
    }
    const iv = Buffer.from(parts[1] ?? "", "base64");
    const tag = Buffer.from(parts[2] ?? "", "base64");
    const ciphertext = Buffer.from(parts[3] ?? "", "base64");
    if (iv.length !== IV_BYTES || tag.length !== TAG_BYTES || ciphertext.length === 0) {
      throw new TokenCryptoError("Stored token is malformed.");
    }
    return decryptParts(
      key,
      iv,
      tag,
      ciphertext,
      LEGACY_AAD,
      "Stored token could not be decrypted; TOKEN_ENCRYPTION_KEY may have changed.",
    );
  }
  if (parts[0] === TOKEN_KEYRING_VERSION) {
    if (parts.length !== 5) {
      throw new TokenCryptoError("Stored value is malformed.");
    }
    const keyId = parts[1] ?? "";
    if (!TOKEN_KEY_ID_PATTERN.test(keyId)) {
      throw new TokenCryptoError("Stored value has an invalid encryption key id.");
    }
    const iv = Buffer.from(parts[2] ?? "", "base64");
    const tag = Buffer.from(parts[3] ?? "", "base64");
    const ciphertext = Buffer.from(parts[4] ?? "", "base64");
    if (iv.length !== IV_BYTES || tag.length !== TAG_BYTES || ciphertext.length === 0) {
      throw new TokenCryptoError("Stored value is malformed.");
    }
    return decryptParts(
      key,
      iv,
      tag,
      ciphertext,
      keyringAad("youtube-token", keyId),
      `Stored value could not be decrypted with key "${keyId}".`,
    );
  }
  throw new TokenCryptoError("Stored token has an unsupported encryption format.");
}
