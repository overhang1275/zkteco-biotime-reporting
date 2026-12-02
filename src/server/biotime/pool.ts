import { createHash } from "node:crypto";
import { Client, Pool, type PoolClient } from "pg";
import type { Database as SqliteDatabase } from "better-sqlite3";
import { z } from "zod";
import { decryptSecret } from "../security/encryption";
import { getAppDatabase } from "../database/app-database";
import { requiredBioTimeColumns, quoteBioTimeSchema, type BioTimeSchemaProfile } from "./schema";
import { biotimeConnectionSchema, isBioTimeSuperuserAllowed } from "./setup-connection";

type ConnectionRow = {
  host: string;
  port: number;
  database_name: string;
  schema_name: string;
  username: string;
  password_encrypted_json: string;
  ssl_mode: "disable" | "verify";
};

type BioTimeRuntimeProfile = { pool: Pool; schema: string; sourceId: string; fingerprint: string };
type CachedPool = BioTimeRuntimeProfile;
const poolGlobal = globalThis as typeof globalThis & { __bioTimeRuntimePool?: CachedPool };

export class BioTimeUnavailableError extends Error {
  constructor() {
    super("No fue posible consultar BioTime.");
  }
}

function sourceId(row: ConnectionRow): string {
  return createHash("sha256").update(`${row.host}\0${row.port}\0${row.database_name}\0${row.schema_name}`).digest("hex");
}

export function getBioTimeSourceId(database = getAppDatabase()): string {
  const row = database.prepare(`
    SELECT host, port, database_name, schema_name
    FROM biotime_connection WHERE id = 1
  `).get() as Pick<ConnectionRow, "host" | "port" | "database_name" | "schema_name"> | undefined;
  if (!row) throw new Error("La conexión a BioTime no está configurada.");
  return sourceId({ ...row, username: "", password_encrypted_json: "", ssl_mode: "disable" });
}

function readConnection(database: SqliteDatabase): { config: ReturnType<typeof biotimeConnectionSchema.parse>; fingerprint: string; sourceId: string } {
  const row = database.prepare(`
    SELECT host, port, database_name, schema_name, username, password_encrypted_json, ssl_mode
    FROM biotime_connection WHERE id = 1
  `).get() as ConnectionRow | undefined;
  if (!row) throw new Error("La conexión a BioTime no está configurada.");

  const encrypted = z.object({
    keyId: z.string().min(1), nonce: z.string().min(1), ciphertext: z.string(), tag: z.string().min(1),
  }).strict().parse(JSON.parse(row.password_encrypted_json));
  const password = decryptSecret(encrypted);
  const config = biotimeConnectionSchema.parse({
    host: row.host,
    port: row.port,
    databaseName: row.database_name,
    schemaName: row.schema_name,
    username: row.username,
    password,
    sslMode: row.ssl_mode,
  });
  return {
    config,
    sourceId: sourceId(row),
    fingerprint: createHash("sha256").update(JSON.stringify({ ...config, password })).digest("hex"),
  };
}

export function getBioTimeProfile(database = getAppDatabase()): BioTimeRuntimeProfile {
  const { config, fingerprint, sourceId: currentSourceId } = readConnection(database);
  const current = poolGlobal.__bioTimeRuntimePool;
  if (current?.fingerprint === fingerprint) return current;

  const pool = new Pool({
    host: config.host,
    port: config.port,
    database: config.databaseName,
    user: config.username,
    password: config.password,
    ssl: config.sslMode === "verify" ? { rejectUnauthorized: true } : false,
    max: 4,
    connectionTimeoutMillis: 3_000,
    idleTimeoutMillis: 30_000,
    statement_timeout: 5_000,
    query_timeout: 7_000,
    application_name: "zkteco-biotime-reporting",
    options: "-c default_transaction_read_only=on",
  });
  const next = { pool, schema: quoteBioTimeSchema(config.schemaName), sourceId: currentSourceId, fingerprint };
  poolGlobal.__bioTimeRuntimePool = next;
  if (current) void current.pool.end().catch(() => undefined);
  return next;
}

export async function closeBioTimePool(): Promise<void> {
  const current = poolGlobal.__bioTimeRuntimePool;
  delete poolGlobal.__bioTimeRuntimePool;
  if (current) await current.pool.end();
}

