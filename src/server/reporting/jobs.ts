import { createHash, randomUUID } from "node:crypto";
import { lstat, rm } from "node:fs/promises";
import { resolve } from "node:path";
import type { Database as SqliteDatabase } from "better-sqlite3";
import { z } from "zod";
import { ApiError } from "../api/http";
import { getBioTimeSourceId } from "../biotime/pool";
import { hasPermission } from "../auth/permissions";
import type { ActivePrincipal } from "../auth/session";
import { findActiveSessionUser } from "../auth/session";
import { writeAuditEvent } from "../security/audit";
import { getExportSettings, exportSettingsSchema, type ExportSettings } from "../settings/export";
import { getDefaultPdfTemplate, getPdfTemplateById, PdfTemplateArchivedError, TemplateDepartmentMismatchError, type PdfTemplateVersion } from "./templates";
import { readAttendanceSnapshotSelection } from "./snapshots";

const LEASE_MS = 30_000;
const MAX_ATTEMPTS = 3;
const REPORT_TTL_MS = 7 * 24 * 60 * 60_000;
const REPORT_KEY = /^[0-9a-f-]{36}-[1-5]\.(?:pdf|xlsx|csv|json)$/;
function isMissingFile(error: unknown): boolean {
  return typeof error === "object" && error !== null && "code" in error && error.code === "ENOENT";
}

function logArtifactCleanupFailure(jobId: string): void {
  console.error("report_artifact_cleanup_failed", { jobId });
}

const reportRequestSchema = z.object({
  snapshotId: z.uuid(),
  employeeIds: z.array(z.string().min(1).max(128)).min(1).max(100),
  format: z.enum(["pdf", "xlsx", "csv", "json"]),
  templateId: z.string().min(1).max(128).optional(),
  idempotencyKey: z.string().min(1).max(128).optional(),
}).strict().refine((request) => new Set(request.employeeIds).size === request.employeeIds.length, {
  path: ["employeeIds"], message: "No repitas empleados en la selección.",
}).refine((request) => request.format === "pdf" || request.templateId === undefined, {
  path: ["templateId"], message: "Sólo los reportes PDF aceptan una plantilla.",
});

export type ReportFormat = "pdf" | "xlsx" | "csv" | "json";
export type ReportJobState = "queued" | "running" | "completed" | "failed" | "cancel_requested" | "cancelled";
export type JobSummary = {
  id: string;
  format: ReportFormat;
  state: ReportJobState;
  selectedCount: number;
  progress: { done: number; total: number };
  attempt: number;
  maxAttempts: number;
  errorCode: string | null;
  createdAt: number;
  startedAt: number | null;
  finishedAt: number | null;
  expiresAt: number;
  downloadable: boolean;
};
export type JobClaim = {
  id: string;
  workerId: string;
  attempt: number;
  leaseUntil: number;
};
export type ClaimedJob = JobClaim & {
  ownerId: string;
  sessionVersion: number;
  snapshotId: string;
  sourceId: string;
  format: ReportFormat;
  employeeIds: string[];
  resources: { backgroundAssetId: string | null; photosByEmployeeId: Record<string, string> };
  templateId: string | null;
  templateVersion: number | null;
  template: unknown | null;
  exportSettings: ExportSettings;
  progressTotal: number;
};
export type ReportArtifact = {
  storageKey: string;
  mimeType: string;
  byteSize: number;
  sha256: string;
  expiresAt: number;
};

type JobRow = {
  id: string; requested_by_user_id: string; requested_by_session_version: number; snapshot_id: string;
  source_id: string; format: ReportFormat; selection_json: string; template_id: string | null; template_version: number | null;
  resources_json: string; template_config_json: string | null; export_settings_json: string; state: ReportJobState; attempt: number; max_attempts: number;
  worker_id: string | null; lease_until: number | null; progress_done: number; progress_total: number;
  error_code: string | null; created_at: number; started_at: number | null; finished_at: number | null;
  snapshot_expires_at: number;
};

