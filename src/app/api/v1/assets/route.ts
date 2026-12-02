import { NextRequest } from "next/server";
import { z } from "zod";
import { getActivePrincipal } from "@/server/auth/session";
import { apiFailure, apiJson, ApiError } from "@/server/api/http";
import { getAppDatabase } from "@/server/database/app-database";
import { isSameOriginRequest, readRequiredSecret } from "@/server/security/environment";
import { consumeRateLimit } from "@/server/security/rate-limit";
import { readBoundedFormData } from "@/server/api/multipart";
import { AssetInputError, AssetStorageLimitError, listAssets, saveAsset } from "@/server/storage/assets";

export const runtime = "nodejs";

const MAX_REQUEST_BYTES = 10 * 1024 * 1024 + 128 * 1024;
const kindSchema = z.enum(["background", "photo"]);

export async function GET() {
  try {
    await getActivePrincipal("assets:manage");
    return apiJson({ assets: listAssets(getAppDatabase(), { includeArchived: true }) });
  } catch (error) {
    return apiFailure(error);
  }
}
export async function POST(request: NextRequest) {
  try {
    if (!isSameOriginRequest(request)) throw new ApiError(403, "same_origin_required", "La solicitud no proviene de esta instalación.");
    const principal = await getActivePrincipal("assets:manage");
    const database = getAppDatabase();
    if (!consumeRateLimit(database, { scope: "asset.upload", key: principal.id, hmacKey: readRequiredSecret("AUTH_SECRET"), limit: 10, windowMs: 60 * 60_000 })) {
      throw new ApiError(429, "rate_limited", "Se alcanzó el límite de cargas de recursos.");
    }

    const declaredLength = request.headers.get("content-length");
    const contentLength = declaredLength === null ? null : Number(declaredLength);
    if (contentLength !== null && (!Number.isSafeInteger(contentLength) || contentLength < 1 || contentLength > MAX_REQUEST_BYTES)) {
      throw new ApiError(413, "payload_too_large", "La carga debe tener tamaño declarado y no superar 10 MiB.");
    }

    let form: FormData;
    try {
      form = await readBoundedFormData(request, MAX_REQUEST_BYTES);
    } catch (error) {
      if (error instanceof ApiError) throw error;
      throw new ApiError(400, "invalid_upload", "No se pudo leer la carga de la imagen.");
    }
    const kind = kindSchema.safeParse(form.get("kind"));
    const file = form.get("file");
    const batchFiles = form.getAll("files");
    if (!kind.success) throw new ApiError(400, "invalid_upload", "Indica el tipo de recurso y un archivo de imagen.");
    if (batchFiles.length) {
      if (kind.data !== "photo" || batchFiles.length > 100 || batchFiles.some((candidate) => !(candidate instanceof File))) {
        throw new ApiError(400, "invalid_upload", "La importación debe contener hasta 100 fotografías válidas.");
      }
      const codes = new Set<string>();
      const results = [];
      for (const candidate of batchFiles) {
        const batchFile = candidate as File;
        const fileName = batchFile.name.split(/[\\/]/).at(-1) ?? "";
        const dot = fileName.lastIndexOf(".");
        const employeeCode = dot > 0 ? fileName.slice(0, dot).trim() : "";
        if (!employeeCode || employeeCode.length > 128 || /[\p{Cc}\p{Cf}]/u.test(employeeCode)) {
          results.push({ fileName, employeeCode: null, success: false as const, error: "El nombre debe iniciar con un código de empleado válido, por ejemplo 0007.jpg." });
          continue;
        }
        if (codes.has(employeeCode)) {
          results.push({ fileName, employeeCode, success: false as const, error: "Este código de empleado aparece más de una vez en el lote." });
          continue;
        }
        codes.add(employeeCode);
        try {
          const asset = await saveAsset(database, process.env.DATA_DIR ?? "./data", principal.id, {
            kind: "photo", employeeCode, fileName: batchFile.name, mimeType: batchFile.type,
            bytes: new Uint8Array(await batchFile.arrayBuffer()),
          });
          results.push({ fileName, employeeCode, success: true as const, asset });
        } catch (error) {
          if (error instanceof AssetInputError) results.push({ fileName, employeeCode, success: false as const, error: error.message });
          else if (error instanceof AssetStorageLimitError) results.push({ fileName, employeeCode, success: false as const, error: error.message });
          else throw error;
        }
      }
      return apiJson({ results });
    }
    if (!(file instanceof File)) throw new ApiError(400, "invalid_upload", "Indica el tipo de recurso y un archivo de imagen.");
    const employeeCode = form.get("employeeCode");
    if (employeeCode !== null && typeof employeeCode !== "string") throw new ApiError(400, "invalid_upload", "El código de empleado no es válido.");

    try {
      const asset = await saveAsset(database, process.env.DATA_DIR ?? "./data", principal.id, {
        kind: kind.data,
        ...(typeof employeeCode === "string" ? { employeeCode } : {}),
        fileName: file.name,
        mimeType: file.type,
        bytes: new Uint8Array(await file.arrayBuffer()),
      });
      return apiJson({ asset }, 201);
    } catch (error) {
      if (error instanceof AssetInputError) throw new ApiError(422, "invalid_image", error.message);
      if (error instanceof AssetStorageLimitError) throw new ApiError(507, "storage_limit", error.message);
      throw error;
    }
  } catch (error) {
    return apiFailure(error);
  }
}
