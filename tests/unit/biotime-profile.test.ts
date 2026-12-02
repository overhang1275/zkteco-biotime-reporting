import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ connect: vi.fn(), query: vi.fn(), end: vi.fn() }));
vi.mock("pg", () => ({
  Client: class {
    connect() { return mocks.connect(); }
    query(text: string, values?: unknown[]) { return mocks.query(text, values); }
    end() { return mocks.end(); }
  },
  Pool: class {},
}));

import { inspectReadOnlyProfile } from "../../src/server/biotime/pool";
import { requiredBioTimeColumns } from "../../src/server/biotime/schema";

const config = { host: "127.0.0.1", port: 5432, databaseName: "biotime", schemaName: "public", username: "admin", password: "secret", sslMode: "disable" };

beforeEach(() => {
  vi.stubEnv("NODE_ENV", "production");
  vi.stubEnv("BIOTIME_ALLOW_SUPERUSER", "true");
  mocks.connect.mockResolvedValue(undefined);
  mocks.end.mockResolvedValue(undefined);
  mocks.query.mockImplementation(async (text: string) => {
    if (text.includes("FROM pg_roles r")) return { rows: [{ superuser: true, connectDatabase: true }] };
    if (text.includes("information_schema.columns")) {
      return { rows: Object.entries(requiredBioTimeColumns).flatMap(([table_name, columns]) =>
        Object.entries(columns).map(([column_name, types]) => ({ table_name, column_name, udt_name: types[0] }))) };
    }
    if (text.includes("current_setting('server_version')")) return { rows: [{ version: "16.2" }] };
    if (text.includes("SHOW TimeZone")) return { rows: [{ timezone: "America/Mexico_City" }] };
    return { rows: [] };
  });
});

afterEach(() => {
  vi.clearAllMocks();
  vi.unstubAllEnvs();
});

describe("BioTime runtime profile", () => {
  it("allows an explicitly enabled superuser while validating schema in a read-only transaction", async () => {
    await expect(inspectReadOnlyProfile(config)).resolves.toMatchObject({ databaseVersion: "16.2" });
    expect(mocks.query.mock.calls[0][0]).toBe("BEGIN READ ONLY");
    expect(mocks.query.mock.calls.some(([sql]) => String(sql).includes("has_schema_privilege"))).toBe(false);
  });
});