export function enqueueReport(database: SqliteDatabase, actor: ActivePrincipal, rawInput: unknown, now = Date.now()): JobSummary {
  const input = reportRequestSchema.parse(rawInput);
  assertActiveActor(database, actor, "reports:create");
  const sourceId = getBioTimeSourceId(database);
  const selection = readAttendanceSnapshotSelection(database, input.snapshotId, actor.id, sourceId, input.employeeIds, now);
  const selectedTemplate = input.format === "pdf"
    ? input.templateId ? getPdfTemplateById(database, input.templateId) : getDefaultPdfTemplate(database)
    : null;
  if (selectedTemplate && !selectedTemplate.active) throw new PdfTemplateArchivedError();
  if (selectedTemplate?.departmentIds.length && selection.employees.some(({ departmentId }) => !departmentId || !selectedTemplate.departmentIds.includes(departmentId))) {
    throw new TemplateDepartmentMismatchError();
  }
  const template: PdfTemplateVersion | null = selectedTemplate ? { version: selectedTemplate.version, definition: selectedTemplate.definition } : null;
  const templateId = selectedTemplate?.id ?? null;
  const templateVersion = template?.version ?? null;
  const templateJson = template ? JSON.stringify(template.definition) : null;
  const resources = template ? resolvePdfResources(database, selection.employees, template.definition.backgroundAssetId) : { backgroundAssetId: null, photosByEmployeeId: {} };
  const resourcesJson = JSON.stringify(resources);
  const requestDigest = createHash("sha256").update(JSON.stringify({
    snapshotId: input.snapshotId, employeeIds: input.employeeIds, format: input.format, sourceId,
        templateId, templateVersion, template: templateJson, resources,
  })).digest("hex");

  const id = database.transaction(() => {
    assertActiveActor(database, actor, "reports:create");
    if (getBioTimeSourceId(database) !== sourceId) throw new ApiError(409, "source_changed", "La conexión a BioTime cambió; realiza una nueva consulta.");
    if (selectedTemplate) {
      const latestTemplate = getPdfTemplateById(database, templateId!);
      if (!latestTemplate.active) throw new PdfTemplateArchivedError();
      if (latestTemplate.version !== selectedTemplate.version) {
        throw new ApiError(409, "template_changed", "La plantilla cambió; vuelve a seleccionar el formato antes de generar.");
      }
      if (!input.templateId && getDefaultPdfTemplate(database).id !== templateId) {
        throw new ApiError(409, "template_changed", "La plantilla predeterminada cambió; vuelve a intentarlo.");
      }
    }
    if (input.idempotencyKey) {
      const previous = database.prepare(`
        SELECT id, request_digest FROM report_jobs WHERE requested_by_user_id = ? AND idempotency_key = ?
      `).get(actor.id, input.idempotencyKey) as { id: string; request_digest: string } | undefined;
      if (previous) {
        if (previous.request_digest !== requestDigest) throw new ApiError(409, "idempotency_conflict", "La clave de solicitud ya se usó con otros datos.");
        return previous.id;
      }
    }

    const snapshot = database.prepare(`
      SELECT owner_user_id, source_id, expires_at, hard_expires_at
      FROM attendance_snapshots WHERE id = ?
    `).get(input.snapshotId) as { owner_user_id: string; source_id: string; expires_at: number; hard_expires_at: number } | undefined;
    if (!snapshot || snapshot.owner_user_id !== actor.id) throw new ApiError(404, "snapshot_not_found", "La consulta no está disponible.");
    if (snapshot.expires_at <= now || snapshot.hard_expires_at <= now) throw new ApiError(410, "snapshot_expired", "La consulta venció; vuelve a consultar BioTime.");
    if (snapshot.source_id !== sourceId) throw new ApiError(409, "source_changed", "La conexión a BioTime cambió; realiza una nueva consulta.");

    const exportSettings = getExportSettings(database);
    const jobId = randomUUID();
    database.prepare(`
      INSERT INTO report_jobs (
        id, requested_by_user_id, requested_by_session_version, snapshot_id, source_id, format, selection_json, resources_json,
        template_id, template_version, template_config_json, export_settings_json, state, max_attempts, next_attempt_at, progress_total,
        idempotency_key, request_digest, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'queued', ?, ?, ?, ?, ?, ?)
    `).run(
      jobId, actor.id, actor.sessionVersion, input.snapshotId, sourceId, input.format, JSON.stringify(input.employeeIds), resourcesJson,
      templateId, templateVersion, templateJson, JSON.stringify(exportSettings), MAX_ATTEMPTS, now, input.employeeIds.length, input.idempotencyKey ?? null,
      input.idempotencyKey ? requestDigest : null, now,
    );
    const assetInsert = database.prepare("INSERT INTO report_job_assets (job_id, slot, asset_id) VALUES (?, ?, ?)");
    if (resources.backgroundAssetId) assetInsert.run(jobId, "background", resources.backgroundAssetId);
    for (const [employeeId, assetId] of Object.entries(resources.photosByEmployeeId)) assetInsert.run(jobId, `photo:${employeeId}`, assetId);
    database.prepare("UPDATE attendance_snapshots SET expires_at = hard_expires_at WHERE id = ?").run(input.snapshotId);
    writeAuditEvent(database, { actorUserId: actor.id, action: "report.enqueue", outcome: "success", now });
    return jobId;
  }).immediate() as string;

  return readJobSummary(database, id, now);
}

