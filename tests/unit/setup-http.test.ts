import { describe, expect, it } from "vitest";
import { SetupRequestError, setupError } from "../../src/server/auth/setup-http";

describe("setup HTTP errors", () => {
  it("keeps request errors distinct from internal failures without exposing details", async () => {
    expect(setupError(new SetupRequestError(400)).status).toBe(400);
    expect(setupError(new SetupRequestError(413)).status).toBe(413);
    const response = setupError(new Error("sqlite disk is full"));
    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({ error: "No se pudo guardar la configuración." });
  });
});
