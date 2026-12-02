import { createHash, randomUUID } from "node:crypto";
import { chmod, lstat, mkdir, rename, rm, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import type { Database as SqliteDatabase } from "better-sqlite3";
import sharp from "sharp";
import { defaultPdfTemplate, pdfTemplateSchema } from "../../lib/pdf-template";
import type { AttendanceEmployee } from "../../server/biotime/queries";
import { sundayWeekNumber, type AttendancePeriod } from "../../server/biotime/dates";
import { completeJob, failJob, renewJobLease, type ClaimedJob, type ReportArtifact } from "../../server/reporting/jobs";
import { readAttendanceSnapshotSelection } from "../../server/reporting/snapshots";
import { readAsset } from "../../server/storage/assets";
import { renderCsv, renderJson, renderXlsx, exportMimeType } from "../../server/reporting/exports";
import { renderPdfInThread } from "./render-thread-client";

const REPORT_TTL_MS = 7 * 24 * 60 * 60_000;

export async function renderClaimedJob(
  database: SqliteDatabase,
  dataDirectory: string,
  claim: ClaimedJob,
  signal: AbortSignal,
  now = Date.now(),
): Promise<boolean> {
  let temporaryPath: string | null = null;
  let publishedPath: string | null = null;
  try {
    const selection = readAttendanceSnapshotSelection(database, claim.snapshotId, claim.ownerId, claim.sourceId, claim.employeeIds, now);
    if (signal.aborted) throw new Error("cancelled");
    const bytes = await renderForClaim(database, dataDirectory, claim, selection.employees, selection.period, signal);
    const extension = claim.format;
    const storageKey = `${claim.id}-${claim.attempt}.${extension}`;
    const root = resolve(dataDirectory, "reports");
    await mkdir(root, { recursive: true, mode: 0o700 });
    const rootStat = await lstat(root);
    if (!rootStat.isDirectory() || rootStat.isSymbolicLink()) throw new Error("report_storage_unavailable");
    await chmod(root, 0o700);
    temporaryPath = resolve(root, `${randomUUID()}.tmp`);
    publishedPath = resolve(root, storageKey);
    await writeFile(temporaryPath, bytes, { flag: "wx", mode: 0o600 });
    if (signal.aborted) throw new Error("cancelled");
    await rename(temporaryPath, publishedPath);
    temporaryPath = null;
    const artifact: ReportArtifact = {
      storageKey,
      mimeType: exportMimeType(claim.format),
      byteSize: bytes.byteLength,
      sha256: createHash("sha256").update(bytes).digest("hex"),
      expiresAt: now + REPORT_TTL_MS,
    };
    if (!completeJob(database, claim, artifact)) throw new Error("claim_lost");
    return true;
  } catch (error) {
    if (temporaryPath) await rm(temporaryPath, { force: true });
    if (publishedPath) await rm(publishedPath, { force: true });
    const code = signal.aborted || (error instanceof Error && error.message === "cancelled") ? "cancelled" : safeErrorCode(error);
    failJob(database, claim, code, false);
    return false;
  }
}

async function renderForClaim(
  database: SqliteDatabase,
  dataDirectory: string,
  claim: ClaimedJob,
  employees: AttendanceEmployee[],
  period: AttendancePeriod,
  signal: AbortSignal,
): Promise<Buffer> {
  if (claim.format === "csv") return renderCsv(employees, claim.exportSettings);
  if (claim.format === "json") return renderJson(employees, period);
  if (claim.format === "xlsx") return renderXlsx(employees, period, claim.exportSettings);

  const definition = pdfTemplateSchema.parse(claim.template ?? defaultPdfTemplate);
  const background = claim.resources.backgroundAssetId
    ? Uint8Array.from((await readAsset(database, dataDirectory, claim.resources.backgroundAssetId))?.bytes ?? [])
    : undefined;
  if (claim.resources.backgroundAssetId && background?.byteLength === 0) throw new Error("template_background_unavailable");
  const whiteBackground = background?.byteLength ? background : Uint8Array.from(await sharp({ create: { width: 1, height: 1, channels: 3, background: "#ffffff" } }).png().toBuffer());
  const renderedEmployees = await Promise.all(employees.map(async (employee) => {
    const photoId = claim.resources.photosByEmployeeId[employee.id];
    const photoBytes = photoId ? (await readAsset(database, dataDirectory, photoId))?.bytes : undefined;
    const photo = photoBytes ? Uint8Array.from(photoBytes) : undefined;
    return {
      id: employee.id, code: employee.code, firstName: employee.firstName, lastName: employee.lastName,
      positionName: employee.positionName, departmentName: employee.departmentName,
      ...(photo ? { photo } : {}),
      punches: employee.punches.map(({ date, time, terminalAlias }) => ({ date, time, terminalAlias })),
    };
  }));
  return renderPdfInThread({
    period: { from: period.from, to: period.to, weekNumber: sundayWeekNumber(period.to) },
    background: whiteBackground,
    template: definition,
    employees: renderedEmployees,
  }, signal, (done) => {
    if (!renewJobLease(database, claim, done)) throw new Error("claim_lost");
  });
}

function safeErrorCode(error: unknown): string {
  const value = error instanceof Error ? error.message : "render_failed";
  return /^[a-z][a-z0-9_]{0,79}$/.test(value) ? value : "render_failed";
}
