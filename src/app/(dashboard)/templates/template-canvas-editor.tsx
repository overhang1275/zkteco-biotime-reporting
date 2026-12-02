"use client";

import { useEffect, useRef, useState, type PointerEvent, type KeyboardEvent } from "react";
import Link from "next/link";
import { Check, Eye, Save } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { Field, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { pdfTemplateSchema, screenPointToPagePoint, type PdfTemplate } from "@/lib/pdf-template";

type BackgroundAsset = { id: string; originalName: string; width: number; height: number; archivedAt: number | null };
type Revision = { version: number; createdAt: number; createdBy: string };
type Props = { templateId: string; initialName: string; initialDepartmentIds: string[]; departments: Array<{ id: string; name: string }>; initialVersion: number; initialDefinition: PdfTemplate; backgrounds: BackgroundAsset[]; revisions: Revision[] };
type DragState = { id: PdfTemplate["elements"][number]["id"]; x: number; y: number };

const previewText: Record<string, string> = {
  employeeCode: "0007",
  employeeName: "María Núñez",
  position: "Técnica de pruebas",
  week: "10",
  startDay: "11",
  endDay: "17",
  month: "Marzo",
  year: "2024",
  signature: "María Núñez",
};

export function TemplateCanvasEditor({ templateId, initialName, initialDepartmentIds, departments, initialVersion, initialDefinition, backgrounds, revisions: initialRevisions }: Props) {
  const [name, setName] = useState(initialName);
  const [departmentIds, setDepartmentIds] = useState(initialDepartmentIds);
  const [definition, setDefinition] = useState(initialDefinition);
  const [version, setVersion] = useState(initialVersion);
  const [selectedId, setSelectedId] = useState<PdfTemplate["elements"][number]["id"]>("employeeName");
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [previewOpen, setPreviewOpen] = useState(false);
  const [revisions, setRevisions] = useState(initialRevisions);
  const saved = useRef(JSON.stringify({ definition: initialDefinition, name: initialName, departmentIds: initialDepartmentIds }));
  const drag = useRef<DragState | null>(null);
  const selected = definition.elements.find(({ id }) => id === selectedId)!;
  const currentState = JSON.stringify({ definition, name, departmentIds });
  const isDirty = currentState !== saved.current;
  const validation = pdfTemplateSchema.safeParse(definition);

  useEffect(() => () => { if (previewUrl) URL.revokeObjectURL(previewUrl); }, [previewUrl]);

  function updateElement(id: string, changes: Partial<PdfTemplate["elements"][number]>) {
    setDefinition((current) => ({
      ...current,
      elements: current.elements.map((element) => element.id === id ? { ...element, ...changes } : element),
    }));
    setPreviewUrl(null);
    setPreviewOpen(false);
    setMessage("");
  }

  function updateBackground(backgroundAssetId: string) {
    setDefinition((current) => ({ ...current, backgroundAssetId: backgroundAssetId || null }));
    setPreviewUrl(null);
    setPreviewOpen(false);
    setMessage("");
  }

  function onPointerDown(event: PointerEvent<SVGGElement>, id: PdfTemplate["elements"][number]["id"]) {
    if (busy) return;
    const element = definition.elements.find((candidate) => candidate.id === id)!;
    const svg = event.currentTarget.ownerSVGElement;
    if (!svg) return;
    const point = screenPointToPagePoint(event, svg.getBoundingClientRect(), definition.page);
    drag.current = { id, x: point.x - element.x, y: point.y - element.y };
    svg.setPointerCapture(event.pointerId);
    setSelectedId(id);
  }

  function onPointerMove(event: PointerEvent<SVGSVGElement>) {
    if (busy || !drag.current) return;
    const point = screenPointToPagePoint(event, event.currentTarget.getBoundingClientRect(), definition.page);
    const currentDrag = drag.current;
    const element = definition.elements.find(({ id }) => id === currentDrag.id)!;
    updateElement(currentDrag.id, {
      x: round(Math.max(0, Math.min(definition.page.width - element.width, point.x - currentDrag.x))),
      y: round(Math.max(0, Math.min(definition.page.height - element.height, point.y - currentDrag.y))),
    });
  }

  function onKeyDown(event: KeyboardEvent<SVGGElement>, id: PdfTemplate["elements"][number]["id"]) {
    if (busy) return;
    const directions = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] } as const;
    const direction = directions[event.key as keyof typeof directions];
    if (!direction) return;
    event.preventDefault();
    const element = definition.elements.find((candidate) => candidate.id === id)!;
    const step = event.shiftKey ? 10 : 1;
    updateElement(id, {
      x: round(Math.max(0, Math.min(definition.page.width - element.width, element.x + direction[0] * step))),
      y: round(Math.max(0, Math.min(definition.page.height - element.height, element.y + direction[1] * step))),
    });
    setSelectedId(id);
  }

  async function save() {
    const parsed = pdfTemplateSchema.safeParse(definition);
    if (!parsed.success) {
      setMessage("Hay campos fuera del papel o valores no válidos. Corrige la plantilla antes de guardar.");
      return;
    }
    setBusy(true);
    setMessage("");
    try {
      const response = await fetch(`/api/v1/templates/${encodeURIComponent(templateId)}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ expectedVersion: version, name, definition: parsed.data, departmentIds }),
      });
      const result = await response.json() as { template?: { version: number; definition: PdfTemplate; name: string; departmentIds: string[] }; revisions?: Revision[]; error?: { message?: string } };
      if (!response.ok || !result.template) {
        setMessage(result.error?.message ?? "No se pudo guardar la plantilla.");
        return;
      }
      setVersion(result.template.version);
      setDefinition(result.template.definition);
      setName(result.template.name);
      setDepartmentIds(result.template.departmentIds);
      if (result.revisions) setRevisions(result.revisions);
      saved.current = JSON.stringify({ definition: result.template.definition, name: result.template.name, departmentIds: result.template.departmentIds });
      setMessage("Plantilla guardada.");
    } catch {
      setMessage("No fue posible conectar con la aplicación. Intenta guardar de nuevo.");
    } finally {
      setBusy(false);
    }
  }

  async function preview() {
    if (!validation.success) {
      setMessage("Corrige la plantilla antes de generar la vista previa.");
      return;
    }
    setBusy(true);
    setMessage("");
    try {
      const response = await fetch(`/api/v1/templates/${encodeURIComponent(templateId)}/preview`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ definition }),
      });
      if (!response.ok) {
        const result = await response.json().catch(() => ({})) as { error?: { message?: string } };
        throw new Error(result.error?.message ?? "No se pudo generar la vista previa PDF.");
      }
      setPreviewUrl(URL.createObjectURL(await response.blob()));
      setPreviewOpen(true);
      setMessage("Vista previa PDF generada con datos sintéticos y el motor final.");
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "No se pudo generar la vista previa PDF.");
    } finally {
      setBusy(false);
    }
  }

  async function restore(revision: Revision) {
    setBusy(true);
    setMessage("");
    try {
      const response = await fetch(`/api/v1/templates/${encodeURIComponent(templateId)}/versions`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ expectedVersion: version, restoreVersion: revision.version }),
      });
      const result = await response.json() as { version?: number; definition?: PdfTemplate; revisions?: Revision[]; error?: { message?: string } };
      if (!response.ok || result.version === undefined || !result.definition || !result.revisions) {
        setMessage(result.error?.message ?? "No se pudo restaurar la revisión.");
        return;
      }
      setVersion(result.version);
      setDefinition(result.definition);
      saved.current = JSON.stringify({ definition: result.definition, name, departmentIds });
      setRevisions(result.revisions);
      setMessage(`La revisión ${revision.version} se restauró como la versión ${result.version}.`);
    } catch {
      setMessage("No fue posible conectar con la aplicación. Intenta restaurar de nuevo.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="mx-auto flex w-full max-w-[1500px] flex-col gap-5">
      <header className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <Link className="text-sm text-muted-foreground underline-offset-4 hover:underline" href="/templates">← Plantillas</Link>
          <p className="mt-4 text-sm font-medium text-muted-foreground">Administración · Plantillas</p>
          <h1 className="mt-1 text-2xl font-semibold tracking-tight">{name}</h1>
          <p className="mt-1 text-sm text-muted-foreground">Arrastra los campos en la hoja o ajusta sus medidas en puntos PDF.</p>
        </div>
        <Button onClick={save} disabled={!isDirty || !validation.success || busy}>
          {busy ? "Guardando…" : <><Save aria-hidden="true" /> Guardar plantilla</>}
        </Button>
        <Button variant="outline" onClick={preview} disabled={!validation.success || busy}>
          <Eye aria-hidden="true" /> Vista previa PDF
        </Button>
      </header>

      <div className="grid min-h-0 gap-4 xl:grid-cols-[minmax(0,1fr)_320px]">
        <Card className="min-w-0">
          <CardHeader className="border-b">
            <CardTitle>Canvas de plantilla</CardTitle>
            <CardDescription>Carta horizontal · 792 × 612 pt · Versión {version || "sin guardar"}</CardDescription>
          </CardHeader>
          <CardContent className="bg-muted/40 p-3 md:p-6">
            <svg
              aria-label="Canvas de la plantilla en papel carta horizontal"
              className="mx-auto block h-auto w-full max-w-[1100px] select-none border border-border bg-white shadow-sm"
              viewBox={`0 0 ${definition.page.width} ${definition.page.height}`}
              onPointerMove={onPointerMove}
              onPointerUp={() => { drag.current = null; }}
              onPointerCancel={() => { drag.current = null; }}
              style={{ touchAction: "none", pointerEvents: busy ? "none" : undefined }}
            >
              <defs>
                <pattern id="template-grid" width="36" height="36" patternUnits="userSpaceOnUse">
                  <path d="M 36 0 L 0 0 0 36" fill="none" stroke="#e5e7eb" strokeWidth="0.6" />
                </pattern>
              </defs>
              <rect width="792" height="612" fill="#fff" />
              {definition.backgroundAssetId && backgrounds.some(({ id }) => id === definition.backgroundAssetId) && (
                <image href={`/api/v1/assets/${definition.backgroundAssetId}/content`} x="0" y="0" width="792" height="612" preserveAspectRatio="none" />
              )}
              <rect width="792" height="612" fill="url(#template-grid)" opacity={definition.backgroundAssetId ? "0.12" : "1"} />
              {definition.elements.map((element) => {
                const active = element.id === selectedId;
                const text = previewText[element.id];
                return (
                  <g
                    key={element.id}
                    role="button"
                    tabIndex={0}
                    aria-label={`${element.label}, X ${element.x}, Y ${element.y} puntos`}
                    aria-pressed={active}
                    onFocus={() => setSelectedId(element.id)}
                    onPointerDown={(event) => onPointerDown(event, element.id)}
                    onKeyDown={(event) => onKeyDown(event, element.id)}
                    className="cursor-move outline-none"
                  >
                    <rect
                      x={element.x}
                      y={element.y}
                      width={element.width}
                      height={element.height}
                      rx="2"
                      fill={element.id === "photo" ? "#f3f4f6" : element.id.startsWith("attendance") ? "#ffffff" : "#fff7d6"}
                      fillOpacity={element.id.startsWith("attendance") ? "0.9" : "0.82"}
                      stroke={active ? "#2563eb" : "#9ca3af"}
                      strokeDasharray={element.id.startsWith("attendance") || element.id === "photo" ? "4 3" : undefined}
                      strokeWidth={active ? "2" : "1"}
                    />
                    {element.id.startsWith("attendance") ? (
                      <TablePreview element={element} />
                    ) : element.id === "photo" ? (
                      <text x={element.x + element.width / 2} y={element.y + element.height / 2} textAnchor="middle" dominantBaseline="middle" fill="#6b7280" fontSize={element.fontSize}>
                        Fotografía
                      </text>
                    ) : (
                      <text
                        x={textAnchorX(element)}
                        y={element.y + element.fontSize + 2}
                        textAnchor={element.align === "left" ? "start" : element.align === "right" ? "end" : "middle"}
                        fill={element.color}
                        fontSize={element.fontSize}
                        fontFamily={element.fontFamily}
                      >
                        {text}
                      </text>
                    )}
                  </g>
                );
              })}
            </svg>
            <p className="mt-3 text-center text-xs text-muted-foreground">Datos ficticios de vista previa; arrastrar campos no modifica el archivo original.</p>
          </CardContent>
        </Card>

        <aside className="flex min-w-0 flex-col gap-4">
          <Card>
            <CardHeader><CardTitle>Datos de plantilla</CardTitle><CardDescription>Nombre y departamentos para los que está disponible.</CardDescription></CardHeader>
            <CardContent className="flex flex-col gap-3">
              <Field><FieldLabel htmlFor="template-name">Nombre</FieldLabel><Input id="template-name" maxLength={120} value={name} disabled={busy} onChange={(event) => setName(event.target.value)} /></Field>
              <fieldset className="flex flex-col gap-2">
                <legend className="text-sm font-medium">Departamentos</legend>
                <p className="text-xs text-muted-foreground">Sin selección, la plantilla está disponible para todos.</p>
                {departments.map((department) => (
                  <label key={department.id} className="flex items-center gap-2 text-sm">
                    <Checkbox checked={departmentIds.includes(department.id)} disabled={busy} onCheckedChange={(checked) => setDepartmentIds((current) => checked === true ? [...new Set([...current, department.id])] : current.filter((id) => id !== department.id))} />
                    {department.name}
                  </label>
                ))}
                {departments.length === 0 && <p className="text-sm text-muted-foreground">No hay departamentos sincronizados. Configura BioTime primero.</p>}
              </fieldset>
            </CardContent>
          </Card>
          <Card>
            <CardHeader>
              <CardTitle>Fondo de la hoja</CardTitle>
              <CardDescription>Se aplica a la página completa y se guarda con la revisión.</CardDescription>
            </CardHeader>
            <CardContent>
              <Field>
                <FieldLabel htmlFor="template-background">Recurso gráfico</FieldLabel>
                <NativeSelect id="template-background" disabled={busy} value={definition.backgroundAssetId ?? ""} onChange={(event) => updateBackground(event.target.value)} className="w-full">
                  <NativeSelectOption value="">Sin fondo</NativeSelectOption>
                  {backgrounds.map((background) => <NativeSelectOption key={background.id} value={background.id} disabled={background.archivedAt !== null && definition.backgroundAssetId !== background.id}>{background.originalName}{background.archivedAt !== null ? " · Archivado" : ""}</NativeSelectOption>)}
                </NativeSelect>
              </Field>
              {backgrounds.length === 0 && <Link className="mt-3 inline-block text-sm underline underline-offset-4" href="/assets">Subir un fondo</Link>}
            </CardContent>
          </Card>
          <Card>
            <CardHeader>
              <CardTitle>Elementos</CardTitle>
              <CardDescription>Selecciona un campo o una región de la tabla.</CardDescription>
            </CardHeader>
            <CardContent className="flex max-h-64 flex-col gap-1 overflow-y-auto">
              {definition.elements.map((element) => (
                <button
                  key={element.id}
                  type="button"
                  disabled={busy}
                  aria-pressed={element.id === selectedId}
                  onClick={() => setSelectedId(element.id)}
                  className={`rounded-md px-2.5 py-2 text-left text-sm focus-visible:outline-2 focus-visible:outline-ring ${element.id === selectedId ? "bg-accent font-medium" : "hover:bg-muted"}`}
                >
                  {element.label}
                </button>
              ))}
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle>{selected.label}</CardTitle>
              <CardDescription>Posición y apariencia en puntos PDF.</CardDescription>
            </CardHeader>
            <CardContent className="grid grid-cols-2 gap-3">
              <NumberField label="X" value={selected.x} disabled={busy} onChange={(x) => updateElement(selected.id, { x })} />
              <NumberField label="Y" value={selected.y} disabled={busy} onChange={(y) => updateElement(selected.id, { y })} />
              <NumberField label="Ancho" value={selected.width} disabled={busy} onChange={(width) => updateElement(selected.id, { width })} />
              <NumberField label="Alto" value={selected.height} disabled={busy} onChange={(height) => updateElement(selected.id, { height })} />
              {selected.id !== "photo" && <NumberField label="Tamaño" value={selected.fontSize} disabled={busy} onChange={(fontSize) => updateElement(selected.id, { fontSize })} />}
              {selected.id !== "photo" && (
                <Field>
                  <FieldLabel htmlFor="field-font">Tipografía</FieldLabel>
                  <NativeSelect id="field-font" disabled={busy} value={selected.fontFamily} onChange={(event) => updateElement(selected.id, { fontFamily: event.target.value as "helvetica" | "times" | "courier" })}>
                    <NativeSelectOption value="helvetica">Helvetica</NativeSelectOption>
                    <NativeSelectOption value="times">Times</NativeSelectOption>
                    <NativeSelectOption value="courier">Courier</NativeSelectOption>
                  </NativeSelect>
                </Field>
              )}
              {!selected.id.startsWith("attendance") && selected.id !== "photo" && (
                <Field>
                  <FieldLabel htmlFor="field-align">Alineación</FieldLabel>
                  <NativeSelect id="field-align" disabled={busy} value={selected.align} onChange={(event) => updateElement(selected.id, { align: event.target.value as "left" | "center" | "right" })}>
                    <NativeSelectOption value="left">Izquierda</NativeSelectOption>
                    <NativeSelectOption value="center">Centro</NativeSelectOption>
                    <NativeSelectOption value="right">Derecha</NativeSelectOption>
                  </NativeSelect>
                </Field>
              )}
              {!selected.id.startsWith("attendance") && selected.id !== "photo" && (
                <Field>
                  <FieldLabel htmlFor="field-color">Color</FieldLabel>
                  <Input id="field-color" aria-label="Color del texto" type="color" className="h-8 p-1" disabled={busy} value={selected.color} onChange={(event) => updateElement(selected.id, { color: event.target.value })} />
                </Field>
              )}
            </CardContent>
          </Card>
          <Card>
            <CardHeader>
              <CardTitle>Historial de revisiones</CardTitle>
              <CardDescription>Restaurar crea una revisión nueva y conserva el historial existente.</CardDescription>
            </CardHeader>
            <CardContent className="flex flex-col gap-2">
              {revisions.length === 0 ? <p className="text-sm text-muted-foreground">Guarda la plantilla para iniciar el historial.</p> : revisions.map((revision) => (
                <div key={revision.version} className="flex flex-wrap items-center justify-between gap-2 border-b pb-2 last:border-0">
                  <div className="text-sm">
                    <p className="font-medium">Versión {revision.version}{revision.version === version ? " · actual" : ""}</p>
                    <p className="text-xs text-muted-foreground">{revision.createdBy} · {new Intl.DateTimeFormat("es-MX", { dateStyle: "medium", timeStyle: "short" }).format(revision.createdAt)}</p>
                  </div>
                  {revision.version !== version && <Button type="button" size="sm" variant="outline" disabled={busy || isDirty} onClick={() => void restore(revision)}>Restaurar revisión {revision.version}</Button>}
                </div>
              ))}
            </CardContent>
          </Card>
          <div aria-live="polite" className="min-h-6 text-sm text-muted-foreground">
            {message && <span className="inline-flex items-center gap-1.5">{message === "Plantilla guardada." && <Check aria-hidden="true" className="size-4" />}{message}</span>}
            {!message && isDirty && !validation.success && <span>Hay valores fuera de los límites del papel.</span>}
          </div>
        </aside>
      </div>

      <Dialog open={previewOpen && previewUrl !== null} onOpenChange={setPreviewOpen}>
        <DialogContent className="flex h-[min(92vh,900px)] w-[min(96vw,1400px)] max-w-[none] flex-col gap-3 overflow-hidden p-4 md:max-w-[none] md:p-6">
          <DialogHeader>
            <DialogTitle>Vista previa PDF</DialogTitle>
            <DialogDescription>Incluye los cambios actuales del canvas y datos de ejemplo. Para conservarlos, guarda la plantilla.</DialogDescription>
          </DialogHeader>
          {previewUrl && <iframe title="Vista previa PDF de la plantilla" src={previewUrl} className="min-h-0 w-full flex-1 rounded-md border bg-background" />}
        </DialogContent>
      </Dialog>
    </section>
  );
}

function NumberField({ label, value, disabled, onChange }: { label: string; value: number; disabled: boolean; onChange: (value: number) => void }) {
  return (
    <Field>
      <FieldLabel htmlFor={`field-${label.toLowerCase()}`}>{label}</FieldLabel>
      <Input id={`field-${label.toLowerCase()}`} type="number" min="0" step="0.1" value={value} disabled={disabled} onChange={(event) => onChange(Number(event.target.value))} />
    </Field>
  );
}

function TablePreview({ element }: { element: PdfTemplate["elements"][number] }) {
  const headings = ["Fecha", "Hora", "Dispositivo"];
  return (
    <g aria-hidden="true" pointerEvents="none">
      <rect x={element.x + 4} y={element.y + 5} width={element.width - 8} height={element.fontSize + 6} fill="#1f2937" />
      {headings.map((heading, index) => (
        <text key={heading} x={element.x + 8 + index * (element.width / 3)} y={element.y + element.fontSize + 6} fill="#fff" fontSize={element.fontSize - 2}>{heading}</text>
      ))}
      {[0, 1, 2, 3].map((row) => (
        <g key={row}>
          <rect x={element.x + 4} y={element.y + element.fontSize + 12 + row * (element.fontSize + 6)} width={element.width - 8} height={element.fontSize + 5} fill={row % 2 === 0 ? "#f3f4f6" : "#fff"} />
          <text x={element.x + 8} y={element.y + 2 * element.fontSize + 9 + row * (element.fontSize + 6)} fill="#6b7280" fontSize={element.fontSize - 2}>10/03/2024</text>
          <text x={element.x + element.width * 0.42} y={element.y + 2 * element.fontSize + 9 + row * (element.fontSize + 6)} fill="#6b7280" fontSize={element.fontSize - 2}>08:00</text>
          <text x={element.x + element.width * 0.65} y={element.y + 2 * element.fontSize + 9 + row * (element.fontSize + 6)} fill="#6b7280" fontSize={element.fontSize - 2}>Reloj 1</text>
        </g>
      ))}
    </g>
  );
}

function textAnchorX(element: PdfTemplate["elements"][number]): number {
  if (element.align === "center") return element.x + element.width / 2;
  if (element.align === "right") return element.x + element.width;
  return element.x;
}

function round(value: number): number {
  return Math.round(value * 10) / 10;
}
