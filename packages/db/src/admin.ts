/**
 * Odczyty operatorów Monorise ponad granicą firm (ADR-0040, ADR-0119), tylko dla wejścia administracyjnego Core API.
 * Szczegóły każdej firmy, zgody i prośby Core czyta potem jak zwykle przez `withOrganization`.
 */
import type { OrganizationStatus } from "./generated/prisma/enums.js";
import type { PrismaClient } from "./generated/prisma/client.js";
import type { Tx } from "./index.js";

export interface AdminOrganizationRow {
  id: string;
  name: string;
  status: OrganizationStatus;
  createdAt: Date;
  primaryDomain: string | null;
  activeAccounts: number;
  /** Klucze aplikacji, do których firma ma teraz dostęp. */
  products: string[];
}

/** Firmy od najnowszych (`public.admin_organizations`); `search` szuka w nazwie i domenach. */
export async function listAdminOrganizations(
  db: PrismaClient | Tx,
  query: { search?: string | undefined; afterId?: string | undefined; take: number },
): Promise<AdminOrganizationRow[]> {
  return db.$queryRaw<AdminOrganizationRow[]>`
    SELECT * FROM "public"."admin_organizations"(
      ${query.search ?? null}::text, ${query.afterId ?? null}::uuid, ${query.take}::integer)`;
}

/** Rekord firmy znaleziony ponad jej granicą: same identyfikatory. */
export interface OrganizationRecordRef {
  organizationId: string;
  id: string;
}

/** Działające zgody na dostęp serwisowy od najnowszych (`public.admin_support_access_active`). */
export async function listActiveSupportAccess(
  db: PrismaClient | Tx,
  query: { afterId?: string | undefined; take: number },
): Promise<OrganizationRecordRef[]> {
  return db.$queryRaw<OrganizationRecordRef[]>`
    SELECT * FROM "public"."admin_support_access_active"(${query.afterId ?? null}::uuid, ${query.take}::integer)`;
}

/** Prośby o dostęp awaryjny od najnowszych (`public.admin_emergency_access_requests`). */
export async function listEmergencyAccessRequestRefs(
  db: PrismaClient | Tx,
  query: { pending: boolean; afterId?: string | undefined; take: number },
): Promise<OrganizationRecordRef[]> {
  return db.$queryRaw<OrganizationRecordRef[]>`
    SELECT * FROM "public"."admin_emergency_access_requests"(
      ${query.pending}::boolean, ${query.afterId ?? null}::uuid, ${query.take}::integer)`;
}

/** Faktury firm, których dane już usunięto, od najnowszych (`public.admin_retained_invoices`, ADR-0127). */
export async function listRetainedInvoiceRefs(
  db: PrismaClient | Tx,
  query: { afterId?: string | undefined; take: number },
): Promise<OrganizationRecordRef[]> {
  return db.$queryRaw<OrganizationRecordRef[]>`
    SELECT * FROM "public"."admin_retained_invoices"(${query.afterId ?? null}::uuid, ${query.take}::integer)`;
}
