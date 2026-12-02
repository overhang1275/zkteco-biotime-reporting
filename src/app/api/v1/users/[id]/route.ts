import { randomUUID } from "node:crypto";
import { NextRequest } from "next/server";
import { z } from "zod";
import { ApiError, apiFailure, apiJson, readJsonBody } from "@/server/api/http";
import { getActivePrincipal } from "@/server/auth/session";
import { findUserById, setUserActive, setUserPassword, setUserRole } from "@/server/auth/users";
import { getAppDatabase } from "@/server/database/app-database";
import { writeAuditEvent } from "@/server/security/audit";
import { isSameOriginRequest } from "@/server/security/environment";

export const runtime = "nodejs";

const updateUserSchema = z.object({
  role: z.enum(["admin", "operator", "viewer"]).optional(),
  active: z.boolean().optional(),
}).strict().refine((input) => input.role !== undefined || input.active !== undefined, "Indica un cambio de rol o estado.");
const resetPasswordSchema = z.object({ password: z.string().min(12).max(256) }).strict();

export async function PATCH(request: NextRequest, context: { params: Promise<{ id: string }> }) {
  const requestId = randomUUID();
  try {
    if (!isSameOriginRequest(request)) throw new ApiError(403, "same_origin_required", "La solicitud no proviene de esta instalación.");
    const principal = await getActivePrincipal("users:manage");
    const { id } = await context.params;
    if (id === principal.id) throw new ApiError(409, "self_change_not_allowed", "No puedes cambiar tu propio rol o estado desde esta pantalla.");
    const input = updateUserSchema.parse(await readJsonBody(request, 2_048));
    const database = getAppDatabase();
    if (!findUserById(database, id)) throw new ApiError(404, "user_not_found", "La cuenta no está disponible.");
    let user;
    try {
      user = input.role !== undefined
        ? setUserRole(database, id, input.role)
        : setUserActive(database, id, input.active!);
    } catch (error) {
      if (isLastAdministratorConstraint(error)) throw new ApiError(409, "last_active_admin", "Debe permanecer al menos un administrador activo.");
      throw error;
    }
    if (!user) throw new ApiError(404, "user_not_found", "La cuenta no está disponible.");
    writeAuditEvent(database, { actorUserId: principal.id, action: input.role !== undefined ? "user.role_changed" : "user.status_changed", outcome: "success", requestId });
    return apiJson({ user }, 200, requestId);
  } catch (error) {
    return apiFailure(error, requestId);
  }
}

export async function PUT(request: NextRequest, context: { params: Promise<{ id: string }> }) {
  const requestId = randomUUID();
  try {
    if (!isSameOriginRequest(request)) throw new ApiError(403, "same_origin_required", "La solicitud no proviene de esta instalación.");
    const principal = await getActivePrincipal("users:manage");
    const { id } = await context.params;
    const { password } = resetPasswordSchema.parse(await readJsonBody(request, 2_048));
    const database = getAppDatabase();
    const user = await setUserPassword(database, id, password);
    if (!user) throw new ApiError(404, "user_not_found", "La cuenta no está disponible.");
    writeAuditEvent(database, { actorUserId: principal.id, action: "user.password_reset", outcome: "success", requestId });
    return apiJson({ user }, 200, requestId);
  } catch (error) {
    return apiFailure(error, requestId);
  }
}

function isLastAdministratorConstraint(error: unknown): boolean {
  return error instanceof Error && /last active administrator/i.test(error.message);
}
