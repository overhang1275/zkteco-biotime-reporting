"use client";

import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { FieldLegend, FieldSet } from "@/components/ui/field";

type Department = { id: string; name: string; visible: boolean; sortOrder: number };

export function DepartmentPreferences() {
  const [items, setItems] = useState<Department[]>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState(false);

  async function load() {
    setLoading(true); setError(false); setMessage("");
    try {
      const response = await fetch("/api/v1/settings/departments", { cache: "no-store" });
      const result = await response.json() as { items?: Department[]; error?: { message?: string } };
      if (!response.ok || !result.items) throw new Error(result.error?.message ?? "No se pudo recuperar el catálogo de BioTime.");
      setItems(result.items);
    } catch (cause) {
      setError(true); setMessage(cause instanceof Error ? cause.message : "No fue posible conectar con la aplicación.");
    } finally { setLoading(false); }
  }

  useEffect(() => { void load(); }, []);

  function toggle(id: string, visible: boolean) {
    if (!visible && items.filter((department) => department.visible).length === 1) return;
    setItems((current) => current.map((department) => department.id === id ? { ...department, visible } : department));
    setMessage("");
  }

  function move(index: number, offset: -1 | 1) {
    const destination = index + offset;
    if (destination < 0 || destination >= items.length) return;
    setItems((current) => {
      const reordered = [...current];
      [reordered[index], reordered[destination]] = [reordered[destination]!, reordered[index]!];
      return reordered.map((item, sortOrder) => ({ ...item, sortOrder }));
    });
    setMessage("");
  }

  async function save() {
    setBusy(true); setError(false); setMessage("");
    try {
      const response = await fetch("/api/v1/settings/departments", {
        method: "PUT", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ departments: items.map(({ id, visible }, sortOrder) => ({ id, visible, sortOrder })) }),
      });
      const result = await response.json() as { items?: Department[]; error?: { message?: string } };
      if (!response.ok || !result.items) throw new Error(result.error?.message ?? "No se pudieron guardar los departamentos.");
      setItems(result.items); setMessage("Preferencias de departamentos guardadas.");
    } catch (cause) {
      setError(true); setMessage(cause instanceof Error ? cause.message : "No fue posible conectar con la aplicación.");
    } finally { setBusy(false); }
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle>Departamentos</CardTitle>
        <CardDescription>El catálogo se recupera de BioTime. Ocultar uno lo retira de las búsquedas y consultas de todos los roles.</CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        {loading ? <p role="status" className="text-sm text-muted-foreground">Cargando departamentos…</p> : error ? (
          <div className="flex flex-col items-start gap-2"><p role="alert" className="text-sm text-destructive">{message}</p><Button variant="outline" size="sm" onClick={() => void load()}>Reintentar</Button></div>
        ) : items.length === 0 ? <p className="text-sm text-muted-foreground">BioTime no devolvió departamentos.</p> : (
          <>
            <FieldSet className="gap-2">
              <FieldLegend variant="label">Visibilidad y orden</FieldLegend>
              <ul className="flex flex-col divide-y rounded-md border">
                {items.map((department, index) => (
                  <li key={department.id} className="flex flex-wrap items-center gap-3 px-3 py-2">
                    <label className="flex min-w-0 flex-1 items-center gap-3 text-sm">
                      <Checkbox checked={department.visible} disabled={busy || (department.visible && items.filter((item) => item.visible).length === 1)} onCheckedChange={(checked) => toggle(department.id, checked === true)} />
                      <span className="truncate">{department.name}</span><code className="text-xs text-muted-foreground">{department.id}</code>
                    </label>
                    <div className="flex items-center gap-1">
                      <Button type="button" size="sm" variant="outline" aria-label={`Mover ${department.name} arriba`} disabled={busy || index === 0} onClick={() => move(index, -1)}>↑</Button>
                      <Button type="button" size="sm" variant="outline" aria-label={`Mover ${department.name} abajo`} disabled={busy || index === items.length - 1} onClick={() => move(index, 1)}>↓</Button>
                    </div>
                  </li>
                ))}
              </ul>
            </FieldSet>
            <div className="flex flex-wrap items-center gap-3"><Button disabled={busy || !items.some((item) => item.visible)} onClick={() => void save()}>{busy ? "Guardando…" : "Guardar departamentos"}</Button><span className="text-sm text-muted-foreground">{items.filter(({ visible }) => visible).length} visibles · {items.length} en BioTime</span></div>
          </>
        )}
        <p role="status" aria-live="polite" className={`min-h-5 text-sm ${error ? "text-destructive" : "text-muted-foreground"}`}>{!loading && !error ? message : ""}</p>
      </CardContent>
    </Card>
  );
}
