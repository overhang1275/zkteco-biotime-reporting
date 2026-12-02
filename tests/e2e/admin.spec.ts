import { expect, test } from "@playwright/test";

test("administra usuarios, conexión e integraciones desde el espacio shadcn", async ({ page }) => {
  test.setTimeout(60_000);
  const login = process.env.TEMPLATE_E2E_LOGIN;
  const password = process.env.TEMPLATE_E2E_PASSWORD;
  test.skip(!login || !password, "Configura credenciales sintéticas de TEMPLATE_E2E_LOGIN y TEMPLATE_E2E_PASSWORD.");

  await page.goto("/login");
  await page.getByLabel("Usuario o correo").fill(login!);
  await page.getByLabel("Contraseña").fill(password!);
  await page.getByRole("button", { name: "Entrar" }).click();
  await expect(page).toHaveURL(/\/reportes$/);

  const createdUser = {
    id: "00000000-0000-4000-8000-000000000010", login: "operador-e2e", displayName: "Operador sintético",
    role: "operator", active: true, createdAt: Date.now(), updatedAt: Date.now(), sessionVersion: 0,
  };
  let roleUpdate: unknown;
  let statusUpdate: unknown;
  let passwordReset: unknown;
  await page.route("**/api/v1/users", async (route) => {
    if (route.request().method() === "POST") return route.fulfill({ status: 201, json: { user: createdUser } });
    await route.continue();
  });
  await page.route("**/api/v1/users/*", async (route) => {
    const method = route.request().method();
    if (method === "PATCH") {
      const body = route.request().postDataJSON() as unknown;
      if (body && typeof body === "object" && "role" in body) roleUpdate = body;
      else statusUpdate = body;
      const user = { ...createdUser, ...(body as object), sessionVersion: 1 };
      return route.fulfill({ json: { user } });
    }
    if (method === "PUT") {
      passwordReset = route.request().postDataJSON();
      return route.fulfill({ json: { user: { ...createdUser, sessionVersion: 2 } } });
    }
    await route.continue();
  });

  await page.getByRole("link", { name: "Usuarios" }).click();
  await expect(page.getByRole("heading", { name: "Usuarios" })).toBeVisible();
  await page.waitForLoadState("networkidle");
  await page.getByLabel("Nombre", { exact: true }).fill("Operador sintético");
  await page.getByLabel("Usuario o correo").fill("operador-e2e");
  await page.getByLabel("Contraseña inicial").fill("synthetic-password-for-e2e");
  await page.getByRole("button", { name: "Crear cuenta" }).click();
  await expect(page.getByText("operador-e2e")).toBeVisible();
  const operatorRow = page.getByRole("row").filter({ hasText: "operador-e2e" });
  await operatorRow.getByLabel("Rol de operador-e2e").selectOption("viewer");
  await expect.poll(() => roleUpdate).toEqual({ role: "viewer" });
  await operatorRow.getByRole("button", { name: "Desactivar" }).click();
  await operatorRow.getByRole("button", { name: "Confirmar" }).click();
  await expect.poll(() => statusUpdate).toEqual({ active: false });
  await operatorRow.getByText("Restablecer contraseña", { exact: true }).click();
  await operatorRow.getByLabel("Nueva contraseña para operador-e2e").fill("replacement-synthetic-password");
  await operatorRow.getByRole("button", { name: "Guardar" }).click();
  await expect.poll(() => passwordReset).toEqual({ password: "replacement-synthetic-password" });

  await page.route("**/api/v1/settings", async (route) => {
    if (route.request().method() === "GET") return route.fulfill({ json: { company: { companyName: "Empresa sintética", reportTimezone: "America/Mexico_City", dateFormat: "dd/MM/yyyy" }, biotime: { configured: true, host: "127.0.0.1", port: 5432, databaseName: "biotime", schemaName: "public", username: "reader", passwordConfigured: true, sslMode: "verify", checkedAt: 1_800_000_000_000 } } });
    return route.fulfill({ json: { company: { companyName: "Empresa actualizada", reportTimezone: "America/Mexico_City", dateFormat: "dd/MM/yyyy" } } });
  });
  let departmentsUpdate: unknown;
  await page.route("**/api/v1/settings/departments", async (route) => {
    if (route.request().method() === "PUT") {
      departmentsUpdate = route.request().postDataJSON();
      const body = departmentsUpdate as { departments: Array<{ id: string; visible: boolean; sortOrder: number }> };
      return route.fulfill({ json: { items: body.departments.map((item) => ({
        ...item, name: item.id === "9" ? "Operación sintética" : "Administración sintética",
      })) } });
    }
    return route.fulfill({ json: { items: [
      { id: "9", name: "Operación sintética", visible: true, sortOrder: 0 },
      { id: "10", name: "Administración sintética", visible: false, sortOrder: 1 },
    ] } });
  });
  await page.getByRole("link", { name: "Configuración" }).click();
  await expect(page.getByRole("heading", { name: "Configuración" })).toBeVisible();
  await expect(page.getByLabel("Nombre de la empresa")).toHaveValue("Empresa sintética");
  await expect(page.getByLabel("Contraseña de BioTime")).toHaveValue("");
  await expect(page.getByText(/Guardada de forma cifrada/)).toBeVisible();
  await expect(page.getByText("Operación sintética")).toBeVisible();
  await page.getByRole("checkbox", { name: /Administración sintética/ }).click();
  await page.locator("fieldset").filter({ hasText: "Excluir departamentos" }).getByRole("checkbox", { name: /Operación sintética/ }).click();
  await page.getByRole("button", { name: "Guardar departamentos" }).click();
  await expect.poll(() => departmentsUpdate).toEqual({ departments: [
    { id: "9", visible: false, sortOrder: 0 }, { id: "10", visible: true, sortOrder: 1 },
  ] });

  await page.route("**/api/v1/integrations", async (route) => {
    if (route.request().method() === "POST") return route.fulfill({ status: 201, json: {
      id: "00000000-0000-4000-8000-000000000020", label: "Cliente sintético", publicPrefix: "btr_synthetic",
      scopes: ["attendance:read"], createdAt: Date.now(), expiresAt: null, revokedAt: null,
      token: `btr_${"a".repeat(43)}`,
    } });
    await route.continue();
  });
  await page.route("**/api/v1/integrations/*", (route) => route.fulfill({ json: { revoked: true } }));
  let exportSettings: Record<string, unknown> = {
    layout: "punches", blankRowBetweenEmployees: false, csvBom: false,
    rules: {
      earlyBonus: { enabled: false, startMinute: 300, endMinuteExclusive: 453, hours: 0.5, excludedDepartmentIds: [] },
      lateness: { enabled: false, startMinuteInclusive: 481, endMinuteInclusive: 720, referenceMinute: 480 },
      exitOvertime: { enabled: false, afterMinuteExclusive: 1110, blockMinutes: 30 },
    },
  };
  await page.route("**/api/v1/settings/export-rules", async (route) => {
    if (route.request().method() === "PUT") exportSettings = route.request().postDataJSON() as Record<string, unknown>;
    return route.fulfill({ json: { settings: exportSettings } });
  });
  await page.getByRole("link", { name: "Integraciones" }).click();
  await page.getByLabel("Nombre de la integración").fill("Cliente sintético");
  await page.getByRole("button", { name: "Crear credencial" }).click();
  await expect(page.getByText(new RegExp(`btr_${"a".repeat(20)}`))).toBeVisible();
  await page.getByRole("button", { name: "Ocultar credencial" }).click();
  await page.getByRole("button", { name: "Revocar" }).click();
  await page.getByRole("button", { name: "Confirmar" }).click();
  await expect(page.getByRole("cell", { name: "Revocada" })).toBeVisible();

  await page.getByRole("link", { name: "Auditoría" }).click();
  await expect(page.getByRole("heading", { name: "Auditoría" })).toBeVisible();
  await expect(page.getByRole("columnheader", { name: "Acción" })).toBeVisible();
  await page.getByRole("link", { name: "Reglas de exportación" }).click();
  await expect(page.getByRole("heading", { name: "Reglas de exportación" })).toBeVisible();
  await expect(page.getByLabel("Desde (hora)").first()).toHaveValue("05:00");
  await expect(page.getByLabel("Hasta, sin incluir")).toHaveValue("07:33");
  await expect(page.getByLabel("Horario de referencia")).toHaveValue("08:00");
  await expect(page.getByLabel("Calcular después de (hora)")).toHaveValue("18:30");
  await page.getByLabel("Diseño CSV y XLSX").selectOption("daily");
  await page.getByRole("checkbox", { name: "Agregar BOM UTF-8 al CSV" }).click();
  await page.getByRole("checkbox", { name: "Activar este cálculo" }).first().click();
  await page.getByRole("checkbox", { name: /Operación sintética/ }).click();
  await page.getByRole("button", { name: "Guardar reglas" }).click();
  await expect(page.getByText("Reglas de exportación guardadas.")).toBeVisible();
  expect(exportSettings).toMatchObject({ layout: "daily", csvBom: true, rules: { earlyBonus: { enabled: true, excludedDepartmentIds: ["9"] } } });
});
