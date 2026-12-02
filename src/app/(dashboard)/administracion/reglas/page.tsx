import { redirect } from "next/navigation";
import { AuthorizationError, getActivePrincipal } from "@/server/auth/session";
import { ExportRulesOverview } from "@/features/settings/export-rules-overview";

export default async function ExportRulesPage() {
  try {
    await getActivePrincipal("settings:manage");
  } catch (error) {
    if (error instanceof AuthorizationError && error.status === 401) redirect("/login");
    redirect("/reportes");
  }
  return <ExportRulesOverview />;
}
