import { describe, expect, it } from "vitest";
import { decryptSecret, encryptSecret } from "../../src/server/security/encryption";

describe("credential encryption", () => {
  it("round-trips with authenticated encryption without storing plaintext", () => {
    const key = Buffer.alloc(32, 23);
    const plaintext = "synthetic-biotime-password";
    const encrypted = encryptSecret(plaintext, key);

    expect(JSON.stringify(encrypted)).not.toContain(plaintext);
    expect(decryptSecret(encrypted, key)).toBe(plaintext);
  });

  it("rejects tampering and a different key", () => {
    const encrypted = encryptSecret("synthetic-secret", Buffer.alloc(32, 23));
    const tampered = { ...encrypted, tag: Buffer.alloc(16, 99).toString("base64url") };

    expect(() => decryptSecret(tampered, Buffer.alloc(32, 23))).toThrow();
    expect(() => decryptSecret(encrypted, Buffer.alloc(32, 24))).toThrow();
  });

  it("requires a 32-byte deployment key", async () => {
    const { readCredentialEncryptionKey } = await import("../../src/server/security/encryption");
    expect(() => readCredentialEncryptionKey("too-short")).toThrow(/32 bytes/i);
  });
});
