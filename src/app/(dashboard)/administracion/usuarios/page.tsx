import { redirect } from "next/navigation";
import { AuthorizationError, getActivePrincipal } from "@/server/auth/session";
import { listUsers } from "@/server/auth/users";
import { getAppDatabase } from "@/server/database/app-database";
import { UserManager } from "@/features/users/user-manager";

export const dynamic = "force-dynamic";

export default async function UsersPage() {
  try {
    const principal = await getActivePrincipal("users:manage");
    return <UserManager initialUsers={listUsers(getAppDatabase())} currentUserId={principal.id} />;
  } catch (error) {
    if (error instanceof AuthorizationError && error.status === 401) redirect("/login");
    redirect("/");
  }
}
