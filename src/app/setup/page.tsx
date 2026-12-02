import { redirect } from "next/navigation";
import { headers } from "next/headers";
import { getAppDatabase } from "@/server/database/app-database";
import { canonicalRedirect } from "@/server/security/environment";
import { SetupForm } from "./setup-form";

export const dynamic = "force-dynamic";

export default async function SetupPage() {
  const canonicalUrl = canonicalRedirect(await headers(), "/setup");
  if (canonicalUrl) redirect(canonicalUrl);
  const database = getAppDatabase();
  const installation = database.prepare("SELECT initialized_at FROM installation WHERE id = 1").get() as { initialized_at: number | null };
  if (installation.initialized_at !== null) redirect("/login");
  return <SetupForm />;
}
