import { Client } from "pg";
import { z } from "zod";

export const biotimeConnectionSchema = z.object({
  host: z.string().trim().min(1).max(253).refine((value) => !/[\s/\\@]/.test(value), "Indica un host válido."),
  port: z.coerce.number().int().min(1).max(65_535),
  databaseName: z.string().trim().min(1).max(63),
  schemaName: z.string().trim().min(1).max(63).regex(/^[A-Za-z_][A-Za-z0-9_]*$/, "El esquema debe ser un identificador PostgreSQL simple."),
  username: z.string().trim().min(1).max(128),
  password: z.string().min(1).max(512),
  sslMode: z.enum(["disable", "verify"]),
});

export type BioTimeConnectionInput = z.infer<typeof biotimeConnectionSchema>;
export type BioTimeDepartment = { id: string; name: string };
export type BioTimeInspection = { databaseVersion: string; departments: BioTimeDepartment[]; tables: string[] };

const requiredColumns = {
  personnel_department: ["id", "dept_name"],
  personnel_employee: ["id", "emp_code", "first_name", "last_name", "department_id", "position_id"],
  personnel_position: ["id", "position_name"],
  iclock_transaction: ["emp_id", "punch_time", "terminal_alias"],
} as const;

function quoteIdentifier(value: string): string {
  if (!/^[A-Za-z_][A-Za-z0-9_]{0,62}$/.test(value)) throw new Error("El esquema configurado no es válido.");
  return `"${value}"`;
}

export class BioTimeSetupError extends Error {}

export function isBioTimeSuperuserAllowed(): boolean {
  return process.env.BIOTIME_ALLOW_SUPERUSER === "true" ||
    (process.env.NODE_ENV !== "production" && process.env.BIOTIME_ALLOW_SUPERUSER_SETUP === "true");
}

export async function inspectBioTime(rawConfig: unknown): Promise<BioTimeInspection> {
  const config = biotimeConnectionSchema.parse(rawConfig);
  const schema = quoteIdentifier(config.schemaName);
  const client = new Client({
    host: config.host,
    port: config.port,
    database: config.databaseName,
    user: config.username,
    password: config.password,
    ssl: config.sslMode === "verify",
    connectionTimeoutMillis: 5_000,
    statement_timeout: 5_000,
    query_timeout: 7_000,
    application_name: "zkteco-biotime-reporting-setup",
  });

  try {
    await client.connect();
    await client.query("BEGIN READ ONLY");
    const { rows: versionRows } = await client.query<{ version: string }>("SELECT current_setting('server_version') AS version");
    const { rows: columnRows } = await client.query<{ table_name: string; column_name: string }>(
      "SELECT table_name, column_name FROM information_schema.columns WHERE table_schema = $1 AND table_name = ANY($2::text[])",
      [config.schemaName, Object.keys(requiredColumns)],
    );
    const { rows: roleRows } = await client.query<{ rolsuper: boolean }>("SELECT rolsuper FROM pg_roles WHERE rolname = current_user");

    const available = new Map<string, Set<string>>();
    for (const column of columnRows) {
      const columns = available.get(column.table_name) ?? new Set<string>();
      columns.add(column.column_name);
      available.set(column.table_name, columns);
    }
    const missing = Object.entries(requiredColumns).flatMap(([table, columns]) => {
      const found = available.get(table);
      return [
        ...(!found ? [`${table} (tabla)`] : []),
        ...columns.filter((column) => !found?.has(column)).map((column) => `${table}.${column}`),
      ];
    });
    if (missing.length) throw new BioTimeSetupError(`El esquema BioTime no coincide. Faltan: ${missing.join(", ")}.`);

    const isSuperuser = roleRows[0]?.rolsuper ?? false;
    if (isSuperuser && !isBioTimeSuperuserAllowed()) {
      throw new BioTimeSetupError("Usa una cuenta BioTime que no sea superusuario.");
    }
    if (!isSuperuser) {
      const { rows: schemaPrivileges } = await client.query<{ allowed: boolean }>(
        "SELECT has_schema_privilege(current_user, $1, 'CREATE') AS allowed",
        [config.schemaName],
      );
      const allowPublicCreate = process.env.NODE_ENV !== "production" && process.env.BIOTIME_ALLOW_PUBLIC_SCHEMA_CREATE_SETUP === "true";
      if (schemaPrivileges[0]?.allowed && !allowPublicCreate) throw new BioTimeSetupError("La cuenta puede crear objetos en el esquema BioTime. Usa una cuenta de solo lectura.");
      const writePrivileges = ["INSERT", "UPDATE", "DELETE", "TRUNCATE"];
      for (const table of Object.keys(requiredColumns)) {
        const relation = `${schema}.${quoteIdentifier(table)}`;
        const { rows } = await client.query<{ privilege: string; allowed: boolean }>(
          "SELECT privilege, has_table_privilege(current_user, to_regclass($1), privilege) AS allowed FROM unnest($2::text[]) AS privilege",
          [relation, writePrivileges],
        );
        if (rows.some((row) => row.allowed)) {
          throw new BioTimeSetupError(`La cuenta tiene permisos de escritura en ${table}. Configura una cuenta de solo lectura.`);
        }
        const { rows: columnPrivileges } = await client.query<{ insert_allowed: boolean; update_allowed: boolean }>(
          "SELECT has_any_column_privilege(current_user, to_regclass($1), 'INSERT') AS insert_allowed, has_any_column_privilege(current_user, to_regclass($1), 'UPDATE') AS update_allowed",
          [relation],
        );
        if (columnPrivileges[0]?.insert_allowed || columnPrivileges[0]?.update_allowed) {
          throw new BioTimeSetupError(`La cuenta tiene permisos de escritura por columna en ${table}. Configura una cuenta de solo lectura.`);
        }
      }
    }

    const { rows: departments } = await client.query<{ id: string; name: string }>(
      `SELECT "id"::text AS id, "dept_name" AS name FROM ${schema}."personnel_department" ORDER BY "dept_name", "id"`,
    );
    await client.query("COMMIT");
    return {
      databaseVersion: versionRows[0]?.version ?? "desconocida",
      departments: departments.map((department) => ({ id: department.id, name: department.name })),
      tables: Object.keys(requiredColumns),
    };
  } catch (error) {
    await client.query("ROLLBACK").catch(() => undefined);
    if (error instanceof BioTimeSetupError || error instanceof z.ZodError) throw error;
    throw new BioTimeSetupError("No se pudo conectar o validar el esquema BioTime. Revisa el host, credenciales, TLS y permisos.");
  } finally {
    await client.end().catch(() => undefined);
  }
}
