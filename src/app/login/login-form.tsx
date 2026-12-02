"use client";

import { signIn } from "next-auth/react";
import { FormEvent, useState } from "react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Field, FieldError, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";

export default function LoginForm() {
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError("");
    setBusy(true);
    const form = new FormData(event.currentTarget);
    const result = await signIn("credentials", {
      login: String(form.get("login") ?? ""),
      password: String(form.get("password") ?? ""),
      redirect: false,
      callbackUrl: "/",
    });
    setBusy(false);
    if (result?.ok) window.location.assign(result.url ?? "/");
    else setError("No se pudo iniciar sesión. Revisa los datos e inténtalo de nuevo.");
  }

  return (
    <main className="flex min-h-screen items-center justify-center px-4 py-10">
      <Card className="w-full max-w-sm">
        <CardHeader>
          <CardDescription>ZKTeco BioTime Reporting</CardDescription>
          <CardTitle><h1 className="text-2xl tracking-tight">Iniciar sesión</h1></CardTitle>
          <CardDescription>Accede con la cuenta local de esta instalación.</CardDescription>
        </CardHeader>
        <CardContent>
          <form className="flex flex-col gap-4" onSubmit={submit}>
            <FieldGroup className="gap-4">
              <Field>
                <FieldLabel htmlFor="login">Usuario o correo</FieldLabel>
                <Input id="login" name="login" autoComplete="username" required minLength={3} maxLength={120} />
              </Field>
              <Field>
                <FieldLabel htmlFor="password">Contraseña</FieldLabel>
                <Input id="password" name="password" type="password" autoComplete="current-password" required maxLength={256} />
              </Field>
            </FieldGroup>
            {error && <FieldError role="alert">{error}</FieldError>}
            <Button className="w-full" type="submit" disabled={busy}>{busy ? "Validando…" : "Entrar"}</Button>
          </form>
        </CardContent>
      </Card>
    </main>
  );
}