export function claimNextJob(database: SqliteDatabase, workerId: string, now = Date.now()): ClaimedJob | null {
  if (!/^[A-Za-z0-9._:-]{1,128}$/.test(workerId)) throw new Error("El identificador del worker no es válido.");
  const currentSourceId = safeCurrentSourceId(database);
  if (!currentSourceId) return null;
  return database.transaction(() => {
    database.prepare(`
      UPDATE report_jobs SET state = 'cancelled', worker_id = NULL, lease_until = NULL, finished_at = ?, error_code = 'cancelled'
      WHERE state = 'cancel_requested' AND lease_until <= ?
    `).run(now, now);
    database.prepare(`
      UPDATE report_jobs SET state = 'failed', worker_id = NULL, lease_until = NULL, finished_at = ?, error_code = 'job_expired'
      WHERE state = 'queued' AND EXISTS (SELECT 1 FROM attendance_snapshots s WHERE s.id = snapshot_id AND s.hard_expires_at <= ?)
    `).run(now, now);
    database.prepare(`
      UPDATE report_jobs SET state = 'failed', finished_at = ?, error_code = 'authorization_revoked'
      WHERE state = 'queued' AND NOT EXISTS (
        SELECT 1 FROM users u WHERE u.id = requested_by_user_id AND u.active = 1
          AND u.session_version = requested_by_session_version AND u.role IN ('admin', 'operator')
      )
    `).run(now);
    database.prepare(`
      UPDATE report_jobs SET state = 'failed', worker_id = NULL, lease_until = NULL, finished_at = ?, error_code = 'source_changed'
      WHERE state IN ('queued', 'running') AND source_id <> ? AND (state = 'queued' OR lease_until <= ?)
    `).run(now, currentSourceId, now);
    database.prepare(`
      UPDATE report_jobs SET state = 'failed', worker_id = NULL, lease_until = NULL, finished_at = ?, error_code = 'authorization_revoked'
      WHERE state = 'running' AND lease_until <= ? AND (
        attempt >= max_attempts OR
        NOT EXISTS (SELECT 1 FROM users u WHERE u.id = requested_by_user_id AND u.active = 1
          AND u.session_version = requested_by_session_version AND u.role IN ('admin', 'operator')) OR
        NOT EXISTS (SELECT 1 FROM attendance_snapshots s WHERE s.id = snapshot_id AND s.hard_expires_at > ?)
        OR source_id <> ?
      )
    `).run(now, now, now, currentSourceId);
    database.prepare(`
      UPDATE report_jobs SET state = 'queued', worker_id = NULL, lease_until = NULL, next_attempt_at = ?, error_code = 'lease_expired'
      WHERE state = 'running' AND lease_until <= ? AND attempt < max_attempts
        AND EXISTS (SELECT 1 FROM users u WHERE u.id = requested_by_user_id AND u.active = 1
          AND u.session_version = requested_by_session_version AND u.role IN ('admin', 'operator'))
        AND EXISTS (SELECT 1 FROM attendance_snapshots s WHERE s.id = snapshot_id AND s.hard_expires_at > ?)
        AND source_id = ?
    `).run(now, now, now, currentSourceId);

    const row = database.prepare(`
      SELECT j.id FROM report_jobs j
      JOIN users u ON u.id = j.requested_by_user_id AND u.active = 1
        AND u.session_version = j.requested_by_session_version AND u.role IN ('admin', 'operator')
      JOIN attendance_snapshots s ON s.id = j.snapshot_id AND s.hard_expires_at > ?
      WHERE j.state = 'queued' AND j.next_attempt_at <= ? AND j.attempt < j.max_attempts
        AND j.source_id = ?
        AND NOT EXISTS (SELECT 1 FROM report_jobs active WHERE active.state IN ('running', 'cancel_requested'))
      ORDER BY j.next_attempt_at, j.created_at, j.id LIMIT 1
    `).get(now, now, currentSourceId) as { id: string } | undefined;
    if (!row) return null;
    const update = database.prepare(`
      UPDATE report_jobs SET state = 'running', worker_id = ?, lease_until = ?, attempt = attempt + 1,
        progress_done = 0, started_at = COALESCE(started_at, ?), error_code = NULL
      WHERE id = ? AND state = 'queued'
    `).run(workerId, now + LEASE_MS, now, row.id);
    if (update.changes !== 1) return null;
    return readClaimedJob(database, row.id)!;
  }).immediate() as ClaimedJob | null;
}

