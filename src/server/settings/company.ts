import { z } from "zod";

export const companySettingsSchema = z.object({
  companyName: z.string().trim().min(1).max(160),
  reportTimezone: z.string().trim().min(1).max(64).refine((value) => {
    try {
      new Intl.DateTimeFormat("es-MX", { timeZone: value });
      return true;
    } catch {
      return false;
    }
  }, "Indica una zona horaria IANA válida."),
  dateFormat: z.enum(["dd/MM/yyyy", "yyyy-MM-dd"]),
});

export type CompanySettings = z.infer<typeof companySettingsSchema>;
