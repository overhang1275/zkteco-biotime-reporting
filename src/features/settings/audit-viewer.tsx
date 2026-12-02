"use client";

import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import type { AuditCursor, AuditEvent } from "@/server/security/audit";

type AuditPage = { items: AuditEvent[]; nextCursor: AuditCursor | null };

export function AuditViewer({ initialPage }: { initialPage: AuditPage }) {
  const [items, setItems] = useState(initialPage.items);
  const [cursor, setCursor] = useState(initialPage.nextCursor ? encodeCursor(initialPage.nextCursor) : null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");

  async function loadMore() {
    if (!cursor || busy) return;
    setBusy(true); setMessage("");
    try {
      const response = await fetch(`/api/v1/audit?limit=50&cursor=${encodeURIComponent(cursor)}`, { cache: "no-store" });
      const result = await response.json() as { items: AuditEvent[]; nextCursor: string | null; error?: { message?: string } };
      if (!response.ok) throw new Error(result.error?.message ?? "No se pudo cargar la auditoría.");
      setItems((current) => [...current, ...result.items]); setCursor(result.nextCursor);
    } catch (cause) {
      setMessage(cause instanceof Error ? cause.message : "No fue posible conectar con la aplicación.");
    } finally { setBusy(false); }
  }

  return (
    <div className="flex flex-col gap-5">
      <header>
        <p className="text-sm font-medium text-muted-foreground">Administración</p>
        <h1 className="mt-1 text-2xl font-semibold tracking-tight">Auditoría</h1>
        <p className="mt-1 text-sm text-muted-foreground">Actividad operativa de cuentas, configuración, recursos e informes. No incluye marcajes.</p>
      </header>
      <Card>
        <Table>
          <TableHeader><TableRow><TableHead>Fecha</TableHead><TableHead>Usuario</TableHead><TableHead>Acción</TableHead><TableHead>Resultado</TableHead><TableHead>Solicitud</TableHead></TableRow></TableHeader>
          <TableBody>
            {items.map((item) => (
              <TableRow key={item.id}>
                <TableCell>{formatTimestamp(item.occurredAt)}</TableCell>
                <TableCell>{item.actorName ?? "Sistema"}</TableCell>
                <TableCell><code>{item.action}</code></TableCell>
                <TableCell>{item.outcome === "success" ? "Correcto" : "Fallido"}</TableCell>
                <TableCell><code className="text-xs">{item.requestId ?? "—"}</code></TableCell>
              </TableRow>
            ))}
            {items.length === 0 && <TableRow><TableCell colSpan={5} className="py-8 text-center text-muted-foreground">Todavía no hay eventos de auditoría.</TableCell></TableRow>}
          </TableBody>
        </Table>
      </Card>
      {cursor && <div><Button variant="outline" disabled={busy} onClick={() => void loadMore()}>{busy ? "Cargando…" : "Cargar eventos anteriores"}</Button></div>}
      <p role="status" aria-live="polite" className="min-h-5 text-sm text-muted-foreground">{message}</p>
    </div>
  );
}

function encodeCursor(cursor: AuditCursor): string {
  return btoa(JSON.stringify(cursor)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

function formatTimestamp(value: number): string {
  return new Intl.DateTimeFormat("es-MX", { dateStyle: "medium", timeStyle: "short" }).format(value);
}
