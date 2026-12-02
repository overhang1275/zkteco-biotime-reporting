"use client";

import Link from "next/link";
import { useState } from "react";
import { Copy, FilePlus2, Pencil, Star } from "lucide-react";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button, buttonVariants } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Field, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import type { PdfTemplateSummary } from "@/server/reporting/templates";

export function TemplateCatalog({ initialItems }: { initialItems: PdfTemplateSummary[] }) {
  const [items, setItems] = useState(initialItems);
  const [name, setName] = useState("");
  const [duplicateId, setDuplicateId] = useState("");
  const [duplicateName, setDuplicateName] = useState("");
  const [showArchived, setShowArchived] = useState(false);
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);

  async function refresh(includeArchived = showArchived) {
    const response = await fetch(`/api/v1/templates${includeArchived ? "?includeArchived=true" : ""}`, { cache: "no-store" });
    const result = await response.json() as { items?: PdfTemplateSummary[]; error?: { message?: string } };
    if (!response.ok || !result.items) throw new Error(result.error?.message ?? "No se pudo actualizar el catálogo.");
    setItems(result.items);
  }

  async function create(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true); setMessage("");
    try {
      const response = await fetch("/api/v1/templates", {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ name }),
      });
      const result = await response.json() as { template?: PdfTemplateSummary; error?: { message?: string } };
      if (!response.ok || !result.template) throw new Error(result.error?.message ?? "No se pudo crear la plantilla.");
      setName("");
      await refresh();
      window.location.assign(`/templates/${encodeURIComponent(result.template.id)}`);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "No se pudo crear la plantilla.");
    } finally { setBusy(false); }
  }

  async function mutate(id: string, body: { archived?: boolean; isDefault?: boolean }) {
    setBusy(true); setMessage("");
    try {
      const response = await fetch(`/api/v1/templates/${encodeURIComponent(id)}`, {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
      });
      const result = await response.json() as { error?: { message?: string } };
      if (!response.ok) throw new Error(result.error?.message ?? "No se pudo actualizar la plantilla.");
      await refresh();
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "No se pudo actualizar la plantilla.");
    } finally { setBusy(false); }
  }

  async function duplicate(event: React.FormEvent<HTMLFormElement>, id: string) {
    event.preventDefault();
    if (!duplicateName.trim()) return;
    setBusy(true); setMessage("");
    try {
      const response = await fetch(`/api/v1/templates/${encodeURIComponent(id)}/duplicate`, {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ name: duplicateName }),
      });
      const result = await response.json() as { template?: PdfTemplateSummary; error?: { message?: string } };
      if (!response.ok || !result.template) throw new Error(result.error?.message ?? "No se pudo duplicar la plantilla.");
      await refresh();
      setDuplicateId(""); setDuplicateName("");
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "No se pudo duplicar la plantilla.");
    } finally { setBusy(false); }
  }

  async function toggleArchived() {
    setShowArchived((current) => !current);
    try { await refresh(!showArchived); }
    catch (error) { setMessage(error instanceof Error ? error.message : "No se pudieron cargar las plantillas."); }
  }

  return (
    <section className="mx-auto flex w-full max-w-6xl flex-col gap-5">
      <header className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <p className="text-sm font-medium text-muted-foreground">Administración</p>
          <h1 className="mt-1 text-2xl font-semibold tracking-tight">Plantillas PDF</h1>
          <p className="mt-1 text-sm text-muted-foreground">Diseña papeletas en el canvas y asocia cada formato con sus departamentos.</p>
        </div>
        <Button variant="outline" onClick={() => void toggleArchived()}>{showArchived ? "Ocultar archivadas" : "Mostrar archivadas"}</Button>
      </header>

      <Card>
        <CardHeader className="pb-3"><CardTitle className="text-base">Crear plantilla</CardTitle><CardDescription>Se inicia con el diseño predeterminado y podrás ajustarlo en el editor.</CardDescription></CardHeader>
        <CardContent>
          <form onSubmit={create} className="flex flex-wrap items-end gap-3">
            <Field className="min-w-56 flex-1"><FieldLabel htmlFor="new-template-name">Nombre</FieldLabel><Input id="new-template-name" required maxLength={120} value={name} onChange={(event) => setName(event.target.value)} /></Field>
            <Button type="submit" disabled={busy || !name.trim()}><FilePlus2 data-icon="inline-start" aria-hidden="true" />Crear plantilla</Button>
          </form>
        </CardContent>
      </Card>

      {message && <Alert variant="destructive"><AlertDescription>{message}</AlertDescription></Alert>}
      <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
        {items.map((template) => (
          <Card key={template.id} className={!template.active ? "opacity-75" : undefined}>
            <CardHeader className="pb-3">
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0"><CardTitle className="truncate text-base">{template.name}</CardTitle><CardDescription>Versión {template.version || "sin guardar"}</CardDescription></div>
                {template.isDefault && <Badge variant="secondary"><Star className="size-3" aria-hidden="true" />Predeterminada</Badge>}
              </div>
            </CardHeader>
            <CardContent className="flex flex-col gap-3">
              <p className="text-sm text-muted-foreground">
                {template.departmentIds.length ? `${template.departmentIds.length} departamentos asociados` : "Disponible para todos los departamentos"}
                {!template.active && " · Archivada"}
              </p>
              <div className="flex flex-wrap gap-2">
                {template.active
                  ? <Link className={buttonVariants({ size: "sm" })} href={`/templates/${encodeURIComponent(template.id)}`}><Pencil data-icon="inline-start" aria-hidden="true" />Editar</Link>
                  : <Button size="sm" disabled><Pencil data-icon="inline-start" aria-hidden="true" />Editar</Button>}
                <Button size="sm" variant="outline" disabled={busy || !template.active} onClick={() => { setDuplicateId(duplicateId === template.id ? "" : template.id); setDuplicateName(`${template.name} (copia)`); }}><Copy data-icon="inline-start" aria-hidden="true" />Duplicar</Button>
                {!template.isDefault && template.active && <Button size="sm" variant="outline" disabled={busy} onClick={() => void mutate(template.id, { isDefault: true })}>Predeterminada</Button>}
                {!template.isDefault && template.version > 0 && <Button size="sm" variant="ghost" disabled={busy} onClick={() => void mutate(template.id, { archived: template.active })}>{template.active ? "Archivar" : "Restaurar"}</Button>}
              </div>
              {duplicateId === template.id && <form onSubmit={(event) => void duplicate(event, template.id)} className="flex flex-col gap-2 border-t pt-3">
                <Field><FieldLabel htmlFor={`duplicate-${template.id}`}>Nombre de la copia</FieldLabel><Input id={`duplicate-${template.id}`} required maxLength={120} value={duplicateName} onChange={(event) => setDuplicateName(event.target.value)} /></Field>
                <Button type="submit" size="sm" disabled={busy || !duplicateName.trim()}>Crear copia</Button>
              </form>}
            </CardContent>
          </Card>
        ))}
      </div>
    </section>
  );
}
