/** Reset MFA konta (ADR-0117): przez administratora firmy albo, u Ownera, przez zespół Monorise (ADR-0119). */
import type { ResetAccountMfaResult, Tx } from "@core/db";

/** Serializuje zmiany stanu konta (np. wyłączenie i przywrócenie logowania) na czas transakcji. */
export async function lockAccount(tx: Tx, accountId: string): Promise<void> {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended('account:' || ${accountId}::uuid::text, 0))`;
}

/** Co reset usunął, do wpisu w dzienniku. */
export const mfaResetAuditMetadata = (reset: ResetAccountMfaResult) => ({
  removedTotp: reset.removedTotp,
  removedPasskeys: reset.removedPasskeys,
  forgottenTrustedDevices: reset.forgottenTrustedDevices,
  revokedSessions: reset.sessions,
  revokedOAuthRefreshes: reset.refreshTokens,
  revokedOAuthAccesses: reset.accessTokens,
});
