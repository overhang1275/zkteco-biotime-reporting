import { NextRequest } from "next/server";
import { ApiError, apiFailure, apiJson, getProtectedPrincipal } from "@/server/api/http";
import { getEmployeeById } from "@/server/biotime/queries";
import { getAppDatabase } from "@/server/database/app-database";

export const runtime = "nodejs";

export async function GET(request: NextRequest, context: { params: Promise<{ id: string }> }) {
  try {
    await getProtectedPrincipal(request, "attendance:read", "employees:read");
    const { id } = await context.params;
    if (!/^[0-9]{1,20}$/.test(id)) throw new ApiError(400, "invalid_employee_id", "El identificador del empleado no es válido.");
    const employee = await getEmployeeById(id, getAppDatabase());
    if (!employee) throw new ApiError(404, "employee_not_found", "El empleado no está disponible.");
    return apiJson(employee);
  } catch (error) {
    return apiFailure(error);
  }
}