export function renewJobLease(database: SqliteDatabase, claim: JobClaim, progressDone: number, now = Date.now()): boolean {
  if (!Number.isSafeInteger(progressDone) || progressDone < 0) return false;
  const currentSourceId = safeCurrentSourceId(database);
  if (!currentSourceId) return false;
  const result = database.prepare(`
    UPDATE report_jobs SET progress_done = ?, lease_until = ?
    WHERE id = ? AND state = 'running' AND worker_id = ? AND attempt = ? AND lease_until > ?
      AND progress_done <= ? AND progress_total >= ?
      AND source_id = ?
      AND EXISTS (SELECT 1 FROM users u WHERE u.id = requested_by_user_id AND u.active = 1
        AND u.session_version = requested_by_session_version AND u.role IN ('admin', 'operator'))
  `).run(progressDone, now + LEASE_MS, claim.id, claim.workerId, claim.attempt, now, progressDone, progressDone, currentSourceId);
  return result.changes === 1;
}

export function completeJob(database: SqliteDatabase, claim: JobClaim, artifact: ReportArtifact, now = Date.now()): boolean {
  const job = database.prepare("SELECT format, progress_total, source_id FROM report_jobs WHERE id = ?").get(claim.id) as { format: ReportFormat; progress_total: number; source_id: string } | undefined;
  if (!job || !isValidArtifact(artifact, job.format, now) || safeCurrentSourceId(database) !== job.source_id) return false;
  return database.transaction(() => {
    const result = database.prepare(`
      UPDATE report_jobs SET state = 'completed', progress_done = progress_total, worker_id = NULL,
        lease_until = NULL, finished_at = ?, error_code = NULL
      WHERE id = ? AND state = 'running' AND worker_id = ? AND attempt = ? AND lease_until > ?
        AND source_id = ?
        AND EXISTS (SELECT 1 FROM attendance_snapshots s WHERE s.id = snapshot_id AND s.hard_expires_at > ?)
        AND EXISTS (SELECT 1 FROM users u WHERE u.id = requested_by_user_id AND u.active = 1
          AND u.session_version = requested_by_session_version AND u.role IN ('admin', 'operator'))
    `).run(now, claim.id, claim.workerId, claim.attempt, now, job.source_id, now);
    if (result.changes !== 1) return false;
    database.prepare(`
      INSERT INTO report_files (job_id, storage_key, mime_type, byte_size, sha256, created_at, expires_at)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `).run(claim.id, artifact.storageKey, artifact.mimeType, artifact.byteSize, artifact.sha256, now, artifact.expiresAt);
    return true;
  }).immediate();
}

