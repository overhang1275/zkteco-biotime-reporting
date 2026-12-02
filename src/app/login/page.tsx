import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { canonicalRedirect } from "@/server/security/environment";
import LoginForm from "./login-form";

export default async function LoginPage() {
  const canonicalUrl = canonicalRedirect(await headers(), "/login");
  if (canonicalUrl) redirect(canonicalUrl);
  return <LoginForm />;
}
