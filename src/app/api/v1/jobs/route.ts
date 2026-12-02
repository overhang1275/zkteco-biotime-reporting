import { getActivePrincipal } from "@/server/auth/session";
import { apiFailure, apiJson } from "@/server/api/http";
import { getAppDatabase } from "@/server/database/app-database";
import { listJobs } from "@/server/reporting/jobs";

export const runtime = "nodejs";

export async function GET() {
  try {
    const principal = await getActivePrincipal("reports:read:own");
    return apiJson({ jobs: listJobs(getAppDatabase(), principal) });
  } catch (error) {
    return apiFailure(error);
  }
}
