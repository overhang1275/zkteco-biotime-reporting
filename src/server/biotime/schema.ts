import { z } from "zod";
export const requiredBioTimeColumns: Record<string, Record<string, readonly string[]>> = {
  personnel_department: { id: ["int2", "int4", "int8"], dept_name: ["varchar", "text"] },
  personnel_employee: {
    id: ["int2", "int4", "int8"],
    emp_code: ["int2", "int4", "int8", "varchar", "text"],
    first_name: ["varchar", "text"],
    last_name: ["varchar", "text"],
    department_id: ["int2", "int4", "int8"],
    position_id: ["int2", "int4", "int8"],
  },
  personnel_position: { id: ["int2", "int4", "int8"], position_name: ["varchar", "text"] },
  iclock_transaction: {
    emp_id: ["int2", "int4", "int8"],
    punch_time: ["timestamptz"],
    terminal_alias: ["varchar", "text"],
  },
} as const;

export type BioTimeSchemaProfile = {
  databaseVersion: string;
  columns: Record<string, string>;
  transactionTimezone: string;
  sourceId: string;
};

export function quoteBioTimeSchema(value: string): string {
  if (!/^[A-Za-z_][A-Za-z0-9_]{0,62}$/.test(value)) throw new Error("El esquema BioTime no es válido.");
  return `"${value}"`;
}

export const employeeSearchSchema = z.object({
  q: z.string().trim().max(120).optional(),
  departmentId: z.string().min(1).max(128).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(25),
  offset: z.coerce.number().int().min(0).max(100_000).default(0),
}).strict();
