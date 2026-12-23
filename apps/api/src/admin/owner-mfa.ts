/** Reset MFA Ownera przez zespół Monorise po sprawdzeniu tożsamości (ADR-0117, ADR-0119). */
import type { OwnerMfaReset, ResetOwnerMfa } from "@core/contracts/admin";
import { resetAccountMfa, type Tx } from "@core/db";
import { lockAccount, mfaResetAuditMetadata } from "../account-mfa.js";
import { writeOperatorAudit } from "../audit.js";
import { readDbNow } from "../data-exports.js";
import { ApiFailure } from "../http.js";
import { queueOwnerNotification } from "../notifications.js";
import type { OperatorAction } from "./emergency-access.js";

export async function resetOwnerMfa(tx: Tx, action: OperatorAction, input: ResetOwnerMfa): Promise<OwnerMfaReset> {
  const { organizationId, operator } = action;
  // Blokada firmy: przekazanie roli Ownera czeka, więc reset nie trafi w osobę, której tożsamości nikt nie sprawdził
  await tx.$queryRaw`SELECT "id" FROM "public"."organizations" WHERE "id" = ${organizationId}::uuid FOR SHARE`;
  const organization = await tx.organization.findUnique({
    where: { id: organizationId },
    select: { ownerAccountId: true },
  });
  if (!organization) throw new ApiFailure(404, "NOT_FOUND", "Nie znaleziono firmy");
  if (organization.ownerAccountId !== input.ownerAccountId) {
    throw new ApiFailure(
      409,
      "CONFLICT",
      "To konto nie jest już Ownerem firmy. Odśwież dane i sprawdź tożsamość od nowa.",
    );
  }
  await lockAccount(tx, input.ownerAccountId);
  const account = await tx.account.findUniqueOrThrow({
    where: { id: input.ownerAccountId },
    select: { status: true },
  });
  if (account.status !== "ACTIVE") throw new ApiFailure(409, "CONFLICT", "Konto Ownera nie jest aktywne");

  const reset = await resetAccountMfa(tx, input.ownerAccountId);
  await writeOperatorAudit(tx, action, {
    action: "account.mfa.owner_reset",
    resourceType: "account",
    resourceId: input.ownerAccountId,
    metadata: { identityCheck: input.identityCheck, ...mfaResetAuditMetadata(reset) },
  });
  const queued = await queueOwnerNotification(tx, {
    organizationId,
    category: "security",
    portalPath: "/",
    title: "Zespół Monorise zresetował drugi składnik Twojego logowania",
    body:
      "Po sprawdzeniu tożsamości zespół Monorise usunął z Twojego konta aplikację z kodami, kody zapasowe i klucze " +
      "dostępu oraz zakończył wszystkie sesje. Przy następnym logowaniu ustawisz drugi składnik od nowa.\n\n" +
      `Reset wykonuje: ${operator.name}. Wpis jest w dzienniku firmy.\n\n` +
      "Jeśli to nie Twoja prośba, od razu zmień hasło i skontaktuj się z zespołem Monorise.",
    now: await readDbNow(tx),
  });
  // Bez e-maila do Ownera nie ma resetu: transakcja się wycofa (wstrzymana albo usunięta firma)
  if (!queued) throw new ApiFailure(409, "CONFLICT", "Firma jest wstrzymana albo usunięta");
  return {
    accountId: input.ownerAccountId,
    removedTotp: reset.removedTotp,
    removedPasskeys: reset.removedPasskeys,
    revokedSessions: reset.sessions,
  };
}
