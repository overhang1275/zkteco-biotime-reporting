import { describe, expect, it } from "vitest";
import { hasPermission } from "../../src/server/auth/permissions";

describe("role permissions", () => {
  it("limits viewer and operator to their reporting tasks", () => {
    expect(hasPermission("viewer", "attendance:read")).toBe(true);
    expect(hasPermission("viewer", "reports:create")).toBe(false);
    expect(hasPermission("operator", "reports:create")).toBe(true);
    expect(hasPermission("operator", "users:manage")).toBe(false);
    expect(hasPermission("admin", "users:manage")).toBe(true);
  });
});
