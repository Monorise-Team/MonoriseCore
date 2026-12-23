/** Firmy widziane przez operatorów Monorise (ADR-0040): konto, domeny, dostęp do aplikacji i stan, bez danych produktów. */
import type {
  AdminOrganization,
  AdminOrganizationDetails,
  AdminOrganizationRef,
  AdminSupportAccessGrant,
} from "@core/contracts/admin";
import {
  listAdminOrganizations,
  withOrganization,
  type OrganizationRecordRef,
  type PrismaClient,
  type Tx,
} from "@core/db";
import { readDbNow } from "../data-exports.js";
import { ApiFailure } from "../http.js";
import { activeEntitlement, getSupportAccessGrants } from "../support-access.js";

/** Nazwa firmy w jej transakcji albo `404`. */
export async function organizationRef(tx: Tx, organizationId: string): Promise<AdminOrganizationRef> {
  const organization = await tx.organization.findUnique({
    where: { id: organizationId },
    select: { id: true, name: true },
  });
  if (!organization) throw new ApiFailure(404, "NOT_FOUND", "Nie znaleziono firmy");
  return organization;
}

/** Czyta rekordy znalezione ponad granicą firm: każdą firmę w jej własnej transakcji, w kolejności z listy. */
export async function loadAcrossOrganizations<T extends { id: string }>(
  db: PrismaClient,
  refs: readonly OrganizationRecordRef[],
  load: (tx: Tx, organization: AdminOrganizationRef, ids: string[]) => Promise<T[]>,
): Promise<T[]> {
  const idsByOrganization = new Map<string, string[]>();
  for (const { organizationId, id } of refs) {
    idsByOrganization.set(organizationId, [...(idsByOrganization.get(organizationId) ?? []), id]);
  }
  const found = new Map<string, T>();
  for (const [organizationId, ids] of idsByOrganization) {
    const rows = await withOrganization(db, organizationId, async (tx) =>
      load(tx, await organizationRef(tx, organizationId), ids),
    );
    for (const row of rows) found.set(row.id, row);
  }
  return refs.flatMap(({ id }) => found.get(id) ?? []);
}

export async function listOrganizationsForOperator(
  db: PrismaClient,
  query: { search?: string | undefined; afterId?: string | undefined; take: number },
): Promise<AdminOrganization[]> {
  const rows = await listAdminOrganizations(db, query);
  const products = await db.product.findMany({ select: { key: true, name: true } });
  const names = new Map(products.map(({ key, name }) => [key, name]));
  return rows.map((row) => ({
    id: row.id,
    name: row.name,
    status: row.status,
    primaryDomain: row.primaryDomain,
    activeAccounts: row.activeAccounts,
    products: row.products.map((key) => ({ key, name: names.get(key) ?? key })),
    createdAt: row.createdAt.toISOString(),
  }));
}

export async function getOrganizationForOperator(tx: Tx, organizationId: string): Promise<AdminOrganizationDetails> {
  const now = await readDbNow(tx);
  const organization = await tx.organization.findUnique({
    where: { id: organizationId },
    include: {
      domains: { orderBy: [{ isPrimary: "desc" }, { domain: "asc" }] },
      entitlements: {
        where: activeEntitlement(organizationId, now),
        select: { product: { select: { key: true, name: true } } },
      },
    },
  });
  if (!organization) throw new ApiFailure(404, "NOT_FOUND", "Nie znaleziono firmy");
  const activeAccounts = await tx.account.count({ where: { organizationId, status: "ACTIVE" } });
  const owner =
    organization.ownerAccountId === null
      ? null
      : await tx.account.findUnique({
          where: { id: organization.ownerAccountId },
          select: {
            id: true,
            email: true,
            status: true,
            lastLoginAt: true,
            employee: { select: { firstName: true, lastName: true } },
          },
        });
  const user = owner && (await tx.authUser.findUnique({ where: { id: owner.id }, select: { twoFactorEnabled: true } }));
  const products = new Map(organization.entitlements.map(({ product }) => [product.key, product]));

  return {
    id: organization.id,
    name: organization.name,
    status: organization.status,
    primaryDomain: organization.domains.find(({ isPrimary }) => isPrimary)?.domain ?? null,
    activeAccounts,
    products: [...products.values()].sort((a, b) => a.key.localeCompare(b.key)),
    createdAt: organization.createdAt.toISOString(),
    domains: organization.domains.map(({ domain, status, isPrimary }) => ({ domain, status, isPrimary })),
    owner: owner && {
      accountId: owner.id,
      name: `${owner.employee.firstName} ${owner.employee.lastName}`.trim(),
      email: owner.email,
      status: owner.status,
      mfaEnabled: user?.twoFactorEnabled === true,
      lastLoginAt: owner.lastLoginAt?.toISOString() ?? null,
    },
    deletionScheduledAt: organization.deletionScheduledAt?.toISOString() ?? null,
  };
}

/** Wskazane zgody jednej firmy razem z nią. */
export async function getSupportAccessGrantsForOperator(
  tx: Tx,
  organization: AdminOrganizationRef,
  ids: readonly string[],
): Promise<AdminSupportAccessGrant[]> {
  return (await getSupportAccessGrants(tx, ids)).map((grant) => ({ ...grant, organization }));
}
