import { describe, expect, it, vi } from "vitest";
import { scrypt } from "node:crypto";
import { hashPassword, verifyPassword } from "../../src/server/security/credentials";

vi.mock("node:crypto", async (importOriginal) => {
  const original = await importOriginal<typeof import("node:crypto")>();
  return { ...original, scrypt: vi.fn(original.scrypt) };
});

describe("password credentials", () => {
  it("stores an individual scrypt hash and verifies only the matching password", async () => {
    const password = "correct horse battery staple";
    const firstHash = await hashPassword(password);
    const secondHash = await hashPassword(password);

    expect(firstHash).toMatch(/^scrypt\$32768\$8\$1\$/);
    expect(firstHash).not.toContain(password);
    expect(firstHash).not.toBe(secondHash);
    await expect(verifyPassword(password, firstHash)).resolves.toBe(true);
    await expect(verifyPassword("wrong password", firstHash)).resolves.toBe(false);
    await expect(verifyPassword(password, "invalid")).resolves.toBe(false);
  });

  it("rejects passwords outside the configured length bounds", async () => {
    await expect(hashPassword("short")).rejects.toThrow(/12/);
    await expect(hashPassword("x".repeat(257))).rejects.toThrow(/256/);
  });

  it("rejects an oversized login password before running scrypt", async () => {
    const encoded = await hashPassword("correct horse battery staple");
    vi.mocked(scrypt).mockClear();
    await expect(verifyPassword("x".repeat(1025), encoded)).resolves.toBe(false);
    expect(scrypt).not.toHaveBeenCalled();
  });
});
