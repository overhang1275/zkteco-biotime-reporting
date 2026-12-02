import { createHash } from "node:crypto";
import { lstat, readFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { getActivePrincipal } from "@/server/auth/session";
import { apiFailure, ApiError } from "@/server/api/http";
import { getAppDatabase } from "@/server/database/app-database";
import { getReportFile } from "@/server/reporting/jobs";

export const runtime = "nodejs";

export async function GET(request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    const principal = await getActivePrincipal("reports:read:own");
    const { id } = await context.params;
    const file = getReportFile(getAppDatabase(), principal, id);
    if (!/^[0-9a-f-]{36}-[1-5]\.(?:pdf|xlsx|csv|json)$/.test(file.storageKey)) {
      throw new ApiError(404, "report_not_available", "El reporte no está disponible para descarga.");
    }
    const inline = new URL(request.url).searchParams.get("inline") === "true";
    if (inline && !file.storageKey.endsWith(".pdf")) {
      throw new ApiError(415, "preview_format_not_supported", "Sólo se pueden previsualizar reportes PDF.");
    }
    const root = resolve(process.env.DATA_DIR ?? "./data", "reports");
    const path = resolve(root, file.storageKey);
    const rootStat = await lstat(root).catch(() => null);
    if (!rootStat?.isDirectory() || rootStat.isSymbolicLink() || dirname(path) !== root) {
      throw new ApiError(404, "report_not_available", "El reporte no está disponible para descarga.");
    }
    const stat = await lstat(path).catch(() => null);
    if (!stat?.isFile() || stat.isSymbolicLink() || stat.size !== file.byteSize) {
      throw new ApiError(404, "report_not_available", "El reporte no está disponible para descarga.");
    }
    const bytes = await readFile(path);
    if (createHash("sha256").update(bytes).digest("hex") !== file.sha256) {
      throw new ApiError(404, "report_not_available", "El reporte no está disponible para descarga.");
    }
    const extension = file.storageKey.slice(file.storageKey.lastIndexOf(".") + 1);
    return new Response(bytes, {
      headers: {
        "Content-Type": file.mimeType,
        "Content-Length": String(file.byteSize),
        "Content-Disposition": `${inline ? "inline" : "attachment"}; filename="reporte-${id}.${extension}"`,
        "Cache-Control": "private, no-store",
        "X-Content-Type-Options": "nosniff",
      },
    });
  } catch (error) {
    return apiFailure(error);
  }
}
