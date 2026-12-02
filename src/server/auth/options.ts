import type { Database as SqliteDatabase } from "better-sqlite3";
import CredentialsProvider from "next-auth/providers/credentials";
import type { NextAuthOptions } from "next-auth";
import { z } from "zod";
import { getAppDatabase } from "../database/app-database";
import { readRequiredSecret } from "../security/environment";
import { authenticateCredentials } from "./credentials";
import { findActiveSessionUser } from "./session";

const credentialsSchema = z.object({
  login: z.string().trim().min(3).max(120),
  password: z.string().min(1).max(256),
});

export function createAuthOptions(database: SqliteDatabase, authSecret: string): NextAuthOptions {
  if (Buffer.byteLength(authSecret, "utf8") < 32) throw new Error("AUTH_SECRET debe contener al menos 32 bytes.");

  return {
    secret: authSecret,
    useSecureCookies: process.env.NODE_ENV === "production",
    pages: { signIn: "/login" },
    session: { strategy: "jwt", maxAge: 8 * 60 * 60 },
    jwt: { maxAge: 8 * 60 * 60 },
    providers: [
      CredentialsProvider({
        name: "Acceso local",
        credentials: {
          login: { label: "Usuario o correo", type: "text" },
          password: { label: "Contraseña", type: "password" },
        },
        async authorize(rawCredentials) {
          const parsed = credentialsSchema.safeParse(rawCredentials);
          if (!parsed.success) return null;
          const user = await authenticateCredentials(database, parsed.data.login, parsed.data.password, authSecret);
          if (!user) return null;
          return { id: user.id, name: user.displayName, role: user.role, sessionVersion: user.sessionVersion };
        },
      }),
    ],
    callbacks: {
      async jwt({ token, user }) {
        if (user?.id && Number.isSafeInteger(user.sessionVersion)) {
          token.sub = user.id;
          token.sessionVersion = user.sessionVersion;
        }
        return token;
      },
      async session({ session, token }) {
        if (!token.sub || !Number.isSafeInteger(token.sessionVersion)) {
          session.user = undefined;
          return session;
        }

        const user = findActiveSessionUser(database, token.sub, token.sessionVersion as number);
        if (!user) {
          session.user = undefined;
          return session;
        }

        session.user = {
          id: user.id,
          name: user.displayName,
          role: user.role,
          sessionVersion: user.sessionVersion,
        };
        return session;
      },
    },
  };
}

let cachedOptions: NextAuthOptions | undefined;

export function getAuthOptions(): NextAuthOptions {
  if (!cachedOptions) cachedOptions = createAuthOptions(getAppDatabase(), readRequiredSecret("AUTH_SECRET"));
  return cachedOptions;
}
