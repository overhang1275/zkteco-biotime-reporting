import { randomUUID } from "node:crypto";
import type { Database as SqliteDatabase } from "better-sqlite3";

export type AuditEvent = { id: string; actorName: string | null; action: string; outcome: "success" | "failure"; requestId: string | null; occurredAt: number };
type AuditRow = { id: string; actor_name: string | null; action: string; outcome: "success" | "failure"; request_id: string | null; occurred_at: number };
export type AuditCursor = { occurredAt: number; id: string };

export function writeAuditEvent(
  database: SqliteDatabase,
  input: { actorUserId?: string | null; action: string; outcome: "success" | "failure"; requestId?: string | null; now?: number },
): void {
  database
    .prepare(`
      INSERT INTO audit_events (id, actor_user_id, action, outcome, request_id, occurred_at)
      VALUES (?, ?, ?, ?, ?, ?)
    `)
    .run(randomUUID(), input.actorUserId ?? null, input.action, input.outcome, input.requestId ?? null, input.now ?? Date.now());
}

export function listAuditEvents(
  database: SqliteDatabase,
  input: { limit: number; cursor?: AuditCursor },
): { items: AuditEvent[]; nextCursor: AuditCursor | null } {
  const rows = database.prepare(`
    SELECT e.id, u.display_name AS actor_name, e.action, e.outcome, e.request_id, e.occurred_at
    FROM audit_events e LEFT JOIN users u ON u.id = e.actor_user_id
    WHERE (? IS NULL OR e.occurred_at < ? OR (e.occurred_at = ? AND e.id < ?))
    ORDER BY e.occurred_at DESC, e.id DESC LIMIT ?
  `).all(
    input.cursor?.occurredAt ?? null,
    input.cursor?.occurredAt ?? null,
    input.cursor?.occurredAt ?? null,
    input.cursor?.id ?? null,
    input.limit + 1,
  ) as AuditRow[];
  const hasNextPage = rows.length > input.limit;
  const page = rows.slice(0, input.limit).map((row) => ({
    id: row.id,
    actorName: row.actor_name,
    action: row.action,
    outcome: row.outcome,
    requestId: row.request_id,
    occurredAt: row.occurred_at,
  }));
  const last = page.at(-1);
  return {
    items: page,
    nextCursor: hasNextPage && last ? { occurredAt: last.occurredAt, id: last.id } : null,
  };
}
