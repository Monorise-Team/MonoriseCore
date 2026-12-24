import "server-only";
import { renderSVG } from "uqr";
import { auth } from "./auth";
import { db } from "./db";
import { checkWithSessionLimit, type LimitedPasswordCheck } from "./password-attempts";

/** Klucz dostępu na stronie konta (bez klucza publicznego i identyfikatora poświadczenia). */
export interface PasskeyView {
  id: string;
  name: string | null;
  createdAt: string | null;
  /** Klucz zsynchronizowany między urządzeniami (np. iCloud, Google) albo zapisany na jednym urządzeniu. */
  synced: boolean;
}

/** Stan MFA konta w sekcji „Bezpieczeństwo” (ADR-0117). */
export interface MfaStatus {
  /** Logowanie hasłem wymaga drugiego składnika. */
  enabled: boolean;
  /** Aplikacja z kodami jest potwierdzona. */
  totp: boolean;
  passkeys: PasskeyView[];
  /** Ile kodów zapasowych zostało (0, gdy MFA jest wyłączone albo kodów jeszcze nie utworzono). */
  backupCodesLeft: number;
}

export async function getMfaStatus(userId: string): Promise<MfaStatus> {
  const [user, twoFactor, passkeys] = await Promise.all([
    db.authUser.findUnique({ where: { id: userId }, select: { twoFactorEnabled: true } }),
    db.authTwoFactor.findUnique({ where: { userId }, select: { verified: true } }),
    db.authPasskey.findMany({
      where: { userId },
      orderBy: { createdAt: "asc" },
      select: { id: true, name: true, createdAt: true, backedUp: true },
    }),
  ]);
  let backupCodesLeft = 0;
  if (twoFactor) {
    const result = await auth.api.viewBackupCodes({ body: { userId } }).catch(() => null);
    backupCodesLeft = Array.isArray(result?.backupCodes) ? result.backupCodes.length : 0;
  }
  return {
    enabled: user?.twoFactorEnabled === true,
    totp: twoFactor?.verified === true,
    passkeys: passkeys.map((passkey) => ({
      id: passkey.id,
      name: passkey.name,
      createdAt: passkey.createdAt?.toISOString() ?? null,
      synced: passkey.backedUp,
    })),
    backupCodesLeft,
  };
}

/**
 * Sprawdza hasło konta przed zmianą zabezpieczeń (jak przy wyłączeniu MFA w Better Auth), z limitem błędnych
 * haseł: przejęta sesja nie wystarcza, żeby zgadnąć hasło i wyłączyć MFA.
 */
export async function verifyAccountPassword(userId: string, password: unknown): Promise<LimitedPasswordCheck> {
  if (typeof password !== "string" || password.length === 0 || password.length > 128) return "wrong";
  return checkWithSessionLimit(userId, () => matchesPassword(userId, password));
}

async function matchesPassword(userId: string, password: string): Promise<boolean> {
  const credential = await db.authCredential.findFirst({
    where: { userId, providerId: "credential" },
    select: { password: true },
  });
  if (!credential?.password) return false;
  const context = await auth.$context;
  return context.password.verify({ hash: credential.password, password });
}

/** Sekret z adresu `otpauth://` do ręcznego wpisania w aplikacji, gdy kodu QR nie da się zeskanować. */
export function totpSecretFromUri(totpURI: string): string | null {
  try {
    return new URL(totpURI).searchParams.get("secret");
  } catch {
    return null;
  }
}

/** Kod QR z adresem `otpauth://` jako obrazek SVG w adresie `data:` (tworzony na serwerze z naszych danych). */
export function totpQrDataUrl(totpURI: string): string {
  const svg = renderSVG(totpURI, { ecc: "M", border: 2 });
  return `data:image/svg+xml;base64,${Buffer.from(svg).toString("base64")}`;
}
