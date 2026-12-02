import { createHash, randomBytes } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createUserWithPasswordHash } from "../../src/server/auth/users";
import { getBioTimeSourceId } from "../../src/server/biotime/pool";
import { openDatabase, runMigrations } from "../../src/server/database/sqlite";
import { claimNextJob, completeJob, enqueueReport } from "../../src/server/reporting/jobs";
import { storeAttendanceSnapshot } from "../../src/server/reporting/snapshots";
import { encryptSecret } from "../../src/server/security/encryption";

const roots: string[] = [];

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function setup() {
  const root = mkdtempSync(join(tmpdir(), "biotime-backup-"));
  roots.push(root);
  const source = join(root, "source");
  mkdirSync(join(source, "database"), { recursive: true });
  mkdirSync(join(source, "assets", "background"), { recursive: true });
  mkdirSync(join(source, "reports"), { recursive: true });
  const database = openDatabase(join(source, "database", "reporting.sqlite"));
  runMigrations(database, resolve("drizzle"));
  const now = Date.now();
  const user = createUserWithPasswordHash(database, {
    login: "backup-operator", displayName: "Operador sintético", passwordHash: "scrypt$32768$8$1$YWJj$ZGVm", role: "operator",
  }, now);
  const encryptionKey = randomBytes(32);
  database.prepare(`INSERT INTO biotime_connection
    (id, host, port, database_name, schema_name, username, password_encrypted_json, ssl_mode, checked_at)
    VALUES (1, 'synthetic.invalid', 5432, 'synthetic', 'public', 'reader', ?, 'disable', ?)
  `).run(JSON.stringify(encryptSecret("synthetic-password", encryptionKey)), now);
  const tokenId = "11111111-1111-4111-8111-111111111111";
  database.prepare(`INSERT INTO api_tokens (id, label, public_prefix, secret_digest, scopes_json, created_by, created_at)
    VALUES (?, 'Synthetic API token', 'bt_test', 'digest', '["reports:read"]', ?, ?)
  `).run(tokenId, user.id, now);
  const background = Buffer.from("synthetic-background");
  const assetId = "22222222-2222-4222-8222-222222222222";
  const assetKey = `${assetId}.png`;
  writeFileSync(join(source, "assets", "background", assetKey), background);
  database.prepare(`INSERT INTO report_assets
    (id, kind, employee_code, storage_key, original_name, mime_type, sha256, size_bytes, width, height, created_by, created_at)
    VALUES (?, 'background', NULL, ?, 'synthetic.png', 'image/png', ?, ?, 1, 1, ?, ?)
  `).run(assetId, assetKey, createHash("sha256").update(background).digest("hex"), background.length, user.id, now);
  const sourceId = getBioTimeSourceId(database);
  const employee = {
    id: "synthetic-employee", code: "0007", firstName: "Persona", lastName: "Sintética", departmentId: "1",
    departmentName: "Demo", positionName: "QA", punches: [{ at: "2024-01-02T08:00:00.000Z", date: "2024-01-02", time: "08:00", terminalAlias: null }],
  };
  const snapshot = storeAttendanceSnapshot(database, {
    ownerId: user.id, sourceId, period: { from: "2024-01-01", to: "2024-01-31", timezone: "UTC" }, eventCount: 1, employees: [employee],
  }, now);
  const principal = { id: user.id, name: user.displayName, role: user.role, sessionVersion: user.sessionVersion };
  const queued = enqueueReport(database, principal, {
    snapshotId: snapshot.id, employeeIds: [employee.id], format: "csv", idempotencyKey: "backup-synthetic-job",
  }, now + 1);
  const claim = claimNextJob(database, "backup-test-worker", now + 2)!;
  const reportBytes = Buffer.from("synthetic report\n");
  const reportKey = `${claim.id}-${claim.attempt}.csv`;
  writeFileSync(join(source, "reports", reportKey), reportBytes);
  expect(completeJob(database, claim, {
    storageKey: reportKey, mimeType: "text/csv; charset=utf-8", byteSize: reportBytes.length,
    sha256: createHash("sha256").update(reportBytes).digest("hex"), expiresAt: now + 7 * 24 * 60 * 60_000,
  }, now + 3)).toBe(true);
  return { root, source, database, user, tokenId, assetKey, snapshot, queued, reportKey, encryptionKey };
}

