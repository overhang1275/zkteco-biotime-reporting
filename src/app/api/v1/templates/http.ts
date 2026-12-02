import { NextRequest } from "next/server";
import { z } from "zod";
import { pdfTemplateSchema } from "@/lib/pdf-template";
import { ApiError, apiFailure } from "@/server/api/http";
import { isSameOriginRequest } from "@/server/security/environment";
import {
  PdfTemplateArchivedError, PdfTemplateDefaultError, PdfTemplateNotFoundError,
  TemplateAssetError, TemplateDepartmentError, TemplateNameError,
} from "@/server/reporting/templates";

export const templateUpdateSchema = z.object({
  expectedVersion: z.number().int().min(0), name: z.string().trim().min(1).max(120), definition: pdfTemplateSchema,
  departmentIds: z.array(z.string().min(1).max(128)).max(500).optional(),
}).strict();

export function assertTemplateMutationOrigin(request: NextRequest): void {
  if (!isSameOriginRequest(request)) throw new ApiError(403, "same_origin_required", "La solicitud no proviene de esta instalación.");
}

export function templateFailure(error: unknown): Response {
  if (error instanceof PdfTemplateNotFoundError) return apiFailure(new ApiError(404, "template_not_found", "La plantilla no está disponible."));
  if (error instanceof PdfTemplateArchivedError) return apiFailure(new ApiError(409, "template_archived", error.message));
  if (error instanceof PdfTemplateDefaultError) return apiFailure(new ApiError(409, "template_default", error.message));
  if (error instanceof TemplateAssetError) return apiFailure(new ApiError(422, "invalid_template_asset", error.message));
  if (error instanceof TemplateDepartmentError) return apiFailure(new ApiError(422, "invalid_template_departments", error.message));
  if (error instanceof TemplateNameError) return apiFailure(new ApiError(422, "invalid_template_name", error.message));
  return apiFailure(error);
}
