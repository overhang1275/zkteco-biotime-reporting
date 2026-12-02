"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { signOut } from "next-auth/react";
import { ClipboardList, FileClock, FileText, Image, KeyRound, ListChecks, LogOut, ScrollText, Settings, Users } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarGroup,
  SidebarGroupContent,
  SidebarGroupLabel,
  SidebarHeader,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
} from "@/components/ui/sidebar";
import type { Role } from "@/server/auth/permissions";

type NavigationItem = { label: string; href: string; icon: typeof FileText; admin?: boolean; jobs?: boolean };

const items: NavigationItem[] = [
  { label: "Generar reportes", href: "/reportes", icon: ClipboardList },
  { label: "Trabajos", href: "/trabajos", icon: FileClock, jobs: true },
  { label: "Plantillas", href: "/templates", icon: FileText, admin: true },
  { label: "Recursos gráficos", href: "/assets", icon: Image, admin: true },
  { label: "Usuarios", href: "/administracion/usuarios", icon: Users, admin: true },
  { label: "Reglas de exportación", href: "/administracion/reglas", icon: ListChecks, admin: true },
  { label: "Configuración", href: "/administracion/configuracion", icon: Settings, admin: true },
  { label: "Integraciones", href: "/administracion/integraciones", icon: KeyRound, admin: true },
  { label: "Auditoría", href: "/administracion/auditoria", icon: ScrollText, admin: true },
];

export function WorkspaceSidebar({ role }: { role: Role }) {
  const pathname = usePathname();
  const visibleItems = items.filter(({ admin, jobs }) => (!admin || role === "admin") && (!jobs || role !== "viewer"));

  return (
    <Sidebar className="border-r bg-sidebar">
      <SidebarHeader className="px-4 py-4">
        <Link href="/reportes" className="flex items-center gap-2 text-sm font-semibold text-foreground">
          <ClipboardList aria-hidden="true" />
          <span>ZKTeco BioTime Reporting</span>
        </Link>
      </SidebarHeader>
      <SidebarContent className="px-2">
        <SidebarGroup>
          <SidebarGroupLabel>General</SidebarGroupLabel>
          <SidebarGroupContent>
            <SidebarMenu>
              {visibleItems.filter(({ admin }) => !admin).map(({ href, icon: Icon, label }) => (
                <SidebarMenuItem key={href}>
                  <SidebarMenuButton isActive={pathname === href || pathname.startsWith(`${href}/`)} render={<Link href={href} />}>
                    <Icon aria-hidden="true" />
                    <span>{label}</span>
                  </SidebarMenuButton>
                </SidebarMenuItem>
              ))}
            </SidebarMenu>
          </SidebarGroupContent>
        </SidebarGroup>
        {role === "admin" && (
          <SidebarGroup>
            <SidebarGroupLabel>Administración</SidebarGroupLabel>
            <SidebarGroupContent>
              <SidebarMenu>
                {visibleItems.filter(({ admin }) => admin).map(({ href, icon: Icon, label }) => (
                  <SidebarMenuItem key={href}>
                    <SidebarMenuButton isActive={pathname === href || pathname.startsWith(`${href}/`)} render={<Link href={href} />}>
                      <Icon aria-hidden="true" />
                      <span>{label}</span>
                    </SidebarMenuButton>
                  </SidebarMenuItem>
                ))}
              </SidebarMenu>
            </SidebarGroupContent>
          </SidebarGroup>
        )}
      </SidebarContent>
      <SidebarFooter className="p-2">
        <Button variant="ghost" className="w-full justify-start" onClick={() => signOut({ callbackUrl: "/login" })}>
          <LogOut data-icon="inline-start" aria-hidden="true" />
          Cerrar sesión
        </Button>
      </SidebarFooter>
    </Sidebar>
  );
}
