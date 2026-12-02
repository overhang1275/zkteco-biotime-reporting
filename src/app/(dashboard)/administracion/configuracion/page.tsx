import { redirect } from "next/navigation";
import { AuthorizationError, getActivePrincipal } from "@/server/auth/session";
import { SettingsForm } from "@/features/settings/settings-form";

export const dynamic = "force-dynamic";

export default async function SettingsPage() {
  try {
    await getActivePrincipal("settings:manage");
  } catch (error) {
    if (error instanceof AuthorizationError && error.status === 401) redirect("/login");
    redirect("/");
  }

  return <SettingsForm />;
}
