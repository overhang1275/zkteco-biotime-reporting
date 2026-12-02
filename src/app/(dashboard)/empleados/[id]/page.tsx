import { redirect } from "next/navigation";
import { AuthorizationError, getActivePrincipal } from "@/server/auth/session";
import { EmployeeAttendance } from "@/features/reports/employee-attendance";

export default async function EmployeePage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ from?: string; to?: string; snapshot?: string; department?: string }>;
}) {
  try {
    await getActivePrincipal("attendance:read");
  } catch (error) {
    if (error instanceof AuthorizationError && error.status === 401) redirect("/login");
    redirect("/reportes");
  }

  const [{ id }, { from = "", to = "", snapshot, department }] = await Promise.all([params, searchParams]);
  const query = new URLSearchParams();
  if (snapshot) query.set("snapshot", snapshot);
  if (department) query.set("department", department);
  if (from) query.set("from", from);
  if (to) query.set("to", to);
  return <EmployeeAttendance employeeId={id} initialFrom={from} initialTo={to} reportHref={`/reportes${query.size ? `?${query}` : ""}`} />;
}
