import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Database } from "better-sqlite3";
import { afterEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { AuthorizationError } from "../../src/server/auth/session";
import { createUserWithPasswordHash } from "../../src/server/auth/users";
import { openDatabase, runMigrations } from "../../src/server/database/sqlite";
import { defaultPdfTemplate } from "../../src/lib/pdf-template";

const mocks = vi.hoisted(() => ({ database: null as unknown, principal: null as unknown, getPrincipal: vi.fn() }));
vi.mock("@/server/database/app-database", () => ({ getAppDatabase: () => mocks.database }));
vi.mock("@/server/auth/session", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../src/server/auth/session")>();
  return { ...actual, getActivePrincipal: mocks.getPrincipal };
});

import { GET as getAssets, POST as uploadAsset } from "../../src/app/api/v1/assets/route";
import { DELETE as deleteAsset, PATCH as updateAssetState, PUT as replaceAsset } from "../../src/app/api/v1/assets/[id]/route";
import { GET as getAssetContent } from "../../src/app/api/v1/assets/[id]/content/route";

const origin = "http://localhost:3000";
const directories: string[] = [];
let database: Database | undefined;
const originalDataDirectory = process.env.DATA_DIR;

afterEach(() => {
  database?.close();
  database = undefined;
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true });
  if (originalDataDirectory === undefined) delete process.env.DATA_DIR;
  else process.env.DATA_DIR = originalDataDirectory;
  mocks.principal = null;
  mocks.database = null;
  mocks.getPrincipal.mockReset();
  vi.unstubAllEnvs();
});

function setup() {
  const directory = mkdtempSync(join(tmpdir(), "biotime-assets-route-"));
  directories.push(directory);
  database = openDatabase(join(directory, "app.sqlite"));
  runMigrations(database, join(process.cwd(), "drizzle"));
  const admin = createUserWithPasswordHash(database, { login: "admin", displayName: "Admin sintético", passwordHash: "scrypt$32768$8$1$YWJj$ZGVm", role: "admin" });
  mocks.database = database;
  process.env.DATA_DIR = directory;
  vi.stubEnv("APP_ORIGIN", origin);
  vi.stubEnv("AUTH_SECRET", "synthetic-auth-secret-for-assets-only-0123456789");
  mocks.principal = { id: admin.id, role: "admin", name: "Administrador sintético", sessionVersion: 0 };
  mocks.getPrincipal.mockImplementation(async () => mocks.principal);
  return directory;
}

function request(path: string, method: string, body?: BodyInit, requestOrigin = origin) {
  return new NextRequest(`${origin}${path}`, {
    method,
    headers: requestOrigin ? { origin: requestOrigin } : {},
    ...(body ? { body } : {}),
  });
}

