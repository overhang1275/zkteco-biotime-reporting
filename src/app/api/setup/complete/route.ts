import { NextRequest, NextResponse } from "next/server";
import { completeSetup } from "@/server/auth/setup";
import { SETUP_COOKIE, readSetupJson, setupCookieOptions, setupError } from "@/server/auth/setup-http";
import { getAppDatabase } from "@/server/database/app-database";
import { isSameOriginRequest, readAppOrigin } from "@/server/security/environment";

export const runtime = "nodejs";

export async function POST(request: NextRequest) {
  if (!isSameOriginRequest(request)) return NextResponse.json({ error: "Solicitud no permitida." }, { status: 403 });
  try {
    const body: unknown = await readSetupJson(request, 256);
    if (!body || typeof body !== "object" || Array.isArray(body) || Object.keys(body).length !== 0) {
      return NextResponse.json({ error: "Solicitud no válida." }, { status: 400 });
    }
    const token = request.cookies.get(SETUP_COOKIE)?.value;
    if (!token) return NextResponse.json({ error: "La sesión de configuración venció." }, { status: 401 });
    const result = completeSetup(getAppDatabase(), token);
    const response = NextResponse.json({ user: { id: result.user.id, login: result.user.login, displayName: result.user.displayName, role: result.user.role } }, { headers: { "Cache-Control": "no-store" } });
    response.cookies.set(SETUP_COOKIE, "", { ...setupCookieOptions(readAppOrigin().protocol === "https:"), maxAge: 0 });
    return response;
  } catch (error) {
    return setupError(error);
  }
}
