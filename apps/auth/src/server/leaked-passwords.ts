import "server-only";
import { createHash } from "node:crypto";
import type { BetterAuthPlugin } from "better-auth";
import { APIError, createAuthMiddleware, getSessionFromCtx } from "better-auth/api";
import { LEAKED_PASSWORD, LEAKED_PASSWORD_MESSAGE } from "@/lib/leaked-passwords";
import { CoreError } from "./errors";
import { isPasswordResetTokenValid } from "./password-reset";

/** Pwned Passwords (Have I Been Pwned): publiczna lista haseł z wycieków, bez klucza i bez konta. */
export const LEAKED_PASSWORDS_URL = "https://api.pwnedpasswords.com/range/";
const TIMEOUT_MS = 3_000;
const PREFIX_LENGTH = 5;
const RANGE_LINE = /^[0-9A-F]{35}:\d+$/;

/**
 * Czy hasło jest na liście haseł z wycieków (ADR-0024). Z serwera wychodzi tylko 5 pierwszych znaków skrótu SHA-1.
 * Usługa odsyła końcówki wszystkich haseł z tym początkiem (ok. 2000), a porównujemy je tutaj.
 * SHA-1 wymaga format listy; w bazie hasło nadal ma skrót scrypt.
 *
 * Awaria usługi nie zatrzymuje zakładania kont: hasło przechodzi bez sprawdzenia, a w logach zostaje powód.
 */
export async function isLeakedPassword(password: string): Promise<boolean> {
  const hash = createHash("sha1").update(password, "utf8").digest("hex").toUpperCase();
  try {
    const response = await fetch(LEAKED_PASSWORDS_URL + hash.slice(0, PREFIX_LENGTH), {
      // Dopełnienie ukrywa liczbę wyników przed kimś, kto widzi tylko rozmiar odpowiedzi
      headers: { "Add-Padding": "true", "User-Agent": "leaked-password-check" },
      cache: "no-store",
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const lines = (await response.text()).trim().split(/\r?\n/);
    if (!RANGE_LINE.test(lines[0] ?? "")) throw new Error("nieznany format odpowiedzi");
    const suffix = `${hash.slice(PREFIX_LENGTH)}:`;
    // Dopełnienie ma liczbę wystąpień 0
    return lines.some((line) => line.startsWith(suffix) && Number(line.slice(suffix.length)) > 0);
  } catch (error) {
    console.warn("Nie udało się sprawdzić hasła w bazie wycieków, przyjmujemy je bez sprawdzenia:", reasonOf(error));
    return false;
  }
}

/** Powód awarii do logów, bez adresu zapytania, bo jest w nim początek skrótu hasła. */
function reasonOf(error: unknown): string {
  if (!(error instanceof Error)) return "nieznany błąd";
  const code = (error.cause as { code?: unknown } | undefined)?.code;
  return typeof code === "string" ? code : `${error.name}: ${error.message}`;
}

/** Odmowa przy zakładaniu firmy i aktywacji zaproszenia, które ustawiają hasło poza trasami Better Auth. */
export async function refuseLeakedPassword(password: string): Promise<void> {
  if (!(await isLeakedPassword(password))) return;
  throw new CoreError("VALIDATION_FAILED", 422, LEAKED_PASSWORD_MESSAGE, [
    { field: "password", message: LEAKED_PASSWORD_MESSAGE },
  ]);
}

/**
 * Sprawdza nowe hasło w trasach Better Auth, zanim zużyje się link do zmiany hasła. Pytamy usługę tylko dla ważnego
 * linku albo sesji, a resztę odrzuca sama trasa. Musi stać przed passwordAttempts: odmowa z tego haka pomija haki
 * „po”, więc próba hasła nie zostałaby oddana.
 */
export function leakedPasswords(): BetterAuthPlugin {
  return {
    id: "monorise-leaked-passwords",
    hooks: {
      before: [
        {
          matcher: (ctx) => ctx.path === "/reset-password" || ctx.path === "/change-password",
          handler: createAuthMiddleware(async (ctx) => {
            const body = (ctx.body ?? {}) as { newPassword?: unknown; token?: unknown };
            const { newPassword } = body;
            const { minPasswordLength, maxPasswordLength } = ctx.context.password.config;
            if (typeof newPassword !== "string") return;
            if (newPassword.length < minPasswordLength || newPassword.length > maxPasswordLength) return;

            if (ctx.path === "/reset-password") {
              // Ten sam wybór co w trasie: pusty token w treści ustępuje temu z adresu
              const token = body.token || (ctx.query as { token?: unknown } | undefined)?.token;
              if (typeof token !== "string") return;
              if (!(await isPasswordResetTokenValid(ctx.context.internalAdapter, token))) return;
            } else if (!(await getSessionFromCtx(ctx))) return;

            if (await isLeakedPassword(newPassword)) {
              throw new APIError("BAD_REQUEST", { code: LEAKED_PASSWORD, message: LEAKED_PASSWORD_MESSAGE });
            }
          }),
        },
      ],
    },
  } satisfies BetterAuthPlugin;
}
