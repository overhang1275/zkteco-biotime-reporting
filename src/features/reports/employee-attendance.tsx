"use client";

import { useEffect, useState, type FormEvent } from "react";
import Link from "next/link";
import { ArrowLeft, CalendarDays } from "lucide-react";
import { z } from "zod";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button, buttonVariants } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Field, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";

const responseSchema = z.object({
  employee: z.object({
    id: z.string(), code: z.string(), firstName: z.string().nullable(), lastName: z.string().nullable(),
    departmentId: z.string().nullable(), departmentName: z.string().nullable(), positionName: z.string().nullable(),
  }).strict(),
  punches: z.array(z.object({ at: z.string(), date: z.string(), time: z.string(), terminalAlias: z.string().nullable() }).strict()),
  period: z.object({ from: z.string(), to: z.string(), timezone: z.string() }).strict(),
}).strict();
const errorSchema = z.object({ error: z.object({ message: z.string() }).passthrough() }).passthrough();
type Attendance = z.infer<typeof responseSchema>;

async function readResponse(response: Response): Promise<Attendance> {
  const raw: unknown = await response.json().catch(() => null);
  if (!response.ok) {
    const parsed = errorSchema.safeParse(raw);
    throw new Error(parsed.success ? parsed.data.error.message : "No se pudo consultar al empleado.");
  }
  const parsed = responseSchema.safeParse(raw);
  if (!parsed.success) throw new Error("La aplicación devolvió una respuesta con formato inesperado.");
  return parsed.data;
}

export function EmployeeAttendance({ employeeId, initialFrom, initialTo, reportHref }: { employeeId: string; initialFrom: string; initialTo: string; reportHref: string }) {
  const [from, setFrom] = useState(initialFrom);
  const [to, setTo] = useState(initialTo);
  const [attendance, setAttendance] = useState<Attendance | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  async function consult(fromDate: string, toDate: string, signal?: AbortSignal) {
    setError("");
    if (!fromDate || !toDate || fromDate > toDate) {
      setError("Elige un rango de fechas válido.");
      setLoading(false);
      return;
    }
    setLoading(true);
    try {
      const params = new URLSearchParams({ from: fromDate, to: toDate });
      const result = await readResponse(await fetch(`/api/v1/employees/${encodeURIComponent(employeeId)}/attendance?${params}`, { cache: "no-store", signal }));
      setAttendance(result);
    } catch (caught) {
      if (signal?.aborted) return;
      setError(caught instanceof Error ? caught.message : "No se pudo consultar al empleado.");
      setAttendance(null);
    } finally {
      if (!signal?.aborted) setLoading(false);
    }
  }

  useEffect(() => {
    const controller = new AbortController();
    void consult(initialFrom, initialTo, controller.signal);
    return () => controller.abort();
  }, [employeeId, initialFrom, initialTo]);

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    void consult(from, to);
  }

  return (
    <div className="flex flex-col gap-5">
      <header className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <Link href={reportHref} className={`${buttonVariants({ variant: "ghost", size: "sm" })} mb-2 -ml-2`}>
            <ArrowLeft data-icon="inline-start" aria-hidden="true" /> Volver a reportes
          </Link>
          <h1 className="text-2xl font-semibold tracking-tight">Detalle de asistencia</h1>
          <p className="mt-1 text-sm text-muted-foreground">Consulta individual de registros originales de BioTime.</p>
        </div>
        {attendance && <Badge variant="outline">{attendance.punches.length} checadas</Badge>}
      </header>

      <Card>
        <CardHeader className="pb-3">
          <CardTitle className="text-base">Periodo consultado</CardTitle>
          <CardDescription>Las horas se muestran en la zona horaria de la instalación. No se infiere entrada o salida.</CardDescription>
        </CardHeader>
        <CardContent>
          <form onSubmit={submit}>
            <FieldGroup className="grid gap-4 sm:grid-cols-[1fr_1fr_auto]">
              <Field><FieldLabel htmlFor="employee-from">Desde</FieldLabel><Input id="employee-from" type="date" required value={from} onChange={(event) => setFrom(event.target.value)} /></Field>
              <Field><FieldLabel htmlFor="employee-to">Hasta</FieldLabel><Input id="employee-to" type="date" required value={to} onChange={(event) => setTo(event.target.value)} /></Field>
              <div className="flex items-end"><Button type="submit" disabled={loading}><CalendarDays data-icon="inline-start" aria-hidden="true" />{loading ? "Consultando…" : "Consultar"}</Button></div>
            </FieldGroup>
          </form>
        </CardContent>
      </Card>

      {error && <Alert variant="destructive"><AlertDescription>{error}</AlertDescription></Alert>}
      {loading && <div aria-label="Cargando asistencia" className="flex flex-col gap-2"><Skeleton className="h-10 w-full" /><Skeleton className="h-10 w-full" /></div>}
      {attendance && !loading && (
        <>
          <Card>
            <CardHeader className="pb-3"><CardTitle className="text-base">{[attendance.employee.firstName, attendance.employee.lastName].filter(Boolean).join(" ") || "Nombre no disponible"}</CardTitle></CardHeader>
            <CardContent className="grid gap-3 text-sm sm:grid-cols-2 lg:grid-cols-4">
              <div><span className="text-muted-foreground">Código</span><p className="font-mono font-medium">{attendance.employee.code}</p></div>
              <div><span className="text-muted-foreground">Puesto</span><p>{attendance.employee.positionName ?? "—"}</p></div>
              <div><span className="text-muted-foreground">Departamento</span><p>{attendance.employee.departmentName ?? "—"}</p></div>
              <div><span className="text-muted-foreground">Periodo y zona</span><p>{attendance.period.from} a {attendance.period.to} · {attendance.period.timezone}</p></div>
            </CardContent>
          </Card>
          <section aria-labelledby="punches-title" className="flex flex-col gap-3">
            <h2 id="punches-title" className="text-lg font-semibold">Registros de asistencia</h2>
            <div className="overflow-hidden rounded-lg border bg-background">
              {attendance.punches.length === 0 ? (
                <p className="p-8 text-center text-sm text-muted-foreground">No hay checadas en este periodo.</p>
              ) : (
                <Table>
                  <TableHeader><TableRow className="hover:bg-transparent"><TableHead>Fecha</TableHead><TableHead>Hora</TableHead><TableHead>Dispositivo</TableHead></TableRow></TableHeader>
                  <TableBody>{attendance.punches.map((punch, index) => <TableRow key={`${punch.at}-${index}`}><TableCell>{punch.date}</TableCell><TableCell className="font-mono tabular-nums">{punch.time}</TableCell><TableCell>{punch.terminalAlias ?? "—"}</TableCell></TableRow>)}</TableBody>
                </Table>
              )}
            </div>
          </section>
        </>
      )}
    </div>
  );
}
