import { redirect } from "next/navigation";
import { AuthorizationError, getActivePrincipal } from "@/server/auth/session";
import { JobCenter } from "@/features/reports/job-center";

export default async function JobsPage() {
  try {
    await getActivePrincipal("reports:read:own");
  } catch (error) {
    if (error instanceof AuthorizationError && error.status === 401) redirect("/login");
    redirect("/reportes");
  }
  return <JobCenter />;
}
