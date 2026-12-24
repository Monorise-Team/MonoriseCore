import { createHash, randomBytes } from "node:crypto";
import type { PrismaClient } from "./generated/prisma/client.js";
import { OperatorError } from "./operators.js";

/** Panel operatorów: jedyna aplikacja w logowaniu operatorów (ADR-0025). */
export const OPERATOR_CLIENT_ID = "monorise-admin";
/** `offline_access` daje token odświeżania; działa on najwyżej tak długo jak sesja operatora. */
export const OPERATOR_SCOPES = ["openid", "profile", "email", "offline_access"];

/** Skrót sekretu klienta (ten sam w konfiguracji wtyczki OAuth i przy rejestracji). */
export function hashClientSecret(secret: string): string {
  return createHash("sha256").update(secret).digest("base64url");
}

/**
 * Rejestruje MonoriseAdmin i administracyjne wejście Core API (odbiorcę tokenów). Działa wielokrotnie. Zwraca
 * sekret tylko przy pierwszej rejestracji albo po `rotateSecret`; w bazie zostaje jego skrót. Na serwerze sekret
 * podaje infrastruktura (`suppliedSecret`): zastępuje dotychczasowy i nie jest zwracany.
 */
export async function registerOperatorClient(
  db: PrismaClient,
  input: { adminUrl: string; audience: string; rotateSecret?: boolean; suppliedSecret?: string },
): Promise<string | null> {
  const { suppliedSecret } = input;
  if (suppliedSecret !== undefined) {
    if (input.rotateSecret)
      throw new OperatorError("Podany sekret wymienia się w infrastrukturze, bez --rotate-secret");
    // Bez wartości w komunikacie
    if (!/^[\w~.-]{32,128}$/.test(suppliedSecret)) {
      throw new OperatorError("OPERATOR_ADMIN_CLIENT_SECRET musi mieć od 32 do 128 znaków (litery, cyfry, - . _ ~)");
    }
  }
  const adminUrl = new URL(input.adminUrl).origin;
  const data = {
    name: "MonoriseAdmin",
    uri: `${adminUrl}/`,
    redirectUris: [`${adminUrl}/api/auth/callback`],
    skipConsent: true,
    requirePKCE: true,
    disabled: false,
    enableEndSession: true,
    scopes: OPERATOR_SCOPES,
    clientCredentialsScopes: [],
    grantTypes: ["authorization_code", "refresh_token"],
    responseTypes: ["code"],
    tokenEndpointAuthMethod: "client_secret_post",
    applicationType: "web",
  };
  return db.$transaction(async (tx) => {
    await tx.oAuthResource.upsert({
      where: { identifier: input.audience },
      create: { identifier: input.audience, name: "Core API dla operatorów", allowedScopes: OPERATOR_SCOPES },
      update: { disabled: false, allowedScopes: OPERATOR_SCOPES },
    });
    const existing = await tx.oAuthClient.findUnique({ where: { clientId: OPERATOR_CLIENT_ID } });
    const secret = !suppliedSecret && (!existing || input.rotateSecret) ? randomBytes(32).toString("base64url") : null;
    const current = suppliedSecret ?? secret;
    const clientSecret = current ? { clientSecret: hashClientSecret(current) } : {};
    await tx.oAuthClient.upsert({
      where: { clientId: OPERATOR_CLIENT_ID },
      create: { clientId: OPERATOR_CLIENT_ID, ...data, ...clientSecret },
      update: { ...data, ...clientSecret },
    });
    // Dokładnie jeden odbiorca: po zmianie adresu stary przestaje działać
    await tx.oAuthClientResource.deleteMany({
      where: { clientId: OPERATOR_CLIENT_ID, resourceId: { not: input.audience } },
    });
    const link = { clientId: OPERATOR_CLIENT_ID, resourceId: input.audience };
    if (!(await tx.oAuthClientResource.findFirst({ where: link }))) await tx.oAuthClientResource.create({ data: link });
    return secret;
  });
}
