import { NextRequest } from "next/server";
import { ApiError, apiFailure, getProtectedPrincipal, queryParameter } from "@/server/api/http";
import { readAttendanceForPeriod } from "@/server/reporting/attendance";
import { getAppDatabase } from "@/server/database/app-database";

export const runtime = "nodejs";

export async function GET(request: NextRequest, context: { params: Promise<{ emp_code: string }> }) {
  try {
    await getProtectedPrincipal(request, "attendance:read");
    const { emp_code: employeeCode } = await context.params;
    if (!employeeCode || employeeCode.length > 64 || /[\p{Cc}\p{Cf}]/u.test(employeeCode)) {
      throw new ApiError(400, "invalid_employee_code", "El código de empleado no es válido.");
    }
    const url = new URL(request.url);
    const result = await readAttendanceForPeriod(
      { kind: "employee-code", employeeCode },
      queryParameter(url, "fecha_inicio", true),
      queryParameter(url, "fecha_fin", true),
      getAppDatabase(),
    );
    const rows = result.employees.filter((employee) => employee.punches.length > 0).map((employee) => ({
      emp_code: employee.code,
      first_name: employee.firstName,
      last_name: employee.lastName,
      position_name: employee.positionName,
      dept_name: employee.departmentName,
      punch_times: employee.punches.map((punch) => ({ fecha: punch.date, hora: punch.time, checo_en: punch.terminalAlias })),
    }));
    if (!rows.length) return new Response("No se encontraron registros.", {
      status: 404, headers: { "Cache-Control": "private, no-store", "Vary": "Authorization, Cookie" },
    });
    return Response.json(rows, { headers: { "Cache-Control": "private, no-store", "Vary": "Authorization, Cookie" } });
  } catch (error) {
    if (error instanceof ApiError && error.status === 400) {
      return new Response(error.message, { status: 400, headers: { "Cache-Control": "private, no-store" } });
    }
    return apiFailure(error);
  }
}
