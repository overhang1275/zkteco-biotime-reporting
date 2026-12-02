"use client";

import { useEffect, useId, useState, type FormEvent } from "react";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { Field, FieldDescription, FieldGroup, FieldLabel, FieldLegend, FieldSet } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { minuteOfDayToTime, timeToMinuteOfDay } from "@/lib/time-of-day";
import type { ExportSettings } from "@/server/settings/export";

type Department = { id: string; name: string };
type ApiResponse<T> = { settings?: T; items?: T; error?: { message?: string } };
const formats = [
  ["PDF", "Papeletas con la plantilla seleccionada y los registros de asistencia."],
  ["XLSX", "Libro de Excel con los datos tabulares configurados."],
  ["CSV", "Texto UTF-8 con encabezados y protección contra fórmulas."],
  ["JSON", "Registros originales, periodo y zona horaria."],
] as const;

export function ExportRulesOverview() {
  const [settings, setSettings] = useState<ExportSettings | null>(null);
  const [departments, setDepartments] = useState<Department[]>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    void Promise.all([
      fetch("/api/v1/settings/export-rules", { cache: "no-store", signal: controller.signal }),
      fetch("/api/v1/settings/departments", { cache: "no-store", signal: controller.signal }),
    ]).then(async ([settingsResponse, departmentsResponse]) => {
      const settingsResult = await settingsResponse.json() as ApiResponse<ExportSettings>;
      const departmentsResult = await departmentsResponse.json() as ApiResponse<Department[]>;
      if (!settingsResponse.ok || !settingsResult.settings) throw new Error(settingsResult.error?.message ?? "No se pudieron cargar las reglas.");
      if (!departmentsResponse.ok || !departmentsResult.items) throw new Error(departmentsResult.error?.message ?? "No se pudo cargar el catálogo de departamentos.");
      setSettings(settingsResult.settings);
      setDepartments(departmentsResult.items);
    }).catch((cause: unknown) => {
      if (!controller.signal.aborted) {
        setError(true);
        setMessage(cause instanceof Error ? cause.message : "No se pudo cargar la configuración.");
      }
    }).finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, []);

  function update<K extends keyof ExportSettings>(key: K, value: ExportSettings[K]) {
    setSettings((current) => current ? { ...current, [key]: value } : current);
    setMessage("");
  }

  function updateRule<K extends keyof ExportSettings["rules"]>(
    key: K,
    value: Partial<ExportSettings["rules"][K]>,
  ) {
    setSettings((current) => current ? { ...current, rules: { ...current.rules, [key]: { ...current.rules[key], ...value } } } : current);
    setMessage("");
  }

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!settings) return;
    setBusy(true); setError(false); setMessage("");
    try {
      const response = await fetch("/api/v1/settings/export-rules", {
        method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify(settings),
      });
      const result = await response.json() as ApiResponse<ExportSettings>;
      if (!response.ok || !result.settings) throw new Error(result.error?.message ?? "No se pudieron guardar las reglas.");
      setSettings(result.settings); setMessage("Reglas de exportación guardadas.");
    } catch (cause) {
      setError(true); setMessage(cause instanceof Error ? cause.message : "No fue posible conectar con la aplicación.");
    } finally { setBusy(false); }
  }

  return (
    <section className="mx-auto flex w-full max-w-4xl flex-col gap-5">
      <header>
        <p className="text-sm font-medium text-muted-foreground">Administración</p>
        <h1 className="mt-1 text-2xl font-semibold tracking-tight">Reglas de exportación</h1>
        <p className="mt-1 text-sm text-muted-foreground">Configura los archivos CSV y XLSX. Cada trabajo conserva las reglas que tenía al solicitarse.</p>
      </header>
      {error && <Alert variant="destructive"><AlertTitle>No se pudo completar la operación</AlertTitle><AlertDescription>{message}</AlertDescription></Alert>}
      {loading ? <p role="status" className="text-sm text-muted-foreground">Cargando reglas de exportación…</p> : !settings ? null : (
        <form className="flex flex-col gap-5" onSubmit={save}>
          <Card>
            <CardHeader><CardTitle>Formato de filas</CardTitle><CardDescription>PDF y JSON mantienen su comportamiento actual.</CardDescription></CardHeader>
            <CardContent className="flex flex-col gap-5">
              <FieldGroup className="grid gap-4 sm:grid-cols-2">
                <Field>
                  <FieldLabel htmlFor="export-layout">Diseño CSV y XLSX</FieldLabel>
                  <NativeSelect id="export-layout" value={settings.layout} disabled={busy} onChange={(event) => update("layout", event.target.value as ExportSettings["layout"])}>
                    <NativeSelectOption value="punches">Una fila por checada</NativeSelectOption>
                    <NativeSelectOption value="daily">Una fila por empleado y día</NativeSelectOption>
                  </NativeSelect>
                </Field>
                <FieldSet>
                  <FieldLegend variant="label">Opciones CSV/XLSX</FieldLegend>
                  <label className="flex items-center gap-2 text-sm"><Checkbox checked={settings.blankRowBetweenEmployees} disabled={busy} onCheckedChange={(checked) => update("blankRowBetweenEmployees", checked === true)} />Separar empleados con una fila vacía</label>
                  <label className="flex items-center gap-2 text-sm"><Checkbox checked={settings.csvBom} disabled={busy} onCheckedChange={(checked) => update("csvBom", checked === true)} />Agregar BOM UTF-8 al CSV</label>
                </FieldSet>
              </FieldGroup>
              <div className="flex flex-wrap gap-2">{formats.map(([format, description]) => <div key={format} className="flex items-start gap-2 rounded-md border p-3"><Badge variant="secondary">{format}</Badge><p className="text-sm text-muted-foreground">{description}</p></div>)}</div>
            </CardContent>
          </Card>

          <Card>
            <CardHeader><CardTitle>Cálculos derivados</CardTitle><CardDescription>Solo se agregan al diseño «Una fila por empleado y día». La primera marca se usa como entrada y la última como salida, sin confirmar el sentido del dispositivo. Las checadas originales se conservan.</CardDescription></CardHeader>
            <CardContent className="flex flex-col gap-5">
              <RuleSection title="Bono por entrada temprana" enabled={settings.rules.earlyBonus.enabled} disabled={busy} onEnabledChange={(enabled) => updateRule("earlyBonus", { enabled })}>
                <TimeField label="Desde (hora)" value={settings.rules.earlyBonus.startMinute} disabled={busy} onChange={(startMinute) => updateRule("earlyBonus", { startMinute })} />
                <TimeField label="Hasta, sin incluir" value={settings.rules.earlyBonus.endMinuteExclusive} endOfDay disabled={busy} onChange={(endMinuteExclusive) => updateRule("earlyBonus", { endMinuteExclusive })} />
                <NumberField label="Horas agregadas" value={settings.rules.earlyBonus.hours} min={0.01} max={24} step="any" disabled={busy} onChange={(hours) => updateRule("earlyBonus", { hours })} />
                <FieldSet className="sm:col-span-2">
                  <FieldLegend variant="label">Excluir departamentos</FieldLegend>
                  {departments.length ? departments.map((department) => (
                    <label key={department.id} className="flex items-center gap-2 text-sm">
                      <Checkbox checked={settings.rules.earlyBonus.excludedDepartmentIds.includes(department.id)} disabled={busy} onCheckedChange={(checked) => {
                        const ids = settings.rules.earlyBonus.excludedDepartmentIds.filter((id) => id !== department.id);
                        if (checked === true) ids.push(department.id);
                        updateRule("earlyBonus", { excludedDepartmentIds: ids });
                      }} />
                      <span>{department.name}</span><code className="text-xs text-muted-foreground">{department.id}</code>
                    </label>
                  )) : <FieldDescription>No hay departamentos disponibles para excluir.</FieldDescription>}
                </FieldSet>
              </RuleSection>
              <RuleSection title="Retardo" enabled={settings.rules.lateness.enabled} disabled={busy} onEnabledChange={(enabled) => updateRule("lateness", { enabled })}>
                <TimeField label="Desde (hora)" value={settings.rules.lateness.startMinuteInclusive} disabled={busy} onChange={(startMinuteInclusive) => updateRule("lateness", { startMinuteInclusive })} />
                <TimeField label="Hasta (hora)" value={settings.rules.lateness.endMinuteInclusive} disabled={busy} onChange={(endMinuteInclusive) => updateRule("lateness", { endMinuteInclusive })} />
                <TimeField label="Horario de referencia" value={settings.rules.lateness.referenceMinute} disabled={busy} onChange={(referenceMinute) => updateRule("lateness", { referenceMinute })} />
              </RuleSection>
              <RuleSection title="Horas extra de salida" enabled={settings.rules.exitOvertime.enabled} disabled={busy} onEnabledChange={(enabled) => updateRule("exitOvertime", { enabled })}>
                <TimeField label="Calcular después de (hora)" value={settings.rules.exitOvertime.afterMinuteExclusive} disabled={busy} onChange={(afterMinuteExclusive) => updateRule("exitOvertime", { afterMinuteExclusive })} />
                <NumberField label="Duración de cada bloque (minutos)" value={settings.rules.exitOvertime.blockMinutes} min={1} max={1440} disabled={busy} onChange={(blockMinutes) => updateRule("exitOvertime", { blockMinutes })} />
              </RuleSection>
            </CardContent>
          </Card>

          <div className="flex flex-wrap items-center gap-3">
            <Button type="submit" disabled={busy}>{busy ? "Guardando…" : "Guardar reglas"}</Button>
            <p role="status" aria-live="polite" className={`text-sm ${error ? "text-destructive" : "text-muted-foreground"}`}>{!error ? message : ""}</p>
          </div>
        </form>
      )}
    </section>
  );
}

