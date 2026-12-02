import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { pdfTemplateSchema } from "@/lib/pdf-template";
import { getActivePrincipal } from "@/server/auth/session";
import { ApiError, apiFailure, readJsonBody } from "@/server/api/http";
import { getAppDatabase } from "@/server/database/app-database";
import { getPdfTemplateById, PdfTemplateArchivedError } from "@/server/reporting/templates";
import { renderTemplatePreview } from "@/server/reporting/pdf/preview";
import { readAsset } from "@/server/storage/assets";
import { isSameOriginRequest, readRequiredSecret } from "@/server/security/environment";
import { consumeRateLimit } from "@/server/security/rate-limit";
import { resolve } from "node:path";

export const runtime = "nodejs";

export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  if (!isSameOriginRequest(request)) return apiFailure(new ApiError(403, "same_origin_required", "La solicitud no proviene de esta instalación."));
  try {
    const principal = await getActivePrincipal("templates:manage");
    const database = getAppDatabase();
    if (!consumeRateLimit(database, {
      scope: "templates.preview",
      key: principal.id,
      hmacKey: readRequiredSecret("AUTH_SECRET"),
      limit: 10,
      windowMs: 60_000,
    })) throw new ApiError(429, "rate_limited", "Se alcanzó el límite de vistas previas. Inténtalo más tarde.");
    const { id } = await params;
    const saved = getPdfTemplateById(database, id);
    if (!saved.active) throw new PdfTemplateArchivedError();
    const input = z.object({ definition: pdfTemplateSchema.optional() }).strict().parse(await readJsonBody(request, 65_536));
    const definition = input.definition ?? saved.definition;
    const background = definition.backgroundAssetId
      ? await readAsset(database, resolve(process.env.DATA_DIR ?? "./data"), definition.backgroundAssetId)
      : null;
    if (definition.backgroundAssetId && (!background || background.metadata.kind !== "background")) {
      throw new ApiError(422, "invalid_template_asset", "El fondo seleccionado no está disponible.");
    }
    const pdf = await renderTemplatePreview(definition, request.signal, background?.bytes);
    return new NextResponse(new Uint8Array(pdf), {
      headers: { "Content-Type": "application/pdf", "Content-Disposition": "inline; filename=vista-previa-sintetica.pdf", "Cache-Control": "no-store" },
    });
  } catch (error) {
    if (error instanceof PdfTemplateArchivedError) return apiFailure(new ApiError(409, "template_archived", error.message));
    return apiFailure(error);
  }
}
