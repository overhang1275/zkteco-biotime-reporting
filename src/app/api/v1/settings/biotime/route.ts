import { randomUUID } from "node:crypto";
import { NextRequest } from "next/server";
import { ApiError, apiFailure, apiJson, readJsonBody } from "@/server/api/http";
import { getActivePrincipal } from "@/server/auth/session";
import { biotimeConnectionSchema } from "@/server/biotime/setup-connection";
import { closeBioTimePool, inspectReadOnlyProfile } from "@/server/biotime/pool";
import { getAppDatabase } from "@/server/database/app-database";
import { encryptSecret } from "@/server/security/encryption";
import { writeAuditEvent } from "@/server/security/audit";
import { isSameOriginRequest } from "@/server/security/environment";

export const runtime = "nodejs";

export async function PUT(request: NextRequest) {
  const requestId = randomUUID();
  try {
    if (!isSameOriginRequest(request)) throw new ApiError(403, "same_origin_required", "La solicitud no proviene de esta instalación.");
    const principal = await getActivePrincipal("settings:manage");
    const input = biotimeConnectionSchema.parse(await readJsonBody(request, 4_096));
    let inspection;
    try {
      inspection = await inspectReadOnlyProfile(input);
    } catch {
      throw new ApiError(422, "biotime_validation_failed", "No se pudo validar la conexión, el esquema y los permisos de solo lectura. La configuración anterior se conserva.");
    }

    const database = getAppDatabase();
    const encryptedPassword = JSON.stringify(encryptSecret(input.password));
    database.transaction(() => {
      database.prepare(`
        INSERT INTO biotime_connection (id, host, port, database_name, schema_name, username, password_encrypted_json, ssl_mode, checked_at)
        VALUES (1, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET host = excluded.host, port = excluded.port,
          database_name = excluded.database_name, schema_name = excluded.schema_name,
          username = excluded.username, password_encrypted_json = excluded.password_encrypted_json,
          ssl_mode = excluded.ssl_mode, checked_at = excluded.checked_at
      `).run(input.host, input.port, input.databaseName, input.schemaName, input.username, encryptedPassword, input.sslMode, Date.now());
      writeAuditEvent(database, { actorUserId: principal.id, action: "settings.biotime.updated", outcome: "success", requestId });
    })();
    await closeBioTimePool();
    return apiJson({ biotime: { configured: true, host: input.host, port: input.port, databaseName: input.databaseName, schemaName: input.schemaName, username: input.username, sslMode: input.sslMode, passwordConfigured: true }, inspection: { databaseVersion: inspection.databaseVersion, transactionTimezone: inspection.transactionTimezone } }, 200, requestId);
  } catch (error) {
    return apiFailure(error, requestId);
  }
}
