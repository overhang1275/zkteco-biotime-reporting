import { NextRequest } from "next/server";
import { ApiError, apiFailure, apiJson, getProtectedPrincipal, queryParameter } from "@/server/api/http";
import { readAttendanceForPeriod } from "@/server/reporting/attendance";
import { getAppDatabase } from "@/server/database/app-database";

export const runtime = "nodejs";

export async function GET(request: NextRequest, context: { params: Promise<{ id: string }> }) {
  try {
    await getProtectedPrincipal(request, "attendance:read");
    const { id } = await context.params;
    if (!/^[0-9]{1,20}$/.test(id)) throw new ApiError(400, "invalid_employee_id", "El identificador del empleado no es válido.");
    const url = new URL(request.url);
    const result = await readAttendanceForPeriod(
      { kind: "employee-ids", employeeIds: [id] },
      queryParameter(url, "from", true),
      queryParameter(url, "to", true),
      getAppDatabase(),
      { includeEmployeesWithoutPunches: true },
    );
    const employee = result.employees[0];
    if (!employee) throw new ApiError(404, "employee_not_found", "El empleado no está disponible.");
    return apiJson({ employee: {
      id: employee.id, code: employee.code, firstName: employee.firstName, lastName: employee.lastName,
      departmentId: employee.departmentId, departmentName: employee.departmentName, positionName: employee.positionName,
    }, punches: employee.punches, period: result.period });
  } catch (error) {
    return apiFailure(error);
  }
}
