import type { Database as SqliteDatabase } from "better-sqlite3";
import { claimNextJob, renewJobLease } from "../../server/reporting/jobs";
import { renderClaimedJob } from "../processors/render-job";

export async function processNextJob(
  database: SqliteDatabase,
  dataDirectory: string,
  workerId: string,
  signal: AbortSignal,
  now = Date.now(),
): Promise<boolean> {
  const claim = claimNextJob(database, workerId, now);
  if (!claim) return false;

  const controller = new AbortController();
  const forwardAbort = () => controller.abort();
  signal.addEventListener("abort", forwardAbort, { once: true });
  const heartbeat = setInterval(() => {
    const job = database.prepare("SELECT state, progress_done FROM report_jobs WHERE id = ? AND worker_id = ? AND attempt = ?").get(claim.id, claim.workerId, claim.attempt) as
      | { state: string; progress_done: number }
      | undefined;
    if (!job || job.state !== "running" || !renewJobLease(database, claim, job.progress_done)) controller.abort();
  }, 5_000);

  try {
    await renderClaimedJob(database, dataDirectory, claim, controller.signal);
  } finally {
    clearInterval(heartbeat);
    signal.removeEventListener("abort", forwardAbort);
  }
  return true;
}
