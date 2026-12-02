import { redirect } from "next/navigation";
import { getAppDatabase } from "@/server/database/app-database";

export const dynamic = "force-dynamic";

export default async function HomePage() {
  const database = getAppDatabase();
  const installation = database.prepare("SELECT initialized_at FROM installation WHERE id = 1").get() as { initialized_at: number | null };
  if (installation.initialized_at === null) redirect("/setup");

  redirect("/reportes");
}