export function failJob(database: SqliteDatabase, claim: JobClaim, errorCode: string, retryable: boolean, now = Date.now()): boolean {
  if (!/^[a-z][a-z0-9_]{0,79}$/.test(errorCode)) throw new Error("El código de error del trabajo no es seguro.");
  return database.transaction(() => {
    const row = database.prepare(`
      SELECT state, attempt, max_attempts, snapshot_id FROM report_jobs
      WHERE id = ? AND state IN ('running', 'cancel_requested') AND worker_id = ? AND attempt = ? AND lease_until > ?
    `).get(claim.id, claim.workerId, claim.attempt, now) as { state: ReportJobState; attempt: number; max_attempts: number; snapshot_id: string } | undefined;
    if (!row) return false;
    if (row.state === "cancel_requested") {
      database.prepare(`UPDATE report_jobs SET state = 'cancelled', worker_id = NULL, lease_until = NULL, finished_at = ?, error_code = 'cancelled' WHERE id = ?`).run(now, claim.id);
      return true;
    }
    const canRetry = retryable && row.attempt < row.max_attempts && Boolean(database.prepare("SELECT 1 FROM attendance_snapshots WHERE id = ? AND hard_expires_at > ?").get(row.snapshot_id, now));
    database.prepare(`
      UPDATE report_jobs SET state = ?, worker_id = NULL, lease_until = NULL, next_attempt_at = ?,
        finished_at = ?, error_code = ? WHERE id = ?
    `).run(canRetry ? "queued" : "failed", canRetry ? now + Math.min(60_000, row.attempt * 5_000) : now, canRetry ? null : now, errorCode, claim.id);
    return true;
  }).immediate();
}

export function requestJobCancellation(database: SqliteDatabase, actor: ActivePrincipal, id: string, now = Date.now()): JobSummary {
  assertActiveActor(database, actor, "reports:read:own");
  const current = findJobRow(database, id);
  assertJobAccess(current, actor);
  database.transaction(() => {
    database.prepare(`
      UPDATE report_jobs SET state = 'cancelled', finished_at = ?, error_code = 'cancelled'
      WHERE id = ? AND state = 'queued'
    `).run(now, id);
    database.prepare(`UPDATE report_jobs SET state = 'cancel_requested' WHERE id = ? AND state = 'running'`).run(id);
  }).immediate();
  writeAuditEvent(database, { actorUserId: actor.id, action: "report.cancel", outcome: "success", now });
  return readJobSummary(database, id, now);
}

