import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ connect: vi.fn(), query: vi.fn(), end: vi.fn() }));
vi.mock("pg", () => ({
  Client: class {
    connect() { return mocks.connect(); }
    query(text: string, values?: unknown[]) { return mocks.query(text, values); }
    end() { return mocks.end(); }
  },
}));

import { BioTimeSetupError, inspectBioTime } from "../../src/server/biotime/setup-connection";

const config = { host: "127.0.0.1", port: 5432, databaseName: "biotime", schemaName: "public", username: "reader", password: "secret", sslMode: "disable" };
const requiredColumns = {
  personnel_department: ["id", "dept_name"],
  personnel_employee: ["id", "emp_code", "first_name", "last_name", "department_id", "position_id"],
  personnel_position: ["id", "position_name"],
  iclock_transaction: ["emp_id", "punch_time", "terminal_alias"],
};

function successfulQueries() {
  mocks.query.mockImplementation(async (text: string) => {
    if (text === "SELECT current_setting('server_version') AS version") return { rows: [{ version: "16.2" }] };
    if (text.includes("information_schema.columns")) return { rows: Object.entries(requiredColumns).flatMap(([table_name, columns]) => columns.map((column_name) => ({ table_name, column_name }))) };
    if (text.includes("pg_roles")) return { rows: [{ rolsuper: false }] };
    if (text.includes("has_table_privilege")) return { rows: [{ privilege: "INSERT", allowed: false }, { privilege: "UPDATE", allowed: false }, { privilege: "DELETE", allowed: false }, { privilege: "TRUNCATE", allowed: false }] };
    if (text.includes('"personnel_department"')) return { rows: [{ id: "00017", name: "Operación" }] };
    return { rows: [] };
  });
}

afterEach(() => {
  vi.clearAllMocks();
  vi.unstubAllEnvs();
});
beforeEach(() => {
  mocks.connect.mockResolvedValue(undefined);
  mocks.end.mockResolvedValue(undefined);
});

