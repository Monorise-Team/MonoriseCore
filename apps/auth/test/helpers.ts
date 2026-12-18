import { withOrganization } from "@core/db";
import { db } from "@/server/db";

/**
 * Firma bez Ownera: konto, które ją założyło, staje się zwykłym pracownikiem bez ról, więc nie musi mieć MFA
 * (ADR-0117). Dla testów innych zasad logowania; wymóg MFA sprawdza mfa-enforcement.test.ts.
 */
export async function withoutMfaRequirement(organizationId: string): Promise<void> {
  await withOrganization(db, organizationId, (tx) =>
    tx.organization.update({ where: { id: organizationId }, data: { ownerAccountId: null } }),
  );
}
