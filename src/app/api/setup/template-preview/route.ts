import { NextRequest, NextResponse } from "next/server";
import sharp from "sharp";
import { defaultPdfTemplate } from "@/lib/pdf-template";
import { getSetupDraft } from "@/server/auth/setup";
import { SETUP_COOKIE, setupError } from "@/server/auth/setup-http";
import { getAppDatabase } from "@/server/database/app-database";
import { renderTemplatePreview } from "@/server/reporting/pdf/preview";
import { isSameOriginRequest, readRequiredSecret } from "@/server/security/environment";
import { consumeRateLimit } from "@/server/security/rate-limit";

export const runtime = "nodejs";

export async function POST(request: NextRequest) {
  if (!isSameOriginRequest(request)) return NextResponse.json({ error: "Solicitud no permitida." }, { status: 403 });
  const database = getAppDatabase();
  const ticket = request.cookies.get(SETUP_COOKIE)?.value;
  if (!ticket) return NextResponse.json({ error: "La sesión de configuración venció." }, { status: 401 });
  try {
    getSetupDraft(database, ticket);
    if (!consumeRateLimit(database, {
      scope: "setup.template.preview",
      key: ticket,
      hmacKey: readRequiredSecret("AUTH_SECRET"),
      limit: 10,
      windowMs: 15 * 60 * 1000,
    })) return NextResponse.json({ error: "Se alcanzó el límite de vistas previas. Inténtalo más tarde." }, { status: 429 });
    const background = Uint8Array.from(await sharp({ create: { width: 1, height: 1, channels: 3, background: "#ffffff" } }).png().toBuffer());
    const pdf = await renderTemplatePreview(defaultPdfTemplate, request.signal, background);
    return new NextResponse(new Uint8Array(pdf), {
      headers: { "Content-Type": "application/pdf", "Content-Disposition": "inline; filename=plantilla-sintetica.pdf", "Cache-Control": "no-store" },
    });
  } catch (error) {
    return setupError(error);
  }
}
