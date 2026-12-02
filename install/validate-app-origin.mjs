import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

export function validateAppOrigin(value) {
  let url;
  try {
    url = new URL(value);
  } catch {
    throw new Error("El origen debe ser una URL HTTPS válida.");
  }

  if (url.protocol !== "https:" || url.origin !== value || url.username || url.password) {
    throw new Error("Usa solo el origen HTTPS, por ejemplo https://reportes.empresa.mx:8443.");
  }
  return url.origin;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    console.log(validateAppOrigin(process.argv[2] ?? ""));
  } catch (error) {
    console.error(error instanceof Error ? error.message : "Origen inválido.");
    process.exitCode = 1;
  }
}
