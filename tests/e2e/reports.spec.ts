import { expect, test } from "@playwright/test";

const login = process.env.REPORT_E2E_LOGIN;
const password = process.env.REPORT_E2E_PASSWORD;
const viewerLogin = process.env.REPORT_E2E_VIEWER_LOGIN;
const viewerPassword = process.env.REPORT_E2E_VIEWER_PASSWORD;

test("consulta un periodo, genera y recupera un reporte desde trabajos", async ({ page }) => {
  test.skip(!login || !password, "Configura credenciales sintéticas de REPORT_E2E_LOGIN y REPORT_E2E_PASSWORD.");

  const job = {
    id: "00000000-0000-4000-8000-000000000001",
    format: "csv",
    state: "completed",
    selectedCount: 2,
    progress: { done: 2, total: 2 },
    attempt: 1,
    maxAttempts: 3,
    errorCode: null,
    createdAt: 1_800_000_000_000,
    startedAt: 1_800_000_001_000,
    finishedAt: 1_800_000_002_000,
    expiresAt: 1_800_604_800_000,
    downloadable: true,
  };
  const employees = [
    { id: "17", code: "0007", firstName: "Ana", lastName: "Prueba", departmentId: "9", departmentName: "Departamento sintético", positionName: "Operadora", punches: [
      { at: "2026-11-24T15:00:00.000Z", date: "2026-11-24", time: "09:00:00", terminalAlias: "Reloj sintético" },
      { at: "2026-11-24T23:00:00.000Z", date: "2026-11-24", time: "17:00:00", terminalAlias: "Reloj sintético" },
    ] },
    { id: "18", code: "0008", firstName: "Luis", lastName: "Sintético", departmentId: "9", departmentName: "Departamento sintético", positionName: "Auxiliar", punches: [] },
  ];
  let queryRequests = 0;
  let requestedFormat: "pdf" | "xlsx" | "csv" | "json" = "pdf";

  await page.route("**/api/v1/departments", (route) => route.fulfill({ json: { items: [{ id: "9", name: "Departamento sintético", visible: true, sortOrder: 0 }], nextCursor: null } }));
  await page.route("**/api/v1/attendance/queries", async (route) => {
    if (route.request().method() !== "POST") return route.continue();
    queryRequests += 1;
    await route.fulfill({ status: 201, json: { snapshotId: "snapshot-synthetic", period: { from: "2026-11-22", to: "2026-11-28", timezone: "America/Mexico_City" }, employeeCount: 2, eventCount: 2, expiresAt: 1_800_000_900_000, items: employees, nextCursor: null } });
  });
  await page.route("**/api/v1/attendance/queries/snapshot-synthetic**", (route) => route.fulfill({ json: {
    snapshotId: "snapshot-synthetic", period: { from: "2026-11-22", to: "2026-11-28", timezone: "America/Mexico_City" },
    employeeCount: 2, eventCount: 2, expiresAt: 1_800_000_900_000, nextCursor: null,
    items: employees,
  } }));
  await page.route("**/api/v1/employees/17/attendance**", (route) => route.fulfill({ json: {
    employee: { id: "17", code: "0007", firstName: "Ana", lastName: "Prueba", departmentId: "9", departmentName: "Departamento sintético", positionName: "Operadora" },
    period: { from: "2026-11-22", to: "2026-11-28", timezone: "America/Mexico_City" },
    punches: [
      { at: "2026-11-24T15:00:00.000Z", date: "2026-11-24", time: "09:00:00", terminalAlias: "Reloj sintético" },
      { at: "2026-11-24T23:00:00.000Z", date: "2026-11-24", time: "17:00:00", terminalAlias: "Reloj sintético" },
    ],
  } }));
  await page.route("**/api/v1/reports", async (route) => {
    if (route.request().method() === "POST") {
      requestedFormat = (route.request().postDataJSON() as { format: typeof requestedFormat }).format;
      job.format = requestedFormat;
      await route.fulfill({ status: 202, json: { job: { id: job.id } } });
    }
    else await route.continue();
  });
  await page.route("**/api/v1/jobs", (route) => route.fulfill({ json: { jobs: [job] } }));
  await page.route("**/api/v1/reports/*/download", (route) => route.fulfill({ body: "contenido sintético", headers: { "content-type": "application/octet-stream", "content-disposition": `attachment; filename="reporte.${requestedFormat}"` } }));

  await page.goto("/login");
  await page.getByLabel("Usuario o correo").fill(login!);
  await page.getByLabel("Contraseña").fill(password!);
  await page.getByRole("button", { name: "Entrar" }).click();
  await expect(page).toHaveURL(/\/reportes$/);

  await page.getByLabel("Departamento").selectOption("9");
  await page.getByRole("button", { name: "Consultar", exact: true }).focus();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("heading", { name: "Resultado consultado" })).toBeVisible();
  await expect(page.getByText("2026-11-22 a 2026-11-28")).toBeVisible();
  await expect(page).toHaveURL(/snapshot=snapshot-synthetic/);
  await expect(page.getByText("Ana Prueba")).toBeVisible();

  await page.waitForLoadState("networkidle");
  const employeeLink = page.getByRole("link", { name: "Consultar" }).first();
  await expect(employeeLink).toHaveAttribute("href", /\/empleados\/17\?/);
  await employeeLink.click();
  await expect(page).toHaveURL(/\/empleados\/17\?.*from=2026-11-22&to=2026-11-28/);
  await expect(page.getByRole("heading", { name: "Detalle de asistencia" })).toBeVisible();
  await expect(page.getByText("0007")).toBeVisible();
  await expect(page.getByText("Reloj sintético").first()).toBeVisible();
  await expect(page.getByText("09:00:00")).toBeVisible();
  await page.goBack();
  await expect(page.getByRole("heading", { name: "Resultado consultado" })).toBeVisible();
  expect(queryRequests).toBe(1);

  await page.getByLabel("Desde").fill("2026-11-01");
  await expect(page.getByText("2026-11-22 a 2026-11-28")).toBeVisible();
  for (const format of ["pdf", "xlsx", "csv", "json"] as const) {
    if (format !== "pdf") await page.goto("/reportes?snapshot=snapshot-synthetic&department=9&from=2026-11-22&to=2026-11-28");
    await expect(page.getByText("Ana Prueba")).toBeVisible();
    await page.getByLabel("Seleccionar todos los empleados").check();
    await page.getByLabel("Formato").selectOption(format);
    await page.getByRole("button", { name: `Generar ${format.toUpperCase()} · 2` }).click();
    await expect(page).toHaveURL(/\/trabajos\?job=/);
    await expect(page.getByText("Completado", { exact: true })).toBeVisible();
    const download = page.waitForEvent("download");
    await page.getByRole("link", { name: /Descargar/ }).click();
    expect((await download).suggestedFilename()).toMatch(new RegExp(`reporte.*\\.${format}$`));
  }
});

