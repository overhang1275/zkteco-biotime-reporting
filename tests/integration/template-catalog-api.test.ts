import { afterEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import type { Database } from "better-sqlite3";
import { createUserWithPasswordHash } from "../../src/server/auth/users";
import { defaultPdfTemplate } from "../../src/lib/pdf-template";
import { openDatabase, runMigrations } from "../../src/server/database/sqlite";

const mocks = vi.hoisted(() => ({ database: null as unknown, principal: vi.fn() }));
vi.mock("@/server/database/app-database", () => ({ getAppDatabase: () => mocks.database }));
vi.mock("@/server/auth/session", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../src/server/auth/session")>();
  return { ...actual, getActivePrincipal: mocks.principal };
});

import { GET, POST as create } from "../../src/app/api/v1/templates/route";
import { GET as getById, PATCH, POST as changeState } from "../../src/app/api/v1/templates/[id]/route";

let database: Database | undefined;
const origin = "http://localhost:3000";

afterEach(() => {
  database?.close(); database = undefined; mocks.database = null; mocks.principal.mockReset(); vi.unstubAllEnvs();
});

function setup() {
  database = openDatabase(":memory:");
  runMigrations(database, "drizzle");
  const admin = createUserWithPasswordHash(database, {
    login: "template-api-admin", displayName: "Admin sintético", passwordHash: "scrypt$32768$8$1$YWJj$ZGVm", role: "admin",
  });
  mocks.database = database;
  mocks.principal.mockResolvedValue({ id: admin.id, role: "admin", name: admin.displayName, sessionVersion: 0 });
  vi.stubEnv("APP_ORIGIN", origin);
  return admin;
}

function request(path: string, method: string, body?: unknown, requestOrigin = origin) {
  return new NextRequest(`${origin}${path}`, {
    method,
    headers: { origin: requestOrigin, ...(body === undefined ? {} : { "content-type": "application/json" }) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}

describe("PDF template catalog API", () => {
  it("saves edits to the default template through the editor's PATCH contract", async () => {
    setup();
    const defaultRoute = await import("../../src/app/api/v1/templates/default/route") as Record<string, unknown>;
    const patchDefault = defaultRoute.PATCH as ((request: NextRequest) => Promise<Response>) | undefined;
    expect(patchDefault).toBeTypeOf("function");
    if (!patchDefault) return;

    const definition = structuredClone(defaultPdfTemplate);
    const employeeName = definition.elements.find(({ id }) => id === "employeeName")!;
    employeeName.x += 1;
    const response = await patchDefault(request("/api/v1/templates/default", "PATCH", {
      expectedVersion: 0, name: "Predeterminada editada", definition, departmentIds: [],
    }));

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ template: {
      id: "default", name: "Predeterminada editada", version: 1, definition,
    } });
    expect(await (await (defaultRoute.GET as () => Promise<Response>)()).json()).toMatchObject({ version: 1, definition });
  });

  it("creates a template, returns summaries, and loads its full definition", async () => {
    setup();
    const response = await create(request("/api/v1/templates", "POST", { name: "Semanal" }));
    expect(response.status).toBe(201);
    const { template } = await response.json();
    expect(template).toMatchObject({ name: "Semanal", version: 1, active: true, isDefault: false });
    expect(template.definition).toEqual(defaultPdfTemplate);

    const listing = await GET(new NextRequest(`${origin}/api/v1/templates`));
    expect((await listing.json()).items).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: template.id, name: "Semanal", version: 1 }),
    ]));
    expect((await getById(new NextRequest(`${origin}/api/v1/templates/${template.id}`), { params: Promise.resolve({ id: template.id }) })).status).toBe(200);
  });

  it("requires same-origin mutations and rejects stale editor versions", async () => {
    setup();
    const created = await create(request("/api/v1/templates", "POST", { name: "Semanal" }));
    const { template } = await created.json();
    expect((await PATCH(request(`/api/v1/templates/${template.id}`, "PATCH", {
      expectedVersion: 0, name: "Alterada", definition: defaultPdfTemplate,
    }), { params: Promise.resolve({ id: template.id }) })).status).toBe(409);
    expect((await create(request("/api/v1/templates", "POST", { name: "Intruso" }, "https://attacker.invalid"))).status).toBe(403);
    expect((await changeState(request(`/api/v1/templates/${template.id}`, "POST", { isDefault: false }), { params: Promise.resolve({ id: template.id }) })).status).toBe(400);
  });
});
