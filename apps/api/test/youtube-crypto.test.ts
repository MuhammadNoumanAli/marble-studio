import { describe, expect, it } from "vitest";
import {
  GoogleApiError,
  categorizeGoogleError,
  describeGoogleError,
  isRetryableGoogleError,
  parseGoogleError,
} from "../src/modules/youtube/google-errors.js";
import {
  TokenCryptoError,
  decryptToken,
  decryptWithKeyring,
  encryptToken,
  encryptWithKeyring,
  parseTokenEncryptionKey,
  parseTokenKeyring,
  storedTokenKeyId,
} from "../src/modules/youtube/token-crypto.js";

const KEY = Buffer.alloc(32, 7);
const SECOND_KEY = Buffer.alloc(32, 9);

describe("YouTube token encryption", () => {
  it("parses base64, base64url and hex 32-byte keys and rejects bad keys", () => {
    const base64 = KEY.toString("base64");
    expect(parseTokenEncryptionKey(base64).equals(KEY)).toBe(true);
    expect(parseTokenEncryptionKey(KEY.toString("base64url")).equals(KEY)).toBe(true);
    expect(parseTokenEncryptionKey(KEY.toString("hex")).equals(KEY)).toBe(true);
    expect(() => parseTokenEncryptionKey(undefined)).toThrow(TokenCryptoError);
    expect(() => parseTokenEncryptionKey("   ")).toThrow(TokenCryptoError);
    expect(() => parseTokenEncryptionKey("base64-encoded-32-bytes")).toThrow(TokenCryptoError);
    expect(() => parseTokenEncryptionKey(Buffer.alloc(16, 1).toString("base64"))).toThrow(
      /exactly 32 bytes/,
    );
    expect(() => parseTokenEncryptionKey("not base64 !!!!")).toThrow(TokenCryptoError);
  });

  it("encrypts with AES-256-GCM using a fresh IV and decrypts round-trip", () => {
    const first = encryptToken("secret-refresh-token", KEY);
    const second = encryptToken("secret-refresh-token", KEY);
    expect(first).not.toBe(second);
    expect(first).not.toContain("secret-refresh-token");
    const parts = first.split(":");
    expect(parts).toHaveLength(4);
    expect(parts[0]).toBe("v1");
    expect(Buffer.from(parts[1] ?? "", "base64")).toHaveLength(12);
    expect(Buffer.from(parts[2] ?? "", "base64")).toHaveLength(16);
    expect(decryptToken(first, KEY)).toBe("secret-refresh-token");
    expect(decryptToken(second, KEY)).toBe("secret-refresh-token");
  });

  it("fails closed on tampered ciphertext, wrong key, bad format or empty plaintext", () => {
    const encrypted = encryptToken("access-token-value", KEY);
    const parts = encrypted.split(":");
    const flippedCiphertext = Buffer.from(parts[3] ?? "", "base64");
    flippedCiphertext[0] = (flippedCiphertext[0] ?? 0) ^ 0xff;
    const tampered = [parts[0], parts[1], parts[2], flippedCiphertext.toString("base64")].join(":");
    expect(() => decryptToken(tampered, KEY)).toThrow(/could not be decrypted/);
    expect(() => decryptToken(encrypted, Buffer.alloc(32, 9))).toThrow(TokenCryptoError);
    expect(() => decryptToken("v2:a:b:c", KEY)).toThrow(/malformed/);
    expect(() => decryptToken("not-encrypted", KEY)).toThrow(/unsupported/);
    expect(() => decryptToken("v1:bad:bad:bad", KEY)).toThrow(/malformed/);
    expect(() => encryptToken("", KEY)).toThrow(TokenCryptoError);
    expect(() => encryptToken("value", Buffer.alloc(16))).toThrow(TokenCryptoError);
  });
});

