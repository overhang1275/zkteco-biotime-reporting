import { randomUUID } from "node:crypto";
import { NextRequest } from "next/server";
import { ApiError, apiFailure, apiJson, readJsonBody } from "@/server/api/http";
import { getActivePrincipal } from "@/server/auth/session";
import { getAppDatabase } from "@/server/database/app-database";
import { writeAuditEvent } from "@/server/security/audit";
import { isSameOriginRequest } from "@/server/security/environment";
import { companySettingsSchema } from "@/server/settings/company";

export const runtime = "nodejs";

type InstallationRow = { company_name: string | null; report_timezone: string; date_format: "dd/MM/yyyy" | "yyyy-MM-dd" };
type ConnectionRow = {
  host: string; port: number; database_name: string; schema_name: string; username: string;
  ssl_mode: "disable" | "verify"; checked_at: number;
};

export async function GET() {
  try {
    await getActivePrincipal("settings:manage");
    const database = getAppDatabase();
    const company = database.prepare(`
      SELECT company_name, report_timezone, date_format FROM installation WHERE id = 1
    `).get() as InstallationRow | undefined;
    const connection = database.prepare(`
      SELECT host, port, database_name, schema_name, username, ssl_mode, checked_at
      FROM biotime_connection WHERE id = 1
    `).get() as ConnectionRow | undefined;
    return apiJson({
      company: company ? { companyName: company.company_name ?? "", reportTimezone: company.report_timezone, dateFormat: company.date_format } : null,
      biotime: connection ? {
        configured: true,
        host: connection.host,
        port: connection.port,
        databaseName: connection.database_name,
        schemaName: connection.schema_name,
        username: connection.username,
        sslMode: connection.ssl_mode,
        passwordConfigured: true,
        checkedAt: connection.checked_at,
      } : { configured: false, passwordConfigured: false },
    });
  } catch (error) {
    return apiFailure(error);
  }
}

export async function PUT(request: NextRequest) {
  const requestId = randomUUID();
  try {
    if (!isSameOriginRequest(request)) throw new ApiError(403, "same_origin_required", "La solicitud no proviene de esta instalación.");
    const principal = await getActivePrincipal("settings:manage");
    const settings = companySettingsSchema.parse(await readJsonBody(request, 4_096));
    const database = getAppDatabase();
    database.transaction(() => {
      database.prepare(`
        UPDATE installation SET company_name = ?, report_timezone = ?, date_format = ? WHERE id = 1
      `).run(settings.companyName, settings.reportTimezone, settings.dateFormat);
      writeAuditEvent(database, { actorUserId: principal.id, action: "settings.company.updated", outcome: "success", requestId });
    })();
    return apiJson({ company: settings }, 200, requestId);
  } catch (error) {
    return apiFailure(error, requestId);
  }
}