describe("application backup and restore", () => {
  it("backs up config and assets, omits transient reports, and leaves the source unchanged", async () => {
    const fixture = setup();
    const { createBackup, restoreBackup } = await import("../../src/server/database/backup");
    const backupDirectory = join(fixture.root, "backup");
    const restoredDirectory = join(fixture.root, "restored");

    await createBackup({ sourceDataDirectory: fixture.source, outputDirectory: backupDirectory, encryptionKey: fixture.encryptionKey });
    await restoreBackup({ backupDirectory, destinationDataDirectory: restoredDirectory, encryptionKey: fixture.encryptionKey });

    const restored = openDatabase(join(restoredDirectory, "database", "reporting.sqlite"));
    try {
      expect(restored.prepare("SELECT company_name FROM installation WHERE id = 1").get()).toEqual({ company_name: null });
      expect(restored.prepare("SELECT count(*) AS count FROM attendance_snapshots").get()).toEqual({ count: 0 });
      expect(restored.prepare("SELECT count(*) AS count FROM report_jobs").get()).toEqual({ count: 0 });
      expect(restored.prepare("SELECT session_version FROM users WHERE id = ?").get(fixture.user.id)).toEqual({ session_version: 1 });
      expect(restored.prepare("SELECT revoked_at FROM api_tokens WHERE id = ?").get(fixture.tokenId)).toMatchObject({ revoked_at: expect.any(Number) });
      expect(await readFile(join(restoredDirectory, "assets", "background", fixture.assetKey))).toEqual(await readFile(join(fixture.source, "assets", "background", fixture.assetKey)));
      const key = restored.prepare("SELECT password_encrypted_json FROM biotime_connection WHERE id = 1").get() as { password_encrypted_json: string };
      expect(JSON.parse(key.password_encrypted_json)).toHaveProperty("ciphertext");
    } finally {
      restored.close();
    }
    expect(fixture.database.prepare("SELECT count(*) AS count FROM report_jobs").get()).toEqual({ count: 1 });
    expect(fixture.database.prepare("SELECT session_version FROM users WHERE id = ?").get(fixture.user.id)).toEqual({ session_version: 0 });
    expect(fixture.database.prepare("SELECT count(*) AS count FROM attendance_snapshots").get()).toEqual({ count: 1 });
    fixture.database.close();
  });

  it("preserves verified report snapshots and artifacts only when explicitly requested", async () => {
    const fixture = setup();
    const { createBackup, restoreBackup } = await import("../../src/server/database/backup");
    const backupDirectory = join(fixture.root, "backup-with-reports");
    const restoredDirectory = join(fixture.root, "restored-with-reports");

    await createBackup({ sourceDataDirectory: fixture.source, outputDirectory: backupDirectory, includeReports: true, encryptionKey: fixture.encryptionKey });
    await restoreBackup({ backupDirectory, destinationDataDirectory: restoredDirectory, encryptionKey: fixture.encryptionKey });

    const restored = openDatabase(join(restoredDirectory, "database", "reporting.sqlite"));
    try {
      expect(restored.prepare("SELECT state FROM report_jobs WHERE id = ?").get(fixture.queued.id)).toEqual({ state: "completed" });
      expect(restored.prepare("SELECT count(*) AS count FROM attendance_snapshots").get()).toEqual({ count: 1 });
      expect(restored.prepare("SELECT session_version FROM users WHERE id = ?").get(fixture.user.id)).toEqual({ session_version: 1 });
      expect(restored.prepare("SELECT revoked_at FROM api_tokens WHERE id = ?").get(fixture.tokenId)).toMatchObject({ revoked_at: expect.any(Number) });
      expect(await readFile(join(restoredDirectory, "reports", fixture.reportKey), "utf8")).toBe("synthetic report\n");
    } finally {
      restored.close();
      fixture.database.close();
    }
  });

  it("rejects an incorrect encryption key and does not leave a partial restore", async () => {
    const fixture = setup();
    const { createBackup, restoreBackup } = await import("../../src/server/database/backup");
    const backupDirectory = join(fixture.root, "backup-wrong-key");
    const restoredDirectory = join(fixture.root, "wrong-key-restore");
    await expect(createBackup({ sourceDataDirectory: fixture.source, outputDirectory: backupDirectory })).rejects.toThrow(/CREDENTIAL_ENCRYPTION_KEY/);
    expect(existsSync(backupDirectory)).toBe(false);
    await createBackup({ sourceDataDirectory: fixture.source, outputDirectory: backupDirectory, encryptionKey: fixture.encryptionKey });

    await expect(restoreBackup({ backupDirectory, destinationDataDirectory: restoredDirectory, encryptionKey: randomBytes(32) })).rejects.toThrow(/cifrar|cifrado/i);
    expect(existsSync(join(restoredDirectory, "database", "reporting.sqlite"))).toBe(false);
    fixture.database.close();
  });
});