export async function deleteJob(
  database: SqliteDatabase,
  actor: ActivePrincipal,
  id: string,
  dataDirectory: string,
  now = Date.now(),
): Promise<void> {
  assertActiveActor(database, actor, "reports:read:own");
  let storageKey: string | undefined;

  database.transaction(() => {
    const current = findJobRow(database, id);
    assertJobAccess(current, actor);
    if (["queued", "running", "cancel_requested"].includes(current.state)) {
      throw new ApiError(409, "job_not_deletable", "Cancela el trabajo antes de borrarlo.");
    }

    storageKey = (database.prepare("SELECT storage_key FROM report_files WHERE job_id = ?")
      .get(id) as { storage_key: string } | undefined)?.storage_key;
    database.prepare("UPDATE report_jobs SET retry_of = NULL WHERE retry_of = ?").run(id);
    database.prepare("DELETE FROM report_jobs WHERE id = ?").run(id);
    writeAuditEvent(database, { actorUserId: actor.id, action: "report.delete", outcome: "success", now });
  }).immediate();

  if (!storageKey) return;
  if (!REPORT_KEY.test(storageKey)) {
    logArtifactCleanupFailure(id);
    return;
  }
  const reportDirectory = resolve(dataDirectory, "reports");
  const directoryStat = await lstat(reportDirectory).catch((error: unknown) => {
    if (!isMissingFile(error)) logArtifactCleanupFailure(id);
    return null;
  });
  if (!directoryStat) return;
  if (!directoryStat.isDirectory() || directoryStat.isSymbolicLink()) {
    logArtifactCleanupFailure(id);
    return;
  }

  const artifactPath = resolve(reportDirectory, storageKey);
  const artifactStat = await lstat(artifactPath).catch((error: unknown) => {
    if (!isMissingFile(error)) logArtifactCleanupFailure(id);
    return null;
  });
  if (!artifactStat) return;
  if (!artifactStat.isFile() || artifactStat.isSymbolicLink()) {
    logArtifactCleanupFailure(id);
    return;
  }
  await rm(artifactPath, { force: true }).catch((error: unknown) => {
    if (!isMissingFile(error)) logArtifactCleanupFailure(id);
  });
}

export function getJob(database: SqliteDatabase, actor: ActivePrincipal, id: string, now = Date.now()): JobSummary {
  assertActiveActor(database, actor, "reports:read:own");
  const row = findJobRow(database, id);
  assertJobAccess(row, actor);
  return toSummary(database, row, now);
}

export function listJobs(database: SqliteDatabase, actor: ActivePrincipal, now = Date.now()): JobSummary[] {
  assertActiveActor(database, actor, "reports:read:own");
  const rows = actor.role === "admin"
    ? database.prepare(`${JOB_SELECT} ORDER BY j.created_at DESC, j.id DESC LIMIT 100`).all() as JobRow[]
    : database.prepare(`${JOB_SELECT} WHERE j.requested_by_user_id = ? ORDER BY j.created_at DESC, j.id DESC LIMIT 100`).all(actor.id) as JobRow[];
  return rows.map((row) => toSummary(database, row, now));
}

export function retryJob(database: SqliteDatabase, actor: ActivePrincipal, id: string, now = Date.now()): JobSummary {
  assertActiveActor(database, actor, "reports:create");
  const original = findJobRow(database, id);
  assertJobAccess(original, actor);
  if (original.state !== "failed") throw new ApiError(409, "job_not_retryable", "Solo se pueden reintentar trabajos fallidos.");
  const retryId = database.transaction(() => {
    const existing = database.prepare("SELECT id FROM report_jobs WHERE retry_of = ?").get(id) as { id: string } | undefined;
    if (existing) return existing.id;
    const snapshot = database.prepare("SELECT expires_at, hard_expires_at, source_id FROM attendance_snapshots WHERE id = ?").get(original.snapshot_id) as
      | { expires_at: number; hard_expires_at: number; source_id: string }
      | undefined;
    if (!snapshot || snapshot.hard_expires_at <= now || snapshot.source_id !== original.source_id || safeCurrentSourceId(database) !== original.source_id) {
      throw new ApiError(410, "job_snapshot_expired", "La consulta original venció o cambió la conexión; genera una nueva consulta.");
    }
    assertActiveActor(database, actor, "reports:create");
    const newId = randomUUID();
    database.prepare(`
      INSERT INTO report_jobs (
        id, requested_by_user_id, requested_by_session_version, snapshot_id, source_id, format, selection_json, resources_json,
        template_id, template_version, template_config_json, export_settings_json, state, max_attempts, next_attempt_at, progress_total, retry_of, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'queued', ?, ?, ?, ?, ?)
    `).run(
      newId, original.requested_by_user_id, original.requested_by_session_version, original.snapshot_id, original.source_id,
      original.format, original.selection_json, original.resources_json, original.template_id, original.template_version, original.template_config_json, original.export_settings_json,
      MAX_ATTEMPTS, now, original.progress_total, id, now,
    );
    database.prepare("INSERT INTO report_job_assets (job_id, slot, asset_id) SELECT ?, slot, asset_id FROM report_job_assets WHERE job_id = ?")
      .run(newId, id);
    database.prepare("UPDATE attendance_snapshots SET expires_at = hard_expires_at WHERE id = ?").run(original.snapshot_id);
    writeAuditEvent(database, { actorUserId: actor.id, action: "report.retry", outcome: "success", now });
    return newId;
  }).immediate() as string;
  return readJobSummary(database, retryId, now);
}

