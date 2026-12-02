export type Role = "admin" | "operator" | "viewer";

export type Permission =
  | "attendance:read"
  | "reports:create"
  | "reports:read:own"
  | "users:manage"
  | "settings:manage"
  | "templates:manage"
  | "templates:read"
  | "assets:manage"
  | "audit:read";

const rolePermissions = {
  admin: [
    "attendance:read",
    "reports:create",
    "reports:read:own",
    "users:manage",
    "settings:manage",
    "templates:manage",
    "templates:read",
    "assets:manage",
    "audit:read",
  ],
  operator: ["attendance:read", "reports:create", "reports:read:own", "templates:read"],
  viewer: ["attendance:read"],
} as const satisfies Record<Role, readonly Permission[]>;

export function hasPermission(role: Role, permission: Permission): boolean {
  return rolePermissions[role].some((candidate) => candidate === permission);
}
