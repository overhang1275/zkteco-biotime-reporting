"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { z } from "zod";
import { AlertCircle, ArrowDownToLine, Eye, RotateCcw, Trash2, X } from "lucide-react";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button, buttonVariants } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from "@/components/ui/empty";
import { Progress } from "@/components/ui/progress";
import { Skeleton } from "@/components/ui/skeleton";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";

const jobSchema = z.object({
  id: z.string(), format: z.enum(["pdf", "xlsx", "csv", "json"]),
  state: z.enum(["queued", "running", "completed", "failed", "cancel_requested", "cancelled"]),
  selectedCount: z.number().int(), progress: z.object({ done: z.number().int(), total: z.number().int() }).strict(),
  attempt: z.number().int(), maxAttempts: z.number().int(), errorCode: z.string().nullable(),
  createdAt: z.number(), startedAt: z.number().nullable(), finishedAt: z.number().nullable(),
  expiresAt: z.number(), downloadable: z.boolean(),
}).strict();
const jobsResponseSchema = z.object({ jobs: z.array(jobSchema) }).strict();
const jobResponseSchema = z.object({ job: jobSchema }).strict();
const apiErrorSchema = z.object({ error: z.object({ message: z.string() }).passthrough() }).passthrough();
type Job = z.infer<typeof jobSchema>;

const stateLabels: Record<Job["state"], string> = {
  queued: "En espera", running: "En proceso", completed: "Completado", failed: "Fallido",
  cancel_requested: "Cancelando", cancelled: "Cancelado",
};
const formatLabels: Record<Job["format"], string> = { pdf: "PDF", xlsx: "Excel", csv: "CSV", json: "JSON" };
const errorMessages: Record<string, string> = {
  job_expired: "La consulta venció antes de iniciar el reporte. Realiza una consulta nueva.",
  authorization_revoked: "El acceso del usuario cambió. Inicia sesión de nuevo y consulta la asistencia.",
  source_changed: "La conexión a BioTime cambió. Realiza una consulta nueva.",
  cancelled: "El reporte se canceló.",
  lease_expired: "El proceso se interrumpió. El sistema intentará recuperarlo.",
};

async function readResponse<T>(response: Response, schema: z.ZodType<T>): Promise<T> {
  const raw: unknown = await response.json().catch(() => null);
  if (!response.ok) {
    const parsedError = apiErrorSchema.safeParse(raw);
    throw new Error(parsedError.success ? parsedError.data.error.message : "No se pudo actualizar el centro de trabajos.");
  }
  const parsed = schema.safeParse(raw);
  if (!parsed.success) throw new Error("La aplicación devolvió un trabajo con formato inesperado.");
  return parsed.data;
}

function formatDate(value: number): string {
  return new Intl.DateTimeFormat("es-MX", { dateStyle: "short", timeStyle: "short" }).format(new Date(value));
}

