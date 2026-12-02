import { NextRequest } from "next/server";
import { z } from "zod";
import { ApiError, apiFailure, apiJson, getProtectedPrincipal, queryParameter } from "@/server/api/http";
import { readAttendanceForPeriod } from "@/server/reporting/attendance";
import type { AttendanceSelection } from "@/server/biotime/queries";
import { getAppDatabase } from "@/server/database/app-database";

export const runtime = "nodejs";
const selectionSchema = z.object({
  departmentId: z.string().min(1).max(128).optional(),
  employeeId: z.string().regex(/^[0-9]{1,20}$/).optional(),
}).strict().refine((input) => Boolean(input.departmentId) !== Boolean(input.employeeId), "Selecciona departamento o empleado.");

export async function GET(request: NextRequest) {
  try {
    await getProtectedPrincipal(request, "attendance:read");
    const url = new URL(request.url);
    const selectionInput = selectionSchema.parse({
      departmentId: queryParameter(url, "departmentId"),
      employeeId: queryParameter(url, "employeeId"),
    });
    let selection: AttendanceSelection;
    if (selectionInput.employeeId) selection = { kind: "employee-ids", employeeIds: [selectionInput.employeeId] };
    else if (selectionInput.departmentId) selection = { kind: "department", departmentId: selectionInput.departmentId };
    else throw new ApiError(400, "invalid_selection", "Selecciona departamento o empleado.");
    const period = await readAttendanceForPeriod(
      selection,
      queryParameter(url, "from", true),
      queryParameter(url, "to", true),
      getAppDatabase(),
    );
    return apiJson({ period: period.period, items: period.employees, employeeCount: period.employees.length, eventCount: period.eventCount });
  } catch (error) {
    return apiFailure(error);
  }
}
