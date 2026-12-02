import { redirect } from "next/navigation";
import { SidebarInset, SidebarProvider, SidebarTrigger } from "@/components/ui/sidebar";
import { AuthorizationError, getActivePrincipal } from "@/server/auth/session";
import { WorkspaceSidebar } from "@/features/reports/workspace-sidebar";

export const dynamic = "force-dynamic";

export default async function DashboardLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  let principal;
  try {
    principal = await getActivePrincipal("attendance:read");
  } catch (error) {
    if (error instanceof AuthorizationError && error.status === 401) redirect("/login");
    redirect("/login");
  }

  return (
    <SidebarProvider>
      <a href="#main-content" className="sr-only z-50 rounded bg-background p-2 text-foreground focus:not-sr-only focus:fixed focus:left-2 focus:top-2 focus:ring-2 focus:ring-ring">
        Saltar al contenido
      </a>
      <WorkspaceSidebar role={principal.role} />
      <SidebarInset className="min-h-svh min-w-0 bg-muted/30">
        <header className="sticky top-0 z-10 flex h-12 shrink-0 items-center gap-2 border-b bg-background px-3 md:hidden">
          <SidebarTrigger aria-label="Abrir navegación" />
          <span className="text-sm font-medium">BioTime Reporting</span>
        </header>
        <main id="main-content" className="mx-auto flex w-full min-w-0 max-w-[1600px] flex-1 flex-col px-4 py-5 md:px-7 md:py-7">{children}</main>
      </SidebarInset>
    </SidebarProvider>
  );
}
