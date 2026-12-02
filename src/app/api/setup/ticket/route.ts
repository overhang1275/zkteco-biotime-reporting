import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { issueSetupTicket } from "@/server/auth/setup";
import { SETUP_COOKIE, SetupRequestError, readSetupJson, setupCookieOptions } from "@/server/auth/setup-http";
import { getAppDatabase } from "@/server/database/app-database";
import { isSameOriginRequest, readAppOrigin, readRequiredSecret } from "@/server/security/environment";
import { consumeRateLimit } from "@/server/security/rate-limit";

export const runtime = "nodejs";

const inputSchema = z.object({ secret: z.string().min(1).max(256) });

export async function POST(request: NextRequest) {
  if (!isSameOriginRequest(request)) return NextResponse.json({ error: "Solicitud no permitida." }, { status: 403 });
  if (Number(request.headers.get("content-length") ?? 0) > 2_048) return NextResponse.json({ error: "Solicitud demasiado grande." }, { status: 413 });

  const database = getAppDatabase();
  const authSecret = readRequiredSecret("AUTH_SECRET");
  if (!consumeRateLimit(database, { scope: "setup.ticket", key: "installation", hmacKey: authSecret, limit: 10, windowMs: 15 * 60 * 1000 })) {
    return NextResponse.json({ error: "Demasiados intentos. Inténtalo más tarde." }, { status: 429 });
  }

  let input: z.infer<typeof inputSchema>;
  try {
    input = inputSchema.parse(await readSetupJson(request, 2_048));
  } catch (error) {
    if (error instanceof SetupRequestError) return NextResponse.json({ error: error.message }, { status: error.status });
    return NextResponse.json({ error: "No se pudo autorizar la configuración inicial." }, { status: 401 });
  }

  try {
    const origin = readAppOrigin();
    const ticket = issueSetupTicket(database, input.secret, readRequiredSecret("SETUP_SECRET"));
    const secure = origin.protocol === "https:";
    const response = NextResponse.json({ expiresAt: ticket.expiresAt }, { headers: { "Cache-Control": "no-store" } });
    response.cookies.set(SETUP_COOKIE, ticket.token, setupCookieOptions(secure));
    return response;
  } catch (error) {
    const message = error instanceof Error ? error.message : "";
    if (/no autorizado/i.test(message)) {
      return NextResponse.json({ error: "No se pudo autorizar la configuración inicial." }, { status: 401 });
    }
    if (/ya no está disponible/i.test(message)) {
      return NextResponse.json({ error: "La instalación ya fue configurada." }, { status: 409 });
    }
    return NextResponse.json({ error: "No se pudo iniciar la configuración." }, { status: 500 });
  }
}
