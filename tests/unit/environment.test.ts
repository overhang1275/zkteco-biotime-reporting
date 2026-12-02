import { afterEach, describe, expect, it } from "vitest";
import { canonicalRedirect, isSameOriginRequest, readAppOrigin, readRequiredSecret } from "../../src/server/security/environment";

const environment = process.env as Record<string, string | undefined>;
const original = { appOrigin: environment.APP_ORIGIN, nodeEnv: environment.NODE_ENV };

afterEach(() => {
  if (original.appOrigin === undefined) delete environment.APP_ORIGIN;
  else environment.APP_ORIGIN = original.appOrigin;
  if (original.nodeEnv === undefined) delete environment.NODE_ENV;
  else environment.NODE_ENV = original.nodeEnv;
});

describe("server environment", () => {
  it("requires a canonical HTTPS origin in production", () => {
    environment.NODE_ENV = "production";
    environment.APP_ORIGIN = "http://reporting.example.test";
    expect(() => readAppOrigin()).toThrow(/HTTPS/i);
    environment.APP_ORIGIN = "https://reporting.example.test";
    expect(readAppOrigin().origin).toBe("https://reporting.example.test");
  });

  it("rejects cross-origin setup mutations", () => {
    environment.NODE_ENV = "development";
    environment.APP_ORIGIN = "http://localhost:3000";
    expect(isSameOriginRequest(new Request("http://localhost:3000/api/setup", { headers: { origin: "http://localhost:3000" } }))).toBe(true);
    expect(isSameOriginRequest(new Request("http://localhost:3000/api/setup", { headers: { origin: "https://other.example" } }))).toBe(false);
    expect(isSameOriginRequest(new Request("http://localhost:3000/api/setup"))).toBe(false);
  });

  it("redirects host aliases to the configured canonical origin", () => {
    environment.APP_ORIGIN = "http://127.0.0.1:3108";
    expect(canonicalRedirect(new Headers({ host: "localhost:3108" }), "/login"))
      .toBe("http://127.0.0.1:3108/login");
    expect(canonicalRedirect(new Headers({ host: "127.0.0.1:3108" }), "/login"))
      .toBeNull();
    expect(canonicalRedirect(new Headers({ "x-forwarded-host": "reporting.example.test", "x-forwarded-proto": "https" }), "/setup"))
      .toBe("http://127.0.0.1:3108/setup");
  });

  it("requires deployment secrets with a minimum byte length", () => {
    environment.TEST_SECRET = "short";
    expect(() => readRequiredSecret("TEST_SECRET")).toThrow(/32 bytes/i);
    environment.TEST_SECRET = "0123456789abcdef0123456789abcdef";
    expect(readRequiredSecret("TEST_SECRET")).toBe(environment.TEST_SECRET);
    delete environment.TEST_SECRET;
  });
});
