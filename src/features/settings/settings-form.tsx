"use client";

import { useEffect, useState, type FormEvent } from "react";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Field, FieldDescription, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { DepartmentPreferences } from "./department-preferences";
import type { CompanySettings } from "@/server/settings/company";

type ConnectionSettings = {
  configured: boolean;
  host?: string;
  port?: number;
  databaseName?: string;
  schemaName?: string;
  username?: string;
  sslMode?: "disable" | "verify";
  passwordConfigured: boolean;
  checkedAt?: number;
};
type SettingsResponse = { company: CompanySettings | null; biotime: ConnectionSettings };
type ConnectionForm = { host: string; port: string; databaseName: string; schemaName: string; username: string; password: string; sslMode: "disable" | "verify" };
const emptyConnection: ConnectionForm = { host: "", port: "5432", databaseName: "", schemaName: "public", username: "", password: "", sslMode: "verify" };
const emptyCompany: CompanySettings = { companyName: "", reportTimezone: "America/Mexico_City", dateFormat: "dd/MM/yyyy" };

export function SettingsForm() {
  const [company, setCompany] = useState(emptyCompany);
  const [connection, setConnection] = useState(emptyConnection);
  const [configured, setConfigured] = useState(false);
  const [checkedAt, setCheckedAt] = useState<number | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState(false);

  useEffect(() => {
    let active = true;
    void fetch("/api/v1/settings", { cache: "no-store" }).then(async (response) => {
      const result = await response.json() as SettingsResponse & { error?: { message?: string } };
      if (!response.ok) throw new Error(result.error?.message ?? "No se pudo cargar la configuración.");
      if (!active) return;
      if (result.company) setCompany(result.company);
      setConfigured(result.biotime.configured);
      setCheckedAt(result.biotime.checkedAt ?? null);
      if (result.biotime.configured) {
        setConnection({
          host: result.biotime.host ?? "", port: String(result.biotime.port ?? 5432),
          databaseName: result.biotime.databaseName ?? "", schemaName: result.biotime.schemaName ?? "public",
          username: result.biotime.username ?? "", password: "", sslMode: result.biotime.sslMode ?? "verify",
        });
      }
    }).catch((cause: unknown) => {
      if (active) { setError(true); setMessage(cause instanceof Error ? cause.message : "No se pudo cargar la configuración."); }
    }).finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, []);

  async function saveCompany(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true); setError(false); setMessage("");
    try {
      const response = await fetch("/api/v1/settings", {
        method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify(company),
      });
      const result = await response.json() as { company?: CompanySettings; error?: { message?: string } };
      if (!response.ok || !result.company) throw new Error(result.error?.message ?? "No se pudieron guardar las preferencias.");
      setCompany(result.company); setMessage("Preferencias guardadas.");
    } catch (cause) {
      setError(true); setMessage(cause instanceof Error ? cause.message : "No fue posible conectar con la aplicación.");
    } finally { setBusy(false); }
  }

  async function saveConnection(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true); setError(false); setMessage("");
    try {
      const response = await fetch("/api/v1/settings/biotime", {
        method: "PUT", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...connection, port: Number(connection.port) }),
      });
      const result = await response.json() as { biotime?: { configured: boolean }; inspection?: { databaseVersion: string; transactionTimezone: string }; error?: { message?: string } };
      if (!response.ok || !result.biotime) throw new Error(result.error?.message ?? "No se pudo validar la conexión.");
      setConfigured(true); setCheckedAt(Date.now());
      setConnection((current) => ({ ...current, password: "" }));
      setMessage(`Conexión validada y guardada · PostgreSQL ${result.inspection?.databaseVersion ?? ""} · zona del servidor ${result.inspection?.transactionTimezone ?? ""}`);
    } catch (cause) {
      setError(true); setMessage(cause instanceof Error ? cause.message : "No fue posible conectar con la aplicación.");
    } finally { setBusy(false); }
  }

  return (
    <div className="flex flex-col gap-5">
      <header>
        <p className="text-sm font-medium text-muted-foreground">Administración</p>
        <h1 className="mt-1 text-2xl font-semibold tracking-tight">Configuración</h1>
        <p className="mt-1 text-sm text-muted-foreground">Preferencias de esta instalación y conexión de lectura a BioTime.</p>
      </header>

      {error && <Alert variant="destructive"><AlertTitle>No se guardaron los cambios</AlertTitle><AlertDescription>{message}</AlertDescription></Alert>}
      {loading ? <p role="status" className="text-sm text-muted-foreground">Cargando configuración…</p> : (
        <>
          <Card>
            <CardHeader><CardTitle>Empresa y reportes</CardTitle><CardDescription>Se usan en la presentación y formato de las papeletas.</CardDescription></CardHeader>
            <CardContent>
              <form className="flex flex-col gap-4" onSubmit={saveCompany}>
                <FieldGroup className="grid gap-4 md:grid-cols-2">
                  <Field>
                    <FieldLabel htmlFor="company-name">Nombre de la empresa</FieldLabel>
                    <Input id="company-name" value={company.companyName} maxLength={160} required disabled={busy} onChange={(event) => setCompany({ ...company, companyName: event.target.value })} />
                  </Field>
                  <Field>
                    <FieldLabel htmlFor="company-timezone">Zona horaria IANA</FieldLabel>
                    <Input id="company-timezone" value={company.reportTimezone} maxLength={64} required disabled={busy} onChange={(event) => setCompany({ ...company, reportTimezone: event.target.value })} />
                    <FieldDescription>Ejemplo: America/Mexico_City.</FieldDescription>
                  </Field>
                  <Field>
                    <FieldLabel htmlFor="company-date-format">Formato de fecha</FieldLabel>
                    <NativeSelect id="company-date-format" value={company.dateFormat} disabled={busy} onChange={(event) => setCompany({ ...company, dateFormat: event.target.value as CompanySettings["dateFormat"] })}>
                      <NativeSelectOption value="dd/MM/yyyy">dd/MM/yyyy</NativeSelectOption>
                      <NativeSelectOption value="yyyy-MM-dd">yyyy-MM-dd</NativeSelectOption>
                    </NativeSelect>
                  </Field>
                </FieldGroup>
                <div><Button type="submit" disabled={busy}>{busy ? "Guardando…" : "Guardar preferencias"}</Button></div>
              </form>
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle>Conexión BioTime</CardTitle>
              <CardDescription>La configuración sólo se guarda después de validar el esquema y los permisos de solo lectura.</CardDescription>
            </CardHeader>
            <CardContent>
              <form className="flex flex-col gap-4" onSubmit={saveConnection}>
                <FieldGroup className="grid gap-4 md:grid-cols-2">
                  <Field><FieldLabel htmlFor="biotime-host">Host o IP</FieldLabel><Input id="biotime-host" value={connection.host} autoComplete="off" required disabled={busy || loading} onChange={(event) => setConnection({ ...connection, host: event.target.value })} /></Field>
                  <Field><FieldLabel htmlFor="biotime-port">Puerto</FieldLabel><Input id="biotime-port" type="number" min={1} max={65535} value={connection.port} required disabled={busy || loading} onChange={(event) => setConnection({ ...connection, port: event.target.value })} /></Field>
                  <Field><FieldLabel htmlFor="biotime-database">Base de datos</FieldLabel><Input id="biotime-database" value={connection.databaseName} autoComplete="off" required disabled={busy || loading} onChange={(event) => setConnection({ ...connection, databaseName: event.target.value })} /></Field>
                  <Field><FieldLabel htmlFor="biotime-schema">Esquema</FieldLabel><Input id="biotime-schema" value={connection.schemaName} autoComplete="off" required disabled={busy || loading} onChange={(event) => setConnection({ ...connection, schemaName: event.target.value })} /></Field>
                  <Field><FieldLabel htmlFor="biotime-user">Usuario de lectura</FieldLabel><Input id="biotime-user" value={connection.username} autoComplete="username" required disabled={busy || loading} onChange={(event) => setConnection({ ...connection, username: event.target.value })} /></Field>
                  <Field>
                    <FieldLabel htmlFor="biotime-password">Contraseña de BioTime</FieldLabel>
                    <Input id="biotime-password" type="password" value={connection.password} autoComplete="new-password" required disabled={busy || loading} onChange={(event) => setConnection({ ...connection, password: event.target.value })} />
                    <FieldDescription>{configured ? "Guardada de forma cifrada; vuelve a escribirla para validar cambios. No se devuelve al navegador." : "Se guardará cifrada en esta instalación."}</FieldDescription>
                  </Field>
                  <Field>
                    <FieldLabel htmlFor="biotime-ssl">TLS de PostgreSQL</FieldLabel>
                    <NativeSelect id="biotime-ssl" value={connection.sslMode} disabled={busy || loading} onChange={(event) => setConnection({ ...connection, sslMode: event.target.value as ConnectionForm["sslMode"] })}>
                      <NativeSelectOption value="verify">Verificar certificado</NativeSelectOption>
                      <NativeSelectOption value="disable">Desactivado</NativeSelectOption>
                    </NativeSelect>
                  </Field>
                </FieldGroup>
                <div className="flex flex-wrap items-center gap-3">
                  <Button type="submit" disabled={busy || loading}>{busy ? "Validando conexión…" : "Probar y guardar conexión"}</Button>
                  {configured && <span className="text-sm text-muted-foreground">Configurada{checkedAt ? ` · última comprobación ${new Intl.DateTimeFormat("es-MX", { dateStyle: "medium", timeStyle: "short" }).format(checkedAt)}` : ""}</span>}
                </div>
              </form>
            </CardContent>
          </Card>
          <DepartmentPreferences />
        </>
      )}
      <p role="status" aria-live="polite" className="min-h-5 text-sm text-muted-foreground">{!error ? message : ""}</p>
    </div>
  );
}
