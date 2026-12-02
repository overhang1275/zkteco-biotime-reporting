import { afterEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { openDatabase, runMigrations } from "../../src/server/database/sqlite";
import { defaultPdfTemplate } from "../../src/lib/pdf-template";

const mocks = vi.hoisted(() => ({ database: null as unknown, render: vi.fn(), principal: vi.fn() }));
vi.mock("@/server/database/app-database", () => ({ getAppDatabase: () => mocks.database }));
vi.mock("@/server/auth/session", async (importOriginal) => ({ ...(await importOriginal<typeof import("../../src/server/auth/session")>()), getActivePrincipal: mocks.principal }));
vi.mock("@/server/reporting/pdf/preview", () => ({ renderTemplatePreview: mocks.render }));

import { POST as setupPreview } from "../../src/app/api/setup/template-preview/route";
import { POST as templatePreview } from "../../src/app/api/v1/templates/[id]/preview/route";

const origin = "http://localhost:3000";
const setupSecret = "synthetic-setup-secret-for-template-preview";

function request(path: string, options: { method?: string; body?: unknown; cookie?: string; origin?: string } = {}) {
  return new NextRequest(`${origin}${path}`, {
    method: options.method ?? "POST",
    headers: {
      ...(options.origin === undefined ? { origin } : options.origin ? { origin: options.origin } : {}),
      ...(options.body !== undefined ? { "content-type": "application/json" } : {}),
      ...(options.cookie ? { cookie: options.cookie } : {}),
    },
    ...(options.body !== undefined ? { body: JSON.stringify(options.body) } : {}),
  });
}

describe("PDF preview routes", () => {
  let database: ReturnType<typeof openDatabase> | undefined;
  afterEach(() => {
    database?.close();
    database = undefined;
    mocks.database = null;
    mocks.render.mockReset();
    mocks.principal.mockReset();
    vi.unstubAllEnvs();
  });

  it("renders the initial setup preview only with a valid same-origin ticket", async () => {
    database = openDatabase(":memory:");
    runMigrations(database, "drizzle");
    mocks.database = database;
    mocks.render.mockResolvedValue(Buffer.from("%PDF-synthetic"));
    vi.stubEnv("NODE_ENV", "development");
    vi.stubEnv("APP_ORIGIN", origin);
    vi.stubEnv("AUTH_SECRET", "synthetic-auth-secret-for-preview-route-0123456789");
    vi.stubEnv("CREDENTIAL_ENCRYPTION_KEY", Buffer.alloc(32, 7).toString("base64url"));
    vi.stubEnv("SETUP_SECRET", setupSecret);

    expect((await setupPreview(request("/api/setup/template-preview"))).status).toBe(401);
    const ticket = await (await import("../../src/server/auth/setup")).issueSetupTicket(database, setupSecret, setupSecret);
    const response = await setupPreview(request("/api/setup/template-preview", { cookie: `biotime_setup_ticket=${ticket.token}` }));

    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toContain("application/pdf");
    expect(await response.text()).toBe("%PDF-synthetic");
    expect(mocks.render).toHaveBeenCalledWith(defaultPdfTemplate, expect.any(AbortSignal), expect.any(Uint8Array));
  });

  it("renders an unsaved editor definition only for an administrator on same origin", async () => {
    database = openDatabase(":memory:");
    runMigrations(database, "drizzle");
    mocks.database = database;
    mocks.principal.mockResolvedValue({ id: "admin-synthetic", role: "admin" });
    mocks.render.mockResolvedValue(Buffer.from("%PDF-synthetic"));
    vi.stubEnv("APP_ORIGIN", origin);
    vi.stubEnv("AUTH_SECRET", "synthetic-auth-secret-for-template-preview-0123456789");
    vi.stubEnv("DATA_DIR", "/tmp/biotime-preview-route-synthetic");

    expect((await templatePreview(request("/api/v1/templates/default/preview", { origin: "http://attacker.test", body: { definition: defaultPdfTemplate } }), { params: Promise.resolve({ id: "default" }) })).status).toBe(403);
    const response = await templatePreview(request("/api/v1/templates/default/preview", { body: { definition: defaultPdfTemplate } }), { params: Promise.resolve({ id: "default" }) });

    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(mocks.principal).toHaveBeenCalledWith("templates:manage");
    expect(mocks.render).toHaveBeenCalledWith(defaultPdfTemplate, expect.any(AbortSignal), undefined);
  });
});
