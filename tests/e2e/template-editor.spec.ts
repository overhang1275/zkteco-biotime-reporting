import { expect, test } from "@playwright/test";

test("edita campos con teclado y medidas y conserva una revisión guardada", async ({ page }) => {
  const password = process.env.TEMPLATE_E2E_PASSWORD;
  const login = process.env.TEMPLATE_E2E_LOGIN;
  if (!password || !login) throw new Error("TEMPLATE_E2E_LOGIN y TEMPLATE_E2E_PASSWORD deben ser credenciales sintéticas de esta prueba.");

  await page.goto("/login");
  await page.getByLabel("Usuario o correo").fill(login);
  await page.getByLabel("Contraseña").fill(password);
  await page.getByRole("button", { name: "Entrar" }).click();
  await expect(page).toHaveURL(/\/reportes$/);
  await page.getByRole("link", { name: "Plantillas", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Plantillas PDF" })).toBeVisible();
  await page.getByRole("link", { name: "Editar" }).first().click();
  await expect(page.locator("svg[aria-label^='Canvas de la plantilla']")).toBeVisible();
  await page.waitForLoadState("networkidle");
  await page.getByRole("button", { name: "Vista previa PDF" }).click();
  const previewDialog = page.getByRole("dialog", { name: "Vista previa PDF" });
  await expect(previewDialog).toBeVisible();
  await expect(previewDialog).toContainText("Incluye los cambios actuales del canvas");
  expect(await previewDialog.evaluate((element) => element.getBoundingClientRect().width)).toBeGreaterThan(800);
  await expect(page.getByTitle("Vista previa PDF de la plantilla")).toBeVisible();
  await previewDialog.getByRole("button", { name: "Cerrar" }).click();
  await expect(previewDialog).toBeHidden();

  const xField = page.getByLabel("X", { exact: true });
  const yField = page.getByLabel("Y", { exact: true });
  const initialX = Number(await xField.inputValue());
  const initialVersion = Number((await page.getByText(/Carta horizontal.*Versión/).textContent())?.match(/Versión (\d+)/)?.[1] ?? 0);
  const nameField = page.getByRole("button", { name: /Nombre, X/ });
  await nameField.focus();
  await page.keyboard.press("ArrowRight");
  await expect(xField).toHaveValue(String(initialX + 1));
  await yField.fill("105");
  let releaseSave!: () => void;
  const saveGate = new Promise<void>((resolve) => { releaseSave = resolve; });
  await page.route("**/api/v1/templates/*", async (route) => {
    if (route.request().method() === "PATCH") await saveGate;
    await route.continue();
  });
  await page.getByRole("button", { name: "Guardar plantilla" }).click();
  await expect(xField).toBeDisabled();
  await expect(page.getByRole("button", { name: "Código", exact: true })).toBeDisabled();
  releaseSave();
  await expect(page.getByText("Plantilla guardada.")).toBeVisible();
  await page.unroute("**/api/v1/templates/*");
  await expect(page.getByText(`Versión ${initialVersion + 1} · actual`, { exact: true })).toBeVisible();

  await page.reload();
  await expect(xField).toHaveValue(String(initialX + 1));
  await expect(yField).toHaveValue("105");

  const svgBounds = await page.locator("svg[aria-label^='Canvas de la plantilla']").boundingBox();
  if (!svgBounds) throw new Error("El canvas no tiene un área visible.");
  const selectedX = Number(await xField.inputValue());
  const selectedY = Number(await yField.inputValue());
  const selectedWidth = Number(await page.getByLabel("Ancho", { exact: true }).inputValue());
  const selectedHeight = Number(await page.getByLabel("Alto", { exact: true }).inputValue());
  const startX = svgBounds.x + (selectedX + selectedWidth / 2) * svgBounds.width / 792;
  const startY = svgBounds.y + (selectedY + selectedHeight / 2) * svgBounds.height / 612;
  await page.mouse.move(startX, startY);
  await page.mouse.down();
  await page.mouse.move(startX + 30, startY + 10, { steps: 5 });
  await page.mouse.up();
  await expect(xField).not.toHaveValue(String(selectedX));
  const draggedX = Number(await xField.inputValue());
  expect(draggedX).toBeGreaterThan(selectedX);
  await page.getByRole("button", { name: "Guardar plantilla" }).click();
  await expect(page.getByText(`Versión ${initialVersion + 2} · actual`, { exact: true })).toBeVisible();
  await expect(xField).toHaveValue(String(draggedX));
  await page.reload();
  await expect(xField).toHaveValue(String(draggedX));
  await page.getByRole("button", { name: `Restaurar revisión ${initialVersion + 1}` }).click();
  await expect(page.getByText(`La revisión ${initialVersion + 1} se restauró como la versión ${initialVersion + 3}.`)).toBeVisible();
  await expect(page.getByText(`Versión ${initialVersion + 3} · actual`, { exact: true })).toBeVisible();
  await expect(xField).toHaveValue(String(initialX + 1));
  await expect(yField).toHaveValue("105");
});