describe("YouTube token encryption keyring", () => {
  it("parses legacy, pair-list and JSON keyrings and enforces active key rules", () => {
    const legacy = parseTokenKeyring({ legacyKey: KEY.toString("base64") });
    expect(legacy.activeKeyId).toBe("default");
    expect([...legacy.keys.keys()]).toEqual(["default"]);
    expect(legacy.legacyV1Key?.equals(KEY)).toBe(true);

    const pairList = parseTokenKeyring({
      keys: `k1:${KEY.toString("base64")}, k2:${SECOND_KEY.toString("hex")}`,
      activeKeyId: "k2",
    });
    expect(pairList.activeKeyId).toBe("k2");
    expect(pairList.keys.get("k1")?.equals(KEY)).toBe(true);
    expect(pairList.keys.get("k2")?.equals(SECOND_KEY)).toBe(true);

    const json = parseTokenKeyring({
      keys: JSON.stringify({
        "2026-a": KEY.toString("base64url"),
        "2026-b": SECOND_KEY.toString("base64"),
      }),
      activeKeyId: "2026-b",
    });
    expect(json.activeKeyId).toBe("2026-b");
    expect(json.keys.get("2026-a")?.equals(KEY)).toBe(true);

    const withLegacy = parseTokenKeyring({
      legacyKey: KEY.toString("base64"),
      keys: `new:${SECOND_KEY.toString("base64")}`,
      activeKeyId: "new",
    });
    expect(withLegacy.legacyV1Key?.equals(KEY)).toBe(true);
    expect(withLegacy.keys.has("default")).toBe(true);

    expect(() => parseTokenKeyring({})).toThrow(/not configured/);
    expect(() =>
      parseTokenKeyring({
        keys: `a:${KEY.toString("base64")},b:${SECOND_KEY.toString("base64")}`,
      }),
    ).toThrow(/ACTIVE_KEY_ID/);
    expect(() =>
      parseTokenKeyring({
        keys: `a:${KEY.toString("base64")}`,
        activeKeyId: "missing",
      }),
    ).toThrow(/not present/);
    expect(() =>
      parseTokenKeyring({
        legacyKey: KEY.toString("base64"),
        keys: `default:${SECOND_KEY.toString("base64")}`,
        activeKeyId: "default",
      }),
    ).toThrow(/conflicts/);
    expect(() =>
      parseTokenKeyring({
        keys: "bad id:not-a-key",
        activeKeyId: "bad id",
      }),
    ).toThrow(/invalid/);
    expect(() =>
      parseTokenKeyring({
        keys: `dup:${KEY.toString("base64")},dup:${SECOND_KEY.toString("base64")}`,
        activeKeyId: "dup",
      }),
    ).toThrow(/more than once/);
    expect(() => parseTokenKeyring({ keys: "not-json-object", activeKeyId: "x" })).toThrow(
      /keyId:key/,
    );
  });

  it("encrypts with the active key and decrypts historical keys with the bound context", () => {
    const keyring = parseTokenKeyring({
      keys: `old:${KEY.toString("base64")},new:${SECOND_KEY.toString("base64")}`,
      activeKeyId: "new",
    });
    const encrypted = encryptWithKeyring("refresh-secret", keyring, "youtube-token");
    expect(encrypted.startsWith("v2:new:")).toBe(true);
    expect(encrypted.split(":")).toHaveLength(5);
    expect(encrypted).not.toContain("refresh-secret");
    expect(storedTokenKeyId(encrypted)).toBe("new");
    expect(decryptWithKeyring(encrypted, keyring, "youtube-token")).toBe("refresh-secret");
    expect(() => decryptWithKeyring(encrypted, keyring, "youtube-upload-session")).toThrow(
      /could not be decrypted/,
    );
    expect(() => decryptWithKeyring(encrypted, keyring, "other-context" as never)).toThrow(
      /Unsupported encryption context/,
    );
    const session = encryptWithKeyring(
      "https://upload.example/session",
      keyring,
      "youtube-upload-session",
    );
    expect(decryptWithKeyring(session, keyring, "youtube-upload-session")).toBe(
      "https://upload.example/session",
    );
    expect(() => decryptWithKeyring(session, keyring, "youtube-token")).toThrow(
      /could not be decrypted/,
    );
    expect(() => decryptToken(session, SECOND_KEY)).toThrow(/could not be decrypted/);

    // The active key rotates while an older key still decrypts its ciphertext.
    const older = encryptWithKeyring("older", { ...keyring, activeKeyId: "old" }, "youtube-token");
    expect(storedTokenKeyId(older)).toBe("old");
    expect(decryptWithKeyring(older, keyring, "youtube-token")).toBe("older");
    expect(decryptToken(encrypted, SECOND_KEY)).toBe("refresh-secret");
    expect(decryptToken(older, KEY)).toBe("older");
  });

  it("decrypts legacy v1 ciphertext with the keyring and reports missing historical keys", () => {
    const legacyCiphertext = encryptToken("legacy-refresh-token", KEY);
    expect(storedTokenKeyId(legacyCiphertext)).toBeNull();
    const keyring = parseTokenKeyring({
      legacyKey: KEY.toString("base64"),
      keys: `new:${SECOND_KEY.toString("base64")}`,
      activeKeyId: "new",
    });
    expect(decryptWithKeyring(legacyCiphertext, keyring, "youtube-token")).toBe(
      "legacy-refresh-token",
    );
    expect(() => decryptWithKeyring(legacyCiphertext, keyring, "youtube-upload-session")).toThrow(
      /only valid for YouTube token/,
    );

    const withoutLegacy = parseTokenKeyring({
      keys: `new:${SECOND_KEY.toString("base64")}`,
      activeKeyId: "new",
    });
    expect(() => decryptWithKeyring(legacyCiphertext, withoutLegacy)).toThrow(/legacy v1/);
    expect(() => decryptWithKeyring(legacyCiphertext, withoutLegacy)).toThrow(/original/);

    const encryptedWithOld = encryptWithKeyring(
      "value",
      parseTokenKeyring({ keys: `old:${KEY.toString("base64")}`, activeKeyId: "old" }),
    );
    expect(() => decryptWithKeyring(encryptedWithOld, withoutLegacy)).toThrow(
      /encrypted with key "old", which is not configured/,
    );
    expect(() => decryptWithKeyring(encryptedWithOld, withoutLegacy)).toThrow(
      /Add the historical key/,
    );
    const wrongKey = parseTokenKeyring({
      keys: `old:${SECOND_KEY.toString("base64")}`,
      activeKeyId: "old",
    });
    expect(() => decryptWithKeyring(encryptedWithOld, wrongKey)).toThrow(
      /could not be decrypted with key "old"/,
    );
    expect(() => decryptWithKeyring("v2:old:bad:bad", keyring)).toThrow(/malformed/);
    expect(() => decryptWithKeyring("v2:bad id:a:b:c", keyring)).toThrow(
      /invalid encryption key id/,
    );
    expect(() => decryptWithKeyring("v3:a:b", keyring)).toThrow(/unsupported/);
    expect(() => encryptWithKeyring("", keyring)).toThrow(TokenCryptoError);
    expect(() => encryptWithKeyring("value", { ...keyring, activeKeyId: "missing" })).toThrow(
      /not available/,
    );
  });
});

