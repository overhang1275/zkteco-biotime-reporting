"use client";

import { useRef, useState, type FormEvent } from "react";
import Image from "next/image";
import Link from "next/link";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Field, FieldDescription, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";

type AssetKind = "background" | "photo";
type Asset = {
  id: string;
  kind: AssetKind;
  employeeCode: string | null;
  originalName: string;
  mimeType: string;
  sizeBytes: number;
  width: number;
  height: number;
  createdAt: number;
  archivedAt: number | null;
  references: Array<"template" | "employee" | "report">;
};
type UploadResult = { fileName: string; employeeCode: string | null; success: boolean; error?: string; asset?: Asset };

export function AssetManager({ initialAssets }: { initialAssets: Asset[] }) {
  const [assets, setAssets] = useState(initialAssets);
  const [kind, setKind] = useState<AssetKind>("background");
  const [employeeCode, setEmployeeCode] = useState("");
  const [files, setFiles] = useState<File[]>([]);
  const [uploadResults, setUploadResults] = useState<UploadResult[]>([]);
  const [replacing, setReplacing] = useState<Asset | null>(null);
  const [pendingDelete, setPendingDelete] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const fileInput = useRef<HTMLInputElement>(null);

  async function refreshAssets() {
    const response = await fetch("/api/v1/assets", { cache: "no-store" });
    const result = await response.json() as { assets?: Asset[] };
    if (response.ok && result.assets) setAssets(result.assets);
  }

  async function upload(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const formElement = event.currentTarget;
    if (!files.length || (kind === "photo" && files.length === 1 && !employeeCode.trim())) {
      setMessage("Selecciona una imagen y completa el código de empleado para una fotografía.");
      return;
    }
    setBusy(true);
    setMessage("");
    setUploadResults([]);
    try {
      const form = new FormData();
      if (replacing) {
        form.set("file", files[0]!);
      } else if (kind === "photo" && files.length > 1) {
        form.set("kind", kind);
        for (const file of files) form.append("files", file);
      } else {
        form.set("kind", kind);
        form.set("file", files[0]);
        if (kind === "photo") form.set("employeeCode", employeeCode);
      }
      const response = await fetch(replacing ? `/api/v1/assets/${replacing.id}` : "/api/v1/assets", { method: replacing ? "PUT" : "POST", body: form });
      const result = await response.json() as { asset?: Asset; results?: UploadResult[]; error?: { message?: string } };
      if (!response.ok) {
        setMessage(result.error?.message ?? "No se pudo guardar la imagen.");
        return;
      }
      if (result.results) {
        setUploadResults(result.results);
        const savedAssets = result.results.flatMap((item) => item.success && item.asset ? [item.asset] : []);
        setAssets((current) => [...savedAssets, ...current].slice(0, 500));
        setMessage(`${savedAssets.length} de ${result.results.length} fotografías importadas.`);
      } else if (result.asset) {
        if (replacing) setAssets((current) => current.map((asset) => asset.id === result.asset!.id ? result.asset! : asset));
        else setAssets((current) => [result.asset!, ...current].slice(0, 500));
        setMessage(replacing ? "Archivo reemplazado. La referencia del recurso se conservó." : "Recurso guardado en almacenamiento privado.");
      } else {
        setMessage("La aplicación no confirmó el recurso guardado.");
        return;
      }
      await refreshAssets();
      setFiles([]);
      setReplacing(null);
      formElement.reset();
    } catch {
      setMessage("No fue posible conectar con la aplicación. Intenta de nuevo.");
    } finally {
      setBusy(false);
    }
  }

  function startReplacement(asset: Asset) {
    setReplacing(asset);
    setKind(asset.kind);
    setEmployeeCode(asset.employeeCode ?? "");
    setFiles([]);
    setMessage("Selecciona el archivo nuevo. El identificador del recurso se conservará.");
    fileInput.current?.click();
  }

  async function setArchived(asset: Asset, archived: boolean) {
    setBusy(true); setMessage("");
    try {
      const response = await fetch(`/api/v1/assets/${asset.id}`, {
        method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ archived }),
      });
      const result = await response.json() as { error?: { message?: string } };
      if (!response.ok) throw new Error(result.error?.message ?? "No se pudo actualizar el recurso.");
      await refreshAssets();
      setMessage(archived ? "Recurso archivado. Las papeletas y trabajos guardados conservan sus referencias." : "Recurso restaurado.");
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "No fue posible conectar con la aplicación.");
    } finally { setBusy(false); }
  }

  async function removeAsset(asset: Asset) {
    setBusy(true); setMessage("");
    try {
      const response = await fetch(`/api/v1/assets/${asset.id}`, { method: "DELETE" });
      const result = response.status === 204 ? null : await response.json() as { error?: { message?: string } };
      if (!response.ok) throw new Error(result?.error?.message ?? "No se pudo eliminar el recurso.");
      setAssets((current) => current.filter((item) => item.id !== asset.id));
      setPendingDelete(null);
      setMessage("Recurso eliminado.");
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "No fue posible conectar con la aplicación.");
    } finally { setBusy(false); }
  }

  return (
    <section className="mx-auto flex w-full max-w-5xl flex-col gap-5">
      <header>
        <Link className="text-sm text-muted-foreground underline-offset-4 hover:underline" href="/reportes">← Regresar</Link>
        <p className="mt-4 text-sm font-medium text-muted-foreground">Administración · Plantillas</p>
        <h1 className="mt-1 text-2xl font-semibold tracking-tight">Recursos gráficos</h1>
        <p className="mt-1 text-sm text-muted-foreground">Sube fondos de papeleta o fotografías opcionales. Los archivos permanecen privados en este equipo.</p>
      </header>

      <Card>
        <CardHeader>
          <CardTitle>{replacing ? "Reemplazar recurso" : "Agregar recurso"}</CardTitle>
          <CardDescription>PNG o JPEG, hasta 10 MiB. Las fotografías se normalizan y eliminan sus metadatos.</CardDescription>
        </CardHeader>
        <CardContent>
          <form className="grid gap-4 md:grid-cols-2" onSubmit={upload}>
            <Field>
                <FieldLabel htmlFor="asset-kind">Tipo de recurso</FieldLabel>
              <NativeSelect id="asset-kind" value={kind} disabled={busy || Boolean(replacing)} onChange={(event) => { setReplacing(null); setKind(event.target.value as AssetKind); setFiles([]); }}>
                <NativeSelectOption value="background">Fondo de plantilla</NativeSelectOption>
                <NativeSelectOption value="photo">Fotografía de empleado</NativeSelectOption>
              </NativeSelect>
            </Field>
            {kind === "photo" && files.length <= 1 && (
              <Field>
                <FieldLabel htmlFor="asset-employee-code">Código de empleado</FieldLabel>
                <Input id="asset-employee-code" maxLength={128} value={employeeCode} disabled={busy} onChange={(event) => setEmployeeCode(event.target.value)} />
                <FieldDescription>Se conserva como texto, incluidos ceros iniciales.</FieldDescription>
              </Field>
            )}
            <Field className="md:col-span-2">
                <FieldLabel htmlFor="asset-file">Archivo de imagen</FieldLabel>
              <Input ref={fileInput} id="asset-file" type="file" multiple={!replacing && kind === "photo"} accept="image/png,image/jpeg,.png,.jpg,.jpeg" disabled={busy} onChange={(event) => setFiles(Array.from(event.target.files ?? []))} />
              {replacing && <FieldDescription>Reemplazando {replacing.originalName}; el recurso no tiene referencias activas.</FieldDescription>}
              {kind === "photo" && files.length > 1 && <FieldDescription>En una importación por lote, cada archivo se asocia usando el código al inicio del nombre, por ejemplo 0007.jpg. El resultado se informa por archivo.</FieldDescription>}
            </Field>
            <div className="md:col-span-2">
              <Button type="submit" disabled={busy}>{busy ? "Validando y guardando…" : replacing ? "Guardar reemplazo" : "Guardar recurso"}</Button>
              {replacing && <Button type="button" variant="outline" disabled={busy} onClick={() => { setReplacing(null); setFiles([]); setMessage(""); }}>Cancelar reemplazo</Button>}
            </div>
          </form>
          <p role="status" aria-live="polite" className="mt-3 min-h-5 text-sm text-muted-foreground">{message}</p>
          {uploadResults.length > 0 && <ul aria-label="Resultado de importación" className="mt-3 flex flex-col gap-1 text-sm">{uploadResults.map((result, index) => <li key={`${result.fileName}-${index}`} className={result.success ? "text-foreground" : "text-destructive"}>{result.fileName}: {result.success ? "importada" : result.error}</li>)}</ul>}
        </CardContent>
      </Card>

      <section aria-labelledby="asset-list-title" className="flex flex-col gap-3">
        <h2 id="asset-list-title" className="text-lg font-semibold">Recursos guardados ({assets.length})</h2>
        {assets.length === 0 ? (
          <p className="rounded-lg border border-dashed p-6 text-sm text-muted-foreground">Todavía no hay recursos gráficos.</p>
        ) : (
          <ul className="grid gap-3 md:grid-cols-2">
            {assets.map((asset) => (
              <li key={asset.id}>
                <Card className="h-full">
                  <CardContent className="flex gap-4 p-4">
                    <Image
                      src={`/api/v1/assets/${asset.id}/content`}
                      alt={asset.kind === "background" ? `Vista previa del fondo ${asset.originalName}` : `Fotografía asociada al empleado ${asset.employeeCode}`}
                      width={asset.width}
                      height={asset.height}
                      unoptimized
                      className="h-24 w-32 shrink-0 rounded border object-contain"
                    />
                    <div className="min-w-0 text-sm">
                      <div className="flex items-center gap-2"><p className="truncate font-medium">{asset.originalName}</p>{asset.archivedAt !== null && <Badge variant="outline">Archivado</Badge>}</div>
                      <p className="text-muted-foreground">{asset.kind === "background" ? "Fondo" : `Foto · ${asset.employeeCode}`}</p>
                      <p className="text-muted-foreground">{asset.width} × {asset.height} px · {formatBytes(asset.sizeBytes)}</p>
                      {asset.references.length > 0 && <p className="mt-1 text-xs text-muted-foreground">En uso por: {asset.references.map(referenceLabel).join(", ")}.</p>}
                      <div className="mt-2 flex flex-wrap gap-2">
                        {asset.kind === "background" && <Link className="inline-flex h-8 items-center underline underline-offset-4" href="/templates">Usar en una plantilla</Link>}
                        <Button type="button" size="sm" variant="outline" disabled={busy || asset.archivedAt !== null || asset.references.some((reference) => reference !== "employee")} onClick={() => startReplacement(asset)}>Reemplazar archivo</Button>
                        <Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => void setArchived(asset, asset.archivedAt === null)}>{asset.archivedAt === null ? "Archivar" : "Restaurar"}</Button>
                        {pendingDelete === asset.id ? (
                          <><Button type="button" size="sm" variant="destructive" disabled={busy} onClick={() => void removeAsset(asset)}>Confirmar eliminación</Button><Button type="button" size="sm" variant="outline" onClick={() => setPendingDelete(null)}>Cancelar</Button></>
                        ) : <Button type="button" size="sm" variant="destructive" disabled={busy || asset.references.length > 0} onClick={() => setPendingDelete(asset.id)}>Eliminar</Button>}
                      </div>
                    </div>
                  </CardContent>
                </Card>
              </li>
            ))}
          </ul>
        )}
      </section>
    </section>
  );
}

function referenceLabel(reference: Asset["references"][number]): string {
  return { template: "plantilla o revisión", employee: "empleado", report: "reporte guardado" }[reference];
}

function formatBytes(bytes: number): string {
  return bytes < 1024 * 1024 ? `${Math.ceil(bytes / 1024)} KiB` : `${(bytes / (1024 * 1024)).toFixed(1)} MiB`;
}
