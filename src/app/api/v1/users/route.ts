import { randomUUID } from "node:crypto";
import { NextRequest } from "next/server";
import { z } from "zod";
import { ApiError, apiFailure, apiJson, readJsonBody } from "@/server/api/http";
import { getActivePrincipal } from "@/server/auth/session";
import { createUser, listUsers } from "@/server/auth/users";
import { getAppDatabase } from "@/server/database/app-database";
import { writeAuditEvent } from "@/server/security/audit";
import { isSameOriginRequest } from "@/server/security/environment";

export const runtime = "nodejs";

const createUserSchema = z.object({
  login: z.string().trim().min(3).max(120),
  displayName: z.string().trim().min(1).max(160),
  role: z.enum(["admin", "operator", "viewer"]),
  password: z.string().min(12).max(256),
}).strict();

export async function GET() {
  try {
    await getActivePrincipal("users:manage");
    return apiJson({ users: listUsers(getAppDatabase()) });
  } catch (error) {
    return apiFailure(error);
  }
}

export async function POST(request: NextRequest) {
  const requestId = randomUUID();
  try {
    if (!isSameOriginRequest(request)) throw new ApiError(403, "same_origin_required", "La solicitud no proviene de esta instalación.");
    const principal = await getActivePrincipal("users:manage");
    const input = createUserSchema.parse(await readJsonBody(request, 8_192));
    const database = getAppDatabase();
    let user;
    try {
      user = await createUser(database, input);
    } catch (error) {
      if (isUniqueConstraint(error)) throw new ApiError(409, "login_unavailable", "Ese identificador ya está en uso.");
      throw error;
    }
    writeAuditEvent(database, { actorUserId: principal.id, action: "user.created", outcome: "success", requestId });
    return apiJson({ user }, 201, requestId);
  } catch (error) {
    return apiFailure(error, requestId);
  }
}

function isUniqueConstraint(error: unknown): boolean {
  return !!error && typeof error === "object" && "code" in error && error.code === "SQLITE_CONSTRAINT_UNIQUE";
}
