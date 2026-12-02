import type { Metadata } from "next";
import { Providers } from "@/app/providers";
import { TooltipProvider } from "@/components/ui/tooltip";
import "./globals.css";

export const metadata: Metadata = {
  title: "ZKTeco BioTime Reporting",
  description: "Consulta y generación de reportes de asistencia.",
};

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="es-MX" suppressHydrationWarning>
      <body>
        <Providers><TooltipProvider>{children}</TooltipProvider></Providers>
      </body>
    </html>
  );
}
