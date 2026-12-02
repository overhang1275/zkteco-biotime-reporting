import { redirect } from "next/navigation";
import { AuthorizationError, getActivePrincipal } from "@/server/auth/session";
import { getAppDatabase } from "@/server/database/app-database";
import { getPdfTemplateById, listPdfTemplateRevisions, PdfTemplateNotFoundError } from "@/server/reporting/templates";
import { listAssets } from "@/server/storage/assets";
import { TemplateCanvasEditor } from "../template-canvas-editor";

export const dynamic = "force-dynamic";

export default async function TemplateEditorPage({ params }: { params: Promise<{ id: string }> }) {
  try {
    await getActivePrincipal("templates:manage");
  } catch (error) {
    if (error instanceof AuthorizationError && error.status === 401) redirect("/login");
    redirect("/templates");
  }

  const { id } = await params;
  const database = getAppDatabase();
  try {
    const template = getPdfTemplateById(database, id);
    const departments = database.prepare(`
      SELECT source_department_id AS id, department_name AS name
      FROM department_preferences ORDER BY sort_order, department_name, source_department_id
    `).all() as Array<{ id: string; name: string }>;
    const assets = listAssets(database, { includeArchived: true }).filter(({ kind }) => kind === "background");
    return <TemplateCanvasEditor
      templateId={template.id}
      initialName={template.name}
      initialDepartmentIds={template.departmentIds}
      departments={departments}
      initialVersion={template.version}
      initialDefinition={template.definition}
      backgrounds={assets}
      revisions={listPdfTemplateRevisions(database, template.id)}
    />;
  } catch (error) {
    if (error instanceof PdfTemplateNotFoundError) redirect("/templates");
    throw error;
  }
}