export function getReportFile(database: SqliteDatabase, actor: ActivePrincipal, id: string, now = Date.now()): {
  storageKey: string; mimeType: string; byteSize: number; sha256: string;
} {
  assertActiveActor(database, actor, "reports:read:own");
  const job = findJobRow(database, id);
  assertJobAccess(job, actor);
  const file = database.prepare(`
    SELECT storage_key, mime_type, byte_size, sha256, expires_at FROM report_files WHERE job_id = ?
  `).get(id) as { storage_key: string; mime_type: string; byte_size: number; sha256: string; expires_at: number } | undefined;
  if (job.state !== "completed" || !file || file.expires_at <= now) throw new ApiError(404, "report_not_available", "El reporte no está disponible para descarga.");
  return { storageKey: file.storage_key, mimeType: file.mime_type, byteSize: file.byte_size, sha256: file.sha256 };
}

function assertActiveActor(database: SqliteDatabase, actor: ActivePrincipal, permission: "reports:create" | "reports:read:own"): void {
  if (!findActiveSessionUser(database, actor.id, actor.sessionVersion)) throw new ApiError(401, "unauthenticated", "Inicia sesión para continuar.");
  if (!hasPermission(actor.role, permission)) throw new ApiError(403, "forbidden", "No tienes permiso para realizar esta acción.");
}

function assertJobAccess(row: JobRow | undefined, actor: ActivePrincipal): asserts row is JobRow {
  if (!row || (row.requested_by_user_id !== actor.id && actor.role !== "admin")) throw new ApiError(404, "job_not_found", "El trabajo no está disponible.");
}

const JOB_SELECT = `
  SELECT j.id, j.requested_by_user_id, j.requested_by_session_version, j.snapshot_id, j.source_id, j.format,
      j.selection_json, j.resources_json, j.template_id, j.template_version, j.template_config_json, j.export_settings_json, j.state, j.attempt, j.max_attempts, j.worker_id,
    j.lease_until, j.progress_done, j.progress_total, j.error_code, j.created_at, j.started_at, j.finished_at,
    s.expires_at AS snapshot_expires_at
  FROM report_jobs j LEFT JOIN attendance_snapshots s ON s.id = j.snapshot_id
`;

function findJobRow(database: SqliteDatabase, id: string): JobRow | undefined {
  return database.prepare(`${JOB_SELECT} WHERE j.id = ?`).get(id) as JobRow | undefined;
}

function readJobSummary(database: SqliteDatabase, id: string, now: number): JobSummary {
  const row = findJobRow(database, id);
  if (!row) throw new Error("El trabajo encolado no está disponible.");
  return toSummary(database, row, now);
}

function toSummary(database: SqliteDatabase, row: JobRow, now: number): JobSummary {
  const file = database.prepare("SELECT expires_at FROM report_files WHERE job_id = ?").get(row.id) as { expires_at: number } | undefined;
  return {
    id: row.id,
    format: row.format,
    state: row.state,
    selectedCount: row.progress_total,
    progress: { done: row.progress_done, total: row.progress_total },
    attempt: row.attempt,
    maxAttempts: row.max_attempts,
    errorCode: row.error_code,
    createdAt: row.created_at,
    startedAt: row.started_at,
    finishedAt: row.finished_at,
    expiresAt: file?.expires_at ?? row.snapshot_expires_at,
    downloadable: row.state === "completed" && Boolean(file && file.expires_at > now),
  };
}

