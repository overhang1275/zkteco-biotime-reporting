import { NextRequest } from "next/server";
import { getActivePrincipal } from "@/server/auth/session";
import { apiFailure, apiJson, ApiError, readJsonBody } from "@/server/api/http";
import { getAppDatabase } from "@/server/database/app-database";
import { enqueueReport } from "@/server/reporting/jobs";
import { isSameOriginRequest, readRequiredSecret } from "@/server/security/environment";
import { consumeRateLimit } from "@/server/security/rate-limit";
import { PdfTemplateArchivedError, PdfTemplateNotFoundError, TemplateDepartmentMismatchError } from "@/server/reporting/templates";

export const runtime = "nodejs";

export async function POST(request: NextRequest) {
  try {
    if (!isSameOriginRequest(request)) throw new ApiError(403, "same_origin_required", "La solicitud no proviene de esta instalación.");
    const principal = await getActivePrincipal("reports:create");
    const database = getAppDatabase();
    if (!consumeRateLimit(database, { scope: "report.enqueue", key: principal.id, hmacKey: readRequiredSecret("AUTH_SECRET"), limit: 20, windowMs: 60_000 })) {
      throw new ApiError(429, "rate_limited", "Se alcanzó el límite de generación de reportes.");
    }
    const body = await readJsonBody(request, 32 * 1024);
    const idempotencyKey = request.headers.get("idempotency-key");
    if (idempotencyKey && body && typeof body === "object" && !Array.isArray(body)
      && "idempotencyKey" in body && body.idempotencyKey !== idempotencyKey) {
      throw new ApiError(400, "idempotency_key_mismatch", "La clave del encabezado y del cuerpo deben coincidir.");
    }
    const input = idempotencyKey && body && typeof body === "object" && !Array.isArray(body)
      ? { ...body, idempotencyKey }
      : body;
    const job = enqueueReport(database, principal, input);
    return apiJson({ job }, 202);
  } catch (error) {
    if (error instanceof PdfTemplateNotFoundError) return apiFailure(new ApiError(404, "template_not_found", "La plantilla no está disponible."));
    if (error instanceof PdfTemplateArchivedError) return apiFailure(new ApiError(409, "template_archived", "La plantilla está archivada."));
    if (error instanceof TemplateDepartmentMismatchError) return apiFailure(new ApiError(422, "template_department_mismatch", error.message));
    return apiFailure(error);
  }
}
