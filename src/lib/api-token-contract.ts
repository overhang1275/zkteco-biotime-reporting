export const apiTokenScopes = ["departments:read", "employees:read", "attendance:read"] as const;
export type ApiTokenScope = (typeof apiTokenScopes)[number];
export type ApiTokenPrincipal = { kind: "integration"; id: string; scopes: ApiTokenScope[] };
export type ApiTokenRecord = {
  id: string;
  label: string;
  publicPrefix: string;
  scopes: ApiTokenScope[];
  createdAt: number;
  expiresAt: number | null;
  revokedAt: number | null;
};
