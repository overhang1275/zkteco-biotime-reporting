import { NextRequest, NextResponse } from "next/server";
import { getSetupDraft, saveSetupDraft } from "@/server/auth/setup";
import { SETUP_COOKIE, readSetupJson, setupError } from "@/server/auth/setup-http";
import { getAppDatabase } from "@/server/database/app-database";
import { isSameOriginRequest } from "@/server/security/environment";
import { biotimeConnectionSchema, inspectBioTime } from "@/server/biotime/setup-connection";
import { z } from "zod";

export const runtime = "nodejs";

export async function GET(request: NextRequest) {
  try {
    const token = request.cookies.get(SETUP_COOKIE)?.value;
    if (!token) return NextResponse.json({ error: "La sesión de configuración venció." }, { status: 401 });
    return NextResponse.json({ draft: getSetupDraft(getAppDatabase(), token) }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return setupError(error);
  }
}

export async function PUT(request: NextRequest) {
  if (!isSameOriginRequest(request)) return NextResponse.json({ error: "Solicitud no permitida." }, { status: 403 });
  try {
    const token = request.cookies.get(SETUP_COOKIE)?.value;
    if (!token) return NextResponse.json({ error: "La sesión de configuración venció." }, { status: 401 });
    const database = getAppDatabase();
    const raw = await readSetupJson(request, 196_608);
    const submission = z.object({
      biotime: biotimeConnectionSchema,
      departments: z.array(z.object({ id: z.string().min(1).max(128), visible: z.boolean() })).min(1).max(500),
    }).passthrough().parse(raw);
    const inspected = await inspectBioTime(submission.biotime);
    const selected = new Map(submission.departments.map((department) => [department.id, department.visible]));
    if (selected.size !== submission.departments.length || selected.size !== inspected.departments.length || inspected.departments.some((department) => !selected.has(department.id))) {
      return NextResponse.json({ error: "La lista de departamentos cambió. Vuelve a probar la conexión." }, { status: 409 });
    }
    if (!inspected.departments.some((department) => selected.get(department.id))) {
      return NextResponse.json({ error: "Selecciona al menos un departamento visible." }, { status: 400 });
    }
    const draft = await saveSetupDraft(database, token, {
      ...submission,
      departments: inspected.departments.map((department) => ({ ...department, visible: selected.get(department.id) ?? false })),
    });
    return NextResponse.json({ draft }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return setupError(error);
  }
}
