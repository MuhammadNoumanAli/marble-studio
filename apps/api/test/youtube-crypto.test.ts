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
  encryptToken,
  parseTokenEncryptionKey,
} from "../src/modules/youtube/token-crypto.js";

const KEY = Buffer.alloc(32, 7);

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
    expect(() => decryptToken("v2:a:b:c", KEY)).toThrow(/unsupported/);
    expect(() => decryptToken("not-encrypted", KEY)).toThrow(/unsupported/);
    expect(() => decryptToken("v1:bad:bad:bad", KEY)).toThrow(/malformed/);
    expect(() => encryptToken("", KEY)).toThrow(TokenCryptoError);
    expect(() => encryptToken("value", Buffer.alloc(16))).toThrow(TokenCryptoError);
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
