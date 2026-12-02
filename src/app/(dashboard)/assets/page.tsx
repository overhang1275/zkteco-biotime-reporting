import { redirect } from "next/navigation";
import { AuthorizationError, getActivePrincipal } from "@/server/auth/session";
import { getAppDatabase } from "@/server/database/app-database";
import { listAssets } from "@/server/storage/assets";
import { AssetManager } from "./asset-manager";

export const dynamic = "force-dynamic";

export default async function AssetsPage() {
  try {
    await getActivePrincipal("assets:manage");
  } catch (error) {
    if (error instanceof AuthorizationError && error.status === 401) redirect("/login");
    redirect("/");
  }

  return <AssetManager initialAssets={listAssets(getAppDatabase())} />;
}