export async function withReadOnlyBioTime<T>(
  operation: (client: PoolClient, profile: BioTimeRuntimeProfile) => Promise<T>,
  database = getAppDatabase(),
): Promise<T> {
  const profile = getBioTimeProfile(database);
  let client: PoolClient;
  try {
    client = await profile.pool.connect();
  } catch {
    throw new BioTimeUnavailableError();
  }
  let transactionStarted = false;
  try {
    await client.query("BEGIN READ ONLY");
    transactionStarted = true;
    const state = await client.query<{ transaction_read_only: "on" | "off" }>("SHOW transaction_read_only");
    if (state.rows[0]?.transaction_read_only !== "on") throw new Error("BioTime no confirmó la transacción de solo lectura.");
    const result = await operation(client, profile);
    await client.query("COMMIT");
    transactionStarted = false;
    return result;
  } catch (error) {
    if (error instanceof BioTimeUnavailableError) throw error;
    if (error && typeof error === "object" && "code" in error) throw new BioTimeUnavailableError();
    throw error;
  } finally {
    if (transactionStarted) await client.query("ROLLBACK").catch(() => undefined);
    client.release();
  }
}

export async function inspectReadOnlyProfile(rawConfig: unknown): Promise<BioTimeSchemaProfile> {
  const config = biotimeConnectionSchema.parse(rawConfig);
  const schema = quoteBioTimeSchema(config.schemaName);
  const client = new Client({
    host: config.host,
    port: config.port,
    database: config.databaseName,
    user: config.username,
    password: config.password,
    ssl: config.sslMode === "verify" ? { rejectUnauthorized: true } : false,
    connectionTimeoutMillis: 5_000,
    statement_timeout: 5_000,
    query_timeout: 7_000,
    application_name: "zkteco-biotime-reporting-profile-check",
    options: "-c default_transaction_read_only=on",
  });

  try {
    await client.connect();
    await client.query("BEGIN READ ONLY");
    const { rows: roleRows } = await client.query<{
      superuser: boolean; bypassRls: boolean; createDatabase: boolean; createRole: boolean; replication: boolean;
      roleMembership: boolean; connectDatabase: boolean;
    }>(`
      SELECT r.rolsuper AS "superuser", r.rolbypassrls AS "bypassRls", r.rolcreatedb AS "createDatabase",
        r.rolcreaterole AS "createRole", r.rolreplication AS "replication",
        has_database_privilege(current_user, current_database(), 'CONNECT') AS "connectDatabase",
        EXISTS (SELECT 1 FROM pg_roles granted WHERE granted.oid <> r.oid AND pg_has_role(r.oid, granted.oid, 'MEMBER')) AS "roleMembership"
      FROM pg_roles r WHERE r.rolname = current_user
    `);
    const isSuperuser = roleRows[0]?.superuser ?? false;
    if (!roleRows[0] || !roleRows[0].connectDatabase) {
      throw new Error("La cuenta configurada no cumple el perfil de solo lectura.");
    }
    if (isSuperuser ? !isBioTimeSuperuserAllowed() : roleRows[0].bypassRls || roleRows[0].createDatabase || roleRows[0].createRole || roleRows[0].replication || roleRows[0].roleMembership) {
      throw new Error("La cuenta configurada no cumple el perfil de solo lectura.");
    }
    if (!isSuperuser) {
      const { rows: createSchemas } = await client.query<{ schema_name: string }>(`
        SELECT nspname AS schema_name FROM pg_namespace
        WHERE has_schema_privilege(current_user, oid, 'CREATE')
      `);
      if (createSchemas.length) throw new Error("La cuenta puede crear objetos en esquemas BioTime.");
      const { rows: schemaUsage } = await client.query<{ allowed: boolean }>(
        "SELECT has_schema_privilege(current_user, $1, 'USAGE') AS allowed", [config.schemaName],
      );
      if (!schemaUsage[0]?.allowed) throw new Error("La cuenta no puede utilizar el esquema BioTime.");
      const { rows: databasePrivileges } = await client.query<{ allowed: boolean }>(`
        SELECT has_database_privilege(current_user, current_database(), 'CREATE') AS allowed
      `);
      if (databasePrivileges[0]?.allowed) throw new Error("La cuenta puede crear esquemas o bases de datos.");

      const { rows: writableRelations } = await client.query<{ relation_name: string; writable: boolean }>(`
        SELECT format('%I.%I', n.nspname, c.relname) AS relation_name,
          CASE WHEN c.relkind = 'S' THEN
            has_sequence_privilege(current_user, c.oid, 'USAGE') OR has_sequence_privilege(current_user, c.oid, 'UPDATE')
          ELSE
            has_table_privilege(current_user, c.oid, 'INSERT') OR has_table_privilege(current_user, c.oid, 'UPDATE') OR
            has_table_privilege(current_user, c.oid, 'DELETE') OR has_table_privilege(current_user, c.oid, 'TRUNCATE') OR
            has_table_privilege(current_user, c.oid, 'REFERENCES') OR has_table_privilege(current_user, c.oid, 'TRIGGER') OR
            EXISTS (
              SELECT 1 FROM pg_attribute a WHERE a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped AND
                (has_column_privilege(current_user, c.oid, a.attnum, 'INSERT') OR has_column_privilege(current_user, c.oid, a.attnum, 'UPDATE'))
            )
          END AS writable
        FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE c.relkind IN ('r', 'p', 'v', 'm', 'f', 'S') AND n.nspname NOT IN ('pg_catalog', 'information_schema')
      `);
      if (writableRelations.some((relation) => relation.writable)) throw new Error("La cuenta tiene privilegios de escritura sobre objetos BioTime.");
    }

    const { rows: columns } = await client.query<{ table_name: string; column_name: string; udt_name: string }>(`
      SELECT table_name, column_name, udt_name
      FROM information_schema.columns
      WHERE table_schema = $1 AND table_name = ANY($2::text[])
    `, [config.schemaName, Object.keys(requiredBioTimeColumns)]);
    const columnTypes = new Map(columns.map((column) => [`${column.table_name}.${column.column_name}`, column.udt_name]));
    const missingOrUnsupported: string[] = [];
    for (const [table, required] of Object.entries(requiredBioTimeColumns)) {
      for (const [column, supportedTypes] of Object.entries(required)) {
        const actual = columnTypes.get(`${table}.${column}`);
        if (!actual || !supportedTypes.includes(actual)) missingOrUnsupported.push(`${table}.${column}`);
      }
    }
    if (missingOrUnsupported.length) throw new Error(`El esquema BioTime no coincide: ${missingOrUnsupported.join(", ")}.`);

    if (!isSuperuser) {
      const writePrivileges = ["INSERT", "UPDATE", "DELETE", "TRUNCATE", "REFERENCES", "TRIGGER"];
      for (const table of Object.keys(requiredBioTimeColumns)) {
        const relation = `${schema}."${table}"`;
        const { rows: tablePrivileges } = await client.query<{ privilege: string; allowed: boolean }>(`
          SELECT privilege, has_table_privilege(current_user, to_regclass($1), privilege) AS allowed
          FROM unnest($2::text[]) AS privilege
        `, [relation, writePrivileges]);
        const { rows: columnPrivileges } = await client.query<{ insertAllowed: boolean; updateAllowed: boolean }>(`
          SELECT has_any_column_privilege(current_user, to_regclass($1), 'INSERT') AS "insertAllowed",
            has_any_column_privilege(current_user, to_regclass($1), 'UPDATE') AS "updateAllowed"
        `, [relation]);
        const canSelect = (await client.query<{ allowed: boolean }>(
          "SELECT has_table_privilege(current_user, to_regclass($1), 'SELECT') AS allowed", [relation],
        )).rows[0]?.allowed;
        if (!canSelect || tablePrivileges.some((privilege) => privilege.allowed) || columnPrivileges[0]?.insertAllowed || columnPrivileges[0]?.updateAllowed) {
          throw new Error(`La cuenta no es de solo lectura en ${table}.`);
        }
      }
    }

    const [{ rows: versionRows }, { rows: timezoneRows }] = await Promise.all([
      client.query<{ version: string }>("SELECT current_setting('server_version') AS version"),
      client.query<{ timezone: string }>("SHOW TimeZone"),
    ]);
    await client.query("COMMIT");
    return {
      databaseVersion: versionRows[0]?.version ?? "desconocida",
      columns: Object.fromEntries(columnTypes),
      transactionTimezone: timezoneRows[0]?.timezone ?? "desconocida",
      sourceId: createHash("sha256").update(`${config.host}\0${config.port}\0${config.databaseName}\0${config.schemaName}`).digest("hex"),
    };
  } catch (error) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw error;
  } finally {
    await client.end().catch(() => undefined);
  }
}
