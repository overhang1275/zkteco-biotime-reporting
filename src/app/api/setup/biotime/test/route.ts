import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { inspectBioTime } from "@/server/biotime/setup-connection";
import { getSetupDraft } from "@/server/auth/setup";
import { SETUP_COOKIE, readSetupJson, setupError } from "@/server/auth/setup-http";
import { getAppDatabase } from "@/server/database/app-database";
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
  } catch {
    return NextResponse.json({ error: "La sesión de configuración venció." }, { status: 401 });
  }
  if (!consumeRateLimit(database, {
    scope: "setup.biotime.test",
    key: ticket,
    hmacKey: readRequiredSecret("AUTH_SECRET"),
    limit: 10,
    windowMs: 15 * 60 * 1000,
  })) return NextResponse.json({ error: "Se alcanzó el límite de pruebas de conexión. Inténtalo más tarde." }, { status: 429 });

  try {
    const raw = await readSetupJson(request, 2_048);
    const config = z.object({ biotime: z.unknown() }).parse(raw).biotime;
    const result = await inspectBioTime(config);
    return NextResponse.json(result, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    if (error instanceof z.ZodError) return NextResponse.json({ error: "Revisa los datos de conexión." }, { status: 400 });
    return setupError(error);
  }
}
