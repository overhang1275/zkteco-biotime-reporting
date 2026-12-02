import { redirect } from "next/navigation";
import { AuthorizationError, getActivePrincipal } from "@/server/auth/session";
import { getAppDatabase } from "@/server/database/app-database";
import { listAuditEvents } from "@/server/security/audit";
import { AuditViewer } from "@/features/settings/audit-viewer";

export const dynamic = "force-dynamic";

export default async function AuditPage() {
  try {
    await getActivePrincipal("audit:read");
  } catch (error) {
    if (error instanceof AuthorizationError && error.status === 401) redirect("/login");
    redirect("/");
  }

  const page = listAuditEvents(getAppDatabase(), { limit: 50 });
  return <AuditViewer initialPage={page} />;
}
