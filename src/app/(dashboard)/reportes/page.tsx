import { redirect } from "next/navigation";
import { AuthorizationError, getActivePrincipal } from "@/server/auth/session";
import { hasPermission } from "@/server/auth/permissions";
import type { Role } from "@/server/auth/permissions";
import { ReportBuilder } from "@/features/reports/report-builder";

export default async function ReportsPage({ searchParams }: { searchParams: Promise<{ snapshot?: string; department?: string; from?: string; to?: string }> }) {
  const query = await searchParams;
  let role: Role;
  try {
    role = (await getActivePrincipal("attendance:read")).role;
  } catch (error) {
    if (error instanceof AuthorizationError && error.status === 401) redirect("/login");
    redirect("/");
  }

  return <ReportBuilder
    canCreate={hasPermission(role, "reports:create")}
    initialSnapshotId={query.snapshot}
    initialDepartmentId={query.department}
    initialFrom={query.from}
    initialTo={query.to}
  />;
}
