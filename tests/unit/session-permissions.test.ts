import { describe, expect, it } from "vitest";
import { AuthorizationError, requirePermission } from "../../src/server/auth/session";

describe("server session authorization", () => {
  it("rejects anonymous sessions and sessions without a current principal", () => {
    expect(() => requirePermission(null, "attendance:read")).toThrowError(AuthorizationError);
    expect(() => requirePermission({ expires: "later" }, "attendance:read")).toThrowError(AuthorizationError);
  });

  it("enforces permissions centrally and returns only the principal", () => {
    const viewer = { expires: "later", user: { id: "user-1", name: "Consulta", role: "viewer" as const, sessionVersion: 0 } };
    expect(requirePermission(viewer, "attendance:read")).toMatchObject({ id: "user-1", role: "viewer" });
    expect(() => requirePermission(viewer, "reports:create")).toThrowError(AuthorizationError);
    try {
      requirePermission(viewer, "reports:create");
    } catch (error) {
      expect(error).toMatchObject({ status: 403 });
    }
  });
});
