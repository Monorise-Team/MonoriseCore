import { productNameSchema } from "@monorise-team/permissions";
import { z } from "zod";

/** Zgłaszanie zużycia zasobów firmy przez serwer produktu (tylko produkty z plikami, ADR-0121). */
export const USAGE_REPORT_SCOPE = "core:usage.report";

/** Zasoby z limitem na firmę (ADR-0058). Dziś tylko miejsce na pliki, wspólne dla wszystkich produktów. */
export const USAGE_LIMIT_KEYS = ["storage.bytes"] as const;
export const UsageLimitKey = z.enum(USAGE_LIMIT_KEYS);
export type UsageLimitKey = z.infer<typeof UsageLimitKey>;

/** `WARNING` od 80% limitu, `EXCEEDED` od 100%: wtedy produkty przestają przyjmować nowe pliki. */
export const USAGE_STATES = ["OK", "WARNING", "EXCEEDED"] as const;
export const UsageState = z.enum(USAGE_STATES);
export type UsageState = z.infer<typeof UsageState>;

export const USAGE_WARNING_RATIO = 0.8;

const amountSchema = z.number().int().min(0);

/** Raport produktu (`PUT /core/v1/products/{productKey}/usage/{organizationId}`): cała suma, nie przyrost. */
export const ReportUsage = z
  .object({
    limitKey: UsageLimitKey,
    used: amountSchema,
  })
  .strict();
export type ReportUsage = z.infer<typeof ReportUsage>;

/** Stan zasobu całej firmy: suma ostatnich raportów wszystkich produktów i limit firmy. */
export const UsageStatus = z.object({
  limitKey: UsageLimitKey,
  used: amountSchema,
  limit: amountSchema,
  state: UsageState,
});
export type UsageStatus = z.infer<typeof UsageStatus>;

/** Ostatni raport jednego produktu. */
export const ProductUsage = z.object({
  product: productNameSchema,
  name: z.string(),
  used: amountSchema,
  measuredAt: z.iso.datetime(),
});
export type ProductUsage = z.infer<typeof ProductUsage>;

/** Stan zasobu firmy z podziałem na produkty (`GET /core/v1/organization/usage`). */
export const OrganizationUsage = UsageStatus.extend({ products: z.array(ProductUsage) });
export type OrganizationUsage = z.infer<typeof OrganizationUsage>;

/** Stan zasobu na podstawie zużycia i limitu. */
export function usageState(used: number, limit: number): UsageState {
  if (used >= limit) return "EXCEEDED";
  return used >= limit * USAGE_WARNING_RATIO ? "WARNING" : "OK";
}
