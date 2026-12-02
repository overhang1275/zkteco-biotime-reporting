import { afterEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const mocks = vi.hoisted(() => ({
  readAttendanceForPeriod: vi.fn(),
  getProtectedPrincipal: vi.fn(),
  database: null as unknown,
}));
vi.mock("@/server/api/http", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../src/server/api/http")>();
  return { ...actual, getProtectedPrincipal: mocks.getProtectedPrincipal };
});
vi.mock("@/server/reporting/attendance", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../src/server/reporting/attendance")>();
  return { ...actual, readAttendanceForPeriod: mocks.readAttendanceForPeriod };
});
vi.mock("@/server/database/app-database", () => ({ getAppDatabase: () => mocks.database }));

import { GET as legacyDepartmentQuery } from "../../src/app/api/consulta/route";
import { GET as legacyEmployeeQuery } from "../../src/app/api/employee/[emp_code]/route";
import { GET as employeeAttendance } from "../../src/app/api/v1/employees/[id]/attendance/route";

const period = { from: "2024-01-01", to: "2024-01-31", timezone: "America/Mexico_City" };
const employee = {
  id: "1", code: "0007", firstName: "Empleado", lastName: "Sintético", departmentId: "9",
  departmentName: "Pruebas", positionName: null,
  punches: [{ at: "2024-01-15T15:00:00.000Z", date: "2024-01-15", time: "09:00:00", terminalAlias: "Reloj sintético" }],
};

afterEach(() => {
  mocks.readAttendanceForPeriod.mockReset();
  mocks.getProtectedPrincipal.mockReset();
  mocks.database = null;
});

describe("legacy attendance adapters", () => {
  it("preserves the legacy array fields and uses the configured local period", async () => {
    mocks.getProtectedPrincipal.mockResolvedValue({ kind: "user", id: "user-1", name: "Operador", role: "operator", sessionVersion: 0 });
    mocks.readAttendanceForPeriod.mockResolvedValue({ sourceId: "source", period, employees: [employee], eventCount: 1 });

    const response = await legacyDepartmentQuery(new NextRequest(
      "http://localhost/api/consulta?departamento=Pruebas&fecha_inicio=2024-01-01&fecha_fin=2024-01-31",
    ));

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual([{
      emp_code: "0007", first_name: "Empleado", last_name: "Sintético", position_name: null, dept_name: "Pruebas",
      punch_times: [{ fecha: "2024-01-15", hora: "09:00:00", checo_en: "Reloj sintético" }],
    }]);
    expect(mocks.readAttendanceForPeriod).toHaveBeenCalledWith(
      { kind: "department-name", departmentName: "Pruebas" }, "2024-01-01", "2024-01-31", null,
    );
  });

  it("keeps zero-punch employees distinguishable on the individual v1 detail route", async () => {
    mocks.getProtectedPrincipal.mockResolvedValue({ kind: "user", id: "user-1", name: "Operador", role: "operator", sessionVersion: 0 });
    mocks.readAttendanceForPeriod.mockResolvedValue({
      sourceId: "source", period, employees: [{ ...employee, punches: [] }], eventCount: 0,
    });

    const response = await employeeAttendance(new NextRequest(
      "http://localhost/api/v1/employees/1/attendance?from=2024-01-01&to=2024-01-31",
    ), { params: Promise.resolve({ id: "1" }) });

    expect(response.status).toBe(200);
    expect((await response.json()).punches).toEqual([]);
    expect(mocks.readAttendanceForPeriod).toHaveBeenCalledWith(
      { kind: "employee-ids", employeeIds: ["1"] }, "2024-01-01", "2024-01-31", null,
      { includeEmployeesWithoutPunches: true },
    );
  });

  it("keeps the individual route as an array and returns 404 for no punches", async () => {
    mocks.getProtectedPrincipal.mockResolvedValue({ kind: "user", id: "user-1", name: "Operador", role: "operator", sessionVersion: 0 });
    mocks.readAttendanceForPeriod.mockResolvedValue({
      sourceId: "source", period, employees: [{ ...employee, punches: [] }], eventCount: 0,
    });

    const response = await legacyEmployeeQuery(new NextRequest(
      "http://localhost/api/employee/0007?fecha_inicio=2024-01-01&fecha_fin=2024-01-31",
    ), { params: Promise.resolve({ emp_code: "0007" }) });

    expect(response.status).toBe(404);
    expect(await response.text()).toBe("No se encontraron registros.");
    expect(mocks.readAttendanceForPeriod).toHaveBeenCalledWith(
      { kind: "employee-code", employeeCode: "0007" }, "2024-01-01", "2024-01-31", null,
    );
  });
});
