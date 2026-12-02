import { afterEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import type { Database } from "better-sqlite3";
import { openDatabase, runMigrations } from "../../src/server/database/sqlite";
import { SETUP_COOKIE } from "../../src/server/auth/setup-http";

const mocks = vi.hoisted(() => ({ database: null as unknown, inspectBioTime: vi.fn() }));
vi.mock("@/server/database/app-database", () => ({ getAppDatabase: () => mocks.database }));
vi.mock("@/server/biotime/setup-connection", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../src/server/biotime/setup-connection")>();
  return { ...actual, inspectBioTime: mocks.inspectBioTime };
});

import { POST as issueTicket } from "../../src/app/api/setup/ticket/route";
import { GET as getDraft, PUT as saveDraft } from "../../src/app/api/setup/draft/route";
import { POST as completeSetup } from "../../src/app/api/setup/complete/route";

const origin = "http://localhost:3000";
const setupSecret = "synthetic-setup-secret-not-for-installation";
const draft = {
  login: "admin-synthetic",
  displayName: "Admin sintético",
  password: "synthetic-password-not-for-use",
  passwordConfirmation: "synthetic-password-not-for-use",
  companyName: "Empresa sintética",
  reportTimezone: "America/Mexico_City",
  dateFormat: "dd/MM/yyyy",
  biotime: { host: "127.0.0.1", port: 5432, databaseName: "biotime", schemaName: "public", username: "reader", password: "synthetic-biotime-password", sslMode: "disable" },
  departments: [{ id: "17", visible: true }],
  template: { name: "Papeleta de prueba" },
};

function request(path: string, method: string, body?: unknown, cookie?: string, requestOrigin = origin) {
  return new NextRequest(`${origin}${path}`, {
    method,
    headers: {
      ...(requestOrigin ? { origin: requestOrigin } : {}),
      ...(body ? { "content-type": "application/json" } : {}),
      ...(cookie ? { cookie } : {}),
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
}

describe("setup HTTP boundary", () => {
  let database: Database | undefined;

  afterEach(() => {
    database?.close();
    database = undefined;
    mocks.database = null;
    mocks.inspectBioTime.mockReset();
    vi.unstubAllEnvs();
  });

  it("requires same origin and keeps setup ticket and password out of response bodies", async () => {
    database = openDatabase(":memory:");
    runMigrations(database, "drizzle");
    mocks.database = database;
    vi.stubEnv("NODE_ENV", "development");
    vi.stubEnv("APP_ORIGIN", origin);
    vi.stubEnv("AUTH_SECRET", "synthetic-auth-secret-for-tests-only-0123456789");
    vi.stubEnv("SETUP_SECRET", setupSecret);
    vi.stubEnv("CREDENTIAL_ENCRYPTION_KEY", Buffer.alloc(32, 8).toString("base64url"));
    mocks.inspectBioTime.mockResolvedValue({
      databaseVersion: "16.2",
      tables: ["personnel_department", "personnel_employee", "personnel_position", "iclock_transaction"],
      departments: [{ id: "17", name: "Operación" }],
    });

    expect((await issueTicket(request("/api/setup/ticket", "POST", { secret: setupSecret }, undefined, "http://attacker.test"))).status).toBe(403);
    expect((await issueTicket(request("/api/setup/ticket", "POST", { secret: "wrong-synthetic-secret" }))).status).toBe(401);

    const ticketResponse = await issueTicket(request("/api/setup/ticket", "POST", { secret: setupSecret }));
    expect(ticketResponse.status).toBe(200);
    const ticketBody = await ticketResponse.json();
    expect(ticketBody).not.toHaveProperty("ticket");
    const setCookie = ticketResponse.headers.get("set-cookie") ?? "";
    expect(setCookie).toContain("HttpOnly");
    expect(setCookie).toMatch(/SameSite=Strict/i);
    expect(setCookie).toContain("Path=/api/setup");
    expect(setCookie).toContain("Max-Age=600");
    const token = ticketResponse.cookies.get(SETUP_COOKIE)?.value;
    expect(token).toBeTruthy();
    const cookie = `${SETUP_COOKIE}=${token}`;

    expect((await saveDraft(request("/api/setup/draft", "PUT", { ...draft, excess: "x".repeat(200_000) }, cookie))).status).toBe(413);
    const draftResponse = await saveDraft(request("/api/setup/draft", "PUT", draft, cookie));
    expect(draftResponse.status).toBe(200);
    const publicDraft = await draftResponse.json();
    expect(JSON.stringify(publicDraft)).not.toContain(draft.password);
    expect(publicDraft).not.toHaveProperty("password");
    const restoredDraft = await getDraft(request("/api/setup/draft", "GET", undefined, cookie));
    expect(restoredDraft.status).toBe(200);
    const restoredBody = await restoredDraft.json();
    expect(restoredBody.draft).toMatchObject({ login: draft.login, companyName: draft.companyName });
    expect(JSON.stringify(restoredBody)).not.toContain(draft.password);
    expect(JSON.stringify(restoredBody)).not.toContain(draft.biotime.password);

    expect((await completeSetup(request("/api/setup/complete", "POST", { excess: "x".repeat(300) }, cookie))).status).toBe(413);
    const completion = await completeSetup(request("/api/setup/complete", "POST", {}, cookie));
    expect(completion.status).toBe(200);
    const completionBody = await completion.json();
    expect(completionBody.user).toMatchObject({ login: draft.login, role: "admin" });
    expect(JSON.stringify(completionBody)).not.toContain(draft.password);
    expect(completion.headers.get("set-cookie")).toContain("Max-Age=0");
    expect((await getDraft(request("/api/setup/draft", "GET", undefined, cookie))).status).toBe(401);
  });
});
