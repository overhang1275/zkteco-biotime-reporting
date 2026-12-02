import { afterEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import type { Database } from "better-sqlite3";
import { createUserWithPasswordHash } from "../../src/server/auth/users";
import { openDatabase, runMigrations } from "../../src/server/database/sqlite";
import { defaultPdfTemplate } from "../../src/lib/pdf-template";

const mocks = vi.hoisted(() => ({ database: null as unknown, principal: vi.fn() }));
vi.mock("@/server/database/app-database", () => ({ getAppDatabase: () => mocks.database }));
vi.mock("@/server/auth/session", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../src/server/auth/session")>();
  return { ...actual, getActivePrincipal: mocks.principal };
});

import { GET, POST } from "../../src/app/api/v1/templates/default/versions/route";

const origin = "http://localhost:3000";
let database: Database | undefined;
let userId = "";

afterEach(() => {
  database?.close(); database = undefined;
  mocks.database = null; mocks.principal.mockReset();
  vi.unstubAllEnvs();
});

function setup() {
  database = openDatabase(":memory:");
  runMigrations(database, "drizzle");
  const admin = createUserWithPasswordHash(database, {
    login: "template-admin", displayName: "Admin sintético", passwordHash: "scrypt$32768$8$1$YWJj$ZGVm", role: "admin",
  });
  userId = admin.id;
  mocks.database = database;
  mocks.principal.mockResolvedValue({ id: userId, role: "admin", name: admin.displayName, sessionVersion: 0 });
  vi.stubEnv("APP_ORIGIN", origin);
  return database;
}

function post(body: unknown, requestOrigin = origin) {
  return new NextRequest(`${origin}/api/v1/templates/default/versions`, {
    method: "POST", headers: { origin: requestOrigin, "content-type": "application/json" }, body: JSON.stringify(body),
  });
}

describe("template revision history API", () => {
  it("lists immutable revision metadata without exposing template definitions", async () => {
    const db = setup();
    const first = structuredClone(defaultPdfTemplate);
    first.elements[0].x = 640;
    db.prepare("INSERT INTO report_templates (id, name, config_json, version, active, is_default) VALUES ('default', 'Default', ?, 1, 1, 1)")
      .run(JSON.stringify(first));
    db.prepare("INSERT INTO report_template_versions (template_id, version, definition_json, created_by, created_at) VALUES ('default', 1, ?, ?, 123)")
      .run(JSON.stringify(first), userId);

    const response = await GET();
    expect(response.status).toBe(200);
    expect((await response.json()).items).toEqual([{ version: 1, createdAt: 123, createdBy: "Admin sintético" }]);
  });

  it("restores an old definition as a new immutable version using optimistic concurrency", async () => {
    const db = setup();
    const first = structuredClone(defaultPdfTemplate);
    first.elements[0].x = 640;
    const second = structuredClone(first);
    second.elements[0].x = 620;
    db.prepare("INSERT INTO report_templates (id, name, config_json, version, active, is_default) VALUES ('default', 'Default', ?, 2, 1, 1)")
      .run(JSON.stringify(second));
    db.prepare("INSERT INTO report_template_versions (template_id, version, definition_json, created_by, created_at) VALUES ('default', 1, ?, ?, 123), ('default', 2, ?, ?, 124)")
      .run(JSON.stringify(first), userId, JSON.stringify(second), userId);

    const response = await POST(post({ expectedVersion: 2, restoreVersion: 1 }));
    expect(response.status).toBe(200);
    expect((await response.json())).toMatchObject({ version: 3, definition: first });
    expect(db.prepare("SELECT version, definition_json FROM report_template_versions ORDER BY version").all()).toEqual([
      { version: 1, definition_json: JSON.stringify(first) },
      { version: 2, definition_json: JSON.stringify(second) },
      { version: 3, definition_json: JSON.stringify(first) },
    ]);
    expect(db.prepare("SELECT actor_user_id, action, outcome FROM audit_events").get()).toEqual({
      actor_user_id: userId, action: "templates.revision.restored", outcome: "success",
    });
    expect((await POST(post({ expectedVersion: 2, restoreVersion: 1 }))).status).toBe(409);
  });

  it("rejects cross-origin requests and unknown revisions", async () => {
    setup();
    expect((await POST(post({ expectedVersion: 0, restoreVersion: 99 }))).status).toBe(404);
    expect((await POST(post({ expectedVersion: 0, restoreVersion: 1 }, "https://attacker.invalid"))).status).toBe(403);
  });
});