describe("BioTime setup connection", () => {
  it("checks required tables and read-only permissions in a read-only transaction", async () => {
    successfulQueries();
    const result = await inspectBioTime(config);

    expect(result).toEqual({ databaseVersion: "16.2", departments: [{ id: "00017", name: "Operación" }], tables: Object.keys(requiredColumns) });
    expect(mocks.query.mock.calls[0][0]).toBe("BEGIN READ ONLY");
    expect(mocks.query.mock.calls.some(([sql]) => String(sql).trimStart().startsWith("INSERT "))).toBe(false);
    expect(mocks.end).toHaveBeenCalledOnce();
  });

  it("rejects a schema identifier before opening a connection", async () => {
    await expect(inspectBioTime({ ...config, schemaName: 'public"; DROP TABLE x;--' })).rejects.toThrow();
    expect(mocks.connect).not.toHaveBeenCalled();
  });

  it("rejects a BioTime account with effective table write privileges", async () => {
    successfulQueries();
    mocks.query.mockImplementation(async (text: string) => {
      if (text.includes("has_table_privilege")) return { rows: [{ privilege: "UPDATE", allowed: true }] };
      if (text === "SELECT current_setting('server_version') AS version") return { rows: [{ version: "16.2" }] };
      if (text.includes("information_schema.columns")) return { rows: Object.entries(requiredColumns).flatMap(([table_name, columns]) => columns.map((column_name) => ({ table_name, column_name }))) };
      if (text.includes("pg_roles")) return { rows: [{ rolsuper: false }] };
      return { rows: [] };
    });

    await expect(inspectBioTime(config)).rejects.toThrow(BioTimeSetupError);
    await expect(inspectBioTime(config)).rejects.toThrow(/solo lectura/i);
  });

  it("allows inherited schema CREATE only with the local override and no table write privileges", async () => {
    vi.stubEnv("BIOTIME_ALLOW_PUBLIC_SCHEMA_CREATE_SETUP", "true");
    mocks.query.mockImplementation(async (text: string) => {
      if (text === "SELECT current_setting('server_version') AS version") return { rows: [{ version: "16.2" }] };
      if (text.includes("information_schema.columns")) return { rows: Object.entries(requiredColumns).flatMap(([table_name, columns]) => columns.map((column_name) => ({ table_name, column_name }))) };
      if (text.includes("pg_roles")) return { rows: [{ rolsuper: false }] };
      if (text.includes("has_schema_privilege")) return { rows: [{ allowed: true }] };
      if (text.includes("has_table_privilege")) return { rows: ["INSERT", "UPDATE", "DELETE", "TRUNCATE"].map((privilege) => ({ privilege, allowed: false })) };
      if (text.includes("has_any_column_privilege")) return { rows: [{ insert_allowed: false, update_allowed: false }] };
      if (text.includes('"personnel_department"')) return { rows: [{ id: "00017", name: "Operación" }] };
      return { rows: [] };
    });

    const result = await inspectBioTime(config);

    expect(result.departments).toEqual([{ id: "00017", name: "Operación" }]);
  });

  it("rejects a superuser by default", async () => {
    vi.stubEnv("BIOTIME_ALLOW_SUPERUSER_SETUP", "false");
    successfulQueries();
    mocks.query.mockImplementation(async (text: string) => {
      if (text === "SELECT current_setting('server_version') AS version") return { rows: [{ version: "16.2" }] };
      if (text.includes("information_schema.columns")) return { rows: Object.entries(requiredColumns).flatMap(([table_name, columns]) => columns.map((column_name) => ({ table_name, column_name }))) };
      if (text.includes("pg_roles")) return { rows: [{ rolsuper: true }] };
      return { rows: [] };
    });

    await expect(inspectBioTime(config)).rejects.toThrow(/superusuario/i);
  });

  it("never allows the temporary superuser option in production", async () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("BIOTIME_ALLOW_SUPERUSER_SETUP", "true");
    successfulQueries();
    mocks.query.mockImplementation(async (text: string) => {
      if (text === "SELECT current_setting('server_version') AS version") return { rows: [{ version: "16.2" }] };
      if (text.includes("information_schema.columns")) return { rows: Object.entries(requiredColumns).flatMap(([table_name, columns]) => columns.map((column_name) => ({ table_name, column_name }))) };
      if (text.includes("pg_roles")) return { rows: [{ rolsuper: true }] };
      return { rows: [] };
    });

    await expect(inspectBioTime(config)).rejects.toThrow(/superusuario/i);
  });

  it("allows a superuser only when temporary setup access is explicitly enabled", async () => {
    vi.stubEnv("BIOTIME_ALLOW_SUPERUSER_SETUP", "true");
    successfulQueries();
    mocks.query.mockImplementation(async (text: string) => {
      if (text === "SELECT current_setting('server_version') AS version") return { rows: [{ version: "16.2" }] };
      if (text.includes("information_schema.columns")) return { rows: Object.entries(requiredColumns).flatMap(([table_name, columns]) => columns.map((column_name) => ({ table_name, column_name }))) };
      if (text.includes("pg_roles")) return { rows: [{ rolsuper: true }] };
      if (text.includes('"personnel_department"')) return { rows: [{ id: "00017", name: "Operación" }] };
      return { rows: [] };
    });

    const result = await inspectBioTime(config);

    expect(result.departments).toEqual([{ id: "00017", name: "Operación" }]);
    expect(mocks.query.mock.calls.map(([sql]) => String(sql))).not.toContainEqual(expect.stringContaining("has_schema_privilege"));
    expect(mocks.query.mock.calls[0][0]).toBe("BEGIN READ ONLY");
  });

  it("allows production superuser setup only with the explicit override", async () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("BIOTIME_ALLOW_SUPERUSER", "true");
    successfulQueries();
    mocks.query.mockImplementation(async (text: string) => {
      if (text === "SELECT current_setting('server_version') AS version") return { rows: [{ version: "16.2" }] };
      if (text.includes("information_schema.columns")) return { rows: Object.entries(requiredColumns).flatMap(([table_name, columns]) => columns.map((column_name) => ({ table_name, column_name }))) };
      if (text.includes("pg_roles")) return { rows: [{ rolsuper: true }] };
      if (text.includes('"personnel_department"')) return { rows: [{ id: "1", name: "Departamento" }] };
      return { rows: [] };
    });

    await expect(inspectBioTime(config)).resolves.toMatchObject({ departments: [{ id: "1", name: "Departamento" }] });
  });
});
