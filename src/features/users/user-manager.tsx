"use client";

import { useState, type FormEvent } from "react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Field, FieldDescription, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import type { Role } from "@/server/auth/permissions";

type User = {
  id: string;
  login: string;
  displayName: string;
  role: Role;
  active: boolean;
  createdAt: number;
};

export function UserManager({ initialUsers, currentUserId }: { initialUsers: User[]; currentUserId: string }) {
  const [users, setUsers] = useState(initialUsers);
  const [pendingDeactivation, setPendingDeactivation] = useState<string | null>(null);
  const [message, setMessage] = useState("");
  const [busyUser, setBusyUser] = useState<string | null>(null);
  const [busyCreate, setBusyCreate] = useState(false);

  async function createUser(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const formElement = event.currentTarget;
    setBusyCreate(true);
    setMessage("");
    try {
      const form = new FormData(formElement);
      const response = await fetch("/api/v1/users", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          login: form.get("login"), displayName: form.get("displayName"),
          role: form.get("role"), password: form.get("password"),
        }),
      });
      const result = await response.json() as { user?: User; error?: { message?: string } };
      if (!response.ok || !result.user) throw new Error(result.error?.message ?? "No se pudo crear la cuenta.");
      setUsers((current) => [...current, result.user!].sort((a, b) => a.login.localeCompare(b.login)));
      formElement.reset();
      setMessage("Cuenta creada.");
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "No fue posible conectar con la aplicación.");
    } finally {
      setBusyCreate(false);
    }
  }

  async function updateUser(user: User, changes: { role?: Role; active?: boolean }) {
    setBusyUser(user.id);
    setMessage("");
    try {
      const response = await fetch(`/api/v1/users/${encodeURIComponent(user.id)}`, {
        method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify(changes),
      });
      const result = await response.json() as { user?: User; error?: { message?: string } };
      if (!response.ok || !result.user) throw new Error(result.error?.message ?? "No se pudo actualizar la cuenta.");
      setUsers((current) => current.map((item) => item.id === user.id ? result.user! : item));
      setPendingDeactivation(null);
      setMessage("Cambios guardados. La sesión anterior de esa cuenta quedó invalidada.");
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "No fue posible conectar con la aplicación.");
    } finally {
      setBusyUser(null);
    }
  }

  async function resetPassword(user: User, event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const formElement = event.currentTarget;
    setBusyUser(user.id);
    setMessage("");
    try {
      const password = String(new FormData(formElement).get("newPassword") ?? "");
      const response = await fetch(`/api/v1/users/${encodeURIComponent(user.id)}`, {
        method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ password }),
      });
      const result = await response.json() as { error?: { message?: string } };
      if (!response.ok) throw new Error(result.error?.message ?? "No se pudo restablecer la contraseña.");
      formElement.reset();
      setMessage(`Contraseña restablecida para ${user.login}; sus sesiones anteriores se invalidaron.`);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "No fue posible conectar con la aplicación.");
    } finally {
      setBusyUser(null);
    }
  }

  return (
    <div className="flex flex-col gap-5">
      <header>
        <p className="text-sm font-medium text-muted-foreground">Administración</p>
        <h1 className="mt-1 text-2xl font-semibold tracking-tight">Usuarios</h1>
        <p className="mt-1 text-sm text-muted-foreground">Administra cuentas y permisos para esta instalación.</p>
      </header>

      <Card>
        <CardHeader>
          <CardTitle>Agregar usuario</CardTitle>
          <CardDescription>La contraseña debe tener al menos 12 caracteres y nunca se vuelve a mostrar.</CardDescription>
        </CardHeader>
        <CardContent>
          <form className="flex flex-col gap-4" method="post" onSubmit={createUser}>
            <FieldGroup className="grid gap-4 md:grid-cols-2">
              <Field>
                <FieldLabel htmlFor="user-display-name">Nombre</FieldLabel>
                <Input id="user-display-name" name="displayName" autoComplete="name" maxLength={160} required />
              </Field>
              <Field>
                <FieldLabel htmlFor="user-login">Usuario o correo</FieldLabel>
                <Input id="user-login" name="login" autoComplete="username" minLength={3} maxLength={120} required />
              </Field>
              <Field>
                <FieldLabel htmlFor="user-role">Rol</FieldLabel>
                <NativeSelect id="user-role" name="role" defaultValue="operator">
                  <NativeSelectOption value="admin">Administrador</NativeSelectOption>
                  <NativeSelectOption value="operator">Operador</NativeSelectOption>
                  <NativeSelectOption value="viewer">Consulta</NativeSelectOption>
                </NativeSelect>
              </Field>
              <Field>
                <FieldLabel htmlFor="user-password">Contraseña inicial</FieldLabel>
                <Input id="user-password" name="password" type="password" autoComplete="new-password" minLength={12} maxLength={256} required />
                <FieldDescription>Se guardará como hash y la sesión se podrá iniciar de inmediato.</FieldDescription>
              </Field>
            </FieldGroup>
            <div><Button type="submit" disabled={busyCreate}>{busyCreate ? "Creando…" : "Crear cuenta"}</Button></div>
          </form>
        </CardContent>
      </Card>

      <section aria-labelledby="managed-users-title" className="flex flex-col gap-3">
        <h2 id="managed-users-title" className="text-lg font-semibold">Cuentas ({users.length})</h2>
        <Card>
          <Table>
            <TableHeader>
              <TableRow><TableHead>Usuario</TableHead><TableHead>Rol</TableHead><TableHead>Estado</TableHead><TableHead>Acciones</TableHead></TableRow>
            </TableHeader>
            <TableBody>
              {users.map((user) => {
                const isSelf = user.id === currentUserId;
                const busy = busyUser === user.id;
                return (
                  <TableRow key={user.id}>
                    <TableCell><span className="block font-medium">{user.displayName}</span><span className="text-muted-foreground">{user.login}</span></TableCell>
                    <TableCell>
                      <NativeSelect
                        aria-label={`Rol de ${user.login}`}
                        value={user.role}
                        disabled={busy || isSelf}
                        onChange={(event) => void updateUser(user, { role: event.target.value as Role })}
                      >
                        <NativeSelectOption value="admin">Administrador</NativeSelectOption>
                        <NativeSelectOption value="operator">Operador</NativeSelectOption>
                        <NativeSelectOption value="viewer">Consulta</NativeSelectOption>
                      </NativeSelect>
                    </TableCell>
                    <TableCell>{user.active ? "Activo" : "Desactivado"}{isSelf && <span className="text-muted-foreground"> · sesión actual</span>}</TableCell>
                    <TableCell>
                      <div className="flex min-w-48 flex-col gap-2">
                        {isSelf ? <span className="text-xs text-muted-foreground">No puedes modificar tu propia cuenta.</span> : user.active && pendingDeactivation === user.id ? (
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="text-xs text-muted-foreground">¿Desactivar esta cuenta?</span>
                            <Button size="sm" variant="destructive" disabled={busy} onClick={() => void updateUser(user, { active: false })}>Confirmar</Button>
                            <Button size="sm" variant="outline" onClick={() => setPendingDeactivation(null)}>Cancelar</Button>
                          </div>
                        ) : (
                          <Button size="sm" variant="outline" disabled={busy} onClick={() => user.active ? setPendingDeactivation(user.id) : void updateUser(user, { active: true })}>
                            {user.active ? "Desactivar" : "Reactivar"}
                          </Button>
                        )}
                        {!isSelf && (
                          <details>
                            <summary className="cursor-pointer text-sm underline underline-offset-4">Restablecer contraseña</summary>
                            <form className="mt-2 flex gap-2" onSubmit={(event) => void resetPassword(user, event)}>
                              <Input aria-label={`Nueva contraseña para ${user.login}`} name="newPassword" type="password" minLength={12} maxLength={256} autoComplete="new-password" required disabled={busy} />
                              <Button size="sm" type="submit" disabled={busy}>Guardar</Button>
                            </form>
                          </details>
                        )}
                      </div>
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        </Card>
      </section>
      <p role="status" aria-live="polite" className="min-h-5 text-sm text-muted-foreground">{message}</p>
    </div>
  );
}
