import { redirect } from "next/navigation";
import { AuthorizationError, getActivePrincipal } from "@/server/auth/session";
import { getAppDatabase } from "@/server/database/app-database";
import { listPdfTemplates } from "@/server/reporting/templates";
import { TemplateCatalog } from "./template-catalog";

export const dynamic = "force-dynamic";

export default async function TemplatesPage() {
  try {
    await getActivePrincipal("templates:manage");
  } catch (error) {
    if (error instanceof AuthorizationError && error.status === 401) redirect("/login");
    redirect("/");
  }

  return <TemplateCatalog initialItems={listPdfTemplates(getAppDatabase())} />;
}