test("el rol de consulta puede revisar resultados pero no generar ni abrir trabajos", async ({ page }) => {
  test.skip(!viewerLogin || !viewerPassword, "Configura credenciales sintéticas de REPORT_E2E_VIEWER_LOGIN y REPORT_E2E_VIEWER_PASSWORD.");
  let snapshotPosts = 0;
  page.on("request", (request) => {
    if (request.url().endsWith("/api/v1/attendance/queries") && request.method() === "POST") snapshotPosts += 1;
  });
  await page.route("**/api/v1/departments", (route) => route.fulfill({ json: { items: [{ id: "9", name: "Departamento sintético", visible: true, sortOrder: 0 }] } }));
  await page.route("**/api/v1/attendance?**", (route) => route.fulfill({ json: {
    period: { from: "2026-11-22", to: "2026-11-28", timezone: "America/Mexico_City" }, employeeCount: 1, eventCount: 0,
    items: [{ id: "17", code: "0007", firstName: "Ana", lastName: "Prueba", departmentId: "9", departmentName: "Departamento sintético", positionName: null, punches: [] }],
  } }));
  await page.goto("/login");
  await page.getByLabel("Usuario o correo").fill(viewerLogin!);
  await page.getByLabel("Contraseña").fill(viewerPassword!);
  await page.getByRole("button", { name: "Entrar" }).click();
  await expect(page).toHaveURL(/\/reportes$/);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
  await expect(page.locator('[data-slot="sidebar-wrapper"]')).toHaveAttribute("data-mobile", "true");
  await page.getByRole("button", { name: "Abrir navegación" }).click();
  await expect(page.getByRole("dialog")).toBeVisible();
  await expect(page.getByRole("link", { name: "Generar reportes" })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("link", { name: "Trabajos" })).toHaveCount(0);
  await page.getByLabel("Departamento").selectOption("9");
  await page.getByRole("button", { name: "Consultar", exact: true }).click();
  await expect(page.getByText("Ana Prueba")).toBeVisible();
  await expect(page.getByLabel("Seleccionar a Ana Prueba")).toBeDisabled();
  await expect(page.getByLabel("Formato")).toHaveCount(0);
  expect(snapshotPosts).toBe(0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  await page.goto("/trabajos");
  await expect(page).toHaveURL(/\/reportes$/);
});

test("muestra carga, consulta vacía, error recuperable y respeta el tema del sistema", async ({ page }) => {
  test.skip(!login || !password, "Configura credenciales sintéticas de REPORT_E2E_LOGIN y REPORT_E2E_PASSWORD.");
  let queryMode: "empty" | "error" = "empty";
  let releaseQuery: (() => void) | undefined;
  await page.route("**/api/v1/departments", (route) => route.fulfill({ json: { items: [{ id: "9", name: "Departamento sintético", visible: true, sortOrder: 0 }] } }));
  await page.route("**/api/v1/attendance/queries", async (route) => {
    if (queryMode === "error") {
      await route.fulfill({ status: 503, json: { error: { code: "biotime_unavailable", message: "BioTime no está disponible." } } });
      return;
    }
    await new Promise<void>((resolve) => { releaseQuery = resolve; });
    await route.fulfill({ status: 201, json: { snapshotId: "empty-snapshot", period: { from: "2026-11-22", to: "2026-11-28", timezone: "America/Mexico_City" }, employeeCount: 0, eventCount: 0, expiresAt: Date.now() + 60_000, items: [], nextCursor: null } });
  });
  await page.route("**/api/v1/attendance/queries/empty-snapshot**", (route) => route.fulfill({ json: { snapshotId: "empty-snapshot", period: { from: "2026-11-22", to: "2026-11-28", timezone: "America/Mexico_City" }, employeeCount: 0, eventCount: 0, nextCursor: null, items: [] } }));
  await page.goto("/login");
  await page.getByLabel("Usuario o correo").fill(login!);
  await page.getByLabel("Contraseña").fill(password!);
  await page.getByRole("button", { name: "Entrar" }).click();
  await expect(page).toHaveURL(/\/reportes$/);
  await page.getByLabel("Departamento").selectOption("9");
  await page.getByRole("button", { name: "Consultar", exact: true }).click();
  await expect(page.getByRole("button", { name: "Consultando…" })).toBeVisible();
  await expect(page.getByLabel("Cargando resultados")).toBeVisible();
  releaseQuery?.();
  await expect(page.getByText("Sin empleados para este filtro")).toBeVisible();
  queryMode = "error";
  await page.getByRole("button", { name: "Consultar", exact: true }).click();
  await expect(page.getByText("BioTime no está disponible.")).toBeVisible();
  await page.emulateMedia({ colorScheme: "dark" });
  await expect(page.locator("html")).toHaveClass(/dark/);
  await page.emulateMedia({ colorScheme: "light" });
  await expect(page.locator("html")).not.toHaveClass(/dark/);
});

test("muestra los estados de trabajos persistidos", async ({ page }) => {
  test.skip(!login || !password, "Configura credenciales sintéticas de REPORT_E2E_LOGIN y REPORT_E2E_PASSWORD.");
  const states = ["queued", "running", "completed", "failed", "cancel_requested", "cancelled"] as const;
  const jobs = states.map((state, index) => ({
    id: `job-${state}`, format: "csv", state, selectedCount: 1,
    progress: { done: state === "completed" ? 1 : 0, total: 1 }, attempt: 1, maxAttempts: 3,
    errorCode: state === "failed" ? "render_failed" : null, createdAt: 1_800_000_000_000 + index,
    startedAt: null, finishedAt: null, expiresAt: 1_800_604_800_000, downloadable: state === "completed",
  }));
  await page.route("**/api/v1/jobs", (route) => route.fulfill({ json: { jobs } }));
  await page.goto("/login");
  await page.getByLabel("Usuario o correo").fill(login!);
  await page.getByLabel("Contraseña").fill(password!);
  await page.getByRole("button", { name: "Entrar" }).click();
  await expect(page).toHaveURL(/\/reportes$/);
  await page.goto("/trabajos");
  for (const label of ["En espera", "En proceso", "Completado", "Fallido", "Cancelando", "Cancelado"]) {
    await expect(page.getByText(label, { exact: true })).toBeVisible();
  }
  await expect(page.getByRole("button", { name: "Borrar reporte CSV" })).toHaveCount(3);
});

test("previsualiza en modal solo reportes PDF completados y descargables", async ({ page }) => {
  test.skip(!login || !password, "Configura credenciales sintéticas de REPORT_E2E_LOGIN y REPORT_E2E_PASSWORD.");
  const jobs = [
    { id: "pdf-completed", format: "pdf", state: "completed", selectedCount: 1, progress: { done: 1, total: 1 }, attempt: 1, maxAttempts: 3, errorCode: null, createdAt: 1_800_000_000_000, startedAt: 1_800_000_001_000, finishedAt: 1_800_000_002_000, expiresAt: 1_800_604_800_000, downloadable: true },
    { id: "csv-completed", format: "csv", state: "completed", selectedCount: 1, progress: { done: 1, total: 1 }, attempt: 1, maxAttempts: 3, errorCode: null, createdAt: 1_800_000_000_001, startedAt: 1_800_000_001_001, finishedAt: 1_800_000_002_001, expiresAt: 1_800_604_800_001, downloadable: true },
    { id: "pdf-running", format: "pdf", state: "running", selectedCount: 1, progress: { done: 0, total: 1 }, attempt: 1, maxAttempts: 3, errorCode: null, createdAt: 1_800_000_000_002, startedAt: 1_800_000_001_002, finishedAt: null, expiresAt: 1_800_604_800_002, downloadable: false },
  ];
  await page.route("**/api/v1/jobs", (route) => route.fulfill({ json: { jobs } }));
  await page.route("**/api/v1/reports/pdf-completed/download?inline=true", (route) => route.fulfill({
    body: "%PDF-1.4 synthetic", headers: { "content-type": "application/pdf", "content-disposition": "inline; filename=preview.pdf" },
  }));

  await page.goto("/login");
  await page.getByLabel("Usuario o correo").fill(login!);
  await page.getByLabel("Contraseña").fill(password!);
  await page.getByRole("button", { name: "Entrar" }).click();
  await expect(page).toHaveURL(/\/reportes$/);
  await page.goto("/trabajos");
  await page.waitForLoadState("networkidle");
  await expect(page.getByRole("button", { name: "Previsualizar reporte PDF" })).toHaveCount(1);
  await page.getByRole("button", { name: "Previsualizar reporte PDF" }).click();

  const preview = page.getByRole("dialog", { name: "Vista previa PDF" });
  await expect(preview).toBeVisible();
  await expect(page.getByTitle("Vista previa del reporte PDF")).toBeVisible();
  expect(await page.getByTitle("Vista previa del reporte PDF").getAttribute("src"))
    .toContain("/api/v1/reports/pdf-completed/download?inline=true");
  await preview.getByRole("button", { name: "Cerrar" }).click();
  await expect(preview).toBeHidden();
});

test("borra un trabajo terminal solo después de confirmar", async ({ page }) => {
  test.skip(!login || !password, "Configura credenciales sintéticas de REPORT_E2E_LOGIN y REPORT_E2E_PASSWORD.");
  let jobs = [{
    id: "00000000-0000-4000-8000-000000000007",
    format: "csv",
    state: "completed",
    selectedCount: 1,
    progress: { done: 1, total: 1 },
    attempt: 1,
    maxAttempts: 3,
    errorCode: null,
    createdAt: 1_800_000_000_000,
    startedAt: 1_800_000_001_000,
    finishedAt: 1_800_000_002_000,
    expiresAt: 1_800_604_800_000,
    downloadable: true,
  }];
  let deleteRequests = 0;
  let holdListResponse = false;
  let beginStaleRefresh!: () => void;
  const staleRefreshStarted = new Promise<void>((resolve) => { beginStaleRefresh = resolve; });
  let finishStaleRefresh!: () => void;
  const staleRefreshRelease = new Promise<void>((resolve) => { finishStaleRefresh = resolve; });

  await page.route("**/api/v1/jobs", async (route) => {
    if (!holdListResponse) return route.fulfill({ json: { jobs } });
    holdListResponse = false;
    const staleJobs = jobs;
    beginStaleRefresh();
    await staleRefreshRelease;
    await route.fulfill({ json: { jobs: staleJobs } });
  });
  await page.route("**/api/v1/jobs/**", async (route) => {
    if (route.request().method() !== "DELETE") return route.continue();
    deleteRequests += 1;
    jobs = [];
    await route.fulfill({ json: { deleted: true } });
  });

  await page.goto("/login");
  await page.getByLabel("Usuario o correo").fill(login!);
  await page.getByLabel("Contraseña").fill(password!);
  await page.getByRole("button", { name: "Entrar" }).click();
  await expect(page).toHaveURL(/\/reportes$/);
  await page.goto("/trabajos");
  await expect(page.getByText("Completado", { exact: true })).toBeVisible();

  holdListResponse = true;
  await page.getByRole("button", { name: "Actualizar" }).click();
  await staleRefreshStarted;

  page.once("dialog", (dialog) => dialog.dismiss());
  await page.getByRole("button", { name: "Borrar reporte CSV" }).click();
  expect(deleteRequests).toBe(0);

  page.once("dialog", (dialog) => dialog.accept());
  await page.getByRole("button", { name: "Borrar reporte CSV" }).click();
  await expect(page.getByText("Aún no hay reportes")).toBeVisible();
  expect(deleteRequests).toBe(1);
  const staleListResponse = page.waitForResponse((response) =>
    response.url().endsWith("/api/v1/jobs") && response.request().method() === "GET" && response.ok(),
  );
  finishStaleRefresh();
  await staleListResponse;
  await page.evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
  await expect(page.getByText("Aún no hay reportes")).toBeVisible();
});