export function JobCenter() {
  const [jobs, setJobs] = useState<Job[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [deletingJobId, setDeletingJobId] = useState<string | null>(null);
  const [previewJob, setPreviewJob] = useState<Job | null>(null);
  const busy = useRef(false);
  const jobListRevision = useRef(0);

  const refresh = useCallback(async () => {
    if (busy.current) return;
    busy.current = true;
    const revision = jobListRevision.current;
    try {
      const data = await readResponse(await fetch("/api/v1/jobs", { cache: "no-store" }), jobsResponseSchema);
      if (revision === jobListRevision.current) {
        setJobs(data.jobs);
        setError("");
      }
    } catch (caught) {
      if (revision === jobListRevision.current) {
        setError(caught instanceof Error ? caught.message : "No se pudieron recuperar los trabajos.");
      }
    } finally {
      setLoading(false);
      busy.current = false;
    }
  }, []);

  useEffect(() => { void refresh(); }, [refresh]);

  useEffect(() => {
    if (!jobs.some(({ state }) => state === "queued" || state === "running" || state === "cancel_requested")) return;
    const timer = window.setInterval(() => void refresh(), 3_000);
    return () => window.clearInterval(timer);
  }, [jobs, refresh]);

  async function updateJob(id: string, action: "cancel" | "retry") {
    setError("");
    try {
      await readResponse(await fetch(`/api/v1/jobs/${encodeURIComponent(id)}/${action}`, { method: "POST" }), jobResponseSchema);
      await refresh();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "No se pudo actualizar el trabajo.");
    }
  }

  async function deleteJob(job: Job) {
    if (!window.confirm(`¿Borrar permanentemente el reporte ${formatLabels[job.format]}? También se eliminará su archivo y no podrás deshacer esta acción.`)) return;
    setError("");
    setDeletingJobId(job.id);
    try {
      await readResponse(await fetch(`/api/v1/jobs/${encodeURIComponent(job.id)}`, { method: "DELETE" }), z.object({ deleted: z.literal(true) }).strict());
      jobListRevision.current += 1;
      setJobs((current) => current.filter(({ id }) => id !== job.id));
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "No se pudo borrar el trabajo.");
    } finally {
      setDeletingJobId(null);
    }
  }

  return (
    <div className="flex flex-col gap-5">
      <header className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">Trabajos</h1>
          <p className="mt-1 text-sm text-muted-foreground">Estado y descargas de los reportes que solicitaste.</p>
        </div>
        <Button variant="outline" onClick={() => void refresh()} disabled={loading}>
          <RotateCcw data-icon="inline-start" aria-hidden="true" /> Actualizar
        </Button>
      </header>

      {error && <Alert variant="destructive"><AlertCircle aria-hidden="true" /><AlertDescription>{error}</AlertDescription></Alert>}

      {loading ? (
        <div className="flex flex-col gap-2" aria-label="Cargando trabajos"><Skeleton className="h-12 w-full" /><Skeleton className="h-12 w-full" /></div>
      ) : jobs.length === 0 ? (
        <Empty className="min-h-56 border">
          <EmptyHeader><EmptyTitle>Aún no hay reportes</EmptyTitle><EmptyDescription>Los reportes que generes aparecerán aquí, incluso si sales de esta pantalla.</EmptyDescription></EmptyHeader>
          <Link className={buttonVariants()} href="/reportes">Generar un reporte</Link>
        </Empty>
      ) : (
        <div className="overflow-hidden rounded-lg border bg-background">
          <Table>
            <TableHeader><TableRow className="hover:bg-transparent"><TableHead>Solicitud</TableHead><TableHead>Formato</TableHead><TableHead>Empleados</TableHead><TableHead>Estado</TableHead><TableHead>Progreso</TableHead><TableHead><span className="sr-only">Acciones</span></TableHead></TableRow></TableHeader>
            <TableBody>
              {jobs.map((job) => {
                const active = job.state === "queued" || job.state === "running";
                const progress = job.progress.total ? Math.round(job.progress.done / job.progress.total * 100) : 0;
                return (
                  <TableRow key={job.id}>
                    <TableCell><span className="block font-medium">{formatDate(job.createdAt)}</span>{job.errorCode && <span className="mt-1 block max-w-60 text-xs text-muted-foreground">{errorMessages[job.errorCode] ?? "El reporte no se pudo generar. Puedes intentar de nuevo."}</span>}</TableCell>
                    <TableCell>{formatLabels[job.format]}</TableCell>
                    <TableCell className="tabular-nums">{job.selectedCount}</TableCell>
                    <TableCell><Badge variant={job.state === "failed" ? "destructive" : job.state === "completed" ? "secondary" : "outline"}>{stateLabels[job.state]}</Badge></TableCell>
                    <TableCell className="min-w-40">
                      {active || job.state === "cancel_requested" ? <div className="flex flex-col gap-1"><Progress value={progress} aria-label={`Progreso del reporte ${progress}%`} /><span className="text-xs text-muted-foreground tabular-nums">{job.progress.done} de {job.progress.total}</span></div> : <span className="text-sm text-muted-foreground">{job.state === "completed" ? `${job.progress.total} de ${job.progress.total}` : "—"}</span>}
                    </TableCell>
                    <TableCell>
                      <div className="flex justify-end gap-1">
                        {job.downloadable && <a className={buttonVariants({ variant: "outline", size: "sm" })} href={`/api/v1/reports/${encodeURIComponent(job.id)}/download`}><ArrowDownToLine data-icon="inline-start" aria-hidden="true" />Descargar {formatLabels[job.format]}</a>}
                        {job.downloadable && job.format === "pdf" && <Button variant="outline" size="sm" aria-label="Previsualizar reporte PDF" onClick={() => setPreviewJob(job)}><Eye data-icon="inline-start" aria-hidden="true" />Previsualizar</Button>}
                        {active && <Button variant="ghost" size="icon-sm" aria-label="Cancelar reporte" onClick={() => void updateJob(job.id, "cancel")}><X aria-hidden="true" /></Button>}
                        {job.state === "failed" && job.attempt < job.maxAttempts && <Button variant="outline" size="sm" onClick={() => void updateJob(job.id, "retry")}><RotateCcw data-icon="inline-start" aria-hidden="true" />Reintentar</Button>}
                        {["completed", "failed", "cancelled"].includes(job.state) && <Button variant="ghost" size="icon-sm" aria-label={`Borrar reporte ${formatLabels[job.format]}`} title={`Borrar reporte ${formatLabels[job.format]}`} disabled={deletingJobId === job.id} onClick={() => void deleteJob(job)}><Trash2 aria-hidden="true" /></Button>}
                      </div>
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        </div>
      )}
      <Dialog open={previewJob !== null} onOpenChange={(open) => { if (!open) setPreviewJob(null); }}>
        <DialogContent className="flex h-[min(92vh,900px)] w-[min(96vw,1400px)] max-w-[none] flex-col gap-3 overflow-hidden p-4 md:max-w-[none] md:p-6">
          <DialogHeader>
            <DialogTitle>Vista previa PDF</DialogTitle>
            <DialogDescription>{previewJob ? `Reporte solicitado el ${formatDate(previewJob.createdAt)}.` : "Vista previa del reporte PDF."}</DialogDescription>
          </DialogHeader>
          {previewJob && <iframe
            key={previewJob.id}
            title="Vista previa del reporte PDF"
            src={`/api/v1/reports/${encodeURIComponent(previewJob.id)}/download?inline=true`}
            className="min-h-0 w-full flex-1 rounded-md border bg-background"
          />}
        </DialogContent>
      </Dialog>
    </div>
  );
}
