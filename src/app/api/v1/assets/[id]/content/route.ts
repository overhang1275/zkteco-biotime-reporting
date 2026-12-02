import { getActivePrincipal } from "@/server/auth/session";
import { apiFailure, ApiError } from "@/server/api/http";
import { getAppDatabase } from "@/server/database/app-database";
import { readAsset } from "@/server/storage/assets";

export const runtime = "nodejs";

export async function GET(_request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    await getActivePrincipal("assets:manage");
    const { id } = await context.params;
    const asset = await readAsset(getAppDatabase(), process.env.DATA_DIR ?? "./data", id);
    if (!asset) throw new ApiError(404, "asset_not_found", "El recurso no está disponible.");
    return new Response(Buffer.from(asset.bytes), {
      headers: {
        "Cache-Control": "private, no-store",
        "Content-Type": asset.metadata.mimeType,
        "Content-Length": String(asset.metadata.sizeBytes),
        "Content-Security-Policy": "default-src 'none'; sandbox",
        "X-Content-Type-Options": "nosniff",
        "Vary": "Cookie",
      },
    });
  } catch (error) {
    return apiFailure(error);
  }
}
