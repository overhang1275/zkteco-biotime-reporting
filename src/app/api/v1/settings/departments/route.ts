import { randomUUID } from "node:crypto";
import { NextRequest } from "next/server";
import { z } from "zod";
import { ApiError, apiFailure, apiJson, readJsonBody } from "@/server/api/http";
import { getActivePrincipal } from "@/server/auth/session";
import { listDepartments } from "@/server/biotime/queries";
import { getAppDatabase } from "@/server/database/app-database";
import { writeAuditEvent } from "@/server/security/audit";
import { isSameOriginRequest } from "@/server/security/environment";

export const runtime = "nodejs";

const preferencesSchema = z.object({
  departments: z.array(z.object({
    id: z.string().min(1).max(128),
    visible: z.boolean(),
    sortOrder: z.number().int().min(0).max(499),
  }).strict()).min(1).max(500),
}).strict().superRefine(({ departments }, context) => {
  if (!departments.some(({ visible }) => visible)) context.addIssue({ code: "custom", message: "Debe permanecer visible al menos un departamento." });
  if (new Set(departments.map(({ id }) => id)).size !== departments.length) context.addIssue({ code: "custom", message: "No repitas departamentos." });
  const orders = departments.map(({ sortOrder }) => sortOrder).sort((left, right) => left - right);
  if (orders.some((order, index) => order !== index)) context.addIssue({ code: "custom", message: "El orden debe ser consecutivo." });
});

export async function GET() {
  try {
    await getActivePrincipal("settings:manage");
    return apiJson({ items: await listDepartments(getAppDatabase()) });
  } catch (error) {
    return apiFailure(error);
  }
}

export async function PUT(request: NextRequest) {
  const requestId = randomUUID();
  try {
    if (!isSameOriginRequest(request)) throw new ApiError(403, "same_origin_required", "La solicitud no proviene de esta instalación.");
    const principal = await getActivePrincipal("settings:manage");
    const input = preferencesSchema.parse(await readJsonBody(request, 65_536));
    const database = getAppDatabase();
    const catalog = await listDepartments(database);
    if (catalog.length !== input.departments.length || input.departments.some(({ id }) => !catalog.some((department) => department.id === id))) {
      throw new ApiError(409, "department_catalog_changed", "El catálogo de BioTime cambió. Recárgalo antes de guardar.");
    }
    const byId = new Map(catalog.map((department) => [department.id, department]));
    const saved = [...input.departments].sort((left, right) => left.sortOrder - right.sortOrder).map(({ id, visible, sortOrder }) => ({
      id, name: byId.get(id)!.name, visible, sortOrder,
    }));
    database.transaction(() => {
      const upsert = database.prepare(`
        INSERT INTO department_preferences (source_department_id, department_name, visible, sort_order)
        VALUES (?, ?, ?, ?)
        ON CONFLICT(source_department_id) DO UPDATE SET department_name = excluded.department_name,
          visible = excluded.visible, sort_order = excluded.sort_order
      `);
      for (const item of saved) upsert.run(item.id, item.name, item.visible ? 1 : 0, item.sortOrder);
      writeAuditEvent(database, { actorUserId: principal.id, action: "settings.departments.updated", outcome: "success", requestId });
    })();
    return apiJson({ items: saved }, 200, requestId);
  } catch (error) {
    return apiFailure(error, requestId);
  }
}
