import { describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import { resolve } from "node:path";

const validator = resolve("install/validate-app-origin.mjs");

describe("Proxmox installer origin validation", () => {
  it("accepts a canonical HTTPS origin", () => {
    expect(execFileSync(process.execPath, [validator, "https://reports.example.com:8443"], { encoding: "utf8" }).trim())
      .toBe("https://reports.example.com:8443");
  });

  it.each([
    "http://reports.example.com",
    "https://reports.example.com/setup",
    "https://user:password@reports.example.com",
    "not a URL",
  ])("rejects an unsafe or non-origin URL: %s", (value) => {
    expect(() => execFileSync(process.execPath, [validator, value])).toThrow();
  });
});
