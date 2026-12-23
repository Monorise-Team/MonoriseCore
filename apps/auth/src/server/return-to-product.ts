import "server-only";
import { accountApps, withOrganization } from "@core/db";
import { monoriseAppSwitchUrl } from "@monorise-team/config/apps";
import type { NextResponse } from "next/server";
import { config } from "./config";
import { db } from "./db";
import { PORTAL_CLIENT_ID } from "./oauth-clients";

export const RETURN_CLIENT_COOKIE = "monorise-return-client";
export const RETURN_CLIENT_MAX_AGE_SECONDS = 7 * 24 * 60 * 60;
export const RETURN_TO_PRODUCT_PATH = "/api/return-to-product";

/**
 * Aplikacja, z której osoba ostatnio przyszła się zalogować (tylko identyfikator klienta OAuth, `HttpOnly`,
 * godzina). Czyta je wyłącznie aktywacja zaproszenia, żeby wrócić do tej aplikacji (ADR-0118).
 */
export const LAST_APP_COOKIE = "monorise-last-app";
export const LAST_APP_MAX_AGE_SECONDS = 60 * 60;

const CLIENT_ID_PATTERN = /^[a-zA-Z0-9._-]{1,128}$/;

export interface ReturnClient {
  clientId: string;
  name: string;
  uri: string;
}

export interface ReturnButtonState {
  href: string;
  label: string;
  clientName: string;
}

/**
 * Akceptuje wyłącznie identyfikator klienta OAuth (nigdy adresu URL ani ścieżki).
 */
export function parseClientId(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!CLIENT_ID_PATTERN.test(trimmed)) return null;
  return trimmed;
}

/**
 * Ciasteczko jest `Secure` poza lokalnym HTTP (`localhost`, `*.localhost`, `127.0.0.1`), tak jak
 * pozostałe ciasteczka `apps/auth`.
 */
export function isSecureReturnCookie(authUrl: string = config.authUrl): boolean {
  try {
    const url = new URL(authUrl);
    if (url.protocol === "https:") return true;
    return url.hostname !== "localhost" && !url.hostname.endsWith(".localhost") && url.hostname !== "127.0.0.1";
  } catch {
    return true;
  }
}

export function returnClientCookieOptions(maxAge = RETURN_CLIENT_MAX_AGE_SECONDS) {
  return {
    httpOnly: true,
    sameSite: "lax" as const,
    secure: isSecureReturnCookie(),
    path: "/",
    maxAge,
  };
}

export function setReturnClientCookie(response: NextResponse, clientId: string): void {
  response.cookies.set(RETURN_CLIENT_COOKIE, clientId, returnClientCookieOptions());
}

export function clearReturnClientCookie(response: NextResponse): void {
  response.cookies.set(RETURN_CLIENT_COOKIE, "", returnClientCookieOptions(0));
}

function parseProductUri(raw: string | null | undefined): string | null {
  const trimmed = raw?.trim();
  if (!trimmed) return null;
  try {
    const url = new URL(trimmed);
    if (url.protocol !== "https:" && url.protocol !== "http:") return null;
    return url.toString();
  } catch {
    return null;
  }
}

/**
 * Wyszukuje w bazie aktywnego klienta OAuth, który ma adres powrotu (`uri`).
 * Nieznane, wyłączone lub pozbawione adresu `uri` (np. aplikacje mobilne) zwracają `null`.
 */
export async function findReturnClient(rawClientId: unknown): Promise<ReturnClient | null> {
  const clientId = parseClientId(rawClientId);
  if (!clientId) return null;
  const client = await db.authOAuthClient.findUnique({
    where: { clientId },
    select: { clientId: true, name: true, uri: true, disabled: true },
  });
  if (!client || client.disabled) return null;
  const uri = parseProductUri(client.uri);
  const name = client.name?.trim();
  if (!uri || !name) return null;
  return { clientId: client.clientId, name, uri };
}

