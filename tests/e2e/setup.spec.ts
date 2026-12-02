import { expect, test } from "@playwright/test";

const setupSecret = process.env.SETUP_SECRET;
const adminPassword = "synthetic-admin-password-for-e2e";

test("configura BioTime, departamentos y plantilla y permite iniciar sesión", async ({ page }) => {
  test.setTimeout(120_000);
  test.skip(!setupSecret, "SETUP_SECRET y PostgreSQL BioTime sintético deben configurarse para este flujo.");

  await page.goto("/setup");
  await page.route("**/api/setup/biotime/test", (route) => route.fulfill({ json: {
    databaseVersion: "16.2-synthetic",
    tables: ["personnel_department", "personnel_employee", "personnel_position", "iclock_transaction"],
    departments: [{ id: "17", name: "Departamento sintético" }],
  } }));
  await page.getByLabel("Secreto de instalación").fill(setupSecret!);
  const continueToBioTime = page.getByRole("button", { name: "Continuar" });
  await continueToBioTime.focus();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("heading", { name: "Administrador" })).toBeVisible();
  await page.getByLabel("Nombre", { exact: true }).fill("Admin de prueba");
  await page.getByLabel("Usuario o correo").fill("admin-e2e");
  await page.getByLabel("Contraseña (mínimo 12 caracteres)").fill(adminPassword);
  await page.getByLabel("Confirmar contraseña").fill(adminPassword);
  await page.getByRole("button", { name: "Continuar" }).click();

  await page.getByLabel("Nombre de la empresa").fill("Empresa E2E sintética");
  await page.getByRole("button", { name: "Continuar" }).click();

  await page.getByLabel("Host o IP").fill("127.0.0.1");
  await page.getByLabel("Puerto").fill("55439");
  await page.getByLabel("Base de datos").fill("biotime");
  await page.getByLabel("Esquema").fill("bio");
  await page.getByLabel("Usuario de solo lectura").fill("biotime_reader");
  await page.getByLabel("Contraseña de BioTime").fill("synthetic-pass");
  await page.getByRole("button", { name: "Probar conexión y permisos" }).click();
  await expect(page.getByText(/Conexión verificada/)).toBeVisible();
  await page.getByRole("button", { name: "Continuar" }).click();

  await expect(page.getByRole("heading", { name: "Departamentos" })).toBeVisible();
  await expect(page.getByText("Departamento sintético")).toBeVisible();
  const continueToTemplate = page.getByRole("button", { name: "Continuar" });
  await expect(continueToTemplate).toHaveAttribute("type", "button");
  await continueToTemplate.click();
  await expect(page.getByRole("heading", { name: "Plantilla" })).toBeVisible();
  await page.getByLabel("Nombre", { exact: true }).fill("Papeleta nueva de prueba");
  await page.getByRole("button", { name: "Previsualizar papeleta" }).click();
  await expect(page.getByTitle("Vista previa de papeleta sintética")).toBeVisible();
  await page.getByRole("button", { name: "Guardar y revisar" }).click();
  await expect(page.getByRole("heading", { name: "Confirmación" })).toBeVisible();
  await expect(page.getByText("Borrador guardado. Revisa el resumen antes de finalizar.")).toBeVisible();
  await page.reload();
  await expect(page.getByRole("heading", { name: "Confirmación" })).toBeVisible();
  await expect(page.getByLabel("Contraseña de BioTime")).toHaveCount(0);
  const completeButton = page.getByRole("button", { name: "Completar instalación" });
  await expect(completeButton).toBeVisible();
  await completeButton.click({ noWaitAfter: true });

  await expect(page).toHaveURL(/\/login\?setup=complete/);
  await page.getByLabel("Usuario o correo").fill("admin-e2e");
  await page.getByLabel("Contraseña").fill(adminPassword);
  await page.getByRole("button", { name: "Entrar" }).click();
  await expect(page).toHaveURL(/\/reportes$/, { timeout: 20_000 });
  await expect(page.getByRole("heading", { name: "Generar reportes" })).toBeVisible();
  await page.goto("/setup");
  await expect(page).not.toHaveURL(/\/setup$/);
});