function readClaimedJob(database: SqliteDatabase, id: string): ClaimedJob | undefined {
  const row = database.prepare(`
    SELECT j.id, j.requested_by_user_id, j.requested_by_session_version, j.snapshot_id, j.source_id, j.format,
      j.selection_json, j.resources_json, j.template_id, j.template_version, j.template_config_json, j.export_settings_json, j.attempt, j.worker_id, j.lease_until,
      j.progress_total
    FROM report_jobs j WHERE j.id = ? AND j.state = 'running'
  `).get(id) as {
    id: string; requested_by_user_id: string; requested_by_session_version: number; snapshot_id: string;
    source_id: string; format: ReportFormat; selection_json: string; resources_json: string; template_id: string | null; template_version: number | null;
    template_config_json: string | null; export_settings_json: string; attempt: number; worker_id: string; lease_until: number; progress_total: number;
  } | undefined;
  if (!row) return undefined;
  return {
    id: row.id, ownerId: row.requested_by_user_id, sessionVersion: row.requested_by_session_version,
    snapshotId: row.snapshot_id, sourceId: row.source_id, format: row.format,
    employeeIds: z.array(z.string()).max(100).parse(JSON.parse(row.selection_json)),
    resources: z.object({ backgroundAssetId: z.string().nullable(), photosByEmployeeId: z.record(z.string(), z.string()) }).strict().parse(JSON.parse(row.resources_json)),
    templateId: row.template_id,
    templateVersion: row.template_version,
    template: row.template_config_json ? JSON.parse(row.template_config_json) as unknown : null,
    exportSettings: exportSettingsSchema.parse(JSON.parse(row.export_settings_json) as unknown),
    progressTotal: row.progress_total, workerId: row.worker_id, leaseUntil: row.lease_until, attempt: row.attempt,
  };
}

function resolvePdfResources(
  database: SqliteDatabase,
  employees: Array<{ id: string; code: string }>,
  backgroundAssetId: string | null,
): { backgroundAssetId: string | null; photosByEmployeeId: Record<string, string> } {
  const photosByEmployeeId: Record<string, string> = {};
  const codes = [...new Set(employees.map(({ code }) => code))];
  if (codes.length) {
    const placeholders = codes.map(() => "?").join(",");
    const rows = database.prepare(`
      SELECT employee_code, id FROM report_assets WHERE kind = 'photo' AND archived_at IS NULL AND employee_code IN (${placeholders})
      ORDER BY created_at DESC, id DESC
    `).all(...codes) as Array<{ employee_code: string; id: string }>;
    const latestByCode = new Map<string, string>();
    for (const row of rows) if (!latestByCode.has(row.employee_code)) latestByCode.set(row.employee_code, row.id);
    for (const employee of employees) {
      const assetId = latestByCode.get(employee.code);
      if (assetId) photosByEmployeeId[employee.id] = assetId;
    }
  }
  return { backgroundAssetId, photosByEmployeeId };
}

function isValidArtifact(artifact: ReportArtifact, format: ReportFormat, now: number): boolean {
  const expectedTypes: Record<ReportFormat, string> = {
    pdf: "application/pdf",
    xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    csv: "text/csv; charset=utf-8",
    json: "application/json; charset=utf-8",
  };
  return /^[0-9a-f-]{36}-[1-5]\.(?:pdf|xlsx|csv|json)$/.test(artifact.storageKey)
    && artifact.mimeType === expectedTypes[format]
    && Number.isSafeInteger(artifact.byteSize) && artifact.byteSize > 0 && artifact.byteSize <= 100 * 1024 * 1024
    && /^[0-9a-f]{64}$/.test(artifact.sha256)
    && Number.isSafeInteger(artifact.expiresAt) && artifact.expiresAt > now && artifact.expiresAt <= now + REPORT_TTL_MS;
}

function safeCurrentSourceId(database: SqliteDatabase): string | null {
  try {
    return getBioTimeSourceId(database);
  } catch {
    return null;
  }
}
