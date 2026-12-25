/** Dane do faktury firmy (ADR-0127): zapisuje je firma w Portalu albo zespół Monorise w MonoriseAdmin. */
import { CORE_PERMISSIONS, type BillingProfile, type UpdateBillingProfile } from "@core/contracts";
import type { Prisma, Tx } from "@core/db";
import { can, type PermissionSnapshot } from "@monorise-team/permissions";
import type { AuditEntryInput } from "./audit.js";
import { assertCorePermission } from "./authorization.js";

const FIELDS = [
  "legalName",
  "taxId",
  "addressLine1",
  "addressLine2",
  "postalCode",
  "city",
  "countryCode",
  "invoiceEmail",
] as const satisfies readonly (keyof UpdateBillingProfile)[];

/** Kto zmienia dane do faktury, ten je też widzi, nawet gdy jego rola nie pokazuje faktur. */
export function assertCanReadBillingProfile(snapshot: PermissionSnapshot): void {
  if (can(snapshot, CORE_PERMISSIONS.keys["billing.manage"], {})) return;
  assertCorePermission(snapshot, CORE_PERMISSIONS.keys["billing.read"], {});
}

function serializeBillingProfile(row: Prisma.BillingProfileModel): BillingProfile {
  return {
    legalName: row.legalName,
    taxId: row.taxId,
    addressLine1: row.addressLine1,
    addressLine2: row.addressLine2,
    postalCode: row.postalCode,
    city: row.city,
    countryCode: row.countryCode,
    invoiceEmail: row.invoiceEmail,
    updatedAt: row.updatedAt.toISOString(),
  };
}

export async function getBillingProfile(tx: Tx, organizationId: string): Promise<BillingProfile | null> {
  const row = await tx.billingProfile.findUnique({ where: { organizationId } });
  return row && serializeBillingProfile(row);
}

/**
 * Zapisuje całe dane do faktury. We wpisie w dzienniku są tylko nazwy zmienionych pól, bo NIP i adres jednoosobowej
 * działalności to dane osoby; zapis bez zmian nie zostawia wpisu.
 */
export async function saveBillingProfile(
  tx: Tx,
  organizationId: string,
  input: UpdateBillingProfile,
  audit: (entry: AuditEntryInput) => Promise<void>,
): Promise<BillingProfile> {
  // Równoległe zapisy idą po kolei, żeby każdy wpis w dzienniku podał pola, które naprawdę zmienił
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`billing-profile:${organizationId}`}::text, 0))`;
  const current = await tx.billingProfile.findUnique({ where: { organizationId } });
  const fields = FIELDS.filter((field) => input[field] !== (current?.[field] ?? null));
  if (current && fields.length === 0) return serializeBillingProfile(current);

  const saved = await tx.billingProfile.upsert({
    where: { organizationId },
    create: { organizationId, ...input },
    update: input,
  });
  await audit({
    action: "billing.profile.updated",
    resourceType: "billing_profile",
    resourceId: organizationId,
    metadata: { fields },
  });
  return serializeBillingProfile(saved);
}
