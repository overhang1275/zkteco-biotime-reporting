import { resolve } from "node:path";
import { restoreBackup } from "../src/server/database/backup.js";
import { readCredentialEncryptionKey } from "../src/server/security/encryption.js";

function option(name: string): string | undefined {
  const index = process.argv.indexOf(name);
  if (index < 0) return undefined;
  const value = process.argv[index + 1];
  if (!value || value.startsWith("--")) throw new Error(`Falta el valor de ${name}.`);
  return value;
}

async function main(): Promise<void> {
  const backupDirectory = option("--backup");
  const destinationDataDirectory = option("--destination");
  if (!backupDirectory || !destinationDataDirectory) {
    throw new Error("Uso: npm run restore -- --backup <directorio> --destination <directorio-vacío>.");
  }
  if (process.argv.filter((value) => value === "--backup").length !== 1 || process.argv.filter((value) => value === "--destination").length !== 1) {
    throw new Error("Las opciones están repetidas.");
  }
  if (process.argv.some((value) => value.startsWith("--") && !["--backup", "--destination"].includes(value))) {
    throw new Error("Opción desconocida.");
  }
  const manifest = await restoreBackup({
    backupDirectory: resolve(backupDirectory),
    destinationDataDirectory: resolve(destinationDataDirectory),
    encryptionKey: process.env.CREDENTIAL_ENCRYPTION_KEY ? readCredentialEncryptionKey() : undefined,
  });
  console.info(`Restauración verificada en ${resolve(destinationDataDirectory)} (versión ${manifest.applicationVersion}, esquema ${manifest.schemaVersion}).`);
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : "No se pudo restaurar el respaldo.");
  process.exitCode = 1;
});
