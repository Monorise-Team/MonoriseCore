import "server-only";
import { getIP } from "better-auth/api";
import { config } from "./config";

/** Skąd przyszło żądanie: do dziennika zdarzeń. */
export interface RequestInfo {
  ipAddress: string | null;
  userAgent: string | null;
}

/**
 * Jedyne miejsce, które ustala adres osoby. Liczy się adres dopisany przez load balancer (`CORE_TRUSTED_PROXIES`),
 * bo początek `X-Forwarded-For` może wpisać sama osoba. Tak samo liczy limity prób Better Auth.
 */
export function requestInfo(headers: Headers | undefined, trustedProxies = config.trustedProxies): RequestInfo {
  const ipAddress = headers
    ? getIP(headers, { advanced: { ipAddress: { trustedProxies: [...trustedProxies], ipv6Subnet: 128 } } })
    : null;
  return { ipAddress, userAgent: headers?.get("user-agent") || null };
}