describe("private asset HTTP routes", () => {
  it("uploads, lists and serves a normalized image only to an administrator", async () => {
    setup();
    const file = new File([readFileSync("tests/fixtures/pdf/background-16bit.png")], "synthetic-background.png", { type: "image/png" });
    const form = new FormData();
    form.set("kind", "background");
    form.set("file", file);

    const upload = await uploadAsset(request("/api/v1/assets", "POST", form));
    expect(upload.status).toBe(201);
    const body = await upload.json();
    expect(body.asset).toMatchObject({ kind: "background", mimeType: "image/png", width: 32, height: 32 });

    const list = await getAssets();
    expect((await list.json()).assets).toHaveLength(1);
    const content = await getAssetContent(new Request(`${origin}/api/v1/assets/${body.asset.id}/content`), { params: Promise.resolve({ id: body.asset.id }) });
    expect(content.status).toBe(200);
    expect(content.headers.get("cache-control")).toContain("no-store");
    expect(content.headers.get("x-content-type-options")).toBe("nosniff");
    expect(content.headers.get("content-type")).toBe("image/png");
    expect(new Uint8Array(await content.arrayBuffer()).byteLength).toBe(body.asset.sizeBytes);
  });

  it("rejects foreign-origin uploads and users without the asset permission", async () => {
    setup();
    const form = new FormData();
    form.set("kind", "background");
    form.set("file", new File([readFileSync("tests/fixtures/pdf/background-16bit.png")], "synthetic.png", { type: "image/png" }));
    expect((await uploadAsset(request("/api/v1/assets", "POST", form, "https://attacker.invalid"))).status).toBe(403);

    mocks.getPrincipal.mockRejectedValue(new AuthorizationError(403));
    expect((await getAssets()).status).toBe(403);
    expect((await uploadAsset(request("/api/v1/assets", "POST", form))).status).toBe(403);
  });

  it("rejects requests that exceed the raw multipart body limit", async () => {
    setup();
    const tooLarge = new NextRequest(`${origin}/api/v1/assets`, {
      method: "POST",
      headers: { origin, "content-length": String(11 * 1024 * 1024) },
    });
    expect((await uploadAsset(tooLarge)).status).toBe(413);
  });

  it("reports each file independently when importing employee photos in a batch", async () => {
    setup();
    const form = new FormData();
    form.set("kind", "photo");
    form.append("files", new File([readFileSync("tests/fixtures/pdf/photo-synthetic.jpg")], "0007.jpg", { type: "image/jpeg" }));
    form.append("files", new File(["not-an-image"], "0008.jpg", { type: "image/jpeg" }));
    const response = await uploadAsset(request("/api/v1/assets", "POST", form));
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ results: [
      { fileName: "0007.jpg", employeeCode: "0007", success: true, asset: { employeeCode: "0007" } },
      { fileName: "0008.jpg", employeeCode: "0008", success: false, error: "El contenido debe ser un archivo PNG o JPEG válido y coincidir con su extensión." },
    ] });
    await expect((await getAssets()).json()).resolves.toMatchObject({ assets: [{ employeeCode: "0007" }] });
  });

  it("archives and restores assets without breaking existing private references", async () => {
    setup();
    const form = new FormData();
    form.set("kind", "background");
    form.set("file", new File([readFileSync("tests/fixtures/pdf/background-16bit.png")], "background.png", { type: "image/png" }));
    const uploaded = await (await uploadAsset(request("/api/v1/assets", "POST", form))).json();
    const id = uploaded.asset.id as string;
    const definition = structuredClone(defaultPdfTemplate);
    definition.backgroundAssetId = id;
    const { savePdfTemplate } = await import("../../src/server/reporting/templates");
    savePdfTemplate(database!, (mocks.principal as { id: string }).id, 0, definition);

    const archived = await updateAssetState(request(`/api/v1/assets/${id}`, "PATCH", JSON.stringify({ archived: true })), { params: Promise.resolve({ id }) });
    expect(archived.status).toBe(200);
    expect((await archived.json()).asset).toMatchObject({ archivedAt: expect.any(Number), references: ["template"] });
    expect(await getAssetContent(new Request(`${origin}/api/v1/assets/${id}/content`), { params: Promise.resolve({ id }) })).toHaveProperty("status", 200);
    expect((await getAssets().then((response) => response.json())).assets[0].archivedAt).toEqual(expect.any(Number));

    const restored = await updateAssetState(request(`/api/v1/assets/${id}`, "PATCH", JSON.stringify({ archived: false })), { params: Promise.resolve({ id }) });
    expect((await restored.json()).asset.archivedAt).toBeNull();
    expect((await getAssetContent(new Request(`${origin}/api/v1/assets/${id}/content`), { params: Promise.resolve({ id }) })).status).toBe(200);
  });

  it("blocks destructive changes while a background or current employee photo is referenced", async () => {
    setup();
    const backgroundForm = new FormData();
    backgroundForm.set("kind", "background");
    backgroundForm.set("file", new File([readFileSync("tests/fixtures/pdf/background-16bit.png")], "background.png", { type: "image/png" }));
    const background = (await (await uploadAsset(request("/api/v1/assets", "POST", backgroundForm))).json()).asset;
    const photoForm = new FormData();
    photoForm.set("kind", "photo"); photoForm.set("employeeCode", "0007");
    photoForm.set("file", new File([readFileSync("tests/fixtures/pdf/photo-synthetic.jpg")], "0007.jpg", { type: "image/jpeg" }));
    const photo = (await (await uploadAsset(request("/api/v1/assets", "POST", photoForm))).json()).asset;
    const definition = structuredClone(defaultPdfTemplate);
    definition.backgroundAssetId = background.id;
    const { savePdfTemplate } = await import("../../src/server/reporting/templates");
    savePdfTemplate(database!, String((mocks.principal as { id: string }).id), 0, definition);

    const deleteBackground = await deleteAsset(request(`/api/v1/assets/${background.id}`, "DELETE"), { params: Promise.resolve({ id: background.id }) });
    expect(deleteBackground.status).toBe(409);
    const replaceBackgroundForm = new FormData();
    replaceBackgroundForm.set("file", new File([readFileSync("tests/fixtures/pdf/photo-synthetic.jpg")], "replacement.jpg", { type: "image/jpeg" }));
    expect((await replaceAsset(request(`/api/v1/assets/${background.id}`, "PUT", replaceBackgroundForm), { params: Promise.resolve({ id: background.id }) })).status).toBe(409);

    const replacedPhoto = await replaceAsset(request(`/api/v1/assets/${photo.id}`, "PUT", replaceBackgroundForm), { params: Promise.resolve({ id: photo.id }) });
    expect(replacedPhoto.status).toBe(200);
    expect((await replacedPhoto.json()).asset).toMatchObject({ id: photo.id, employeeCode: "0007" });
    expect((await deleteAsset(request(`/api/v1/assets/${photo.id}`, "DELETE"), { params: Promise.resolve({ id: photo.id }) })).status).toBe(409);

    const adminId = (mocks.principal as { id: string }).id;
    database!.prepare(`
      INSERT INTO attendance_snapshots (id, owner_user_id, source_id, from_date, to_date, timezone, employee_count, event_count, payload_json, created_at, expires_at)
      VALUES ('snapshot-for-asset-test', ?, 'synthetic-source', '2024-01-01', '2024-01-01', 'UTC', 1, 0, '[]', 1000, 900000)
    `).run(adminId);
    database!.prepare(`
      INSERT INTO report_jobs (id, requested_by_user_id, requested_by_session_version, snapshot_id, source_id, format, selection_json, resources_json, state, next_attempt_at, progress_total, created_at)
      VALUES ('job-for-asset-test', ?, 0, 'snapshot-for-asset-test', 'synthetic-source', 'csv', '["employee-1"]', '{}', 'queued', 1000, 1, 1000)
    `).run(adminId);
    database!.prepare("INSERT INTO report_job_assets (job_id, slot, asset_id) VALUES ('job-for-asset-test', 'employee:employee-1', ?)").run(photo.id);
    expect((await replaceAsset(request(`/api/v1/assets/${photo.id}`, "PUT", replaceBackgroundForm), { params: Promise.resolve({ id: photo.id }) })).status).toBe(409);
  });

  it("replaces and deletes unreferenced assets and rejects cross-origin mutations", async () => {
    setup();
    const form = new FormData();
    form.set("kind", "background");
    form.set("file", new File([readFileSync("tests/fixtures/pdf/background-16bit.png")], "old.png", { type: "image/png" }));
    const asset = (await (await uploadAsset(request("/api/v1/assets", "POST", form))).json()).asset;
    const replacementForm = new FormData();
    replacementForm.set("file", new File([readFileSync("tests/fixtures/pdf/photo-synthetic.jpg")], "new.jpg", { type: "image/jpeg" }));

    expect((await replaceAsset(request(`/api/v1/assets/${asset.id}`, "PUT", replacementForm, "https://attacker.invalid"), { params: Promise.resolve({ id: asset.id }) })).status).toBe(403);
    const response = await replaceAsset(request(`/api/v1/assets/${asset.id}`, "PUT", replacementForm), { params: Promise.resolve({ id: asset.id }) });
    expect(response.status).toBe(200);
    const replaced = (await response.json()).asset;
    expect(replaced).toMatchObject({ id: asset.id, originalName: "new.jpg", mimeType: "image/jpeg", archivedAt: null });
    const deleted = await deleteAsset(request(`/api/v1/assets/${asset.id}`, "DELETE"), { params: Promise.resolve({ id: asset.id }) });
    expect(deleted.status).toBe(204);
    expect((await getAssets().then((result) => result.json())).assets).toEqual([]);
  });
});
