"use client";

import { useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import Link from "next/link";
import { z } from "zod";
import { ArrowRight, CalendarDays, Check, ChevronLeft, ChevronRight, FileSpreadsheet, FileText, Search } from "lucide-react";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button, buttonVariants } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from "@/components/ui/empty";
import { Field, FieldDescription, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { Skeleton } from "@/components/ui/skeleton";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { getReportPeriod, localCivilDate, type ReportPreset } from "./periods";

const departmentSchema = z.object({ id: z.string(), name: z.string(), visible: z.boolean(), sortOrder: z.number() }).strict();
const departmentsResponseSchema = z.object({ items: z.array(departmentSchema) }).passthrough();
const templateSchema = z.object({ id: z.string(), name: z.string(), isDefault: z.boolean(), active: z.boolean() }).passthrough();
const templatesResponseSchema = z.object({ items: z.array(templateSchema) }).strict();
const employeeSchema = z.object({
  id: z.string(), code: z.string(), firstName: z.string().nullable(), lastName: z.string().nullable(),
  departmentId: z.string().nullable(), departmentName: z.string().nullable(), positionName: z.string().nullable(),
  punches: z.array(z.object({ at: z.string(), date: z.string(), time: z.string(), terminalAlias: z.string().nullable() }).strict()),
}).strict();
const pageSchema = z.object({ snapshotId: z.string().optional(), period: z.object({ from: z.string(), to: z.string(), timezone: z.string() }).strict(), employeeCount: z.number(), eventCount: z.number(), expiresAt: z.number().optional(), items: z.array(employeeSchema), nextCursor: z.string().nullable() }).strict();
const attendanceSchema = z.object({ period: z.object({ from: z.string(), to: z.string(), timezone: z.string() }).strict(), items: z.array(employeeSchema), employeeCount: z.number(), eventCount: z.number() }).strict();
const jobResponseSchema = z.object({ job: z.object({ id: z.string() }).passthrough() }).strict();
const errorSchema = z.object({ error: z.object({ message: z.string() }).passthrough() }).passthrough();

type Department = z.infer<typeof departmentSchema>;
type Employee = z.infer<typeof employeeSchema>;
type AttendanceResult = { snapshotId: string | null; from: string; to: string; timezone: string; eventCount: number; employees: Employee[] };
type Format = "pdf" | "xlsx" | "csv" | "json";
const PAGE_SIZE = 25;

const presetLabels: Record<ReportPreset, string> = {
  "current-week": "Semana actual",
  "previous-week": "Semana anterior",
  "current-fortnight": "Quincena actual",
  "previous-fortnight": "Quincena anterior",
  "current-month": "Mes actual",
  "previous-month": "Mes anterior",
};

async function loadSnapshot(snapshotId: string, initialPage?: z.infer<typeof pageSchema>): Promise<AttendanceResult> {
  const employees: Employee[] = [];
  let page = initialPage;
  let firstPage: z.infer<typeof pageSchema> | undefined;
  let cursor: string | null = null;
  do {
    if (!page) {
      const params = new URLSearchParams({ limit: "100" });
      if (cursor) params.set("cursor", cursor);
      page = await readResponse(await fetch(`/api/v1/attendance/queries/${encodeURIComponent(snapshotId)}?${params}`, { cache: "no-store" }), pageSchema);
    }
    firstPage ??= page;
    employees.push(...page.items);
    cursor = page.nextCursor;
    page = undefined;
  } while (cursor);
  if (!firstPage) throw new Error("No se pudo recuperar el periodo de la consulta.");
  return { snapshotId, from: firstPage.period.from, to: firstPage.period.to, timezone: firstPage.period.timezone, eventCount: firstPage.eventCount, employees };
}

async function readResponse<T>(response: Response, schema: z.ZodType<T>): Promise<T> {
  const raw: unknown = await response.json().catch(() => null);
  if (!response.ok) {
    const parsedError = errorSchema.safeParse(raw);
    throw new Error(parsedError.success ? parsedError.data.error.message : "No se pudo completar la solicitud.");
  }
  const parsed = schema.safeParse(raw);
  if (!parsed.success) throw new Error("La aplicación devolvió una respuesta con formato inesperado.");
  return parsed.data;
}

function displayName(employee: Employee): string {
  return [employee.firstName, employee.lastName].filter(Boolean).join(" ") || "Nombre no disponible";
}

export function ReportBuilder({ canCreate, initialSnapshotId, initialDepartmentId, initialFrom, initialTo }: {
  canCreate: boolean;
  initialSnapshotId?: string;
  initialDepartmentId?: string;
  initialFrom?: string;
  initialTo?: string;
}) {
  const router = useRouter();
  const routeParams = useSearchParams();
  const snapshotId = routeParams.get("snapshot") ?? initialSnapshotId;
  const restoredSnapshotId = useRef<string | null>(null);
  const [departments, setDepartments] = useState<Department[]>([]);
  const [departmentsLoading, setDepartmentsLoading] = useState(true);
  const [departmentError, setDepartmentError] = useState("");
  const [departmentId, setDepartmentId] = useState(() => routeParams.get("department") ?? initialDepartmentId ?? "");
  const [from, setFrom] = useState(() => routeParams.get("from") ?? initialFrom ?? getReportPeriod("current-week", localCivilDate()).from);
  const [to, setTo] = useState(() => routeParams.get("to") ?? initialTo ?? getReportPeriod("current-week", localCivilDate()).to);
  const [preset, setPreset] = useState<ReportPreset | "custom">("current-week");
  const [result, setResult] = useState<AttendanceResult | null>(null);
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(0);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(() => new Set());
  const [format, setFormat] = useState<Format>("pdf");
  const [templates, setTemplates] = useState<Array<z.infer<typeof templateSchema>>>([]);
  const [templateId, setTemplateId] = useState("");
  const [loading, setLoading] = useState(false);
  const [generating, setGenerating] = useState(false);
  const [error, setError] = useState("");

  async function loadDepartments(signal?: AbortSignal) {
    setDepartmentsLoading(true);
    setDepartmentError("");
    try {
      const response = await fetch("/api/v1/departments", { cache: "no-store", signal });
      const data = await readResponse(response, departmentsResponseSchema);
      setDepartments(data.items.filter(({ visible }) => visible));
    } catch (caught) {
      if (signal?.aborted) return;
      setDepartmentError(caught instanceof Error ? caught.message : "No se pudieron cargar los departamentos.");
    } finally {
      if (!signal?.aborted) setDepartmentsLoading(false);
    }
  }

  useEffect(() => {
    const controller = new AbortController();
    void loadDepartments(controller.signal);
    if (canCreate) {
      void fetch("/api/v1/templates", { cache: "no-store", signal: controller.signal })
        .then((response) => readResponse(response, templatesResponseSchema))
        .then(({ items }) => {
          setTemplates(items);
          setTemplateId((current) => current || items.find(({ isDefault }) => isDefault)?.id || items[0]?.id || "");
        })
        .catch((caught: unknown) => {
          if (!controller.signal.aborted) setError(caught instanceof Error ? caught.message : "No se pudieron cargar las plantillas PDF.");
        });
    }
    if (canCreate && snapshotId && restoredSnapshotId.current !== snapshotId) {
      restoredSnapshotId.current = snapshotId;
      setLoading(true);
      void loadSnapshot(snapshotId)
        .then((snapshot) => setResult(snapshot))
        .catch((caught: unknown) => setError(caught instanceof Error ? caught.message : "No se pudo recuperar la consulta anterior."))
        .finally(() => setLoading(false));
    }
    return () => controller.abort();
  }, [canCreate, snapshotId]);

  const filteredEmployees = useMemo(() => {
    if (!result) return [];
    const term = search.trim().toLocaleLowerCase("es-MX");
    return term
      ? result.employees.filter((employee) => `${employee.code} ${displayName(employee)} ${employee.positionName ?? ""}`.toLocaleLowerCase("es-MX").includes(term))
      : result.employees;
  }, [result, search]);
  const pageCount = Math.max(1, Math.ceil(filteredEmployees.length / PAGE_SIZE));
  const visibleEmployees = filteredEmployees.slice(page * PAGE_SIZE, (page + 1) * PAGE_SIZE);
  const allSelected = Boolean(result?.employees.length && result.employees.length <= 100 && selectedIds.size === result.employees.length);

  async function consult(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError("");
    if (!departmentId || !from || !to || from > to) {
      setError("Elige un departamento y un rango de fechas válido.");
      return;
    }
    setLoading(true);
    try {
      let currentResult: AttendanceResult;
      if (canCreate) {
        const created = await readResponse(await fetch("/api/v1/attendance/queries", {
          method: "POST", headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ departmentId, from, to }),
        }), pageSchema);
        if (!created.snapshotId) throw new Error("No se pudo guardar la consulta para generar reportes.");
        currentResult = await loadSnapshot(created.snapshotId, created);
      } else {
        const params = new URLSearchParams({ departmentId, from, to });
        const attendance = await readResponse(await fetch(`/api/v1/attendance?${params}`, { cache: "no-store" }), attendanceSchema);
        currentResult = { snapshotId: null, from: attendance.period.from, to: attendance.period.to, timezone: attendance.period.timezone, eventCount: attendance.eventCount, employees: attendance.items };
      }
      setResult(currentResult);
      setSelectedIds(new Set());
      setSearch("");
      setPage(0);
      if (currentResult.snapshotId) {
        restoredSnapshotId.current = currentResult.snapshotId;
        const params = new URLSearchParams({ snapshot: currentResult.snapshotId, department: departmentId, from: currentResult.from, to: currentResult.to });
        window.history.replaceState(null, "", `/reportes?${params}`);
      }
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "No se pudo consultar la asistencia.");
    } finally {
      setLoading(false);
    }
  }

  function toggleEmployee(id: string, checked: boolean) {
    if (checked && !selectedIds.has(id) && selectedIds.size >= 100) {
      setError("Cada reporte admite hasta 100 empleados.");
      return;
    }
    setSelectedIds((previous) => {
      const next = new Set(previous);
      if (checked) next.add(id);
      else next.delete(id);
      return next;
    });
    setError("");
  }

  function toggleAll(checked: boolean) {
    if (!result || result.employees.length > 100) return;
    setSelectedIds(checked ? new Set(result.employees.map(({ id }) => id)) : new Set());
    setError("");
  }

  async function generate() {
    if (!canCreate || !result?.snapshotId || selectedIds.size === 0) return;
    setGenerating(true);
    setError("");
    try {
      const response = await readResponse(await fetch("/api/v1/reports", {
        method: "POST", headers: { "Content-Type": "application/json", "Idempotency-Key": crypto.randomUUID() },
        body: JSON.stringify({ snapshotId: result.snapshotId, employeeIds: [...selectedIds], format, ...(format === "pdf" && templateId ? { templateId } : {}) }),
      }), jobResponseSchema);
      router.push(`/trabajos?job=${encodeURIComponent(response.job.id)}`);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "No se pudo iniciar el reporte.");
    } finally {
      setGenerating(false);
    }
  }

  function applyPreset(preset: ReportPreset) {
    const range = getReportPeriod(preset, localCivilDate());
    setPreset(preset);
    setFrom(range.from);
    setTo(range.to);
  }

  return (
    <div className="flex flex-col gap-5">
      <header className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">Generar reportes</h1>
          <p className="mt-1 text-sm text-muted-foreground">Consulta BioTime y prepara papeletas para un periodo.</p>
        </div>
        {result && <Badge variant="outline">{result.employees.length} empleados · {result.eventCount} checadas</Badge>}
      </header>

      <Card>
        <CardHeader className="pb-3">
          <CardTitle className="text-base">Consulta de asistencia</CardTitle>
          <CardDescription>Los cambios en estos filtros se aplican al pulsar Consultar.</CardDescription>
        </CardHeader>
        <CardContent>
          <form onSubmit={consult}>
            <FieldGroup className="grid gap-4 md:grid-cols-2 xl:grid-cols-[minmax(220px,1.2fr)_minmax(190px,1fr)_minmax(190px,1fr)_minmax(190px,1fr)_auto]">
              <Field>
                <FieldLabel htmlFor="report-department">Departamento</FieldLabel>
                <NativeSelect id="report-department" className="w-full" value={departmentId} disabled={departmentsLoading || Boolean(departmentError)} onChange={(event) => setDepartmentId(event.target.value)}>
                  <NativeSelectOption value="">Selecciona un departamento</NativeSelectOption>
                  {departments.map((department) => <NativeSelectOption key={department.id} value={department.id}>{department.name}</NativeSelectOption>)}
                </NativeSelect>
              </Field>
              <Field>
                <FieldLabel htmlFor="report-preset">Periodo rápido</FieldLabel>
                <NativeSelect id="report-preset" className="w-full" value={preset} onChange={(event) => event.target.value !== "custom" && applyPreset(event.target.value as ReportPreset)}>
                  {Object.entries(presetLabels).map(([value, label]) => <NativeSelectOption key={value} value={value}>{label}</NativeSelectOption>)}
                  <NativeSelectOption value="custom">Rango personalizado</NativeSelectOption>
                </NativeSelect>
              </Field>
              <Field>
                <FieldLabel htmlFor="report-from">Desde</FieldLabel>
                <Input id="report-from" type="date" required value={from} onChange={(event) => { setFrom(event.target.value); setPreset("custom"); }} />
              </Field>
              <Field>
                <FieldLabel htmlFor="report-to">Hasta</FieldLabel>
                <Input id="report-to" type="date" required value={to} onChange={(event) => { setTo(event.target.value); setPreset("custom"); }} />
              </Field>
              <div className="flex items-end">
                <Button className="w-full" type="submit" disabled={loading || departmentsLoading || !departmentId}>
                  <CalendarDays data-icon="inline-start" aria-hidden="true" />
                  {loading ? "Consultando…" : "Consultar"}
                </Button>
              </div>
            </FieldGroup>
          </form>
          {departmentError && <Alert variant="destructive" className="mt-4"><AlertDescription>{departmentError} <button className="ml-1 underline underline-offset-4" type="button" onClick={() => void loadDepartments()}>Volver a intentar</button></AlertDescription></Alert>}
        </CardContent>
      </Card>

      {error && <Alert variant="destructive"><AlertDescription>{error}</AlertDescription></Alert>}

      {!result && !loading && (
        <Empty className="min-h-56 border">
          <EmptyHeader>
            <EmptyTitle>Elige un departamento y un periodo</EmptyTitle>
            <EmptyDescription>La tabla mostrará a cada empleado aunque no tenga checadas en esas fechas.</EmptyDescription>
          </EmptyHeader>
        </Empty>
      )}

      {loading && !result && (
        <div className="flex flex-col gap-2" aria-label="Cargando resultados">
          <Skeleton className="h-10 w-full" />
          <Skeleton className="h-10 w-full" />
          <Skeleton className="h-10 w-full" />
        </div>
      )}

      {result && (
        <section aria-labelledby="results-title" className="flex flex-col gap-3">
          <div className="flex flex-wrap items-end justify-between gap-3">
            <div>
              <h2 id="results-title" className="text-lg font-semibold">Resultado consultado</h2>
              <p className="text-sm text-muted-foreground">{result.from} a {result.to} · {result.timezone}</p>
            </div>
            <div className="flex min-w-64 flex-1 justify-end gap-2 sm:flex-none">
              <div className="relative w-full sm:w-64">
                <Search className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
                <Input className="pl-8" aria-label="Buscar empleado en el resultado" placeholder="Código, nombre o puesto" value={search} onChange={(event) => { setSearch(event.target.value); setPage(0); }} />
              </div>
            </div>
          </div>

          <div className="min-w-0 w-full overflow-x-auto rounded-lg border bg-background">
            {result.employees.length === 0 ? (
              <Empty className="min-h-48 border-0">
                <EmptyHeader><EmptyTitle>Sin empleados para este filtro</EmptyTitle><EmptyDescription>Prueba con otro departamento o periodo.</EmptyDescription></EmptyHeader>
              </Empty>
            ) : filteredEmployees.length === 0 ? (
              <Empty className="min-h-48 border-0">
                <EmptyHeader><EmptyTitle>No hay coincidencias</EmptyTitle><EmptyDescription>Cambia el texto de búsqueda para ver otros empleados del resultado.</EmptyDescription></EmptyHeader>
              </Empty>
            ) : (
              <Table>
                <TableHeader>
                  <TableRow className="hover:bg-transparent">
                    <TableHead className="w-10">
                      <Checkbox aria-label="Seleccionar todos los empleados" checked={allSelected} disabled={!canCreate || result.employees.length > 100} onCheckedChange={(checked) => toggleAll(checked === true)} />
                    </TableHead>
                    <TableHead>Código</TableHead>
                    <TableHead>Empleado</TableHead>
                    <TableHead>Puesto</TableHead>
                    <TableHead>Departamento</TableHead>
                    <TableHead className="text-right">Checadas</TableHead>
                    <TableHead><span className="sr-only">Acciones</span></TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {visibleEmployees.map((employee) => (
                    <TableRow key={employee.id}>
                      <TableCell>
                        <Checkbox aria-label={`Seleccionar a ${displayName(employee)}`} checked={selectedIds.has(employee.id)} disabled={!canCreate} onCheckedChange={(checked) => toggleEmployee(employee.id, checked === true)} />
                      </TableCell>
                      <TableCell className="font-mono tabular-nums">{employee.code}</TableCell>
                      <TableCell className="font-medium">{displayName(employee)}</TableCell>
                      <TableCell>{employee.positionName ?? "—"}</TableCell>
                      <TableCell>{employee.departmentName ?? "—"}</TableCell>
                      <TableCell className="text-right tabular-nums">{employee.punches.length}</TableCell>
                      <TableCell>
                        <Link className={buttonVariants({ variant: "ghost", size: "sm" })} href={`/empleados/${encodeURIComponent(employee.id)}?${new URLSearchParams({ snapshot: result.snapshotId ?? "", department: departmentId, from: result.from, to: result.to })}`}>
                          Consultar <ArrowRight data-icon="inline-end" aria-hidden="true" />
                        </Link>
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            )}
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3 text-sm">
            <div className="flex items-center gap-2 text-muted-foreground">
              <span>{selectedIds.size} seleccionados de {result.employees.length}</span>
              {canCreate && result.employees.length > 100 && <span>· selecciona hasta 100</span>}
            </div>
            <nav className="flex items-center gap-2" aria-label="Paginación de empleados">
              <span className="tabular-nums">Página {Math.min(page + 1, pageCount)} de {pageCount}</span>
              <Button variant="outline" size="icon-sm" aria-label="Página anterior" disabled={page === 0} onClick={() => setPage((current) => Math.max(0, current - 1))}><ChevronLeft aria-hidden="true" /></Button>
              <Button variant="outline" size="icon-sm" aria-label="Página siguiente" disabled={page + 1 >= pageCount} onClick={() => setPage((current) => Math.min(pageCount - 1, current + 1))}><ChevronRight aria-hidden="true" /></Button>
            </nav>
          </div>

          {canCreate && result.snapshotId && (
            <Card>
              <CardContent className="flex flex-wrap items-end justify-between gap-4 pt-5">
                <div className="flex flex-wrap items-end gap-4">
                  <Field>
                    <FieldLabel htmlFor="report-format">Formato</FieldLabel>
                    <NativeSelect id="report-format" className="w-48" value={format} onChange={(event) => setFormat(event.target.value as Format)}>
                      <NativeSelectOption value="pdf">PDF</NativeSelectOption>
                      <NativeSelectOption value="xlsx">Excel (XLSX)</NativeSelectOption>
                      <NativeSelectOption value="csv">CSV</NativeSelectOption>
                      <NativeSelectOption value="json">JSON</NativeSelectOption>
                    </NativeSelect>
                    <FieldDescription>{format === "pdf" ? `Se aplicará ${templates.find(({ id }) => id === templateId)?.name ?? "la plantilla predeterminada"}.` : "Incluye todas las checadas del resultado consultado."}</FieldDescription>
                  </Field>
                  {format === "pdf" && <Field>
                    <FieldLabel htmlFor="report-template">Plantilla PDF</FieldLabel>
                    <NativeSelect id="report-template" className="w-56" value={templateId} disabled={templates.length === 0} onChange={(event) => setTemplateId(event.target.value)}>
                      {templates.map((template) => <NativeSelectOption key={template.id} value={template.id}>{template.name}{template.isDefault ? " · Predeterminada" : ""}</NativeSelectOption>)}
                    </NativeSelect>
                    <FieldDescription>La plantilla queda fijada al iniciar el trabajo.</FieldDescription>
                  </Field>}
                </div>
                <Button onClick={generate} disabled={generating || selectedIds.size === 0}>
                  {format === "xlsx" ? <FileSpreadsheet data-icon="inline-start" aria-hidden="true" /> : <FileText data-icon="inline-start" aria-hidden="true" />}
                  {generating ? "Preparando…" : `Generar ${format.toUpperCase()} · ${selectedIds.size}`}
                  {generating ? null : <Check data-icon="inline-end" aria-hidden="true" />}
                </Button>
              </CardContent>
            </Card>
          )}
        </section>
      )}
    </div>
  );
}
