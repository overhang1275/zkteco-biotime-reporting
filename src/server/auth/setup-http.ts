import { NextResponse } from "next/server";
import { ZodError } from "zod";
import { BioTimeSetupError } from "../biotime/setup-connection";

export const SETUP_COOKIE = "biotime_setup_ticket";
export const SETUP_COOKIE_TTL_SECONDS = 10 * 60;

export class SetupRequestError extends Error {
  constructor(readonly status: 400 | 413) {
    super(status === 413 ? "La solicitud es demasiado grande." : "La solicitud no contiene JSON válido.");
  }
}

export async function readSetupJson(request: Request, maximumBytes: number): Promise<unknown> {
  const reader = request.body?.getReader();
  if (!reader) throw new SetupRequestError(400);
  const chunks: Uint8Array[] = [];
  let size = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > maximumBytes) {
      await reader.cancel();
      throw new SetupRequestError(413);
    }
    chunks.push(value);
  }
  try {
    return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks)));
  } catch {
    throw new SetupRequestError(400);
  }
}

export function setupError(error: unknown): NextResponse {
  if (error instanceof SetupRequestError) return NextResponse.json({ error: error.message }, { status: error.status });
  if (error instanceof ZodError) return NextResponse.json({ error: "Revisa los datos del formulario." }, { status: 400 });
  if (error instanceof BioTimeSetupError) return NextResponse.json({ error: error.message }, { status: 400 });
  const message = error instanceof Error ? error.message : "";
  if (/no autorizado|ticket|configuración inicial no está disponible/i.test(message)) {
    return NextResponse.json({ error: "La configuración inicial no está disponible o venció." }, { status: 401 });
  }
  if (/ya no está disponible/i.test(message)) {
    return NextResponse.json({ error: "La instalación ya fue configurada." }, { status: 409 });
  }
  if (/completa los datos/i.test(message)) return NextResponse.json({ error: message }, { status: 400 });
  return NextResponse.json({ error: "No se pudo guardar la configuración." }, { status: 500 });
}

export function setupCookieOptions(secure: boolean) {
  return {
    httpOnly: true,
    sameSite: "strict" as const,
    secure,
    path: "/api/setup",
    maxAge: SETUP_COOKIE_TTL_SECONDS,
  };
}
