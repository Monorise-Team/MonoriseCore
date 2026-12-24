import { z } from "zod";

const Network = z.union([z.ipv4(), z.ipv6(), z.cidrv4(), z.cidrv6()]);

/**
 * Sieci load balancera z jednej zmiennej środowiskowej, rozdzielone przecinkami (np. `10.0.0.0/20,10.0.16.0/20`).
 * Tylko adresy dopisane przez te sieci wolno pomijać przy szukaniu adresu osoby w `X-Forwarded-For`. Błędny wpis
 * zatrzymuje serwer: po cichu pominięty zmieniłby adresy w dzienniku i w limitach prób.
 */
export function parseTrustedProxies(name: string, value: string | undefined): string[] {
  const networks = (value ?? "")
    .split(",")
    .map((entry) => entry.trim())
    .filter(Boolean);
  for (const network of networks) {
    if (!Network.safeParse(network).success || network.endsWith("/0")) {
      throw new Error(`${name}: „${network}” nie jest adresem ani siecią load balancera (np. 10.0.0.0/20)`);
    }
  }
  return networks;
}
