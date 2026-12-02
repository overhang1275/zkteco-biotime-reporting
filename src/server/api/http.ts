import { randomUUID } from "node:crypto";
import type { NextRequest } from "next/server";
import { z } from "zod";
import { AuthorizationError, getActivePrincipal, type ActivePrincipal } from "../auth/session";
import { authenticateApiToken, type ApiTokenPrincipal, type ApiTokenScope } from "../auth/api-tokens";
import type { Permission } from "../auth/permissions";
import { getAppDatabase } from "../database/app-database";
import { consumeRateLimit } from "../security/rate-limit";
import { readRequiredSecret } from "../security/environment";
import { BioTimeUnavailableError } from "../biotime/pool";

export type RequestPrincipal = (ActivePrincipal & { kind: "user" }) | ApiTokenPrincipal;

export class ApiError extends Error {
  constructor(readonly status: number, readonly code: string, message: string) {
    super(message);
  }
}

const requiredScopes: Partial<Record<Permission, ApiTokenScope>> = {
  "attendance:read": "attendance:read",
};

export async function getProtectedPrincipal(
  request: NextRequest,
  permission: Permission,
  tokenScope = requiredScopes[permission],
): Promise<RequestPrincipal> {
  const database = getAppDatabase();
  const authorization = request.headers.get("authorization");
  let principal: RequestPrincipal;
  if (authorization !== null) {
    const match = /^Bearer (btr_[A-Za-z0-9_-]{43})$/.exec(authorization);
    const integration = match ? authenticateApiToken(database, match[1]) : null;
    if (!integration) throw new AuthorizationError(401);
    if (!tokenScope || !integration.scopes.includes(tokenScope)) throw new AuthorizationError(403);
    principal = integration;
  } else {
    principal = { ...(await getActivePrincipal(permission)), kind: "user" };
  }

  const allowed = consumeRateLimit(database, {
    scope: "api.v1.read",
    key: `${principal.kind}:${principal.id}`,
    hmacKey: readRequiredSecret("AUTH_SECRET"),
    limit: 60,
    windowMs: 60_000,
  });
  if (!allowed) throw new ApiError(429, "rate_limited", "Se alcanzó el límite de solicitudes.");
  return principal;
}

export async function readJsonBody(request: Request, maximumBytes: number): Promise<unknown> {
  const declaredLength = Number(request.headers.get("content-length") ?? 0);
  if (declaredLength > maximumBytes) throw new ApiError(413, "payload_too_large", "La solicitud supera el tamaño permitido.");
  const reader = request.body?.getReader();
  if (!reader) throw new ApiError(400, "invalid_json", "El cuerpo JSON es obligatorio.");
  const chunks: Uint8Array[] = [];
  let bytes = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > maximumBytes) {
        await reader.cancel();
        throw new ApiError(413, "payload_too_large", "La solicitud supera el tamaño permitido.");
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const text = new TextDecoder().decode(Buffer.concat(chunks.map((chunk) => Buffer.from(chunk))));
  try {
    return JSON.parse(text) as unknown;
  } catch {
    throw new ApiError(400, "invalid_json", "El cuerpo JSON no es válido.");
  }
}

export function apiJson(data: unknown, status = 200, requestId = randomUUID()): Response {
  return Response.json(data, { status, headers: privateHeaders(requestId) });
}

export function queryParameter(url: URL, name: string, required = false): string | undefined {
  const values = url.searchParams.getAll(name);
  if (values.length > 1 || (required && values.length !== 1)) {
    throw new ApiError(400, "invalid_parameter", `El parámetro ${name} debe aparecer una sola vez.`);
  }
  return values[0];
}

export function decodePageCursor(
  cursor: string | undefined,
  filter: { q?: string; departmentId?: string },
): number {
  if (cursor === undefined) return 0;
  let raw: unknown;
  try {
    raw = JSON.parse(Buffer.from(cursor, "base64url").toString("utf8")) as unknown;
  } catch {
    throw new ApiError(400, "invalid_cursor", "El cursor no es válido.");
  }
  const parsed = z.object({
    offset: z.number().int().min(0).max(100_000),
    q: z.string().nullable(),
    departmentId: z.string().nullable(),
  }).strict().safeParse(raw);
  if (!parsed.success) throw new ApiError(400, "invalid_cursor", "El cursor no es válido.");
  if (parsed.data.q !== (filter.q ?? null) || parsed.data.departmentId !== (filter.departmentId ?? null)) {
    throw new ApiError(400, "invalid_cursor", "El cursor no corresponde a estos filtros.");
  }
  return parsed.data.offset;
}

export function encodePageCursor(
  offset: number | null,
  filter: { q?: string; departmentId?: string },
): string | null {
  return offset === null ? null : Buffer.from(JSON.stringify({
    offset,
    q: filter.q ?? null,
    departmentId: filter.departmentId ?? null,
  })).toString("base64url");
}

export function apiFailure(error: unknown, requestId = randomUUID()): Response {
  if (error instanceof AuthorizationError) {
    return apiJson({ error: { code: error.status === 401 ? "unauthenticated" : "forbidden", message: error.message }, requestId }, error.status, requestId);
  }
  if (error instanceof ApiError) {
    return apiJson({ error: { code: error.code, message: error.message }, requestId }, error.status, requestId);
  }
  if (error instanceof z.ZodError) {
    return apiJson({
      error: {
        code: "invalid_request",
        message: "Revisa los parámetros de la solicitud.",
        fields: error.issues.map((issue) => ({ field: issue.path.join("."), message: issue.message })),
      },
      requestId,
    }, 400, requestId);
  }
  if (error instanceof BioTimeUnavailableError) {
    return apiJson({ error: { code: "biotime_unavailable", message: "No fue posible consultar BioTime." }, requestId }, 503, requestId);
  }
  return apiJson({ error: { code: "internal_error", message: "No fue posible completar la solicitud." }, requestId }, 500, requestId);
}

function privateHeaders(requestId: string): HeadersInit {
  return {
    "Cache-Control": "private, no-store",
    "Vary": "Authorization, Cookie",
    "X-Request-Id": requestId,
  };
}
