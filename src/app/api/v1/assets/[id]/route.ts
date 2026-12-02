import { NextRequest } from "next/server";
import { z } from "zod";
import { ApiError, apiFailure, apiJson, readJsonBody } from "@/server/api/http";
import { readBoundedFormData } from "@/server/api/multipart";
import { getActivePrincipal } from "@/server/auth/session";
import { getAppDatabase } from "@/server/database/app-database";
import { isSameOriginRequest, readRequiredSecret } from "@/server/security/environment";
import { consumeRateLimit } from "@/server/security/rate-limit";
import {
  archiveAsset, AssetArchivedError, AssetInUseError, AssetInputError, AssetNotFoundError,
  AssetStorageLimitError, deleteAsset, isAssetId, replaceAsset,
} from "@/server/storage/assets";

export const runtime = "nodejs";

const MAX_REQUEST_BYTES = 10 * 1024 * 1024 + 128 * 1024;
const archivedSchema = z.object({ archived: z.boolean() }).strict();

export async function PATCH(request: NextRequest, context: { params: Promise<{ id: string }> }) {
  try {
    assertMutationOrigin(request);
    const principal = await getActivePrincipal("assets:manage");
    const { id } = await context.params;
    if (!isAssetId(id)) throw new ApiError(404, "asset_not_found", "El recurso no está disponible.");
    const input = archivedSchema.parse(await readJsonBody(request, 4096));
    const asset = archiveAsset(getAppDatabase(), principal.id, id, input.archived);
    return apiJson({ asset });
  } catch (error) {
    return handleAssetError(error);
  }
}

export async function PUT(request: NextRequest, context: { params: Promise<{ id: string }> }) {
  try {
    assertMutationOrigin(request);
    const principal = await getActivePrincipal("assets:manage");
    const { id } = await context.params;
    if (!isAssetId(id)) throw new ApiError(404, "asset_not_found", "El recurso no está disponible.");
    const database = getAppDatabase();
    if (!consumeRateLimit(database, { scope: "asset.upload", key: principal.id, hmacKey: readRequiredSecret("AUTH_SECRET"), limit: 10, windowMs: 60 * 60_000 })) {
      throw new ApiError(429, "rate_limited", "Se alcanzó el límite de cargas de recursos.");
    }
    const declaredLength = request.headers.get("content-length");
    const contentLength = declaredLength === null ? null : Number(declaredLength);
    if (contentLength !== null && (!Number.isSafeInteger(contentLength) || contentLength < 1 || contentLength > MAX_REQUEST_BYTES)) {
      throw new ApiError(413, "payload_too_large", "La carga debe tener tamaño declarado y no superar 10 MiB.");
    }
    const form = await readBoundedFormData(request, MAX_REQUEST_BYTES);
    const file = form.get("file");
    if (!(file instanceof File) || form.getAll("file").length !== 1 || form.getAll("files").length > 0) {
      throw new ApiError(400, "invalid_upload", "Selecciona una sola imagen para reemplazar el recurso.");
    }
    const asset = await replaceAsset(database, process.env.DATA_DIR ?? "./data", principal.id, id, {
      fileName: file.name, mimeType: file.type, bytes: new Uint8Array(await file.arrayBuffer()),
    });
    return apiJson({ asset });
  } catch (error) {
    return handleAssetError(error);
  }
}

export async function DELETE(request: NextRequest, context: { params: Promise<{ id: string }> }) {
  try {
    assertMutationOrigin(request);
    const principal = await getActivePrincipal("assets:manage");
    const { id } = await context.params;
    if (!isAssetId(id)) throw new ApiError(404, "asset_not_found", "El recurso no está disponible.");
    await deleteAsset(getAppDatabase(), process.env.DATA_DIR ?? "./data", principal.id, id);
    return new Response(null, { status: 204, headers: { "Cache-Control": "private, no-store" } });
  } catch (error) {
    return handleAssetError(error);
  }
}

function assertMutationOrigin(request: NextRequest): void {
  if (!isSameOriginRequest(request)) throw new ApiError(403, "same_origin_required", "La solicitud no proviene de esta instalación.");
}

function handleAssetError(error: unknown): Response {
  if (error instanceof AssetNotFoundError) return apiFailure(new ApiError(404, "asset_not_found", "El recurso no está disponible."));
  if (error instanceof AssetInUseError) return apiFailure(new ApiError(409, "asset_in_use", error.message));
  if (error instanceof AssetArchivedError) return apiFailure(new ApiError(409, "asset_archived", error.message));
  if (error instanceof AssetInputError) return apiFailure(new ApiError(422, "invalid_image", error.message));
  if (error instanceof AssetStorageLimitError) return apiFailure(new ApiError(507, "storage_limit", error.message));
  return apiFailure(error);
}