/**
 * Czy logowanie zaczęła aplikacja na telefon (ADR-0124): klient publiczny z rejestru, który wraca własnym
 * adresem aplikacji (np. `kivotasks://oauth/callback`). Aplikacja na komputer wraca na 127.0.0.1, więc nią nie
 * jest. Identyfikator z adresu strony tylko chowa zakładanie firmy, niczego nie odblokowuje.
 */
export async function isPhoneClient(rawClientId: unknown): Promise<boolean> {
  const clientId = parseClientId(rawClientId);
  if (!clientId) return false;
  const client = await db.authOAuthClient.findUnique({
    where: { clientId },
    select: { applicationType: true, redirectUris: true, disabled: true },
  });
  if (!client || client.disabled || client.applicationType !== "native") return false;
  return client.redirectUris.some((uri) => !/^https?:/i.test(uri));
}

/**
 * Aplikacja, do której osoba wraca po aktywacji zaproszenia i zalogowaniu (ADR-0118): ta, z której przyszła
 * się zalogować, jeśli ma do niej dostęp. W innym przypadku `null`, a Core pokazuje „Twoje aplikacje”.
 */
export async function findInvitationReturnClient(
  rawClientId: unknown,
  account: { organizationId: string; accountId: string },
): Promise<ReturnClient | null> {
  const client = await findReturnClient(rawClientId);
  if (!client) return null;
  const apps = await withOrganization(db, account.organizationId, async (tx) => {
    const { status, organization } = await tx.account.findUniqueOrThrow({
      where: { id: account.accountId },
      select: { status: true, organization: { select: { ownerAccountId: true } } },
    });
    const isOwner = organization.ownerAccountId === account.accountId;
    return accountApps(tx, { id: account.accountId, status, isOwner });
  });
  const app = await clientApp(client.clientId);
  if (!app) return null;
  return (app === "portal" ? apps.portal : apps.products.includes(app)) ? client : null;
}

/** Klucz aplikacji klienta OAuth: `portal` albo klucz produktu z rejestru. */
async function clientApp(clientId: string): Promise<string | null> {
  if (clientId === PORTAL_CLIENT_ID) return "portal";
  const product = await db.product.findFirst({ where: { registrationClientId: clientId }, select: { key: true } });
  return product?.key ?? null;
}

/**
 * Dokąd wrócić po zalogowaniu tuż po aktywacji zaproszenia (ADR-0118): logowanie aplikacji pod jej adresem
 * z rejestru klientów OAuth, więc osoba od razu jest w środku. Dla aplikacji spoza `@monorise-team/config`
 * sam adres z rejestru.
 */
export async function findSignInReturn(rawClientId: unknown): Promise<{ name: string; url: string } | null> {
  const client = await findReturnClient(rawClientId);
  const app = client ? await clientApp(client.clientId) : null;
  if (!client || !app) return null;
  const url = monoriseAppSwitchUrl(app, { overrides: { [app]: new URL(client.uri).origin } });
  return { name: app === "portal" ? "Panel firmy" : client.name, url: url ?? client.uri };
}

/**
 * Decyduje, czy na `/account` pokazać przycisk powrotu do produktu: dopiero gdy firma jest aktywna
 * (adres e-mail i główna domena potwierdzone) oraz istnieje zarejestrowany klient z adresem `uri`.
 */
export function resolveAccountReturnButton(params: {
  organizationStatus: string;
  hasPendingPrimaryDomain: boolean;
  emailVerified?: boolean;
  client: ReturnClient | null;
}): ReturnButtonState | null {
  if (!params.client) return null;
  if (params.emailVerified === false) return null;
  if (params.organizationStatus !== "ACTIVE" || params.hasPendingPrimaryDomain) return null;
  return {
    href: RETURN_TO_PRODUCT_PATH,
    label: `Wróć do ${params.client.name}`,
    clientName: params.client.name,
  };
}