describe("Google error parsing", () => {
  it("extracts reasons and messages from OAuth and YouTube error bodies", () => {
    expect(
      parseGoogleError(400, JSON.stringify({ error: "invalid_grant", error_description: "Bad" })),
    ).toEqual({ status: 400, reason: "invalid_grant", message: "Bad" });
    expect(
      parseGoogleError(
        403,
        JSON.stringify({
          error: {
            code: 403,
            message: "Quota max",
            errors: [{ reason: "quotaExceeded", message: "Quota max" }],
          },
        }),
      ),
    ).toEqual({ status: 403, reason: "quotaExceeded", message: "Quota max" });
    expect(parseGoogleError(502, "<html>bad gateway</html>")).toEqual({
      status: 502,
      reason: null,
      message: "Google API request failed with HTTP 502",
    });
  });

  it("classifies retryable and non-retryable conditions with clear messages", () => {
    expect(categorizeGoogleError(403, "quotaExceeded")).toBe("quota");
    expect(categorizeGoogleError(403, "dailyLimitExceeded")).toBe("quota");
    expect(categorizeGoogleError(403, "userRateLimitExceeded")).toBe("rate_limit");
    expect(categorizeGoogleError(429, null)).toBe("rate_limit");
    expect(categorizeGoogleError(401, null)).toBe("auth");
    expect(categorizeGoogleError(500, null)).toBe("server");
    expect(isRetryableGoogleError(503, null)).toBe(true);
    expect(isRetryableGoogleError(429, null)).toBe(true);
    expect(isRetryableGoogleError(403, "quotaExceeded")).toBe(false);
    expect(isRetryableGoogleError(400, "invalid")).toBe(false);
    expect(describeGoogleError(403, "quotaExceeded", "ignored")).toMatch(/quota exceeded/i);
    expect(describeGoogleError(403, null, "Daily Limit Exceeded")).toMatch(/daily.?limit|quota/i);
    expect(describeGoogleError(401, null, "Invalid Credentials")).toMatch(/Reconnect/i);
    const quota = new GoogleApiError(
      403,
      JSON.stringify({ error: { message: "Quota", errors: [{ reason: "quotaExceeded" }] } }),
    );
    expect(quota.retryable).toBe(false);
    expect(quota.requiresReauth).toBe(false);
    expect(quota.safeMessage).toContain("YouTube API quota exceeded");
    expect(quota.message).not.toContain("Bearer");
    const auth = new GoogleApiError(
      401,
      JSON.stringify({
        error: { message: "Invalid Credentials", errors: [{ reason: "authError" }] },
      }),
    );
    expect(auth.requiresReauth).toBe(true);
    expect(auth.retryable).toBe(false);
    const server = new GoogleApiError(503, "<html>unavailable</html>");
    expect(server.retryable).toBe(true);
    expect(server.safeMessage).toMatch(/temporarily unavailable/);
  });
});
