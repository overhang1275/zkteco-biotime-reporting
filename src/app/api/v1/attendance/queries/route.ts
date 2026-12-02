import { NextRequest } from "next/server";
import { randomUUID } from "node:crypto";
import { ApiError, apiFailure, apiJson, getProtectedPrincipal, readJsonBody } from "@/server/api/http";
import { getAppDatabase } from "@/server/database/app-database";
import { createAttendanceSnapshot } from "@/server/reporting/attendance";
import { writeAuditEvent } from "@/server/security/audit";
import { consumeRateLimit } from "@/server/security/rate-limit";
import { readRequiredSecret } from "@/server/security/environment";

export const runtime = "nodejs";

export async function POST(request: NextRequest) {
  const requestId = randomUUID();
  try {
    const principal = await getProtectedPrincipal(request, "reports:create");
    if (principal.kind !== "user") throw new ApiError(403, "forbidden", "La integración no puede crear capturas de reportes.");
    const database = getAppDatabase();
    const input = await readJsonBody(request, 16_384);
    if (!consumeRateLimit(database, {
      scope: "api.snapshot.create",
      key: principal.id,
      hmacKey: readRequiredSecret("AUTH_SECRET"),
      limit: 20,
      windowMs: 15 * 60_000,
    })) throw new ApiError(429, "rate_limited", "Se alcanzó el límite de consultas de asistencia.");
    const result = await createAttendanceSnapshot(database, principal, input);
    writeAuditEvent(database, { actorUserId: principal.id, action: "attendance.query.created", outcome: "success", requestId });
    return apiJson(result, 201, requestId);
  } catch (error) {
    return apiFailure(error, requestId);
  }
}
