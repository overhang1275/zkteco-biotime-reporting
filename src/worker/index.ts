import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { isDatabaseReady, openDatabase } from "../server/database/sqlite";
import { cleanupReportStorage } from "./queue/cleanup";
import { processNextJob } from "./queue/sqlite-queue";

const POLL_MS = 1_000;
const CLEANUP_MS = 60_000;

export async function runWorker(input: {
  dataDirectory?: string;
  workerId?: string;
  signal: AbortSignal;
}): Promise<void> {
  const dataDirectory = resolve(input.dataDirectory ?? process.env.DATA_DIR ?? "./data");
  const databasePath = resolve(dataDirectory, "database", "reporting.sqlite");
  const workerId = input.workerId ?? `worker-${process.pid}-${randomUUID()}`;
  let lastCleanup = 0;
  while (!input.signal.aborted) {
    if (!existsSync(databasePath) || !isDatabaseReady(databasePath)) {
      await delay(POLL_MS, input.signal);
      continue;
    }
    const database = openDatabase(databasePath);
    try {
      if (!await processNextJob(database, dataDirectory, workerId, input.signal)) await delay(POLL_MS, input.signal);
      if (Date.now() - lastCleanup >= CLEANUP_MS) {
        await cleanupReportStorage(database, dataDirectory);
        lastCleanup = Date.now();
      }
    } finally {
      database.close();
    }
  }
}

function delay(milliseconds: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolveDelay) => {
    if (signal.aborted) return resolveDelay();
    const timer = setTimeout(done, milliseconds);
    signal.addEventListener("abort", done, { once: true });
    function done() {
      clearTimeout(timer);
      signal.removeEventListener("abort", done);
      resolveDelay();
    }
  });
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const controller = new AbortController();
  process.once("SIGTERM", () => controller.abort());
  process.once("SIGINT", () => controller.abort());
  runWorker({ signal: controller.signal }).catch(() => {
    process.exitCode = 1;
  });
}
