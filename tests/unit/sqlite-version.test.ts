import { describe, expect, it } from "vitest";

describe("SQLite WAL reset compatibility", () => {
  it("accepts only numeric releases at or above 3.51.3", async () => {
    const { supportsWALResetFix } = await import("../../src/server/database/sqlite-version");

    expect(supportsWALResetFix("3.51.2")).toBe(false);
    expect(supportsWALResetFix("3.51.3")).toBe(true);
    expect(supportsWALResetFix("3.52.0")).toBe(true);
    expect(supportsWALResetFix("not-a-version")).toBe(false);
  });
});
