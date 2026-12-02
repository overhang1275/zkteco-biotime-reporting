"use client";

import { FormEvent, useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Field, FieldDescription, FieldError, FieldGroup, FieldLabel, FieldLegend, FieldSet } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";

type Connection = { host: string; port: string; databaseName: string; schemaName: string; username: string; password: string; sslMode: "disable" | "verify" };
type Department = { id: string; name: string; visible: boolean };
type Inspection = { databaseVersion: string; departments: Array<{ id: string; name: string }>; tables: string[] };
type SavedSetupDraft = {
  login: string; displayName: string; companyName: string; reportTimezone: string; dateFormat: "dd/MM/yyyy" | "yyyy-MM-dd";
  biotime: Omit<Connection, "password" | "port"> & { port: number }; departments: Department[]; template: { name: string };
};

const initialConnection: Connection = { host: "", port: "5432", databaseName: "", schemaName: "public", username: "", password: "", sslMode: "disable" };
const initialTemplate = { name: "Papeleta estándar" };

async function request<T>(url: string, method: string, body?: unknown): Promise<T> {
  const response = await fetch(url, {
    method,
    headers: body ? { "Content-Type": "application/json" } : undefined,
    body: body ? JSON.stringify(body) : undefined,
    cache: "no-store",
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(typeof data.error === "string" ? data.error : "No se pudo completar la operación.");
  return data as T;
}

export function SetupForm() {
  const [authorized, setAuthorized] = useState(false);
  const [setupSecret, setSetupSecret] = useState("");
  const [step, setStep] = useState(1);
  const [login, setLogin] = useState("");
  const [displayName, setDisplayName] = useState("");
  const [password, setPassword] = useState("");
  const [passwordConfirmation, setPasswordConfirmation] = useState("");
  const [companyName, setCompanyName] = useState("");
  const [reportTimezone, setReportTimezone] = useState("America/Mexico_City");
  const [dateFormat, setDateFormat] = useState<"dd/MM/yyyy" | "yyyy-MM-dd">("dd/MM/yyyy");
  const [connection, setConnection] = useState(initialConnection);
  const [inspection, setInspection] = useState<Inspection | null>(null);
  const [departments, setDepartments] = useState<Department[]>([]);
  const [template, setTemplate] = useState(initialTemplate);
  const [savedDraft, setSavedDraft] = useState(false);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const setupForm = useRef<HTMLFormElement>(null);
  const router = useRouter();

  useEffect(() => () => { if (previewUrl) URL.revokeObjectURL(previewUrl); }, [previewUrl]);

  function restoreDraft(draft: SavedSetupDraft) {
    setLogin(draft.login);
    setDisplayName(draft.displayName);
    setCompanyName(draft.companyName);
    setReportTimezone(draft.reportTimezone);
    setDateFormat(draft.dateFormat);
    setConnection({ ...draft.biotime, port: String(draft.biotime.port), password: "" });
    setDepartments(draft.departments);
    setTemplate(draft.template);
    setAuthorized(true);
    setSavedDraft(true);
    setStep(6);
    setNotice("Borrador recuperado. Las contraseñas no se muestran de nuevo.");
  }

  useEffect(() => {
    let active = true;
    void request<{ draft: SavedSetupDraft | null }>("/api/setup/draft", "GET")
      .then(({ draft }) => { if (active && draft) restoreDraft(draft); })
      .catch(() => undefined);
    return () => { active = false; };
  }, []);

  async function unlock() {
    setBusy(true);
    setError("");
    try {
      await request("/api/setup/ticket", "POST", { secret: setupSecret });
      setAuthorized(true);
      setNotice("Acceso de instalación autorizado por 10 minutos.");
      const result = await request<{ draft: SavedSetupDraft | null }>("/api/setup/draft", "GET");
      if (result.draft) restoreDraft(result.draft);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "No se pudo autorizar la instalación.");
    } finally {
      setBusy(false);
      setSetupSecret("");
    }
  }

  async function testConnection() {
    setBusy(true);
    setError("");
    setInspection(null);
    setDepartments([]);
    try {
      const result = await request<Inspection>("/api/setup/biotime/test", "POST", {
        biotime: { ...connection, port: Number(connection.port) },
      });
      setInspection(result);
      setDepartments(result.departments.map((department) => ({ ...department, visible: true })));
      setNotice(`Conexión verificada. Se encontraron ${result.departments.length} departamentos y se comprobó lectura del esquema.`);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "No se pudo validar la conexión.");
    } finally {
      setBusy(false);
    }
  }

  function updateConnection<K extends keyof Connection>(key: K, value: Connection[K]) {
    setConnection((current) => ({ ...current, [key]: value }));
    setInspection(null);
    setDepartments([]);
  }

  function advanceStep() {
    if (!setupForm.current?.reportValidity()) return;
    if (step === 3 && !inspection) {
      setError("Prueba la conexión a BioTime antes de continuar.");
      return;
    }
    if (step === 4 && !departments.some((department) => department.visible)) {
      setError("Selecciona al menos un departamento visible.");
      return;
    }
    setError("");
    setStep((current) => current + 1);
  }

  function submitCurrentStep(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (step === 5) void saveDraft();
    else if (step === 6) void complete();
    else advanceStep();
  }

  async function saveDraft() {
    if (!setupForm.current?.reportValidity()) return;
    if (!inspection || !departments.some((department) => department.visible)) {
      setError("Prueba la conexión y selecciona al menos un departamento.");
      setStep(2);
      return;
    }
    setBusy(true);
    setError("");
    try {
      await request("/api/setup/draft", "PUT", {
        login, displayName, password, passwordConfirmation, companyName, reportTimezone, dateFormat,
        biotime: { ...connection, port: Number(connection.port) },
        departments: departments.map(({ id, visible }) => ({ id, visible })),
        template,
      });
      setSavedDraft(true);
      setStep(6);
      setNotice("Borrador guardado. Revisa el resumen antes de finalizar.");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "No se pudo completar la instalación.");
    } finally {
      setBusy(false);
    }
  }

  async function complete() {
    setBusy(true);
    setError("");
    try {
      await request("/api/setup/complete", "POST", {});
      router.replace("/login?setup=complete");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "No se pudo completar la instalación.");
    } finally {
      setBusy(false);
    }
  }

  async function previewTemplate() {
    setBusy(true);
    setError("");
    try {
      const response = await fetch("/api/setup/template-preview", { method: "POST", cache: "no-store" });
      if (!response.ok) {
        const result = await response.json().catch(() => ({})) as { error?: string | { message?: string } };
        const message = typeof result.error === "string" ? result.error : result.error?.message;
        throw new Error(message ?? "No se pudo generar la vista previa PDF.");
      }
      setPreviewUrl(URL.createObjectURL(await response.blob()));
      setNotice("Vista previa PDF generada con datos sintéticos mediante el motor final.");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "No se pudo generar la vista previa PDF.");
    } finally {
      setBusy(false);
    }
  }

  const stepNames = ["Administrador", "Empresa", "Conexión BioTime", "Departamentos", "Plantilla", "Confirmación"];

  return (
    <main className="mx-auto flex min-h-screen max-w-3xl flex-col justify-center px-4 py-10">
      <Card className="w-full">
        <CardHeader>
          <CardDescription>Primera instalación{authorized ? ` · Paso ${step} de 6` : ""}</CardDescription>
          <CardTitle><h1 className="text-2xl tracking-tight">{authorized ? stepNames[step - 1] : "Configura el acceso"}</h1></CardTitle>
          <CardDescription>{authorized ? "Configura la conexión de lectura y los valores iniciales de tus reportes." : "La instalación requiere el secreto configurado por el operador. No hay cuentas predeterminadas."}</CardDescription>
          {authorized && <div className="flex flex-wrap gap-2 pt-2" aria-label="Pasos de instalación">{stepNames.map((name, index) => <span key={name} aria-current={step === index + 1 ? "step" : undefined} className={`rounded-md border px-2.5 py-1 text-xs ${step === index + 1 ? "bg-primary text-primary-foreground" : "text-muted-foreground"}`}>{index + 1}. {name}</span>)}</div>}
        </CardHeader>
        <CardContent>
          {!authorized ? (
            <form className="flex flex-col gap-4" onSubmit={(event: FormEvent<HTMLFormElement>) => { event.preventDefault(); void unlock(); }}>
              <FieldGroup><Field><FieldLabel htmlFor="setup-secret">Secreto de instalación</FieldLabel><Input id="setup-secret" name="setup-secret" type="password" autoComplete="off" value={setupSecret} onChange={(event) => setSetupSecret(event.target.value)} required maxLength={256} /></Field></FieldGroup>
              {error && <FieldError role="alert">{error}</FieldError>}
              <Button type="button" disabled={busy || !setupSecret} onClick={unlock}>{busy ? "Validando…" : "Continuar"}</Button>
            </form>
          ) : (
            <form ref={setupForm} className="flex flex-col gap-6" onSubmit={submitCurrentStep}>
              {step === 1 && <>
                <FieldSet><FieldLegend variant="label">Cuenta administradora</FieldLegend><FieldDescription>Esta será la única cuenta creada automáticamente.</FieldDescription><FieldGroup className="grid gap-4 sm:grid-cols-2">
                  <Field><FieldLabel htmlFor="displayName">Nombre</FieldLabel><Input id="displayName" value={displayName} onChange={(event) => setDisplayName(event.target.value)} required maxLength={160} /></Field>
                  <Field><FieldLabel htmlFor="login">Usuario o correo</FieldLabel><Input id="login" autoComplete="username" value={login} onChange={(event) => setLogin(event.target.value)} required minLength={3} maxLength={120} /></Field>
                  <Field><FieldLabel htmlFor="password">Contraseña (mínimo 12 caracteres)</FieldLabel><Input id="password" type="password" autoComplete="new-password" value={password} onChange={(event) => setPassword(event.target.value)} required minLength={12} maxLength={256} /></Field>
                  <Field><FieldLabel htmlFor="passwordConfirmation">Confirmar contraseña</FieldLabel><Input id="passwordConfirmation" type="password" autoComplete="new-password" value={passwordConfirmation} onChange={(event) => setPasswordConfirmation(event.target.value)} required minLength={12} maxLength={256} /></Field>
                </FieldGroup></FieldSet>
              </>}

              {step === 2 && <FieldSet><FieldLegend variant="label">Preferencias de la empresa</FieldLegend><FieldGroup className="grid gap-4 sm:grid-cols-2">
                <Field><FieldLabel htmlFor="companyName">Nombre de la empresa</FieldLabel><Input id="companyName" value={companyName} onChange={(event) => setCompanyName(event.target.value)} required maxLength={160} /></Field>
                <Field><FieldLabel htmlFor="reportTimezone">Zona horaria IANA</FieldLabel><Input id="reportTimezone" value={reportTimezone} onChange={(event) => setReportTimezone(event.target.value)} required maxLength={64} /></Field>
                <Field><FieldLabel htmlFor="dateFormat">Formato de fecha</FieldLabel><NativeSelect id="dateFormat" value={dateFormat} onChange={(event) => setDateFormat(event.target.value as typeof dateFormat)} className="w-full"><NativeSelectOption value="dd/MM/yyyy">dd/MM/yyyy</NativeSelectOption><NativeSelectOption value="yyyy-MM-dd">yyyy-MM-dd</NativeSelectOption></NativeSelect></Field>
              </FieldGroup></FieldSet>}

              {step === 3 && <>
                <FieldSet><FieldLegend variant="label">Base de datos BioTime</FieldLegend><FieldDescription>La prueba solo ejecuta lecturas de versión, esquema, permisos y departamentos; no modifica BioTime.</FieldDescription><FieldGroup className="grid gap-4 sm:grid-cols-2">
                  <Field><FieldLabel htmlFor="host">Host o IP</FieldLabel><Input id="host" autoComplete="off" value={connection.host} onChange={(event) => updateConnection("host", event.target.value)} required maxLength={253} placeholder="192.168.1.20" /></Field>
                  <Field><FieldLabel htmlFor="port">Puerto</FieldLabel><Input id="port" type="number" min={1} max={65535} value={connection.port} onChange={(event) => updateConnection("port", event.target.value)} required /></Field>
                  <Field><FieldLabel htmlFor="databaseName">Base de datos</FieldLabel><Input id="databaseName" value={connection.databaseName} onChange={(event) => updateConnection("databaseName", event.target.value)} required maxLength={63} /></Field>
                  <Field><FieldLabel htmlFor="schemaName">Esquema</FieldLabel><Input id="schemaName" value={connection.schemaName} onChange={(event) => updateConnection("schemaName", event.target.value)} required maxLength={63} /></Field>
                  <Field><FieldLabel htmlFor="username">Usuario PostgreSQL</FieldLabel><Input id="username" autoComplete="username" value={connection.username} onChange={(event) => updateConnection("username", event.target.value)} required maxLength={128} /><FieldDescription>Para permitir un superusuario, configura BIOTIME_ALLOW_SUPERUSER=true en el entorno del servidor.</FieldDescription></Field>
                  <Field><FieldLabel htmlFor="biotime-password">Contraseña de BioTime</FieldLabel><Input id="biotime-password" type="password" autoComplete="new-password" value={connection.password} onChange={(event) => updateConnection("password", event.target.value)} required maxLength={512} /></Field>
                  <Field><FieldLabel htmlFor="sslMode">TLS de PostgreSQL</FieldLabel><NativeSelect id="sslMode" value={connection.sslMode} onChange={(event) => updateConnection("sslMode", event.target.value as Connection["sslMode"])} className="w-full"><NativeSelectOption value="disable">Desactivado</NativeSelectOption><NativeSelectOption value="verify">Activado y validar certificado</NativeSelectOption></NativeSelect></Field>
                </FieldGroup></FieldSet>
                <Button type="button" variant="outline" disabled={busy || !connection.host || !connection.databaseName || !connection.username || !connection.password} onClick={testConnection}>{busy ? "Probando conexión…" : "Probar conexión y permisos"}</Button>
                {inspection && <p role="status" className="text-sm text-muted-foreground">PostgreSQL {inspection.databaseVersion}. La aplicación utiliza transacciones de solo lectura para consultar BioTime.</p>}
              </>}

              {step === 4 && <FieldSet><FieldLegend variant="label">Departamentos visibles</FieldLegend><FieldDescription>El catálogo viene de BioTime. La aplicación conserva el identificador y no cambia el nombre original.</FieldDescription>{departments.length ? <div className="grid gap-2">{departments.map((department) => <label key={department.id} className="flex items-center gap-3 rounded-md border p-3 text-sm"><input type="checkbox" checked={department.visible} onChange={(event) => setDepartments((current) => current.map((item) => item.id === department.id ? { ...item, visible: event.target.checked } : item))} /><span className="min-w-0 flex-1">{department.name}</span><span className="text-xs text-muted-foreground">ID {department.id}</span></label>)}</div> : <p className="text-sm text-destructive">No hay departamentos cargados. Regresa a conexión y vuelve a probar.</p>}</FieldSet>}

              {step === 5 && <>
                <FieldSet><FieldLegend variant="label">Plantilla PDF inicial</FieldLegend><FieldDescription>Se instalará la plantilla Carta horizontal compatible con el renderer PDF. Después podrás ajustar el canvas, fondos y recursos desde Plantillas.</FieldDescription><FieldGroup>
                  <Field><FieldLabel htmlFor="template-name">Nombre</FieldLabel><Input id="template-name" value={template.name} onChange={(event) => setTemplate((current) => ({ ...current, name: event.target.value }))} required maxLength={120} /></Field>
                </FieldGroup></FieldSet>
                <Button type="button" variant="outline" disabled={busy} onClick={previewTemplate}>{busy ? "Generando PDF…" : "Previsualizar papeleta"}</Button>
                {previewUrl && <iframe title="Vista previa de papeleta sintética" src={previewUrl} className="h-[60vh] min-h-[360px] w-full rounded-md border" />}
              </>}

              {step === 6 && <FieldSet><FieldLegend variant="label">Revisa la instalación</FieldLegend><FieldDescription>La contraseña de BioTime se guarda cifrada y no se incluye en este resumen. El acceso inicial de administrador se conserva únicamente como hash.</FieldDescription><dl className="grid gap-3 rounded-md border p-4 text-sm sm:grid-cols-2"><div><dt className="text-muted-foreground">Administrador</dt><dd>{displayName} · {login}</dd></div><div><dt className="text-muted-foreground">Empresa</dt><dd>{companyName}</dd></div><div><dt className="text-muted-foreground">BioTime</dt><dd>{connection.username}@{connection.host}:{connection.port}/{connection.databaseName} · {savedDraft ? "conexión validada al guardar" : inspection ? "conexión validada" : "pendiente"}</dd></div><div><dt className="text-muted-foreground">Departamentos visibles</dt><dd>{departments.filter((item) => item.visible).length}</dd></div><div><dt className="text-muted-foreground">Plantilla</dt><dd>{template.name} · Carta horizontal</dd></div></dl></FieldSet>}

              {notice && <p className="text-sm text-muted-foreground" role="status">{notice}</p>}
              {error && <FieldError role="alert">{error}</FieldError>}
              <div className="flex flex-wrap justify-between gap-2">
                <Button type="button" variant="outline" disabled={busy || step === 1 || savedDraft} onClick={() => { setError(""); setStep((current) => current - 1); }}>Atrás</Button>
                {step < 5 ? <Button type="button" disabled={busy || (step === 3 && !inspection) || (step === 4 && !departments.some((item) => item.visible))} onClick={advanceStep}>Continuar</Button> : step === 5 ? <Button type="button" disabled={busy || !inspection || !departments.some((item) => item.visible)} onClick={saveDraft}>{busy ? "Guardando borrador…" : "Guardar y revisar"}</Button> : <Button type="button" disabled={busy || !savedDraft} onClick={complete}>{busy ? "Finalizando…" : "Completar instalación"}</Button>}
              </div>
            </form>
          )}
        </CardContent>
      </Card>
    </main>
  );
}
