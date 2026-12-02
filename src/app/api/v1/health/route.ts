import { resolve } from "node:path";
import { isDatabaseReady } from "@/server/database/sqlite";

export const runtime = "nodejs";

export function GET() {
  const dataDirectory = resolve(/*turbopackIgnore: true*/ process.env.DATA_DIR ?? "./data");
  const databasePath = resolve(dataDirectory, "database", "reporting.sqlite");
  const ready = isDatabaseReady(databasePath);

  return Response.json(
    { status: ready ? "ready" : "not_ready" },
    { status: ready ? 200 : 503, headers: { "Cache-Control": "no-store" } },
  );
}
