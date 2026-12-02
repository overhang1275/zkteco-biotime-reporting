import { readFileSync } from "node:fs";
import { expect, test } from "@playwright/test";

test("administra fondos privados y fotografía de empleado, y usa un fondo en el canvas", async ({ page }) => {
  const login = process.env.TEMPLATE_E2E_LOGIN;
  const password = process.env.TEMPLATE_E2E_PASSWORD;
  if (!login || !password) throw new Error("Configura credenciales sintéticas TEMPLATE_E2E_LOGIN y TEMPLATE_E2E_PASSWORD.");

  await page.goto("/login");
  await page.getByLabel("Usuario o correo").fill(login);
  await page.getByLabel("Contraseña").fill(password);
  await page.getByRole("button", { name: "Entrar" }).click();
  await expect(page).toHaveURL(/\/reportes$/);

  await page.goto("/assets");
  const backgroundName = `fondo-e2e-${Date.now()}.png`;
  await page.getByLabel("Archivo de imagen").setInputFiles({
    name: backgroundName,
    mimeType: "image/png",
    buffer: readFileSync("tests/fixtures/pdf/background-16bit.png"),
  });
  await page.getByRole("button", { name: "Guardar recurso" }).click();
  await expect(page.getByRole("status")).toHaveText("Recurso guardado en almacenamiento privado.");

  await page.goto("/templates");
  await page.getByRole("link", { name: "Editar" }).first().click();
  const background = page.getByLabel("Recurso gráfico");
  await background.selectOption({ label: backgroundName });
  const image = page.locator("svg image");
  await expect(image).toHaveAttribute("href", /\/api\/v1\/assets\/[0-9a-f-]+\/content/);
  const versionText = await page.getByText(/Carta horizontal.*Versión/).textContent();
  const version = Number(versionText?.match(/Versión (\d+)/)?.[1] ?? 0);
  await page.getByRole("button", { name: "Guardar plantilla" }).click();
  await expect(page.getByText(`Versión ${version + 1} · actual`, { exact: true })).toBeVisible();

  await page.goto("/assets");
  await page.getByLabel("Tipo de recurso").selectOption("photo");
  await page.getByLabel("Código de empleado").fill("0007");
  await page.getByLabel("Archivo de imagen").setInputFiles({
    name: "foto-sintetica.jpg",
    mimeType: "image/jpeg",
    buffer: readFileSync("tests/fixtures/pdf/photo-synthetic.jpg"),
  });
  await page.getByRole("button", { name: "Guardar recurso" }).click();
  await expect(page.getByText("Foto · 0007").last()).toBeVisible();
});

test("importa fotos por lote e informa cada archivo aunque uno sea inválido", async ({ page }) => {
  const login = process.env.TEMPLATE_E2E_LOGIN;
  const password = process.env.TEMPLATE_E2E_PASSWORD;
  test.skip(!login || !password, "Configura credenciales sintéticas de TEMPLATE_E2E_LOGIN y TEMPLATE_E2E_PASSWORD.");

  await page.goto("/login");
  await page.getByLabel("Usuario o correo").fill(login!);
  await page.getByLabel("Contraseña").fill(password!);
  await page.getByRole("button", { name: "Entrar" }).click();
  await expect(page).toHaveURL(/\/reportes$/);
  await page.goto("/assets");
  await page.getByLabel("Tipo de recurso").selectOption("photo");
  await page.getByLabel("Archivo de imagen").setInputFiles([
    { name: "0007.jpg", mimeType: "image/jpeg", buffer: readFileSync("tests/fixtures/pdf/photo-synthetic.jpg") },
    { name: "0008.jpg", mimeType: "image/jpeg", buffer: Buffer.from("not-an-image") },
  ]);
  await expect(page.getByText(/cada archivo se asocia usando el código/)).toBeVisible();
  await page.getByRole("button", { name: "Guardar recurso" }).click();
  await expect(page.getByRole("status")).toHaveText("1 de 2 fotografías importadas.");
  await expect(page.getByText("0007.jpg: importada")).toBeVisible();
  await expect(page.getByText(/0008.jpg: El contenido debe ser/)).toBeVisible();
  await expect(page.getByText("Foto · 0007").last()).toBeVisible();
});

test("permite reemplazar, archivar, restaurar y eliminar una foto sin trabajos vinculados", async ({ page }) => {
  const login = process.env.TEMPLATE_E2E_LOGIN;
  const password = process.env.TEMPLATE_E2E_PASSWORD;
  test.skip(!login || !password, "Configura credenciales sintéticas de TEMPLATE_E2E_LOGIN y TEMPLATE_E2E_PASSWORD.");

  await page.goto("/login");
  await page.getByLabel("Usuario o correo").fill(login!);
  await page.getByLabel("Contraseña").fill(password!);
  await page.getByRole("button", { name: "Entrar" }).click();
  await expect(page).toHaveURL(/\/reportes$/);

  await page.goto("/assets");
  const employeeCode = `lifecycle-${Date.now()}`;
  await page.getByLabel("Tipo de recurso").selectOption("photo");
  await page.getByLabel("Código de empleado").fill(employeeCode);
  await page.getByLabel("Archivo de imagen").setInputFiles({
    name: "foto-original.jpg",
    mimeType: "image/jpeg",
    buffer: readFileSync("tests/fixtures/pdf/photo-synthetic.jpg"),
  });
  await page.getByRole("button", { name: "Guardar recurso" }).click();
  await expect(page.getByRole("status")).toHaveText("Recurso guardado en almacenamiento privado.");

  const card = page.getByRole("listitem").filter({ hasText: employeeCode });
  await card.getByRole("button", { name: "Reemplazar archivo" }).click();
  await page.getByLabel("Archivo de imagen").setInputFiles({
    name: "foto-reemplazo.jpg",
    mimeType: "image/jpeg",
    buffer: readFileSync("tests/fixtures/pdf/photo-synthetic.jpg"),
  });
  await page.getByRole("button", { name: "Guardar reemplazo" }).click();
  await expect(page.getByRole("status")).toHaveText("Archivo reemplazado. La referencia del recurso se conservó.");

  const replacedCard = page.getByRole("listitem").filter({ hasText: "foto-reemplazo.jpg" });
  await replacedCard.getByRole("button", { name: "Archivar" }).click();
  await expect(replacedCard.getByText("Archivado")).toBeVisible();
  await replacedCard.getByRole("button", { name: "Restaurar" }).click();
  await expect(page.getByRole("listitem").filter({ hasText: "foto-reemplazo.jpg" }).getByText("Archivado")).toHaveCount(0);
  const restoredCard = page.getByRole("listitem").filter({ hasText: "foto-reemplazo.jpg" });
  await restoredCard.getByRole("button", { name: "Archivar" }).click();
  const archivedCard = page.getByRole("listitem").filter({ hasText: "foto-reemplazo.jpg" });
  await archivedCard.getByRole("button", { name: "Eliminar" }).click();
  await archivedCard.getByRole("button", { name: "Confirmar eliminación" }).click();
  await expect(page.getByRole("listitem").filter({ hasText: "foto-reemplazo.jpg" })).toHaveCount(0);
});
