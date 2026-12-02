"use client";

import { useState, type FormEvent } from "react";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { Field, FieldGroup, FieldLabel, FieldLegend, FieldSet } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { apiTokenScopes, type ApiTokenRecord, type ApiTokenScope } from "@/lib/api-token-contract";

type Item = ApiTokenRecord;
const scopeNames: Record<ApiTokenScope, string> = {
  "departments:read": "Consultar departamentos",
  "employees:read": "Consultar empleados",
  "attendance:read": "Consultar asistencias",
};

export function IntegrationManager({ initialItems }: { initialItems: Item[] }) {
  const [items, setItems] = useState(initialItems);
  const [scopes, setScopes] = useState<ApiTokenScope[]>(["attendance:read"]);
  const [expirationDays, setExpirationDays] = useState("90");
  const [revealedToken, setRevealedToken] = useState("");
  const [pendingRevoke, setPendingRevoke] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState(false);

  async function createIntegration(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const formElement = event.currentTarget;
    const form = new FormData(formElement);
    setBusy(true); setError(false); setMessage(""); setRevealedToken("");
    try {
      const expiresAt = expirationDays === "never" ? null : new Date(Date.now() + Number(expirationDays) * 86_400_000).toISOString();
      const response = await fetch("/api/v1/integrations", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ label: form.get("label"), scopes, expiresAt }),
      });
      const result = await response.json() as (Item & { token?: string }) | { error?: { message?: string } };
      if (!response.ok || !("token" in result) || !result.token) throw new Error("error" in result ? result.error?.message ?? "No se pudo crear la integración." : "No se pudo crear la integración.");
      const { token, ...item } = result;
      setItems((current) => [item, ...current]);
      setRevealedToken(token);
      formElement.reset();
      setScopes(["attendance:read"]); setExpirationDays("90");
      setMessage("Credencial creada. Cópiala ahora: por seguridad sólo se muestra esta vez.");
    } catch (cause) {
      setError(true); setMessage(cause instanceof Error ? cause.message : "No fue posible conectar con la aplicación.");
    } finally { setBusy(false); }
  }

  async function revokeIntegration(id: string) {
    setBusy(true); setError(false); setMessage("");
    try {
      const response = await fetch(`/api/v1/integrations/${encodeURIComponent(id)}`, { method: "DELETE" });
      const result = await response.json() as { error?: { message?: string } };
      if (!response.ok) throw new Error(result.error?.message ?? "No se pudo revocar la credencial.");
      const revokedAt = Date.now();
      setItems((current) => current.map((item) => item.id === id ? { ...item, revokedAt } : item));
      setPendingRevoke(null); setRevealedToken(""); setMessage("Credencial revocada.");
    } catch (cause) {
      setError(true); setMessage(cause instanceof Error ? cause.message : "No fue posible conectar con la aplicación.");
    } finally { setBusy(false); }
  }

  return (
    <div className="flex flex-col gap-5">
      <header>
        <p className="text-sm font-medium text-muted-foreground">Administración</p>
        <h1 className="mt-1 text-2xl font-semibold tracking-tight">Integraciones</h1>
        <p className="mt-1 text-sm text-muted-foreground">Crea credenciales de máquina revocables para consumir la API de consulta.</p>
      </header>

      {revealedToken && <Alert><AlertTitle>Guarda esta credencial ahora</AlertTitle><AlertDescription className="break-all"><code>{revealedToken}</code><p className="mt-2">Después de salir de esta pantalla no será posible volver a verla.</p><Button className="mt-2" size="sm" variant="outline" onClick={() => setRevealedToken("")}>Ocultar credencial</Button></AlertDescription></Alert>}
      {error && <Alert variant="destructive"><AlertTitle>No se completó la operación</AlertTitle><AlertDescription>{message}</AlertDescription></Alert>}

      <Card>
        <CardHeader><CardTitle>Nueva credencial</CardTitle><CardDescription>Los tokens tienen permisos sólo de lectura y se guardan como digest.</CardDescription></CardHeader>
        <CardContent>
          <form className="flex flex-col gap-4" onSubmit={createIntegration}>
            <FieldGroup className="grid gap-4 md:grid-cols-2">
              <Field><FieldLabel htmlFor="integration-label">Nombre de la integración</FieldLabel><Input id="integration-label" name="label" maxLength={120} required disabled={busy} /></Field>
              <Field><FieldLabel htmlFor="integration-expiration">Vigencia</FieldLabel>
                <NativeSelect id="integration-expiration" value={expirationDays} disabled={busy} onChange={(event) => setExpirationDays(event.target.value)}>
                  <NativeSelectOption value="30">30 días</NativeSelectOption><NativeSelectOption value="90">90 días</NativeSelectOption>
                  <NativeSelectOption value="365">1 año</NativeSelectOption><NativeSelectOption value="never">Sin vencimiento</NativeSelectOption>
                </NativeSelect>
              </Field>
              <FieldSet className="md:col-span-2">
                <FieldLegend variant="label">Permisos de consulta</FieldLegend>
                {apiTokenScopes.map((scope) => (
                  <label key={scope} className="flex items-center gap-2 text-sm">
                    <Checkbox checked={scopes.includes(scope)} disabled={busy} onCheckedChange={(checked) => setScopes((current) => checked === true ? [...current, scope] : current.filter((item) => item !== scope))} />
                    {scopeNames[scope]}
                  </label>
                ))}
              </FieldSet>
            </FieldGroup>
            <div><Button type="submit" disabled={busy || scopes.length === 0}>{busy ? "Guardando…" : "Crear credencial"}</Button></div>
          </form>
        </CardContent>
      </Card>

      <section aria-labelledby="integrations-list-title" className="flex flex-col gap-3">
        <h2 id="integrations-list-title" className="text-lg font-semibold">Credenciales ({items.length})</h2>
        <Card><Table>
          <TableHeader><TableRow><TableHead>Nombre</TableHead><TableHead>Permisos</TableHead><TableHead>Vigencia</TableHead><TableHead>Estado</TableHead><TableHead>Acción</TableHead></TableRow></TableHeader>
          <TableBody>
            {items.map((item) => (
              <TableRow key={item.id}>
                <TableCell><span className="block font-medium">{item.label}</span><code className="text-xs text-muted-foreground">{item.publicPrefix}…</code></TableCell>
                <TableCell>{item.scopes.map((scope) => scopeNames[scope]).join(", ")}</TableCell>
                <TableCell>{item.expiresAt ? formatDate(item.expiresAt) : "Sin vencimiento"}</TableCell>
                <TableCell>{item.revokedAt ? "Revocada" : item.expiresAt && item.expiresAt <= Date.now() ? "Vencida" : "Activa"}</TableCell>
                <TableCell>
                  {item.revokedAt ? "—" : pendingRevoke === item.id ? (
                    <div className="flex flex-wrap items-center gap-2"><span className="text-xs">¿Revocar?</span><Button size="sm" variant="destructive" disabled={busy} onClick={() => void revokeIntegration(item.id)}>Confirmar</Button><Button size="sm" variant="outline" onClick={() => setPendingRevoke(null)}>Cancelar</Button></div>
                  ) : <Button size="sm" variant="outline" disabled={busy} onClick={() => setPendingRevoke(item.id)}>Revocar</Button>}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table></Card>
      </section>
      <p role="status" aria-live="polite" className="min-h-5 text-sm text-muted-foreground">{!error ? message : ""}</p>
    </div>
  );
}

function formatDate(value: number): string {
  return new Intl.DateTimeFormat("es-MX", { dateStyle: "medium" }).format(value);
}
