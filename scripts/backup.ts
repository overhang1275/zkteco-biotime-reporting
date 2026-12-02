import { resolve } from "node:path";
import { createBackup } from "../src/server/database/backup.js";
import { readCredentialEncryptionKey } from "../src/server/security/encryption.js";

function option(name: string): string | undefined {
  const index = process.argv.indexOf(name);
  if (index < 0) return undefined;
  const value = process.argv[index + 1];
  if (!value || value.startsWith("--")) throw new Error(`Falta el valor de ${name}.`);
  return value;
}

async function main(): Promise<void> {
  const outputDirectory = option("--output");
  if (!outputDirectory) throw new Error("Uso: npm run backup -- --output <directorio> [--include-reports].");
  if (process.argv.filter((value) => value === "--output").length !== 1 || process.argv.filter((value) => value === "--include-reports").length > 1) {
    throw new Error("Las opciones están repetidas.");
  }
  if (process.argv.some((value) => value.startsWith("--") && !["--output", "--include-reports"].includes(value))) {
    throw new Error("Opción desconocida.");
  }
  const manifest = await createBackup({
    sourceDataDirectory: resolve(process.env.DATA_DIR ?? "./data"),
    outputDirectory: resolve(outputDirectory),
    encryptionKey: process.env.CREDENTIAL_ENCRYPTION_KEY ? readCredentialEncryptionKey() : undefined,
    includeReports: process.argv.includes("--include-reports"),
  });
  console.info(`Respaldo verificado: ${resolve(outputDirectory)} (${manifest.files.length} archivos).`);
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : "No se pudo crear el respaldo.");
  process.exitCode = 1;
});
