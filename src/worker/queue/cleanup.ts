import { lstat, readdir, rm } from "node:fs/promises";
import { resolve } from "node:path";
import type { Database as SqliteDatabase } from "better-sqlite3";

const REPORT_KEY = /^[0-9a-f-]{36}-[1-5]\.(?:pdf|xlsx|csv|json)$/;
const TEMP_KEY = /^[0-9a-f-]{36}\.tmp$/;
const TEMP_MAX_AGE_MS = 60 * 60_000;

export async function cleanupReportStorage(database: SqliteDatabase, dataDirectory: string, now = Date.now()): Promise<void> {
  const root = resolve(dataDirectory, "reports");
  const rootStat = await lstat(root).catch(() => null);
  if (!rootStat?.isDirectory() || rootStat.isSymbolicLink()) return;

  const expired = database.prepare(`
    SELECT f.job_id, f.storage_key FROM report_files f JOIN report_jobs j ON j.id = f.job_id
    WHERE f.expires_at <= ? AND j.state NOT IN ('queued', 'running', 'cancel_requested')
  `).all(now) as Array<{ job_id: string; storage_key: string }>;
  if (expired.length) {
    const removeMetadata = database.prepare(`DELETE FROM report_files WHERE job_id = ? AND expires_at <= ?`);
    const removedKeys = database.transaction(() => expired.filter(({ job_id }) => removeMetadata.run(job_id, now).changes === 1))();
    for (const { storage_key } of removedKeys) if (REPORT_KEY.test(storage_key)) await rm(resolve(root, storage_key), { force: true });
  }

  for (const name of await readdir(root)) {
    if (!REPORT_KEY.test(name) && !TEMP_KEY.test(name)) continue;
    const path = resolve(root, name);
    const stat = await lstat(path).catch(() => null);
    if (!stat?.isFile() || stat.isSymbolicLink()) continue;
    if (TEMP_KEY.test(name)) {
      if (now - stat.mtimeMs > TEMP_MAX_AGE_MS) await rm(path, { force: true });
      continue;
    }
    const referenced = database.prepare("SELECT 1 FROM report_files WHERE storage_key = ?").get(name);
    if (referenced) continue;
    const match = /^([0-9a-f-]{36})-([1-5])\./.exec(name)!;
    const active = database.prepare(`
      SELECT 1 FROM report_jobs WHERE id = ? AND state IN ('running', 'cancel_requested') AND attempt = ? AND lease_until > ?
    `).get(match[1], Number(match[2]), now);
    if (!active) await rm(path, { force: true });
  }
}
