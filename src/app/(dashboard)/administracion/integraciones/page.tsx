import { redirect } from "next/navigation";
import { AuthorizationError, getActivePrincipal } from "@/server/auth/session";
import { listApiTokens } from "@/server/auth/api-tokens";
import { getAppDatabase } from "@/server/database/app-database";
import { IntegrationManager } from "@/features/settings/integration-manager";

export const dynamic = "force-dynamic";

export default async function IntegrationsPage() {
  try {
    await getActivePrincipal("users:manage");
  } catch (error) {
    if (error instanceof AuthorizationError && error.status === 401) redirect("/login");
    redirect("/");
  }

  return <IntegrationManager initialItems={listApiTokens(getAppDatabase())} />;
}