function RuleSection({ title, enabled, disabled, onEnabledChange, children }: {
  title: string; enabled: boolean; disabled: boolean; onEnabledChange: (enabled: boolean) => void; children: React.ReactNode;
}) {
  return (
    <FieldSet className="grid gap-4 rounded-md border p-4 sm:grid-cols-2">
      <FieldLegend>{title}</FieldLegend>
      <label className="flex items-center gap-2 text-sm"><Checkbox checked={enabled} disabled={disabled} onCheckedChange={(checked) => onEnabledChange(checked === true)} />Activar este cálculo</label>
      <div className="grid gap-4 sm:grid-cols-2 sm:col-span-2">{children}</div>
    </FieldSet>
  );
}

function NumberField({ label, value, disabled, min = 0, max = 1440, step = "1", onChange }: {
  label: string; value: number; disabled: boolean; min?: number; max?: number; step?: string; onChange: (value: number) => void;
}) {
  const id = useId();
  return <Field><FieldLabel htmlFor={id}>{label}</FieldLabel><Input id={id} type="number" min={min} max={max} step={step} value={value} disabled={disabled} onChange={(event) => onChange(Number(event.target.value))} /></Field>;
}

function TimeField({ label, value, disabled, endOfDay = false, onChange }: {
  label: string; value: number; disabled: boolean; endOfDay?: boolean; onChange: (value: number) => void;
}) {
  const id = useId();
  const [text, setText] = useState(() => minuteOfDayToTime(value));
  useEffect(() => setText(minuteOfDayToTime(value)), [value]);
  const parsed = timeToMinuteOfDay(text, endOfDay);
  return (
    <Field>
      <FieldLabel htmlFor={id}>{label}</FieldLabel>
      <Input
        id={id} type="text" inputMode="numeric" maxLength={5} placeholder="08:00" required
        pattern={endOfDay ? "(?:[01][0-9]|2[0-3]):[0-5][0-9]|24:00" : "(?:[01][0-9]|2[0-3]):[0-5][0-9]"}
        title={endOfDay ? "Usa HH:mm; 24:00 indica el final del día." : "Usa HH:mm en formato de 24 horas."}
        aria-invalid={parsed === null} aria-describedby={`${id}-help`}
        value={text} disabled={disabled}
        onChange={(event) => {
          const next = event.target.value;
          setText(next);
          const nextMinute = timeToMinuteOfDay(next, endOfDay);
          if (nextMinute !== null) onChange(nextMinute);
        }}
      />
      <FieldDescription id={`${id}-help`}>{endOfDay ? "Formato 24 h (HH:mm); 24:00 representa el fin del día." : "Formato de 24 horas (HH:mm)."}</FieldDescription>
    </Field>
  );
}
